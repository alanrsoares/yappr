"""Codec: decode (STT input), resample with low-pass, encode (TTS output)."""

from __future__ import annotations

import io
from typing import TYPE_CHECKING

import numpy as np
import pytest
import soundfile as sf  # type: ignore[import-untyped]

from codec import OUTPUT_FORMATS, OutputFormat, decode, encode
from ports import Audio
from result import Err, Ok

if TYPE_CHECKING:
    from tests.conftest import FloatArray


def _tone(hz: float, rate: int, seconds: float = 1.0, amp: float = 0.5) -> FloatArray:
    t = np.arange(int(rate * seconds), dtype=np.float32) / rate
    return (amp * np.sin(2 * np.pi * hz * t)).astype(np.float32)


def _wav(samples: np.ndarray, rate: int, subtype: str = "PCM_16") -> bytes:
    buffer = io.BytesIO()
    sf.write(buffer, samples, rate, format="WAV", subtype=subtype)
    return buffer.getvalue()


def _rms(samples: np.ndarray) -> float:
    edge = 200  # skip filter edge transients
    return float(np.sqrt(np.mean(samples[edge:-edge].astype(np.float64) ** 2)))


def test_encode_downsampling_does_not_alias() -> None:
    """A 6 kHz tone is above pcm_8000's 4 kHz Nyquist: it must be filtered
    out, not folded down to an audible 2 kHz tone."""
    result = encode(Audio(_tone(6_000, 24_000), 24_000), OUTPUT_FORMATS["pcm_8000"])
    assert isinstance(result, Ok)
    out = np.frombuffer(result.value, dtype="<i2").astype(np.float64) / 32_767
    assert _rms(out) < 0.01  # unfiltered: ~0.35


def test_encode_clips_instead_of_wrapping() -> None:
    loud: FloatArray = np.array([2.0, -2.0, 0.0], dtype=np.float32)
    result = encode(Audio(loud, 24_000), OutputFormat("pcm", 24_000))
    assert isinstance(result, Ok)
    assert np.frombuffer(result.value, dtype="<i2").tolist() == [32_767, -32_767, 0]


def test_encode_wav_at_native_rate() -> None:
    result = encode(Audio(_tone(440, 24_000, 0.1), 24_000), OutputFormat("wav", 24_000))
    assert isinstance(result, Ok)
    info = sf.info(io.BytesIO(result.value))
    assert (info.samplerate, info.channels, info.subtype, info.frames) == (
        24_000,
        1,
        "PCM_16",
        2_400,
    )


@pytest.mark.parametrize("name", [n for n in OUTPUT_FORMATS if n.startswith("mp3_")])
def test_mp3_bitrates_match_format_name(name: str) -> None:
    fmt = OUTPUT_FORMATS[name]
    result = encode(Audio(_tone(440, 24_000, amp=0.3), 24_000), fmt)
    assert isinstance(result, Ok)
    info = sf.info(io.BytesIO(result.value))
    assert info.samplerate == fmt.sample_rate
    # ~1 s of CBR audio: byte size ≈ kbps * 125, allowing for framing/padding.
    assert abs(len(result.value) - fmt.bitrate_kbps * 125) < fmt.bitrate_kbps * 125 * 0.25


def test_decode_downmixes_and_resamples() -> None:
    stereo = np.stack([_tone(440, 48_000), np.zeros(48_000, dtype=np.float32)], axis=1)
    result = decode(_wav(stereo, 48_000, "FLOAT"), 16_000)
    assert isinstance(result, Ok)
    samples = result.value
    assert samples.dtype == np.float32
    assert samples.shape == (16_000,)
    # Mean of a 0.5 tone and silence: a 0.25-amplitude tone, RMS ≈ 0.177.
    assert _rms(samples) == pytest.approx(0.25 / np.sqrt(2), rel=0.05)


def test_decode_downsampling_does_not_alias() -> None:
    """STT uploads at 48 kHz go to Whisper at 16 kHz: a 10 kHz tone is above
    the new 8 kHz Nyquist and must not fold down to an audible 6 kHz tone."""
    result = decode(_wav(_tone(10_000, 48_000), 48_000, "FLOAT"), 16_000)
    assert isinstance(result, Ok)
    assert _rms(result.value) < 0.01  # unfiltered: ~0.35


def test_decode_short_upload_keeps_duration() -> None:
    """Inputs shorter than the low-pass filter must not grow: 48 frames at
    48 kHz are 1 ms, so 16 frames at 16 kHz."""
    result = decode(_wav(_tone(440, 48_000, seconds=0.001), 48_000, "FLOAT"), 16_000)
    assert isinstance(result, Ok)
    assert result.value.shape == (16,)


def test_decode_unreadable_bytes_is_err() -> None:
    assert isinstance(decode(b"not audio", 16_000), Err)
