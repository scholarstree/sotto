# Sotto

A local voice studio and MCP server for Breeze TTS 2. Design a voice from a text description, clone one from a short sample, direct the delivery in plain language, and call all of it from an MCP client. It runs on a single consumer GPU and nothing leaves the machine.

![Sotto home page](docs/screenshots/home-light.png)

## Features

### Text to Speech

Pick a library voice, add a direction such as "measured and confident", and drop vocal events like `(laugh)` or `(sigh)` into the script. Audio streams while it generates, and long scripts are split into chunks automatically.

![Text to Speech](docs/screenshots/tts-dark.png)

### Voice Design

Describe a voice in words, generate a few takes with different seeds, and save the one you like as a reusable library voice. No reference audio is needed.

![Voice Design](docs/screenshots/design-dark.png)

### Voice Library

Designed and cloned voices with categories, tags, search and bookmarks. A voice can pin a seed so it sounds the same every time.

![Voice Library](docs/screenshots/library-dark.png)

### Engine Compare

Render the same line, voice and seed on every running engine and listen side by side. Each column shows time to first audio, render time and real-time factor. Blind mode hides the engine names until you pick a favourite.

![Engine Compare](docs/screenshots/compare-dark.png)

### Voice Cloning

Upload or record a short sample. It is normalised with ffmpeg and transcribed with Whisper, then saved as a reference voice.

![Voice Cloning](docs/screenshots/clone-light.png)

## MCP server

`mcp/server.py` exposes the studio to MCP clients over Streamable HTTP.

| Tool | Description |
|---|---|
| `speak` | Speak text in a library voice, with an optional direction |
| `design_voice` | Create a new voice from a description |
| `list_voices` | Search the voice library by name, tag or category |
| `engine_status` | Report which engines are up and how much GPU memory is in use |

`speak` and `design_voice` return an inline audio player (an MCP Apps resource). Audio is generated when the listener presses Play and is streamed as raw PCM, so playback starts before the render finishes. Clients that do not show the player get a link to a standalone listening page instead.

Remote access uses GitHub OAuth with an allow-list of logins, plus a per-hour rate limit.

## How it fits together

```
MCP client ──► mcp/server.py ──┐
                               ├──► engine HTTP API ──► Breeze TTS 2 on the GPU
Browser ────► web/ (Next.js) ──┘
```

| Path | Contents |
|---|---|
| `web/` | Next.js + shadcn/ui app. API routes in `web/src/app/api/*` proxy the engine and store voices and history on disk. |
| `mcp/` | FastMCP server and the streaming player page. |
| `engines.json` | The engines the app and the MCP server talk to. The first entry is the default. |
| `scripts/` | Batch voice design, engine benchmarks, vocal-event scoring and Whisper transcription. |
| `docs/` | [Prompting guide](docs/PROMPTING.md) and [HTTP API reference](docs/API.md). |

## Engine modes

Every mode serves the same HTTP API, so the app and the MCP server work with any of them.

| Mode | Engine | VRAM | Time to first audio |
|---|---|---|---|
| `fast` | Official PyTorch, all CUDA graphs | ~19.5 GB | ~0.1 s |
| `lite` | Official PyTorch, decode-loop graphs only | ~9.3 GB | ~0.1 s |
| `eager` | Official PyTorch, no graphs | ~8 GB | slower than real time |
| `q8` | C++ port, GGUF 8-bit, Vulkan | ~4.0 GB | 0.3–1 s |
| `q4` | C++ port, GGUF 4-bit, Vulkan | ~3.0 GB | 0.3–0.8 s |

Measured on an RTX 3090 with `scripts/bench-engine.mjs`.

## Setup

Requirements: an NVIDIA GPU (4 GB of VRAM is enough for `q8`), Node 20+, Python 3.11+ and ffmpeg.

1. **Model and engine.** These are not included in the repo.
   - PyTorch modes: put the Breeze TTS 2 weights in `models/breeze-tts-2/` and clone the upstream inference code into `breeze-tts/`.
   - `q8` / `q4`: put the GGUF files in `models/breeze-gguf/` and the C++ server in `engines/breeze-cpp/`.

2. **Web studio.**

   ```bash
   cd web
   npm install
   cp .env.example .env.local
   ```

3. **MCP server** (optional).

   ```bash
   cd mcp
   python3 -m venv .venv
   .venv/bin/pip install -r requirements.txt
   cp .env.example .env   # public URL, GitHub OAuth app, allowed logins
   ```

4. **Clone transcripts** (optional). Install `faster-whisper` and point `BB_WHISPER_PYTHON` in `web/.env.local` at that Python.

## Run

```bash
MODE=q8 ./start-engine.sh             # engine API on 127.0.0.1:7860
./start-ui.sh                         # studio on http://localhost:3210
./start-mcp.sh                        # MCP server on 127.0.0.1:48765
./start-compare.sh engines.all.json   # several engines at once, for Engine Compare
```

The web API has no authentication, so keep port 3210 on localhost or a private network.

## Licence and responsible use

Breeze TTS 2 weights and outputs are licensed for research and non-commercial use only. Only clone voices you have the right to use. The voices in the screenshots are synthetic, created with Voice Design.
