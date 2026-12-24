"""Hexagonal ports for inference engines.

Routes in :mod:`server` depend on these :class:`Protocol` types only — never on
a specific Kokoro/Whisper import. Concrete adapters in :mod:`adapters` plug
in via the composition root (:mod:`composition`), keeping engine-specific
imports (kokoro, faster_whisper, …) out of the request path.

Design choices for ergonomics:

* **Keyword-only** ``voice`` / ``speed`` — prevents arg-order bugs and lets
  adapters add new options without breaking callers.
* **Domain dataclasses** (:class:`Audio`, :class:`Transcription`) — callers don't
  juggle tuples or assume a sample rate; the type carries it.
* **Frozen + slots** — values are immutable, cheap to construct.

Adding a new engine = new adapter file + loader in composition. No route change.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any, Protocol, runtime_checkable

import numpy as np

from result import Err, Ok, Result

if TYPE_CHECKING:
    from collections.abc import Iterable, Iterator


@dataclass(frozen=True, slots=True)
class Audio:
    """Mono float32 samples produced by a :class:`TtsEngine`. The route layer
    encodes them once, through :mod:`codec`."""

    samples: np.ndarray[Any, np.dtype[np.float32]]
    sample_rate: int


@dataclass(frozen=True, slots=True)
class Word:
    """One transcribed word, in seconds from the start of the audio.

    ``text`` keeps its leading space, so joining words gives the transcript."""

    text: str
    start: float
    end: float


@dataclass(frozen=True, slots=True)
class Transcription:
    """Result of an :class:`SttEngine` call."""

    text: str
    language: str = ""
    confidence: float = 0.0
    words: tuple[Word, ...] = ()


@dataclass(frozen=True, slots=True)
class Speaker:
    """One voice a :class:`Diarizer` found in a clip."""

    voiceprint: tuple[float, ...]
    """Unit-length embedding; the same person scores a high dot product across clips."""

    turns: tuple[tuple[float, float], ...]
    """``(start, end)`` of each stretch of speech, in seconds."""


@dataclass(frozen=True, slots=True)
class Voice:
    """Lightweight voice descriptor — id + optional human-readable label."""

    id: str
    label: str | None = None
    tags: tuple[str, ...] = field(default_factory=tuple)


@dataclass(frozen=True, slots=True)
class VoiceReference:
    """Reference-audio voice conditioning for engines whose
    :attr:`TtsFeatures.cloning` is true. The transcript pairs the audio with
    its content so the model can disentangle voice from text. :mod:`speech`
    drops it for engines that don't advertise ``cloning``."""

    audio_path: str
    transcript: str


@dataclass(frozen=True, slots=True)
class TtsFeatures:
    """Capability metaconfig an adapter advertises about itself.

    Surfaced verbatim in the ``/health`` payload so apps render only the
    controls a backend actually honours — e.g. the voice-reference panel shows
    only when :attr:`cloning` is true, and the speed slider only when
    :attr:`speed` is true. This keeps engine specifics out of the UI: adding a
    cloning-capable engine lights up the panel with no client change.
    """

    cloning: bool = False
    """Honours :class:`VoiceReference` to clone the speaker in a reference WAV."""

    speed: bool = False
    """Honours the ``speed`` multiplier in :meth:`TtsEngine.synthesize`."""

    named_voices: bool = False
    """Exposes a catalog of named voice ids via :meth:`TtsEngine.voices`
    (vs. a single sentinel / reference-only voicing)."""

    design: bool = False
    """Honours a natural-language ``design`` instruction in
    :meth:`TtsEngine.synthesize` that describes the voice to speak in."""


@runtime_checkable
class TtsEngine(Protocol):
    """Synchronous text-to-speech engine.

    Implementations load heavy weights once at construction time and reuse for
    every :meth:`synthesize` call. :attr:`name` is the stable backend id used
    in logs and the ``/health`` payload; :attr:`features` is the capability
    metaconfig apps read to drive their UI.
    """

    name: str
    features: TtsFeatures
    default_voice: str
    """Voice id used when a request names no voice or an unknown one."""

    def voices(self) -> Result[list[Voice], Exception]:
        """Voice descriptors this engine accepts in :meth:`synthesize`."""

    def synthesize(
        self,
        text: str,
        *,
        voice: str,
        speed: float = 1.0,
        reference: VoiceReference | None = None,
        design: str | None = None,
    ) -> Result[Audio, Exception]:
        """Render ``text`` as :class:`Audio`.

        :mod:`speech` calls this with resolved arguments only: ``voice`` is
        always an id from :meth:`voices`, ``speed`` is 1.0 unless
        :attr:`features.speed` is true, ``reference`` is ``None`` unless
        :attr:`features.cloning` is true, and ``design`` is ``None`` unless
        :attr:`features.design` is true. A ``reference`` wins over a ``design``.
        """

    def stream(
        self,
        text: str,
        *,
        voice: str,
        speed: float = 1.0,
        reference: VoiceReference | None = None,
    ) -> Iterator[Result[Audio, Exception]]:
        """Render ``text`` piece by piece, as the engine produces it.

        Same arguments as :meth:`synthesize`, which is :func:`collect` over this.
        Yields ``Ok`` pieces at one sample rate; an ``Err`` is always the last item.
        """


def collect(pieces: Iterable[Result[Audio, Exception]]) -> Result[Audio, Exception]:
    """Join :meth:`TtsEngine.stream` pieces into one :class:`Audio`, or the first ``Err``."""
    audio: list[Audio] = []
    for piece in pieces:
        if isinstance(piece, Err):
            return piece
        audio.append(piece.value)
    if not audio:
        return Err(ValueError("No audio generated (empty text?)"))
    samples = np.concatenate([a.samples for a in audio]).astype(np.float32)
    return Ok(Audio(samples=samples, sample_rate=audio[0].sample_rate))


@runtime_checkable
class SttEngine(Protocol):
    """Asynchronous speech-to-text engine."""

    name: str

    async def transcribe(
        self,
        audio: bytes,
        *,
        filename: str | None = None,
        words: bool = False,
    ) -> Result[Transcription, Exception]:
        """Return a :class:`Transcription`.

        ``language`` / ``confidence`` may be empty/zero for engines that don't
        expose them — callers should treat both as best-effort metadata.
        ``words`` asks for word timings, which cost Whisper extra time; an
        engine that has them for free may fill them in anyway.
        """


@runtime_checkable
class Diarizer(Protocol):
    """Finds who speaks when in one clip. It knows nothing about other clips:
    :mod:`diarization` matches speakers across them."""

    name: str
    sample_rate: int

    def diarize(
        self, samples: np.ndarray[Any, np.dtype[np.float32]]
    ) -> Result[list[Speaker], Exception]:
        """Speakers in mono ``samples`` at :attr:`sample_rate`, in order of first speech."""
