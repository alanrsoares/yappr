"""FastAPI driver adapter.

Routes are thin: they pull the configured engine from ``app.state``, translate
the wire format, call :mod:`speech` (TTS) or the port (STT), and map the
:class:`result.Result` to an HTTP response. All model/runtime specifics live
behind ports in :mod:`adapters`.

Route + schema docstrings below are the **source of truth** for OpenAPI (see
``python/export_openapi.py`` → ``openapi.json``, which the TS zod contract test
checks).
"""

from __future__ import annotations

import asyncio
import base64
import hmac
import logging
import os
import threading
import time
import warnings
from contextlib import asynccontextmanager
from pathlib import Path
from typing import TYPE_CHECKING, Annotated, Literal, NoReturn
from weakref import WeakKeyDictionary

import uvicorn
from fastapi import FastAPI, File, Form, HTTPException, Query, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, Response, StreamingResponse
from pydantic import BaseModel, Field, FiniteFloat, TypeAdapter, ValidationError

import composition
import diarization
import speech
from codec import DEFAULT_OUTPUT_FORMAT, OUTPUT_FORMATS, OutputFormat
from config import load_settings
from narration import Narration
from ports import Diarizer, SttEngine, TtsEngine, VoiceReference
from result import Err, Ok
from voices import InvalidSampleError, VoiceStore, decode_sample

if TYPE_CHECKING:
    from collections.abc import AsyncIterator, Awaitable, Callable, Iterator

    from result import Result

warnings.filterwarnings("ignore", category=UserWarning)
warnings.filterwarnings("ignore", category=FutureWarning)

_log = logging.getLogger(__name__)


def _format_load_error(exc: Exception) -> str:
    detail = str(exc).strip()
    return f"{type(exc).__name__}: {detail}" if detail else type(exc).__name__


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    settings = load_settings()
    app.state.api_key = settings.api_key
    app.state.narration = composition.build_narration(settings)
    app.state.voices = VoiceStore(Path(settings.voices_dir).expanduser())
    if settings.test:
        app.state.tts = None
        app.state.stt = None
        app.state.diarizer = None
        app.state.tts_error = None
        app.state.stt_error = None
        yield
        return
    tts_res = composition.build_tts(settings)
    app.state.tts = tts_res.value if isinstance(tts_res, Ok) else None
    app.state.tts_error = None if isinstance(tts_res, Ok) else _format_load_error(tts_res.error)
    stt_res = composition.build_stt(settings)
    app.state.stt = stt_res.value if isinstance(stt_res, Ok) else None
    app.state.stt_error = None if isinstance(stt_res, Ok) else _format_load_error(stt_res.error)
    app.state.diarizer = composition.build_diarizer(settings)
    if app.state.tts is not None:
        # Warm-up on the loop thread (see /synthesize): the first real request skips
        # one-time compile/shader setup. A failure only logs; the routes report it.
        _log.info("Warming up TTS…")
        start = time.perf_counter()
        warm_up = speech.synthesize(app.state.tts, "Ready.", narration=app.state.narration)
        if isinstance(warm_up, Err):
            _log.warning("TTS warm-up failed: %s", warm_up.error)
        else:
            _log.info("TTS warm (%.1fs).", time.perf_counter() - start)
    yield


app = FastAPI(title="Yappr inference sidecar (TTS + STT)", lifespan=lifespan)

# Liveness probes and the API docs stay open when an API key is set.
_OPEN_PATHS = frozenset({"/health", "/docs", "/openapi.json", "/docs/oauth2-redirect"})


def _presented_key(request: Request) -> str:
    auth = request.headers.get("authorization", "")
    scheme, _, token = auth.partition(" ")
    if scheme.lower() == "bearer" and token:
        return token.strip()
    return request.headers.get("xi-api-key", "")


def _is_authorized(request: Request) -> bool:
    key: str | None = getattr(request.app.state, "api_key", None)
    if not key:
        return True
    return hmac.compare_digest(_presented_key(request).encode(), key.encode())


@app.middleware("http")
async def require_api_key(
    request: Request, call_next: Callable[[Request], Awaitable[Response]]
) -> Response:
    """With ``api_key`` set, reject requests that don't present it (401).

    Registered before CORS, so CORS wraps it: preflights pass and a 401 still
    carries the CORS headers a browser needs to read it.
    """
    if (
        request.method != "OPTIONS"
        and request.url.path not in _OPEN_PATHS
        and not _is_authorized(request)
    ):
        return JSONResponse(status_code=401, content={"detail": "Invalid or missing API key."})
    return await call_next(request)


# Loopback by default (``host`` setting). Off loopback, set ``api_key``: the
# permissive CORS policy below is safe only because a key or loopback gates access.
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


def _narration(request: Request) -> Narration:
    narration: Narration = getattr(request.app.state, "narration", None) or Narration()
    return narration


def _voice(request: Request, voice_id: str) -> tuple[str | None, VoiceReference | None]:
    """Split an ElevenLabs ``voice_id`` into an engine voice and a reference:
    a cloned voice (``POST /v1/voices/add``) speaks through its reference clip."""
    store: VoiceStore = request.app.state.voices
    cloned = store.get(voice_id)
    return (None, cloned.reference) if cloned else (voice_id, None)


def _is_engine_voice(engine: TtsEngine, voice_id: str) -> bool:
    return engine.voices().match(
        ok=lambda voices: any(v.id == voice_id for v in voices),
        err=lambda _: False,
    )


def _stt(request: Request) -> SttEngine:
    engine: SttEngine | None = getattr(request.app.state, "stt", None)
    if engine is None:
        raise HTTPException(status_code=503, detail="Speech-to-text is unavailable.")
    return engine


def _diarizer(request: Request) -> Diarizer | None:
    diarizer: Diarizer | None = getattr(request.app.state, "diarizer", None)
    return diarizer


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
    design: str | None = Field(
        default=None,
        min_length=1,
        max_length=500,
        description=(
            "Natural-language description of the voice to speak in, e.g. "
            '"A warm, unhurried older woman." Consumed only by engines whose '
            "``tts_features.design`` is true; others ignore it. A ``reference`` "
            "wins over it."
        ),
    )


class TtsFeaturesResponse(BaseModel):
    """Capability flags the active TTS adapter advertises (see
        :class:`ports.TtsFeatures`). Apps read these to render only the controls a
        backend honours — the voice-reference panel keys off ``cloning``, the speed
        slider off ``speed``, the voice picker off ``named_voices``, a voice
    description field off ``design``."""

    cloning: bool = Field(
        ...,
        description="Engine honours the ``reference`` field for voice cloning.",
    )
    speed: bool = Field(..., description="Engine honours the ``speed`` multiplier.")
    named_voices: bool = Field(
        ...,
        description="Engine exposes a catalog of named voice ids via ``GET /voices``.",
    )
    design: bool = Field(
        ...,
        description="Engine honours the ``design`` field (a voice described in words).",
    )


class SttFeaturesResponse(BaseModel):
    """Capability flags of speech-to-text on this server."""

    diarization: bool = Field(
        ...,
        description="``POST /transcribe`` honours the ``speakers`` field (speaker labels).",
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
    stt_features: SttFeaturesResponse | None = Field(
        default=None,
        description="Speech-to-text capability flags; ``null`` when STT is unavailable.",
    )
    tts_error: str | None = Field(
        default=None,
        description="Reason the TTS engine failed to load; ``null`` when ready.",
    )
    stt_error: str | None = Field(
        default=None,
        description="Reason the STT engine failed to load; ``null`` when ready.",
    )


@app.get("/health", response_model=HealthResponse)
def get_health(request: Request) -> HealthResponse:
    """Report which inference subsystems are ready, which adapters are bound,
    and the active TTS adapter's capability metaconfig."""
    tts: TtsEngine | None = getattr(request.app.state, "tts", None)
    stt: SttEngine | None = getattr(request.app.state, "stt", None)
    tts_error: str | None = getattr(request.app.state, "tts_error", None)
    stt_error: str | None = getattr(request.app.state, "stt_error", None)
    include_errors = _is_authorized(request)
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
                design=tts.features.design,
            )
            if tts is not None
            else None
        ),
        stt_features=(
            SttFeaturesResponse(diarization=_diarizer(request) is not None)
            if stt is not None
            else None
        ),
        tts_error=None if (tts is not None or not include_errors) else tts_error,
        stt_error=None if (stt is not None or not include_errors) else stt_error,
    )


class VoicesResponse(BaseModel):
    """Voice ids the active TTS engine accepts, and the one it uses by default."""

    voices: list[str]
    default: str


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
    async with _tts_lock():
        result = speech.synthesize(
            engine,
            body.text,
            voice=body.voice,
            speed=body.speed,
            reference=reference,
            design=body.design,
            narration=_narration(request),
        )
    return result.match(
        ok=lambda data: Response(content=data, media_type="audio/wav"),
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


def _output_format(output_format: str) -> OutputFormat:
    """Look up an ElevenLabs ``output_format``, or raise a 422 shaped like
    FastAPI's own validation errors (HTTPValidationError)."""
    fmt = OUTPUT_FORMATS.get(output_format)
    if fmt is None:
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
    return fmt


_OUTPUT_FORMAT_QUERY = Query(
    description=(
        "ElevenLabs output format: ``pcm_<rate>`` (raw s16le mono, no header) or "
        "``wav_<rate>`` for rate in 8000/16000/22050/24000/44100/48000, or "
        "``mp3_<rate>_<kbps>`` (22050_32, 24000_48, 44100_32/64/96/128/192)."
    ),
)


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
    output_format: Annotated[str, _OUTPUT_FORMAT_QUERY] = DEFAULT_OUTPUT_FORMAT,
    strict: Annotated[
        bool,
        Query(description="404 for an unknown ``voice_id`` instead of the default voice."),
    ] = False,
) -> Response:
    """ElevenLabs-compatible text-to-speech: point an ElevenLabs client at this
    server by swapping its base URL.

    ``voice_id`` is resolved exactly like ``POST /synthesize``'s ``voice``:
    foreign ElevenLabs ids fall back to the engine's default voice, unless
    ``?strict=1``. ``xi-api-key`` is accepted and ignored. **Response:** audio
    bytes in ``output_format`` (HTTP 200); 404 for an unknown voice with
    ``strict``; 422 for an unsupported format, 503 when TTS isn't loaded, 500
    when synthesis fails. ``async`` for the same reason as ``/synthesize``.
    """
    fmt = _output_format(output_format)
    engine = _tts(request)
    speed = body.voice_settings.speed if body.voice_settings else None
    voice, reference = _voice(request, voice_id)
    if strict and reference is None and not _is_engine_voice(engine, voice_id):
        raise HTTPException(status_code=404, detail="Voice not found.")
    async with _tts_lock():
        result = speech.synthesize(
            engine,
            body.text,
            voice=voice,
            speed=speed,
            reference=reference,
            fmt=fmt,
            narration=_narration(request),
        )
    return result.match(
        ok=lambda data: Response(content=data, media_type=fmt.media_type),
        err=_raise_internal_server_error,
    )


class ElevenLabsAlignment(BaseModel):
    """Per-character timings, in seconds. yappr estimates them by spreading the
    characters evenly over the clip: no engine reports real timings."""

    characters: list[str]
    character_start_times_seconds: list[float]
    character_end_times_seconds: list[float]


class ElevenLabsTimestampsResponse(BaseModel):
    """JSON body of ``POST /v1/text-to-speech/{voice_id}/with-timestamps``."""

    audio_base64: str = Field(..., description="Audio in ``output_format``, base64-encoded.")
    alignment: ElevenLabsAlignment = Field(..., description="Timings of the request text.")
    normalized_alignment: ElevenLabsAlignment = Field(
        ..., description="Same as ``alignment``: yappr speaks the text as given."
    )


@app.post(
    "/v1/text-to-speech/{voice_id}/with-timestamps",
    response_model=ElevenLabsTimestampsResponse,
)
async def elevenlabs_text_to_speech_with_timestamps(
    request: Request,
    voice_id: str,
    body: ElevenLabsTtsRequest,
    output_format: Annotated[str, _OUTPUT_FORMAT_QUERY] = DEFAULT_OUTPUT_FORMAT,
) -> ElevenLabsTimestampsResponse:
    """``POST /v1/text-to-speech/{voice_id}`` with character timings: same body,
    voices, formats and errors, but the audio comes base64-encoded in JSON.

    The timings are **estimates**: characters are spread evenly over the clip,
    so they drift around pauses. Good enough for rough captions or highlighting.
    """
    fmt = _output_format(output_format)
    engine = _tts(request)
    speed = body.voice_settings.speed if body.voice_settings else None
    voice, reference = _voice(request, voice_id)
    async with _tts_lock():
        result = speech.synthesize_with_alignment(
            engine,
            body.text,
            voice=voice,
            speed=speed,
            reference=reference,
            fmt=fmt,
            narration=_narration(request),
        )
    data, timings = result.match(ok=lambda r: r, err=_raise_internal_server_error)
    alignment = ElevenLabsAlignment(
        characters=timings.characters,
        character_start_times_seconds=timings.starts,
        character_end_times_seconds=timings.ends,
    )
    return ElevenLabsTimestampsResponse(
        audio_base64=base64.b64encode(data).decode("ascii"),
        alignment=alignment,
        normalized_alignment=alignment,
    )


@app.post(
    "/v1/text-to-speech/{voice_id}/stream",
    response_class=StreamingResponse,
    responses={
        200: {"content": _ELEVENLABS_AUDIO_CONTENT, "description": "Encoded audio, streamed."}
    },
)
async def elevenlabs_text_to_speech_stream(
    request: Request,
    voice_id: str,
    body: ElevenLabsTtsRequest,
    output_format: Annotated[str, _OUTPUT_FORMAT_QUERY] = DEFAULT_OUTPUT_FORMAT,
) -> StreamingResponse:
    """Streaming variant of ``POST /v1/text-to-speech/{voice_id}``: same body,
    voices and formats, but audio is sent as the engine renders it.

    Errors before the first audio piece are 422/503/500 as on the non-stream
    route; a failure after that ends the stream early (logged).
    """
    fmt = _output_format(output_format)
    engine = _tts(request)
    speed = body.voice_settings.speed if body.voice_settings else None
    narration = _narration(request)
    voice, reference = _voice(request, voice_id)
    stream = _serialized_stream(
        lambda: speech.synthesize_stream(
            engine,
            body.text,
            voice=voice,
            speed=speed,
            reference=reference,
            fmt=fmt,
            narration=narration,
        )
    )
    await anext(stream)  # waits its turn, renders the first piece; a failure is a 500 here
    return StreamingResponse(stream, media_type=fmt.media_type)


# One TTS synthesis/stream at a time per event loop: Qwen3's streaming decoder
# keeps state on the shared model, and HTTP-backed engines (Breeze) hold a sync
# lock across a stream, so interleaving a non-stream route with a suspended
# stream on the same event loop would corrupt state or deadlock.
_TTS_LOCKS: WeakKeyDictionary[asyncio.AbstractEventLoop, asyncio.Lock] = WeakKeyDictionary()


def _tts_lock() -> asyncio.Lock:
    loop = asyncio.get_running_loop()
    lock = _TTS_LOCKS.get(loop)
    if lock is None:
        lock = asyncio.Lock()
        _TTS_LOCKS[loop] = lock
    return lock


async def _serialized_stream(
    start: Callable[[], Result[Iterator[bytes], Exception]],
) -> AsyncIterator[bytes]:
    """Hold the per-loop TTS lock from the first piece to the end of the stream.

    Yields ``b""`` once the first piece is ready, so the route can turn an
    up-front failure into a 500 before the response starts. Pieces are pulled
    on the loop thread: Starlette would iterate a sync iterator on a worker
    thread, which MLX engines cannot use (see ``/synthesize``). If the client
    disconnects, closing this generator releases the lock.
    """
    async with _tts_lock():
        chunks = start().match(ok=lambda c: c, err=_raise_internal_server_error)
        first = next(chunks, b"")  # opens the encoder, so its failure is a 500 too
        yield b""
        if first:
            yield first
        for chunk in chunks:
            if chunk:
                yield chunk


class DialogueInput(BaseModel):
    """One turn of a dialogue: the text and the voice that speaks it."""

    text: str = Field(..., min_length=1, description="Plain text for this turn.")
    voice_id: str = Field(
        ...,
        description=(
            "Voice id for this turn, resolved like ``/v1/text-to-speech/{voice_id}``: "
            "unknown ids use the engine's default voice."
        ),
    )


class ElevenLabsDialogueRequest(BaseModel):
    """JSON body for ``POST /v1/text-to-dialogue`` (ElevenLabs wire format).
    Unknown fields (``settings``, ``seed``, …) are ignored."""

    inputs: list[DialogueInput] = Field(..., min_length=1, description="Turns in speaking order.")
    model_id: str | None = Field(
        default=None,
        description="Accepted for compatibility and ignored; the active engine is used.",
    )


@app.post(
    "/v1/text-to-dialogue",
    response_class=Response,
    responses={200: {"content": _ELEVENLABS_AUDIO_CONTENT, "description": "Encoded audio."}},
)
async def elevenlabs_text_to_dialogue(
    request: Request,
    body: ElevenLabsDialogueRequest,
    output_format: Annotated[str, _OUTPUT_FORMAT_QUERY] = DEFAULT_OUTPUT_FORMAT,
) -> Response:
    """ElevenLabs-compatible dialogue: render each turn in its own voice and
    return one clip, turns separated by a short pause.

    Turns get the same narration policy as ``/v1/text-to-speech`` (respelling,
    trim, pace); loudness is set once over the whole clip. **Response:** audio
    bytes in ``output_format`` (HTTP 200); 422 for an unsupported format or no
    turns, 503 when TTS isn't loaded, 500 when a turn fails. ``async`` for the
    same reason as ``/synthesize``.
    """
    fmt = _output_format(output_format)
    engine = _tts(request)
    turns = [(turn.text, *_voice(request, turn.voice_id)) for turn in body.inputs]
    async with _tts_lock():
        result = speech.dialogue(engine, turns, fmt=fmt, narration=_narration(request))
    return result.match(
        ok=lambda data: Response(content=data, media_type=fmt.media_type),
        err=_raise_internal_server_error,
    )


class ElevenLabsVoice(BaseModel):
    """Voice entry returned by ``GET /v1/voices``."""

    voice_id: str = Field(..., description="Voice id accepted by TTS and dialogue routes.")
    name: str = Field(..., description="Display name of the voice.")
    source: Literal["engine", "cloned"] = Field(
        ..., description="``engine`` for built-in voices, ``cloned`` for saved voices."
    )
    transcript: str | None = Field(
        default=None, description="Reference clip transcript (saved voices only)."
    )
    design: str | None = Field(
        default=None, description="Originating voice design prompt (frozen design voices only)."
    )


class ElevenLabsVoicesResponse(BaseModel):
    """JSON body for ``GET /v1/voices``."""

    voices: list[ElevenLabsVoice]


class AddVoiceResponse(BaseModel):
    """JSON body for ``POST /v1/voices/add``."""

    voice_id: str
    requires_verification: bool


class DeleteVoiceResponse(BaseModel):
    """JSON body for ``DELETE /v1/voices/{voice_id}``."""

    status: str


@app.get(
    "/v1/voices",
    response_model=ElevenLabsVoicesResponse,
    response_model_exclude_none=True,
)
def get_elevenlabs_voices(
    request: Request,
    all_voices: Annotated[
        bool,
        Query(
            alias="all",
            description="Include saved voices even when the active TTS engine cannot clone.",
        ),
    ] = False,
    metadata: Annotated[
        bool,
        Query(description="Include saved voices' ``transcript`` and ``design`` (Studio)."),
    ] = False,
) -> ElevenLabsVoicesResponse:
    """List voices in the ElevenLabs shape:
    ``{"voices": [{"voice_id", "name", "source", "transcript"?, "design"?}, …]}``.
    Cloned voices (``POST /v1/voices/add``) follow the engine's own when the
    engine can clone or when ``?all=1`` is passed. ``transcript`` and ``design``
    are only returned with ``?metadata=1``."""
    engine = _tts(request)
    store: VoiceStore = request.app.state.voices
    cloned = store.list() if (all_voices or engine.features.cloning) else []
    return engine.voices().match(
        ok=lambda voices: ElevenLabsVoicesResponse(
            voices=[
                ElevenLabsVoice(voice_id=v.id, name=v.label or v.id, source="engine")
                for v in voices
            ]
            + [
                ElevenLabsVoice(
                    voice_id=v.id,
                    name=v.name,
                    source="cloned",
                    transcript=v.reference.transcript if metadata else None,
                    design=v.design if metadata else None,
                )
                for v in cloned
            ]
        ),
        err=_raise_internal_server_error,
    )


@app.post("/v1/voices/add", response_model=AddVoiceResponse)
async def elevenlabs_add_voice(
    request: Request,
    name: Annotated[str, Form(min_length=1, description="Display name of the voice.")],
    files: Annotated[
        list[UploadFile],
        File(
            description=(
                "Audio sample of the speaker (5-10 s of clear speech is typical). "
                "Only the first file is used."
            ),
        ),
    ],
    transcript: Annotated[
        str | None,
        Form(
            description=(
                "Optional transcript of the reference clip. When non-empty, skips STT "
                "and saves this transcript directly."
            ),
        ),
    ] = None,
    design: Annotated[
        str | None,
        Form(description="Optional originating voice design prompt persisted alongside the voice."),
    ] = None,
) -> AddVoiceResponse:
    """ElevenLabs-compatible instant voice cloning. Other form fields
    (``description``, ``labels``, ``remove_background_noise``) are ignored.

    When ``transcript`` is omitted, the first sample is transcribed with the
    active STT engine; otherwise the provided transcript is saved directly.
    Use the returned ``voice_id`` on the text-to-speech and dialogue routes.

    **Response:** JSON ``{voice_id, requires_verification: false}``. 422 when
    the engine can't clone, or the sample is unreadable or has no speech; 503
    when TTS isn't loaded (or STT isn't loaded and ``transcript`` was omitted);
    500 when transcription or saving fails.
    """
    if not _tts(request).features.cloning:
        raise HTTPException(status_code=422, detail="The active TTS engine can't clone voices.")
    provided_transcript = transcript.strip() if transcript else ""
    stt = None if provided_transcript else _stt(request)
    store: VoiceStore = request.app.state.voices
    upload = files[0]
    audio = await upload.read()
    decoded = decode_sample(audio)
    if isinstance(decoded, Err):
        _raise_add_voice_error(decoded.error)
    if provided_transcript:
        saved = store.add(name, decoded.value, provided_transcript, design=design)
    else:
        assert stt is not None
        transcription = await stt.transcribe(audio, filename=upload.filename)
        saved = transcription.and_then(
            lambda t: store.add(name, decoded.value, t.text, design=design)
        )
    return saved.match(
        ok=lambda v: AddVoiceResponse(voice_id=v.id, requires_verification=False),
        err=_raise_add_voice_error,
    )


@app.get(
    "/v1/voices/{voice_id}/sample",
    response_class=Response,
    responses={200: {"content": {"audio/wav": {}}, "description": "Reference WAV sample."}},
)
def elevenlabs_voice_sample(request: Request, voice_id: str) -> Response:
    """Return the saved ``reference.wav`` for a cloned voice (404 if absent)."""
    store: VoiceStore = request.app.state.voices
    sample_path = store.sample_path(voice_id)
    if sample_path is None:
        raise HTTPException(status_code=404, detail="Voice sample not found.")
    try:
        content = sample_path.read_bytes()
    except FileNotFoundError:
        # A concurrent delete can remove the file after the existence check.
        raise HTTPException(status_code=404, detail="Voice sample not found.") from None
    return Response(content=content, media_type="audio/wav")


@app.delete("/v1/voices/{voice_id}", response_model=DeleteVoiceResponse)
def elevenlabs_delete_voice(request: Request, voice_id: str) -> DeleteVoiceResponse:
    """Delete a voice added with ``POST /v1/voices/add``.

    **Response:** JSON ``{"status": "ok"}``. 404 when no added voice has this
    id (engine voices can't be deleted); 500 when the delete fails.
    """
    store: VoiceStore = request.app.state.voices
    removed = store.remove(voice_id).match(ok=lambda found: found, err=_raise_internal_server_error)
    if not removed:
        raise HTTPException(status_code=404, detail="Voice not found.")
    return DeleteVoiceResponse(status="ok")


def _raise_add_voice_error(exc: Exception) -> NoReturn:
    if isinstance(exc, InvalidSampleError):
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    _raise_internal_server_error(exc)


class TranscriptSegment(BaseModel):
    """Consecutive words of one speaker."""

    speaker: int = Field(..., description="Speaker number, from 1.")
    start: float = Field(..., description="Seconds from the start of the upload.")
    end: float = Field(..., description="Seconds from the start of the upload.")
    text: str


class TranscribeResponse(BaseModel):
    """JSON body for ``POST /transcribe``."""

    text: str = Field(..., description="The whole transcript.")
    language: str = Field(..., description="Detected language; empty when not reported.")
    probability: float = Field(..., description="Language confidence; 0 when not reported.")
    segments: list[TranscriptSegment] | None = Field(
        default=None,
        description=(
            "The transcript by speaker. Absent unless ``speakers`` was sent and "
            "``stt_features.diarization`` is true. Empty when labelling failed."
        ),
    )
    speakers: list[list[float]] | None = Field(
        default=None,
        description=(
            "Voiceprints of every speaker so far, in number order. Send them back as "
            "``speakers`` with the next chunk of the recording."
        ),
    )


_VOICEPRINTS = TypeAdapter(list[list[FiniteFloat]])


def _parse_voiceprints(raw: str) -> list[diarization.Voiceprint]:
    try:
        return [tuple(v) for v in _VOICEPRINTS.validate_json(raw)]
    except ValidationError as exc:
        raise HTTPException(
            status_code=422, detail="``speakers`` must be a JSON array of number arrays."
        ) from exc


@app.post("/transcribe", response_model=TranscribeResponse, response_model_exclude_none=True)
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
    speakers: Annotated[
        str | None,
        Form(
            description=(
                "Send to label speakers: ``[]`` for a new recording, or the ``speakers`` of "
                "the previous response so the numbers stay the same across chunks. Ignored "
                "when ``stt_features.diarization`` is false."
            ),
        ),
    ] = None,
) -> TranscribeResponse:
    """Transcribe uploaded audio to text and language metadata.

    **Response:** JSON ``{text, language, probability}``, plus ``segments`` and
    ``speakers`` when speaker labels were asked for. 503 when STT is unavailable,
    422 when ``speakers`` is malformed, 500 when transcription fails.
    """
    engine = _stt(request)
    diarizer = _diarizer(request)
    known = _parse_voiceprints(speakers) if speakers is not None else None
    content = await file.read()
    if known is None or diarizer is None:
        plain = await engine.transcribe(content, filename=file.filename)
        return plain.match(
            ok=lambda t: TranscribeResponse(
                text=t.text, language=t.language, probability=t.confidence
            ),
            err=_raise_internal_server_error,
        )
    labelled = await diarization.transcribe(
        engine, diarizer, content, filename=file.filename, known=known
    )
    return labelled.match(
        ok=lambda s: TranscribeResponse(
            text=s.transcription.text,
            language=s.transcription.language,
            probability=s.transcription.confidence,
            segments=[
                TranscriptSegment(speaker=g.speaker, start=g.start, end=g.end, text=g.text)
                for g in s.segments
            ],
            speakers=[list(v) for v in s.voiceprints],
        ),
        err=_raise_transcribe_error,
    )


def _raise_transcribe_error(exc: Exception) -> NoReturn:
    if isinstance(exc, diarization.VoiceprintError):
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    _raise_internal_server_error(exc)


@app.post("/v1/speech-to-text")
async def elevenlabs_speech_to_text(
    request: Request,
    file: Annotated[UploadFile, File(description="Audio upload (e.g. WAV, MP3).")],
    model_id: Annotated[  # noqa: ARG001 - documented in OpenAPI, ignored
        str | None,
        Form(description="Accepted for compatibility and ignored; the active engine is used."),
    ] = None,
) -> Response:
    """ElevenLabs-compatible speech-to-text. Other form fields are ignored.

    **Response:** JSON ``{text, language_code, language_probability, words}``.
    ``words`` is always empty: this route does not ask for word timings. 503 when STT
    isn't loaded, 500 when transcription fails.
    """
    engine = _stt(request)
    content = await file.read()
    result = await engine.transcribe(content, filename=file.filename)
    return result.match(
        ok=lambda t: JSONResponse(
            content={
                "text": t.text,
                "language_code": t.language,
                "language_probability": t.confidence,
                "words": [],
            },
        ),
        err=_raise_internal_server_error,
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


_LOOPBACK = frozenset({"127.0.0.1", "localhost", "::1"})

if __name__ == "__main__":
    # Without this, the INFO startup progress (model loads, warm-up) is never shown.
    logging.basicConfig(level=logging.INFO, format="%(levelname)s:     %(message)s")
    logging.getLogger("httpx").setLevel(logging.WARNING)  # HF hub revision checks
    settings = load_settings()
    if settings.host not in _LOOPBACK and not settings.api_key:
        _log.warning(
            "Listening on %s with no api_key: anyone on the network can use every route, "
            "including /shutdown. Set YAPPR_API_KEY.",
            settings.host,
        )
    uvicorn.run(app, host=settings.host, port=settings.port)
