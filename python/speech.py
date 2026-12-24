"""TTS policy shared by every synthesis route.

Routes translate the wire format and map errors to HTTP status codes;
:class:`Speech` owns everything in between: whose turn it is on the engine,
respelling through the :mod:`narration` lexicon, Voice resolution (engine voices
and saved ones), dropping the parameters an engine doesn't advertise in
:class:`ports.TtsFeatures`, shaping non-streamed audio (trim, pace, loudness),
and encoding the engine's samples once through :mod:`codec`. A new TTS route
calls a :class:`Speech` method and stays thin.
"""

from __future__ import annotations

import asyncio
import logging
from collections.abc import Generator
from contextlib import closing
from dataclasses import dataclass
from functools import partial
from typing import TYPE_CHECKING, NoReturn

from codec import OutputFormat, StreamEncoder, encode
from narration import Narration, join
from result import Err, Ok, Result

if TYPE_CHECKING:
    from collections.abc import AsyncGenerator, Iterator, Sequence

    from ports import Audio, TtsEngine, VoiceReference
    from voices import VoiceStore

_log = logging.getLogger(__name__)


class UnknownVoiceError(LookupError):
    """A strict request named a voice the engine can't speak. The text is safe to show clients."""


def resolve_voice(
    engine: TtsEngine, requested: str | None, *, strict: bool = False
) -> Result[str, Exception]:
    """Map a requested voice id to one ``engine`` accepts.

    Case-insensitive match against :meth:`TtsEngine.voices`. ``None`` resolves to
    ``engine.default_voice``. So does an unknown id, with a warning (except on
    engines without named voices, which ignore the id), unless ``strict``: then
    it is an :class:`UnknownVoiceError`.
    """
    if requested is None:
        return Ok(engine.default_voice)

    def pick(ids: list[str]) -> Result[str, Exception]:
        found = {i.lower(): i for i in ids}.get(requested.lower())
        if found is not None:
            return Ok(found)
        if strict:
            return Err(UnknownVoiceError("Voice not found."))
        if engine.features.named_voices:
            _log.warning("Unknown voice %r; using default %r", requested, engine.default_voice)
        return Ok(engine.default_voice)

    return engine.voices().and_then(lambda voices: pick([v.id for v in voices]))


@dataclass(frozen=True, slots=True)
class _Speaker:
    """Who speaks: an engine voice, plus the clip to clone when there is one."""

    voice: str
    reference: VoiceReference | None = None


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


class Speech:
    """The one way to make speech on this server.

    Holds the engine, the Narration policy and the saved voices, so no caller
    can leave one out. Every method waits for its turn: one render or stream at
    a time, because streaming decoders keep state on the shared model (Qwen3)
    and HTTP engines (Breeze) hold a sync lock across a stream.

    The engine always runs on the event loop thread. GPU backends pin their
    compute stream to the thread that loaded the weights, so load the engine,
    and await these methods, on one loop.
    """

    def __init__(
        self,
        engine: TtsEngine,
        *,
        narration: Narration | None = None,
        voices: VoiceStore | None = None,
    ) -> None:
        self.engine = engine
        self._narration = narration or Narration()
        self._voices = voices
        self._turn = asyncio.Lock()

    async def synthesize(
        self,
        text: str,
        *,
        voice: str | None = None,
        speed: float | None = None,
        reference: VoiceReference | None = None,
        design: str | None = None,
        fmt: OutputFormat | None = None,
        strict: bool = False,
    ) -> Result[bytes, Exception]:
        """Render ``text`` and encode it as ``fmt``.

        ``voice`` is an engine voice or a saved one; a ``reference`` wins over it.
        A voice that can't be spoken falls back to the default one, or with
        ``strict`` is an :class:`UnknownVoiceError`. ``speed`` is forced to 1.0 on
        engines without ``features.speed``; ``reference`` is dropped without
        ``features.cloning`` and ``design`` without ``features.design``.
        ``fmt=None`` means 16-bit WAV at the engine's own sample rate. The clip is
        trimmed, then paced and leveled when the Narration policy says so.
        """
        speaker = self._speaker(voice, reference, strict=strict)
        async with self._turn:
            return speaker.and_then(
                lambda who: self._render(text, who, speed=speed, design=design)
            ).and_then(lambda audio: self._finish(audio, fmt))

    async def synthesize_with_alignment(
        self,
        text: str,
        *,
        voice: str | None = None,
        speed: float | None = None,
        fmt: OutputFormat,
    ) -> Result[tuple[bytes, Alignment], Exception]:
        """:meth:`synthesize`, plus an estimated :class:`Alignment` of ``text``
        (the caller's spelling, not the respelled one) over the final clip."""

        def finish(audio: Audio) -> Result[tuple[bytes, Alignment], Exception]:
            leveled = self._narration.level(audio)
            seconds = len(leveled.samples) / leveled.sample_rate
            return encode(leveled, fmt).map(lambda data: (data, estimate_alignment(text, seconds)))

        speaker = self._speaker(voice)
        async with self._turn:
            return speaker.and_then(lambda who: self._render(text, who, speed=speed)).and_then(
                finish
            )

    async def dialogue(
        self, turns: Sequence[tuple[str, str | None]], *, fmt: OutputFormat
    ) -> Result[bytes, Exception]:
        """Render ``(text, voice)`` turns in order and join them into one clip.

        Each turn gets :meth:`synthesize`'s policy; turns are separated by a short
        pause, and loudness is set once over the whole clip. The first failing
        turn's error is the result.
        """
        if not turns:
            return Err(ValueError("A dialogue needs at least one turn."))
        clips: list[Audio] = []
        async with self._turn:
            for text, voice in turns:
                rendered = self._speaker(voice).and_then(partial(self._render, text))
                if isinstance(rendered, Err):
                    return Err(rendered.error)
                clips.append(rendered.value)
            return self._finish(join(clips), fmt)

    async def stream(
        self,
        text: str,
        *,
        voice: str | None = None,
        speed: float | None = None,
        fmt: OutputFormat,
    ) -> Result[AsyncGenerator[bytes], Exception]:
        """Render ``text`` as a stream of ``fmt`` bytes, piece by piece.

        Same respelling, voice and speed policy as :meth:`synthesize`; no trim,
        pace or loudness, which need the whole clip. The first piece renders
        before this returns, so an up-front failure is an ``Err``, not a broken
        stream. A later failure is logged and ends the stream early. The stream
        keeps its turn until it ends or is closed, so the caller must close it.
        """
        chunks = self._stream_in_turn(text, self._speaker(voice), speed, fmt)
        try:
            # Also starts the generator: closing one that never started would skip its cleanup.
            await anext(chunks)
        except Exception as exc:  # noqa: BLE001 - whatever stopped the first piece is the Err
            return Err(exc)
        return Ok(chunks)

    async def _stream_in_turn(
        self,
        text: str,
        speaker: Result[_Speaker, Exception],
        speed: float | None,
        fmt: OutputFormat,
    ) -> AsyncGenerator[bytes]:
        """Yield ``b""`` once the first piece is ready, then the audio.

        Pieces are pulled here, on the loop thread: Starlette would iterate a
        sync iterator on a worker thread, which GPU engines cannot use.
        """
        async with self._turn:
            chunks = speaker.and_then(lambda who: self._open_stream(text, who, speed, fmt)).match(
                ok=lambda c: c, err=_raise
            )
            with closing(chunks):
                first = next(chunks, b"")  # opens the encoder, so its failure is up-front too
                yield b""
                if first:
                    yield first
                for chunk in chunks:
                    if chunk:
                        yield chunk

    def _open_stream(
        self, text: str, who: _Speaker, speed: float | None, fmt: OutputFormat
    ) -> Result[Generator[bytes], Exception]:
        pieces = self.engine.stream(
            self._narration.lexicon.respell(text),
            voice=who.voice,
            speed=self._speed(speed),
            reference=who.reference,
        )
        empty: Result[Audio, Exception] = Err(ValueError("No audio generated (empty text?)"))
        return next(pieces, empty).map(lambda audio: _encode_pieces(audio, pieces, fmt))

    def _speaker(
        self,
        requested: str | None,
        reference: VoiceReference | None = None,
        *,
        strict: bool = False,
    ) -> Result[_Speaker, Exception]:
        """Voice resolution: an engine voice wins over a saved one."""
        engine = self.engine
        saved = self._voices.get(requested) if self._voices and requested else None
        if saved is None or isinstance(resolve_voice(engine, requested, strict=True), Ok):
            clip = reference if engine.features.cloning else None
            return resolve_voice(engine, requested, strict=strict).map(lambda v: _Speaker(v, clip))
        if engine.features.cloning:
            return Ok(_Speaker(engine.default_voice, reference or saved.reference))
        if strict:
            return Err(UnknownVoiceError(f"{engine.name} can't speak saved voices."))
        _log.warning(
            "%s can't speak saved voice %r; using default %r",
            engine.name,
            requested,
            engine.default_voice,
        )
        return Ok(_Speaker(engine.default_voice))

    def _speed(self, speed: float | None) -> float:
        return speed if self.engine.features.speed and speed is not None else 1.0

    def _render(
        self, text: str, who: _Speaker, *, speed: float | None = None, design: str | None = None
    ) -> Result[Audio, Exception]:
        """Respell, synthesize and shape one clip (trim, then pace when set)."""
        spoken = self._narration.lexicon.respell(text)
        return self.engine.synthesize(
            spoken,
            voice=who.voice,
            speed=self._speed(speed),
            reference=who.reference,
            design=design if self.engine.features.design else None,
        ).map(lambda audio: self._narration.shape(audio, spoken))

    def _finish(self, audio: Audio, fmt: OutputFormat | None) -> Result[bytes, Exception]:
        leveled = self._narration.level(audio)
        return encode(leveled, fmt or OutputFormat("wav", leveled.sample_rate))


def _raise(exc: Exception) -> NoReturn:
    raise exc


def _encode_pieces(
    first: Audio, rest: Iterator[Result[Audio, Exception]], fmt: OutputFormat
) -> Generator[bytes]:
    try:
        encoder = StreamEncoder(fmt, first.sample_rate)
        yield encoder.write(first.samples)
        for piece in rest:
            if isinstance(piece, Err):
                _log.error("TTS stream failed part-way; ending it early: %s", piece.error)
                break
            yield encoder.write(piece.value.samples)
        yield encoder.close()
    finally:
        # An engine can hold a lock while it streams, and an error's traceback would
        # keep the stream alive: end it before the next request gets its turn.
        if isinstance(rest, Generator):
            rest.close()
