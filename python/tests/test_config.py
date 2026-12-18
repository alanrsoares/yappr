import json
from pathlib import Path

import pytest

from config import Settings, load_settings


def test_config_toml_is_base_layer_under_env(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    (tmp_path / "yappr").mkdir()
    (tmp_path / "yappr" / "config.toml").write_text(
        'tts_backend = "qwen3"\nstt_device = "mps"\n[cli]\nvoice = "Ryan"\n'
    )
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path))
    monkeypatch.chdir(tmp_path)  # no stray .env
    monkeypatch.delenv("YAPPR_TTS_BACKEND", raising=False)
    monkeypatch.delenv("YAPPR_STT_DEVICE", raising=False)
    assert load_settings().tts_backend == "qwen3"
    monkeypatch.setenv("YAPPR_TTS_BACKEND", "kokoro")
    s = load_settings()
    assert (s.tts_backend, s.stt_device) == ("kokoro", "mps")


def test_env_breeze_voices_replace_the_toml_table(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    (tmp_path / "yappr").mkdir()
    (tmp_path / "yappr" / "config.toml").write_text('[breeze_voices]\nhost = "A host."\n')
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path))
    monkeypatch.chdir(tmp_path)
    monkeypatch.delenv("YAPPR_BREEZE_VOICES", raising=False)
    assert load_settings().breeze_voices == {"host": "A host."}
    monkeypatch.setenv("YAPPR_BREEZE_VOICES", '{"aria": "A bright woman."}')
    assert load_settings().breeze_voices == {"aria": "A bright woman."}


def test_missing_config_toml_uses_defaults(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path))
    monkeypatch.chdir(tmp_path)
    monkeypatch.delenv("YAPPR_TTS_BACKEND", raising=False)
    assert load_settings().tts_backend == "kokoro"


@pytest.mark.parametrize(("raw", "expected"), [(" s3cret ", "s3cret"), ("   ", None), (None, None)])
def test_api_key_is_trimmed_and_blank_means_unset(raw: str | None, expected: str | None) -> None:
    assert Settings(api_key=raw).api_key == expected


@pytest.mark.parametrize(
    ("raw", "expected"),
    [(" http://127.0.0.1:7860 ", "http://127.0.0.1:7860"), ("   ", None), (None, None)],
)
def test_breeze_url_is_trimmed_and_blank_means_unset(raw: str | None, expected: str | None) -> None:
    assert Settings(breeze_url=raw).breeze_url == expected


def test_config_schema_lists_every_setting() -> None:
    """config.schema.json is stale: run `bun run config:schema`."""
    schema = json.loads((Path(__file__).parents[2] / "config.schema.json").read_text())
    assert set(schema["properties"]) - {"cli"} == set(Settings.model_fields) - {"test"}
