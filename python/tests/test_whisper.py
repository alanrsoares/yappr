"""Whisper STT adapter tests with a fake ``faster_whisper`` model (no weights)."""

from __future__ import annotations

import io
import os
from dataclasses import dataclass, field
from typing import Any

import av
import numpy as np
import pytest
import soundfile as sf  # type: ignore[import-untyped]

from adapters.whisper_engine import WhisperEngine
from ports import Transcription, Word
from result import Err, Ok


@dataclass
class _Word:
    word: str
    start: float
    end: float


@dataclass
class _Segment:
    text: str
    words: list[_Word] | None = field(default=None)
    start: float = 0.5
    end: float = 0.9


@dataclass
class _Info:
    language: str | None = "en"
    language_probability: float | None = 0.9


class FakeWhisperModel:
    """Mimics ``WhisperModel.transcribe``: returns ``(segments, info)`` and
    records the source it got (an ndarray, or a temp-file path)."""

    def __init__(self, error: Exception | None = None) -> None:
        self.sources: list[Any] = []
        self.paths_existed: list[bool] = []
        self._error = error

    def transcribe(self, source: Any, **kwargs: Any) -> tuple[list[_Segment], _Info]:
        self.sources.append(source)
        if isinstance(source, str):
            self.paths_existed.append(os.path.exists(source))
        if self._error is not None:
            raise self._error
        if kwargs["word_timestamps"]:
            timed = _Segment(" hello", [_Word(" hello", 0.1, 0.4)])
            return [timed, _Segment(" untimed words", []), _Segment(" ", [])], _Info()
        return [_Segment(" hello"), _Segment(" world ")], _Info()


def _wav(rate: int, seconds: float = 0.5) -> bytes:
    buffer = io.BytesIO()
    sf.write(buffer, np.zeros(int(rate * seconds), dtype=np.float32), rate, format="WAV")
    return buffer.getvalue()


async def test_wav_upload_is_decoded_to_16k_samples() -> None:
    model = FakeWhisperModel()
    result = await WhisperEngine(model).transcribe(_wav(48_000))
    assert result == Ok(Transcription(text="hello  world", language="en", confidence=0.9))
    [source] = model.sources
    assert isinstance(source, np.ndarray)
    assert source.dtype == np.float32
    assert source.shape == (8_000,)


async def test_unreadable_format_falls_back_to_temp_file() -> None:
    model = FakeWhisperModel()
    result = await WhisperEngine(model).transcribe(b"webm bytes", filename="clip.webm")
    assert isinstance(result, Ok)
    [path] = model.sources
    assert path.endswith(".webm")
    assert model.paths_existed == [True]
    assert not os.path.exists(path)


async def test_model_failure_is_err() -> None:
    boom = RuntimeError("boom")
    result = await WhisperEngine(FakeWhisperModel(error=boom)).transcribe(_wav(16_000))
    assert result == Err(boom)


async def test_word_timings_on_request() -> None:
    result = await WhisperEngine(FakeWhisperModel()).transcribe(_wav(16_000), words=True)
    assert isinstance(result, Ok)
    assert result.value.words == (Word(" hello", 0.1, 0.4), Word(" untimed words", 0.5, 0.9))


@pytest.mark.parametrize(("container", "codec"), [("mp4", "aac"), ("webm", "libopus")])
def test_faster_whisper_decodes_formats_soundfile_cannot(container: str, codec: str) -> None:
    """The temp-file fallback needs an ``av`` release that faster-whisper can call."""
    from faster_whisper.audio import decode_audio

    buffer = io.BytesIO()
    with av.open(buffer, "w", format=container) as out:
        stream: Any = out.add_stream(codec, rate=48_000, layout="mono")
        frame = av.AudioFrame.from_ndarray(
            np.zeros((1, 48_000), dtype=np.float32), format="fltp", layout="mono"
        )
        frame.sample_rate = 48_000
        resampler = av.AudioResampler(
            format=stream.codec_context.format, layout="mono", rate=48_000
        )
        for piece in [*resampler.resample(frame), *resampler.resample(None)]:
            out.mux(stream.encode(piece))
        out.mux(stream.encode(None))
    buffer.seek(0)
    assert decode_audio(buffer).size == pytest.approx(16_000, rel=0.1)
