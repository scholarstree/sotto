"""Tests for the music engine's model choice, loading and HTTP behaviour.

They use a fake engine, so they need neither torch nor a GPU.
"""
import struct
import sys
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import server  # noqa: E402


class FakeEngine:
    def __init__(self, name, device):
        self.name, self.device, self.closed, self.calls = name, device, False, []

    def generate(self, prompt, duration, seed):
        self.calls.append((prompt, duration, seed))
        frames = int(duration * 100)
        return struct.pack("<hh", 1000, -1000) * frames, 100, 2

    def close(self):
        self.closed = True


class Rig:
    """A manager with a fake engine, a settable free-memory figure and a settable clock."""

    def __init__(self, configured="auto", free=20000, **kw):
        self.free, self.now, self.engines = free, 0.0, []
        self.manager = server.ModelManager(
            configured=configured, loader=self.load, free_mib=lambda: self.free,
            medium_min_free_mib=10000, clock=lambda: self.now, **kw,
        )

    def load(self, name, device):
        self.engines.append(FakeEngine(name, device))
        return self.engines[-1]


def test_auto_uses_medium_on_gpu_when_memory_is_free():
    assert Rig(free=20000).manager.choose() == ("medium", "cuda")


def test_auto_falls_back_to_small_on_cpu_when_memory_is_short():
    assert Rig(free=4000).manager.choose() == ("small-music", "cpu")


def test_auto_falls_back_to_small_on_cpu_without_a_gpu():
    assert Rig(free=None).manager.choose() == ("small-music", "cpu")


def test_small_setting_never_uses_the_gpu():
    assert Rig(configured="small-music", free=24000).manager.choose() == ("small-music", "cpu")


def test_medium_setting_reports_needed_and_free_memory():
    with pytest.raises(server.Unavailable) as e:
        Rig(configured="medium", free=3072).manager.choose()
    assert "9.8 GB" in str(e.value) and "3.0 GB" in str(e.value)


def test_medium_setting_needs_a_gpu():
    with pytest.raises(server.Unavailable, match="NVIDIA GPU"):
        Rig(configured="medium", free=None).manager.choose()


def test_model_loads_on_first_request_and_is_reused():
    rig = Rig()
    assert rig.manager.loaded is None
    rig.manager.generate("piano", 10, 1)
    rig.manager.generate("piano", 10, 2)
    assert len(rig.engines) == 1 and len(rig.engines[0].calls) == 2


def test_loaded_model_is_kept_when_memory_later_runs_short():
    rig = Rig(free=20000)
    rig.manager.generate("piano", 10, 1)
    rig.free = 500
    assert rig.manager.generate("piano", 10, 2)["model"] == "medium"


def test_idle_model_is_unloaded_and_reloaded_on_demand():
    rig = Rig(idle_unload_s=300)
    rig.manager.generate("piano", 10, 1)
    rig.now = 299
    assert rig.manager.unload_if_idle() is False
    rig.now = 301
    assert rig.manager.unload_if_idle() is True
    assert rig.engines[0].closed and rig.manager.loaded is None
    rig.manager.generate("piano", 10, 2)
    assert len(rig.engines) == 2


def test_idle_unload_can_be_turned_off():
    rig = Rig(idle_unload_s=0)
    rig.manager.generate("piano", 10, 1)
    rig.now = 10_000
    assert rig.manager.unload_if_idle() is False


def test_busy_model_is_not_unloaded():
    rig = Rig()
    rig.manager.generate("piano", 10, 1)
    rig.manager.busy = True
    assert rig.manager.unload() is False


def test_small_model_rejects_tracks_over_its_limit():
    rig = Rig(free=None)
    with pytest.raises(ValueError, match="120 seconds"):
        rig.manager.generate("piano", 200, 1)


def test_load_failure_becomes_unavailable():
    def broken(name, device):
        raise RuntimeError("weights missing")

    manager = server.ModelManager(loader=broken, free_mib=lambda: 20000)
    with pytest.raises(server.Unavailable, match="weights missing"):
        manager.generate("piano", 10, 1)
    assert manager.busy is False


def test_wav_header_matches_the_audio():
    wav = server.pcm16_to_wav(b"\0" * 400, 44100, 2)
    assert wav[:4] == b"RIFF" and wav[8:12] == b"WAVE" and len(wav) == 444
    channels, rate = struct.unpack("<HI", wav[22:28])
    assert (channels, rate) == (2, 44100)
    assert struct.unpack("<I", wav[40:44])[0] == 400


@pytest.fixture
def client():
    rig = Rig()
    with TestClient(server.create_app(rig.manager)) as c:
        c.rig = rig
        yield c


def test_health_reports_the_model_before_it_is_loaded(client):
    body = client.get("/health").json()
    assert body["loaded"] is False and body["model"] == "medium" and body["device"] == "cuda"
    assert body["max_duration"] == 380


def test_health_reports_why_no_model_can_load():
    rig = Rig(configured="medium", free=1000)
    with TestClient(server.create_app(rig.manager)) as c:
        body = c.get("/health").json()
    assert body["model"] is None and "free GPU memory" in body["problem"]


def test_generate_returns_wav_with_seed_and_model_headers(client):
    r = client.post("/v1/music/generate", json={"prompt": "soft piano", "duration": 10, "seed": 42})
    assert r.status_code == 200 and r.headers["content-type"] == "audio/wav"
    assert r.headers["x-seed"] == "42" and r.headers["x-model"] == "medium" and r.headers["x-device"] == "cuda"
    assert len(r.content) == 44 + 10 * 100 * 4
    assert client.rig.engines[0].calls == [("soft piano", 10.0, 42)]


def test_generate_picks_a_seed_when_none_is_given(client):
    r = client.post("/v1/music/generate", json={"prompt": "soft piano", "duration": 10})
    assert int(r.headers["x-seed"]) == client.rig.engines[0].calls[0][2]


@pytest.mark.parametrize("body", [
    {"prompt": "   ", "duration": 10},
    {"prompt": "x" * 1001, "duration": 10},
    {"prompt": "piano", "duration": 2},
    {"prompt": "piano", "duration": 1000},
])
def test_generate_rejects_bad_input_without_loading_the_model(client, body):
    assert client.post("/v1/music/generate", json=body).status_code == 422
    assert client.rig.engines == []


def test_generate_returns_503_when_memory_is_short():
    rig = Rig(configured="medium", free=2000)
    with TestClient(server.create_app(rig.manager)) as c:
        r = c.post("/v1/music/generate", json={"prompt": "piano", "duration": 10})
    assert r.status_code == 503 and "free GPU memory" in r.json()["detail"]


def test_unload_endpoint_frees_the_model(client):
    client.post("/v1/music/generate", json={"prompt": "piano", "duration": 10})
    assert client.post("/unload").json() == {"unloaded": True}
    assert client.rig.engines[0].closed
    assert client.get("/health").json()["loaded"] is False
