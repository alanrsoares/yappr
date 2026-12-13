"""Narration: lexicon respelling and the audio shaping steps (pure numpy)."""

from __future__ import annotations

import math
from typing import Any

import numpy as np
import pytest

import narration
from narration import Lexicon, Narration
from ports import Audio

FloatArray = np.ndarray[Any, np.dtype[np.float32]]


def _tone(seconds: float, hz: float = 220.0, amp: float = 0.3, rate: int = 24_000) -> FloatArray:
    t = np.arange(int(rate * seconds), dtype=np.float32) / rate
    return (amp * np.sin(2 * np.pi * hz * t)).astype(np.float32)


def _silence(seconds: float, rate: int = 24_000) -> FloatArray:
    return np.zeros(int(rate * seconds), np.float32)


def test_lexicon_respells_whole_words_only() -> None:
    lexicon = Lexicon({"SQL": "sequel", "C++": "see plus plus", "Ren": "X", "RenOS": "Ren-oss"})
    assert (
        lexicon.respell("SQL, C++ and RenOS; not SQLite or Rent. Ren.")
        == "sequel, see plus plus and Ren-oss; not SQLite or Rent. X."
    )


def test_empty_lexicon_is_identity() -> None:
    assert Lexicon().respell("Hello SQL") == "Hello SQL"


def test_trim_cuts_edge_silence_and_keeps_padding() -> None:
    audio = Audio(np.concatenate([_silence(0.5), _tone(1.0), _silence(1.0)]), 24_000)
    trimmed = narration.trim(audio)
    assert trimmed.samples.size / 24_000 == pytest.approx(1.0 + 2 * 0.06, abs=0.03)


def test_trim_keeps_audio_in_the_final_partial_frame() -> None:
    tail = _tone(0.01)  # 240 samples: shorter than one 20 ms frame
    audio = Audio(np.concatenate([_tone(1.0), _silence(0.1), tail]), 24_000)
    assert narration.trim(audio).samples.size == audio.samples.size


def test_trim_leaves_all_silent_audio_alone() -> None:
    audio = Audio(_silence(0.5), 24_000)
    assert narration.trim(audio) is audio


@pytest.mark.parametrize("rate", [0.85, 1.15])
def test_stretch_changes_length_and_keeps_pitch(rate: float) -> None:
    stretched = narration.stretch(Audio(_tone(3.0), 24_000), rate)
    assert stretched.samples.size == int(3.0 * 24_000 / rate)
    spectrum = np.abs(np.fft.rfft(stretched.samples))
    peak_hz = np.argmax(spectrum) * 24_000 / stretched.samples.size
    assert peak_hz == pytest.approx(220.0, abs=2.0)


def test_stretch_fills_the_whole_output() -> None:
    stretched = narration.stretch(Audio(_tone(1.0), 24_000), 0.85)
    assert np.abs(stretched.samples[-400:]).max() > 0.1


def test_loudness_is_the_same_in_any_batch_size(monkeypatch: pytest.MonkeyPatch) -> None:
    audio = Audio(np.concatenate([_tone(2.0, amp=0.1), _tone(3.0, amp=0.5)]), 24_000)
    whole = narration.loudness(audio)
    monkeypatch.setattr(narration, "_BLOCK_BATCH", 3)
    assert narration.loudness(audio) == pytest.approx(whole, abs=1e-9)


def test_pace_clamps_to_fifteen_percent() -> None:
    # 2 words in 4 s is 0.5 wps; reaching 2.5 wps would need 5x, so it stops at 1.15x.
    paced = narration.pace(Audio(_tone(4.0), 24_000), words=2, target_wps=2.5)
    assert paced.samples.size == int(4.0 * 24_000 / 1.15)


def test_loudness_matches_bs1770_reference_tone() -> None:
    # BS.1770: a 0 dBFS 997 Hz sine reads -3.01 LUFS.
    tone = Audio(_tone(3.0, hz=997.0, amp=1.0, rate=48_000), 48_000)
    assert narration.loudness(tone) == pytest.approx(-3.01, abs=0.05)


def test_loudness_of_silence_is_minus_infinity() -> None:
    assert narration.loudness(Audio(_silence(1.0), 24_000)) == -math.inf


def test_normalize_reaches_target() -> None:
    quiet = Audio(_tone(2.0, hz=997.0, amp=0.05), 24_000)
    assert narration.loudness(narration.normalize(quiet, -16.0)) == pytest.approx(-16.0, abs=0.1)


def test_normalize_never_pushes_peaks_past_minus_one_dbfs() -> None:
    loud = narration.normalize(Audio(_tone(2.0, hz=997.0, amp=0.5), 24_000), 0.0)
    assert float(np.abs(loud.samples).max()) == pytest.approx(10 ** (-1 / 20), abs=1e-4)


def test_join_puts_a_pause_between_clips_at_the_first_rate() -> None:
    joined = narration.join([Audio(_tone(1.0), 24_000), Audio(_tone(1.0, rate=48_000), 48_000)])
    assert joined.sample_rate == 24_000
    assert joined.samples.size == 24_000 + int(0.3 * 24_000) + 24_000


def test_shape_paces_only_when_set() -> None:
    clip = Audio(_tone(2.0), 24_000)
    assert Narration().shape(clip, "one two").samples.size == clip.samples.size
    # 6 words in 2 s is 3 wps; slowing to 2.5 wps would need 0.83x, so it stops at 0.85x.
    paced = Narration(pace_wps=2.5).shape(clip, "one two three four five six")
    assert paced.samples.size == int(2.0 * 24_000 / 0.85)
