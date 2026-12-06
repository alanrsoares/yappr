"""Speech module: Voice resolution and feature gating, one rule for every
route and every engine."""

from __future__ import annotations

import io
import logging
from typing import TYPE_CHECKING, Any

import numpy as np
import pytest
import soundfile as sf  # type: ignore[import-untyped]

import speech
from adapters.kokoro_engine import KokoroEngine
from adapters.qwen3_engine import Qwen3TtsEngine
from codec import OUTPUT_FORMATS
from ports import Audio, TtsFeatures, Voice, VoiceReference
from result import Err, Ok, Result
from server import app
from speech import resolve_voice
from tests.conftest import FakeKokoroPipeline
from tests.test_qwen3 import FakeQwen3Model

if TYPE_CHECKING:
    from collections.abc import Iterator

    from fastapi.testclient import TestClient


class RecordingPipeline(FakeKokoroPipeline):
    def __init__(self) -> None:
        self.voices: list[str] = []

    def __call__(self, text: str, voice: str = "", speed: float = 1.0) -> Any:
        self.voices.append(voice)
        return super().__call__(text, voice, speed)


@pytest.mark.parametrize(
    ("requested", "expected"),
    [(None, "af_aoede"), ("am_onyx", "am_onyx"), ("AM_Onyx", "am_onyx"), ("21m00Tcm4", "af_aoede")],
)
def test_kokoro_resolution(requested: str | None, expected: str) -> None:
    assert resolve_voice(KokoroEngine(RecordingPipeline()), requested) == Ok(expected)


@pytest.mark.parametrize(
    ("requested", "expected"),
    [(None, "serena"), ("Aiden", "aiden"), ("af_sky", "serena")],
)
def test_qwen3_custom_voice_resolution(requested: str | None, expected: str) -> None:
    engine = Qwen3TtsEngine(FakeQwen3Model(speakers=["serena", "aiden"]))
    assert resolve_voice(engine, requested) == Ok(expected)


def test_unknown_voice_warns_once(caplog: pytest.LogCaptureFixture) -> None:
    with caplog.at_level(logging.WARNING):
        resolve_voice(KokoroEngine(RecordingPipeline()), "nope")
    assert [r.getMessage() for r in caplog.records] == [
        "Unknown voice 'nope'; using default 'af_aoede'"
    ]


def test_engine_without_named_voices_does_not_warn(caplog: pytest.LogCaptureFixture) -> None:
    with caplog.at_level(logging.WARNING):
        assert resolve_voice(Qwen3TtsEngine(FakeQwen3Model()), "af_sky") == Ok("default")
    assert caplog.records == []


def test_voices_error_propagates() -> None:
    engine = KokoroEngine(RecordingPipeline())
    boom = RuntimeError("boom")
    engine.voices = lambda: Err(boom)  # type: ignore[method-assign]
    assert resolve_voice(engine, "x") == Err(boom)


@pytest.mark.parametrize(
    ("path", "body", "expected"),
    [
        ("/synthesize", {"text": "hi"}, "af_aoede"),
        ("/synthesize", {"text": "hi", "voice": "AM_ONYX"}, "am_onyx"),
        ("/synthesize", {"text": "hi", "voice": "nope"}, "af_aoede"),
        ("/v1/text-to-speech/21m00Tcm4?output_format=pcm_24000", {"text": "hi"}, "af_aoede"),
        ("/v1/text-to-speech/Am_Onyx?output_format=pcm_24000", {"text": "hi"}, "am_onyx"),
    ],
)
def test_routes_resolve_before_engine(
    client: TestClient, path: str, body: dict[str, str], expected: str
) -> None:
    pipeline = RecordingPipeline()
    app.state.tts = KokoroEngine(pipeline)
    assert client.post(path, json=body).status_code == 200
    assert pipeline.voices == [expected]


class FakeEngine:
    """A TtsEngine with configurable features that records what it received."""

    name = "fake"
    default_voice = "a"

    def __init__(self, *, speed: bool, cloning: bool) -> None:
        self.features = TtsFeatures(cloning=cloning, speed=speed, named_voices=True)
        self.calls: list[dict[str, Any]] = []

    def voices(self) -> Result[list[Voice], Exception]:
        return Ok([Voice(id="a"), Voice(id="b")])

    def synthesize(
        self,
        text: str,
        *,
        voice: str,
        speed: float = 1.0,
        reference: VoiceReference | None = None,
    ) -> Result[Audio, Exception]:
        _ = text
        self.calls.append({"voice": voice, "speed": speed, "reference": reference})
        return Ok(Audio(samples=np.zeros(2_400, dtype=np.float32), sample_rate=24_000))

    def stream(
        self,
        text: str,
        *,
        voice: str,
        speed: float = 1.0,
        reference: VoiceReference | None = None,
    ) -> Iterator[Result[Audio, Exception]]:
        yield self.synthesize(text, voice=voice, speed=speed, reference=reference)


_REF = VoiceReference(audio_path="/tmp/ref.wav", transcript="hi")


@pytest.mark.parametrize(
    ("speed_feature", "cloning", "expected_speed", "expected_ref"),
    [(True, True, 1.3, _REF), (False, False, 1.0, None)],
)
def test_synthesize_gates_unadvertised_features(
    speed_feature: bool,
    cloning: bool,
    expected_speed: float,
    expected_ref: VoiceReference | None,
) -> None:
    engine = FakeEngine(speed=speed_feature, cloning=cloning)
    assert isinstance(speech.synthesize(engine, "x", voice="B", speed=1.3, reference=_REF), Ok)
    assert engine.calls == [{"voice": "b", "speed": expected_speed, "reference": expected_ref}]


def test_synthesize_defaults_speed_to_one() -> None:
    engine = FakeEngine(speed=True, cloning=False)
    speech.synthesize(engine, "x")
    assert engine.calls == [{"voice": "a", "speed": 1.0, "reference": None}]


def test_synthesize_defaults_to_wav_at_engine_rate() -> None:
    result = speech.synthesize(FakeEngine(speed=True, cloning=False), "x")
    assert isinstance(result, Ok)
    info = sf.info(io.BytesIO(result.value))
    assert (info.format, info.samplerate, info.frames) == ("WAV", 24_000, 2_400)


def test_synthesize_encodes_requested_format() -> None:
    result = speech.synthesize(
        FakeEngine(speed=True, cloning=False), "x", fmt=OUTPUT_FORMATS["pcm_16000"]
    )
    assert isinstance(result, Ok)
    assert len(result.value) == 1_600 * 2
