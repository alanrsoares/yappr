"""When each word of a known text is spoken in a clip.

No TTS engine reports timings, so an STT engine listens to the clip and
:func:`align` lays the words it heard over the text. The text always wins: a
word that was heard differently (``SQL`` as "sequel") keeps its spelling and
takes the time of what was heard in its place. Text that nothing was heard for
is spread evenly over the time that is left.
"""

from __future__ import annotations

import logging
import re
from dataclasses import dataclass
from difflib import SequenceMatcher
from typing import TYPE_CHECKING

import numpy as np

from result import Err, Ok, Result

if TYPE_CHECKING:
    from collections.abc import Iterator, Sequence

    from ports import SttEngine, Word

_log = logging.getLogger(__name__)

# The smallest unit that matches: "push-to-talk" is three, and so is "3.5 kg".
_ATOM = re.compile(r"\w+(?:['\u2019]\w+)*")


@dataclass(frozen=True, slots=True)
class AlignedWord:
    """One word of the text with its punctuation, in seconds from the start of the clip."""

    text: str
    start: float
    end: float
    loss: float
    """The share of the word that was not heard as written: 0.0 is measured, 1.0 a guess."""


@dataclass(frozen=True, slots=True)
class Alignment:
    """Timings of a text, per character and per word, in seconds from the start of the clip."""

    characters: list[str]
    starts: list[float]
    ends: list[float]
    words: list[AlignedWord]

    @property
    def loss(self) -> float:
        return sum(w.loss for w in self.words) / len(self.words) if self.words else 0.0


@dataclass(frozen=True, slots=True)
class _Atom:
    key: str
    start: float
    end: float


def _key(atom: str) -> str:
    return atom.casefold().replace("\u2019", "").replace("'", "")


def _heard_atoms(words: Sequence[Word]) -> Iterator[_Atom]:
    """Split heard words like the text's, sharing a word's time by length."""
    for word in words:
        found = list(_ATOM.finditer(word.text))
        if not found:
            continue
        # Its leading space and its punctuation take no time.
        first = found[0].start()
        per_character = (word.end - word.start) / (found[-1].end() - first)
        for m in found:
            yield _Atom(
                _key(m.group()),
                word.start + (m.start() - first) * per_character,
                word.start + (m.end() - first) * per_character,
            )


def align(text: str, heard: Sequence[Word], seconds: float) -> Alignment:
    """Lay ``heard`` over ``text``, spoken in a clip of ``seconds``."""
    written = list(_ATOM.finditer(text))
    atoms = list(_heard_atoms(heard))
    matcher = SequenceMatcher(
        None, [_key(m.group()) for m in written], [a.key for a in atoms], autojunk=False
    )
    # Known moments: (position in the text, seconds). The rest lies between them.
    moments: list[tuple[int, float]] = []
    measured: set[int] = set()  # where each atom heard as written starts
    for op, i1, i2, j1, j2 in matcher.get_opcodes():
        if op == "equal":
            for m, atom in zip(written[i1:i2], atoms[j1:j2], strict=True):
                moments += [(m.start(), atom.start), (m.end(), atom.end)]
                measured.add(m.start())
        elif op == "replace":
            moments += [
                (written[i1].start(), atoms[j1].start),
                (written[i2 - 1].end(), atoms[j2 - 1].end),
            ]
    # An untimed first or last word reaches to the edge of the clip.
    if not moments or moments[0][0] > written[0].start():
        moments.insert(0, (0, 0.0))
    if not written or moments[-1][0] < written[-1].end():
        moments.append((len(text), seconds))

    at = [position for position, _ in moments]
    # Engines report times that overlap a little, or that pass the end of the clip.
    times = np.clip(np.maximum.accumulate([t for _, t in moments]), 0.0, seconds)
    edges = [round(float(t), 3) for t in np.interp(range(len(text) + 1), at, times)]

    def timed(word: re.Match[str]) -> AlignedWord:
        # An atom holds no whitespace, so the ones in a word are those of `written`.
        spoken = list(_ATOM.finditer(text, word.start(), word.end()))
        unheard = sum(m.start() not in measured for m in spoken)
        return AlignedWord(
            text=word.group(),
            start=edges[spoken[0].start() if spoken else word.start()],
            end=edges[spoken[-1].end() if spoken else word.end()],
            loss=unheard / len(spoken) if spoken else 0.0,
        )

    return Alignment(
        characters=list(text),
        starts=edges[:-1],
        ends=edges[1:],
        words=[timed(m) for m in re.finditer(r"\S+", text)],
    )


async def listen(
    stt: SttEngine, clip: bytes, text: str, seconds: float | None, *, filename: str | None = None
) -> Result[Alignment, Exception]:
    """:func:`align` ``text`` with what ``stt`` hears in ``clip``. Without
    ``seconds`` the clip counts as long as its last word."""
    heard = await stt.transcribe(clip, filename=filename, words=True)
    return heard.map(
        lambda t: align(
            text, t.words, (t.words[-1].end if t.words else 0.0) if seconds is None else seconds
        )
    )


async def listen_or_estimate(
    stt: SttEngine | None, clip: bytes, text: str, seconds: float
) -> Alignment:
    """:func:`listen`, or an even spread when there is no engine or it fails."""
    if stt is None:
        return align(text, (), seconds)
    match await listen(stt, clip, text, seconds):
        case Ok(alignment):
            return alignment
        case Err(error):
            _log.warning("No word timings, estimating them: %s", error)
            return align(text, (), seconds)
