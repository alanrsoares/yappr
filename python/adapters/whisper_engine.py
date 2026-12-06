"""Whisper STT adapter.

Wraps :mod:`faster_whisper.WhisperModel` behind :class:`ports.SttEngine`.
Defaults match the historical sidecar tuning: ``small.en`` model on CPU
``int8``, VAD filter on, beam size 1. Device/precision via ``YAPPR_STT_DEVICE`` /
``YAPPR_STT_COMPUTE_TYPE``.
"""

from __future__ import annotations

import asyncio
import os
import tempfile
from typing import TYPE_CHECKING, Any

from codec import decode
from ports import SttEngine, Transcription
from result import Err, Ok, Result

if TYPE_CHECKING:
    from config import Settings

_WHISPER_SAMPLE_RATE = 16_000


class WhisperEngine(SttEngine):
    """Adapter for :mod:`faster_whisper`. CPU ``int8`` by default.

    ``beam_size=1`` is ~2x faster than the historical 5 with negligible quality
    loss; the VAD filter clips silence, killing most of Whisper's "You"
    hallucinations. Both are tunable via ``YAPPR_STT_*`` (see :class:`config.Settings`).
    """

    name = "whisper"

    def __init__(self, model: Any, *, beam_size: int = 1, vad_filter: bool = True) -> None:
        self._model = model
        self._beam_size = beam_size
        self._vad_filter = vad_filter

    @classmethod
    def load(cls, settings: Settings) -> WhisperEngine:
        """Load the configured Whisper model. Raises on failure; the
        composition root turns that into a disabled STT (503)."""
        from faster_whisper import WhisperModel

        model = WhisperModel(
            settings.whisper_model,
            device=settings.stt_device,
            compute_type=settings.stt_compute_type,
        )
        return cls(model, beam_size=settings.stt_beam_size, vad_filter=settings.stt_vad)

    def _transcribe_source(self, source: Any) -> Result[Transcription, Exception]:
        try:
            segments, info = self._model.transcribe(
                source,
                beam_size=self._beam_size,
                vad_filter=self._vad_filter,
            )
            text = " ".join(segment.text for segment in segments).strip()
            return Ok(
                Transcription(
                    text=text,
                    language=info.language or "",
                    confidence=info.language_probability or 0.0,
                )
            )
        except Exception as exc:  # noqa: BLE001 — boundary
            return Err(exc)

    def _transcribe_file(
        self, audio: bytes, filename: str | None
    ) -> Result[Transcription, Exception]:
        """Fallback for formats soundfile can't read (e.g. webm, m4a): let
        faster-whisper decode a temp file with PyAV."""
        suffix = os.path.splitext(filename or "")[1] or ".wav"
        try:
            with tempfile.NamedTemporaryFile(delete=False, suffix=suffix) as tmp:
                tmp.write(audio)
                tmp_path = tmp.name
            try:
                return self._transcribe_source(tmp_path)
            finally:
                os.unlink(tmp_path)
        except Exception as exc:  # noqa: BLE001 — boundary
            return Err(exc)

    async def transcribe(
        self,
        audio: bytes,
        *,
        filename: str | None = None,
    ) -> Result[Transcription, Exception]:
        # CTranslate2 is thread-safe; a worker thread keeps the event loop free meanwhile.
        return await asyncio.to_thread(self._transcribe_sync, audio, filename)

    def _transcribe_sync(
        self, audio: bytes, filename: str | None
    ) -> Result[Transcription, Exception]:
        return decode(audio, _WHISPER_SAMPLE_RATE).match(
            ok=self._transcribe_source,
            err=lambda _: self._transcribe_file(audio, filename),
        )
