"""Kyutai Pocket TTS adapter (CPU, via ``pocket-tts``).

Preset voices (``alba``, ``marius``, ``jean``, …) come from the package's own
catalog. Reference-audio cloning works only when the gated cloning weights
download (accept the terms on Hugging Face and set ``HF_TOKEN``); without them
the model loads the preset-only weights and :attr:`features.cloning` is false.
There is no speed knob. Each voice's conditioning state is computed once and
cached.

Install with ``uv sync --extra pocket``.
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

import numpy as np

from ports import Audio, TtsEngine, TtsFeatures, Voice, VoiceReference, collect
from result import Err, Ok, Result

if TYPE_CHECKING:
    from collections.abc import Iterator

DEFAULT_VOICE = "alba"


class PocketTtsEngine(TtsEngine):
    """Adapter over a ``pocket_tts.TTSModel``."""

    name = "pocket"

    def __init__(self, model: Any, voices: list[str]) -> None:
        self._model = model
        self._voices = voices
        self._states: dict[str, Any] = {}
        self.features = TtsFeatures(
            cloning=bool(getattr(model, "has_voice_cloning", False)),
            speed=False,
            named_voices=True,
        )
        self.default_voice = DEFAULT_VOICE if DEFAULT_VOICE in voices else voices[0]

    @classmethod
    def load(cls) -> PocketTtsEngine:
        from pocket_tts import TTSModel

        # shortcut: private upstream name; it is the catalog get_state_for_audio_prompt accepts.
        from pocket_tts.utils.utils import (
            _ORIGINS_OF_PREDEFINED_VOICES,
        )

        return cls(TTSModel.load_model(), sorted(_ORIGINS_OF_PREDEFINED_VOICES))

    def voices(self) -> Result[list[Voice], Exception]:
        return Ok([Voice(id=v) for v in self._voices])

    def synthesize(
        self,
        text: str,
        *,
        voice: str,
        speed: float = 1.0,
        reference: VoiceReference | None = None,
    ) -> Result[Audio, Exception]:
        return collect(self.stream(text, voice=voice, speed=speed, reference=reference))

    def stream(
        self,
        text: str,
        *,
        voice: str,
        speed: float = 1.0,  # noqa: ARG002 — features.speed is False; speech passes 1.0
        reference: VoiceReference | None = None,
    ) -> Iterator[Result[Audio, Exception]]:
        try:
            state = self._state(reference.audio_path if reference is not None else voice)
            rate = int(self._model.sample_rate)
            for chunk in self._model.generate_audio_stream(state, text):
                samples = np.asarray(chunk.detach().cpu().numpy(), dtype=np.float32).reshape(-1)
                yield Ok(Audio(samples=samples, sample_rate=rate))
        except Exception as exc:  # noqa: BLE001 — boundary, return Result
            yield Err(exc)

    def _state(self, prompt: str) -> Any:
        """Conditioning state for a preset voice name or a reference audio path."""
        if prompt not in self._states:
            self._states[prompt] = self._model.get_state_for_audio_prompt(prompt)
        return self._states[prompt]
