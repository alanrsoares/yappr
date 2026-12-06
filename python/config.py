"""Typed, centralized runtime config.

One ``pydantic-settings`` model replaces scattered ``os.environ.get`` reads across the
composition root and adapters. Fields map to ``YAPPR_*`` env vars via ``env_prefix`` and
parse to their declared types (``bool`` accepts ``1/0/true/false/yes/no/on/off``), so
call sites get validated values instead of raw strings. Construct once at the boundary
(lifespan / adapter ``load``) with :func:`load_settings`; the pure core never reads env.
"""

from __future__ import annotations

import os
from pathlib import Path

from pydantic_settings import (
    BaseSettings,
    PydanticBaseSettingsSource,
    SettingsConfigDict,
    TomlConfigSettingsSource,
)


def config_path() -> Path:
    """Global config file: ``$XDG_CONFIG_HOME/yappr/config.toml`` (default ``~/.config``)."""
    base = os.environ.get("XDG_CONFIG_HOME") or Path.home() / ".config"
    return Path(base) / "yappr" / "config.toml"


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

    # Backend selection — must match a key in composition._TTS_LOADERS / the STT wiring.
    tts_backend: str = "kokoro"
    stt_backend: str = "whisper"

    # Qwen3-TTS checkpoint (YAPPR_TTS_BACKEND=qwen3). Base clones from a reference;
    # a ``…-CustomVoice-bf16`` checkpoint has preset speakers instead.
    qwen3_model: str = "mlx-community/Qwen3-TTS-12Hz-0.6B-Base-bf16"

    # Whisper (faster-whisper) tuning.
    whisper_model: str = "small.en"
    # ``cpu`` (default) or ``mps`` (CTranslate2's experimental Apple Metal backend,
    # ~3x faster for small.en on Apple Silicon; int8 resolves to float16 there).
    stt_device: str = "cpu"
    stt_compute_type: str = "int8"
    stt_beam_size: int = 1
    stt_vad: bool = True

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
        toml = TomlConfigSettingsSource(settings_cls, toml_file=config_path())
        return (init_settings, env_settings, dotenv_settings, toml, file_secret_settings)


def load_settings() -> Settings:
    """Read settings from env, then ``.env``, then the global ``config.toml``.

    Call at the boundary (server lifespan, adapter ``load``) — not at import time —
    so tests that set env vars before startup are honoured.
    """
    return Settings()
