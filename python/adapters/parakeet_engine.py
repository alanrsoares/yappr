"""Parakeet TDT 0.6B v3 STT adapter (25 European languages).

The runtime follows the ``parakeet`` extra's platform markers: ``parakeet-mlx``
on Apple Silicon, ``onnx-asr`` on CPU everywhere else. Both take 16 kHz mono
samples, so :class:`ParakeetEngine` only wraps a ``recognize(samples)`` function.
Word timings come free with every transcript. It decodes with :mod:`codec`, so it reads WAV, FLAC and OGG but not
webm or m4a. Parakeet reports no language and no confidence.

Install with ``uv sync --extra parakeet``.
"""

from __future__ import annotations

import asyncio
import platform
import sys
from concurrent.futures import ThreadPoolExecutor
from typing import TYPE_CHECKING, Final

from codec import decode
from ports import SttEngine, Transcription, Word
from result import Err, Ok, Result

if TYPE_CHECKING:
    from collections.abc import Callable, Iterable

    from codec import FloatArray

_SAMPLE_RATE: Final = 16_000
_MLX_MODEL = "mlx-community/parakeet-tdt-0.6b-v3"
_ONNX_MODEL = "nemo-parakeet-tdt-0.6b-v3"


class ParakeetEngine(SttEngine):
    """Adapter over a Parakeet ``recognize`` function."""

    name = "parakeet"

    def __init__(
        self,
        recognize: Callable[[FloatArray], Transcription],
        pool: ThreadPoolExecutor | None = None,
    ) -> None:
        self._recognize = recognize
        # One worker: requests run one at a time, and MLX streams are per thread,
        # so the model must run on the thread that loaded it.
        self._pool = pool or ThreadPoolExecutor(max_workers=1, thread_name_prefix="parakeet")

    @classmethod
    def load(cls) -> ParakeetEngine:
        """Load the model. Raises on failure; the composition root turns that
        into a disabled STT (503)."""
        mlx = sys.platform == "darwin" and platform.machine() == "arm64"
        pool = ThreadPoolExecutor(max_workers=1, thread_name_prefix="parakeet")
        return cls(pool.submit(_load_mlx if mlx else _load_onnx).result(), pool)

    async def transcribe(
        self,
        audio: bytes,
        *,
        filename: str | None = None,  # noqa: ARG002 — codec sniffs the format
        words: bool = False,  # noqa: ARG002 — always filled in
    ) -> Result[Transcription, Exception]:
        loop = asyncio.get_running_loop()
        return await loop.run_in_executor(self._pool, self._transcribe_sync, audio)

    def _transcribe_sync(self, audio: bytes) -> Result[Transcription, Exception]:
        return decode(audio, _SAMPLE_RATE).and_then(self._run)

    def _run(self, samples: FloatArray) -> Result[Transcription, Exception]:
        try:
            return Ok(self._recognize(samples))
        except Exception as exc:  # noqa: BLE001 — boundary
            return Err(exc)


def join_tokens(tokens: Iterable[tuple[str, float, float]]) -> tuple[Word, ...]:
    """Join ``(text, start, end)`` subword tokens; a leading space starts a word."""
    words: list[Word] = []
    for text, start, end in tokens:
        if words and not text.startswith(" "):
            words[-1] = Word(words[-1].text + text, words[-1].start, end)
        else:
            words.append(Word(text, start, end))
    return tuple(words)


def _load_mlx() -> Callable[[FloatArray], Transcription]:
    import mlx.core as mx
    from parakeet_mlx import from_pretrained
    from parakeet_mlx.audio import get_logmel

    model = from_pretrained(_MLX_MODEL)

    # shortcut: one pass over the whole clip; use transcribe(chunk_duration=…) if long files OOM.
    def recognize(samples: FloatArray) -> Transcription:
        # float32 like parakeet-mlx's own load_audio; get_logmel's STFT view breaks on bf16.
        mel = get_logmel(mx.array(samples, dtype=mx.float32), model.preprocessor_config)
        result = model.generate(mel)[0]
        return Transcription(
            text=str(result.text).strip(),
            words=join_tokens((t.text, t.start, t.end) for t in result.tokens),
        )

    return recognize


def _load_onnx() -> Callable[[FloatArray], Transcription]:
    import onnx_asr

    model = onnx_asr.load_model(_ONNX_MODEL).with_timestamps()

    def recognize(samples: FloatArray) -> Transcription:
        result = model.recognize(samples, sample_rate=_SAMPLE_RATE)
        starts = result.timestamps or []
        # onnx-asr before 0.13 reports no ends: a token then ends where the next one starts.
        ends = getattr(result, "end_timestamps", None) or [
            *starts[1:],
            len(samples) / _SAMPLE_RATE,
        ]
        return Transcription(
            text=str(result.text).strip(),
            words=join_tokens(zip(result.tokens or [], starts, ends, strict=False)),
        )

    return recognize
