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


# ---------------------------------------------------------------- tools that finish before they return


def _speech(seconds=1.0, amplitude=8000, rate=24000):
    return struct.pack("<h", amplitude) * int(seconds * rate)


def fake_engines(server, monkeypatch, speech_seconds=1.0):
    """Replace the speech and music engines; returns the list of speech specs rendered."""
    rendered = []

    async def engine(job):
        rendered.append(job.spec)
        job.sample_rate = 24000
        yield _speech(speech_seconds)

    async def music(prompt, duration, seed):
        return _tone_wav(server, 3), "Stable Audio 3 medium · GPU"

    monkeypatch.setattr(server, "_engine_stream", engine)
    monkeypatch.setattr(server, "_music_generate", music)
    return rendered


def real_voice(server, voice_id, name, **meta):
    voice = add_voice(server, voice_id, name=name, **meta)
    (server.VOICES_DIR / voice_id / "ref.wav").write_bytes(server._pcm16_to_wav(_speech(3), 24000))
    return voice


async def test_wait_generates_now_and_returns_a_take_id(server, monkeypatch):
    rendered = fake_engines(server, monkeypatch)
    out = await server.speak("Hello there.", seed=5, wait=True)
    assert len(rendered) == 1 and out["duration_s"] == 1.0 and out["kind"] == "tts"
    assert json.loads((server.HISTORY_DIR / f"{out['id']}.json").read_text())["text"] == "Hello there."
    assert out["file"].endswith(f"{out['id']}.wav")  # local mode gives the path
    with TestClient(server.mcp.http_app(path="/mcp")) as client:
        assert client.get(out["stream_url"].replace(server.PUBLIC_URL, "")).content == _speech(1.0)
    assert len(rendered) == 1  # the link replays the saved take


async def test_without_wait_nothing_is_generated(server, monkeypatch):
    rendered = fake_engines(server, monkeypatch)
    out = await server.speak("Hello there.")
    assert rendered == [] and "id" not in out and "listen_url" in out


async def test_wait_reports_engine_errors(server, monkeypatch):
    async def broken(job):
        raise ToolError("The Breeze TTS engine is offline (start it with ./start-engine.sh).")
        yield b""

    monkeypatch.setattr(server, "_engine_stream", broken)
    with pytest.raises(ToolError, match="offline"):
        await server.speak("Hello there.", wait=True)


async def test_remote_mode_does_not_return_file_paths(load_server, monkeypatch):
    server = load_server(**REMOTE_ENV)
    monkeypatch.setattr(server, "get_access_token", lambda: SimpleNamespace(claims={"login": "alice"}))
    fake_engines(server, monkeypatch)
    out = await server.speak("Hello there.", wait=True)
    assert "file" not in out and out["wav_url"].startswith("https://sotto.example.test/")


async def test_render_script_joins_lines_with_gaps_and_reuses_takes(server, monkeypatch):
    rendered = fake_engines(server, monkeypatch)
    real_voice(server, "voice-atlas", "Atlas", seed=11)
    real_voice(server, "voice-ethan", "Ethan")
    out = await server.render_script(
        [
            {"voice": "Atlas", "text": "Good morning."},
            {"voice": "Ethan", "text": "(chuckle) Thanks for having me.", "direction": "amused"},
        ],
        gap_s=0.5, seed=7,
    )
    assert [s["voiceName"] for s in rendered] == ["Atlas", "Ethan"]
    assert [s["seed"] for s in rendered] == [11, 7]  # pinned seed first, then the script seed
    assert rendered[1]["instruction"] == "amused"
    assert out["kind"] == "script" and out["duration_s"] == 2.5
    assert [(line["start_s"], line["duration_s"], line["reused"]) for line in out["lines"]] == [(0.0, 1.0, False), (1.5, 1.0, False)]
    assert out["text"] == "Atlas: Good morning.\nEthan: (chuckle) Thanks for having me."
    rate, channels, pcm = server._wav_info((server.HISTORY_DIR / f"{out['id']}.wav").read_bytes())
    assert (rate, channels) == (24000, 1) and pcm[24000 * 2 : 36000 * 2] == b"\0\0" * 12000

    # Redo only the second line, keeping the first.
    again = await server.render_script([{"take": out["lines"][0]["id"]}, {"voice": "Ethan", "text": "Glad to be here."}])
    assert len(rendered) == 3 and rendered[2]["text"] == "Glad to be here."
    assert again["lines"][0]["id"] == out["lines"][0]["id"] and again["lines"][0]["reused"] is True
    assert again["lines"][1]["text"] == "Glad to be here."


@pytest.mark.parametrize("lines, message", [
    ([], "at least one line"),
    ([{"text": "  "}], "Line 1 has no text"),
    ([{"text": "Hi.", "voice": "Nobody"}], "not found"),
    ([{"take": "missing-take"}], "not found"),
    ([{"text": "x" * 2001}], "Line 1 is over 2000"),
    ([{"text": "Hi."}] * 61, "limited to 60 lines"),
    ("Hi.", "at least one line"),
])
async def test_render_script_checks_everything_before_rendering(server, monkeypatch, lines, message):
    rendered = fake_engines(server, monkeypatch)
    with pytest.raises(ToolError, match=message):
        await server.render_script(lines)
    assert rendered == [] and server._recent == {}


async def test_render_script_counts_each_line_toward_the_rate_limit(load_server, monkeypatch):
    server = load_server(BB_MCP_RATE_LIMIT_PER_HOUR="3")
    rendered = fake_engines(server, monkeypatch)
    with pytest.raises(ToolError, match="Rate limit"):
        await server.render_script([{"text": "One."}] * 4)
    assert rendered == []
    await server.render_script([{"text": "One."}] * 3)
    with pytest.raises(ToolError, match="Rate limit"):
        await server.speak("One more.")


@pytest.mark.skipif(shutil.which("ffmpeg") is None, reason="needs ffmpeg")
async def test_render_script_with_music_returns_the_mix(server, monkeypatch):
    fake_engines(server, monkeypatch)
    out = await server.render_script([{"text": "Good morning."}, {"text": "Welcome back."}], music="calm piano", gap_s=0)
    assert out["kind"] == "mix" and out["music"] == "calm piano"
    assert out["duration_s"] == pytest.approx(3 + 2 + 4, abs=0.05)
    kinds = sorted(i["kind"] for i in server.list_takes(limit=100))
    assert kinds == ["mix", "music", "script", "script-line", "script-line"]


@pytest.mark.skipif(shutil.which("ffmpeg") is None, reason="needs ffmpeg")
async def test_mix_tool_joins_existing_takes_with_its_options(server, monkeypatch):
    fake_engines(server, monkeypatch, speech_seconds=2)
    speech = await server.speak("Hello there.", wait=True)
    track = await server.generate_music("calm piano", duration=10, wait=True)
    out = await server.mix(speech["id"], track["id"], level_db=-12, intro_s=1, outro_s=0, duck=False)
    assert out["kind"] == "mix" and out["duration_s"] == pytest.approx(3.0, abs=0.05)
    saved = server.get_take(out["id"])["mix"]
    assert saved == {
        "speechId": speech["id"], "musicId": track["id"], "musicPrompt": "calm piano",
        "levelDb": -12.0, "duck": False, "intro": 1.0, "outro": 0.0,
    }
    with pytest.raises(ToolError, match="not a music track"):
        await server.mix(speech["id"], speech["id"])
    with pytest.raises(ToolError, match="not speech"):
        await server.mix(track["id"], track["id"])


def test_mix_arguments_follow_the_duck_setting(server):
    ducked = " ".join(server._mix_args("s.wav", "m.wav", "o.wav", 5, -20, intro=2, outro=3, duck=True))
    flat = " ".join(server._mix_args("s.wav", "m.wav", "o.wav", 5, -20, intro=2, outro=3, duck=False))
    assert "eval=frame" in ducked and "eval=frame" not in flat and "volume=0.1000," in flat
    assert "adelay=2000:all=1" in flat and "-t 10.0000" in flat


async def test_save_voice_makes_a_reusable_library_voice(server, monkeypatch):
    rendered = fake_engines(server, monkeypatch, speech_seconds=6)
    take = await server.design_voice("a warm old sailor", "(sigh) Hello there, friend.", seed=9, wait=True)
    voice = server.save_voice(take["id"], "Captain", description="Warm old sailor", category="narration", tags=["warm", " "])
    assert voice["name"] == "Captain" and voice["category"] == "Narration" and voice["tags"] == ["warm"] and voice["seed"] == 9
    meta = json.loads((server.VOICES_DIR / voice["id"] / "meta.json").read_text())
    assert meta["refText"] == "Hello there, friend." and meta["designPrompt"] == "a warm old sailor" and meta["source"] == "design"
    assert [v["name"] for v in server.list_voices(query="sailor")] == ["Captain"]

    await server.speak("Ahoy.", voice="Captain", wait=True)
    assert rendered[-1]["voiceName"] == "Captain" and rendered[-1]["seed"] == 9

    with pytest.raises(ToolError, match="already exists"):
        server.save_voice(take["id"], "captain")
    with pytest.raises(ToolError, match="category must be one of"):
        server.save_voice(take["id"], "Other", category="Pirates")


async def test_save_voice_rejects_unsuitable_takes(server, monkeypatch):
    fake_engines(server, monkeypatch, speech_seconds=1)
    short = await server.speak("Hi.", wait=True)
    with pytest.raises(ToolError, match="at least 2 seconds"):
        server.save_voice(short["id"], "Short")
    track = await server.generate_music("piano", wait=True)
    with pytest.raises(ToolError, match="single spoken take"):
        server.save_voice(track["id"], "Track")
    fake_engines(server, monkeypatch, speech_seconds=31)
    long = await server.speak("A long one.", wait=True)
    with pytest.raises(ToolError, match="over 30 seconds"):
        server.save_voice(long["id"], "Long")
    assert server.list_voices() == []


async def test_clone_voice_is_local_only_and_needs_consent(load_server, monkeypatch, tmp_path):
    remote = load_server(**REMOTE_ENV)
    with pytest.raises(ToolError, match="only available in local mode"):
        await remote.clone_voice(str(tmp_path / "a.wav"), "Me", True, "Hello.")
    local = load_server()
    with pytest.raises(ToolError, match="right to clone"):
        await local.clone_voice(str(tmp_path / "a.wav"), "Me", False, "Hello.")
    with pytest.raises(ToolError, match="No file"):
        await local.clone_voice(str(tmp_path / "a.wav"), "Me", True, "Hello.")
    assert local.list_voices() == []


@pytest.mark.skipif(shutil.which("ffmpeg") is None, reason="needs ffmpeg")
async def test_clone_voice_normalises_the_clip_and_saves_it(server, tmp_path):
    clip = tmp_path / "me.wav"
    cycle = struct.pack("<hh", 6000, 6000) * 50 + struct.pack("<hh", -6000, -6000) * 50
    clip.write_bytes(server._pcm16_to_wav(cycle * 441 * 25, 44100, 2))  # 25 s, 44.1 kHz stereo
    voice = await server.clone_voice(str(clip), "Me", True, transcript="This is my voice.")
    assert voice["transcript"] == "This is my voice." and voice["duration"] == pytest.approx(20, abs=0.1)
    meta = json.loads((server.VOICES_DIR / voice["id"] / "meta.json").read_text())
    assert meta["source"] == "clone" and meta["refText"] == "This is my voice."
    assert server._wav_info((server.VOICES_DIR / voice["id"] / "ref.wav").read_bytes())[:2] == (24000, 1)


async def test_list_get_and_delete_takes(server, monkeypatch):
    fake_engines(server, monkeypatch)
    real_voice(server, "voice-atlas", "Atlas")
    first = await server.speak("The market opened higher.", voice="Atlas", wait=True)
    track = await server.generate_music("calm piano", wait=True)
    second = await server.speak("x" * 300, wait=True)

    assert [t["id"] for t in server.list_takes()] == [second["id"], track["id"], first["id"]]
    assert [t["id"] for t in server.list_takes(kind="music")] == [track["id"]]
    assert [t["id"] for t in server.list_takes(query="atlas")] == [first["id"]]
    assert [t["id"] for t in server.list_takes(limit=1)] == [second["id"]]
    assert server.list_takes()[0]["text"].endswith("…") and len(server.list_takes()[0]["text"]) == 201
    with pytest.raises(ToolError, match="kind must be"):
        server.list_takes(kind="everything")

    got = server.get_take(first["id"])
    assert got["voice"] == "Atlas" and got["text"] == "The market opened higher."
    with TestClient(server.mcp.http_app(path="/mcp")) as client:
        assert client.get(got["wav_url"].replace(server.PUBLIC_URL, "")).content[:4] == b"RIFF"

    assert server.delete_take(first["id"]) == {"deleted": first["id"]}
    assert not (server.HISTORY_DIR / f"{first['id']}.wav").exists()
    for bad in (first["id"], "../../etc/passwd", "", None):
        with pytest.raises(ToolError, match="not found"):
            server.get_take(bad)
    assert server._find_voice("Atlas")["name"] == "Atlas"  # voices are untouched


def test_word_error_rate(server):
    wer = server._word_error_rate
    assert wer("The market opened higher today.", "the market opened higher today") == 0
    assert wer("(laugh) Revenue rose nine percent.", "Revenue rose five percent") == 0.25
    assert wer("one two three four", "one three four") == 0.25
    assert wer("one two", "one two three four") == 1.0
    assert wer("", "") == 0 and wer("", "words") == 1.0
    # Whisper writes figures its own way; that is not a mistake in the speech.
    assert wer("Revenue rose nine percent to 4.2 billion dollars.", "Revenue rose 9% to $4.2 billion.") == 0
    assert wer("A dividend of thirty-five cents, up from twenty.", "a dividend of 35 cents up from 20") == 0
    assert wer("It cost 1,200 dollars.", "It cost $1200.") == 0
    assert wer("Revenue rose nine percent.", "Revenue rose 5%.") == 0.25  # a wrong figure still counts


async def test_transcribe_compares_what_was_heard_with_the_script(server, monkeypatch):
    fake_engines(server, monkeypatch)

    async def whisper(path):
        return {"text": " Revenue rose five percent. ", "language": "en"}

    monkeypatch.setattr(server, "_whisper", whisper)
    take = await server.speak("(sigh) Revenue rose nine percent.", wait=True)
    out = await server.transcribe(take["id"])
    assert out == {
        "id": take["id"], "heard": "Revenue rose five percent.", "expected": "Revenue rose nine percent.",
        "word_error_rate": 0.25, "language": "en",
    }
    script = await server.render_script([{"text": "Revenue rose."}, {"text": "Five percent."}])
    assert (await server.transcribe(script["id"]))["expected"] == "Revenue rose. Five percent."
    track = await server.generate_music("piano", wait=True)
    with pytest.raises(ToolError, match="no words"):
        await server.transcribe(track["id"])


async def test_transcribe_explains_a_missing_whisper(load_server, monkeypatch):
    server = load_server(BB_WHISPER_PYTHON="/no/such/python")
    fake_engines(server, monkeypatch)
    take = await server.speak("Hello.", wait=True)
    with pytest.raises(ToolError, match="BB_WHISPER_PYTHON"):
        await server.transcribe(take["id"])


@pytest.mark.skipif(shutil.which("ffmpeg") is None, reason="needs ffmpeg")
async def test_export_makes_a_downloadable_mp3(server, monkeypatch):
    fake_engines(server, monkeypatch, speech_seconds=2)
    take = await server.speak("Hello there.", wait=True)
    out = await server.export(take["id"])
    assert out["format"] == "mp3" and out["loudness_lufs"] == -16 and out["size_bytes"] > 1000
    assert out["file"].endswith(f"exports/{take['id']}.mp3")
    with TestClient(server.mcp.http_app(path="/mcp")) as client:
        r = client.get(out["url"].replace(server.PUBLIC_URL, ""))
        assert r.status_code == 200 and r.headers["content-type"] == "audio/mpeg" and len(r.content) == out["size_bytes"]
        assert client.get(f"/export/{'x' * 43}/{take['id']}.mp3").status_code == 404
    wav = await server.export(take["id"], format="wav", loudness_lufs=None)
    assert wav["file"].endswith(".wav") and wav["loudness_lufs"] is None
    with pytest.raises(ToolError, match="format must be"):
        await server.export(take["id"], format="ogg")
    server.delete_take(take["id"])
    assert list(server.EXPORTS_DIR.iterdir()) == []


async def test_set_speech_model_switches_the_engine(server, monkeypatch, tmp_path):
    engines = tmp_path / "engines.json"
    engines.write_text(json.dumps([
        {"id": "q8", "label": "Q8", "url": "http://127.0.0.1:7860", "mode": "q8"},
        {"id": "q4", "label": "Q4", "url": "http://127.0.0.1:7862", "mode": "q4"},
    ]))
    monkeypatch.setattr(server, "ENGINES_FILE", engines)
    assert [m["id"] for m in server._models() if m["default"]] == ["q8"]
    out = server.set_speech_model("q4")
    assert out["model"] == "q4" and [m["id"] for m in out["models"] if m["default"]] == ["q4"]
    assert server._engine()["mode"] == "q4"
    with pytest.raises(ToolError, match="Unknown model 'q2'. Available: q8, q4"):
        server.set_speech_model("q2")
    monkeypatch.setenv("BREEZE_URL", "http://127.0.0.1:9999")
    with pytest.raises(ToolError, match="fixed by BREEZE_URL"):
        server.set_speech_model("q8")


async def test_every_tool_is_registered(server):
    names = {t.name for t in await server.mcp.list_tools()}
    assert names == {
        "speak", "design_voice", "generate_music", "render_script", "mix", "list_voices", "save_voice", "clone_voice",
        "list_takes", "get_take", "delete_take", "transcribe", "export", "set_speech_model", "engine_status",
    }


def test_timestamps_never_repeat(server):
    stamps = [server._timestamp() for _ in range(500)]
    assert stamps == sorted(set(stamps)) and stamps[0].endswith("Z") and len(stamps[0]) == 24
