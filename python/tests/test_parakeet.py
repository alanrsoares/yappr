"""Parakeet STT adapter tests with a fake ``recognize`` (no MLX, no ONNX weights)."""

from __future__ import annotations

import io
from typing import Any

import numpy as np
import soundfile as sf  # type: ignore[import-untyped]

from adapters.parakeet_engine import ParakeetEngine
from result import Err, Ok


def _wav(rate: int, seconds: float = 0.5) -> bytes:
    buffer = io.BytesIO()
    sf.write(buffer, np.zeros(int(rate * seconds), np.float32), rate, format="WAV")
    return buffer.getvalue()


async def test_resamples_to_16k_and_strips_text() -> None:
    seen: list[Any] = []

    def recognize(samples: Any) -> str:
        seen.append(samples)
        return " hello there "

    result = await ParakeetEngine(recognize).transcribe(_wav(48_000), filename="a.wav")
    assert isinstance(result, Ok)
    assert result.value.text == "hello there"
    assert len(seen[0]) == 8_000


async def test_unreadable_audio_is_err() -> None:
    result = await ParakeetEngine(lambda _: "x").transcribe(b"not audio")
    assert isinstance(result, Err)


async def test_model_error_is_err() -> None:
    def recognize(_: Any) -> str:
        raise RuntimeError("boom")

    result = await ParakeetEngine(recognize).transcribe(_wav(16_000))
    assert isinstance(result, Err)
    assert str(result.error) == "boom"
