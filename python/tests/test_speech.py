"""Speech module: Voice resolution and feature gating, one rule for every
route and every engine."""

from __future__ import annotations

import io
import logging
from typing import TYPE_CHECKING, Any

import numpy as np
import pytest
import soundfile as sf  # type: ignore[import-untyped]

import narration
import speech
from adapters.kokoro_engine import KokoroEngine
from adapters.qwen3_engine import Qwen3TtsEngine
from codec import OUTPUT_FORMATS
from narration import Lexicon, Narration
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

    def __init__(self, *, speed: bool, cloning: bool, design: bool = False) -> None:
        self.features = TtsFeatures(cloning=cloning, speed=speed, named_voices=True, design=design)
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
        design: str | None = None,
    ) -> Result[Audio, Exception]:
        _ = text
        self.calls.append({"voice": voice, "speed": speed, "reference": reference})
        if design is not None:
            self.calls[-1]["design"] = design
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


@pytest.mark.parametrize(("feature", "expected"), [(True, "A calm man."), (False, None)])
def test_synthesize_gates_design(feature: bool, expected: str | None) -> None:
    engine = FakeEngine(speed=False, cloning=False, design=feature)
    assert isinstance(speech.synthesize(engine, "x", design="A calm man."), Ok)
    assert engine.calls[0].get("design") == expected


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


class TextRecordingEngine(FakeEngine):
    """Records the text each call received and returns one second of tone."""

    def __init__(self) -> None:
        super().__init__(speed=False, cloning=False)
        self.texts: list[str] = []

    def synthesize(
        self,
        text: str,
        *,
        voice: str,
        speed: float = 1.0,
        reference: VoiceReference | None = None,
        design: str | None = None,  # noqa: ARG002 — not under test here
    ) -> Result[Audio, Exception]:
        self.texts.append(text)
        self.calls.append({"voice": voice, "speed": speed, "reference": reference})
        t = np.arange(24_000, dtype=np.float32) / 24_000
        return Ok(Audio((0.1 * np.sin(2 * np.pi * 220 * t)).astype(np.float32), 24_000))


_LEXICON = Narration(lexicon=Lexicon({"SQL": "sequel"}))


def test_synthesize_respells_before_the_engine() -> None:
    engine = TextRecordingEngine()
    speech.synthesize(engine, "Learn SQL today.", narration=_LEXICON)
    assert engine.texts == ["Learn sequel today."]


def test_stream_respells_before_the_engine() -> None:
    engine = TextRecordingEngine()
    result = speech.synthesize_stream(
        engine, "SQL", fmt=OUTPUT_FORMATS["pcm_24000"], narration=_LEXICON
    )
    assert isinstance(result, Ok)
    assert engine.texts == ["sequel"]


def test_synthesize_levels_to_the_loudness_target() -> None:
    engine = TextRecordingEngine()
    result = speech.synthesize(engine, "x", narration=Narration(loudness_lufs=-16.0))
    assert isinstance(result, Ok)
    samples, rate = sf.read(io.BytesIO(result.value), dtype="float32")
    assert narration.loudness(Audio(samples, rate)) == pytest.approx(-16.0, abs=0.2)


def test_dialogue_joins_turns_in_their_voices() -> None:
    engine = TextRecordingEngine()
    result = speech.dialogue(
        engine,
        [("SQL first.", "B", None), ("Then this.", None, None)],
        fmt=OUTPUT_FORMATS["pcm_24000"],
        narration=_LEXICON,
    )
    assert isinstance(result, Ok)
    assert engine.texts == ["sequel first.", "Then this."]
    assert [c["voice"] for c in engine.calls] == ["b", "a"]
    assert len(result.value) == (2 * 24_000 + int(0.3 * 24_000)) * 2


def test_dialogue_stops_at_the_first_failing_turn() -> None:
    engine = TextRecordingEngine()
    boom = RuntimeError("boom")
    engine.voices = lambda: Err(boom)  # type: ignore[method-assign]
    turns = [("a", "a", None), ("b", "b", None)]
    result = speech.dialogue(engine, turns, fmt=OUTPUT_FORMATS["pcm_24000"])
    assert result == Err(boom)
    assert engine.texts == []


def test_dialogue_without_turns_is_err() -> None:
    result = speech.dialogue(TextRecordingEngine(), [], fmt=OUTPUT_FORMATS["pcm_24000"])
    assert isinstance(result, Err)


def test_estimate_alignment_without_text_is_empty() -> None:
    assert speech.estimate_alignment("", 1.0) == speech.Alignment([], [], [])
