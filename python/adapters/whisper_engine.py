"""Whisper STT adapter.

Wraps :mod:`faster_whisper.WhisperModel` behind :class:`ports.SttEngine`.
Defaults match the historical sidecar tuning: ``small.en`` model on CPU
``int8``, VAD filter on, beam size 1. The composition root passes the
configured model, device and precision to :meth:`WhisperEngine.load`.
"""

from __future__ import annotations

import asyncio
import os
import tempfile
from typing import Any

from codec import decode
from ports import SttEngine, Transcription, Word
from result import Err, Ok, Result

_WHISPER_SAMPLE_RATE = 16_000


def _timed(segment: Any) -> list[Word]:
    """The segment's words; the whole segment when Whisper timed none of them,
    so that a transcript built from words never misses text."""
    if segment.words:
        return [Word(w.word, w.start, w.end) for w in segment.words]
    return [Word(segment.text, segment.start, segment.end)] if segment.text.strip() else []


class WhisperEngine(SttEngine):
    """Adapter for :mod:`faster_whisper`. CPU ``int8`` by default.

    ``beam_size=1`` is ~2x faster than the historical 5 with negligible quality
    loss; the VAD filter clips silence, killing most of Whisper's "You"
    hallucinations. Both are tunable via ``YAPPR_STT_*`` settings.
    """

    name = "whisper"

    def __init__(self, model: Any, *, beam_size: int = 1, vad_filter: bool = True) -> None:
        self._model = model
        self._beam_size = beam_size
        self._vad_filter = vad_filter

    @classmethod
    def load(
        cls,
        model_id: str,
        *,
        device: str,
        compute_type: str,
        beam_size: int = 1,
        vad_filter: bool = True,
    ) -> WhisperEngine:
        """Load a Whisper model. Raises on failure; the composition root
        turns that into a disabled STT (503)."""
        from faster_whisper import WhisperModel

        model = WhisperModel(model_id, device=device, compute_type=compute_type)
        return cls(model, beam_size=beam_size, vad_filter=vad_filter)

    def _transcribe_source(self, source: Any, words: bool) -> Result[Transcription, Exception]:
        try:
            found, info = self._model.transcribe(
                source,
                beam_size=self._beam_size,
                vad_filter=self._vad_filter,
                word_timestamps=words,
            )
            segments = list(found)  # a generator: decoding happens here
            text = " ".join(segment.text for segment in segments).strip()
            return Ok(
                Transcription(
                    text=text,
                    language=info.language or "",
                    confidence=info.language_probability or 0.0,
                    words=tuple(w for s in segments for w in _timed(s)) if words else (),
                )
            )
        except Exception as exc:  # noqa: BLE001 — boundary
            return Err(exc)

    def _transcribe_file(
        self, audio: bytes, filename: str | None, words: bool
    ) -> Result[Transcription, Exception]:
        """Fallback for formats soundfile can't read (e.g. webm, m4a): let
        faster-whisper decode a temp file with PyAV."""
        suffix = os.path.splitext(filename or "")[1] or ".wav"
        try:
            with tempfile.NamedTemporaryFile(delete=False, suffix=suffix) as tmp:
                tmp.write(audio)
                tmp_path = tmp.name
            try:
                return self._transcribe_source(tmp_path, words)
            finally:
                os.unlink(tmp_path)
        except Exception as exc:  # noqa: BLE001 — boundary
            return Err(exc)

    async def transcribe(
        self,
        audio: bytes,
        *,
        filename: str | None = None,
        words: bool = False,
    ) -> Result[Transcription, Exception]:
        # CTranslate2 is thread-safe; a worker thread keeps the event loop free meanwhile.
        return await asyncio.to_thread(self._transcribe_sync, audio, filename, words)

    def _transcribe_sync(
        self, audio: bytes, filename: str | None, words: bool
    ) -> Result[Transcription, Exception]:
        return decode(audio, _WHISPER_SAMPLE_RATE).match(
            ok=lambda samples: self._transcribe_source(samples, words),
            err=lambda _: self._transcribe_file(audio, filename, words),
        )
