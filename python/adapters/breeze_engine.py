"""Breeze TTS 2 adapter (Apple Silicon, via ``mlx-audio``).

A 3.5B English and Chinese model with no preset speakers. It designs a voice
from a natural-language instruction, or clones a :class:`ports.VoiceReference`.
Each named voice here is a design instruction. A designed voice changes with
the text and the seed, so the first use of a voice renders one seeded anchor
clip from its instruction, and every later line clones that clip. The voice
then stays the same across sentences, requests and restarts. A request with a
reference clones it and ignores the voice. Output is 24 kHz. ``speed`` is
ignored. Inline vocal events such as ``(laugh)`` or ``(sigh)`` work in the text.

The weights are for research and non-commercial use only (the code is Apache 2.0).

Install with ``uv sync --extra mlx``. ``mlx-audio`` only runs on Apple Silicon.
"""

from __future__ import annotations

import logging
from typing import TYPE_CHECKING, Any

import numpy as np

from ports import Audio, TtsEngine, TtsFeatures, Voice, VoiceReference, collect
from result import Err, Ok, Result

if TYPE_CHECKING:
    from collections.abc import Iterator, Mapping

_log = logging.getLogger(__name__)

_ANCHOR_TEXT = "Hello! This is my voice. I will read every line you send me just like this."
# Upstream recommends 4 to make the model follow a design instruction closely.
_CFG_SCALE = 4.0
# Every generation is seeded, so a re-render of the same line repeats.
_SEED = 0
_STREAM_INTERVAL_S = 0.5


class BreezeTtsEngine(TtsEngine):
    """Adapter over an ``mlx_audio`` Breeze TTS 2 model."""

    name = "breeze"
    features = TtsFeatures(cloning=True, speed=False, named_voices=True)

    def __init__(self, model: Any, voices: Mapping[str, str]) -> None:
        if not voices:
            msg = "Breeze needs at least one voice (id → design instruction)"
            raise ValueError(msg)
        self._model = model
        self._voices = dict(voices)
        self.default_voice = next(iter(self._voices))
        # voice id → (anchor samples, transcript), rendered on first use.
        self._anchors: dict[str, tuple[Any, str]] = {}

    @classmethod
    def load(cls, model_id: str, voices: Mapping[str, str]) -> BreezeTtsEngine:
        from mlx_audio.tts.utils import load_model

        return cls(load_model(model_id), voices)

    def voices(self) -> Result[list[Voice], Exception]:
        return Ok([Voice(id=v, label=instruction) for v, instruction in self._voices.items()])

    def synthesize(
        self,
        text: str,
        *,
        voice: str,
        speed: float = 1.0,  # noqa: ARG002 — features.speed is False; speech passes 1.0
        reference: VoiceReference | None = None,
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

    def _anchor(self, voice: str) -> tuple[Any, str]:
        if voice not in self._anchors:
            _log.info("Designing Breeze voice %r…", voice)
            clips = [
                np.asarray(r.audio, dtype=np.float32)
                for r in self._model.generate(
                    text=_ANCHOR_TEXT,
                    instruct=self._voices[voice],
                    cfg_scale=_CFG_SCALE,
                    seed=_SEED,
                )
            ]
            self._anchors[voice] = (np.concatenate(clips), _ANCHOR_TEXT)
        return self._anchors[voice]

    def _generate(
        self, text: str, voice: str, reference: VoiceReference | None, *, stream: bool
    ) -> Iterator[Result[Audio, Exception]]:
        try:
            if reference is not None:
                ref_audio, ref_text = reference.audio_path, reference.transcript
            else:
                ref_audio, ref_text = self._anchor(voice)
            kwargs: dict[str, Any] = {"ref_audio": ref_audio, "ref_text": ref_text, "seed": _SEED}
            if stream:
                # About 0.5 s of audio per piece (12.5 codec frames/s) instead of the 2 s default.
                kwargs.update(stream=True, streaming_interval=_STREAM_INTERVAL_S)
            for r in self._model.generate(text=text, **kwargs):
                samples = np.asarray(r.audio, dtype=np.float32)
                yield Ok(Audio(samples=samples, sample_rate=int(r.sample_rate)))
        except Exception as exc:  # noqa: BLE001 — boundary, return Result
            yield Err(exc)
