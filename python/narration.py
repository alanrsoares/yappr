"""Narration: shaping speech for a listener, around the engine call.

Text side: :class:`Lexicon` respells words before synthesis, so a name the
engine misreads is spoken right while callers keep the real spelling.

Audio side, for non-streamed speech only (a stream can't be measured ahead):
:func:`trim` cuts the silence engines leave at both ends, :func:`pace`
time-stretches toward a speaking rate with the pitch kept, :func:`join` puts
dialogue turns together with a short pause, and :func:`normalize` sets the
integrated loudness (ITU-R BS.1770) so clips from any engine match.
Pure numpy.
"""

from __future__ import annotations

import math
import re
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any

import numpy as np

from codec import resample
from ports import Audio

if TYPE_CHECKING:
    from collections.abc import Mapping, Sequence

type FloatArray = np.ndarray[Any, np.dtype[np.float32]]


@dataclass(frozen=True, slots=True)
class Lexicon:
    """Whole-word, case-sensitive respellings (``{"SQL": "sequel"}``)."""

    table: Mapping[str, str] = field(default_factory=dict)
    _pattern: re.Pattern[str] | None = field(init=False, default=None, compare=False)

    def __post_init__(self) -> None:
        # Longest first, so "RenOS" wins over "Ren" when both are listed.
        words = sorted((w for w in self.table if w), key=len, reverse=True)
        if words:
            alternatives = "|".join(re.escape(w) for w in words)
            # Lookarounds, not \b: \b fails next to a word's own punctuation ("C++", ".NET").
            object.__setattr__(self, "_pattern", re.compile(rf"(?<!\w)(?:{alternatives})(?!\w)"))

    def respell(self, text: str) -> str:
        if self._pattern is None:
            return text
        return self._pattern.sub(lambda m: self.table[m.group(0)], text)


@dataclass(frozen=True, slots=True)
class Narration:
    """The narration policy one server applies to every TTS request."""

    lexicon: Lexicon = field(default_factory=Lexicon)
    pace_wps: float | None = None
    loudness_lufs: float | None = None

    def shape(self, audio: Audio, spoken: str) -> Audio:
        """Trim one clip, then pace it if a rate is set. ``spoken`` is the respelled text."""
        trimmed = trim(audio)
        if self.pace_wps is None:
            return trimmed
        return pace(trimmed, len(spoken.split()), self.pace_wps)

    def level(self, audio: Audio) -> Audio:
        """Normalize the finished clip if a loudness target is set."""
        return audio if self.loudness_lufs is None else normalize(audio, self.loudness_lufs)


_FRAME_S = 0.02
_TRIM_FLOOR_DB = -45.0  # below the loudest frame
_TRIM_PAD_S = 0.06


def trim(audio: Audio) -> Audio:
    """Cut leading and trailing frames more than 45 dB below the loudest one,
    keeping 60 ms of each edge so consonants are not clipped."""
    samples = audio.samples
    frame = max(1, int(audio.sample_rate * _FRAME_S))
    n = -(-samples.size // frame)  # the last partial frame counts too
    if n == 0:
        return audio
    flat = np.zeros(n * frame)
    flat[: samples.size] = samples
    frames = flat.reshape(n, frame)
    rms = np.sqrt(np.mean(frames**2, axis=1))
    peak = float(rms.max())
    if peak == 0.0:
        return audio
    loud = np.flatnonzero(rms >= peak * 10 ** (_TRIM_FLOOR_DB / 20))
    pad = int(audio.sample_rate * _TRIM_PAD_S)
    start = max(0, int(loud[0]) * frame - pad)
    end = min(samples.size, (int(loud[-1]) + 1) * frame + pad)
    return Audio(samples=samples[start:end], sample_rate=audio.sample_rate)


_MAX_STRETCH = 0.15


def pace(audio: Audio, words: int, target_wps: float) -> Audio:
    """Stretch ``audio`` toward ``target_wps`` words a second, by at most ±15%."""
    duration = audio.samples.size / audio.sample_rate
    if words == 0 or duration == 0:
        return audio
    rate = min(max(target_wps * duration / words, 1 - _MAX_STRETCH), 1 + _MAX_STRETCH)
    return stretch(audio, rate)


_WSOLA_FRAME_S = 0.04
_WSOLA_TOLERANCE_S = 0.01


def stretch(audio: Audio, rate: float) -> Audio:
    """WSOLA time-stretch: ``rate`` > 1 plays faster, < 1 slower; the pitch is kept.

    Each output frame is taken near its nominal input position, shifted by up
    to 10 ms to the spot that best continues the previous frame, then
    overlap-added with a Hann window, so the waveform stays in phase.
    """
    x = audio.samples.astype(np.float32)
    sr = audio.sample_rate
    n = int(sr * _WSOLA_FRAME_S)
    hop = n // 2
    tol = int(sr * _WSOLA_TOLERANCE_S)
    if abs(rate - 1) < 1e-3 or x.size < 2 * n:
        return audio
    out_len = int(x.size / rate)
    n_frames = max(1, -(-(out_len - n) // hop) + 1)  # ceil, so frames reach out_len
    padded = np.concatenate([np.zeros(tol, np.float32), x, np.zeros(n + hop + 2 * tol, np.float32)])

    def segment(pos: int, length: int = n) -> FloatArray:
        return padded[pos + tol : pos + tol + length]

    window = np.hanning(n).astype(np.float32)
    out = np.zeros(n_frames * hop + n, np.float32)
    norm = np.zeros_like(out)
    pos = 0
    for k in range(n_frames):
        nominal = min(round(k * hop * rate), x.size)
        if k > 0:
            follow = segment(pos + hop)  # what would naturally come after the last frame
            region = segment(nominal - tol, n + 2 * tol)
            pos = nominal - tol + int(np.argmax(np.correlate(region, follow, mode="valid")))
        out[k * hop : k * hop + n] += segment(pos) * window
        norm[k * hop : k * hop + n] += window
    stretched = out / np.maximum(norm, 1e-3)
    return Audio(samples=stretched[:out_len].astype(np.float32), sample_rate=sr)


_GAP_S = 0.3


def join(clips: Sequence[Audio], gap_s: float = _GAP_S) -> Audio:
    """Concatenate ``clips`` at the first one's rate with ``gap_s`` of silence between."""
    rate = clips[0].sample_rate
    gap = np.zeros(int(rate * gap_s), np.float32)
    parts: list[FloatArray] = []
    for i, clip in enumerate(clips):
        if i:
            parts.append(gap)
        parts.append(resample(clip.samples, clip.sample_rate, rate))
    return Audio(samples=np.concatenate(parts).astype(np.float32), sample_rate=rate)


# ITU-R BS.1770 K-weighting at 48 kHz: high shelf, then high-pass (b, a).
_K_STAGES = (
    (
        (1.53512485958697, -2.69169618940638, 1.19839281085285),
        (1.0, -1.69065929318241, 0.73248077421585),
    ),
    ((1.0, -2.0, 1.0), (1.0, -1.99004745483398, 0.99007225036621)),
)
_LOUDNESS_RATE = 48_000
_BLOCK_S = 0.4
_ABSOLUTE_GATE = -70.0
_RELATIVE_GATE = -10.0
_PEAK_CEILING = 10 ** (-1 / 20)  # -1 dBFS
_BLOCK_BATCH = 256  # blocks per rfft: bounds memory on long clips


def _k_power(size: int) -> FloatArray:
    """|H|² of the K-weighting at each ``rfft`` bin of a ``size``-sample block,
    times the bin's share of a two-sided spectrum (Parseval)."""
    z = np.exp(-1j * 2 * np.pi * np.fft.rfftfreq(size))
    power = np.ones(z.size)
    for b, a in _K_STAGES:
        power *= np.abs(np.polyval(b[::-1], z) / np.polyval(a[::-1], z)) ** 2
    power[1 : size // 2 + (size % 2)] *= 2
    return power.astype(np.float32)


def loudness(audio: Audio) -> float:
    """Integrated loudness in LUFS (BS.1770 gating); ``-inf`` for silence.

    Blocks are 400 ms with 75% overlap; K-weighting is applied to each block's
    spectrum rather than as a time-domain filter, which needs no scipy.
    """
    x = resample(audio.samples, audio.sample_rate, _LOUDNESS_RATE).astype(np.float64)
    size = min(x.size, int(_LOUDNESS_RATE * _BLOCK_S))
    if size == 0:
        return -math.inf
    step = max(1, size // 4)
    blocks = np.lib.stride_tricks.sliding_window_view(x, size)[::step]  # a view, no copy
    weights = _k_power(size)
    power = np.concatenate(
        [
            (np.abs(np.fft.rfft(blocks[i : i + _BLOCK_BATCH], axis=1)) ** 2) @ weights / size**2
            for i in range(0, len(blocks), _BLOCK_BATCH)
        ]
    )
    with np.errstate(divide="ignore"):
        block_lufs = -0.691 + 10 * np.log10(power)
    gated = power[block_lufs > _ABSOLUTE_GATE]
    if gated.size == 0:
        return -math.inf
    relative = -0.691 + 10 * math.log10(float(gated.mean())) + _RELATIVE_GATE
    kept = power[block_lufs > max(relative, _ABSOLUTE_GATE)]
    return -0.691 + 10 * math.log10(float(kept.mean()))


def normalize(audio: Audio, target_lufs: float) -> Audio:
    """Gain ``audio`` to ``target_lufs``. The gain never pushes a sample past
    -1 dBFS, so a very peaky clip can end quieter than the target."""
    current = loudness(audio)
    if not math.isfinite(current):
        return audio
    gain = 10 ** ((target_lufs - current) / 20)
    peak = float(np.abs(audio.samples).max())
    if peak * gain > _PEAK_CEILING:
        gain = _PEAK_CEILING / peak
    return Audio(samples=(audio.samples * gain).astype(np.float32), sample_rate=audio.sample_rate)
