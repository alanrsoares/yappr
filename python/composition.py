"""Composition root: the one place settings meet adapters.

Every TTS backend plugs in here and only here: a loader in :data:`_TTS_LOADERS`
maps :class:`config.Settings` to the adapter's own plain options and returns a
:class:`ports.TtsEngine`. Adapters never import :mod:`config`, and routes never
import adapters (``tests/test_architecture.py`` checks both).

Reads ``YAPPR_TTS_BACKEND`` (``kokoro`` default; ``qwen3`` or ``ming`` on Apple
Silicon; ``pocket`` for Kyutai Pocket TTS on CPU) and
``YAPPR_STT_BACKEND`` (``whisper``, default and currently only option) and
returns concrete adapters that satisfy the ports in :mod:`ports`. The server
keeps the returned values on ``app.state`` and routes call port methods only.

Returns ``None`` for engines that fail to load — routes degrade to a 503 so a
Kokoro failure doesn't kill STT (or vice versa) on shared instances.
"""

from __future__ import annotations

import logging
import time
from typing import TYPE_CHECKING

from narration import Lexicon, Narration

if TYPE_CHECKING:
    from collections.abc import Callable

    from config import Settings
    from ports import SttEngine, TtsEngine

_log = logging.getLogger(__name__)


def build_tts(settings: Settings) -> TtsEngine | None:
    backend = settings.tts_backend.strip().lower()
    loader = _TTS_LOADERS.get(backend)
    if loader is None:
        _log.error("Unknown YAPPR_TTS_BACKEND=%r; expected %s", backend, "|".join(_TTS_LOADERS))
        return None
    try:
        _log.info("Loading TTS backend %r…", backend)
        start = time.perf_counter()
        engine = loader(settings)
        _log.info("TTS backend %r ready (%.1fs).", backend, time.perf_counter() - start)
    except Exception:  # noqa: BLE001 — boundary: any load failure degrades to 503
        _log.exception("Failed to load TTS backend %r", backend)
        return None
    return engine


def _load_kokoro(_settings: Settings) -> TtsEngine:
    from adapters.kokoro_engine import KokoroEngine

    return KokoroEngine.load()


def _load_qwen3(settings: Settings) -> TtsEngine:
    from adapters.qwen3_engine import Qwen3Options, Qwen3TtsEngine

    options = Qwen3Options(
        lang=settings.qwen3_lang,
        temperature=settings.qwen3_temperature,
        seed=settings.qwen3_seed,
        instruct=settings.qwen3_instruct,
    )
    return Qwen3TtsEngine.load(settings.qwen3_model, options)


def _load_pocket(_settings: Settings) -> TtsEngine:
    from adapters.pocket_engine import PocketTtsEngine

    return PocketTtsEngine.load()


def _load_ming(settings: Settings) -> TtsEngine:
    from adapters.ming_engine import MingTtsEngine

    return MingTtsEngine.load(settings.ming_model, lang=settings.ming_lang)


# Backend id → factory. Adding a new TTS engine = one line here + one adapter file.
_TTS_LOADERS: dict[str, Callable[[Settings], TtsEngine]] = {
    "kokoro": _load_kokoro,
    "qwen3": _load_qwen3,
    "pocket": _load_pocket,
    "ming": _load_ming,
}


def build_narration(settings: Settings) -> Narration:
    """The narration policy (lexicon, pace, loudness) every TTS route applies."""
    return Narration(
        lexicon=Lexicon(dict(settings.pronunciations)),
        pace_wps=settings.pace_wps,
        loudness_lufs=settings.loudness_lufs,
    )


def build_stt(settings: Settings) -> SttEngine | None:
    backend = settings.stt_backend.strip().lower()
    if backend != "whisper":
        _log.error("Unknown YAPPR_STT_BACKEND=%r; expected whisper", backend)
        return None

    from adapters.whisper_engine import WhisperEngine

    try:
        _log.info("Loading Whisper STT (%s)…", settings.whisper_model)
        start = time.perf_counter()
        engine = WhisperEngine.load(
            settings.whisper_model,
            device=settings.stt_device,
            compute_type=settings.stt_compute_type,
            beam_size=settings.stt_beam_size,
            vad_filter=settings.stt_vad,
        )
        _log.info("Whisper ready (%.1fs).", time.perf_counter() - start)
    except Exception:  # noqa: BLE001 — boundary: any load failure degrades to 503
        _log.exception(
            "Whisper load failed (model=%s device=%s compute_type=%s); STT disabled.",
            settings.whisper_model,
            settings.stt_device,
            settings.stt_compute_type,
        )
        return None
    return engine
