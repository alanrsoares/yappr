"""Laying heard words over a known text."""

from __future__ import annotations

import time

from alignment import Alignment, align
from ports import Word


def _words(alignment: Alignment) -> list[tuple[str, float, float, float]]:
    return [(w.text, w.start, w.end, w.loss) for w in alignment.words]


def test_words_take_the_times_they_were_heard_at() -> None:
    heard = (Word(" hello", 0.5, 0.9), Word(" there.", 2.0, 2.4))
    result = align("“Hello,” there!", heard, 3.0)
    assert _words(result) == [("“Hello,”", 0.5, 0.9, 0.0), ("there!", 2.0, 2.4, 0.0)]
    assert result.loss == 0.0
    # The pause belongs to the punctuation and the space, not to a word.
    assert result.starts[result.characters.index("t")] == 2.0


def test_a_respelled_word_keeps_its_spelling_and_takes_the_heard_time() -> None:
    heard = (Word(" use", 0.0, 0.3), Word(" sequel", 0.4, 1.0), Word(" now", 1.2, 1.5))
    result = align("Use SQL now", heard, 1.6)
    assert _words(result)[1] == ("SQL", 0.4, 1.0, 1.0)
    assert result.loss == 1 / 3


def test_hyphens_and_apostrophes_match_however_they_were_split() -> None:
    heard = (
        Word(" don't", 0.0, 0.3),
        Word(" push", 0.3, 0.6),
        Word("-to", 0.6, 0.8),
        Word("-talk", 0.8, 1.2),
    )
    result = align("Don\u2019t push-to-talk", heard, 1.2)
    assert _words(result) == [("Don\u2019t", 0.0, 0.3, 0.0), ("push-to-talk", 0.3, 1.2, 0.0)]


def test_missed_words_share_the_time_around_them() -> None:
    result = align("one two three", (Word(" two", 1.0, 2.0),), 3.0)
    one, two, three = result.words
    assert (two.start, two.end) == (1.0, 2.0)
    assert one.start == 0.0
    assert one.end < 1.0
    assert three.start > 2.0
    assert three.end == 3.0


def test_times_never_go_back_or_past_the_end() -> None:
    heard = (Word(" a", 0.0, 0.6), Word(" b", 0.5, 0.7), Word(" c", 0.7, 9.0))
    result = align("a b c", heard, 1.0)
    edges = [result.starts[0], *result.ends]
    assert edges == sorted(edges)
    assert edges[-1] == 1.0


def test_nothing_heard_spreads_the_text_evenly() -> None:
    result = align("abcd", (), 1.0)
    assert result.starts == [0.0, 0.25, 0.5, 0.75]
    assert result.ends == [0.25, 0.5, 0.75, 1.0]
    assert result.loss == 1.0


def test_a_long_text_takes_linear_time() -> None:
    start = time.perf_counter()
    assert len(align("word " * 20_000, (), 60.0).words) == 20_000
    # It runs on the event loop. A scan of the whole text for each word takes over 10 s.
    assert time.perf_counter() - start < 2


def test_text_without_words() -> None:
    assert align("", (), 1.0) == Alignment([], [], [], [])
    assert _words(align("— !", (), 1.0)) == [("—", 0.0, 0.333, 0.0), ("!", 0.667, 1.0, 0.0)]
