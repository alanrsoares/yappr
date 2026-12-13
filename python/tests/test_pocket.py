"""Kyutai Pocket TTS adapter tests with a fake ``pocket_tts.TTSModel`` (no torch weights)."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

import numpy as np

from adapters.pocket_engine import PocketTtsEngine
from ports import VoiceReference
from result import Err, Ok

if TYPE_CHECKING:
    from pathlib import Path


class _Tensor:
    """Stands in for a torch tensor: ``detach().cpu().numpy()``."""

    def __init__(self, samples: Any) -> None:
        self._samples = samples

    def detach(self) -> _Tensor:
        return self

    def cpu(self) -> _Tensor:
        return self

    def numpy(self) -> Any:
        return self._samples


class FakePocketModel:
    sample_rate = 24_000

    def __init__(self, *, cloning: bool = False, error: Exception | None = None) -> None:
        self.has_voice_cloning = cloning
        self._error = error
        self.prompts: list[str] = []
        self.generated: list[tuple[Any, str]] = []

    def get_state_for_audio_prompt(self, prompt: str) -> str:
        self.prompts.append(prompt)
        return f"state:{prompt}"

    def generate_audio_stream(self, state: Any, text: str) -> list[_Tensor]:
        if self._error is not None:
            raise self._error
        self.generated.append((state, text))
        return [_Tensor(np.zeros(1_200, np.float32)), _Tensor(np.zeros(1_200, np.float32))]


def test_features_and_default_voice() -> None:
    engine = PocketTtsEngine(FakePocketModel(), ["marius", "alba"])
    assert engine.default_voice == "alba"
    assert engine.features.named_voices
    assert not engine.features.speed
    assert not engine.features.cloning
    assert PocketTtsEngine(FakePocketModel(cloning=True), ["alba"]).features.cloning
    voices = engine.voices()
    assert isinstance(voices, Ok)
    assert [v.id for v in voices.value] == ["marius", "alba"]


def test_voice_state_is_computed_once_per_voice() -> None:
    model = FakePocketModel()
    engine = PocketTtsEngine(model, ["alba"])
    first = engine.synthesize("one", voice="alba")
    engine.synthesize("two", voice="alba")
    assert isinstance(first, Ok)
    assert first.value.samples.size == 2_400
    assert first.value.sample_rate == 24_000
    assert model.prompts == ["alba"]
    assert model.generated == [("state:alba", "one"), ("state:alba", "two")]


def test_reference_audio_conditions_instead_of_voice(tmp_path: Path) -> None:
    ref = tmp_path / "ref.wav"
    ref.write_bytes(b"one")
    model = FakePocketModel(cloning=True)
    engine = PocketTtsEngine(model, ["alba"])
    engine.synthesize("hi", voice="alba", reference=VoiceReference(str(ref), "ref"))
    engine.synthesize("hi", voice="alba", reference=VoiceReference(str(ref), "ref"))
    assert model.prompts == [str(ref)]


def test_changed_reference_audio_is_conditioned_again(tmp_path: Path) -> None:
    ref = tmp_path / "ref.wav"
    ref.write_bytes(b"one")
    model = FakePocketModel(cloning=True)
    engine = PocketTtsEngine(model, ["alba"])
    engine.synthesize("hi", voice="alba", reference=VoiceReference(str(ref), "ref"))
    ref.write_bytes(b"other speaker")
    engine.synthesize("hi", voice="alba", reference=VoiceReference(str(ref), "ref"))
    assert model.prompts == [str(ref), str(ref)]


def test_reference_cache_is_bounded(tmp_path: Path) -> None:
    model = FakePocketModel(cloning=True)
    engine = PocketTtsEngine(model, ["alba"])
    refs = [tmp_path / f"ref{i}.wav" for i in range(6)]
    for ref in refs:
        ref.write_bytes(b"x")
    for ref in [*refs, refs[-1], refs[0]]:
        engine.synthesize("hi", voice="alba", reference=VoiceReference(str(ref), "ref"))
    # The newest stays cached; the oldest was evicted and is conditioned again.
    assert len(model.prompts) == 7


def test_failure_is_err() -> None:
    engine = PocketTtsEngine(FakePocketModel(error=RuntimeError("boom")), ["alba"])
    assert isinstance(engine.synthesize("hi", voice="alba"), Err)
