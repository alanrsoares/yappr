"""ElevenLabs-compatible routes (``/v1/text-to-speech/{voice_id}``, ``/v1/voices``).

Uses the ``client`` fixture's fake Kokoro engine, so responses exercise the
real port → adapter → encoder path.
"""

from __future__ import annotations

import io
from typing import TYPE_CHECKING, Any

import numpy as np
import pytest
import soundfile as sf  # type: ignore[import-untyped]

from adapters.kokoro_engine import KokoroEngine
from output_format import OUTPUT_FORMATS, OutputFormat, encode
from result import Err, Ok
from server import app
from tests.conftest import FakeKokoroPipeline, RaisingPipeline

if TYPE_CHECKING:
    from collections.abc import Generator

    from fastapi.testclient import TestClient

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
    app.state.tts = KokoroEngine(pipeline)
    response = _tts(
        client,
        "/v1/text-to-speech/am_onyx?output_format=pcm_24000",
        voice_settings={"stability": 0.5, "similarity_boost": 0.7, "speed": 1.1},
        language_code="en",
    )
    assert response.status_code == 200
    assert pipeline.calls == [{"text": "hello", "voice": "am_onyx", "speed": 1.1}]


def test_engine_failure_is_500_without_leaking(client: TestClient) -> None:
    """Same contract as /synthesize: e.g. a voice id Kokoro can't load."""
    app.state.tts = KokoroEngine(RaisingPipeline())
    response = _tts(client, "/v1/text-to-speech/nope?output_format=pcm_24000")
    assert response.status_code == 500
    assert response.json() == {"detail": "Internal server error"}


def test_503_when_engine_unloaded(client: TestClient) -> None:
    app.state.tts = None
    response = _tts(client, "/v1/text-to-speech/af_sky?output_format=pcm_24000")
    assert response.status_code == 503


def test_v1_voices_shape(client: TestClient) -> None:
    response = client.get("/v1/voices")
    assert response.status_code == 200
    voices = response.json()["voices"]
    assert len(voices) == 20
    assert {"voice_id": "af_sky", "name": "af_sky"} in voices


def test_downsampling_does_not_alias() -> None:
    """A 6 kHz tone is above pcm_8000's 4 kHz Nyquist: it must be filtered
    out, not folded down to an audible 2 kHz tone."""
    rate = 24_000
    t = np.arange(rate) / rate
    buffer = io.BytesIO()
    sf.write(buffer, 0.5 * np.sin(2 * np.pi * 6_000 * t), rate, format="WAV", subtype="PCM_16")
    result = encode(buffer.getvalue(), OUTPUT_FORMATS["pcm_8000"])
    assert isinstance(result, Ok)
    out = np.frombuffer(result.value, dtype="<i2").astype(np.float64) / 32_767
    rms = np.sqrt(np.mean(out[200:-200] ** 2))  # skip filter edge transients
    assert rms < 0.01  # unfiltered: ~0.35


def test_encode_clips_instead_of_wrapping() -> None:
    loud: FloatArray = np.array([2.0, -2.0, 0.0], dtype=np.float32)
    buffer = io.BytesIO()
    sf.write(buffer, loud, 24_000, format="WAV", subtype="FLOAT")
    result = encode(buffer.getvalue(), OutputFormat("pcm", 24_000))
    assert isinstance(result, Ok)
    assert np.frombuffer(result.value, dtype="<i2").tolist() == [32_767, -32_767, 0]


def test_encode_bad_input_is_err() -> None:
    assert isinstance(encode(b"not a wav", OUTPUT_FORMATS["pcm_24000"]), Err)


@pytest.mark.parametrize("name", [n for n in OUTPUT_FORMATS if n.startswith("mp3_")])
def test_mp3_bitrates_match_format_name(name: str) -> None:
    fmt = OUTPUT_FORMATS[name]
    tone: FloatArray = (0.3 * np.sin(np.arange(24_000) * 2 * np.pi * 440 / 24_000)).astype(
        np.float32
    )
    buffer = io.BytesIO()
    sf.write(buffer, tone, 24_000, format="WAV")
    result = encode(buffer.getvalue(), fmt)
    assert isinstance(result, Ok)
    info = sf.info(io.BytesIO(result.value))
    assert info.samplerate == fmt.sample_rate
    # ~1 s of CBR audio: byte size ≈ kbps * 125, allowing for framing/padding.
    assert abs(len(result.value) - fmt.bitrate_kbps * 125) < fmt.bitrate_kbps * 125 * 0.25
