import json
import struct
import time
from types import SimpleNamespace

import pytest
from fastmcp.exceptions import ToolError
from fastmcp.server.auth.providers.github import GitHubProvider
from starlette.testclient import TestClient

from conftest import REMOTE_ENV


def add_voice(server, voice_id="voice-0001", **meta):
    d = server.VOICES_DIR / voice_id
    d.mkdir(parents=True)
    (d / "ref.wav").write_bytes(b"RIFF")
    (d / "meta.json").write_text(json.dumps({"id": voice_id, "name": "Grant", "refText": "Hello there.", **meta}))
    return server._find_voice(voice_id)


# ---------------------------------------------------------------- modes


def test_local_mode_needs_no_config(server):
    assert server.LOCAL_MODE is True
    assert server.auth is None
    assert server.PUBLIC_URL == f"http://127.0.0.1:{server.PORT}"


def test_local_mode_refuses_non_loopback_host(load_server):
    with pytest.raises(SystemExit, match="loopback"):
        load_server(BB_MCP_HOST="0.0.0.0")


def test_remote_mode_requires_every_setting(load_server):
    for missing in REMOTE_ENV:
        env = {k: v for k, v in REMOTE_ENV.items() if k != missing}
        if missing == "GITHUB_CLIENT_ID":
            continue  # without it the server is in local mode by definition
        with pytest.raises(SystemExit, match=missing):
            load_server(**env)


def test_remote_mode_uses_github_auth_and_default_callbacks(load_server):
    server = load_server(**REMOTE_ENV)
    assert server.LOCAL_MODE is False
    assert isinstance(server.auth, server.AllowlistedGitHubProvider)
    assert server.ALLOWED_GITHUB_USERS == {"alice", "bob"}
    assert server.ALLOWED_REDIRECT_URIS == [
        "https://claude.ai/api/mcp/auth_callback",
        "https://claude.com/api/mcp/auth_callback",
    ]


def test_redirect_uris_can_be_overridden(load_server):
    server = load_server(**REMOTE_ENV, BB_MCP_ALLOWED_REDIRECT_URIS="http://localhost:7777/cb, https://ide.example.test/cb")
    assert server.ALLOWED_REDIRECT_URIS == ["http://localhost:7777/cb", "https://ide.example.test/cb"]


@pytest.mark.parametrize("login, allowed", [("alice", True), ("BOB", True), ("mallory", False), ("", False)])
async def test_allow_list_rejects_other_github_users(load_server, monkeypatch, login, allowed):
    server = load_server(**REMOTE_ENV)

    async def upstream_accepts(self, token):
        return SimpleNamespace(claims={"login": login})

    monkeypatch.setattr(GitHubProvider, "load_access_token", upstream_accepts)
    result = await server.auth.load_access_token("any-token")
    assert (result is not None) is allowed


async def test_allow_list_keeps_upstream_rejection(load_server, monkeypatch):
    server = load_server(**REMOTE_ENV)

    async def upstream_rejects(self, token):
        return None

    monkeypatch.setattr(GitHubProvider, "load_access_token", upstream_rejects)
    assert await server.auth.load_access_token("bad-token") is None


# ---------------------------------------------------------------- input limits


def test_empty_text_is_rejected(server):
    with pytest.raises(ToolError, match="required"):
        server._prepare("tts", "   ", None, 2, None, None)


def test_text_length_limit(server):
    server._prepare("tts", "a" * server.MAX_CHARS, None, 2, None, None)
    with pytest.raises(ToolError, match="limited to 2000"):
        server._prepare("tts", "a" * (server.MAX_CHARS + 1), None, 2, None, None)


def test_numeric_inputs_are_clamped_and_direction_truncated(server):
    out = server._prepare("tts", "Hello.", "x" * 900, 99, 5, None, temperature=9)
    token = out["listen_url"].rsplit("/", 1)[1]
    spec = server._get_link(token)["spec"]
    assert spec["cfgScale"] == 8.0
    assert spec["temperature"] == 2.0
    assert len(spec["instruction"]) == 500
    assert server._prepare("tts", "Hello.", None, -3, 5, None)["seed"] == 5
    low = server._prepare("tts", "Hello.", None, -3, 5, None, temperature=-1)
    assert server._get_link(low["listen_url"].rsplit("/", 1)[1])["spec"]["cfgScale"] == 0.5


def test_seed_precedence(server):
    voice = add_voice(server, seed=1234)
    assert server._prepare("tts", "Hi.", None, 2, None, voice)["seed"] == 1234  # the voice's pinned seed
    assert server._prepare("tts", "Hi.", None, 2, 7, voice)["seed"] == 7  # explicit seed wins
    assert 0 <= server._prepare("tts", "Hi.", None, 2, None, None)["seed"] < 2**31  # random otherwise


def test_voice_lookup_by_id_and_name(server):
    add_voice(server, "voice-0001", name="Grant")
    add_voice(server, "voice-0002", name="Selene")
    add_voice(server, "voice-0003", name="selene")
    assert server._find_voice("grant")["id"] == "voice-0001"
    assert server._find_voice("voice-0002")["name"] == "Selene"
    with pytest.raises(ToolError, match="Several voices"):
        server._find_voice("Selene")
    with pytest.raises(ToolError, match="not found"):
        server._find_voice("nobody")


# ---------------------------------------------------------------- rate limit


def test_rate_limit_per_hour(load_server, monkeypatch):
    server = load_server(BB_MCP_RATE_LIMIT_PER_HOUR="3")
    for _ in range(3):
        server._prepare("tts", "Hello.", None, 2, None, None)
    with pytest.raises(ToolError, match="Rate limit"):
        server._prepare("tts", "Hello.", None, 2, None, None)
    # the window slides: an hour later the same caller may generate again
    real = time.time()
    monkeypatch.setattr(server.time, "time", lambda: real + 3601)
    server._prepare("tts", "Hello.", None, 2, None, None)


def test_rejected_requests_do_not_use_up_the_rate_limit(load_server):
    server = load_server(BB_MCP_RATE_LIMIT_PER_HOUR="1")
    with pytest.raises(ToolError):
        server._prepare("tts", "", None, 2, None, None)
    server._prepare("tts", "Hello.", None, 2, None, None)


# ---------------------------------------------------------------- links


def test_link_expires_after_ttl(load_server, monkeypatch):
    server = load_server(BB_MCP_LINK_TTL_HOURS="1")
    token = server._prepare("tts", "Hello.", None, 2, None, None)["listen_url"].rsplit("/", 1)[1]
    assert server._get_link(token)["status"] == "pending"
    real = time.time()
    monkeypatch.setattr(server.time, "time", lambda: real + 3601)
    assert server._get_link(token) is None
    server._save_links(server._load_links())  # saving prunes expired links from disk
    assert token not in json.loads(server.LINKS_FILE.read_text())


def test_link_tokens_are_long_and_state_file_is_private(server):
    token = server._prepare("tts", "Hello.", None, 2, None, None)["listen_url"].rsplit("/", 1)[1]
    assert len(token) >= 43  # 32 random bytes, url-safe base64
    assert server.LINKS_FILE.stat().st_mode & 0o777 == 0o600


# ---------------------------------------------------------------- http routes


def test_unknown_tokens_get_404(server):
    with TestClient(server.mcp.http_app(path="/mcp")) as client:
        assert client.get("/healthz").json() == {"ok": True}
        assert client.get("/listen/not-a-real-token").status_code == 404
        assert client.get("/audio/not-a-real-token/stream").status_code == 404
        assert client.get("/audio/not-a-real-token.wav").status_code == 404


def test_stream_generates_once_saves_history_and_replays(server, monkeypatch):
    pcm = struct.pack("<4h", 1, -2, 3, -4) * 600
    calls = []

    async def fake_engine(job):
        calls.append(job.spec["text"])
        job.sample_rate = 24000
        yield pcm[:1000]
        yield pcm[1000:]

    monkeypatch.setattr(server, "_engine_stream", fake_engine)
    token = server._prepare("tts", "Hello there.", None, 2, 42, None)["listen_url"].rsplit("/", 1)[1]

    with TestClient(server.mcp.http_app(path="/mcp")) as client:
        page = client.get(f"/listen/{token}")
        assert page.status_code == 200 and "Hello there." in page.text
        assert calls == []  # opening the page does not generate

        first = client.get(f"/audio/{token}/stream")
        assert first.status_code == 200
        assert first.content == pcm
        assert first.headers["x-sample-rate"] == "24000"

        entry = server._get_link(token)
        assert entry["status"] == "done"
        saved = json.loads((server.HISTORY_DIR / f"{entry['history_id']}.json").read_text())
        assert saved["text"] == "Hello there." and saved["seed"] == 42
        assert saved["duration"] == round(len(pcm) / 2 / 24000, 2)

        again = client.get(f"/audio/{token}/stream")
        wav = client.get(f"/audio/{token}.wav")
        assert again.content == pcm
        assert wav.content[:4] == b"RIFF" and wav.content[44:] == pcm
        assert calls == ["Hello there."]  # replays come from the saved clip


def test_engine_failure_is_reported_to_the_player(server, monkeypatch):
    async def broken_engine(job):
        raise ToolError("The Breeze TTS engine is offline (start it with ./start-engine.sh).")
        yield b""  # pragma: no cover

    monkeypatch.setattr(server, "_engine_stream", broken_engine)
    token = server._prepare("tts", "Hello.", None, 2, None, None)["listen_url"].rsplit("/", 1)[1]
    with TestClient(server.mcp.http_app(path="/mcp")) as client:
        res = client.get(f"/audio/{token}/stream")
        assert res.status_code == 503
        assert "offline" in res.json()["error"]


# ---------------------------------------------------------------- helpers


def test_wav_header(server):
    wav = server._pcm16_to_wav(b"\x01\x00" * 100, 24000)
    assert wav[:4] == b"RIFF" and wav[8:12] == b"WAVE"
    assert struct.unpack("<I", wav[24:28])[0] == 24000
    assert struct.unpack("<I", wav[40:44])[0] == 200
    assert len(wav) == 44 + 200


def test_engine_defaults_to_first_entry_of_engines_json(server, monkeypatch, tmp_path):
    engines = tmp_path / "engines.json"
    engines.write_text(json.dumps([{"url": "http://127.0.0.1:7861/", "mode": "q8"}, {"url": "http://127.0.0.1:7862"}]))
    monkeypatch.setattr(server, "ENGINES_FILE", engines)
    assert server._engine() == {"url": "http://127.0.0.1:7861", "mode": "q8"}
    monkeypatch.setenv("BREEZE_URL", "http://127.0.0.1:9999")
    assert server._engine()["url"] == "http://127.0.0.1:9999"
