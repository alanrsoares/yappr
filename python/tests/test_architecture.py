"""The hexagonal seam: settings reach adapters only through the composition root.

Adapters take plain options and never import :mod:`config`; the core and the
routes never import an adapter. :mod:`composition` is the one module that
sees both, so a new backend is one adapter file plus one loader there.
"""

from __future__ import annotations

import ast
import tomllib
from pathlib import Path

import pytest

_ROOT = Path(__file__).parents[1]
_CORE = (
    "server",
    "speech",
    "narration",
    "codec",
    "ports",
    "result",
    "config",
    "voices",
    "diarization",
    "alignment",
)


def _imports(path: Path) -> set[str]:
    names: set[str] = set()
    for node in ast.walk(ast.parse(path.read_text())):
        if isinstance(node, ast.Import):
            names.update(alias.name.split(".")[0] for alias in node.names)
        elif isinstance(node, ast.ImportFrom) and node.module and node.level == 0:
            names.add(node.module.split(".")[0])
    return names


@pytest.mark.parametrize("path", sorted((_ROOT / "adapters").glob("*.py")), ids=lambda p: p.name)
def test_adapters_do_not_read_settings(path: Path) -> None:
    assert {"config", "composition", "server"}.isdisjoint(_imports(path))


@pytest.mark.parametrize("module", _CORE)
def test_core_and_routes_do_not_import_adapters(module: str) -> None:
    assert "adapters" not in _imports(_ROOT / f"{module}.py")


def test_the_package_ships_every_core_module() -> None:
    config = tomllib.loads((_ROOT / "pyproject.toml").read_text())
    assert {*_CORE, "composition"} <= set(config["tool"]["setuptools"]["py-modules"])
