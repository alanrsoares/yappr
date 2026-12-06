"""Qwen3-TTS adapter (Apple Silicon, via ``mlx-audio``).

The checkpoint variant decides the features:

* **Base** (default, ``…-Base-bf16``): clones the voice in a
  :class:`ports.VoiceReference`. It has no preset speakers; without a
  reference the model would pick a new voice on every call, so :meth:`load`
  generates one seeded anchor clip and clones it whenever no reference is given.
  The voice then stays the same across sentences, requests and restarts.
* **CustomVoice** (``…-CustomVoice-bf16``): preset speakers (``Ryan``,
  ``Aiden``, …) and no cloning.

Install with ``uv sync --extra mlx``. ``mlx-audio`` only runs on Apple Silicon.
"""

from __future__ import annotations

import logging
from typing import Any

import numpy as np

from ports import Audio, TtsEngine, TtsFeatures, Voice, VoiceReference
from result import Err, Ok, Result

# Sentinel voice id for Base checkpoints, which have no speaker catalog.
DEFAULT_VOICE_ID = "default"

_log = logging.getLogger(__name__)

_ANCHOR_TEXT = "Hello! This is the voice I use when you give me no reference clip."
_ANCHOR_SEED = 0


class Qwen3TtsEngine(TtsEngine):
    """Adapter over an ``mlx_audio`` Qwen3-TTS model."""

    name = "qwen3"

    def __init__(self, model: Any, anchor: tuple[Any, str] | None = None) -> None:
        self._model = model
        # (audio, transcript) cloned when no reference is given; mlx-audio caches its codes.
        self._anchor = anchor
        self._speakers: list[str] = list(model.get_supported_speakers() or [])
        # Speed is "not directly supported yet" upstream; ignore it.
        self.features = TtsFeatures(
            cloning=not self._speakers,
            speed=False,
            named_voices=bool(self._speakers),
        )
        self.default_voice = self._speakers[0] if self._speakers else DEFAULT_VOICE_ID

    @classmethod
    def load(cls, model_id: str) -> Qwen3TtsEngine:
        import mlx.core as mx
        from mlx_audio.tts.utils import load_model

        model = load_model(model_id)
        if model.get_supported_speakers():
            return cls(model)
        _log.info("Generating the default voice anchor…")
        mx.random.seed(_ANCHOR_SEED)  # same anchor voice on every start
        clips = [r.audio for r in model.generate(text=_ANCHOR_TEXT)]
        return cls(model, anchor=(mx.concatenate(clips), _ANCHOR_TEXT))

    def voices(self) -> Result[list[Voice], Exception]:
        ids = self._speakers or [DEFAULT_VOICE_ID]
        return Ok([Voice(id=v) for v in ids])

    def synthesize(
        self,
        text: str,
        *,
        voice: str,
        speed: float = 1.0,  # noqa: ARG002 — features.speed is False; speech passes 1.0
        reference: VoiceReference | None = None,
    ) -> Result[Audio, Exception]:
        kwargs: dict[str, Any] = {}
        if self._speakers:
            kwargs["voice"] = voice
        if reference is not None:
            kwargs["ref_audio"] = reference.audio_path
            kwargs["ref_text"] = reference.transcript
        elif self._anchor is not None:
            kwargs["ref_audio"], kwargs["ref_text"] = self._anchor
        try:
            results = list(self._model.generate(text=text, **kwargs))
            if not results:
                return Err(ValueError("No audio generated (empty text?)"))
            sample_rate = int(results[0].sample_rate)
            samples = np.concatenate([np.asarray(r.audio, dtype=np.float32) for r in results])
            return Ok(Audio(samples=samples, sample_rate=sample_rate))
        except Exception as exc:  # noqa: BLE001 — boundary, return Result
            return Err(exc)
