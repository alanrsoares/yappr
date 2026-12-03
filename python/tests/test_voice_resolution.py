"""Voice resolution: one rule for every route and every engine."""

from __future__ import annotations

import logging
from typing import TYPE_CHECKING, Any

import pytest

from adapters.kokoro_engine import KokoroEngine
from adapters.qwen3_engine import Qwen3TtsEngine
from result import Err, Ok
from server import app, resolve_voice
from tests.conftest import FakeKokoroPipeline
from tests.test_qwen3 import FakeQwen3Model

if TYPE_CHECKING:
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
