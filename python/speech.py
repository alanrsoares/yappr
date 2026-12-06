"""TTS policy shared by every synthesis route.

Routes translate the wire format and map errors to HTTP status codes; this
module owns everything in between: Voice resolution, dropping the parameters
an engine doesn't advertise in :class:`ports.TtsFeatures`, and encoding the
engine's samples once through :mod:`codec`. A new TTS route calls
:func:`synthesize` and stays thin.
"""

from __future__ import annotations

import logging
from typing import TYPE_CHECKING

from codec import OutputFormat, StreamEncoder, encode
from result import Err, Ok, Result

if TYPE_CHECKING:
    from collections.abc import Iterator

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


def synthesize(
    engine: TtsEngine,
    text: str,
    *,
    voice: str | None = None,
    speed: float | None = None,
    reference: VoiceReference | None = None,
    fmt: OutputFormat | None = None,
) -> Result[bytes, Exception]:
    """Render ``text`` and encode it as ``fmt``.

    ``speed`` defaults to 1.0 and is forced to 1.0 on engines without
    ``features.speed``; ``reference`` is dropped on engines without
    ``features.cloning``. ``fmt=None`` means 16-bit WAV at the engine's own
    sample rate (``POST /synthesize``).
    """
    features = engine.features
    return (
        resolve_voice(engine, voice)
        .and_then(
            lambda resolved: engine.synthesize(
                text,
                voice=resolved,
                speed=speed if features.speed and speed is not None else 1.0,
                reference=reference if features.cloning else None,
            )
        )
        .and_then(lambda audio: encode(audio, fmt or OutputFormat("wav", audio.sample_rate)))
    )


def synthesize_stream(
    engine: TtsEngine,
    text: str,
    *,
    voice: str | None = None,
    speed: float | None = None,
    fmt: OutputFormat,
) -> Result[Iterator[bytes], Exception]:
    """Render ``text`` as a stream of ``fmt`` bytes, piece by piece.

    Same voice and speed policy as :func:`synthesize`. The first piece renders
    before this returns, so an up-front failure is an ``Err`` (a 500), not a
    broken stream. A later failure is logged and ends the stream early.
    """

    def start(resolved: str) -> Result[Iterator[bytes], Exception]:
        pieces = engine.stream(
            text,
            voice=resolved,
            speed=speed if engine.features.speed and speed is not None else 1.0,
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
