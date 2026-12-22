"""Load mcp/server.py with a controlled environment.

The module reads its config at import time, so each test gets a fresh copy imported under
its own name, pointed at temp data/state folders and never at the real mcp/.env.
"""

import importlib.util
import itertools
import sys
from pathlib import Path

import pytest

SERVER = Path(__file__).resolve().parents[1] / "server.py"
CONFIG_VARS = [
    "BB_MCP_PUBLIC_URL", "BB_MCP_HOST", "BB_MCP_PORT", "GITHUB_CLIENT_ID", "GITHUB_CLIENT_SECRET",
    "BB_MCP_ALLOWED_GITHUB_USERS", "BB_MCP_JWT_SIGNING_KEY", "BB_MCP_ALLOWED_REDIRECT_URIS",
    "BB_MCP_LINK_TTL_HOURS", "BB_MCP_RATE_LIMIT_PER_HOUR", "BB_MCP_DEFAULT_VOICE", "BREEZE_URL", "BREEZE_MODE", "BB_MUSIC_URL", "BB_WHISPER_PYTHON",
]
REMOTE_ENV = {
    "BB_MCP_PUBLIC_URL": "https://sotto.example.test",
    "GITHUB_CLIENT_ID": "test-client-id",
    "GITHUB_CLIENT_SECRET": "test-client-secret",
    "BB_MCP_ALLOWED_GITHUB_USERS": "alice, Bob",
    "BB_MCP_JWT_SIGNING_KEY": "test-signing-key-not-a-real-secret",
}
_counter = itertools.count()


@pytest.fixture
def load_server(monkeypatch, tmp_path):
    """Return load(**env) -> a freshly imported server module."""

    def load(**env):
        for name in CONFIG_VARS:
            monkeypatch.delenv(name, raising=False)
        monkeypatch.setenv("BB_MCP_ENV_FILE", str(tmp_path / "no-such.env"))
        monkeypatch.setenv("BB_DATA_DIR", str(tmp_path / "data"))
        monkeypatch.setenv("BB_MCP_STATE_DIR", str(tmp_path / "state"))
        for k, v in env.items():
            monkeypatch.setenv(k, v)
        name = f"sotto_server_{next(_counter)}"
        spec = importlib.util.spec_from_file_location(name, SERVER)
        module = importlib.util.module_from_spec(spec)
        monkeypatch.setitem(sys.modules, name, module)
        spec.loader.exec_module(module)
        return module

    return load


@pytest.fixture
def server(load_server):
    """The server in local mode."""
    return load_server()
