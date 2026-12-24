"""ElevenLabs-compatible routes (text-to-speech, dialogue, voices, speech-to-text).

Uses the ``client`` fixture's fake Kokoro engine, so responses exercise the
real route → speech → adapter → codec path.
"""

from __future__ import annotations

import asyncio
import base64
import gc
import io
import json
from typing import TYPE_CHECKING, Any

import numpy as np
import pytest
import soundfile as sf  # type: ignore[import-untyped]

from adapters.kokoro_engine import KokoroEngine
from ports import Transcription, Word
from result import Err, Ok
from server import app
from tests.conftest import FakeKokoroPipeline, RaisingPipeline, mount
from tests.test_speech import FakeEngine
from voices import VoiceStore

if TYPE_CHECKING:
    from collections.abc import Generator
    from pathlib import Path

    from fastapi.testclient import TestClient

    from result import Result
    from speech import Speech
    from tests.conftest import FloatArray

_FAKE_SAMPLES_24K = 2 * 1_200  # two 50 ms chunks at 24 kHz (see conftest)


class RecordingPipeline(FakeKokoroPipeline):
    def __init__(self) -> None:
        self.calls: list[dict[str, Any]] = []

    def __call__(
        self,
        text: str,
        voice: str = "af_aoede",
        speed: float = 1.0,
    ) -> Generator[tuple[str, str, FloatArray], None, None]:
        self.calls.append({"text": text, "voice": voice, "speed": speed})
        return super().__call__(text, voice, speed)


def _tts(client: TestClient, path: str, **body: Any) -> Any:
    return client.post(
        path,
        json={"text": "hello", "model_id": "eleven_multilingual_v2", **body},
        headers={"xi-api-key": "ignored"},
    )


def test_pcm_24000_is_raw_s16le_mono(client: TestClient) -> None:
    response = _tts(client, "/v1/text-to-speech/af_sky?output_format=pcm_24000")
    assert response.status_code == 200
    assert response.headers["content-type"] == "audio/pcm"
    body = response.content
    assert body[:4] != b"RIFF"
    assert len(body) == _FAKE_SAMPLES_24K * 2
    samples = np.frombuffer(body, dtype="<i2")
    # Fake sine has amplitude 0.05 → ~1638 in int16.
    assert 1_500 < np.abs(samples).max() < 1_700


@pytest.mark.parametrize("rate", [8_000, 16_000, 22_050, 44_100, 48_000])
def test_pcm_resamples_to_requested_rate(client: TestClient, rate: int) -> None:
    response = _tts(client, f"/v1/text-to-speech/af_sky?output_format=pcm_{rate}")
    assert response.status_code == 200
    assert len(response.content) == round(_FAKE_SAMPLES_24K * rate / 24_000) * 2


def test_wav_format_is_16bit_wav_at_rate(client: TestClient) -> None:
    response = _tts(client, "/v1/text-to-speech/af_sky?output_format=wav_16000")
    assert response.status_code == 200
    assert response.headers["content-type"] == "audio/wav"
    info = sf.info(io.BytesIO(response.content))
    assert (info.samplerate, info.channels, info.subtype) == (16_000, 1, "PCM_16")


def test_default_format_is_mp3_44100(client: TestClient) -> None:
    response = _tts(client, "/v1/text-to-speech/af_sky")
    assert response.status_code == 200
    assert response.headers["content-type"] == "audio/mpeg"
    info = sf.info(io.BytesIO(response.content))
    assert (info.format, info.samplerate) == ("MP3", 44_100)


def test_unsupported_format_is_422_json(client: TestClient) -> None:
    response = _tts(client, "/v1/text-to-speech/af_sky?output_format=opus_48000_64")
    assert response.status_code == 422
    [error] = response.json()["detail"]
    assert error["loc"] == ["query", "output_format"]
    assert error["type"] == "value_error"
    assert "opus_48000_64" in error["msg"]
    assert "pcm_24000" in error["msg"]


def test_voice_id_and_speed_reach_engine_and_unknown_fields_ignored(
    client: TestClient,
) -> None:
    pipeline = RecordingPipeline()
    mount(KokoroEngine(pipeline))
    response = _tts(
        client,
        "/v1/text-to-speech/am_onyx?output_format=pcm_24000",
        voice_settings={"stability": 0.5, "similarity_boost": 0.7, "speed": 1.1},
        language_code="en",
    )
    assert response.status_code == 200
    assert pipeline.calls == [{"text": "hello", "voice": "am_onyx", "speed": 1.1}]


def test_engine_failure_is_500_without_leaking(client: TestClient) -> None:
    """Same contract as /synthesize: an engine failure is a bare 500."""
    mount(KokoroEngine(RaisingPipeline()))
    response = _tts(client, "/v1/text-to-speech/nope?output_format=pcm_24000")
    assert response.status_code == 500
    assert response.json() == {"detail": "Internal server error"}


def test_503_when_engine_unloaded(client: TestClient) -> None:
    app.state.speech = None
    response = _tts(client, "/v1/text-to-speech/af_sky?output_format=pcm_24000")
    assert response.status_code == 503


def test_v1_voices_shape(client: TestClient) -> None:
    response = client.get("/v1/voices")
    assert response.status_code == 200
    voices = response.json()["voices"]
    assert len(voices) == 20
    assert {"voice_id": "af_sky", "name": "af_sky", "source": "engine"} in voices


class FailsAfterFirstPipeline:
    """One good chunk, then the engine fails part-way."""

    def __call__(self, text: str, voice: str = "af_aoede", speed: float = 1.0) -> Any:
        _ = (text, voice, speed)
        yield ("x", "y", np.full(1_200, 0.05, dtype=np.float32))
        raise RuntimeError("boom")


_STREAM = "/v1/text-to-speech/af_sky/stream"


def test_stream_pcm_matches_non_stream_bytes(client: TestClient) -> None:
    whole = _tts(client, "/v1/text-to-speech/af_sky?output_format=pcm_24000").content
    response = _tts(client, f"{_STREAM}?output_format=pcm_24000")
    assert response.status_code == 200
    assert response.headers["content-type"] == "audio/pcm"
    assert response.content == whole


def test_stream_wav_has_header_then_samples(client: TestClient) -> None:
    body = _tts(client, f"{_STREAM}?output_format=wav_24000").content
    assert body[:4] == b"RIFF"
    assert len(body) == 44 + _FAKE_SAMPLES_24K * 2
    samples, rate = sf.read(io.BytesIO(body), dtype="int16", frames=_FAKE_SAMPLES_24K)
    assert (rate, len(samples)) == (24_000, _FAKE_SAMPLES_24K)


def test_stream_default_mp3_decodes(client: TestClient) -> None:
    response = _tts(client, _STREAM)
    assert response.headers["content-type"] == "audio/mpeg"
    samples, rate = sf.read(io.BytesIO(response.content))
    assert rate == 44_100
    assert len(samples) >= _FAKE_SAMPLES_24K * 44_100 // 24_000  # plus encoder padding


def test_stream_unsupported_format_is_422(client: TestClient) -> None:
    assert _tts(client, f"{_STREAM}?output_format=ogg_44100").status_code == 422


def test_stream_failure_before_audio_is_500(client: TestClient) -> None:
    mount(KokoroEngine(RaisingPipeline()))
    response = _tts(client, f"{_STREAM}?output_format=pcm_24000")
    assert response.status_code == 500
    assert response.json() == {"detail": "Internal server error"}


def test_stream_failure_part_way_ends_stream_early(client: TestClient) -> None:
    mount(KokoroEngine(FailsAfterFirstPipeline()))
    response = _tts(client, f"{_STREAM}?output_format=pcm_24000")
    assert response.status_code == 200
    assert len(response.content) == 1_200 * 2


@pytest.mark.usefixtures("client")
@pytest.mark.parametrize("pieces_heard", [0, 1])
def test_a_client_that_leaves_a_stream_gives_up_its_turn(pieces_heard: int) -> None:
    """Straight ASGI: TestClient always reads a response to its end."""
    scope = {
        "type": "http",
        "asgi": {"version": "3.0", "spec_version": "2.3"},
        "http_version": "1.1",
        "method": "POST",
        "path": _STREAM,
        "raw_path": _STREAM.encode(),
        "query_string": b"",
        "headers": [(b"content-type", b"application/json")],
        "state": {},
    }

    async def leave() -> None:
        gone = asyncio.Event()
        heard = 0
        asked = False
        if not pieces_heard:
            gone.set()

        async def receive() -> dict[str, Any]:
            nonlocal asked
            if not asked:
                asked = True
                return {"type": "http.request", "body": b'{"text": "hi"}'}
            await gone.wait()
            return {"type": "http.disconnect"}

        async def send(message: Any) -> None:
            nonlocal heard
            heard += bool(message.get("body"))
            if heard == pieces_heard:
                gone.set()
            await asyncio.sleep(0)  # as a socket does: the disconnect gets noticed

        await app(scope, receive, send)
        speech: Speech = app.state.speech
        rendered = await asyncio.wait_for(speech.synthesize("next"), timeout=2)
        assert isinstance(rendered, Ok)

    gc.disable()  # the collector would close the dropped stream, some day
    try:
        asyncio.run(leave())
    finally:
        gc.enable()


def test_stream_503_when_engine_unloaded(client: TestClient) -> None:
    app.state.speech = None
    assert _tts(client, f"{_STREAM}?output_format=pcm_24000").status_code == 503


def test_dialogue_returns_one_clip_with_turns_in_order(client: TestClient) -> None:
    pipeline = RecordingPipeline()
    mount(KokoroEngine(pipeline))
    response = client.post(
        "/v1/text-to-dialogue?output_format=pcm_24000",
        json={
            "inputs": [
                {"text": "First.", "voice_id": "am_onyx"},
                {"text": "Second.", "voice_id": "21m00Tcm4"},
            ],
            "model_id": "eleven_v3",
            "settings": {"stability": 0.5},
        },
    )
    assert response.status_code == 200
    assert response.headers["content-type"] == "audio/pcm"
    assert [(c["text"], c["voice"]) for c in pipeline.calls] == [
        ("First.", "am_onyx"),
        ("Second.", "af_aoede"),
    ]
    assert len(response.content) == (2 * _FAKE_SAMPLES_24K + int(0.3 * 24_000)) * 2


@pytest.mark.parametrize("body", [{"inputs": []}, {"inputs": [{"text": "", "voice_id": "a"}]}, {}])
def test_dialogue_rejects_empty_input(client: TestClient, body: dict[str, Any]) -> None:
    assert client.post("/v1/text-to-dialogue", json=body).status_code == 422


def test_dialogue_turn_failure_is_500(client: TestClient) -> None:
    mount(KokoroEngine(RaisingPipeline()))
    response = client.post(
        "/v1/text-to-dialogue", json={"inputs": [{"text": "hi", "voice_id": "a"}]}
    )
    assert response.status_code == 500
    assert response.json() == {"detail": "Internal server error"}


class FakeStt:
    name = "fake"

    def __init__(self, result: Result[Transcription, Exception]) -> None:
        self.result = result
        self.calls: list[tuple[bytes, str | None]] = []

    async def transcribe(
        self,
        audio: bytes,
        *,
        filename: str | None = None,
        words: bool = False,  # noqa: ARG002 — the result decides
    ) -> Result[Transcription, Exception]:
        self.calls.append((audio, filename))
        return self.result


def _stt(client: TestClient, **fields: str) -> Any:
    return client.post(
        "/v1/speech-to-text",
        files={"file": ("clip.wav", b"RIFFdata", "audio/wav")},
        data={"model_id": "scribe_v1", "diarize": "true", **fields},
        headers={"xi-api-key": "ignored"},
    )


def test_speech_to_text_returns_elevenlabs_shape(client: TestClient) -> None:
    engine = FakeStt(Ok(Transcription(text="hello there", language="en", confidence=0.97)))
    app.state.stt = engine
    response = _stt(client)
    assert response.status_code == 200
    assert response.json() == {
        "text": "hello there",
        "language_code": "en",
        "language_probability": 0.97,
        "words": [],
    }
    assert engine.calls == [(b"RIFFdata", "clip.wav")]


_HEARD = Transcription(text="hello", words=(Word(" hel", 0.02, 0.05), Word(" lo", 0.06, 0.09)))


def test_speech_to_text_times_words_and_the_spaces_between(client: TestClient) -> None:
    app.state.stt = FakeStt(Ok(_HEARD))
    assert _stt(client).json()["words"] == [
        {"text": "hel", "type": "word", "start": 0.02, "end": 0.05},
        {"text": " ", "type": "spacing", "start": 0.05, "end": 0.06},
        {"text": "lo", "type": "word", "start": 0.06, "end": 0.09},
    ]
    assert _stt(client, timestamps_granularity="none").json()["words"] == []


def _align(client: TestClient) -> Any:
    return client.post(
        "/v1/forced-alignment",
        files={"file": ("clip.webm", b"not a wav", "audio/webm")},
        data={"text": "Hel, lo"},
    )


def test_forced_alignment_returns_elevenlabs_shape(client: TestClient) -> None:
    app.state.stt = FakeStt(Ok(_HEARD))
    body = _align(client).json()
    assert body["words"] == [
        {"text": "Hel,", "start": 0.02, "end": 0.05, "loss": 0.0},
        {"text": "lo", "start": 0.06, "end": 0.09, "loss": 0.0},
    ]
    assert body["characters"][0] == {"text": "H", "start": 0.02, "end": 0.03}
    assert body["loss"] == 0.0


def test_forced_alignment_needs_a_working_stt_engine(client: TestClient) -> None:
    assert _align(client).status_code == 503
    app.state.stt = FakeStt(Err(RuntimeError("boom")))
    assert _align(client).status_code == 500


def test_speech_to_text_503_when_stt_unavailable(client: TestClient) -> None:
    response = _stt(client)
    assert response.status_code == 503
    assert response.json() == {"detail": "Speech-to-text is unavailable."}


def test_speech_to_text_failure_is_500(client: TestClient) -> None:
    app.state.stt = FakeStt(Err(RuntimeError("/private/path boom")))
    response = _stt(client)
    assert response.status_code == 500
    assert response.json() == {"detail": "Internal server error"}


def _wav(seconds: float = 0.5, rate: int = 16_000) -> bytes:
    t = np.arange(int(seconds * rate)) / rate
    buf = io.BytesIO()
    sf.write(buf, (0.1 * np.sin(2 * np.pi * 220 * t)).astype(np.float32), rate, format="WAV")
    return buf.getvalue()


def _add_voice(client: TestClient, sample: bytes) -> Any:
    return client.post(
        "/v1/voices/add",
        data={"name": "Ada", "description": "ignored", "remove_background_noise": "false"},
        files=[("files", ("ada.wav", sample, "audio/wav"))],
    )


@pytest.fixture
def cloning(client: TestClient) -> FakeEngine:
    _ = client  # mount after the client fixture sets its own engines
    engine = FakeEngine(speed=False, cloning=True)
    mount(engine)
    app.state.stt = FakeStt(Ok(Transcription(text=" Hello, I am Ada. ", language="en")))
    return engine


@pytest.mark.parametrize(
    ("path", "body"),
    [
        ("/synthesize", {"text": "hi", "voice": "{id}"}),
        ("/v1/text-to-speech/{id}", {"text": "hi"}),
        ("/v1/text-to-speech/{id}/stream", {"text": "hi"}),
        ("/v1/text-to-speech/{id}/with-timestamps", {"text": "hi"}),
        ("/v1/text-to-dialogue", {"inputs": [{"text": "hi", "voice_id": "{id}"}]}),
    ],
)
def test_added_voice_speaks_through_its_reference(
    client: TestClient, cloning: FakeEngine, path: str, body: dict[str, Any]
) -> None:
    added = _add_voice(client, _wav())
    assert added.status_code == 200
    voice_id = added.json()["voice_id"]
    assert added.json() == {"voice_id": voice_id, "requires_verification": False}

    payload = json.loads(json.dumps(body).replace("{id}", voice_id))
    response = client.post(
        f"{path.replace('{id}', voice_id)}?output_format=pcm_24000", json=payload
    )
    assert response.status_code == 200
    [call] = cloning.calls
    assert call["voice"] == "a"  # the engine default; the reference carries the voice
    reference = call["reference"]
    assert reference.transcript == "Hello, I am Ada."
    info = sf.info(reference.audio_path)
    assert (info.samplerate, info.channels) == (16_000, 1)


def test_voices_lists_added_voices_after_engine_voices(
    client: TestClient, cloning: FakeEngine
) -> None:
    _ = cloning
    voice_id = _add_voice(client, _wav()).json()["voice_id"]
    assert client.get("/v1/voices").json() == {
        "voices": [
            {"voice_id": "a", "name": "a", "source": "engine"},
            {"voice_id": "b", "name": "b", "source": "engine"},
            {"voice_id": voice_id, "name": "Ada", "source": "cloned"},
        ]
    }
    with_meta = client.get("/v1/voices?metadata=1").json()["voices"]
    assert with_meta[-1]["transcript"] == "Hello, I am Ada."


def test_add_voice_with_transcript_and_design_skips_stt(
    client: TestClient, cloning: FakeEngine
) -> None:
    _ = cloning
    app.state.stt = None
    added = client.post(
        "/v1/voices/add",
        data={
            "name": "Late Night",
            "transcript": "  Welcome back to the broadcast. ",
            "design": " Warm baritone host ",
        },
        files=[("files", ("host.wav", _wav(), "audio/wav"))],
    )
    assert added.status_code == 200
    voice_id = added.json()["voice_id"]
    voices = client.get("/v1/voices?metadata=1").json()["voices"]
    saved = [v for v in voices if v["voice_id"] == voice_id]
    assert saved == [
        {
            "voice_id": voice_id,
            "name": "Late Night",
            "source": "cloned",
            "transcript": "Welcome back to the broadcast.",
            "design": "Warm baritone host",
        }
    ]


def test_voices_all_query_includes_saved_voices_on_non_cloning_engine(
    client: TestClient, cloning: FakeEngine
) -> None:
    _ = cloning
    voice_id = _add_voice(client, _wav()).json()["voice_id"]
    mount(FakeEngine(speed=True, cloning=False))
    default_ids = [v["voice_id"] for v in client.get("/v1/voices").json()["voices"]]
    all_ids = [v["voice_id"] for v in client.get("/v1/voices?all=1").json()["voices"]]
    assert voice_id not in default_ids
    assert voice_id in all_ids


def test_strict_tts_404s_unknown_voice_but_serves_known(
    client: TestClient, cloning: FakeEngine
) -> None:
    _ = cloning
    voice_id = _add_voice(client, _wav()).json()["voice_id"]
    assert _tts(client, "/v1/text-to-speech/nope?strict=1").status_code == 404
    assert _tts(client, "/v1/text-to-speech/nope").status_code == 200
    assert _tts(client, "/v1/text-to-speech/a?strict=1").status_code == 200
    assert _tts(client, f"/v1/text-to-speech/{voice_id}?strict=1").status_code == 200
    assert _tts(client, "/v1/text-to-speech/A?strict=1").status_code == 200  # ids ignore case
    # The voice is saved, but this engine would speak in another one.
    mount(FakeEngine(speed=False, cloning=False))
    refused = _tts(client, f"/v1/text-to-speech/{voice_id}?strict=1")
    assert (refused.status_code, refused.json()) == (
        404,
        {"detail": "fake can't speak saved voices."},
    )


def test_voice_sample_serves_saved_wav_and_404s_unknown(
    client: TestClient, cloning: FakeEngine
) -> None:
    _ = cloning
    voice_id = _add_voice(client, _wav()).json()["voice_id"]
    sample = client.get(f"/v1/voices/{voice_id}/sample")
    assert sample.status_code == 200
    assert sample.headers["content-type"] == "audio/wav"
    info = sf.info(io.BytesIO(sample.content))
    assert (info.samplerate, info.channels, info.subtype) == (16_000, 1, "PCM_16")
    assert client.get("/v1/voices/a/sample").status_code == 404
    assert client.get(f"/v1/voices/{'a' * 20}/sample").status_code == 404


def test_add_voice_needs_a_cloning_engine(client: TestClient) -> None:
    response = _add_voice(client, _wav())
    assert response.status_code == 422
    assert response.json() == {"detail": "The active TTS engine can't clone voices."}


def test_add_voice_needs_stt(client: TestClient, cloning: FakeEngine) -> None:
    _ = cloning
    app.state.stt = None
    assert _add_voice(client, _wav()).status_code == 503


def test_add_voice_rejects_unreadable_audio(client: TestClient, cloning: FakeEngine) -> None:
    _ = cloning
    stt = app.state.stt
    response = _add_voice(client, b"not audio")
    assert response.status_code == 422
    assert response.json() == {"detail": "Unreadable audio sample."}
    assert stt.calls == []


def test_add_voice_rejects_a_sample_without_speech(client: TestClient, cloning: FakeEngine) -> None:
    _ = cloning
    app.state.stt = FakeStt(Ok(Transcription(text="  ")))
    response = _add_voice(client, _wav())
    assert response.status_code == 422
    assert response.json() == {"detail": "No speech found in the audio sample."}
    assert client.get("/v1/voices").json()["voices"][-1]["voice_id"] == "b"


def test_delete_removes_an_added_voice(client: TestClient, cloning: FakeEngine) -> None:
    _ = cloning
    voice_id = _add_voice(client, _wav()).json()["voice_id"]
    assert client.delete(f"/v1/voices/{voice_id}").json() == {"status": "ok"}
    assert voice_id not in str(client.get("/v1/voices").json())
    assert client.delete(f"/v1/voices/{voice_id}").status_code == 404


@pytest.mark.parametrize("voice_id", ["a", "a" * 20, "..%2F..%2Fvoices"])
def test_delete_unknown_voice_is_404(client: TestClient, voice_id: str) -> None:
    # An encoded "../" doesn't match the route at all: the router's own 404.
    assert client.delete(f"/v1/voices/{voice_id}").status_code == 404


@pytest.mark.parametrize("voice_id", ["../voices", "a" * 20, "ADA"])
def test_unknown_or_unsafe_ids_are_not_cloned_voices(tmp_path: Path, voice_id: str) -> None:
    assert VoiceStore(tmp_path).get(voice_id) is None


def test_with_timestamps_returns_audio_and_even_character_timings(client: TestClient) -> None:
    response = _tts(client, "/v1/text-to-speech/af_sky/with-timestamps?output_format=pcm_24000")
    assert response.status_code == 200
    body = response.json()
    assert len(base64.b64decode(body["audio_base64"])) == _FAKE_SAMPLES_24K * 2
    alignment = body["alignment"]
    assert alignment["characters"] == list("hello")
    assert alignment["character_start_times_seconds"] == [0.0, 0.02, 0.04, 0.06, 0.08]
    assert alignment["character_end_times_seconds"] == [0.02, 0.04, 0.06, 0.08, 0.1]
    assert body["normalized_alignment"] == alignment


def test_with_timestamps_uses_the_words_the_stt_engine_hears(client: TestClient) -> None:
    stt = FakeStt(Ok(Transcription(text="hello", words=(Word(" hello", 0.05, 0.1),))))
    app.state.stt = stt
    response = _tts(client, "/v1/text-to-speech/af_sky/with-timestamps")
    starts = response.json()["alignment"]["character_start_times_seconds"]
    assert starts == [0.05, 0.06, 0.07, 0.08, 0.09]
    # It hears the clip as WAV, whatever format the caller asked for.
    assert stt.calls[0][0].startswith(b"RIFF")


def test_with_timestamps_estimates_when_the_stt_engine_fails(client: TestClient) -> None:
    app.state.stt = FakeStt(Err(RuntimeError("boom")))
    response = _tts(client, "/v1/text-to-speech/af_sky/with-timestamps")
    assert response.status_code == 200
    assert response.json()["alignment"]["character_start_times_seconds"][1] == 0.02


def test_with_timestamps_failure_is_500(client: TestClient) -> None:
    mount(KokoroEngine(RaisingPipeline()))
    response = _tts(client, "/v1/text-to-speech/af_sky/with-timestamps")
    assert response.status_code == 500
    assert response.json() == {"detail": "Internal server error"}
