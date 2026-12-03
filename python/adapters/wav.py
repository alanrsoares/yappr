"""WAV encoding shared by TTS adapters."""

from __future__ import annotations

import io
from typing import TYPE_CHECKING

import soundfile as sf  # type: ignore[import-untyped]

if TYPE_CHECKING:
    import numpy as np


def encode_wav(samples: np.ndarray, sample_rate: int) -> bytes:
    """Encode mono float samples as 16-bit PCM WAV bytes."""
    buffer = io.BytesIO()
    sf.write(buffer, samples, sample_rate, format="WAV")
    return buffer.getvalue()
