"""Breeze TTS 2 adapter tests with a fake ``mlx_audio`` model (no MLX, no weights)."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

import numpy as np
import pytest

from adapters.breeze_engine import BreezeTtsEngine
from ports import VoiceReference
from result import Err, Ok

VOICES = {"narrator": "A calm man.", "aria": "A bright woman."}


@dataclass
class _Chunk:
    audio: Any
    sample_rate: int = 24_000


class FakeBreezeModel:
    def __init__(self, error: Exception | None = None) -> None:
        self._error = error
        self.calls: list[dict[str, Any]] = []

    def generate(self, text: str, **kwargs: Any) -> list[_Chunk]:
        if self._error is not None:
            raise self._error
        self.calls.append({"text": text, **kwargs})
        pieces = 2 if kwargs.get("stream") else 1
        return [_Chunk(np.ones(2_400, dtype=np.float32)) for _ in range(pieces)]


def test_features_and_voices() -> None:
    engine = BreezeTtsEngine(FakeBreezeModel(), VOICES)
    assert engine.features.cloning
    assert engine.features.named_voices
    assert engine.features.design
    assert not engine.features.speed
    assert engine.default_voice == "narrator"
    voices = engine.voices()
    assert isinstance(voices, Ok)
    assert [(v.id, v.label) for v in voices.value] == list(VOICES.items())


def test_no_voices_is_an_error() -> None:
    with pytest.raises(ValueError, match="at least one voice"):
        BreezeTtsEngine(FakeBreezeModel(), {})


def test_voice_is_designed_once_then_cloned() -> None:
    model = FakeBreezeModel()
    engine = BreezeTtsEngine(model, VOICES)
    first = engine.synthesize("one", voice="aria")
    engine.synthesize("two", voice="aria")
    assert isinstance(first, Ok)
    assert first.value.sample_rate == 24_000
    design, *renders = model.calls
    assert design["instruct"] == "A bright woman."
    assert design["cfg_scale"] == 4.0
    assert [c["text"] for c in renders] == ["one", "two"]
    assert all("instruct" not in c for c in renders)
    assert all(c["ref_text"] == design["text"] for c in renders)
    assert all(len(c["ref_audio"]) == 2_400 for c in renders)


def test_request_design_overrides_the_voice_and_is_cached() -> None:
    model = FakeBreezeModel()
    engine = BreezeTtsEngine(model, VOICES)
    engine.synthesize("one", voice="aria", design="A gravelly old sailor.")
    engine.synthesize("two", voice="narrator", design="A gravelly old sailor.")
    designs = [c["instruct"] for c in model.calls if "instruct" in c]
    assert designs == ["A gravelly old sailor."]


def test_design_anchors_are_bounded(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("adapters.breeze_engine._MAX_ANCHORS", 2)
    model = FakeBreezeModel()
    engine = BreezeTtsEngine(model, VOICES)
    for design in ["a", "b", "c", "a"]:
        engine.synthesize("x", voice="aria", design=design)
    designs = [c["instruct"] for c in model.calls if "instruct" in c]
    assert designs == ["a", "b", "c", "a"]


def test_reference_skips_design() -> None:
    model = FakeBreezeModel()
    ref = VoiceReference(audio_path="/tmp/ref.wav", transcript="hello there")
    BreezeTtsEngine(model, VOICES).synthesize("hi", voice="aria", reference=ref)
    assert model.calls == [
        {"text": "hi", "ref_audio": "/tmp/ref.wav", "ref_text": "hello there", "seed": 0}
    ]


def test_stream_yields_each_piece() -> None:
    pieces = list(BreezeTtsEngine(FakeBreezeModel(), VOICES).stream("a b", voice="narrator"))
    assert len(pieces) == 2
    assert all(isinstance(p, Ok) for p in pieces)


def test_model_error_is_err() -> None:
    result = BreezeTtsEngine(FakeBreezeModel(RuntimeError("boom")), VOICES).synthesize(
        "x", voice="narrator"
    )
    assert isinstance(result, Err)
    assert str(result.error) == "boom"
