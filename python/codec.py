"""The server's one audio codec: decode, resample and encode.

TTS engines return raw float samples (:class:`ports.Audio`); :func:`encode`
turns them into what the client asked for, once: raw s16le mono PCM, 16-bit
WAV, or CBR MP3 at one of ElevenLabs' documented sample-rate / bitrate pairs.
:func:`decode` turns uploaded audio into mono float samples at the rate an STT
engine wants. Both resample through :func:`resample`, which low-passes before
downsampling so nothing aliases. Pure numpy + soundfile, no ffmpeg.
"""

from __future__ import annotations

import io
import struct
from dataclasses import dataclass
from typing import TYPE_CHECKING, Any, Literal

import numpy as np
import soundfile as sf  # type: ignore[import-untyped]

from result import Err, Ok, Result

if TYPE_CHECKING:
    from ports import Audio

type Codec = Literal["pcm", "wav", "mp3"]
type FloatArray = np.ndarray[Any, np.dtype[np.float32]]

DEFAULT_OUTPUT_FORMAT = "mp3_44100_128"
"""ElevenLabs' default when ``output_format`` is omitted."""

_PCM_RATES = (8_000, 16_000, 22_050, 24_000, 44_100, 48_000)
# ElevenLabs' documented MP3 formats: (sample rate, kbps).
_MP3_FORMATS = (
    (22_050, 32),
    (24_000, 48),
    (44_100, 32),
    (44_100, 64),
    (44_100, 96),
    (44_100, 128),
    (44_100, 192),
)
_MEDIA_TYPES: dict[Codec, str] = {"pcm": "audio/pcm", "wav": "audio/wav", "mp3": "audio/mpeg"}


@dataclass(frozen=True, slots=True)
class OutputFormat:
    codec: Codec
    sample_rate: int
    bitrate_kbps: int = 0

    @property
    def media_type(self) -> str:
        return _MEDIA_TYPES[self.codec]


OUTPUT_FORMATS: dict[str, OutputFormat] = {
    **{f"pcm_{rate}": OutputFormat("pcm", rate) for rate in _PCM_RATES},
    **{f"wav_{rate}": OutputFormat("wav", rate) for rate in _PCM_RATES},
    **{f"mp3_{rate}_{kbps}": OutputFormat("mp3", rate, kbps) for rate, kbps in _MP3_FORMATS},
}
"""Every ``output_format`` value the route accepts, keyed by its wire name."""


def decode(data: bytes, sample_rate: int) -> Result[FloatArray, Exception]:
    """Decode any soundfile format (WAV/FLAC/OGG/…), downmix to mono and
    resample to ``sample_rate``. ``Err`` for formats soundfile can't read."""
    try:
        samples, rate = sf.read(io.BytesIO(data), dtype="float32", always_2d=True)
        mono: FloatArray = samples.mean(axis=1, dtype=np.float32)
        return Ok(resample(mono, rate, sample_rate))
    except Exception as exc:  # noqa: BLE001 — boundary, return Result
        return Err(exc)


def duration(data: bytes) -> float | None:
    """Seconds of audio in ``data``; ``None`` for formats soundfile can't read."""
    try:
        return float(sf.info(io.BytesIO(data)).duration)
    except Exception:  # noqa: BLE001 — boundary, unknown is an answer
        return None


def encode(audio: Audio, fmt: OutputFormat) -> Result[bytes, Exception]:
    """Resample ``audio`` to ``fmt.sample_rate`` and encode it. Samples are
    clipped to [-1, 1] first so integer conversion never wraps."""
    try:
        resampled = resample(audio.samples, audio.sample_rate, fmt.sample_rate)
        mono = np.clip(resampled, -1.0, 1.0)
        if fmt.codec == "pcm":
            return Ok(np.rint(mono * 32_767).astype("<i2").tobytes())
        buffer = io.BytesIO()
        if fmt.codec == "wav":
            sf.write(buffer, mono, fmt.sample_rate, format="WAV", subtype="PCM_16")
        else:
            sf.write(
                buffer,
                mono,
                fmt.sample_rate,
                format="MP3",
                bitrate_mode="CONSTANT",
                compression_level=_mp3_compression_level(fmt),
            )
        return Ok(buffer.getvalue())
    except Exception as exc:  # noqa: BLE001 — boundary, return Result
        return Err(exc)


class StreamEncoder:
    """Encode audio piece by piece for a streaming response, as :func:`encode` would.

    :meth:`write` returns the bytes ready so far; :meth:`close` returns the rest.
    PCM is plain s16le; WAV gets a header with unknown sizes up front; MP3 frames
    come out of libsndfile's encoder as they fill. shortcut: each piece resamples
    on its own, so pieces at a rate other than the engine's can click faintly at
    their seams; carry filter state across pieces if that is ever audible.
    """

    def __init__(self, fmt: OutputFormat, src_rate: int) -> None:
        self._fmt = fmt
        self._src_rate = src_rate
        self._buffer = io.BytesIO()
        self._sent = 0
        self._mp3 = (
            sf.SoundFile(
                self._buffer,
                "w",
                samplerate=fmt.sample_rate,
                channels=1,
                format="MP3",
                bitrate_mode="CONSTANT",
                compression_level=_mp3_compression_level(fmt),
            )
            if fmt.codec == "mp3"
            else None
        )
        self._header = _streaming_wav_header(fmt.sample_rate) if fmt.codec == "wav" else b""

    def write(self, samples: FloatArray) -> bytes:
        mono = np.clip(resample(samples, self._src_rate, self._fmt.sample_rate), -1.0, 1.0)
        if self._mp3 is not None:
            self._mp3.write(mono)
            return self._drain()
        header, self._header = self._header, b""
        return header + np.rint(mono * 32_767).astype("<i2").tobytes()

    def close(self) -> bytes:
        if self._mp3 is not None:
            # Closing rewrites the info tag in bytes already sent; players accept the stale one.
            self._mp3.close()
            return self._drain()
        header, self._header = self._header, b""
        return header

    def _drain(self) -> bytes:
        data = self._buffer.getvalue()[self._sent :]
        self._sent += len(data)
        return data


def _streaming_wav_header(sample_rate: int) -> bytes:
    """16-bit mono WAV header with the RIFF and data sizes set to the maximum
    (unknown length), the usual convention for streamed WAV."""
    unknown = 0xFFFFFFFF
    return (
        struct.pack("<4sI4s", b"RIFF", unknown, b"WAVE")
        + struct.pack("<4sIHHIIHH", b"fmt ", 16, 1, 1, sample_rate, sample_rate * 2, 2, 16)
        + struct.pack("<4sI", b"data", unknown)
    )


_LOWPASS_TAPS = 101


def _lowpass(samples: FloatArray, cutoff: float) -> FloatArray:
    """Windowed-sinc FIR low-pass (Hamming, ~53 dB stopband). ``cutoff`` is in
    cycles/sample (0 < cutoff < 0.5)."""
    n = np.arange(_LOWPASS_TAPS) - (_LOWPASS_TAPS - 1) / 2
    taps = 2 * cutoff * np.sinc(2 * cutoff * n) * np.hamming(_LOWPASS_TAPS)
    taps /= taps.sum()
    # mode="same" returns max(len) frames, so short inputs would grow: crop "full".
    start = (_LOWPASS_TAPS - 1) // 2
    full = np.convolve(samples, taps)
    return full[start : start + samples.size].astype(np.float32)


def resample(samples: FloatArray, src_rate: int, dst_rate: int) -> FloatArray:
    """Linear-interpolation resample; identity when rates match (the Kokoro
    ``pcm_24000`` fast path). Downsampling low-passes first, just under the
    new Nyquist, so content above it does not alias."""
    if src_rate == dst_rate or samples.size == 0:
        return samples
    if dst_rate < src_rate:
        samples = _lowpass(samples, 0.45 * dst_rate / src_rate)
    n_out = max(1, round(samples.size * dst_rate / src_rate))
    positions = np.arange(n_out, dtype=np.float64) * (src_rate / dst_rate)
    return np.interp(positions, np.arange(samples.size), samples).astype(np.float32)


def _mp3_compression_level(fmt: OutputFormat) -> float:
    """libsndfile maps CBR ``compression_level`` 0..1 linearly onto the MPEG
    version's bitrate range (MPEG-1 ≥32 kHz: 320→32 kbps; MPEG-2: 160→8 kbps).
    libsndfile rejects exactly 1.0, so cap just below; LAME snaps to 32 kbps."""
    low, high = (32, 320) if fmt.sample_rate >= 32_000 else (8, 160)
    return min((high - fmt.bitrate_kbps) / (high - low), 0.999)
