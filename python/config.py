"""Typed, centralized runtime config.

One ``pydantic-settings`` model replaces scattered ``os.environ.get`` reads across the
composition root and adapters. Fields map to ``YAPPR_*`` env vars via ``env_prefix`` and
parse to their declared types (``bool`` accepts ``1/0/true/false/yes/no/on/off``), so
call sites get validated values instead of raw strings. Construct once at the boundary
(lifespan / adapter ``load``) with :func:`load_settings`; the pure core never reads env.
"""

from __future__ import annotations

import os
import platform
import sys
from pathlib import Path
from typing import Any

from pydantic import Field, field_validator
from pydantic_settings import (
    BaseSettings,
    PydanticBaseSettingsSource,
    SettingsConfigDict,
    TomlConfigSettingsSource,
)


def _default_qwen3_model() -> str:
    if sys.platform == "darwin" and platform.machine() == "arm64":
        return "mlx-community/Qwen3-TTS-12Hz-1.7B-Base-bf16"
    return "Qwen/Qwen3-TTS-12Hz-1.7B-Base"


def config_path() -> Path:
    """Global config file: ``$XDG_CONFIG_HOME/yappr/config.toml`` (default ``~/.config``)."""
    base = os.environ.get("XDG_CONFIG_HOME") or Path.home() / ".config"
    return Path(base) / "yappr" / "config.toml"


class _TomlSource(TomlConfigSettingsSource):
    """``config.toml``, except a table a higher source already set.

    pydantic-settings merges a dict setting across sources. ``breeze_voices``
    must come whole from one source, because its first key is the default voice.
    """

    def __call__(self) -> dict[str, Any]:
        data = super().__call__()
        if "breeze_voices" in self.current_state:
            data.pop("breeze_voices", None)
        return data


class Settings(BaseSettings):
    """Process configuration: ``YAPPR_*`` env vars, then ``.env``, then ``config.toml``."""

    model_config = SettingsConfigDict(
        env_prefix="YAPPR_",
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )

    # Test mode: skip loading real ML weights in the server lifespan.
    test: bool = False

    # Bind address for ``python server.py`` / ``yappr serve``. Anything but loopback
    # exposes every route (including /shutdown) to the network: set ``api_key`` too.
    host: str = "127.0.0.1"
    port: int = 8000
    # When set, every route but /health and the API docs needs it, as an ``xi-api-key``
    # header or ``Authorization: Bearer``. The CLI sends YAPPR_API_KEY / this key.
    api_key: str | None = None

    # Narration: spoken respellings, applied to every TTS request before synthesis,
    # e.g. ``[pronunciations]`` ``SQL = "sequel"``. Whole words, case-sensitive.
    pronunciations: dict[str, str] = {}
    # Non-streamed speech only: stretch each clip toward this many words a second
    # (pitch kept, at most ±15%). Off when unset; 2.5 suits demo narration.
    pace_wps: float | None = None
    # Non-streamed speech only: normalize to this integrated loudness (LUFS,
    # ITU-R BS.1770), so clips from any engine match. Off when unset; -16 is typical.
    loudness_lufs: float | None = None

    # Where ``POST /v1/voices/add`` saves cloned voices (reference clip + transcript).
    voices_dir: str = "~/.yappr/voices"

    # Backend selection — must match a key in composition._TTS_LOADERS / _STT_LOADERS.
    tts_backend: str = "kokoro"
    stt_backend: str = "whisper"

    # Qwen3-TTS checkpoint (YAPPR_TTS_BACKEND=qwen3). Base clones from a reference;
    # a ``…-CustomVoice`` checkpoint has preset speakers instead. Defaults to the
    # MLX checkpoint on Apple Silicon and the Hugging Face PyTorch checkpoint elsewhere.
    qwen3_model: str = Field(default_factory=_default_qwen3_model)
    # mlx-audio's default ``auto`` guesses the language per clip and bends the intonation.
    qwen3_lang: str = "english"
    # Lower than the model default, so lines vary less.
    qwen3_temperature: float = 0.6
    # Seeded before every generation, so a re-render repeats. Unset = random each time.
    qwen3_seed: int | None = 0
    # Style instruction for CustomVoice checkpoints, e.g. "Calm, clear narration at an
    # even pace." Base checkpoints ignore it.
    qwen3_instruct: str | None = None

    # Ming-3.0-tts checkpoint (YAPPR_TTS_BACKEND=ming).
    ming_model: str = "mlx-community/Ming-3.0-tts-0.5B-bf16"
    # Target language: en (default), zh, de, es, fr, ko or ja.
    ming_lang: str | None = None

    # Breeze TTS 2 checkpoint (YAPPR_TTS_BACKEND=breeze). ``…-mlx-8bit`` (4.6 GB) or
    # ``…-mlx-4bit`` (3 GB) trade quality for memory. Weights are non-commercial only.
    breeze_model: str = "mlx-community/Breeze-TTS-2-mlx"
    # Upstream Breeze PyTorch server (``python -m breeze_infer.api …``), e.g.
    # ``http://127.0.0.1:7860``. When set, Breeze calls it over HTTP instead of
    # loading MLX weights — use this on Linux/CUDA (or to point at a remote GPU).
    breeze_url: str | None = None
    # Voice id → design instruction, in English or Chinese to match the text. The
    # first entry is the default. Setting it replaces the whole table, and the
    # YAPPR_BREEZE_VOICES JSON replaces the config.toml table.
    breeze_voices: dict[str, str] = {
        "narrator": "A warm, clear middle-aged man with a calm, even, measured narration voice.",
        "aria": "A bright, friendly young woman with a clear voice and a natural, upbeat delivery.",
        "sage": "A calm older woman with a soft, reassuring voice and a slow, thoughtful pace.",
        "max": "An energetic young man with a crisp voice and a confident, conversational tone.",
    }

    # Whisper (faster-whisper) tuning.
    whisper_model: str = "small.en"
    # ``cpu`` (default) or ``mps`` (CTranslate2's experimental Apple Metal backend,
    # ~3x faster for small.en on Apple Silicon; int8 resolves to float16 there).
    stt_device: str = "cpu"
    stt_compute_type: str = "int8"
    stt_beam_size: int = 1
    stt_vad: bool = True
    # Label speakers in transcripts (``yappr scribe``). Needs the ``diarize`` extra;
    # the first start downloads two models (~46 MB).
    stt_diarize: bool = False

    @field_validator("api_key", "breeze_url")
    @classmethod
    def _blank_is_unset(cls, value: str | None) -> str | None:
        """Trim like the CLI does, so blank values count as unset."""
        return (value or "").strip() or None

    @classmethod
    def settings_customise_sources(
        cls,
        settings_cls: type[BaseSettings],
        init_settings: PydanticBaseSettingsSource,
        env_settings: PydanticBaseSettingsSource,
        dotenv_settings: PydanticBaseSettingsSource,
        file_secret_settings: PydanticBaseSettingsSource,
    ) -> tuple[PydanticBaseSettingsSource, ...]:
        # Path resolved per call so tests (and XDG_CONFIG_HOME) take effect; missing file = {}.
        toml = _TomlSource(settings_cls, toml_file=config_path())
        return (init_settings, env_settings, dotenv_settings, toml, file_secret_settings)


def load_settings() -> Settings:
    """Read settings from env, then ``.env``, then the global ``config.toml``.

    Call at the boundary (server lifespan, adapter ``load``) — not at import time —
    so tests that set env vars before startup are honoured.
    """
    return Settings()
