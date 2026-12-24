"""API route tests. /voices does not require loaded models."""

from __future__ import annotations

from typing import TYPE_CHECKING

import pytest

if TYPE_CHECKING:
    from collections.abc import Iterator

    from fastapi.testclient import TestClient


def test_voices_returns_list(client: TestClient) -> None:
    """GET /voices returns JSON with voices array."""
    response = client.get("/voices")
    assert response.status_code == 200
    data = response.json()
    assert "voices" in data
    voices = data["voices"]
    assert isinstance(voices, list)
    assert "af_aoede" in voices
    assert "af_heart" in voices
    assert len(voices) == 20


def test_voices_structure(client: TestClient) -> None:
    """Voices are strings."""
    response = client.get("/voices")
    assert response.status_code == 200
    for v in response.json()["voices"]:
        assert isinstance(v, str)


def test_voices_reports_default(client: TestClient) -> None:
    assert client.get("/voices").json()["default"] == "af_aoede"


@pytest.fixture
def keyed(client: TestClient) -> Iterator[TestClient]:
    from server import app

    app.state.api_key = "s3cret"
    try:
        yield client
    finally:
        app.state.api_key = None


@pytest.mark.parametrize(
    "headers",
    [
        {"xi-api-key": "s3cret"},
        {"Authorization": "Bearer s3cret"},
        {"authorization": "bearer s3cret"},
    ],
)
def test_api_key_accepted_in_either_header(keyed: TestClient, headers: dict[str, str]) -> None:
    assert keyed.get("/voices", headers=headers).status_code == 200


@pytest.mark.parametrize("headers", [{}, {"xi-api-key": "nope"}, {"Authorization": "Basic s3cret"}])
def test_api_key_missing_or_wrong_is_401(keyed: TestClient, headers: dict[str, str]) -> None:
    # Not /shutdown: if the check ever broke, that request would kill the test run.
    response = keyed.post("/synthesize", json={"text": "hi"}, headers=headers)
    assert response.status_code == 401
    assert response.json() == {"detail": "Invalid or missing API key."}


def test_health_and_preflight_stay_open_with_a_key(keyed: TestClient) -> None:
    assert keyed.get("/health").status_code == 200
    preflight = keyed.options(
        "/voices",
        headers={"Origin": "http://app.test", "Access-Control-Request-Method": "GET"},
    )
    assert preflight.status_code == 200


def test_401_carries_cors_headers(keyed: TestClient) -> None:
    response = keyed.get("/voices", headers={"Origin": "http://app.test"})
    assert response.status_code == 401
    assert response.headers["access-control-allow-origin"] == "*"


def test_no_key_configured_means_open(client: TestClient) -> None:
    assert client.get("/voices").status_code == 200


def test_health_reports_engine_load_error(client: TestClient) -> None:
    from server import app

    prev_speech = app.state.speech
    prev_error = getattr(app.state, "tts_error", None)
    app.state.speech = None
    app.state.tts_error = "ModuleNotFoundError: No module named 'mlx'"
    try:
        data = client.get("/health").json()
        assert data["tts"] == "unavailable"
        assert data["tts_error"] == "ModuleNotFoundError: No module named 'mlx'"
    finally:
        app.state.speech = prev_speech
        app.state.tts_error = prev_error


def test_health_hides_engine_errors_without_api_key(keyed: TestClient) -> None:
    from server import app

    prev_speech = app.state.speech
    prev_stt = app.state.stt
    prev_tts_err = getattr(app.state, "tts_error", None)
    prev_stt_err = getattr(app.state, "stt_error", None)
    app.state.speech = None
    app.state.stt = None
    app.state.tts_error = "RuntimeError: secret tts path"
    app.state.stt_error = "RuntimeError: Unable to open '/private/models/whisper/model.bin'"
    try:
        unauth = keyed.get("/health").json()
        assert unauth["tts"] == "unavailable"
        assert unauth["stt"] == "unavailable"
        assert unauth["tts_error"] is None
        assert unauth["stt_error"] is None

        auth = keyed.get("/health", headers={"xi-api-key": "s3cret"}).json()
        assert auth["tts_error"] == "RuntimeError: secret tts path"
        assert (
            auth["stt_error"] == "RuntimeError: Unable to open '/private/models/whisper/model.bin'"
        )
    finally:
        app.state.speech = prev_speech
        app.state.stt = prev_stt
        app.state.tts_error = prev_tts_err
        app.state.stt_error = prev_stt_err
