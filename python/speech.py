"""TTS policy shared by every synthesis route.

Routes translate the wire format and map errors to HTTP status codes; this
module owns everything in between: respelling through the :mod:`narration`
lexicon, Voice resolution, dropping the parameters an engine doesn't advertise
in :class:`ports.TtsFeatures`, shaping non-streamed audio (trim, pace,
loudness), and encoding the engine's samples once through :mod:`codec`. A new
TTS route calls :func:`synthesize`, :func:`synthesize_with_alignment`,
:func:`synthesize_stream` or :func:`dialogue` and stays thin.
"""

from __future__ import annotations

import logging
from dataclasses import dataclass
from typing import TYPE_CHECKING

from codec import OutputFormat, StreamEncoder, encode
from narration import Narration, join
from result import Err, Ok, Result

if TYPE_CHECKING:
    from collections.abc import Iterator, Sequence

    from ports import Audio, TtsEngine, VoiceReference

_log = logging.getLogger(__name__)


def resolve_voice(engine: TtsEngine, requested: str | None) -> Result[str, Exception]:
    """Map a requested voice id to one ``engine`` accepts.

    Case-insensitive match against :meth:`TtsEngine.voices`. ``None`` or an
    unknown id resolves to ``engine.default_voice``; an unknown id also logs a
    warning, except on engines without named voices, which ignore the id.
    """
    if requested is None:
        return Ok(engine.default_voice)

    def pick(ids: list[str]) -> str:
        found = {i.lower(): i for i in ids}.get(requested.lower())
        if found is None:
            if engine.features.named_voices:
                _log.warning("Unknown voice %r; using default %r", requested, engine.default_voice)
            return engine.default_voice
        return found

    return engine.voices().map(lambda voices: pick([v.id for v in voices]))


_PLAIN = Narration()


def _speed(engine: TtsEngine, speed: float | None) -> float:
    return speed if engine.features.speed and speed is not None else 1.0


def _render(
    engine: TtsEngine,
    text: str,
    *,
    voice: str | None,
    speed: float | None,
    reference: VoiceReference | None,
    narration: Narration,
    design: str | None = None,
) -> Result[Audio, Exception]:
    """Respell, synthesize and shape one clip (trim, then pace when set)."""
    spoken = narration.lexicon.respell(text)
    return (
        resolve_voice(engine, voice)
        .and_then(
            lambda resolved: engine.synthesize(
                spoken,
                voice=resolved,
                speed=_speed(engine, speed),
                reference=reference if engine.features.cloning else None,
                design=design if engine.features.design else None,
            )
        )
        .map(lambda audio: narration.shape(audio, spoken))
    )


def _finish(
    audio: Audio, fmt: OutputFormat | None, narration: Narration
) -> Result[bytes, Exception]:
    leveled = narration.level(audio)
    return encode(leveled, fmt or OutputFormat("wav", leveled.sample_rate))


def synthesize(
    engine: TtsEngine,
    text: str,
    *,
    voice: str | None = None,
    speed: float | None = None,
    reference: VoiceReference | None = None,
    design: str | None = None,
    fmt: OutputFormat | None = None,
    narration: Narration = _PLAIN,
) -> Result[bytes, Exception]:
    """Render ``text`` and encode it as ``fmt``.

    ``speed`` defaults to 1.0 and is forced to 1.0 on engines without
    ``features.speed``; ``reference`` is dropped on engines without
    ``features.cloning`` and ``design`` on engines without ``features.design``. ``fmt=None`` means 16-bit WAV at the engine's own
    sample rate (``POST /synthesize``). The clip is trimmed, then paced and
    leveled when ``narration`` sets a rate or a loudness.
    """
    return _render(
        engine,
        text,
        voice=voice,
        speed=speed,
        reference=reference,
        narration=narration,
        design=design,
    ).and_then(lambda audio: _finish(audio, fmt, narration))


@dataclass(frozen=True, slots=True)
class Alignment:
    """Per-character timings, in seconds from the start of the clip."""

    characters: list[str]
    starts: list[float]
    ends: list[float]


def estimate_alignment(text: str, seconds: float) -> Alignment:
    """Spread ``text``'s characters evenly over a clip of ``seconds``.

    shortcut: no engine reports timings, so pauses and slow words drift; upgrade
    to forced alignment (e.g. Whisper word timestamps) when captions need it.
    """
    step = seconds / len(text) if text else 0.0
    return Alignment(
        characters=list(text),
        starts=[round(i * step, 3) for i in range(len(text))],
        ends=[round((i + 1) * step, 3) for i in range(len(text))],
    )


def synthesize_with_alignment(
    engine: TtsEngine,
    text: str,
    *,
    voice: str | None = None,
    speed: float | None = None,
    reference: VoiceReference | None = None,
    fmt: OutputFormat,
    narration: Narration = _PLAIN,
) -> Result[tuple[bytes, Alignment], Exception]:
    """:func:`synthesize`, plus an estimated :class:`Alignment` of ``text``
    (the caller's spelling, not the respelled one) over the final clip."""

    def finish(audio: Audio) -> Result[tuple[bytes, Alignment], Exception]:
        leveled = narration.level(audio)
        seconds = len(leveled.samples) / leveled.sample_rate
        return encode(leveled, fmt).map(lambda data: (data, estimate_alignment(text, seconds)))

    return _render(
        engine, text, voice=voice, speed=speed, reference=reference, narration=narration
    ).and_then(finish)


def dialogue(
    engine: TtsEngine,
    turns: Sequence[tuple[str, str | None, VoiceReference | None]],
    *,
    fmt: OutputFormat,
    narration: Narration = _PLAIN,
) -> Result[bytes, Exception]:
    """Render ``(text, voice, reference)`` turns in order and join them into one clip.

    Each turn gets :func:`synthesize`'s policy; turns are separated by a short
    pause, and loudness is set once over the whole clip. The first failing
    turn's error is the result.
    """
    if not turns:
        return Err(ValueError("A dialogue needs at least one turn."))
    clips: list[Audio] = []
    for text, voice, reference in turns:
        rendered = _render(
            engine, text, voice=voice, speed=None, reference=reference, narration=narration
        )
        if isinstance(rendered, Err):
            return Err(rendered.error)
        clips.append(rendered.value)
    return _finish(join(clips), fmt, narration)


def synthesize_stream(
    engine: TtsEngine,
    text: str,
    *,
    voice: str | None = None,
    speed: float | None = None,
    reference: VoiceReference | None = None,
    fmt: OutputFormat,
    narration: Narration = _PLAIN,
) -> Result[Iterator[bytes], Exception]:
    """Render ``text`` as a stream of ``fmt`` bytes, piece by piece.

    Same respelling, voice, speed and reference policy as :func:`synthesize`; no trim,
    pace or loudness, which need the whole clip. The first piece renders
    before this returns, so an up-front failure is an ``Err`` (a 500), not a
    broken stream. A later failure is logged and ends the stream early.
    """

    def start(resolved: str) -> Result[Iterator[bytes], Exception]:
        pieces = engine.stream(
            narration.lexicon.respell(text),
            voice=resolved,
            speed=_speed(engine, speed),
            reference=reference if engine.features.cloning else None,
        )
        empty: Result[Audio, Exception] = Err(ValueError("No audio generated (empty text?)"))
        first = next(pieces, empty)
        return first.map(lambda audio: _encode_pieces(audio, pieces, fmt))

    return resolve_voice(engine, voice).and_then(start)


def _encode_pieces(
    first: Audio, rest: Iterator[Result[Audio, Exception]], fmt: OutputFormat
) -> Iterator[bytes]:
    encoder = StreamEncoder(fmt, first.sample_rate)
    yield encoder.write(first.samples)
    for piece in rest:
        if isinstance(piece, Err):
            _log.error("TTS stream failed part-way; ending it early: %s", piece.error)
            break
        yield encoder.write(piece.value.samples)
    yield encoder.close()
