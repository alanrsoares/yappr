"""Composition root: the one place settings meet adapters.

Every engine plugs in here and only here: a loader in :data:`_TTS_LOADERS` or
:data:`_STT_LOADERS` maps :class:`config.Settings` to the adapter's own plain
options and returns a :class:`ports.TtsEngine` or :class:`ports.SttEngine`.
Adapters never import :mod:`config`, and routes never import adapters
(``tests/test_architecture.py`` checks both).

Reads ``YAPPR_TTS_BACKEND`` (``kokoro`` default; ``qwen3`` or ``ming`` on Apple
Silicon; ``breeze`` via MLX on Apple Silicon or over HTTP via ``YAPPR_BREEZE_URL``
on Linux/CUDA; ``pocket`` for Kyutai Pocket TTS on CPU) and
``YAPPR_STT_BACKEND`` (``whisper`` default, or ``parakeet``) and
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
from result import Err, Ok

if TYPE_CHECKING:
    from collections.abc import Callable

    from config import Settings
    from ports import Diarizer, SttEngine, TtsEngine
    from result import Result

_log = logging.getLogger(__name__)


def build_tts(settings: Settings) -> Result[TtsEngine, Exception]:
    backend = settings.tts_backend.strip().lower()
    loader = _TTS_LOADERS.get(backend)
    if loader is None:
        msg = f"Unknown YAPPR_TTS_BACKEND={backend!r}; expected {'|'.join(_TTS_LOADERS)}"
        _log.error("%s", msg)
        return Err(ValueError(msg))
    try:
        _log.info("Loading TTS backend %r…", backend)
        start = time.perf_counter()
        engine = loader(settings)
        _log.info("TTS backend %r ready (%.1fs).", backend, time.perf_counter() - start)
    except Exception as exc:  # noqa: BLE001 — boundary: any load failure degrades to 503
        _log.exception("Failed to load TTS backend %r", backend)
        return Err(exc)
    return Ok(engine)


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


def _load_breeze(settings: Settings) -> TtsEngine:
    from adapters.breeze_engine import BreezeTtsEngine

    return BreezeTtsEngine.load(
        settings.breeze_model, settings.breeze_voices, url=settings.breeze_url
    )


# Backend id → factory. Adding a new TTS engine = one line here + one adapter file.
_TTS_LOADERS: dict[str, Callable[[Settings], TtsEngine]] = {
    "kokoro": _load_kokoro,
    "qwen3": _load_qwen3,
    "pocket": _load_pocket,
    "ming": _load_ming,
    "breeze": _load_breeze,
}


def build_narration(settings: Settings) -> Narration:
    """The narration policy (lexicon, pace, loudness) every TTS route applies."""
    return Narration(
        lexicon=Lexicon(dict(settings.pronunciations)),
        pace_wps=settings.pace_wps,
        loudness_lufs=settings.loudness_lufs,
    )


def build_stt(settings: Settings) -> Result[SttEngine, Exception]:
    backend = settings.stt_backend.strip().lower()
    loader = _STT_LOADERS.get(backend)
    if loader is None:
        msg = f"Unknown YAPPR_STT_BACKEND={backend!r}; expected {'|'.join(_STT_LOADERS)}"
        _log.error("%s", msg)
        return Err(ValueError(msg))
    try:
        _log.info("Loading STT backend %r…", backend)
        start = time.perf_counter()
        engine = loader(settings)
        _log.info("STT backend %r ready (%.1fs).", backend, time.perf_counter() - start)
    except Exception as exc:  # noqa: BLE001 — boundary: any load failure degrades to 503
        _log.exception("Failed to load STT backend %r; STT disabled.", backend)
        return Err(exc)
    return Ok(engine)


def build_diarizer(settings: Settings) -> Diarizer | None:
    """The speaker labeller, or ``None`` when ``stt_diarize`` is off or it fails
    to load: transcripts then have no speaker labels."""
    if not settings.stt_diarize:
        return None
    try:
        from adapters.sherpa_diarizer import SherpaDiarizer

        _log.info("Loading the diarizer…")
        return SherpaDiarizer.load()
    except Exception:  # noqa: BLE001 — boundary: labels are optional
        _log.exception("Failed to load the diarizer; transcripts have no speaker labels.")
        return None


def _load_whisper(settings: Settings) -> SttEngine:
    from adapters.whisper_engine import WhisperEngine

    return WhisperEngine.load(
        settings.whisper_model,
        device=settings.stt_device,
        compute_type=settings.stt_compute_type,
        beam_size=settings.stt_beam_size,
        vad_filter=settings.stt_vad,
    )


def _load_parakeet(_settings: Settings) -> SttEngine:
    from adapters.parakeet_engine import ParakeetEngine

    return ParakeetEngine.load()


_STT_LOADERS: dict[str, Callable[[Settings], SttEngine]] = {
    "whisper": _load_whisper,
    "parakeet": _load_parakeet,
}
