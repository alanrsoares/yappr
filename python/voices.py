"""Cloned voices: a reference clip and its transcript, saved under one id.

``POST /v1/voices/add`` saves a voice here; the ElevenLabs TTS routes look the
id up and clone it through a :class:`ports.VoiceReference`. Each voice is a
directory ``<root>/<id>/`` with ``reference.wav`` and ``voice.json``.
"""

from __future__ import annotations

import io
import json
import re
import secrets
import shutil
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import numpy as np
import soundfile as sf  # type: ignore[import-untyped]

from ports import VoiceReference
from result import Err, Ok, Result

# Ids are made here; anything else (e.g. "../x" from a URL path) is never a stored voice.
_ID = re.compile(r"[0-9a-f]{20}")


class InvalidSampleError(ValueError):
    """The uploaded sample can't clone a voice (unreadable audio or no speech)."""


@dataclass(frozen=True, slots=True)
class Sample:
    """Decoded mono reference audio."""

    samples: np.ndarray[Any, np.dtype[np.float32]]
    sample_rate: int


@dataclass(frozen=True, slots=True)
class ClonedVoice:
    id: str
    name: str
    reference: VoiceReference
    design: str | None = None


def decode_sample(audio: bytes) -> Result[Sample, Exception]:
    """Decode an uploaded clip (any format libsndfile reads) to mono float32."""
    try:
        samples, rate = sf.read(io.BytesIO(audio), dtype="float32", always_2d=True)
    except (sf.LibsndfileError, RuntimeError, TypeError) as exc:
        # The libsndfile message stays in the cause: the route shows this text to clients.
        error = InvalidSampleError("Unreadable audio sample.")
        error.__cause__ = exc
        return Err(error)
    if samples.size == 0:
        return Err(InvalidSampleError("The audio sample is empty."))
    return Ok(Sample(samples=samples.mean(axis=1).astype(np.float32), sample_rate=int(rate)))


class VoiceStore:
    def __init__(self, root: Path) -> None:
        self._root = root

    def add(
        self,
        name: str,
        sample: Sample,
        transcript: str,
        *,
        design: str | None = None,
    ) -> Result[ClonedVoice, Exception]:
        if not transcript.strip():
            return Err(InvalidSampleError("No speech found in the audio sample."))
        voice_id = secrets.token_hex(10)
        folder = self._root / voice_id
        try:
            folder.mkdir(parents=True)
            sf.write(folder / "reference.wav", sample.samples, sample.sample_rate, "PCM_16")
            meta: dict[str, str] = {"name": name, "transcript": transcript.strip()}
            if design and design.strip():
                meta["design"] = design.strip()
            (folder / "voice.json").write_text(json.dumps(meta))
        except OSError as exc:
            return Err(exc)
        found = self.get(voice_id)
        return Ok(found) if found else Err(OSError(f"Voice {voice_id} was not saved."))

    def get(self, voice_id: str) -> ClonedVoice | None:
        if not _ID.fullmatch(voice_id):
            return None
        folder = self._root / voice_id
        try:
            meta = json.loads((folder / "voice.json").read_text())
            name, transcript = str(meta["name"]), str(meta["transcript"])
        except (OSError, ValueError, KeyError, TypeError):
            return None
        raw_design = meta.get("design")
        design = raw_design.strip() if isinstance(raw_design, str) and raw_design.strip() else None
        reference = VoiceReference(audio_path=str(folder / "reference.wav"), transcript=transcript)
        return ClonedVoice(id=voice_id, name=name, reference=reference, design=design)

    def sample_path(self, voice_id: str) -> Path | None:
        """Path to a saved voice's reference WAV, or ``None`` if absent."""
        voice = self.get(voice_id)
        if voice is None:
            return None
        path = Path(voice.reference.audio_path)
        return path if path.is_file() else None

    def remove(self, voice_id: str) -> Result[bool, Exception]:
        """Delete a saved voice. ``Ok(False)`` when no voice has this id."""
        if self.get(voice_id) is None:
            return Ok(False)
        try:
            shutil.rmtree(self._root / voice_id)
        except OSError as exc:
            return Err(exc)
        return Ok(True)

    def list(self) -> list[ClonedVoice]:
        if not self._root.is_dir():
            return []
        found = (self.get(p.name) for p in sorted(self._root.iterdir()))
        return [v for v in found if v is not None]
