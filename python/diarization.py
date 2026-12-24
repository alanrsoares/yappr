"""Speaker labels for transcripts.

A :class:`ports.Diarizer` finds the voices in one clip; this module gives each
word of the transcript a speaker, and keeps the numbers stable over the clips
of one recording. It holds no state: the caller sends back the voiceprints from
the previous clip, and speaker N is the N-th of them.
"""

from __future__ import annotations

import asyncio
import logging
from dataclasses import dataclass
from itertools import groupby
from typing import TYPE_CHECKING

import numpy as np

from codec import decode
from result import Err, Ok, Result

if TYPE_CHECKING:
    from collections.abc import Sequence

    from ports import Diarizer, Speaker, SttEngine, Transcription, Word

type Voiceprint = tuple[float, ...]
"""Sum of a speaker's unit embeddings, weighted by seconds of speech, so a long
turn counts more than a short one."""

_log = logging.getLogger(__name__)

_SAME_SPEAKER = 0.55
"""Cosine similarity from which two voiceprints are one person. Measured with
TitaNet small on 30 s chunks of 2-4 speaker recordings: below 0.5 two people
merge for good; above 0.6 one person splits in two."""


class VoiceprintError(ValueError):
    """The caller's voiceprints did not come from the active diarizer."""


@dataclass(frozen=True, slots=True)
class Segment:
    """Consecutive words of one speaker (numbered from 1), in seconds."""

    speaker: int
    start: float
    end: float
    text: str


@dataclass(frozen=True, slots=True)
class SpeakerTranscript:
    transcription: Transcription
    segments: list[Segment]
    voiceprints: list[Voiceprint]
    """Every speaker so far; send them with the next clip of the recording."""


async def transcribe(
    engine: SttEngine,
    diarizer: Diarizer,
    audio: bytes,
    *,
    filename: str | None = None,
    known: Sequence[Voiceprint] = (),
) -> Result[SpeakerTranscript, Exception]:
    """Transcribe one clip and label who speaks.

    A diarizer failure costs only the labels: the transcript comes back with no
    segments. ``Err`` is a failed transcription or a :class:`VoiceprintError`.
    """
    transcribed, diarized = await asyncio.gather(
        engine.transcribe(audio, filename=filename, words=True),
        asyncio.to_thread(
            lambda: decode(audio, diarizer.sample_rate).and_then(diarizer.diarize),
        ),
    )
    if isinstance(transcribed, Err):
        return Err(transcribed.error)
    if isinstance(diarized, Err):
        _log.warning("Speaker labels failed; transcript has none: %s", diarized.error)
        return Ok(SpeakerTranscript(transcribed.value, [], list(known)))
    speakers = diarized.value
    return link(speakers, known).map(
        lambda linked: SpeakerTranscript(
            transcribed.value,
            label(transcribed.value.words, speakers, linked[0]),
            linked[1],
        )
    )


def link(
    speakers: Sequence[Speaker], known: Sequence[Voiceprint]
) -> Result[tuple[list[int], list[Voiceprint]], Exception]:
    """Number each clip speaker: the closest known voice, or a new one."""
    if len({len(v) for v in (*known, *(s.voiceprint for s in speakers))}) > 1:
        return Err(VoiceprintError("Voiceprints have the wrong length for this diarizer."))
    prints = [np.asarray(v, dtype=np.float64) for v in known]
    numbers: list[int] = []
    for speaker in speakers:
        voice = np.asarray(speaker.voiceprint, dtype=np.float64)
        scores = [float(voice @ p) / (float(np.linalg.norm(p)) or 1.0) for p in prints]
        best = int(np.argmax(scores)) if scores else -1
        if best < 0 or scores[best] < _SAME_SPEAKER:
            best = len(prints)
            prints.append(np.zeros_like(voice))
        prints[best] = prints[best] + voice * sum(end - start for start, end in speaker.turns)
        numbers.append(best + 1)
    return Ok((numbers, [tuple(p.tolist()) for p in prints]))


def label(
    words: Sequence[Word], speakers: Sequence[Speaker], numbers: Sequence[int]
) -> list[Segment]:
    """Give each word the speaker whose turn covers most of it (else the nearest
    turn), and join consecutive words of one speaker."""
    turns = [
        (start, end, number)
        for speaker, number in zip(speakers, numbers, strict=True)
        for start, end in speaker.turns
    ]
    if not turns:
        return []

    def speaker_of(word: Word) -> int:
        # Positive is seconds of overlap, negative is the gap to the turn.
        return max(turns, key=lambda t: min(t[1], word.end) - max(t[0], word.start))[2]

    segments: list[Segment] = []
    for number, group in groupby(words, key=speaker_of):
        run = list(group)
        text = "".join(w.text for w in run).strip()
        if text:
            segments.append(Segment(number, run[0].start, run[-1].end, text))
    return segments
