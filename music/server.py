"""Sotto music engine: instrumental backing tracks from Stable Audio 3.

A small HTTP server around the `stable_audio_3` package. Run it with the Python of a
Stable Audio 3 install (see ../start-music.sh); the web studio talks to it over HTTP.

The model is not loaded at startup. The first request loads it, and it is unloaded
again after a few idle minutes, so the GPU memory goes back to the voice engines.

Which model is loaded (BB_MUSIC_MODEL):
  auto         `medium` on the GPU when enough memory is free, otherwise `small-music`
               on the CPU (default)
  medium       GPU only; a request fails with a clear message when memory is short
  small-music  CPU, no GPU needed

    GET  /health              status, loaded model, free GPU memory
    POST /v1/music/generate   {"prompt", "duration", "seed"} -> audio/wav (44.1 kHz stereo)
    POST /unload              free the model now
"""
from __future__ import annotations

import asyncio
import gc
import os
import random
import struct
import subprocess
import time
from contextlib import asynccontextmanager
from dataclasses import dataclass
from typing import Callable, Protocol

from fastapi import FastAPI, HTTPException
from fastapi.responses import Response
from pydantic import BaseModel

HOST = os.environ.get("BB_MUSIC_HOST", "127.0.0.1")
PORT = int(os.environ.get("BB_MUSIC_PORT", "7880"))
MODEL = os.environ.get("BB_MUSIC_MODEL", "auto").strip().lower()
IDLE_UNLOAD_S = float(os.environ.get("BB_MUSIC_IDLE_UNLOAD_S", "300"))
# Free GPU memory `medium` needs before it is loaded (weights plus one generation).
MEDIUM_MIN_FREE_MIB = int(os.environ.get("BB_MUSIC_MEDIUM_MIN_FREE_MIB", "10000"))

MAX_PROMPT_CHARS = 1000
MIN_DURATION_S = 5.0
# Upstream limits: medium 380 s, small-music 120 s.
MAX_DURATION_S = {"medium": 380.0, "small-music": 120.0}
MODELS = tuple(MAX_DURATION_S)

if MODEL not in ("auto", *MODELS):
    raise SystemExit(f"BB_MUSIC_MODEL must be auto, medium or small-music (got '{MODEL}').")


class Engine(Protocol):
    def generate(self, prompt: str, duration: float, seed: int) -> tuple[bytes, int, int]:
        """Return (16-bit little-endian PCM, sample rate, channels)."""

    def close(self) -> None: ...


class Unavailable(Exception):
    """The model cannot be loaded right now (not enough memory, missing weights)."""


def gpu_free_mib() -> int | None:
    """Free memory on the first GPU in MiB, or None when there is no NVIDIA GPU."""
    try:
        out = subprocess.run(
            ["nvidia-smi", "--query-gpu=memory.free", "--format=csv,noheader,nounits"],
            capture_output=True, text=True, timeout=5, check=True,
        ).stdout
        return int(out.strip().splitlines()[0])
    except Exception:
        return None


def pcm16_to_wav(pcm: bytes, sample_rate: int, channels: int) -> bytes:
    block = channels * 2
    return (
        b"RIFF" + struct.pack("<I", 36 + len(pcm)) + b"WAVEfmt "
        + struct.pack("<IHHIIHH", 16, 1, channels, sample_rate, sample_rate * block, block, 16)
        + b"data" + struct.pack("<I", len(pcm)) + pcm
    )


class StableAudioEngine:
    """The real engine. torch and stable_audio_3 are imported only when a model is loaded."""

    def __init__(self, name: str, device: str):
        from stable_audio_3 import StableAudioModel

        self.model = StableAudioModel.from_pretrained(name, device=device, model_half=device == "cuda")
        self.sample_rate = int(getattr(self.model.model, "sample_rate", 44100))

    def generate(self, prompt: str, duration: float, seed: int) -> tuple[bytes, int, int]:
        import torch

        with torch.inference_mode():
            audio = self.model.generate(prompt=prompt, duration=float(duration), seed=int(seed))
        audio = audio[0] if audio.dim() == 3 else audio  # [channels, samples]
        audio = audio.float().clamp(-1, 1)
        pcm = (audio.t().contiguous() * 32767.0).round().to(torch.int16).cpu().numpy().tobytes()
        return pcm, self.sample_rate, int(audio.shape[0])

    def close(self) -> None:
        import torch

        self.model = None
        gc.collect()
        if torch.cuda.is_available():
            torch.cuda.empty_cache()


@dataclass
class Loaded:
    name: str
    device: str
    engine: Engine
    load_ms: int


class ModelManager:
    """Chooses, loads and unloads the model. One generation at a time."""

    def __init__(
        self,
        configured: str = MODEL,
        loader: Callable[[str, str], Engine] = StableAudioEngine,
        free_mib: Callable[[], int | None] = gpu_free_mib,
        medium_min_free_mib: int = MEDIUM_MIN_FREE_MIB,
        idle_unload_s: float = IDLE_UNLOAD_S,
        clock: Callable[[], float] = time.monotonic,
    ):
        self.configured = configured
        self.loader = loader
        self.free_mib = free_mib
        self.medium_min_free_mib = medium_min_free_mib
        self.idle_unload_s = idle_unload_s
        self.clock = clock
        self.loaded: Loaded | None = None
        self.last_used = clock()
        self.busy = False

    def choose(self) -> tuple[str, str]:
        """Pick (model, device) for the next load from the setting and the free GPU memory."""
        free = self.free_mib()
        fits = free is not None and free >= self.medium_min_free_mib
        if self.configured == "small-music":
            return "small-music", "cpu"
        if self.configured == "medium":
            if free is None:
                raise Unavailable("The medium model needs an NVIDIA GPU. Set BB_MUSIC_MODEL=small-music to run on the CPU.")
            if not fits:
                raise Unavailable(
                    f"The medium model needs about {self.medium_min_free_mib / 1024:.1f} GB of free GPU memory "
                    f"and {free / 1024:.1f} GB is free. Stop another engine, or set BB_MUSIC_MODEL=auto "
                    "to fall back to the small model on the CPU."
                )
            return "medium", "cuda"
        return ("medium", "cuda") if fits else ("small-music", "cpu")

    def ensure(self) -> Loaded:
        if self.loaded:
            return self.loaded
        name, device = self.choose()
        t0 = time.perf_counter()
        try:
            engine = self.loader(name, device)
        except Unavailable:
            raise
        except Exception as e:
            raise Unavailable(f"Could not load the {name} model: {type(e).__name__}: {e}") from e
        self.loaded = Loaded(name, device, engine, round((time.perf_counter() - t0) * 1000))
        return self.loaded

    def unload(self) -> bool:
        if not self.loaded or self.busy:
            return False
        self.loaded.engine.close()
        self.loaded = None
        return True

    def unload_if_idle(self) -> bool:
        if self.idle_unload_s <= 0 or self.clock() - self.last_used < self.idle_unload_s:
            return False
        return self.unload()

    def generate(self, prompt: str, duration: float, seed: int) -> dict:
        self.busy = True
        try:
            was_loaded = self.loaded is not None
            loaded = self.ensure()
            limit = MAX_DURATION_S[loaded.name]
            if duration > limit:
                raise ValueError(f"The {loaded.name} model is limited to {limit:.0f} seconds per track.")
            t0 = time.perf_counter()
            pcm, sample_rate, channels = loaded.engine.generate(prompt, duration, seed)
            return {
                "wav": pcm16_to_wav(pcm, sample_rate, channels),
                "model": loaded.name,
                "device": loaded.device,
                "gen_ms": round((time.perf_counter() - t0) * 1000),
                "load_ms": 0 if was_loaded else loaded.load_ms,
            }
        finally:
            self.busy = False
            self.last_used = self.clock()


class GenerateBody(BaseModel):
    prompt: str
    duration: float = 30
    seed: int | None = None


def create_app(manager: ModelManager | None = None) -> FastAPI:
    manager = manager or ModelManager()
    lock = asyncio.Lock()

    async def reaper():
        while True:
            await asyncio.sleep(15)
            if not lock.locked():
                await asyncio.to_thread(manager.unload_if_idle)

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        task = asyncio.create_task(reaper())
        try:
            yield
        finally:
            task.cancel()
            manager.unload()

    app = FastAPI(title="Sotto music engine", lifespan=lifespan)
    app.state.manager = manager

    @app.get("/health")
    async def health():
        loaded = manager.loaded
        free = await asyncio.to_thread(manager.free_mib)
        try:
            next_model, next_device = (loaded.name, loaded.device) if loaded else manager.choose()
            problem = None
        except Unavailable as e:
            next_model = next_device = None
            problem = str(e)
        return {
            "status": "ok",
            "configured": manager.configured,
            "loaded": bool(loaded),
            "busy": lock.locked(),
            # The model the next request will use.
            "model": next_model,
            "device": next_device,
            "problem": problem,
            "gpu_free_mib": free,
            "max_duration": MAX_DURATION_S.get(next_model or "", 0),
            "idle_unload_s": manager.idle_unload_s,
        }

    @app.post("/v1/music/generate")
    async def generate(body: GenerateBody):
        prompt = body.prompt.strip()
        if not prompt:
            raise HTTPException(422, "A prompt is required.")
        if len(prompt) > MAX_PROMPT_CHARS:
            raise HTTPException(422, f"The prompt is limited to {MAX_PROMPT_CHARS} characters.")
        if not MIN_DURATION_S <= body.duration <= max(MAX_DURATION_S.values()):
            raise HTTPException(422, f"Duration must be between {MIN_DURATION_S:.0f} and {max(MAX_DURATION_S.values()):.0f} seconds.")
        seed = body.seed if body.seed is not None else random.randrange(2**31)
        async with lock:
            try:
                out = await asyncio.to_thread(manager.generate, prompt, body.duration, seed)
            except Unavailable as e:
                raise HTTPException(503, str(e))
            except ValueError as e:
                raise HTTPException(422, str(e))
            except Exception as e:
                raise HTTPException(500, f"{type(e).__name__}: {e}")
        return Response(
            out["wav"],
            media_type="audio/wav",
            headers={
                "x-seed": str(seed),
                "x-model": out["model"],
                "x-device": out["device"],
                "x-gen-ms": str(out["gen_ms"]),
                "x-load-ms": str(out["load_ms"]),
            },
        )

    @app.post("/unload")
    async def unload():
        async with lock:
            return {"unloaded": await asyncio.to_thread(manager.unload)}

    return app


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(create_app(), host=HOST, port=PORT, log_level="info")
