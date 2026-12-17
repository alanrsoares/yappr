"""Ming-3.0-tts adapter (Apple Silicon, via ``mlx-audio``).

A 0.5B model with built-in English voices that can also clone a
:class:`ports.VoiceReference`. A request with a reference clones it and ignores
the voice. The output is 44.1 kHz. mlx-audio splits long text into fragments of
about 24 words, so :meth:`MingTtsEngine.stream` yields one piece per fragment.
The model ignores ``speed``. Write numbers out as words, because the model does
no text normalization.

Install with ``uv sync --extra mlx``. ``mlx-audio`` only runs on Apple Silicon.
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

import numpy as np

from ports import Audio, TtsEngine, TtsFeatures, Voice, VoiceReference, collect
from result import Err, Ok, Result

if TYPE_CHECKING:
    from collections.abc import Iterator

# The English built-in voices. mlx-audio has no catalog API; the model card lists these.
VOICES = ("US_James", "US_Emma", "UK_George", "UK_Charlotte", "US_Stella")


class MingTtsEngine(TtsEngine):
    """Adapter over an ``mlx_audio`` Ming-3.0-tts model."""

    name = "ming"
    features = TtsFeatures(cloning=True, speed=False, named_voices=True)
    default_voice = VOICES[0]

    def __init__(self, model: Any, *, lang: str | None = None) -> None:
        self._model = model
        self._lang = lang

    @classmethod
    def load(cls, model_id: str, *, lang: str | None = None) -> MingTtsEngine:
        from mlx_audio.tts.utils import load_model

        return cls(load_model(model_id), lang=lang)

    def voices(self) -> Result[list[Voice], Exception]:
        return Ok([Voice(id=v) for v in VOICES])

    def synthesize(
        self,
        text: str,
        *,
        voice: str,
        speed: float = 1.0,  # noqa: ARG002 — features.speed is False; speech passes 1.0
        reference: VoiceReference | None = None,
        design: str | None = None,  # noqa: ARG002 — features.design is False; speech passes None
    ) -> Result[Audio, Exception]:
        return collect(self._generate(text, voice, reference, stream=False))

    def stream(
        self,
        text: str,
        *,
        voice: str,
        speed: float = 1.0,  # noqa: ARG002 — features.speed is False; speech passes 1.0
        reference: VoiceReference | None = None,
    ) -> Iterator[Result[Audio, Exception]]:
        return self._generate(text, voice, reference, stream=True)

    def _generate(
        self, text: str, voice: str, reference: VoiceReference | None, *, stream: bool
    ) -> Iterator[Result[Audio, Exception]]:
        kwargs: dict[str, Any] = {"stream": stream}
        if reference is not None:
            kwargs["ref_audio"] = reference.audio_path
            kwargs["ref_text"] = reference.transcript
        else:
            kwargs["voice"] = voice
        if self._lang is not None:
            kwargs["lang_code"] = self._lang
        try:
            for r in self._model.generate(text=text, **kwargs):
                samples = np.asarray(r.audio, dtype=np.float32)
                yield Ok(Audio(samples=samples, sample_rate=int(r.sample_rate)))
        except Exception as exc:  # noqa: BLE001 — boundary, return Result
            yield Err(exc)
