import json
import shutil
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
        assert client.get("/healthz").json()["ok"] is True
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


# ---------------------------------------------------------------- music


def _stereo_wav(server, seconds=1.0, rate=44100, left=3000, right=1000):
    return server._pcm16_to_wav(struct.pack("<hh", left, right) * int(seconds * rate), rate, 2)


def _tone_wav(server, seconds, rate=44100, amplitude=3000):
    """A 441 Hz square wave, so it adds to the voice as music would and not as a constant offset."""
    cycle = struct.pack("<hh", amplitude, amplitude) * 50 + struct.pack("<hh", -amplitude, -amplitude) * 50
    return server._pcm16_to_wav(cycle * int(seconds * rate / 100), rate, 2)


def _token(result):
    return result["listen_url"].rsplit("/", 1)[1]


def test_healthz_reports_mode_and_endpoint(load_server):
    with TestClient(load_server().mcp.http_app(path="/mcp")) as client:
        assert client.get("/healthz").json() == {"ok": True, "mode": "local", "url": "http://127.0.0.1:48765/mcp"}
    with TestClient(load_server(**REMOTE_ENV).mcp.http_app(path="/mcp")) as client:
        assert client.get("/healthz").json() == {"ok": True, "mode": "remote", "url": "https://sotto.example.test/mcp"}


def test_music_input_limits(server):
    with pytest.raises(ToolError, match="required"):
        server._prepare_music("   ", 30, None)
    with pytest.raises(ToolError, match="1000 characters"):
        server._prepare_music("x" * 1001, 30, None)
    assert server._prepare_music("piano", 1, 5)["duration"] == 5
    assert server._prepare_music("piano", 9999, 5)["duration"] == 380
    with pytest.raises(ToolError, match="1000 characters"):
        server._prepare("tts", "Hello.", None, 2, 1, None, music="x" * 1001)


def test_music_counts_toward_the_rate_limit(load_server):
    server = load_server(BB_MCP_RATE_LIMIT_PER_HOUR="1")
    server._prepare_music("piano", 30, None)
    with pytest.raises(ToolError, match="Rate limit"):
        server._prepare("tts", "Hello.", None, 2, None, None)


def test_mono_downmix_averages_the_channels(server):
    assert server._to_mono(struct.pack("<4h", 100, 300, -50, 50), 2) == struct.pack("<2h", 200, 0)
    assert server._to_mono(b"\x01\x00", 1) == b"\x01\x00"


def test_active_level_ignores_silence(server):
    loud = struct.pack("<h", 16384) * 24000
    wav = server._pcm16_to_wav(loud + b"\0\0" * 24000 * 3, 24000)
    assert server._active_level_db(wav) == pytest.approx(-6.02, abs=0.05)
    assert server._active_level_db(server._pcm16_to_wav(b"\0\0" * 24000, 24000)) == -90


def test_music_tool_generates_saves_stereo_and_streams_mono(server, monkeypatch):
    calls = []

    async def fake_music(prompt, duration, seed):
        calls.append((prompt, duration, seed))
        return _stereo_wav(server), "Stable Audio 3 medium · GPU"

    monkeypatch.setattr(server, "_music_generate", fake_music)
    result = server._prepare_music("soft piano", 12, 7)
    assert result["mode"] == "music" and result["duration"] == 12
    token = _token(result)

    with TestClient(server.mcp.http_app(path="/mcp")) as client:
        assert "soft piano" in client.get(f"/listen/{token}").text
        assert calls == []  # opening the page does not generate
        first = client.get(f"/audio/{token}/stream")
        assert first.headers["x-sample-rate"] == "44100"
        assert first.content == struct.pack("<h", 2000) * 44100  # mono average of 3000 and 1000

        entry = server._get_link(token)
        saved = json.loads((server.HISTORY_DIR / f"{entry['history_id']}.json").read_text())
        assert saved["mode"] == "music" and saved["text"] == "soft piano" and saved["duration"] == 1.0
        wav = client.get(f"/audio/{token}.wav").content
        assert server._wav_info(wav)[:2] == (44100, 2)  # the download keeps stereo
        assert client.get(f"/audio/{token}/stream").content == first.content
        assert calls == [("soft piano", 12, 7)]


def test_music_engine_failure_is_reported_to_the_player(server, monkeypatch):
    async def offline(prompt, duration, seed):
        raise ToolError("The music engine is offline (start it with ./start-music.sh).")

    monkeypatch.setattr(server, "_music_generate", offline)
    token = _token(server._prepare_music("soft piano", 12, 7))
    with TestClient(server.mcp.http_app(path="/mcp")) as client:
        r = client.get(f"/audio/{token}/stream")
    assert r.status_code == 503 and "music engine is offline" in r.json()["error"]


@pytest.mark.skipif(shutil.which("ffmpeg") is None, reason="needs ffmpeg")
def test_speak_with_music_mixes_and_saves_all_three(server, monkeypatch):
    speech = struct.pack("<h", 8000) * 24000 * 2  # 2 s of voice at 24 kHz
    music_calls = []

    async def fake_engine(job):
        job.sample_rate = 24000
        yield speech

    async def fake_music(prompt, duration, seed):
        music_calls.append((prompt, duration, seed))
        return _tone_wav(server, 3), "Stable Audio 3 medium · GPU"

    monkeypatch.setattr(server, "_engine_stream", fake_engine)
    monkeypatch.setattr(server, "_music_generate", fake_music)
    result = server._prepare("tts", "Hello there.", None, 2, 42, None, music="calm piano")
    assert result["music"] == "calm piano"
    token = _token(result)

    with TestClient(server.mcp.http_app(path="/mcp")) as client:
        stream = client.get(f"/audio/{token}/stream")
        assert stream.status_code == 200 and stream.headers["x-sample-rate"] == "44100"
        # 3 s of music, 2 s of voice, 4 s of music; the 3 s track is repeated to cover it.
        assert len(stream.content) / 2 / 44100 == pytest.approx(9.0, abs=0.05)

    assert music_calls == [("calm piano", 10, 42)]
    items = [json.loads(p.read_text()) for p in server.HISTORY_DIR.glob("*.json")]
    by_mode = {i["mode"]: i for i in items}
    assert set(by_mode) == {"tts", "music", "mix"}
    mix = by_mode["mix"]
    assert mix["id"] == server._get_link(token)["history_id"] and mix["duration"] == pytest.approx(9.0, abs=0.05)
    assert mix["mix"]["speechId"] == by_mode["tts"]["id"] and mix["mix"]["musicId"] == by_mode["music"]["id"]

    # The voice keeps its level, and the music is quieter under it than before it.
    rate, channels, pcm = server._wav_info((server.HISTORY_DIR / f"{mix['id']}.wav").read_bytes())
    assert (rate, channels) == (44100, 2)

    def level(start, end):
        return server._active_level_db(server._pcm16_to_wav(pcm[int(start * rate) * 4 : int(end * rate) * 4], rate, 2))

    assert level(3.5, 4.5) == pytest.approx(server._active_level_db(server._pcm16_to_wav(speech, 24000)), abs=1.0)
    assert level(0.7, 1.7) > level(6.0, 7.0) - 0.5  # intro and outro at the lifted level
    assert level(0.7, 1.7) < level(3.5, 4.5) - 6  # and still well below the voice


def test_engine_follows_the_model_picked_in_settings(server, monkeypatch, tmp_path):
    engines = tmp_path / "engines.json"
    engines.write_text(json.dumps([
        {"id": "q8", "url": "http://127.0.0.1:7860", "mode": "q8"},
        {"id": "q4", "url": "http://127.0.0.1:7862/", "mode": "q4"},
    ]))
    monkeypatch.setattr(server, "ENGINES_FILE", engines)
    assert server._engine() == {"url": "http://127.0.0.1:7860", "mode": "q8"}
    server.DATA_DIR.mkdir(parents=True, exist_ok=True)
    (server.DATA_DIR / "settings.json").write_text(json.dumps({"defaultEngine": "q4"}))
    assert server._engine() == {"url": "http://127.0.0.1:7862", "mode": "q4"}
    (server.DATA_DIR / "settings.json").write_text(json.dumps({"defaultEngine": "gone"}))
    assert server._engine()["mode"] == "q8"  # an unknown id falls back to the first engine
