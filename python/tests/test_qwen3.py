"""Qwen3-TTS adapter tests with a fake ``mlx_audio`` model (no MLX, no weights)."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

import numpy as np

from adapters.qwen3_engine import DEFAULT_VOICE_ID, Qwen3Options, Qwen3TtsEngine
from ports import Audio, VoiceReference
from result import Err, Ok


@dataclass
class _Chunk:
    audio: Any
    sample_rate: int = 24_000


class FakeQwen3Model:
    def __init__(self, speakers: list[str] | None = None, chunks: int = 2) -> None:
        self._speakers = speakers
        self._chunks = chunks
        self.calls: list[dict[str, Any]] = []

    def get_supported_speakers(self) -> list[str] | None:
        return self._speakers

    def generate(self, text: str, **kwargs: Any) -> list[_Chunk]:
        self.calls.append({"text": text, **kwargs})
        return [_Chunk(np.zeros(2400, dtype=np.float32)) for _ in range(self._chunks)]


def _frames(audio: Audio) -> int:
    assert audio.sample_rate == 24_000
    return len(audio.samples)


def test_base_checkpoint_clones_and_has_sentinel_voice() -> None:
    engine = Qwen3TtsEngine(FakeQwen3Model())
    assert engine.features.cloning
    assert not engine.features.named_voices
    assert not engine.features.speed
    voices = engine.voices()
    assert isinstance(voices, Ok)
    assert [v.id for v in voices.value] == [DEFAULT_VOICE_ID]


def test_base_passes_reference_and_ignores_voice() -> None:
    model = FakeQwen3Model()
    engine = Qwen3TtsEngine(model)
    ref = VoiceReference(audio_path="/tmp/ref.wav", transcript="hello there")
    result = engine.synthesize("hi", voice="af_sky", reference=ref)
    assert isinstance(result, Ok)
    assert _frames(result.value) == 4800
    assert model.calls == [{"text": "hi", "ref_audio": "/tmp/ref.wav", "ref_text": "hello there"}]


def test_custom_voice_checkpoint_defaults_to_first_speaker_and_passes_voice() -> None:
    # Real checkpoints list lowercase ids (serena first).
    model = FakeQwen3Model(speakers=["serena", "aiden"])
    engine = Qwen3TtsEngine(model)
    assert engine.features.named_voices
    assert not engine.features.cloning
    assert engine.default_voice == "serena"
    engine.synthesize("a", voice="aiden")
    assert model.calls == [{"text": "a", "voice": "aiden"}]


def test_base_default_voice_is_sentinel() -> None:
    assert Qwen3TtsEngine(FakeQwen3Model()).default_voice == DEFAULT_VOICE_ID


def test_no_audio_is_err() -> None:
    result = Qwen3TtsEngine(FakeQwen3Model(chunks=0)).synthesize("", voice=DEFAULT_VOICE_ID)
    assert isinstance(result, Err)


def test_base_clones_anchor_without_reference() -> None:
    model = FakeQwen3Model()
    anchor = np.ones(10, dtype=np.float32)
    engine = Qwen3TtsEngine(model, anchor=(anchor, "anchor text"))
    engine.synthesize("one", voice=DEFAULT_VOICE_ID)
    engine.synthesize("two", voice=DEFAULT_VOICE_ID)
    assert [(c["ref_audio"] is anchor, c["ref_text"]) for c in model.calls] == [
        (True, "anchor text"),
        (True, "anchor text"),
    ]


def test_explicit_reference_wins_over_anchor() -> None:
    model = FakeQwen3Model()
    engine = Qwen3TtsEngine(model, anchor=(np.ones(10, dtype=np.float32), "anchor text"))
    engine.synthesize("hi", voice=DEFAULT_VOICE_ID, reference=VoiceReference("/r.wav", "ref"))
    assert model.calls[0]["ref_audio"] == "/r.wav"


def test_stream_asks_model_for_streamed_pieces() -> None:
    model = FakeQwen3Model(chunks=3)
    pieces = list(Qwen3TtsEngine(model).stream("hi", voice=DEFAULT_VOICE_ID))
    assert len(pieces) == 3
    assert all(isinstance(p, Ok) for p in pieces)
    assert model.calls[0]["stream"] is True


def test_stream_error_is_last_item() -> None:
    class Raising(FakeQwen3Model):
        def generate(self, text: str, **kwargs: Any) -> list[_Chunk]:  # noqa: ARG002
            raise RuntimeError("boom")

    pieces = list(Qwen3TtsEngine(Raising()).stream("hi", voice=DEFAULT_VOICE_ID))
    assert len(pieces) == 1
    assert isinstance(pieces[0], Err)


def test_options_reach_the_model_and_reseed_each_generation() -> None:
    model = FakeQwen3Model(speakers=["aiden"])
    seeds: list[int] = []
    options = Qwen3Options(lang="english", temperature=0.6, seed=7, instruct="Calm.")
    engine = Qwen3TtsEngine(model, options=options, reseed=seeds.append)
    engine.synthesize("a", voice="aiden")
    engine.synthesize("b", voice="aiden")
    assert seeds == [7, 7]
    assert model.calls[0] == {
        "text": "a",
        "voice": "aiden",
        "instruct": "Calm.",
        "lang_code": "english",
        "temperature": 0.6,
    }


def test_base_checkpoint_never_gets_instruct() -> None:
    model = FakeQwen3Model()
    Qwen3TtsEngine(model, options=Qwen3Options(instruct="Calm.")).synthesize(
        "a", voice=DEFAULT_VOICE_ID
    )
    assert "instruct" not in model.calls[0]


class FakeTorchQwen3:
    def __init__(self, speakers: list[str] | None = None) -> None:
        self._speakers = speakers
        self.custom_calls: list[dict[str, Any]] = []
        self.clone_calls: list[dict[str, Any]] = []
        self.prompt_calls: list[dict[str, Any]] = []

    def get_supported_speakers(self) -> list[str] | None:
        return self._speakers

    def create_voice_clone_prompt(
        self, ref_audio: Any, ref_text: str | None = None
    ) -> dict[str, Any]:
        self.prompt_calls.append({"ref_audio": ref_audio, "ref_text": ref_text})
        return {"prompt_for": (ref_audio, ref_text)}

    def generate_custom_voice(self, **kwargs: Any) -> tuple[list[np.ndarray], int]:
        self.custom_calls.append(kwargs)
        return ([np.zeros(2400, dtype=np.float32)], 24_000)

    def generate_voice_clone(self, **kwargs: Any) -> tuple[list[np.ndarray], int]:
        self.clone_calls.append(kwargs)
        return ([np.zeros(2400, dtype=np.float32)], 24_000)


def test_torch_custom_voice_passes_speaker_and_options() -> None:
    from adapters.qwen3_engine import _TorchQwen3Model

    raw = FakeTorchQwen3(speakers=["ryan", "serena"])
    engine = Qwen3TtsEngine(
        _TorchQwen3Model(raw),
        options=Qwen3Options(lang="english", temperature=0.6, instruct="Warm."),
    )
    res = engine.synthesize("hello", voice="ryan")
    assert isinstance(res, Ok)
    assert _frames(res.value) == 2400
    assert raw.custom_calls == [
        {
            "text": "hello",
            "speaker": "ryan",
            "language": "english",
            "instruct": "Warm.",
            "temperature": 0.6,
        }
    ]


def test_torch_voice_clone_caches_prompt_per_reference() -> None:
    from adapters.qwen3_engine import _TorchQwen3Model

    raw = FakeTorchQwen3(speakers=None)
    engine = Qwen3TtsEngine(_TorchQwen3Model(raw), options=Qwen3Options(lang="english"))
    ref = VoiceReference(audio_path="/tmp/ref.wav", transcript="hi there")
    assert isinstance(engine.synthesize("one", voice=DEFAULT_VOICE_ID, reference=ref), Ok)
    assert isinstance(engine.synthesize("two", voice=DEFAULT_VOICE_ID, reference=ref), Ok)
    assert len(raw.prompt_calls) == 1
    assert len(raw.clone_calls) == 2
    assert raw.clone_calls[0]["voice_clone_prompt"] == {"prompt_for": ("/tmp/ref.wav", "hi there")}
