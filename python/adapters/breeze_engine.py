"""Breeze TTS 2 adapter (Apple Silicon via ``mlx-audio``, or Linux/CUDA via HTTP).

A 3.5B English and Chinese model with no preset speakers. It designs a voice
from a natural-language instruction, or clones a :class:`ports.VoiceReference`.
Each named voice here is a design instruction. A designed voice changes with
the text and the seed, so the first use of a voice renders one seeded anchor
clip from its instruction, and every later line clones that clip. The voice
then stays the same across sentences, requests and restarts. A request with a
``design`` uses that instruction in place of the voice's, with its own anchor.
A request with a reference clones it and ignores the voice and the design.
Output is 24 kHz. ``speed`` is ignored. Inline vocal events such as ``(laugh)``
or ``(sigh)`` work in the text.

The weights are for research and non-commercial use only (the code is Apache 2.0).

On Apple Silicon, install with ``uv sync --extra mlx``. On Linux/CUDA (or to
target a remote GPU), run the upstream PyTorch server
(``python -m breeze_infer.api BreezeBlue/breeze-tts-2 --host 127.0.0.1 --port 7860``)
and set ``breeze_url`` / ``YAPPR_BREEZE_URL``.
"""

from __future__ import annotations

import logging
import re
import threading
import time
from pathlib import Path
from typing import TYPE_CHECKING, Any, Protocol
from urllib.parse import urlparse

import numpy as np

from codec import OutputFormat, encode
from ports import Audio, TtsEngine, TtsFeatures, Voice, VoiceReference, collect
from result import Err, Ok, Result

if TYPE_CHECKING:
    from collections.abc import Iterator, Mapping

_log = logging.getLogger(__name__)

_ANCHOR_TEXT = "Hello! This is my voice. I will read every line you send me just like this."
# Upstream recommends 4 to make the model follow a design instruction closely.
_CFG_SCALE = 4.0
# Every generation is seeded, so a re-render of the same line repeats.
_SEED = 0
_STREAM_INTERVAL_S = 0.5
# Request designs each keep an anchor clip; the oldest goes past this many.
_MAX_ANCHORS = 32
_DEFAULT_SAMPLE_RATE = 24_000
_HEALTH_TIMEOUT_S = 10
_GENERATE_TIMEOUT_S = (10, 300)
_HTTP_CHUNK_BYTES = 4096
_HTTP_BUSY_STATUS = 409
_BUSY_RETRIES = 5
_BUSY_BACKOFF_S = 0.05
# The CUDA server freezes its text-encoder graphs at 512 tokens (about 2,000 English
# or 700 CJK chars) and fails longer lines, so each clone call gets at most this many.
_MAX_CHUNK_CHARS = 600
_SENTENCE_END = re.compile(r"(?<=[.!?;\u3002\uff01\uff1f\uff1b\u2026])\s*")


class _BreezeRuntime(Protocol):
    def design(self, text: str, instruction: str) -> Audio: ...
    def clone(
        self,
        text: str,
        ref_audio: str | Audio,
        ref_text: str,
        *,
        stream: bool,
    ) -> Iterator[Audio]: ...


class BreezeTtsEngine(TtsEngine):
    """Adapter over a Breeze TTS 2 runtime (``mlx-audio`` or upstream HTTP)."""

    name = "breeze"
    features = TtsFeatures(cloning=True, speed=False, named_voices=True, design=True)

    def __init__(self, runtime: _BreezeRuntime, voices: Mapping[str, str]) -> None:
        if not voices:
            msg = "Breeze needs at least one voice (id → design instruction)"
            raise ValueError(msg)
        self._runtime = runtime
        self._voices = dict(voices)
        self.default_voice = next(iter(self._voices))
        # design instruction → (anchor audio, transcript), rendered on first use.
        self._anchors: dict[str, tuple[Audio, str]] = {}

    @classmethod
    def load(
        cls, model_id: str, voices: Mapping[str, str], *, url: str | None = None
    ) -> BreezeTtsEngine:
        runtime = _load_http(url) if url else _load_mlx(model_id)
        return cls(runtime, voices)

    def voices(self) -> Result[list[Voice], Exception]:
        return Ok([Voice(id=v, label=instruction) for v, instruction in self._voices.items()])

    def synthesize(
        self,
        text: str,
        *,
        voice: str,
        speed: float = 1.0,  # noqa: ARG002 — features.speed is False; speech passes 1.0
        reference: VoiceReference | None = None,
        design: str | None = None,
    ) -> Result[Audio, Exception]:
        instruction = design or self._voices[voice]
        return collect(self._generate(text, instruction, reference, stream=False))

    def stream(
        self,
        text: str,
        *,
        voice: str,
        speed: float = 1.0,  # noqa: ARG002 — features.speed is False; speech passes 1.0
        reference: VoiceReference | None = None,
    ) -> Iterator[Result[Audio, Exception]]:
        return self._generate(text, self._voices[voice], reference, stream=True)

    def _anchor(self, instruction: str) -> tuple[Audio, str]:
        if instruction not in self._anchors:
            if len(self._anchors) >= _MAX_ANCHORS:
                del self._anchors[next(iter(self._anchors))]
            _log.info("Designing Breeze voice: %s", instruction)
            self._anchors[instruction] = (
                self._runtime.design(_ANCHOR_TEXT, instruction),
                _ANCHOR_TEXT,
            )
        return self._anchors[instruction]

    def _generate(
        self, text: str, instruction: str, reference: VoiceReference | None, *, stream: bool
    ) -> Iterator[Result[Audio, Exception]]:
        try:
            ref_audio: str | Audio
            if reference is not None:
                ref_audio, ref_text = reference.audio_path, reference.transcript
            else:
                ref_audio, ref_text = self._anchor(instruction)
            for piece in _chunks(text):
                for chunk in self._runtime.clone(piece, ref_audio, ref_text, stream=stream):
                    yield Ok(chunk)
        except Exception as exc:  # noqa: BLE001 — boundary, return Result
            yield Err(exc)


def _chunks(text: str, limit: int = _MAX_CHUNK_CHARS) -> list[str]:
    """Pack whole sentences into pieces of at most ``limit`` chars.

    A sentence longer than ``limit`` splits at spaces, and a word longer than that is cut.
    """
    parts: list[str] = []
    for sentence in filter(None, (s.strip() for s in _SENTENCE_END.split(text))):
        if len(sentence) <= limit:
            parts.append(sentence)
            continue
        for word in sentence.split():
            parts.extend(word[i : i + limit] for i in range(0, len(word), limit))
    pieces: list[str] = []
    for part in parts:
        if pieces and len(pieces[-1]) + 1 + len(part) <= limit:
            pieces[-1] = f"{pieces[-1]} {part}"
        else:
            pieces.append(part)
    return pieces or [text]


class _MlxBreeze:
    """In-process ``mlx_audio`` runtime (Apple Silicon)."""

    def __init__(self, model: Any) -> None:
        self._model = model

    def design(self, text: str, instruction: str) -> Audio:
        pieces = list(
            self._model.generate(
                text=text,
                instruct=instruction,
                cfg_scale=_CFG_SCALE,
                seed=_SEED,
            )
        )
        samples = np.concatenate([np.asarray(r.audio, dtype=np.float32) for r in pieces])
        rate = int(pieces[0].sample_rate) if pieces else _DEFAULT_SAMPLE_RATE
        return Audio(samples=samples, sample_rate=rate)

    def clone(
        self,
        text: str,
        ref_audio: str | Audio,
        ref_text: str,
        *,
        stream: bool,
    ) -> Iterator[Audio]:
        ref = ref_audio.samples if isinstance(ref_audio, Audio) else ref_audio
        kwargs: dict[str, Any] = {"ref_audio": ref, "ref_text": ref_text, "seed": _SEED}
        if stream:
            # About 0.5 s of audio per piece (12.5 codec frames/s) instead of the 2 s default.
            kwargs.update(stream=True, streaming_interval=_STREAM_INTERVAL_S)
        for r in self._model.generate(text=text, **kwargs):
            yield Audio(
                samples=np.asarray(r.audio, dtype=np.float32),
                sample_rate=int(r.sample_rate),
            )


class _HttpBreeze:
    """HTTP client for the upstream PyTorch ``breeze_infer.api`` server."""

    def __init__(self, url: str, session: Any, sample_rate: int = _DEFAULT_SAMPLE_RATE) -> None:
        parsed = urlparse(url)
        if parsed.scheme not in {"http", "https"} or not parsed.netloc:
            msg = f"breeze_url must be an http(s) URL, got {url!r}"
            raise ValueError(msg)
        self._base_url = url.rstrip("/")
        self._session = session
        self._sample_rate = sample_rate
        # Upstream breeze_infer.api is single-request (409 on overlap); serialize locally.
        self._lock = threading.Lock()

    def design(self, text: str, instruction: str) -> Audio:
        data = {
            "text": text,
            "instruction": instruction,
            "cfg_scale": str(_CFG_SCALE),
            "seed": str(_SEED),
        }
        pieces = list(self._post(data, files=None))
        samples = np.concatenate([p.samples for p in pieces])
        rate = pieces[0].sample_rate if pieces else self._sample_rate
        return Audio(samples=samples, sample_rate=rate)

    def clone(
        self,
        text: str,
        ref_audio: str | Audio,
        ref_text: str,
        *,
        stream: bool,  # noqa: ARG002 — upstream /v1/audio/speech always streams s16le PCM
    ) -> Iterator[Audio]:
        data = {"text": text, "ref_text": ref_text, "seed": str(_SEED)}
        files = {"ref_audio": _ref_upload(ref_audio)}
        return self._post(data, files=files)

    def _post(
        self, data: dict[str, str], files: dict[str, tuple[str, bytes, str]] | None
    ) -> Iterator[Audio]:
        with self._lock:
            for attempt in range(_BUSY_RETRIES + 1):
                with self._session.post(
                    f"{self._base_url}/v1/audio/speech",
                    data=data,
                    files=files,
                    stream=True,
                    timeout=_GENERATE_TIMEOUT_S,
                ) as resp:
                    if (
                        getattr(resp, "status_code", None) != _HTTP_BUSY_STATUS
                        or attempt == _BUSY_RETRIES
                    ):
                        resp.raise_for_status()
                        sample_rate = int(resp.headers.get("X-Sample-Rate", self._sample_rate))
                        self._sample_rate = sample_rate
                        carry = b""
                        for raw in resp.iter_content(chunk_size=_HTTP_CHUNK_BYTES):
                            if not raw:
                                continue
                            buf = carry + raw
                            even = len(buf) & ~1
                            carry = buf[even:]
                            if even:
                                samples = (
                                    np.frombuffer(buf[:even], dtype="<i2").astype(np.float32)
                                    / 32768.0
                                )
                                yield Audio(samples=samples, sample_rate=sample_rate)
                        return
                delay = _BUSY_BACKOFF_S * (2**attempt)
                _log.debug(
                    "Breeze upstream busy (409), retrying in %.2fs (%d/%d)",
                    delay,
                    attempt + 1,
                    _BUSY_RETRIES,
                )
                time.sleep(delay)


def _ref_upload(ref_audio: str | Audio) -> tuple[str, bytes, str]:
    if isinstance(ref_audio, str):
        path = Path(ref_audio)
        return (path.name, path.read_bytes(), "application/octet-stream")
    encoded = encode(ref_audio, OutputFormat("wav", ref_audio.sample_rate))
    if isinstance(encoded, Err):
        raise encoded.error
    return ("anchor.wav", encoded.value, "audio/wav")


def _load_mlx(model_id: str) -> _BreezeRuntime:
    from mlx_audio.tts.utils import load_model

    return _MlxBreeze(load_model(model_id))


def _load_http(url: str, *, session: Any | None = None) -> _BreezeRuntime:
    import requests

    sess = session if session is not None else requests.Session()
    client = _HttpBreeze(url, sess)
    resp = sess.get(f"{client._base_url}/health", timeout=_HEALTH_TIMEOUT_S)
    resp.raise_for_status()
    payload = resp.json()
    if isinstance(payload, dict) and isinstance(payload.get("sample_rate"), int):
        client._sample_rate = payload["sample_rate"]
    return client
