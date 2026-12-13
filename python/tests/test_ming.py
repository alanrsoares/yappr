"""Ming-3.0-tts adapter tests with a fake ``mlx_audio`` model (no MLX, no weights)."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

import numpy as np

from adapters.ming_engine import VOICES, MingTtsEngine
from ports import VoiceReference
from result import Err, Ok


@dataclass
class _Chunk:
    audio: Any
    sample_rate: int = 44_100


class FakeMingModel:
    def __init__(self, error: Exception | None = None) -> None:
        self._error = error
        self.calls: list[dict[str, Any]] = []

    def generate(self, text: str, **kwargs: Any) -> list[_Chunk]:
        if self._error is not None:
            raise self._error
        self.calls.append({"text": text, **kwargs})
        pieces = 2 if kwargs["stream"] else 1
        return [_Chunk(np.zeros(4_410, dtype=np.float32)) for _ in range(pieces)]


def test_features_and_voices() -> None:
    engine = MingTtsEngine(FakeMingModel())
    assert engine.features.cloning
    assert engine.features.named_voices
    assert not engine.features.speed
    assert engine.default_voice == "US_James"
    voices = engine.voices()
    assert isinstance(voices, Ok)
    assert [v.id for v in voices.value] == list(VOICES)


def test_named_voice_and_lang() -> None:
    model = FakeMingModel()
    result = MingTtsEngine(model, lang="de").synthesize("Hallo", voice="UK_George")
    assert isinstance(result, Ok)
    assert result.value.sample_rate == 44_100
    assert len(result.value.samples) == 4_410
    assert model.calls == [
        {"text": "Hallo", "stream": False, "voice": "UK_George", "lang_code": "de"}
    ]


def test_reference_replaces_voice() -> None:
    model = FakeMingModel()
    ref = VoiceReference(audio_path="/tmp/ref.wav", transcript="hello there")
    MingTtsEngine(model).synthesize("hi", voice="US_Emma", reference=ref)
    assert model.calls == [
        {"text": "hi", "stream": False, "ref_audio": "/tmp/ref.wav", "ref_text": "hello there"}
    ]


def test_stream_yields_each_fragment() -> None:
    pieces = list(MingTtsEngine(FakeMingModel()).stream("a b", voice="US_James"))
    assert len(pieces) == 2
    assert all(isinstance(p, Ok) for p in pieces)


def test_model_error_is_err() -> None:
    result = MingTtsEngine(FakeMingModel(RuntimeError("boom"))).synthesize("x", voice="US_James")
    assert isinstance(result, Err)
    assert str(result.error) == "boom"
