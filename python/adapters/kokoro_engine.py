"""Kokoro 82M TTS adapter.

Wraps :mod:`kokoro.KPipeline` behind :class:`ports.TtsEngine`. The
:data:`KOKORO_VOICES` catalog is the runtime authority for which voice ids
the daemon advertises via ``GET /voices``; apps query the daemon at boot
instead of duplicating the list client-side.
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

import numpy as np

from ports import Audio, TtsEngine, TtsFeatures, Voice, VoiceReference, collect
from result import Err, Ok, Result

if TYPE_CHECKING:
    from collections.abc import Iterator

KOKORO_VOICES: list[str] = [
    "af_alloy",
    "af_aoede",
    "af_bella",
    "af_heart",
    "af_jessica",
    "af_kore",
    "af_nicole",
    "af_nova",
    "af_river",
    "af_sarah",
    "af_sky",
    "am_adam",
    "am_echo",
    "am_eric",
    "am_fenrir",
    "am_liam",
    "am_michael",
    "am_onyx",
    "am_puck",
    "am_santa",
]

_SAMPLE_RATE = 24_000


class KokoroEngine(TtsEngine):
    """Adapter for the ``hexgrad/Kokoro-82M`` v1.0 release (``lang_code=a``)."""

    name = "kokoro"
    # 20 named af_*/am_* voices, real speed control, no reference-audio cloning.
    features = TtsFeatures(cloning=False, speed=True, named_voices=True)
    default_voice = "af_aoede"

    def __init__(self, pipeline: Any) -> None:
        self._pipeline = pipeline

    @classmethod
    def load(cls) -> KokoroEngine:
        import kokoro

        pipeline = kokoro.KPipeline(lang_code="a", repo_id="hexgrad/Kokoro-82M")
        return cls(pipeline)

    def voices(self) -> Result[list[Voice], Exception]:
        return Ok([Voice(id=v) for v in KOKORO_VOICES])

    def synthesize(
        self,
        text: str,
        *,
        voice: str,
        speed: float = 1.0,
        reference: VoiceReference | None = None,
        design: str | None = None,  # noqa: ARG002 — features.design is False; speech passes None
    ) -> Result[Audio, Exception]:
        return collect(self.stream(text, voice=voice, speed=speed, reference=reference))

    def stream(
        self,
        text: str,
        *,
        voice: str,
        speed: float = 1.0,
        reference: VoiceReference | None = None,  # noqa: ARG002 — features.cloning is False; speech passes None
    ) -> Iterator[Result[Audio, Exception]]:
        try:
            # KPipeline yields one chunk per text segment as it renders it.
            for _, _, audio in self._pipeline(text, voice=voice, speed=speed):
                yield Ok(
                    Audio(samples=np.asarray(audio, dtype=np.float32), sample_rate=_SAMPLE_RATE)
                )
        except Exception as exc:  # noqa: BLE001 — boundary, return Result
            yield Err(exc)
