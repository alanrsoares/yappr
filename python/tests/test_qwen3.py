"""Qwen3-TTS adapter tests with a fake ``mlx_audio`` model (no MLX, no weights)."""

from __future__ import annotations

import io
from dataclasses import dataclass
from typing import Any

import numpy as np
import soundfile as sf  # type: ignore[import-untyped]

from adapters.qwen3_engine import DEFAULT_VOICE_ID, Qwen3TtsEngine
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


def _wav_frames(audio: Audio) -> int:
    data, rate = sf.read(io.BytesIO(audio.data))
    assert rate == audio.sample_rate == 24_000
    return len(data)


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
    assert _wav_frames(result.value) == 4800
    assert model.calls == [{"text": "hi", "ref_audio": "/tmp/ref.wav", "ref_text": "hello there"}]


def test_custom_voice_checkpoint_defaults_to_first_speaker_and_passes_voice() -> None:
    # Real checkpoints list lowercase ids (serena first).
    model = FakeQwen3Model(speakers=["serena", "aiden"])
    engine = Qwen3TtsEngine(model)
    assert engine.features.named_voices
    assert not engine.features.cloning
    assert engine.default_voice == "serena"
    engine.synthesize("a", voice="aiden", reference=VoiceReference("/x.wav", "x"))
    assert model.calls == [{"text": "a", "voice": "aiden"}]


def test_base_default_voice_is_sentinel() -> None:
    assert Qwen3TtsEngine(FakeQwen3Model()).default_voice == DEFAULT_VOICE_ID


def test_no_audio_is_err() -> None:
    result = Qwen3TtsEngine(FakeQwen3Model(chunks=0)).synthesize("", voice=DEFAULT_VOICE_ID)
    assert isinstance(result, Err)
