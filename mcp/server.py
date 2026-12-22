"""Sotto: Breeze TTS 2 as an MCP server (Streamable HTTP).

Two modes, chosen by the config:
  local   no GITHUB_CLIENT_ID set: no sign-in, loopback only. For MCP clients on the same machine.
  remote  GitHub OAuth with an allow-list of logins, behind a public HTTPS URL (e.g. for claude.ai connectors).

speak/design_voice/generate_music return at once with an MCP Apps player
(ui://sotto/player.html); the audio is generated and streamed when the user presses
play, via short-lived, unguessable links served by this process, then saved into
../data/history. Music comes from the optional music engine (../music/server.py).

Config comes from mcp/.env (see .env.example); every setting can also be a real environment variable.
"""

from __future__ import annotations

import asyncio
import json
import math
import os
import re
import secrets
import struct
import subprocess
import tempfile
import time
from array import array
from datetime import datetime, timezone
from pathlib import Path

import httpx
from fastmcp import FastMCP
from fastmcp.apps.config import AppConfig, ResourceCSP
from fastmcp.exceptions import ToolError
from fastmcp.server.auth.providers.github import GitHubProvider
from fastmcp.server.dependencies import get_access_token
from starlette.requests import Request
from starlette.responses import FileResponse, HTMLResponse, JSONResponse, Response, StreamingResponse

HERE = Path(__file__).resolve().parent


def _load_env(path: Path) -> None:
    if not path.exists():
        return
    for line in path.read_text().splitlines():
        line = line.strip()
        if line and not line.startswith("#") and "=" in line:
            k, v = line.split("=", 1)
            os.environ.setdefault(k.strip(), v.strip().strip('"').strip("'"))


_load_env(Path(os.environ.get("BB_MCP_ENV_FILE") or HERE / ".env"))


def _require(name: str) -> str:
    v = os.environ.get(name, "").strip()
    if not v:
        raise SystemExit(f"Missing {name} in mcp/.env")
    return v


ENGINES_FILE = HERE.parent / "engines.json"
OFFICIAL_MODES = {"fast", "lite", "eager"}


def _default_engine_id() -> str | None:
    """The speech model picked on the web app's Settings page (data/settings.json), if any."""
    try:
        return json.loads((DATA_DIR / "settings.json").read_text()).get("defaultEngine")
    except (OSError, json.JSONDecodeError, AttributeError):
        return None


def _engine() -> dict:
    """The default engine: BREEZE_URL if set, else the model picked in the web app's Settings, else the first
    entry of ../engines.json (shared with the web app, re-read on every call so switching needs no restart),
    else the official port."""
    if os.environ.get("BREEZE_URL"):
        return {"url": os.environ["BREEZE_URL"].rstrip("/"), "mode": os.environ.get("BREEZE_MODE", "")}
    try:
        engines = json.loads(ENGINES_FILE.read_text())
        if engines:
            chosen = next((e for e in engines if e.get("id") == _default_engine_id()), engines[0])
            return {"url": chosen["url"].rstrip("/"), "mode": chosen.get("mode", "")}
    except (OSError, json.JSONDecodeError, KeyError, TypeError, AttributeError):
        pass
    return {"url": "http://127.0.0.1:7860", "mode": ""}


def _csv(name: str) -> list[str]:
    return [v.strip() for v in os.environ.get(name, "").split(",") if v.strip()]


HOST = os.environ.get("BB_MCP_HOST", "127.0.0.1")
PORT = int(os.environ.get("BB_MCP_PORT", "48765"))
LOOPBACK_HOSTS = {"127.0.0.1", "localhost", "::1"}
# Local mode: nothing to sign in to, so it must never be reachable from another machine.
LOCAL_MODE = not os.environ.get("GITHUB_CLIENT_ID", "").strip()
if LOCAL_MODE and HOST not in LOOPBACK_HOSTS:
    raise SystemExit(
        f"Refusing to start without sign-in on {HOST}: local mode only binds to loopback. "
        "Set BB_MCP_HOST=127.0.0.1, or configure GitHub OAuth in mcp/.env for remote access."
    )
PUBLIC_URL = (os.environ.get("BB_MCP_PUBLIC_URL", "").strip() if LOCAL_MODE else _require("BB_MCP_PUBLIC_URL")).rstrip("/")
PUBLIC_URL = PUBLIC_URL or f"http://127.0.0.1:{PORT}"
DATA_DIR = Path(os.environ.get("BB_DATA_DIR", HERE.parent / "data"))
VOICES_DIR = DATA_DIR / "voices"
HISTORY_DIR = DATA_DIR / "history"
LINKS_FILE = Path(os.environ.get("BB_MCP_STATE_DIR") or HERE / "state") / "links.json"

ALLOWED_GITHUB_USERS = set() if LOCAL_MODE else {u.strip().lower() for u in _require("BB_MCP_ALLOWED_GITHUB_USERS").split(",") if u.strip()}
# OAuth clients that may receive authorization codes. Default: Claude's hosted connectors.
ALLOWED_REDIRECT_URIS = _csv("BB_MCP_ALLOWED_REDIRECT_URIS") or [
    "https://claude.ai/api/mcp/auth_callback",
    "https://claude.com/api/mcp/auth_callback",
]
MAX_CHARS = 2000
MUSIC_URL = os.environ.get("BB_MUSIC_URL", "http://127.0.0.1:7880").rstrip("/")
MAX_MUSIC_PROMPT_CHARS = 1000
MUSIC_MIN_S, MUSIC_MAX_S = 5, 380
# A backing track is generated at most this long and repeated under longer speech
# (120 s is the limit of the CPU model).
BACKING_MAX_S = 120
# Defaults for speech over music, the same as the web app (web/src/lib/server/music.ts).
MIX_LEVEL_DB, MIX_INTRO_S, MIX_OUTRO_S, DUCK_LIFT_DB, RAMP_S = -18.0, 3.0, 4.0, 9.0, 0.8
LINK_TTL_S = int(os.environ.get("BB_MCP_LINK_TTL_HOURS", "24")) * 3600
RATE_LIMIT_PER_HOUR = int(os.environ.get("BB_MCP_RATE_LIMIT_PER_HOUR", "60"))
ENGINE_BUSY_TIMEOUT_S = 600
ID_RE = re.compile(r"^[A-Za-z0-9_-]{6,64}$")


class AllowlistedGitHubProvider(GitHubProvider):
    """GitHub OAuth, but only for allow-listed GitHub logins.

    Plain GitHubProvider accepts *any* GitHub account; rejecting here makes every
    MCP request from other accounts a 401 before it reaches a tool.
    """

    async def load_access_token(self, token: str):  # type: ignore[override]
        result = await super().load_access_token(token)
        if result is None:
            return None
        login = str((result.claims or {}).get("login") or "").lower()
        if login not in ALLOWED_GITHUB_USERS:
            print(f"[auth] rejected GitHub user {login!r}", flush=True)
            return None
        return result


auth = None
if not LOCAL_MODE:
    auth = AllowlistedGitHubProvider(
        client_id=_require("GITHUB_CLIENT_ID"),
        client_secret=_require("GITHUB_CLIENT_SECRET"),
        base_url=PUBLIC_URL,
        jwt_signing_key=_require("BB_MCP_JWT_SIGNING_KEY"),
        allowed_client_redirect_uris=ALLOWED_REDIRECT_URIS,
        cache_ttl_seconds=300,
    )

PLAYER_URI = "ui://sotto/player.html"
PLAYER_HTML = (HERE / "player.html").read_text()
DEFAULT_VOICE = os.environ.get("BB_MCP_DEFAULT_VOICE", "").strip()
# Same defaults as the web app (web/src/lib/defaults.ts, web/src/lib/server/generate.ts).
DEFAULT_DIRECTION = os.environ.get(
    "BB_MCP_DEFAULT_DIRECTION", "Warm, friendly and relaxed, with a gentle smile in the voice."
).strip()
DEFAULT_CFG = float(os.environ.get("BB_MCP_DEFAULT_CFG", "2"))
# 0 = near-greedy; the C++ engine reads a literal 0 as "model default (0.9)", so 0 is sent as MIN_TEMPERATURE.
DEFAULT_TEMPERATURE = float(os.environ.get("BB_MCP_DEFAULT_TEMPERATURE", "0"))
MIN_TEMPERATURE = 0.01

mcp = FastMCP(
    name="Sotto TTS",
    instructions=(
        "Local Breeze TTS 2 text-to-speech (English and Chinese only). "
        "Call list_voices to find a voice, then speak; design_voice creates speech in a voice described in words. "
        "generate_music makes an instrumental track from a description, and speak takes an optional `music` "
        "description to put a backing track under the speech. "
        "By default these return immediately with an audio player shown to the user; audio is generated and "
        "streamed when the user presses play. If the client shows no player, give the user the listen_url. "
        "To build something in several steps, pass wait=true: the tool then generates first and returns a take "
        "`id`. Typical chains: design_voice(wait=true) then save_voice; render_script for a multi-speaker script, "
        "then transcribe to check the words and render_script again reusing the good lines; "
        "generate_music(wait=true) then mix; export for an MP3 at a standard loudness. "
        "list_takes and get_take find earlier work."
    ),
    auth=auth,
)

# ---------------------------------------------------------------- helpers

_engine_lock = asyncio.Lock()
_recent: dict[str, list[float]] = {}
_jobs: dict[str, "Job"] = {}
CORS = {"Access-Control-Allow-Origin": "*", "Access-Control-Expose-Headers": "X-Sample-Rate"}


def _check_rate_limit(n: int = 1) -> None:
    tok = None if LOCAL_MODE else get_access_token()
    who = str((tok.claims or {}).get("login") if tok else "local")
    now = time.time()
    window = [t for t in _recent.get(who, []) if now - t < 3600]
    if len(window) + n > RATE_LIMIT_PER_HOUR:
        raise ToolError(f"Rate limit reached ({RATE_LIMIT_PER_HOUR} generations/hour). Try again later.")
    window.extend([now] * n)
    _recent[who] = window


def _new_id() -> str:
    return secrets.token_urlsafe(9)[:12]


def _pcm16_to_wav(pcm: bytes, sample_rate: int, channels: int = 1) -> bytes:
    block = channels * 2
    header = b"RIFF" + struct.pack("<I", 36 + len(pcm)) + b"WAVE"
    header += b"fmt " + struct.pack("<IHHIIHH", 16, 1, channels, sample_rate, sample_rate * block, block, 16)
    header += b"data" + struct.pack("<I", len(pcm))
    return header + pcm


def _wav_info(wav: bytes) -> tuple[int, int, bytes]:
    """(sample rate, channels, PCM) of a 16-bit WAV with the plain 44-byte header written here."""
    channels, rate = struct.unpack("<HI", wav[22:28])
    return rate, channels, wav[44:]


def _to_mono(pcm: bytes, channels: int) -> bytes:
    """Average the channels. The player streams mono; saved files keep their channels."""
    if channels == 1:
        return pcm
    samples = array("h")
    samples.frombytes(pcm[: len(pcm) - len(pcm) % (2 * channels)])
    return array("h", [(a + b) >> 1 for a, b in zip(samples[0::channels], samples[1::channels])]).tobytes()


def _active_level_db(wav: bytes) -> float:
    """Level of the parts of a WAV that are not silence, in dBFS."""
    rate, channels, pcm = _wav_info(wav)
    samples = array("h")
    samples.frombytes(pcm[: len(pcm) - len(pcm) % 2])
    block = max(1, round(rate * 0.05)) * channels
    total, count = 0.0, 0
    for start in range(0, len(samples) - block + 1, block):
        mean = sum(v * v for v in samples[start : start + block]) / block / 32768**2
        if mean > 1e-5:  # skip blocks below -50 dBFS so pauses do not pull the figure down
            total, count = total + mean, count + 1
    return 10 * math.log10(total / count) if count else -90.0


def _mix_args(
    speech: str, music: str, out: str, speech_s: float, music_gain_db: float,
    intro: float = MIX_INTRO_S, outro: float = MIX_OUTRO_S, duck: bool = True,
) -> list[str]:
    """ffmpeg arguments to lay speech over music. With duck, the music plays louder before and after
    the voice and drops under it. The music repeats if it is shorter than the speech."""
    total = intro + speech_s + outro
    under, lifted = 10 ** (music_gain_db / 20), 10 ** ((music_gain_db + DUCK_LIFT_DB) / 20)
    down, up = max(intro - RAMP_S, 0), intro + speech_s
    envelope = (
        f"if(lt(t,{down:.4f}),{lifted:.4f},"
        f"if(lt(t,{down + RAMP_S:.4f}),{lifted:.4f}+({under:.4f}-{lifted:.4f})*(t-{down:.4f})/{RAMP_S:.4f},"
        f"if(lt(t,{up:.4f}),{under:.4f},"
        f"if(lt(t,{up + RAMP_S:.4f}),{under:.4f}+({lifted:.4f}-{under:.4f})*(t-{up:.4f})/{RAMP_S:.4f},{lifted:.4f}))))"
    ).replace(",", "\\,")
    volume = f"volume='{envelope}':eval=frame" if duck and (intro > 0 or outro > 0) else f"volume={under:.4f}"
    fade = min(max(outro, 0.3), 3)
    graph = ";".join([
        f"[0:a]aresample=44100,pan=stereo|c0=c0|c1=c0,adelay={round(intro * 1000)}:all=1,apad=whole_dur={total:.4f}[voice]",
        f"[1:a]aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo,{volume},"
        f"afade=t=in:d=0.5,afade=t=out:st={total - fade:.4f}:d={fade:.4f}[bed]",
        "[voice][bed]amix=inputs=2:duration=first:normalize=0,alimiter=limit=0.97[out]",
    ])
    return [
        "-hide_banner", "-loglevel", "error", "-y", "-i", speech, "-stream_loop", "-1", "-i", music,
        "-filter_complex", graph, "-map", "[out]", "-t", f"{total:.4f}",
        "-ar", "44100", "-ac", "2", "-sample_fmt", "s16", "-bitexact", out,
    ]


async def _mix(
    speech_wav: bytes, music_wav: bytes, level_db: float = MIX_LEVEL_DB,
    intro: float = MIX_INTRO_S, outro: float = MIX_OUTRO_S, duck: bool = True,
) -> bytes:
    """Mix speech over music with ffmpeg; the music is set level_db relative to the measured voice."""
    speech_db, music_db = await asyncio.gather(
        asyncio.to_thread(_active_level_db, speech_wav), asyncio.to_thread(_active_level_db, music_wav)
    )
    rate, channels, pcm = _wav_info(speech_wav)
    with tempfile.TemporaryDirectory(prefix="sotto-mix-") as d:
        speech, music, out = Path(d, "speech.wav"), Path(d, "music.wav"), Path(d, "mix.wav")
        speech.write_bytes(speech_wav)
        music.write_bytes(music_wav)
        args = _mix_args(
            str(speech), str(music), str(out), len(pcm) / 2 / channels / rate, speech_db + level_db - music_db,
            intro, outro, duck,
        )
        try:
            proc = await asyncio.create_subprocess_exec(
                "ffmpeg", *args, stdout=asyncio.subprocess.DEVNULL, stderr=asyncio.subprocess.PIPE
            )
        except FileNotFoundError:
            raise ToolError("ffmpeg is needed to mix speech with music and was not found.")
        _, err = await proc.communicate()
        if proc.returncode != 0:
            raise ToolError(f"Mixing failed: {err.decode(errors='replace')[-300:]}")
        return out.read_bytes()


_MUSIC_TAGS = re.compile(r"^\s*(TrackType|VocalType|Genre|Instruments|Format)\s*:", re.I)


async def _music_generate(prompt: str, duration: float, seed: int) -> tuple[bytes, str]:
    """Ask the music engine for a track. Returns (WAV, engine label)."""
    # Stable Audio 3 takes optional "Key: Value" tags first; ask for an instrumental unless the prompt sets its own.
    body = {
        "prompt": prompt if _MUSIC_TAGS.match(prompt) else f"TrackType: Music, VocalType: Instrumental, {prompt}",
        "duration": duration,
        "seed": seed,
    }
    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(900, connect=5)) as client:
            r = await client.post(f"{MUSIC_URL}/v1/music/generate", json=body)
    except httpx.ConnectError:
        raise ToolError("The music engine is offline (start it with ./start-music.sh).")
    if r.status_code != 200:
        try:
            detail = r.json().get("detail", r.text)
        except (json.JSONDecodeError, AttributeError):
            detail = r.text
        raise ToolError(f"Music engine error {r.status_code}: {str(detail)[:300]}")
    device = "CPU" if r.headers.get("x-device") == "cpu" else "GPU"
    return r.content, f"Stable Audio 3 {r.headers.get('x-model', 'medium')} · {device}"


def _load_voices() -> list[dict]:
    voices = []
    if VOICES_DIR.exists():
        for d in VOICES_DIR.iterdir():
            meta = d / "meta.json"
            if meta.exists() and (d / "ref.wav").exists():
                try:
                    voices.append(json.loads(meta.read_text()))
                except json.JSONDecodeError:
                    pass
    return sorted(voices, key=lambda v: v.get("name", "").lower())


def _find_voice(voice: str) -> dict:
    voices = _load_voices()
    for v in voices:
        if v["id"] == voice:
            return v
    matches = [v for v in voices if v.get("name", "").lower() == voice.strip().lower()]
    if len(matches) == 1:
        return matches[0]
    if len(matches) > 1:
        raise ToolError(f"Several voices are named {voice!r}; pass the voice id instead.")
    raise ToolError(f"Voice {voice!r} not found. Use list_voices to see what's available.")


def _load_links() -> dict:
    try:
        return json.loads(LINKS_FILE.read_text())
    except (FileNotFoundError, json.JSONDecodeError):
        return {}


def _save_links(links: dict) -> None:
    LINKS_FILE.parent.mkdir(parents=True, exist_ok=True)
    now = time.time()
    links = {k: v for k, v in links.items() if v["expires"] > now}
    tmp = LINKS_FILE.with_suffix(".tmp")
    tmp.write_text(json.dumps(links))
    os.chmod(tmp, 0o600)
    tmp.replace(LINKS_FILE)


def _update_link(token: str, **fields) -> None:
    links = _load_links()
    if token in links:
        links[token].update(fields)
        _save_links(links)


def _get_link(token: str) -> dict | None:
    entry = _load_links().get(token)
    if not entry or entry["expires"] < time.time():
        return None
    return entry


def _urls(token: str) -> dict:
    return {
        "listen_url": f"{PUBLIC_URL}/listen/{token}",
        "stream_url": f"{PUBLIC_URL}/audio/{token}/stream",
        "wav_url": f"{PUBLIC_URL}/audio/{token}.wav",
    }


# ---------------------------------------------------------------- generation jobs


class Job:
    """One generation, started on first playback. Chunks are buffered so the client may disconnect
    (generation still finishes and is saved) and a second listener can attach mid-stream."""

    def __init__(self, token: str, spec: dict):
        self.token, self.spec = token, spec
        self.chunks: list[bytes] = []
        self.sample_rate = 24000
        self.done = False
        self.error: str | None = None
        self.cond = asyncio.Condition()
        self.started = asyncio.Event()  # first audio, or finished/failed

    async def push(self, chunk: bytes) -> None:
        async with self.cond:
            self.chunks.append(chunk)
            self.started.set()
            self.cond.notify_all()

    async def finish(self, error: str | None = None) -> None:
        async with self.cond:
            self.done, self.error = True, error
            self.started.set()
            self.cond.notify_all()

    async def iter(self):
        i = 0
        while True:
            async with self.cond:
                while i >= len(self.chunks) and not self.done:
                    await self.cond.wait()
                new, done = self.chunks[i:], self.done
                i += len(new)
            for chunk in new:
                yield chunk
            if done and i >= len(self.chunks):
                return


async def _engine_stream(job: Job):
    """Stream PCM from the engine, one generation at a time; retry while it's busy with the web UI."""
    spec = job.spec
    engine = _engine()
    cfg = spec["cfgScale"]
    # The official PyTorch server 500s on cfg > 1 for a plain clone (no instruction); the C++ port doesn't.
    if engine["mode"] in OFFICIAL_MODES and spec.get("voiceId") and not spec.get("instruction"):
        cfg = 1.0
    data = {"text": spec["text"], "cfg_scale": str(cfg), "seed": str(spec["seed"])}
    if spec.get("temperature") is not None:
        data["temperature"] = str(max(spec["temperature"], MIN_TEMPERATURE))
    if spec.get("instruction"):
        data["instruction"] = spec["instruction"]
    files = None
    if spec.get("voiceId"):
        data["ref_text"] = spec.get("refText", "")
        files = {"ref_audio": ("ref.wav", (VOICES_DIR / spec["voiceId"] / "ref.wav").read_bytes(), "audio/wav")}

    async with _engine_lock:
        deadline = time.monotonic() + ENGINE_BUSY_TIMEOUT_S
        async with httpx.AsyncClient(timeout=httpx.Timeout(600, connect=5)) as client:
            while True:
                try:
                    async with client.stream("POST", f"{engine['url']}/v1/audio/speech", data=data, files=files) as res:
                        if res.status_code == 409 and time.monotonic() < deadline:
                            await asyncio.sleep(0.5)
                            continue
                        if res.status_code != 200:
                            body = (await res.aread()).decode(errors="replace")
                            try:
                                body = json.loads(body).get("detail", body)
                            except (json.JSONDecodeError, AttributeError):
                                pass
                            raise ToolError(f"Engine error {res.status_code}: {str(body)[:300]}")
                        job.sample_rate = int(res.headers.get("x-sample-rate", "24000"))
                        async for chunk in res.aiter_bytes():
                            yield chunk
                        return
                except httpx.ConnectError:
                    raise ToolError("The Breeze TTS engine is offline (start it with ./start-engine.sh).")


_last_stamp = 0


def _timestamp() -> str:
    """UTC time to the millisecond, never the same twice, so that takes saved in quick succession keep their order."""
    global _last_stamp
    _last_stamp = max(time.time_ns() // 1_000_000, _last_stamp + 1)
    return datetime.fromtimestamp(_last_stamp / 1000, timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def _save_history(item: dict, wav: bytes) -> str:
    item = {"id": _new_id(), **{k: v for k, v in item.items() if v is not None}}
    item["createdAt"] = _timestamp()
    HISTORY_DIR.mkdir(parents=True, exist_ok=True)
    (HISTORY_DIR / f"{item['id']}.wav").write_bytes(wav)
    (HISTORY_DIR / f"{item['id']}.json").write_text(json.dumps(item, indent=2))
    return item["id"]


async def _push_wav(job: Job, wav: bytes) -> None:
    """Send a finished WAV to the player as mono PCM."""
    rate, channels, pcm = _wav_info(wav)
    job.sample_rate = rate
    mono = await asyncio.to_thread(_to_mono, pcm, channels)
    for i in range(0, len(mono), 1 << 16):
        await job.push(mono[i : i + (1 << 16)])


def _wav_seconds(wav: bytes) -> float:
    rate, channels, pcm = _wav_info(wav)
    return round(len(pcm) / 2 / channels / rate, 2)


async def _run_job(job: Job) -> None:
    t0 = time.perf_counter()
    spec = job.spec
    elapsed = lambda: round((time.perf_counter() - t0) * 1000)  # noqa: E731
    try:
        if spec["mode"] == "music":
            wav, label = await _music_generate(spec["text"], spec["duration"], spec["seed"])
            history_id = _save_history({
                "mode": "music", "text": spec["text"], "cfgScale": 0, "seed": spec["seed"],
                "duration": _wav_seconds(wav), "elapsedMs": elapsed(), "ttfaMs": 0, "engineLabel": label,
            }, wav)
            await _push_wav(job, wav)
        else:
            # With a backing track the speech is mixed before anything is played, so it is not streamed live.
            music, ttfa, held = spec.get("music"), 0.0, []
            async for chunk in _engine_stream(job):
                if not ttfa:
                    ttfa = time.perf_counter() - t0
                if music:
                    held.append(chunk)
                else:
                    await job.push(chunk)
            pcm = b"".join(held if music else job.chunks)
            pcm = pcm[: len(pcm) - len(pcm) % 2]
            if not pcm:
                raise ToolError("The engine returned no audio.")
            speech_wav = _pcm16_to_wav(pcm, job.sample_rate)
            history_id = _save_history({
                "mode": spec["mode"], "text": spec["text"], "instruction": spec.get("instruction"),
                "voiceId": spec.get("voiceId"), "voiceName": spec.get("voiceName"),
                "cfgScale": spec["cfgScale"], "seed": spec["seed"],
                "duration": _wav_seconds(speech_wav), "elapsedMs": elapsed(), "ttfaMs": round(ttfa * 1000),
            }, speech_wav)
            if music:
                history_id = await _add_music(history_id, speech_wav, spec["text"], spec, music, spec["seed"])
                await _push_wav(job, (HISTORY_DIR / f"{history_id}.wav").read_bytes())
        _update_link(job.token, status="done", history_id=history_id)
        await job.finish()
    except ToolError as e:
        await job.finish(str(e))
    except Exception as e:  # noqa: BLE001 - surface to the player, keep the server up
        print(f"[job {job.token[:8]}] failed: {e!r}", flush=True)
        await job.finish("Generation failed on the server.")
    finally:
        _jobs.pop(job.token, None)


def _job_for(token: str) -> tuple[dict | None, Job | None]:
    """Return (link entry, running job). Starts the generation if it hasn't run yet."""
    entry = _get_link(token)
    if not entry or entry.get("status") == "done":
        return entry, None
    job = _jobs.get(token)
    if job is None:
        job = _jobs[token] = Job(token, entry["spec"])
        asyncio.get_running_loop().create_task(_run_job(job))
    return entry, job


def _prepare(
    mode: str,
    text: str,
    instruction: str | None,
    cfg_scale: float,
    seed: int | None,
    voice: dict | None,
    temperature: float | None = None,
    music: str | None = None,
) -> dict:
    """Validate and register a generation; it runs when the player (or a link) first asks for audio."""
    text = (text or "").strip()
    if not text:
        raise ToolError("Text is required.")
    if len(text) > MAX_CHARS:
        raise ToolError(f"Text is limited to {MAX_CHARS} characters; split it into several calls.")
    instruction = (instruction or "").strip()[:500] or None
    cfg_scale = min(max(float(cfg_scale), 0.5), 8.0)
    # Explicit seed > the voice's pinned seed (set in the web app) > random.
    if seed is None and voice and voice.get("seed") is not None:
        seed = voice["seed"]
    seed = int(seed) if seed is not None else secrets.randbelow(2**31)
    temperature = min(max(float(DEFAULT_TEMPERATURE if temperature is None else temperature), 0.0), 2.0)
    music = (music or "").strip() or None
    if music and len(music) > MAX_MUSIC_PROMPT_CHARS:
        raise ToolError(f"The music description is limited to {MAX_MUSIC_PROMPT_CHARS} characters.")
    _check_rate_limit()

    spec = {"mode": mode, "text": text, "instruction": instruction, "cfgScale": cfg_scale, "seed": seed, "temperature": temperature}
    if voice:
        spec.update(voiceId=voice["id"], voiceName=voice.get("name"), refText=voice.get("refText", ""))
    if music:
        spec["music"] = music
    out = _register(spec)
    return {**out, "music": music} if music else out


def _register(spec: dict) -> dict:
    """Store a generation under a new link token and describe it for the player."""
    token = secrets.token_urlsafe(32)
    links = _load_links()
    links[token] = {"spec": spec, "status": "pending", "expires": time.time() + LINK_TTL_S}
    _save_links(links)
    return {
        **_urls(token),
        "voice": spec.get("voiceName"),
        "mode": spec["mode"],
        "text": spec["text"],
        "seed": spec["seed"],
        "filename": f"sotto-{(spec.get('voiceName') or spec['mode']).lower().replace(' ', '-')}-{spec['seed']}.wav",
        "note": "An audio player is shown to the user; audio generates and streams when they press play. "
        f"Links expire in {LINK_TTL_S // 3600}h.",
    }


def _prepare_music(prompt: str, duration: float, seed: int | None) -> dict:
    """Validate and register a music generation."""
    prompt = (prompt or "").strip()
    if not prompt:
        raise ToolError("A description of the music is required.")
    if len(prompt) > MAX_MUSIC_PROMPT_CHARS:
        raise ToolError(f"The music description is limited to {MAX_MUSIC_PROMPT_CHARS} characters.")
    duration = round(min(max(float(duration), MUSIC_MIN_S), MUSIC_MAX_S))
    seed = int(seed) if seed is not None else secrets.randbelow(2**31)
    _check_rate_limit()
    return {**_register({"mode": "music", "text": prompt, "duration": duration, "seed": seed}), "duration": duration}


# ---------------------------------------------------------------- tools


@mcp.resource(
    PLAYER_URI,
    name="Sotto player",
    description="Inline streaming audio player for speak / design_voice / generate_music results.",
    app=AppConfig(csp=ResourceCSP(connect_domains=[PUBLIC_URL], resource_domains=[PUBLIC_URL]), prefers_border=True),
)
def player() -> str:
    return PLAYER_HTML


@mcp.tool
def list_voices(query: str | None = None, category: str | None = None) -> list[dict]:
    """List voices in the Sotto library. Optionally filter by a search term (name, description, tags) or category."""
    out = []
    for v in _load_voices():
        hay = " ".join([v.get("name", ""), v.get("description", ""), " ".join(v.get("tags", []))]).lower()
        if query and query.lower() not in hay:
            continue
        if category and category.lower() != str(v.get("category", "")).lower():
            continue
        out.append({k: v.get(k) for k in ("id", "name", "description", "category", "tags", "language", "bookmarked", "seed")})
    return out


@mcp.tool(app=AppConfig(resource_uri=PLAYER_URI))
async def speak(
    text: str,
    voice: str | None = None,
    direction: str | None = None,
    cfg_scale: float = DEFAULT_CFG,
    seed: int | None = None,
    temperature: float = DEFAULT_TEMPERATURE,
    music: str | None = None,
    wait: bool = False,
) -> dict:
    """Speak text (English or Chinese, up to 2000 characters) with an inline streaming audio player.

    voice: a voice id or exact name from list_voices (omit for the server's default voice).
    direction: delivery note, e.g. "whispering, excited". Omitted = the default "Warm, friendly and relaxed,
      with a gentle smile in the voice."; pass "" for none.
    cfg_scale: 0.5-8, default 2; how strongly direction and inline vocal events like (laugh) are followed.
    seed: set for reproducible output; omitted = the voice's pinned seed if it has one, else random.
    temperature: 0-2, default 0 for steady, consistent delivery; the model's own default is 0.9.
    music: describe an instrumental backing track to put under the speech, e.g. "calm ambient music, soft
      electric piano and warm pads, 80 BPM". It plays for a few seconds before and after the voice and is
      lowered while the voice speaks. Needs the music engine; with it the audio starts after the whole
      clip is ready instead of streaming as it generates.
    wait: false (default) returns at once with a player and generates when the user presses play; true
      generates now and returns the take `id`, for use with mix, save_voice, transcribe and export.
    """
    v = _find_voice(voice) if voice else (_find_voice(DEFAULT_VOICE) if DEFAULT_VOICE else None)
    out = _prepare("tts", text, DEFAULT_DIRECTION if direction is None else direction, cfg_scale, seed, v, temperature, music)
    return await _finish_now(out) if wait else out


@mcp.tool(app=AppConfig(resource_uri=PLAYER_URI))
async def generate_music(prompt: str, duration: float = 30, seed: int | None = None, wait: bool = False) -> dict:
    """Generate an instrumental music track from a description, with an inline audio player.

    prompt: genre, instruments, mood and tempo, e.g. "jazz trio, brushed drums, upright bass and mellow
      Rhodes piano, smoky and relaxed, 72 BPM". Describe what should be there; the model does not sing words.
    duration: seconds, 5-380, default 30. When the music engine has fallen back to its CPU model the limit is 120.
    seed: set for reproducible output; omitted = random.
    wait: true generates now and returns the track `id`, to pass to mix as music_id.
    """
    out = _prepare_music(prompt, duration, seed)
    return await _finish_now(out) if wait else out


@mcp.tool(app=AppConfig(resource_uri=PLAYER_URI))
async def design_voice(
    description: str, text: str, seed: int | None = None, cfg_scale: float = DEFAULT_CFG,
    temperature: float = DEFAULT_TEMPERATURE, wait: bool = False,
) -> dict:
    """Speak `text` in a brand-new voice described in words, e.g. "a warm, gravelly old sailor, slow and amused".

    Shows an inline streaming player. Re-run with a different seed for another take.
    cfg_scale: 0.5-8, default 2; raise toward 4 to follow the description more closely.
    temperature: 0-2, default 0; the model's own default is 0.9.
    wait: true generates now and returns the take `id`; pass it to save_voice to keep the voice in the library.
      A 6-12 second `text` makes the best reference.
    """
    if not description.strip():
        raise ToolError("A voice description is required.")
    out = _prepare("design", text, description, cfg_scale, seed, None, temperature)
    return await _finish_now(out) if wait else out


def _gpu() -> dict | None:
    """GPU name and memory from nvidia-smi, or None when it isn't available."""
    try:
        out = subprocess.run(
            ["nvidia-smi", "--query-gpu=name,memory.used,memory.total", "--format=csv,noheader,nounits"],
            capture_output=True, text=True, timeout=3, check=True,
        ).stdout.strip().splitlines()[0]
        name, used, total = (p.strip() for p in out.split(","))
        return {"name": name, "usedMiB": int(used), "totalMiB": int(total)}
    except (OSError, subprocess.SubprocessError, ValueError, IndexError):
        return None


@mcp.tool
async def engine_status() -> dict:
    """Check whether the Breeze TTS engine and the music engine are up, and how much GPU memory is in use."""
    engine = _engine()
    out: dict = {
        "engine": {"url": engine["url"], "mode": engine["mode"] or None},
        "models": _models(),
        "gpu": await asyncio.to_thread(_gpu),
    }
    async with httpx.AsyncClient(timeout=3) as client:
        try:
            m = (await client.get(f"{MUSIC_URL}/health")).json()
            out["music"] = {
                "status": "ok", "loaded": m.get("loaded"), "model": m.get("model"), "device": m.get("device"),
                "problem": m.get("problem"), "max_duration": m.get("max_duration"),
            }
        except (httpx.HTTPError, ValueError):
            out["music"] = {"status": "offline"}
        try:
            r = await client.get(f"{engine['url']}/health")
            return {"status": "ok" if r.is_success else "loading", "detail": r.json() if r.is_success else None, **out}
        except httpx.HTTPError:
            return {"status": "offline", **out}


# ---------------------------------------------------------------- tools that finish before they return
#
# The player tools above return at once and generate on Play. The tools below (and the player
# tools with wait=True) generate first and return a take id, so a client can chain steps:
# design a voice, save it, render a script, check the transcript, mix in music, export.

SPEECH_MODES = {"tts", "design", "clone-preview", "compare", "script", "script-line"}
MAX_SCRIPT_LINES = 60
MAX_SCRIPT_CHARS = 12000
VOICE_REF_MIN_S, VOICE_REF_MAX_S = 2, 30
EXPORTS_DIR = DATA_DIR / "exports"
WHISPER_PYTHON = os.environ.get("BB_WHISPER_PYTHON", "python3")
TRANSCRIBE_SCRIPT = HERE.parent / "scripts" / "transcribe.py"
# Same list as the web app (web/src/lib/types.ts).
VOICE_CATEGORIES = [
    "Conversational", "Narration", "Characters", "Social", "Education", "Ads & Promo", "Entertainment",
    "ASMR Female", "Old Male Narration", "Stoic Narration", "Office Politics", "Kids Animation", "Grandpa",
    "Meditative News",
]
_EVENT_TAGS = re.compile(r"\([^)]*\)|\[[^\]]*\]")


def _spoken_text(text: str) -> str:
    """Text without inline vocal events such as (laugh)."""
    return re.sub(r"\s+", " ", _EVENT_TAGS.sub("", text)).strip()


def _load_take(take_id: str) -> tuple[dict, Path]:
    if not isinstance(take_id, str) or not ID_RE.match(take_id):
        raise ToolError(f"Take {take_id!r} not found. Use list_takes to see what exists.")
    wav = HISTORY_DIR / f"{take_id}.wav"
    try:
        item = json.loads((HISTORY_DIR / f"{take_id}.json").read_text())
    except (OSError, json.JSONDecodeError):
        raise ToolError(f"Take {take_id!r} not found. Use list_takes to see what exists.")
    if not wav.exists():
        raise ToolError(f"The audio of take {take_id!r} is missing.")
    return item, wav


def _summary(item: dict) -> dict:
    out = {
        "id": item["id"],
        "kind": item.get("mode"),
        "text": item.get("text"),
        "voice": item.get("voiceName"),
        "direction": item.get("instruction"),
        "music": (item.get("mix") or {}).get("musicPrompt"),
        "duration_s": item.get("duration"),
        "seed": item.get("seed"),
        "created_at": item.get("createdAt"),
    }
    if LOCAL_MODE:  # the client is on this machine, so it can read the file directly
        out["file"] = str(HISTORY_DIR / f"{item['id']}.wav")
    return {k: v for k, v in out.items() if v is not None}


def _finished(item: dict) -> dict:
    """Describe a finished take, with fresh listen and download links."""
    token = secrets.token_urlsafe(32)
    spec = {"mode": item["mode"], "text": item["text"], "voiceName": item.get("voiceName"), "seed": item.get("seed", 0)}
    links = _load_links()
    links[token] = {"spec": spec, "status": "done", "history_id": item["id"], "expires": time.time() + LINK_TTL_S}
    _save_links(links)
    urls = _urls(token)
    return {**_summary(item), "mode": item["mode"], **urls}


def _item(history_id: str) -> dict:
    return json.loads((HISTORY_DIR / f"{history_id}.json").read_text())


async def _finish_now(result: dict) -> dict:
    """Run the generation a player tool registered, instead of waiting for Play."""
    token = result["listen_url"].rsplit("/", 1)[1]
    job = _jobs[token] = Job(token, _get_link(token)["spec"])
    await _run_job(job)
    if job.error:
        raise ToolError(job.error)
    item = _item(_get_link(token)["history_id"])
    return {**result, **_summary(item), "note": "Generated. Pass `id` to mix, save_voice, transcribe or export."}


async def _speech_wav(spec: dict) -> tuple[bytes, int]:
    """Render one piece of speech to the end. Returns (WAV, ms to first audio)."""
    job, chunks, t0, ttfa = Job("", spec), [], time.perf_counter(), 0.0
    async for chunk in _engine_stream(job):
        if not ttfa:
            ttfa = time.perf_counter() - t0
        chunks.append(chunk)
    pcm = b"".join(chunks)
    pcm = pcm[: len(pcm) - len(pcm) % 2]
    if not pcm:
        raise ToolError("The engine returned no audio.")
    return _pcm16_to_wav(pcm, job.sample_rate), round(ttfa * 1000)


async def _add_music(speech_id: str, speech_wav: bytes, text: str, voice: dict, music: str, seed: int) -> str:
    """Generate a backing track for a finished piece of speech and mix them. Returns the mix's id."""
    length = math.ceil(min(max(MIX_INTRO_S + _wav_seconds(speech_wav) + MIX_OUTRO_S, 10), BACKING_MAX_S))
    t0 = time.perf_counter()
    music_wav, label = await _music_generate(music, length, seed)
    music_id = _save_history({
        "mode": "music", "text": music, "cfgScale": 0, "seed": seed, "duration": _wav_seconds(music_wav),
        "elapsedMs": round((time.perf_counter() - t0) * 1000), "ttfaMs": 0, "engineLabel": label,
    }, music_wav)
    return await _save_mix(speech_id, speech_wav, text, voice, music_id, music_wav, music, seed)


async def _save_mix(
    speech_id: str, speech_wav: bytes, text: str, voice: dict, music_id: str, music_wav: bytes, music: str, seed: int,
    level_db: float = MIX_LEVEL_DB, intro: float = MIX_INTRO_S, outro: float = MIX_OUTRO_S, duck: bool = True,
) -> str:
    t0 = time.perf_counter()
    mixed = await _mix(speech_wav, music_wav, level_db, intro, outro, duck)
    return _save_history({
        "mode": "mix", "text": text, "voiceId": voice.get("voiceId"), "voiceName": voice.get("voiceName"),
        "cfgScale": 0, "seed": seed, "duration": _wav_seconds(mixed),
        "elapsedMs": round((time.perf_counter() - t0) * 1000), "ttfaMs": 0, "engineLabel": "Voice + music",
        "mix": {"speechId": speech_id, "musicId": music_id, "musicPrompt": music, "levelDb": level_db,
                "duck": duck, "intro": intro, "outro": outro},
    }, mixed)


@mcp.tool(app=AppConfig(resource_uri=PLAYER_URI))
async def render_script(lines: list[dict], music: str | None = None, gap_s: float = 0.35, seed: int | None = None) -> dict:
    """Render a script with one or more speakers into a single finished audio file.

    lines: in order, each {"text": "...", "voice": "<id or exact name from list_voices>", "direction": "..."}.
      voice and direction are optional. To keep a line from an earlier render and redo only the others,
      pass {"take": "<line id>"} in its place; the ids are in the `lines` this tool returns.
    music: describe an instrumental backing track to put under the whole script (needs the music engine).
    gap_s: silence between lines, 0-3 seconds, default 0.35.
    seed: used for every line whose voice has no pinned seed; omitted = random per line.
    Returns the finished take (`id`, links) and one entry per line with its own id, start time and length.
    """
    if not isinstance(lines, list) or not lines:
        raise ToolError("A script needs at least one line.")
    if len(lines) > MAX_SCRIPT_LINES:
        raise ToolError(f"A script is limited to {MAX_SCRIPT_LINES} lines; split it into several calls.")
    gap_s = min(max(float(gap_s), 0.0), 3.0)
    music = (music or "").strip() or None
    if music and len(music) > MAX_MUSIC_PROMPT_CHARS:
        raise ToolError(f"The music description is limited to {MAX_MUSIC_PROMPT_CHARS} characters.")

    # Check everything before rendering anything.
    plan: list[dict] = []
    for n, line in enumerate(lines, 1):
        if not isinstance(line, dict):
            raise ToolError(f"Line {n} must be an object with `text` or `take`.")
        if line.get("take"):
            item, path = _load_take(line["take"])
            if item.get("mode") not in SPEECH_MODES or item.get("mode") == "script":
                raise ToolError(f"Line {n}: take {line['take']!r} is not a single spoken line.")
            plan.append({"item": item, "wav": path.read_bytes()})
            continue
        text = str(line.get("text") or "").strip()
        if not text:
            raise ToolError(f"Line {n} has no text.")
        if len(text) > MAX_CHARS:
            raise ToolError(f"Line {n} is over {MAX_CHARS} characters; split it into shorter lines.")
        voice = _find_voice(line["voice"]) if line.get("voice") else (_find_voice(DEFAULT_VOICE) if DEFAULT_VOICE else None)
        direction = line.get("direction")
        direction = (DEFAULT_DIRECTION if direction is None else str(direction)).strip()[:500] or None
        line_seed = line.get("seed", voice.get("seed") if voice else None)
        line_seed = int(line_seed if line_seed is not None else seed if seed is not None else secrets.randbelow(2**31))
        spec = {"mode": "script-line", "text": text, "instruction": direction, "cfgScale": DEFAULT_CFG, "seed": line_seed,
                "temperature": DEFAULT_TEMPERATURE}
        if voice:
            spec.update(voiceId=voice["id"], voiceName=voice.get("name"), refText=voice.get("refText", ""))
        plan.append({"spec": spec})
    if sum(len(p["spec"]["text"]) for p in plan if "spec" in p) > MAX_SCRIPT_CHARS:
        raise ToolError(f"A script is limited to {MAX_SCRIPT_CHARS} characters in total; split it into several calls.")
    _check_rate_limit(max(1, sum("spec" in p for p in plan)))

    t0 = time.perf_counter()
    for p in plan:
        if "spec" in p:
            spec, t1 = p["spec"], time.perf_counter()
            p["wav"], ttfa = await _speech_wav(spec)
            line_id = _save_history({
                "mode": "script-line", "text": spec["text"], "instruction": spec["instruction"],
                "voiceId": spec.get("voiceId"), "voiceName": spec.get("voiceName"), "cfgScale": spec["cfgScale"],
                "seed": spec["seed"], "duration": _wav_seconds(p["wav"]),
                "elapsedMs": round((time.perf_counter() - t1) * 1000), "ttfaMs": ttfa,
            }, p["wav"])
            p["item"] = _item(line_id)

    rates = {_wav_info(p["wav"])[:2] for p in plan}
    if len(rates) != 1 or next(iter(rates))[1] != 1:
        raise ToolError("The lines do not share one audio format, so they cannot be joined. Re-render the reused takes.")
    rate = next(iter(rates))[0]
    silence = b"\0\0" * round(gap_s * rate)
    pcm, out_lines, at = [], [], 0.0
    for n, p in enumerate(plan):
        if n:
            pcm.append(silence)
            at += len(silence) / 2 / rate
        body = _wav_info(p["wav"])[2]
        pcm.append(body)
        out_lines.append({
            "line": n + 1, "id": p["item"]["id"], "voice": p["item"].get("voiceName"), "text": p["item"]["text"],
            "start_s": round(at, 2), "duration_s": round(len(body) / 2 / rate, 2), "reused": "spec" not in p,
        })
        at += len(body) / 2 / rate
    speech_wav = _pcm16_to_wav(b"".join(pcm), rate)
    text = "\n".join(f"{line['voice'] or 'Voice'}: {line['text']}" for line in out_lines)
    voices = sorted({line["voice"] for line in out_lines if line["voice"]})
    voice = {"voiceName": ", ".join(voices) or None}
    script_seed = int(seed if seed is not None else plan[0]["item"].get("seed", 0))
    final_id = _save_history({
        "mode": "script", "text": text, "voiceName": voice["voiceName"], "cfgScale": DEFAULT_CFG, "seed": script_seed,
        "duration": _wav_seconds(speech_wav), "elapsedMs": round((time.perf_counter() - t0) * 1000), "ttfaMs": 0,
        "script": {"gap": gap_s, "lines": [{k: line[k] for k in ("id", "start_s", "duration_s")} for line in out_lines]},
    }, speech_wav)
    if music:
        final_id = await _add_music(final_id, speech_wav, text, voice, music, script_seed)
    return {**_finished(_item(final_id)), "lines": out_lines}


@mcp.tool(app=AppConfig(resource_uri=PLAYER_URI))
async def mix(
    speech_id: str, music_id: str, level_db: float = MIX_LEVEL_DB, intro_s: float = MIX_INTRO_S,
    outro_s: float = MIX_OUTRO_S, duck: bool = True,
) -> dict:
    """Put an existing spoken take over an existing music track and return the finished mix.

    speech_id: a spoken take or a rendered script. music_id: a track from generate_music.
    level_db: music level under the voice, relative to the voice, -40 to 0, default -18.
    intro_s / outro_s: seconds of music before and after the voice, 0-30, defaults 3 and 4.
    duck: play the music louder before and after the voice than under it (default true).
    The track repeats if it is shorter than the speech. Needs ffmpeg.
    """
    speech, speech_path = _load_take(speech_id)
    track, track_path = _load_take(music_id)
    if speech.get("mode") not in SPEECH_MODES:
        raise ToolError(f"Take {speech_id!r} is not speech. Pass a spoken take or a rendered script as speech_id.")
    if track.get("mode") != "music":
        raise ToolError(f"Take {music_id!r} is not a music track. Create one with generate_music(wait=true).")
    mix_id = await _save_mix(
        speech["id"], speech_path.read_bytes(), speech["text"], speech, track["id"], track_path.read_bytes(),
        track["text"], int(track.get("seed", 0)), min(max(float(level_db), -40.0), 0.0),
        min(max(float(intro_s), 0.0), 30.0), min(max(float(outro_s), 0.0), 30.0), bool(duck),
    )
    return _finished(_item(mix_id))


@mcp.tool
def list_takes(kind: str | None = None, query: str | None = None, limit: int = 20) -> list[dict]:
    """List saved takes, newest first.

    kind: "speech" (spoken takes), "script", "music", "mix", or omit for everything.
    query: only takes whose text, voice or direction contains this.
    limit: 1-100, default 20.
    """
    wanted = {"speech": SPEECH_MODES - {"script"}, "script": {"script"}, "music": {"music"}, "mix": {"mix"}}.get(kind or "")
    if kind and wanted is None:
        raise ToolError('kind must be "speech", "script", "music" or "mix".')
    items = []
    for meta in HISTORY_DIR.glob("*.json") if HISTORY_DIR.exists() else []:
        try:
            item = json.loads(meta.read_text())
        except (OSError, json.JSONDecodeError):
            continue
        if wanted and item.get("mode") not in wanted:
            continue
        hay = " ".join(str(item.get(k) or "") for k in ("text", "voiceName", "instruction")).lower()
        if query and query.lower() not in hay:
            continue
        items.append(item)
    items.sort(key=lambda i: i.get("createdAt", ""), reverse=True)
    out = []
    for item in items[: min(max(int(limit), 1), 100)]:
        s = _summary(item)
        if len(s.get("text") or "") > 200:
            s["text"] = s["text"][:200] + "…"
        out.append(s)
    return out


@mcp.tool
def get_take(take_id: str) -> dict:
    """Details of one take, with fresh links to listen to it and download it."""
    item, _ = _load_take(take_id)
    out = _finished(item)
    for key in ("mix", "script"):
        if item.get(key):
            out[key] = item[key]
    return out


@mcp.tool
def delete_take(take_id: str) -> dict:
    """Delete one take (its audio and record) from history. Library voices are not affected."""
    item, wav = _load_take(take_id)
    wav.unlink(missing_ok=True)
    (HISTORY_DIR / f"{item['id']}.json").unlink(missing_ok=True)
    for export in EXPORTS_DIR.glob(f"{item['id']}.*") if EXPORTS_DIR.exists() else []:
        export.unlink(missing_ok=True)
    return {"deleted": item["id"]}


def _new_voice(name: str, description: str, category: str, tags: list[str] | None, wav: bytes, **fields) -> dict:
    name = (name or "").strip()
    if not name:
        raise ToolError("A name is required.")
    if any(v.get("name", "").lower() == name.lower() for v in _load_voices()):
        raise ToolError(f"A voice named {name!r} already exists; pick another name.")
    seconds = _wav_seconds(wav)
    if seconds < VOICE_REF_MIN_S:
        raise ToolError(f"The reference needs at least {VOICE_REF_MIN_S} seconds of speech; this one has {seconds:.1f}.")
    category = next((c for c in VOICE_CATEGORIES if c.lower() == (category or "").strip().lower()), None)
    if category is None:
        raise ToolError("category must be one of: " + ", ".join(VOICE_CATEGORIES))
    voice = {
        "id": _new_id(), "name": name[:60], "description": (description or "").strip()[:300], "category": category,
        "tags": [str(t).strip() for t in (tags or []) if str(t).strip()][:8], "language": "en", "duration": seconds,
        "createdAt": _timestamp(),
        **{k: v for k, v in fields.items() if v is not None},
    }
    d = VOICES_DIR / voice["id"]
    d.mkdir(parents=True)
    (d / "ref.wav").write_bytes(wav)
    (d / "meta.json").write_text(json.dumps(voice, indent=2))
    return {k: voice.get(k) for k in ("id", "name", "description", "category", "tags", "duration", "seed")}


@mcp.tool
def save_voice(
    take_id: str, name: str, description: str = "", category: str = "Conversational", tags: list[str] | None = None
) -> dict:
    """Save the voice of a spoken take to the library, so speak and render_script can reuse it by name.

    take_id: a single spoken take of 2-30 seconds, usually from design_voice(wait=true). 6-12 seconds works best.
    category: one of the library categories (see list_voices), default "Conversational".
    The take's seed is pinned to the voice so it sounds the same each time.
    """
    item, path = _load_take(take_id)
    if item.get("mode") not in SPEECH_MODES - {"script"}:
        raise ToolError("Only a single spoken take can be saved as a voice.")
    if float(item.get("duration", 0)) > VOICE_REF_MAX_S:
        raise ToolError(f"The take is over {VOICE_REF_MAX_S} seconds; use a shorter one as the reference.")
    ref_text = _spoken_text(item.get("text", ""))
    if not ref_text:
        raise ToolError("The take has no spoken words to use as a reference transcript.")
    return _new_voice(
        name, description, category, tags, path.read_bytes(), source="design", refText=ref_text,
        designPrompt=item.get("instruction"), seed=item.get("seed"),
    )


async def _ffmpeg(*args: str) -> None:
    try:
        proc = await asyncio.create_subprocess_exec(
            "ffmpeg", "-hide_banner", "-loglevel", "error", "-y", *args,
            stdout=asyncio.subprocess.DEVNULL, stderr=asyncio.subprocess.PIPE,
        )
    except FileNotFoundError:
        raise ToolError("ffmpeg is needed for this and was not found.")
    _, err = await proc.communicate()
    if proc.returncode != 0:
        raise ToolError(f"ffmpeg failed: {err.decode(errors='replace')[-300:]}")


async def _whisper(path: Path) -> dict:
    """Transcribe a clip with scripts/transcribe.py (faster-whisper, CPU)."""
    try:
        proc = await asyncio.create_subprocess_exec(
            WHISPER_PYTHON, "-I", str(TRANSCRIBE_SCRIPT), str(path),
            stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE,
        )
        out, err = await asyncio.wait_for(proc.communicate(), 300)
    except (FileNotFoundError, asyncio.TimeoutError) as e:
        raise ToolError(f"Transcription could not run ({type(e).__name__}). Set BB_WHISPER_PYTHON to a Python with faster-whisper.")
    if proc.returncode != 0:
        raise ToolError(
            "Transcription failed. Set BB_WHISPER_PYTHON to a Python with faster-whisper installed. "
            + err.decode(errors="replace").strip().splitlines()[-1][:200]
        )
    return json.loads(out.decode().strip().splitlines()[-1])


_UNITS = "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split()
_TENS = {w: n for n, w in zip(range(20, 100, 10), "twenty thirty forty fifty sixty seventy eighty ninety".split())}
_NUMBER_WORDS = {**{w: n for n, w in enumerate(_UNITS)}, **_TENS}


def _words(text: str) -> list[str]:
    """Words for comparison. A transcriber writes "9%" and "$4.2 billion" where a script says
    "nine percent" and "4.2 billion dollars", so both are brought to one form first."""
    t = _spoken_text(text).lower().replace("%", " percent ")
    t = re.sub(r"[$]\s*(\d[\d.,]*)(\s*(?:hundred|thousand|million|billion|trillion))?", r"\1\2 dollars", t)
    t = re.sub(r"(?<=\d),(?=\d{3})", "", t)  # 1,200 -> 1200
    t = re.sub(r"(?<=\d)\.(?=\d)", "point", t)  # keep decimals as one word
    out: list[str] = []
    for w in re.sub(r"[^\w\s']", " ", t).split():
        n = _NUMBER_WORDS.get(w)
        if n is None:
            out.append(w)
        elif 0 < n < 10 and out and out[-1].isdigit() and int(out[-1]) in _TENS.values():
            out[-1] = str(int(out[-1]) + n)  # "thirty five" -> 35
        else:
            out.append(str(n))
    return out


def _word_error_rate(expected: str, heard: str) -> float:
    """Word-level edit distance divided by the number of expected words."""
    a, b = _words(expected), _words(heard)
    if not a:
        return 0.0 if not b else 1.0
    row = list(range(len(b) + 1))
    for i, wa in enumerate(a, 1):
        prev, row[0] = row[0], i
        for j, wb in enumerate(b, 1):
            prev, row[j] = row[j], min(row[j] + 1, row[j - 1] + 1, prev + (wa != wb))
    return round(row[-1] / len(a), 3)


@mcp.tool
async def transcribe(take_id: str) -> dict:
    """Listen back to a spoken take: what was actually said, and how far it is from the script.

    Returns the transcript (`heard`), the text that was asked for (`expected`) and `word_error_rate`
    (0 = every word matched). Use it to catch misread names or numbers, then re-render that line.
    Runs Whisper on the CPU and takes a few seconds. Not for music.
    """
    item, path = _load_take(take_id)
    if item.get("mode") == "music":
        raise ToolError("A music track has no words to transcribe.")
    expected = item.get("text", "")
    if item.get("mode") in ("script",) or (item.get("mode") == "mix" and "\n" in expected):
        expected = " ".join(line.split(": ", 1)[-1] for line in expected.splitlines())
    result = await _whisper(path)
    heard = str(result.get("text", "")).strip()
    return {
        "id": item["id"], "heard": heard, "expected": _spoken_text(expected),
        "word_error_rate": _word_error_rate(expected, heard), "language": result.get("language"),
    }


@mcp.tool
async def export(take_id: str, format: str = "mp3", loudness_lufs: float | None = -16) -> dict:
    """Export a take as an MP3 or WAV at a standard loudness, ready for a video or podcast editor.

    format: "mp3" (192 kbps, default) or "wav".
    loudness_lufs: integrated loudness target, -30 to -8, default -16 (podcast level); null leaves the level alone.
    Needs ffmpeg.
    """
    item, path = _load_take(take_id)
    format = (format or "").lower().lstrip(".")
    if format not in ("mp3", "wav"):
        raise ToolError('format must be "mp3" or "wav".')
    rate = _wav_info(path.read_bytes()[:44])[0]
    filters = []
    if loudness_lufs is not None:
        loudness_lufs = min(max(float(loudness_lufs), -30.0), -8.0)
        filters = ["-af", f"loudnorm=I={loudness_lufs}:TP=-1.5:LRA=11"]
    EXPORTS_DIR.mkdir(parents=True, exist_ok=True)
    out = EXPORTS_DIR / f"{item['id']}.{format}"
    codec = ["-codec:a", "libmp3lame", "-b:a", "192k"] if format == "mp3" else ["-sample_fmt", "s16"]
    await _ffmpeg("-i", str(path), *filters, "-ar", str(rate), *codec, str(out))
    token = secrets.token_urlsafe(32)
    links = _load_links()
    links[token] = {"status": "done", "history_id": item["id"], "export": out.name, "expires": time.time() + LINK_TTL_S}
    _save_links(links)
    result = {
        "id": item["id"], "format": format, "loudness_lufs": loudness_lufs, "size_bytes": out.stat().st_size,
        "duration_s": item.get("duration"), "url": f"{PUBLIC_URL}/export/{token}/{out.name}",
    }
    if LOCAL_MODE:
        result["file"] = str(out)
    return result


@mcp.tool
async def clone_voice(
    audio_path: str, name: str, i_have_the_right_to_use_this_voice: bool, transcript: str | None = None,
    description: str = "", category: str = "Conversational", tags: list[str] | None = None,
) -> dict:
    """Create a library voice from a recording on this machine. Only available when the server runs in local mode.

    audio_path: a file with 5-20 seconds of clean speech from one speaker (wav, mp3, m4a...). Longer files are cut to 20 s.
    i_have_the_right_to_use_this_voice: must be true. Only clone your own voice or one you have permission to use;
      ask the user to confirm this before calling.
    transcript: the exact words spoken in the clip. Omitted = transcribed with Whisper.
    Needs ffmpeg.
    """
    if not LOCAL_MODE:
        raise ToolError("Voice cloning over MCP is only available in local mode. Use the Voice Cloning page of the web studio.")
    if i_have_the_right_to_use_this_voice is not True:
        raise ToolError("Confirm with the user that they have the right to clone this voice, then pass true.")
    src = Path(audio_path).expanduser()
    if not src.is_file():
        raise ToolError(f"No file at {audio_path!r}.")
    if src.stat().st_size > 100 * 1024 * 1024:
        raise ToolError("The file is over 100 MB; cut out a short clip of clean speech first.")
    with tempfile.TemporaryDirectory(prefix="sotto-clone-") as d:
        ref = Path(d, "ref.wav")
        # Same clean-up as the web app: trim silence at both ends, level it, 24 kHz mono, at most 20 s.
        await _ffmpeg(
            "-i", str(src), "-af",
            "silenceremove=start_periods=1:start_threshold=-45dB:start_silence=0.1,"
            "areverse,silenceremove=start_periods=1:start_threshold=-45dB:start_silence=0.2,areverse,"
            "loudnorm=I=-18:TP=-2:LRA=11",
            "-t", "20", "-ac", "1", "-ar", "24000", "-sample_fmt", "s16", "-bitexact", str(ref),
        )
        transcript = (transcript or "").strip() or str((await _whisper(ref)).get("text", "")).strip()
        if not transcript:
            raise ToolError("No speech was recognised in the clip; pass the transcript yourself.")
        return {**_new_voice(name, description, category, tags, ref.read_bytes(), source="clone", refText=transcript),
                "transcript": transcript}


def _models() -> list[dict]:
    try:
        engines = json.loads(ENGINES_FILE.read_text())
    except (OSError, json.JSONDecodeError):
        return []
    chosen = _default_engine_id()
    default = next((e.get("id") for e in engines if e.get("id") == chosen), engines[0].get("id") if engines else None)
    return [{"id": e.get("id"), "label": e.get("label"), "detail": e.get("detail"), "default": e.get("id") == default} for e in engines]


@mcp.tool
def set_speech_model(model: str) -> dict:
    """Choose the speech model used from now on, by id (engine_status lists them under `models`).

    The web studio follows the same choice. This selects among models that are listed; it does not start one.
    """
    if os.environ.get("BREEZE_URL"):
        raise ToolError("The speech engine is fixed by BREEZE_URL on this server, so it cannot be switched here.")
    models = _models()
    if model not in [m["id"] for m in models]:
        raise ToolError(f"Unknown model {model!r}. Available: " + ", ".join(str(m["id"]) for m in models))
    path = DATA_DIR / "settings.json"
    try:
        settings = json.loads(path.read_text())
    except (OSError, json.JSONDecodeError):
        settings = {}
    settings["defaultEngine"] = model
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(settings, indent=2))
    return {"model": model, "models": _models()}


# ---------------------------------------------------------------- routes (the 256-bit token in the path is the credential)

_NO_STORE = {"Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer"}


def _history_wav(entry: dict) -> Path | None:
    hid = entry.get("history_id", "")
    path = HISTORY_DIR / f"{hid}.wav"
    return path if ID_RE.match(hid) and path.exists() else None


@mcp.custom_route("/audio/{token}/stream", methods=["GET"])
async def audio_stream(request: Request) -> Response:
    """Raw little-endian PCM16 mono; sample rate in X-Sample-Rate."""
    entry, job = _job_for(request.path_params["token"])
    if entry is None:
        return JSONResponse({"error": "Link not found or expired."}, status_code=404, headers=CORS)
    if job is None:  # already generated: replay the saved clip
        path = _history_wav(entry)
        if not path:
            return JSONResponse({"error": "Audio no longer available."}, status_code=404, headers=CORS)
        rate, channels, pcm = _wav_info(path.read_bytes())
        pcm = await asyncio.to_thread(_to_mono, pcm, channels)
        return Response(pcm, media_type="application/octet-stream", headers={**_NO_STORE, **CORS, "X-Sample-Rate": str(rate)})
    await job.started.wait()
    if job.error and not job.chunks:
        return JSONResponse({"error": job.error}, status_code=503, headers=CORS)
    return StreamingResponse(
        job.iter(), media_type="application/octet-stream", headers={**_NO_STORE, **CORS, "X-Sample-Rate": str(job.sample_rate)}
    )


@mcp.custom_route("/audio/{file}", methods=["GET"])
async def audio_wav(request: Request) -> Response:
    """Finished WAV (generates it first if nobody has pressed play yet)."""
    token = request.path_params["file"].removesuffix(".wav")
    entry, job = _job_for(token)
    if job is not None:
        async with job.cond:
            await job.cond.wait_for(lambda: job.done)
        if job.error:
            return JSONResponse({"error": job.error}, status_code=503, headers=CORS)
        entry = _get_link(token)
    path = _history_wav(entry) if entry else None
    if not path:
        return JSONResponse({"error": "Link not found or expired."}, status_code=404, headers=CORS)
    spec = (entry or {}).get("spec", {})
    name = f"sotto-{(spec.get('voiceName') or spec.get('mode') or 'audio').lower().replace(' ', '-')}-{spec.get('seed', '')}.wav"
    return FileResponse(path, media_type="audio/wav", filename=name, content_disposition_type="attachment", headers={**_NO_STORE, **CORS})


@mcp.custom_route("/export/{token}/{file}", methods=["GET"])
async def export_file(request: Request) -> Response:
    """A file made by the export tool."""
    entry = _get_link(request.path_params["token"])
    name = (entry or {}).get("export", "")
    path = EXPORTS_DIR / name
    if not entry or not re.fullmatch(r"[A-Za-z0-9_-]{6,64}\.(mp3|wav)", name) or not path.is_file():
        return JSONResponse({"error": "Link not found or expired."}, status_code=404, headers=CORS)
    media = "audio/mpeg" if name.endswith(".mp3") else "audio/wav"
    return FileResponse(path, media_type=media, filename=f"sotto-{name}", content_disposition_type="attachment", headers={**_NO_STORE, **CORS})


@mcp.custom_route("/listen/{token}", methods=["GET"])
async def listen(request: Request) -> Response:
    """Standalone player page, for clients that don't render MCP Apps."""
    token = request.path_params["token"]
    entry = _get_link(token)
    if not entry or "spec" not in entry:
        return HTMLResponse("<h1>Link not found or expired</h1>", status_code=404)
    spec = entry["spec"]
    cfg = {**_urls(token), "voice": spec.get("voiceName"), "mode": spec["mode"], "text": spec["text"]}
    boot = "<script>window.__BB__=" + json.dumps(cfg).replace("<", "\\u003c") + ";</script>"
    html = PLAYER_HTML.replace("<script>", boot + "<script>", 1)
    return HTMLResponse(html, headers={**_NO_STORE, "Content-Security-Policy": "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'"})


@mcp.custom_route("/healthz", methods=["GET"])
async def healthz(request: Request) -> Response:
    # The web app's Settings page reads this to show how to connect.
    return JSONResponse({"ok": True, "mode": "local" if LOCAL_MODE else "remote", "url": f"{PUBLIC_URL}/mcp"})


if __name__ == "__main__":
    mcp.run(transport="http", host=HOST, port=PORT, path="/mcp")
