"""FastAPI driver adapter.

Routes are thin: they pull the configured engine from ``app.state``, call a
single port method, and translate the :class:`result.Result` into an HTTP
response. All model/runtime specifics live behind ports in :mod:`adapters`.

Route + schema docstrings below are the **source of truth** for OpenAPI (see
``python/export_openapi.py`` → ``packages/sdk/src/schema.d.ts``).
"""

from __future__ import annotations

import logging
import os
import threading
import warnings
from contextlib import asynccontextmanager
from typing import TYPE_CHECKING, Annotated, NoReturn

import uvicorn
from fastapi import FastAPI, File, HTTPException, Query, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, Response
from pydantic import BaseModel, Field

import composition
from config import load_settings
from output_format import DEFAULT_OUTPUT_FORMAT, OUTPUT_FORMATS, encode
from ports import SttEngine, TtsEngine, VoiceReference
from result import Ok, Result

if TYPE_CHECKING:
    from collections.abc import AsyncIterator

warnings.filterwarnings("ignore", category=UserWarning)
warnings.filterwarnings("ignore", category=FutureWarning)

_log = logging.getLogger(__name__)


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    settings = load_settings()
    if settings.test:
        app.state.tts = None
        app.state.stt = None
        yield
        return
    app.state.tts = composition.build_tts(settings)
    app.state.stt = composition.build_stt(settings)
    yield


app = FastAPI(title="Yappr inference sidecar (TTS + STT)", lifespan=lifespan)

# Server binds to 127.0.0.1 only (loopback) — see uvicorn.run at bottom of file.
# Clients (the CLI, browser apps using the ElevenLabs-compatible routes) are
# local, so a permissive CORS policy is safe here.
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)


def _tts(request: Request) -> TtsEngine:
    engine: TtsEngine | None = getattr(request.app.state, "tts", None)
    if engine is None:
        raise HTTPException(status_code=503, detail="TTS not loaded")
    return engine


def _stt(request: Request) -> SttEngine:
    engine: SttEngine | None = getattr(request.app.state, "stt", None)
    if engine is None:
        raise HTTPException(status_code=503, detail="Speech-to-text is unavailable.")
    return engine


class VoiceReferenceBody(BaseModel):
    """Reference-audio voice conditioning. Only engines whose
    ``tts_features.cloning`` is true consume this; others ignore it silently."""

    audio_path: str = Field(
        ...,
        description=(
            "Absolute filesystem path to a short reference WAV (5-10s typical). "
            "The server must have read access; the daemon and the client need "
            "to live on the same machine for this path to resolve."
        ),
    )
    transcript: str = Field(
        ...,
        description=(
            "Exact transcript of the reference audio. Helps the model "
            "disentangle voice characteristics from textual content."
        ),
    )


class SynthesizeRequest(BaseModel):
    """JSON body for ``POST /synthesize``.

    Produces a WAV-encoded audio stream from the configured TTS engine. Voice
    id and sample rate are engine-specific — see ``GET /voices`` for the
    active catalog and its default voice.
    """

    text: str = Field(..., description="Plain text to speak.")
    voice: str | None = Field(
        default=None,
        description=(
            "Engine-specific voice id, matched case-insensitively. Omitted or "
            "unknown ids use the engine's default voice (``GET /voices``)."
        ),
    )
    speed: float = Field(
        default=1.0,
        description=(
            "Speaking-rate multiplier (1.0 = engine default). Engines without a "
            "speed knob (``tts_features.speed`` false) ignore this field silently."
        ),
    )
    reference: VoiceReferenceBody | None = Field(
        default=None,
        description=(
            "Optional reference-audio voice clone. Consumed only by engines "
            "whose ``tts_features.cloning`` is true; other engines ignore it."
        ),
    )


class TtsFeaturesResponse(BaseModel):
    """Capability flags the active TTS adapter advertises (see
    :class:`ports.TtsFeatures`). Apps read these to render only the controls a
    backend honours — the voice-reference panel keys off ``cloning``, the speed
    slider off ``speed``, the voice picker off ``named_voices``."""

    cloning: bool = Field(
        ...,
        description="Engine honours the ``reference`` field for voice cloning.",
    )
    speed: bool = Field(..., description="Engine honours the ``speed`` multiplier.")
    named_voices: bool = Field(
        ...,
        description="Engine exposes a catalog of named voice ids via ``GET /voices``.",
    )


class HealthResponse(BaseModel):
    """JSON body for ``GET /health``."""

    tts: str = Field(..., description="TTS engine status: ``ready`` or ``unavailable``.")
    stt: str = Field(..., description="STT engine status: ``ready`` or ``unavailable``.")
    tts_backend: str | None = Field(
        default=None,
        description=(
            "Name of the loaded TTS adapter (e.g. ``kokoro``); ``null`` when unavailable."
        ),
    )
    stt_backend: str | None = Field(
        default=None,
        description=(
            "Name of the loaded STT adapter (e.g. ``whisper``); ``null`` when unavailable."
        ),
    )
    tts_features: TtsFeaturesResponse | None = Field(
        default=None,
        description=(
            "Capability metaconfig of the active TTS adapter; ``null`` when "
            "TTS is unavailable. Apps render controls conditionally off these."
        ),
    )


@app.get("/health", response_model=HealthResponse)
def get_health(request: Request) -> HealthResponse:
    """Report which inference subsystems are ready, which adapters are bound,
    and the active TTS adapter's capability metaconfig."""
    tts: TtsEngine | None = getattr(request.app.state, "tts", None)
    stt: SttEngine | None = getattr(request.app.state, "stt", None)
    return HealthResponse(
        tts="ready" if tts is not None else "unavailable",
        stt="ready" if stt is not None else "unavailable",
        tts_backend=tts.name if tts is not None else None,
        stt_backend=stt.name if stt is not None else None,
        tts_features=(
            TtsFeaturesResponse(
                cloning=tts.features.cloning,
                speed=tts.features.speed,
                named_voices=tts.features.named_voices,
            )
            if tts is not None
            else None
        ),
    )


class VoicesResponse(BaseModel):
    """Voice ids the active TTS engine accepts, and the one it uses by default."""

    voices: list[str]
    default: str


def resolve_voice(engine: TtsEngine, requested: str | None) -> Result[str, Exception]:
    """Map a requested voice id to one ``engine`` accepts.

    Case-insensitive match against :meth:`TtsEngine.voices`. ``None`` or an
    unknown id resolves to ``engine.default_voice``; an unknown id also logs a
    warning, except on engines without named voices, which ignore the id.
    """
    if requested is None:
        return Ok(engine.default_voice)

    def pick(ids: list[str]) -> str:
        found = {i.lower(): i for i in ids}.get(requested.lower())
        if found is None:
            if engine.features.named_voices:
                _log.warning("Unknown voice %r; using default %r", requested, engine.default_voice)
            return engine.default_voice
        return found

    return engine.voices().map(lambda voices: pick([v.id for v in voices]))


@app.get("/voices", response_model=VoicesResponse)
def get_voices(request: Request) -> VoicesResponse:
    """List the voice ids the active TTS engine accepts, plus its default.

    Engine-specific: Kokoro returns ``af_*`` / ``am_*`` ids. Engines without a
    named catalog (``tts_features.named_voices`` false) return one sentinel id.
    """
    engine = _tts(request)
    return engine.voices().match(
        ok=lambda voices: VoicesResponse(
            voices=[v.id for v in voices], default=engine.default_voice
        ),
        err=_raise_internal_server_error,
    )


@app.post("/synthesize")
async def synthesize(request: Request, body: SynthesizeRequest) -> Response:
    """Synthesize speech from text using the active TTS engine.

    **Response:** ``audio/wav`` bytes (HTTP 200). Returns 503 when TTS isn't loaded.

    Declared ``async`` even though :meth:`TtsEngine.synthesize` is sync so the
    call runs on the asyncio loop thread (where lifespan loaded the weights)
    rather than a worker thread. CPU backends (Kokoro) don't care, but
    GPU/accelerator backends that pin their compute stream to the loading
    thread would otherwise fault — keeping this ``async`` is the safe default.
    """
    engine = _tts(request)
    reference = (
        VoiceReference(
            audio_path=body.reference.audio_path,
            transcript=body.reference.transcript,
        )
        if body.reference is not None
        else None
    )
    result = resolve_voice(engine, body.voice).and_then(
        lambda voice: engine.synthesize(
            body.text, voice=voice, speed=body.speed, reference=reference
        )
    )
    return result.match(
        ok=lambda audio: Response(content=audio.data, media_type=audio.media_type),
        err=_raise_internal_server_error,
    )


class ElevenLabsVoiceSettings(BaseModel):
    """Subset of ElevenLabs ``voice_settings`` yappr honours. Other fields
    (``stability``, ``similarity_boost``, ``style``, …) are accepted and ignored."""

    speed: float | None = Field(
        default=None,
        description="Speaking-rate multiplier; maps to the engine's ``speed``.",
    )


class ElevenLabsTtsRequest(BaseModel):
    """JSON body for ``POST /v1/text-to-speech/{voice_id}`` (ElevenLabs wire
    format). Unknown fields (``language_code``, ``seed``, …) are ignored."""

    text: str = Field(..., description="Plain text to speak.")
    model_id: str | None = Field(
        default=None,
        description="Accepted for compatibility and ignored; the active engine is used.",
    )
    voice_settings: ElevenLabsVoiceSettings | None = Field(
        default=None,
        description="Only ``speed`` is honoured, and only by engines with a speed knob.",
    )


_ELEVENLABS_AUDIO_CONTENT: dict[str, dict[str, object]] = {
    "audio/pcm": {},
    "audio/wav": {},
    "audio/mpeg": {},
}


@app.post(
    "/v1/text-to-speech/{voice_id}",
    # Plain ``Response`` so FastAPI does not also advertise an application/json 200.
    response_class=Response,
    responses={200: {"content": _ELEVENLABS_AUDIO_CONTENT, "description": "Encoded audio."}},
)
async def elevenlabs_text_to_speech(
    request: Request,
    voice_id: str,
    body: ElevenLabsTtsRequest,
    output_format: Annotated[
        str,
        Query(
            description=(
                "ElevenLabs output format: ``pcm_<rate>`` (raw s16le mono, no header) or "
                "``wav_<rate>`` for rate in 8000/16000/22050/24000/44100/48000, or "
                "``mp3_<rate>_<kbps>`` (22050_32, 24000_48, 44100_32/64/96/128/192)."
            ),
        ),
    ] = DEFAULT_OUTPUT_FORMAT,
) -> Response:
    """ElevenLabs-compatible text-to-speech: point an ElevenLabs client at this
    server by swapping its base URL.

    ``voice_id`` is resolved exactly like ``POST /synthesize``'s ``voice``:
    foreign ElevenLabs ids fall back to the engine's default voice. ``xi-api-key`` is accepted
    and ignored. **Response:** audio bytes in ``output_format`` (HTTP 200);
    422 for an unsupported format, 503 when TTS isn't loaded, 500 when
    synthesis fails. ``async`` for the same reason as ``/synthesize``.
    """
    fmt = OUTPUT_FORMATS.get(output_format)
    if fmt is None:
        # Same shape as FastAPI's own validation errors (HTTPValidationError).
        raise HTTPException(
            status_code=422,
            detail=[
                {
                    "loc": ["query", "output_format"],
                    "msg": (
                        f"Unsupported output_format {output_format!r}. "
                        f"Supported: {', '.join(OUTPUT_FORMATS)}."
                    ),
                    "type": "value_error",
                }
            ],
        )
    engine = _tts(request)
    speed = body.voice_settings.speed if body.voice_settings else None
    result = (
        resolve_voice(engine, voice_id)
        .and_then(
            lambda voice: engine.synthesize(
                body.text, voice=voice, speed=speed if speed is not None else 1.0
            )
        )
        .and_then(lambda audio: encode(audio.data, fmt))
    )
    return result.match(
        ok=lambda data: Response(content=data, media_type=fmt.media_type),
        err=_raise_internal_server_error,
    )


@app.get("/v1/voices")
def get_elevenlabs_voices(request: Request) -> Response:
    """List voices in the ElevenLabs shape:
    ``{"voices": [{"voice_id": "<id>", "name": "<label or id>"}, …]}``."""
    engine = _tts(request)
    return engine.voices().match(
        ok=lambda voices: JSONResponse(
            content={"voices": [{"voice_id": v.id, "name": v.label or v.id} for v in voices]},
        ),
        err=_raise_internal_server_error,
    )


@app.post("/transcribe")
async def transcribe(
    request: Request,
    file: Annotated[
        UploadFile,
        File(
            description=(
                "Audio upload (e.g. WAV). Transcribed with the active STT engine "
                "(``faster-whisper small.en`` by default)."
            ),
        ),
    ],
) -> Response:
    """Transcribe uploaded audio to text and language metadata.

    **Response:** JSON ``{text, language, probability}``. Returns 503 if STT is unavailable.
    """
    engine = _stt(request)
    content = await file.read()
    result = await engine.transcribe(content, filename=file.filename)
    return result.match(
        ok=lambda t: JSONResponse(
            content={"text": t.text, "language": t.language, "probability": t.confidence},
        ),
        err=_raise_transcribe_error,
    )


@app.post("/shutdown")
def shutdown() -> JSONResponse:
    """Hard-kill the sidecar from another shell when SIGINT is wedged.

    A long-running native generation can block the Python interpreter for its
    whole duration, so SIGINT queues until the gen finishes — and on
    pathological inputs that's never. Hitting this route schedules
    ``os._exit(0)`` on a short delay so the HTTP response can flush first,
    then bypasses the interpreter shutdown machinery entirely.

    Trigger it with::

        curl -XPOST http://127.0.0.1:8000/shutdown
    """
    _log.info("Shutdown requested via /shutdown")
    threading.Timer(0.1, lambda: os._exit(0)).start()
    return JSONResponse(content={"status": "shutting down"}, status_code=202)


def _raise_internal_server_error(exc: Exception) -> NoReturn:
    """Log *exc* and return a generic 500 (never echo exception text to clients)."""
    _log.exception("Request failed", exc_info=exc)
    raise HTTPException(status_code=500, detail="Internal server error")


def _raise_transcribe_error(exc: Exception) -> NoReturn:
    if isinstance(exc, RuntimeError) and "not loaded" in str(exc):
        _log.info("STT model not loaded")
        raise HTTPException(status_code=503, detail="Speech-to-text is unavailable.")
    _log.exception("Transcription failed", exc_info=exc)
    raise HTTPException(status_code=500, detail="Internal server error")


if __name__ == "__main__":
    # Loopback by default; use `uvicorn server:app --host 0.0.0.0` for LAN access.
    uvicorn.run(app, host="127.0.0.1", port=8000)
