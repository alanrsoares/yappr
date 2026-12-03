"""Qwen3-TTS adapter (Apple Silicon, via ``mlx-audio``).

The checkpoint variant decides the features:

* **Base** (default, ``…-Base-bf16``): clones the voice in a
  :class:`ports.VoiceReference`. It has no preset speakers; without a
  reference the model picks a voice on its own.
* **CustomVoice** (``…-CustomVoice-bf16``): preset speakers (``Ryan``,
  ``Aiden``, …) and no cloning.

Install with ``uv sync --extra mlx``. ``mlx-audio`` only runs on Apple Silicon.
"""

from __future__ import annotations

from typing import Any

import numpy as np

from adapters.wav import encode_wav
from ports import Audio, TtsEngine, TtsFeatures, Voice, VoiceReference
from result import Err, Ok, Result

# Sentinel voice id for Base checkpoints, which have no speaker catalog.
DEFAULT_VOICE_ID = "default"


class Qwen3TtsEngine(TtsEngine):
    """Adapter over an ``mlx_audio`` Qwen3-TTS model."""

    name = "qwen3"

    def __init__(self, model: Any) -> None:
        self._model = model
        self._speakers: list[str] = list(model.get_supported_speakers() or [])
        # Speed is "not directly supported yet" upstream; ignore it.
        self.features = TtsFeatures(
            cloning=not self._speakers,
            speed=False,
            named_voices=bool(self._speakers),
        )

    @classmethod
    def load(cls, model_id: str) -> Qwen3TtsEngine:
        from mlx_audio.tts.utils import load_model

        return cls(load_model(model_id))

    def voices(self) -> Result[list[Voice], Exception]:
        ids = self._speakers or [DEFAULT_VOICE_ID]
        return Ok([Voice(id=v) for v in ids])

    def synthesize(
        self,
        text: str,
        *,
        voice: str | None = None,
        speed: float = 1.0,  # noqa: ARG002 — features.speed is False
        reference: VoiceReference | None = None,
    ) -> Result[Audio, Exception]:
        kwargs: dict[str, Any] = {}
        if self._speakers:
            # Checkpoints list lowercase ids; clients default to Kokoro ids (af_sky),
            # so match case-insensitively and map unknown ids to the first speaker.
            by_name = {s.lower(): s for s in self._speakers}
            kwargs["voice"] = by_name.get((voice or "").lower(), self._speakers[0])
        elif reference is not None:
            kwargs["ref_audio"] = reference.audio_path
            kwargs["ref_text"] = reference.transcript
        try:
            results = list(self._model.generate(text=text, **kwargs))
            if not results:
                return Err(ValueError("No audio generated (empty text?)"))
            sample_rate = int(results[0].sample_rate)
            samples = np.concatenate([np.asarray(r.audio, dtype=np.float32) for r in results])
            return Ok(Audio(data=encode_wav(samples, sample_rate), sample_rate=sample_rate))
        except Exception as exc:  # noqa: BLE001 — boundary, return Result
            return Err(exc)
