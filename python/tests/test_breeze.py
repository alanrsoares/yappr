"""Breeze TTS 2 adapter tests (no MLX, no weights, no network)."""

from __future__ import annotations

from dataclasses import dataclass
from typing import TYPE_CHECKING, Any

import numpy as np
import pytest

from adapters.breeze_engine import (
    BreezeTtsEngine,
    _chunks,
    _HttpBreeze,
    _load_http,
    _MlxBreeze,
)
from ports import VoiceReference
from result import Err, Ok

if TYPE_CHECKING:
    from collections.abc import Iterator
    from pathlib import Path

VOICES = {"narrator": "A calm man.", "aria": "A bright woman."}


@dataclass
class _Chunk:
    audio: Any
    sample_rate: int = 24_000


class FakeMlxModel:
    def __init__(self, error: Exception | None = None) -> None:
        self._error = error
        self.calls: list[dict[str, Any]] = []

    def generate(self, text: str, **kwargs: Any) -> list[_Chunk]:
        if self._error is not None:
            raise self._error
        self.calls.append({"text": text, **kwargs})
        pieces = 2 if kwargs.get("stream") else 1
        return [_Chunk(np.ones(2_400, dtype=np.float32)) for _ in range(pieces)]


def test_features_and_voices() -> None:
    engine = BreezeTtsEngine(_MlxBreeze(FakeMlxModel()), VOICES)
    assert engine.features.cloning
    assert engine.features.named_voices
    assert engine.features.design
    assert not engine.features.speed
    assert engine.default_voice == "narrator"
    voices = engine.voices()
    assert isinstance(voices, Ok)
    assert [(v.id, v.label) for v in voices.value] == list(VOICES.items())


def test_no_voices_is_an_error() -> None:
    with pytest.raises(ValueError, match="at least one voice"):
        BreezeTtsEngine(_MlxBreeze(FakeMlxModel()), {})


def test_voice_is_designed_once_then_cloned() -> None:
    model = FakeMlxModel()
    engine = BreezeTtsEngine(_MlxBreeze(model), VOICES)
    first = engine.synthesize("one", voice="aria")
    engine.synthesize("two", voice="aria")
    assert isinstance(first, Ok)
    assert first.value.sample_rate == 24_000
    design, *renders = model.calls
    assert design["instruct"] == "A bright woman."
    assert design["cfg_scale"] == 4.0
    assert [c["text"] for c in renders] == ["one", "two"]
    assert all("instruct" not in c for c in renders)
    assert all(c["ref_text"] == design["text"] for c in renders)
    assert all(len(c["ref_audio"]) == 2_400 for c in renders)


def test_request_design_overrides_the_voice_and_is_cached() -> None:
    model = FakeMlxModel()
    engine = BreezeTtsEngine(_MlxBreeze(model), VOICES)
    engine.synthesize("one", voice="aria", design="A gravelly old sailor.")
    engine.synthesize("two", voice="narrator", design="A gravelly old sailor.")
    designs = [c["instruct"] for c in model.calls if "instruct" in c]
    assert designs == ["A gravelly old sailor."]


def test_design_anchors_are_bounded(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("adapters.breeze_engine._MAX_ANCHORS", 2)
    model = FakeMlxModel()
    engine = BreezeTtsEngine(_MlxBreeze(model), VOICES)
    for design in ["a", "b", "c", "a"]:
        engine.synthesize("x", voice="aria", design=design)
    designs = [c["instruct"] for c in model.calls if "instruct" in c]
    assert designs == ["a", "b", "c", "a"]


def test_reference_skips_design() -> None:
    model = FakeMlxModel()
    ref = VoiceReference(audio_path="/tmp/ref.wav", transcript="hello there")
    BreezeTtsEngine(_MlxBreeze(model), VOICES).synthesize("hi", voice="aria", reference=ref)
    assert model.calls == [
        {"text": "hi", "ref_audio": "/tmp/ref.wav", "ref_text": "hello there", "seed": 0}
    ]


@pytest.mark.parametrize(
    ("text", "limit", "expected"),
    [
        ("One. Two? Three!", 600, ["One. Two? Three!"]),
        ("One. Two. Three.", 9, ["One. Two.", "Three."]),
        ("今天很好。我們走吧！", 5, ["今天很好。", "我們走吧！"]),  # noqa: RUF001
        ("aaa bbb ccc ddd", 7, ["aaa bbb", "ccc ddd"]),
        ("abcdefghij", 4, ["abcd", "efgh", "ij"]),
        ("", 600, [""]),
    ],
)
def test_chunks_pack_sentences_under_the_limit(text: str, limit: int, expected: list[str]) -> None:
    pieces = _chunks(text, limit)
    assert pieces == expected
    assert all(len(p) <= limit for p in pieces)


def test_long_text_is_cloned_in_chunks_against_one_anchor() -> None:
    model = FakeMlxModel()
    text = "A line that goes on for a while. " * 60
    result = BreezeTtsEngine(_MlxBreeze(model), VOICES).synthesize(text, voice="aria")
    assert isinstance(result, Ok)
    design, *renders = model.calls
    assert len(renders) > 1
    assert all(len(c["text"]) <= 600 for c in renders)
    assert " ".join(c["text"] for c in renders) == text.strip()
    assert {c["ref_text"] for c in renders} == {design["text"]}
    assert len(result.value.samples) == 2_400 * len(renders)


def test_stream_yields_each_piece() -> None:
    pieces = list(
        BreezeTtsEngine(_MlxBreeze(FakeMlxModel()), VOICES).stream("a b", voice="narrator")
    )
    assert len(pieces) == 2
    assert all(isinstance(p, Ok) for p in pieces)


def test_model_error_is_err() -> None:
    result = BreezeTtsEngine(_MlxBreeze(FakeMlxModel(RuntimeError("boom"))), VOICES).synthesize(
        "x", voice="narrator"
    )
    assert isinstance(result, Err)
    assert str(result.error) == "boom"


class _FakeHttpResponse:
    def __init__(
        self,
        *,
        status_code: int = 200,
        json_body: dict[str, Any] | None = None,
        chunks: list[bytes] | None = None,
        headers: dict[str, str] | None = None,
        error: Exception | None = None,
    ) -> None:
        self.status_code = status_code
        self._json_body = json_body or {}
        self._chunks = chunks or []
        self.headers = headers or {}
        self._error = error

    def __enter__(self) -> _FakeHttpResponse:
        return self

    def __exit__(self, *_args: object) -> None:
        return None

    def raise_for_status(self) -> None:
        if self._error is not None:
            raise self._error

    def json(self) -> dict[str, Any]:
        return self._json_body

    def iter_content(self, chunk_size: int = 4096) -> Iterator[bytes]:  # noqa: ARG002
        yield from self._chunks


class _FakeSession:
    def __init__(
        self, *, post_chunks: list[bytes] | None = None, error: Exception | None = None
    ) -> None:
        self.gets: list[str] = []
        self.posts: list[dict[str, Any]] = []
        self._post_chunks = post_chunks or [np.array([16384, -16384], dtype="<i2").tobytes()]
        self._error = error

    def get(self, url: str, **_kwargs: Any) -> _FakeHttpResponse:
        self.gets.append(url)
        return _FakeHttpResponse(
            json_body={"status": "ok", "sample_rate": 24_000}, error=self._error
        )

    def post(self, url: str, **kwargs: Any) -> _FakeHttpResponse:
        self.posts.append({"url": url, **kwargs})
        return _FakeHttpResponse(
            chunks=self._post_chunks,
            headers={"X-Sample-Rate": "24000"},
            error=self._error,
        )


@pytest.mark.parametrize("bad_url", ["127.0.0.1:7860", "ftp://gpu:7860", "not a url"])
def test_http_runtime_rejects_bad_urls(bad_url: str) -> None:
    with pytest.raises(ValueError, match="http\\(s\\) URL"):
        _HttpBreeze(bad_url, _FakeSession())


def test_http_mode_designs_once_and_clones_wav_anchor() -> None:
    session = _FakeSession()
    engine = BreezeTtsEngine(_load_http("http://127.0.0.1:7860/", session=session), VOICES)

    res = engine.synthesize("hello", voice="aria")
    assert isinstance(res, Ok)
    assert res.value.sample_rate == 24_000
    assert np.allclose(res.value.samples, [0.5, -0.5])

    assert session.gets == ["http://127.0.0.1:7860/health"]
    design, render = session.posts
    assert design["url"] == "http://127.0.0.1:7860/v1/audio/speech"
    assert design["data"]["instruction"] == "A bright woman."
    assert design["data"]["cfg_scale"] == "4.0"
    assert design["files"] is None

    assert render["data"]["text"] == "hello"
    assert "instruction" not in render["data"]
    assert render["data"]["ref_text"] == design["data"]["text"]
    name, wav_bytes, mime = render["files"]["ref_audio"]
    assert (name, mime) == ("anchor.wav", "audio/wav")
    assert wav_bytes[:4] == b"RIFF"


def test_http_mode_sends_reference_file_and_handles_odd_pcm_chunks(tmp_path: Path) -> None:
    ref_path = tmp_path / "speaker.wav"
    ref_path.write_bytes(b"fake-wav-data")
    pcm = np.array([16384, -16384, 8192], dtype="<i2").tobytes()
    # Split mid-sample (3 bytes + 3 bytes) to verify s16le boundary handling.
    session = _FakeSession(post_chunks=[pcm[:3], pcm[3:]])
    engine = BreezeTtsEngine(_HttpBreeze("http://gpu:7860", session), VOICES)

    ref = VoiceReference(audio_path=str(ref_path), transcript="hi there")
    pieces = list(engine.stream("test line", voice="narrator", reference=ref))
    assert len(pieces) == 2
    assert all(isinstance(p, Ok) for p in pieces)
    combined = np.concatenate([p.value.samples for p in pieces if isinstance(p, Ok)])
    assert np.allclose(combined, [0.5, -0.5, 0.25])

    assert len(session.posts) == 1
    post = session.posts[0]
    assert post["data"]["ref_text"] == "hi there"
    assert post["files"]["ref_audio"] == (
        "speaker.wav",
        b"fake-wav-data",
        "application/octet-stream",
    )


def test_http_error_is_err() -> None:
    session = _FakeSession(error=RuntimeError("503 unavailable"))
    engine = BreezeTtsEngine(_HttpBreeze("http://gpu:7860", session), VOICES)
    result = engine.synthesize("x", voice="narrator")
    assert isinstance(result, Err)
    assert "503 unavailable" in str(result.error)


def test_http_retries_transient_409_before_yielding_audio(monkeypatch: pytest.MonkeyPatch) -> None:
    sleeps: list[float] = []
    monkeypatch.setattr("adapters.breeze_engine.time.sleep", sleeps.append)
    pcm = np.array([16384, -16384], dtype="<i2").tobytes()
    responses = iter(
        [
            _FakeHttpResponse(chunks=[pcm], headers={"X-Sample-Rate": "24000"}),
            _FakeHttpResponse(status_code=409, error=RuntimeError("409 busy")),
            _FakeHttpResponse(status_code=409, error=RuntimeError("409 busy")),
            _FakeHttpResponse(chunks=[pcm], headers={"X-Sample-Rate": "24000"}),
        ]
    )

    class _QueueSession:
        def __init__(self) -> None:
            self.posts = 0

        def post(self, _url: str, **_kwargs: Any) -> _FakeHttpResponse:
            self.posts += 1
            return next(responses)

    session = _QueueSession()
    engine = BreezeTtsEngine(_HttpBreeze("http://gpu:7860", session), VOICES)
    result = engine.synthesize("hello", voice="narrator")
    assert isinstance(result, Ok)
    assert session.posts == 4
    assert len(sleeps) == 2


def test_http_gives_up_after_bounded_409_retries(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("adapters.breeze_engine.time.sleep", lambda _s: None)
    monkeypatch.setattr("adapters.breeze_engine._BUSY_RETRIES", 2)

    class _AlwaysBusySession:
        def __init__(self) -> None:
            self.posts = 0

        def post(self, _url: str, **_kwargs: Any) -> _FakeHttpResponse:
            self.posts += 1
            return _FakeHttpResponse(status_code=409, error=RuntimeError("409 busy"))

    session = _AlwaysBusySession()
    engine = BreezeTtsEngine(_HttpBreeze("http://gpu:7860", session), VOICES)
    result = engine.synthesize("hello", voice="narrator")
    assert isinstance(result, Err)
    assert "409 busy" in str(result.error)
    assert session.posts == 3
