"""Speaker labels: linking voices across chunks, labelling words, and the route."""

from __future__ import annotations

import io
import json
from types import SimpleNamespace
from typing import TYPE_CHECKING, Any

import numpy as np
import pytest
import soundfile as sf  # type: ignore[import-untyped]

import diarization
from adapters.sherpa_diarizer import SherpaDiarizer
from diarization import Segment, VoiceprintError, label, link
from ports import Speaker, Transcription, Word
from result import Err, Ok, Result

if TYPE_CHECKING:
    from fastapi.testclient import TestClient

ANN = (1.0, 0.0, 0.0)
BOB = (0.0, 1.0, 0.0)


def _wav() -> bytes:
    buffer = io.BytesIO()
    sf.write(buffer, np.zeros(16_000, np.float32), 16_000, format="WAV")
    return buffer.getvalue()


def _link(
    speakers: list[Speaker], known: list[diarization.Voiceprint]
) -> tuple[list[int], list[diarization.Voiceprint]]:
    result = link(speakers, known)
    assert isinstance(result, Ok)
    return result.value


def test_numbers_stay_with_the_voice_when_the_speaking_order_changes() -> None:
    numbers, known = _link([Speaker(ANN, ((0, 2),)), Speaker(BOB, ((2, 3),))], [])
    assert numbers == [1, 2]
    numbers, known = _link([Speaker((0.1, 0.99, 0.0), ((0, 1),)), Speaker(ANN, ((1, 2),))], known)
    assert numbers == [2, 1]
    assert len(known) == 2


def test_unknown_voice_gets_the_next_number() -> None:
    numbers, known = _link([Speaker((0.0, 0.0, 1.0), ((0, 1),))], [ANN, BOB])
    assert numbers == [3]
    assert known[:2] == [ANN, BOB]


def test_long_turns_weigh_more_in_a_voiceprint() -> None:
    _, [voice] = _link([Speaker((0.8, 0.6, 0.0), ((0, 1),))], [(9.0, 0.0, 0.0)])
    assert voice == pytest.approx((9.8, 0.6, 0.0))


def test_voiceprints_of_another_model_are_rejected() -> None:
    result = link([Speaker(ANN, ((0, 1),))], [(1.0, 0.0)])
    assert isinstance(result, Err)
    assert isinstance(result.error, VoiceprintError)


def test_words_go_to_the_turn_that_covers_them_or_the_nearest() -> None:
    speakers = [Speaker(ANN, ((0.0, 1.0), (4.0, 5.0))), Speaker(BOB, ((1.2, 3.0),))]
    words = [
        Word(" Hi", 0.1, 0.4),
        Word(" Bob.", 0.5, 1.1),
        Word(" Hey", 1.0, 1.6),  # more of it in Bob's turn
        Word(" Ann.", 3.1, 3.3),  # in the gap, closer to Bob
        Word(" So", 4.2, 4.4),
    ]
    assert label(words, speakers, [1, 2]) == [
        Segment(1, 0.1, 1.1, "Hi Bob."),
        Segment(2, 1.0, 3.3, "Hey Ann."),
        Segment(1, 4.2, 4.4, "So"),
    ]


def test_no_turns_means_no_segments() -> None:
    assert label([Word(" hum", 0.0, 1.0)], [], []) == []


class FakeStt:
    name = "fake"

    async def transcribe(
        self, audio: bytes, *, filename: str | None = None, words: bool = False
    ) -> Result[Transcription, Exception]:
        _ = (audio, filename)
        timed = (Word(" hi", 0.0, 0.4), Word(" hey", 0.6, 0.9)) if words else ()
        return Ok(Transcription(text="hi hey", language="en", confidence=0.5, words=timed))


class FakeDiarizer:
    name = "fake"
    sample_rate = 16_000

    def __init__(self, error: Exception | None = None) -> None:
        self._error = error

    def diarize(self, samples: Any) -> Result[list[Speaker], Exception]:
        assert len(samples) == 16_000
        if self._error is not None:
            return Err(self._error)
        return Ok([Speaker(BOB, ((0.0, 0.5),)), Speaker(ANN, ((0.5, 1.0),))])


PLAIN = {"text": "hi hey", "language": "en", "probability": 0.5}


def _post(client: TestClient, speakers: str | None, diarizer: FakeDiarizer | None) -> Any:
    client.app.state.stt = FakeStt()  # type: ignore[attr-defined]
    client.app.state.diarizer = diarizer  # type: ignore[attr-defined]
    data = {} if speakers is None else {"speakers": speakers}
    return client.post("/transcribe", files={"file": ("a.wav", _wav())}, data=data)


def test_route_labels_speakers_and_returns_voiceprints(client: TestClient) -> None:
    body = _post(client, json.dumps([ANN]), FakeDiarizer()).json()
    assert body["segments"] == [
        {"speaker": 2, "start": 0.0, "end": 0.4, "text": "hi"},
        {"speaker": 1, "start": 0.6, "end": 0.9, "text": "hey"},
    ]
    assert body["speakers"] == [[1.5, 0.0, 0.0], [0.0, 0.5, 0.0]]


@pytest.mark.parametrize(
    ("speakers", "diarizer"),
    [(None, FakeDiarizer()), ("[]", None), ("nope", None)],
    ids=["not asked", "off", "off and malformed"],
)
def test_route_without_labels_is_unchanged(
    client: TestClient, speakers: str | None, diarizer: FakeDiarizer | None
) -> None:
    assert _post(client, speakers, diarizer).json() == PLAIN


def test_route_keeps_the_transcript_when_the_diarizer_fails(client: TestClient) -> None:
    body = _post(client, json.dumps([ANN]), FakeDiarizer(RuntimeError("boom"))).json()
    assert body == {**PLAIN, "segments": [], "speakers": [list(ANN)]}


@pytest.mark.parametrize("speakers", ["nope", '{"a": 1}', "[[NaN]]", "[[1.0]]"])
def test_route_rejects_bad_voiceprints(client: TestClient, speakers: str) -> None:
    assert _post(client, speakers, FakeDiarizer()).status_code == 422


@pytest.mark.parametrize("diarizer", [FakeDiarizer(), None])
def test_health_reports_diarization(client: TestClient, diarizer: FakeDiarizer | None) -> None:
    client.app.state.stt = FakeStt()  # type: ignore[attr-defined]
    client.app.state.diarizer = diarizer  # type: ignore[attr-defined]
    assert client.get("/health").json()["stt_features"] == {"diarization": diarizer is not None}


class FakePipeline:
    """Mimics ``sherpa_onnx.OfflineSpeakerDiarization``: two speakers, one with two turns."""

    def process(self, samples: Any) -> FakePipeline:
        _ = samples
        return self

    def sort_by_start_time(self) -> list[SimpleNamespace]:
        return [
            SimpleNamespace(speaker=1, start=0.0, end=0.25),
            SimpleNamespace(speaker=0, start=0.25, end=0.5),
            SimpleNamespace(speaker=1, start=0.5, end=1.0),
        ]


class FakeExtractor:
    """Mimics ``sherpa_onnx.SpeakerEmbeddingExtractor``: embeds the sample count."""

    def create_stream(self) -> Any:
        fed: list[int] = []
        return SimpleNamespace(
            fed=fed,
            accept_waveform=lambda _rate, samples: fed.append(len(samples)),
            input_finished=lambda: None,
        )

    def compute(self, stream: Any) -> list[float]:
        return [float(sum(stream.fed)), 0.0]


def test_sherpa_adapter_groups_turns_and_embeds_each_voice_once() -> None:
    result = SherpaDiarizer(FakePipeline(), FakeExtractor()).diarize(np.zeros(16_000, np.float32))
    assert result == Ok(
        [Speaker((1.0, 0.0), ((0.0, 0.25), (0.5, 1.0))), Speaker((1.0, 0.0), ((0.25, 0.5),))]
    )


def test_sherpa_adapter_failure_is_err() -> None:
    boom = SimpleNamespace(process=lambda _: 1 / 0)
    result = SherpaDiarizer(boom, FakeExtractor()).diarize(np.zeros(1, np.float32))
    assert isinstance(result, Err)
