"""Parakeet STT adapter tests with a fake ``recognize`` (no MLX, no ONNX weights)."""

from __future__ import annotations

import io
import sys
from types import SimpleNamespace
from typing import Any

import numpy as np
import pytest
import soundfile as sf  # type: ignore[import-untyped]

from adapters import parakeet_engine
from adapters.parakeet_engine import ParakeetEngine, join_tokens
from ports import Transcription, Word
from result import Err, Ok


def _wav(rate: int, seconds: float = 0.5) -> bytes:
    buffer = io.BytesIO()
    sf.write(buffer, np.zeros(int(rate * seconds), np.float32), rate, format="WAV")
    return buffer.getvalue()


async def test_resamples_to_16k() -> None:
    seen: list[Any] = []

    def recognize(samples: Any) -> Transcription:
        seen.append(samples)
        return Transcription(text="hello there")

    result = await ParakeetEngine(recognize).transcribe(_wav(48_000), filename="a.wav")
    assert isinstance(result, Ok)
    assert result.value.text == "hello there"
    assert len(seen[0]) == 8_000


async def test_unreadable_audio_is_err() -> None:
    result = await ParakeetEngine(lambda _: Transcription(text="x")).transcribe(b"not audio")
    assert isinstance(result, Err)


async def test_model_error_is_err() -> None:
    def recognize(_: Any) -> Transcription:
        raise RuntimeError("boom")

    result = await ParakeetEngine(recognize).transcribe(_wav(16_000))
    assert isinstance(result, Err)
    assert str(result.error) == "boom"


def test_subword_tokens_join_into_words() -> None:
    tokens = [(" hel", 0.0, 0.2), ("lo", 0.2, 0.4), (" there", 0.5, 0.8), (".", 0.8, 0.9)]
    assert join_tokens(tokens) == (Word(" hello", 0.0, 0.4), Word(" there.", 0.5, 0.9))
    assert join_tokens([]) == ()


@pytest.mark.parametrize(
    ("ends", "words"),
    [
        ([0.2, 0.6], (Word(" a", 0.1, 0.2), Word(" b", 0.5, 0.6))),
        (None, (Word(" a", 0.1, 0.5), Word(" b", 0.5, 1.0))),
    ],
    ids=["reported", "older onnx-asr"],
)
def test_onnx_token_ends(
    monkeypatch: pytest.MonkeyPatch, ends: list[float] | None, words: tuple[Word, ...]
) -> None:
    result = SimpleNamespace(
        text="a b", tokens=[" a", " b"], timestamps=[0.1, 0.5], end_timestamps=ends
    )
    model = SimpleNamespace(recognize=lambda *_, **__: result)
    loaded = SimpleNamespace(with_timestamps=lambda: model)
    monkeypatch.setitem(sys.modules, "onnx_asr", SimpleNamespace(load_model=lambda _: loaded))
    recognize = parakeet_engine._load_onnx()
    assert recognize(np.zeros(16_000, np.float32)).words == words
