"""Sotto: Breeze TTS 2 as an MCP server (Streamable HTTP).

Two modes, chosen by the config:
  local   no GITHUB_CLIENT_ID set: no sign-in, loopback only. For MCP clients on the same machine.
  remote  GitHub OAuth with an allow-list of logins, behind a public HTTPS URL (e.g. for claude.ai connectors).

speak/design_voice return at once with an MCP Apps player (ui://sotto/player.html);
the audio is generated and streamed when the user presses play, via short-lived,
unguessable links served by this process, then saved into ../data/history.

Config comes from mcp/.env (see .env.example); every setting can also be a real environment variable.
"""

from __future__ import annotations

import asyncio
import json
import os
import re
import secrets
import struct
import subprocess
import time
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


def _engine() -> dict:
    """The default engine: BREEZE_URL if set, else the first entry of ../engines.json (shared with the web app,
    re-read on every call so switching engines needs no restart), else the official port."""
    if os.environ.get("BREEZE_URL"):
        return {"url": os.environ["BREEZE_URL"].rstrip("/"), "mode": os.environ.get("BREEZE_MODE", "")}
    try:
        engines = json.loads(ENGINES_FILE.read_text())
        if engines:
            return {"url": engines[0]["url"].rstrip("/"), "mode": engines[0].get("mode", "")}
    except (OSError, json.JSONDecodeError, KeyError, TypeError):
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
        "Both return immediately with an audio player shown to the user; audio is generated and streamed when "
        "the user presses play. If the client shows no player, give the user the listen_url."
    ),
    auth=auth,
)

# ---------------------------------------------------------------- helpers

_engine_lock = asyncio.Lock()
_recent: dict[str, list[float]] = {}
_jobs: dict[str, "Job"] = {}
CORS = {"Access-Control-Allow-Origin": "*", "Access-Control-Expose-Headers": "X-Sample-Rate"}


def _check_rate_limit() -> None:
    tok = None if LOCAL_MODE else get_access_token()
    who = str((tok.claims or {}).get("login") if tok else "local")
    now = time.time()
    window = [t for t in _recent.get(who, []) if now - t < 3600]
    if len(window) >= RATE_LIMIT_PER_HOUR:
        raise ToolError(f"Rate limit reached ({RATE_LIMIT_PER_HOUR} generations/hour). Try again later.")
    window.append(now)
    _recent[who] = window


def _new_id() -> str:
    return secrets.token_urlsafe(9)[:12]


def _pcm16_to_wav(pcm: bytes, sample_rate: int) -> bytes:
    header = b"RIFF" + struct.pack("<I", 36 + len(pcm)) + b"WAVE"
    header += b"fmt " + struct.pack("<IHHIIHH", 16, 1, 1, sample_rate, sample_rate * 2, 2, 16)
    header += b"data" + struct.pack("<I", len(pcm))
    return header + pcm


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


async def _run_job(job: Job) -> None:
    t0 = time.perf_counter()
    ttfa = 0.0
    try:
        async for chunk in _engine_stream(job):
            if not ttfa:
                ttfa = time.perf_counter() - t0
            await job.push(chunk)
        pcm = b"".join(job.chunks)
        pcm = pcm[: len(pcm) - len(pcm) % 2]
        if not pcm:
            raise ToolError("The engine returned no audio.")
        spec = job.spec
        item = {
            "id": _new_id(),
            "mode": spec["mode"],
            "text": spec["text"],
            "instruction": spec.get("instruction"),
            "voiceId": spec.get("voiceId"),
            "voiceName": spec.get("voiceName"),
            "cfgScale": spec["cfgScale"],
            "seed": spec["seed"],
            "duration": round(len(pcm) / 2 / job.sample_rate, 2),
            "elapsedMs": round((time.perf_counter() - t0) * 1000),
            "ttfaMs": round(ttfa * 1000),
            "createdAt": datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z"),
        }
        item = {k: v for k, v in item.items() if v is not None}
        HISTORY_DIR.mkdir(parents=True, exist_ok=True)
        (HISTORY_DIR / f"{item['id']}.wav").write_bytes(_pcm16_to_wav(pcm, job.sample_rate))
        (HISTORY_DIR / f"{item['id']}.json").write_text(json.dumps(item, indent=2))
        _update_link(job.token, status="done", history_id=item["id"])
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
    _check_rate_limit()

    spec = {"mode": mode, "text": text, "instruction": instruction, "cfgScale": cfg_scale, "seed": seed, "temperature": temperature}
    if voice:
        spec.update(voiceId=voice["id"], voiceName=voice.get("name"), refText=voice.get("refText", ""))
    token = secrets.token_urlsafe(32)
    links = _load_links()
    links[token] = {"spec": spec, "status": "pending", "expires": time.time() + LINK_TTL_S}
    _save_links(links)

    return {
        **_urls(token),
        "voice": spec.get("voiceName"),
        "mode": mode,
        "text": text,
        "seed": seed,
        "filename": f"sotto-{(spec.get('voiceName') or mode).lower().replace(' ', '-')}-{seed}.wav",
        "note": "An audio player is shown to the user; audio generates and streams when they press play. "
        f"Links expire in {LINK_TTL_S // 3600}h.",
    }


# ---------------------------------------------------------------- tools


@mcp.resource(
    PLAYER_URI,
    name="Sotto player",
    description="Inline streaming audio player for speak / design_voice results.",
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
def speak(
    text: str,
    voice: str | None = None,
    direction: str | None = None,
    cfg_scale: float = DEFAULT_CFG,
    seed: int | None = None,
    temperature: float = DEFAULT_TEMPERATURE,
) -> dict:
    """Speak text (English or Chinese, up to 2000 characters) with an inline streaming audio player.

    voice: a voice id or exact name from list_voices (omit for the server's default voice).
    direction: delivery note, e.g. "whispering, excited". Omitted = the default "Warm, friendly and relaxed,
      with a gentle smile in the voice."; pass "" for none.
    cfg_scale: 0.5-8, default 2; how strongly direction and inline vocal events like (laugh) are followed.
    seed: set for reproducible output; omitted = the voice's pinned seed if it has one, else random.
    temperature: 0-2, default 0 for steady, consistent delivery; the model's own default is 0.9.
    """
    v = _find_voice(voice) if voice else (_find_voice(DEFAULT_VOICE) if DEFAULT_VOICE else None)
    return _prepare("tts", text, DEFAULT_DIRECTION if direction is None else direction, cfg_scale, seed, v, temperature)


@mcp.tool(app=AppConfig(resource_uri=PLAYER_URI))
def design_voice(
    description: str, text: str, seed: int | None = None, cfg_scale: float = DEFAULT_CFG, temperature: float = DEFAULT_TEMPERATURE
) -> dict:
    """Speak `text` in a brand-new voice described in words, e.g. "a warm, gravelly old sailor, slow and amused".

    Shows an inline streaming player. Re-run with a different seed for another take.
    cfg_scale: 0.5-8, default 2; raise toward 4 to follow the description more closely.
    temperature: 0-2, default 0; the model's own default is 0.9.
    """
    if not description.strip():
        raise ToolError("A voice description is required.")
    return _prepare("design", text, description, cfg_scale, seed, None, temperature)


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
    """Check whether the Breeze TTS engine is up, and how much GPU memory is in use."""
    engine = _engine()
    out: dict = {"engine": {"url": engine["url"], "mode": engine["mode"] or None}, "gpu": await asyncio.to_thread(_gpu)}
    try:
        async with httpx.AsyncClient(timeout=3) as client:
            r = await client.get(f"{engine['url']}/health")
        return {"status": "ok" if r.is_success else "loading", "detail": r.json() if r.is_success else None, **out}
    except httpx.HTTPError:
        return {"status": "offline", **out}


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
        wav = path.read_bytes()
        rate = struct.unpack("<I", wav[24:28])[0]
        return Response(wav[44:], media_type="application/octet-stream", headers={**_NO_STORE, **CORS, "X-Sample-Rate": str(rate)})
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
    return JSONResponse({"ok": True})


if __name__ == "__main__":
    mcp.run(transport="http", host=HOST, port=PORT, path="/mcp")
