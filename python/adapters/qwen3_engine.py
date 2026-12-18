"""Qwen3-TTS adapter (Apple Silicon via ``mlx-audio``, or Linux/CUDA/CPU via ``qwen-tts``).

The checkpoint variant decides the features:

* **Base** (default, ``…-Base-bf16`` on MLX or ``Qwen/Qwen3-TTS-12Hz-1.7B-Base`` on PyTorch):
  clones the voice in a :class:`ports.VoiceReference`. It has no preset speakers;
  without a reference the model would pick a new voice on every call, so
  :meth:`load` generates one seeded anchor clip and clones it whenever no
  reference is given. The voice then stays the same across sentences, requests
  and restarts.
* **CustomVoice** (``…-CustomVoice``): preset speakers (``Ryan``, ``Aiden``, …)
  and no cloning. Takes an optional style ``instruct``.

:class:`Qwen3Options` pins the language (``auto`` guesses it per clip and bends
the intonation), lowers the temperature and reseeds before each generation, so
a re-render of the same line repeats.

Install with ``uv sync --extra mlx`` on Apple Silicon, or ``uv sync --extra qwen3``
on Linux/CUDA or CPU.
"""

from __future__ import annotations

import logging
import platform
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import TYPE_CHECKING, Any

import numpy as np

from ports import Audio, TtsEngine, TtsFeatures, Voice, VoiceReference, collect
from result import Err, Ok, Result

if TYPE_CHECKING:
    from collections.abc import Callable, Iterator

# Sentinel voice id for Base checkpoints, which have no speaker catalog.
DEFAULT_VOICE_ID = "default"

_log = logging.getLogger(__name__)

_ANCHOR_TEXT = "Hello! This is the voice I use when you give me no reference clip."
_ANCHOR_SEED = 0
_STREAM_INTERVAL_S = 0.5
_DEFAULT_SAMPLE_RATE = 24_000
_MAX_CLONE_PROMPTS = 32


@dataclass(frozen=True, slots=True)
class _AudioChunk:
    audio: Any
    sample_rate: int


def _is_apple_silicon() -> bool:
    return sys.platform == "darwin" and platform.machine() == "arm64"


@dataclass(frozen=True, slots=True)
class Qwen3Options:
    """Generation settings; ``None`` leaves mlx-audio's default."""

    lang: str | None = None
    temperature: float | None = None
    seed: int | None = None
    instruct: str | None = None


class Qwen3TtsEngine(TtsEngine):
    """Adapter over an ``mlx_audio`` Qwen3-TTS model."""

    name = "qwen3"

    def __init__(
        self,
        model: Any,
        anchor: tuple[Any, str] | None = None,
        options: Qwen3Options | None = None,
        reseed: Callable[[int], None] | None = None,
    ) -> None:
        self._model = model
        self._options = options or Qwen3Options()
        # mx.random.seed in production; injected so tests run without MLX.
        self._reseed = reseed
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
    def load(cls, model_id: str, options: Qwen3Options | None = None) -> Qwen3TtsEngine:
        if _is_apple_silicon():
            return _load_mlx(model_id, options)
        return _load_torch(model_id, options)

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
        opts = self._options
        kwargs: dict[str, Any] = {}
        if self._speakers:
            kwargs["voice"] = voice
            if opts.instruct:
                kwargs["instruct"] = opts.instruct
        if opts.lang is not None:
            kwargs["lang_code"] = opts.lang
        if opts.temperature is not None:
            kwargs["temperature"] = opts.temperature
        if reference is not None:
            kwargs["ref_audio"] = reference.audio_path
            kwargs["ref_text"] = reference.transcript
        elif self._anchor is not None:
            kwargs["ref_audio"], kwargs["ref_text"] = self._anchor
        if stream:
            # About 0.5 s of audio per piece (12.5 codec frames/s) instead of the 2 s default.
            kwargs.update(stream=True, streaming_interval=_STREAM_INTERVAL_S)
        try:
            if opts.seed is not None and self._reseed is not None:
                self._reseed(opts.seed)
            for r in self._model.generate(text=text, **kwargs):
                samples = np.asarray(r.audio, dtype=np.float32)
                yield Ok(Audio(samples=samples, sample_rate=int(r.sample_rate)))
        except Exception as exc:  # noqa: BLE001 — boundary, return Result
            yield Err(exc)


class _TorchQwen3Model:
    """Adapter over upstream PyTorch ``qwen_tts.Qwen3TTSModel`` (CUDA or CPU)."""

    def __init__(self, model: Any) -> None:
        self._model = model
        self._prompts: dict[tuple[Any, str | None], Any] = {}

    def get_supported_speakers(self) -> list[str] | None:
        speakers: list[str] | None = self._model.get_supported_speakers()
        return speakers

    def _voice_clone_prompt(self, ref_audio: Any, ref_text: str | None) -> Any:
        audio_key: Any
        if isinstance(ref_audio, str):
            try:
                st = Path(ref_audio).stat()
                audio_key = (ref_audio, st.st_mtime_ns, st.st_size)
            except OSError:
                audio_key = ref_audio
        else:
            audio_key = id(ref_audio)
        key = (audio_key, ref_text)
        if key not in self._prompts:
            if len(self._prompts) >= _MAX_CLONE_PROMPTS:
                del self._prompts[next(iter(self._prompts))]
            self._prompts[key] = self._model.create_voice_clone_prompt(
                ref_audio=ref_audio,
                ref_text=ref_text,
            )
        return self._prompts[key]

    def generate(self, text: str, **kwargs: Any) -> list[_AudioChunk]:
        voice: str | None = kwargs.get("voice")
        instruct: str | None = kwargs.get("instruct")
        lang_code: str | None = kwargs.get("lang_code")
        temperature: float | None = kwargs.get("temperature")
        ref_audio: Any = kwargs.get("ref_audio")
        ref_text: str | None = kwargs.get("ref_text")

        gen_kwargs: dict[str, Any] = {}
        if temperature is not None:
            gen_kwargs["temperature"] = temperature

        if self.get_supported_speakers():
            wavs, sr = self._model.generate_custom_voice(
                text=text,
                speaker=voice,
                language=lang_code,
                instruct=instruct,
                **gen_kwargs,
            )
        elif ref_audio is not None:
            prompt = self._voice_clone_prompt(ref_audio, ref_text)
            wavs, sr = self._model.generate_voice_clone(
                text=text,
                language=lang_code,
                voice_clone_prompt=prompt,
                **gen_kwargs,
            )
        else:
            # Anchor synthesis on Base checkpoints (no reference clip yet).
            input_ids = self._model._tokenize_texts([self._model._build_assistant_text(text)])
            merged = self._model._merge_generate_kwargs(**gen_kwargs)
            talker_codes, _ = self._model.model.generate(
                input_ids=input_ids,
                languages=[lang_code or "English"],
                non_streaming_mode=True,
                **merged,
            )
            wavs, sr = self._model.model.speech_tokenizer.decode(
                [{"audio_codes": c} for c in talker_codes]
            )

        return [
            _AudioChunk(audio=np.asarray(w, dtype=np.float32), sample_rate=int(sr)) for w in wavs
        ]


def _load_mlx(model_id: str, options: Qwen3Options | None) -> Qwen3TtsEngine:
    import mlx.core as mx
    from mlx_audio.tts.utils import load_model

    model = load_model(model_id)
    if model.get_supported_speakers():
        return Qwen3TtsEngine(model, options=options, reseed=mx.random.seed)
    _log.info("Generating the default voice anchor…")
    mx.random.seed(_ANCHOR_SEED)  # same anchor voice on every start
    clips = [r.audio for r in model.generate(text=_ANCHOR_TEXT)]
    anchor = (mx.concatenate(clips), _ANCHOR_TEXT)
    return Qwen3TtsEngine(model, anchor=anchor, options=options, reseed=mx.random.seed)


def _load_torch(model_id: str, options: Qwen3Options | None) -> Qwen3TtsEngine:
    import torch
    from qwen_tts import Qwen3TTSModel

    use_cuda = torch.cuda.is_available()
    device_map = "cuda:0" if use_cuda else "cpu"
    dtype = torch.bfloat16 if use_cuda else torch.float32
    raw = Qwen3TTSModel.from_pretrained(model_id, device_map=device_map, dtype=dtype)
    model = _TorchQwen3Model(raw)

    def _reseed(seed: int) -> None:
        torch.manual_seed(seed)
        if use_cuda:
            torch.cuda.manual_seed_all(seed)

    if model.get_supported_speakers():
        return Qwen3TtsEngine(model, options=options, reseed=_reseed)
    _log.info("Generating the default voice anchor…")
    _reseed(_ANCHOR_SEED)  # same anchor voice on every start
    clips = model.generate(text=_ANCHOR_TEXT, lang_code=options.lang if options else None)
    anchor_samples = np.concatenate([np.asarray(c.audio, dtype=np.float32) for c in clips])
    anchor_sr = clips[0].sample_rate if clips else _DEFAULT_SAMPLE_RATE
    anchor = ((anchor_samples, anchor_sr), _ANCHOR_TEXT)
    return Qwen3TtsEngine(model, anchor=anchor, options=options, reseed=_reseed)
