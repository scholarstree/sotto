# Sotto

[![tests](https://github.com/scholarstree/sotto/actions/workflows/test.yml/badge.svg)](https://github.com/scholarstree/sotto/actions/workflows/test.yml)

A local voice studio and MCP server for [Breeze TTS 2](https://huggingface.co/BreezeBlue/Breeze-TTS-2). Design a voice from a text description, clone one from a short sample, direct the delivery in plain language, add a generated backing track, and let an MCP client such as Claude do all of it through tools, from a script to a finished MP3. It runs on a single consumer GPU and nothing leaves the machine.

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

### Settings and model comparison

Settings is where you pick the speech model the studio and the MCP server use by default, from the engines listed in `engines.json`. It also shows which Stable Audio model the music engine will use, whether the MCP server is running, and the command to connect Claude to it.

![Settings](docs/screenshots/settings-dark.png)

With more than one speech model running, Settings links to a comparison page: it renders the same line, voice and seed on every running model, to listen side by side. Each column shows time to first audio, render time and real-time factor. Blind mode hides the model names until you pick a favourite.

![Compare speech models](docs/screenshots/benchmark-dark.png)

### Voice Cloning

Upload or record a short sample. It is normalised with ffmpeg and transcribed with Whisper, then saved as a reference voice.

![Voice Cloning](docs/screenshots/clone-light.png)

### Instrumental Music

Describe an instrumental track and generate it with [Stable Audio 3](https://github.com/Stability-AI/stable-audio-3), then mix it under a spoken take as a backing track. The mix sets the music a chosen number of decibels below the measured level of the voice, plays it louder before and after the voice, and repeats the track if the take is longer.

![Instrumental Music](docs/screenshots/music-dark.png)

The music engine is a separate, optional server (`music/server.py`). It is built to share one GPU with the voice engines:

- The model loads on the first request and unloads after five idle minutes, which returns its memory to the voice engines.
- In the default `auto` mode it loads the `medium` model on the GPU when about 10 GB is free, and otherwise the `small-music` model on the CPU.
- With `BB_MUSIC_MODEL=medium` a request that does not fit fails with a message giving the memory needed and the memory free, instead of running out of memory mid-generation.

On an RTX 3090 with the `q8` voice engine also loaded, `medium` took about 20 s to load and about 2 s to generate a two-minute track, and total GPU memory peaked at 14.1 GB (about 9.7 GB for music). After the idle unload the total fell back to 4.8 GB. The `small-music` CPU path has not been run on this machine.

## MCP server

`mcp/server.py` exposes the studio to MCP clients over Streamable HTTP. The tools are built so that a model such as Claude can produce finished audio by itself, in several steps, and check its own work.

| Tool | Description |
|---|---|
| **Create** | |
| `speak` | Speak text in a library voice, with an optional direction and an optional backing track |
| `design_voice` | Speak text in a new voice described in words |
| `generate_music` | Generate an instrumental track from a description |
| `render_script` | Render a script with several speakers into one file, with optional music. Lines from an earlier render can be reused, so one bad line can be redone alone |
| `mix` | Put an existing spoken take over an existing music track, with level, intro, outro and ducking |
| **Voices** | |
| `list_voices` | Search the voice library by name, tag or category |
| `save_voice` | Save the voice of a take to the library, for reuse by name |
| `clone_voice` | Create a library voice from a recording on the same machine (local mode only, and it requires a statement that the caller has the right to use the voice) |
| **Review and deliver** | |
| `transcribe` | Listen back to a take with Whisper: what was said, the text that was asked for, and the word error rate between them |
| `export` | Convert a take to MP3 or WAV at a standard loudness (default -16 LUFS) |
| `list_takes`, `get_take`, `delete_take` | Browse, inspect and delete saved takes. Library voices cannot be deleted over MCP |
| **Engines** | |
| `engine_status` | Report the speech and music engines, the listed speech models and GPU memory in use |
| `set_speech_model` | Choose the default speech model from those in `engines.json` |

### Two ways to call the create tools

`speak`, `design_voice` and `generate_music` take a `wait` argument.

- **`wait=false` (default), for a person listening.** The tool returns at once with an inline audio player (an MCP Apps resource). Audio is generated when the listener presses Play and is streamed as raw PCM, so speech starts playing before the render finishes. Clients that do not show the player get a link to a standalone listening page.
- **`wait=true`, for chaining.** The tool generates first and returns a take `id`, its length and links. In local mode it also returns the file path. The id is what `mix`, `save_voice`, `transcribe` and `export` take as input. `render_script` and `mix` always work this way.

An example of what a client can do without help:

1. `design_voice(wait=true)` to create a narrator, then `save_voice` to keep it.
2. `render_script` with that voice and a second one, plus a music description.
3. `transcribe` each line. If a figure or a name was misread, call `render_script` again with the good lines passed as `{"take": "<id>"}` and only the bad line as new text.
4. `export` the result as an MP3.

The transcript comparison treats "nine percent" and "9%", or "4.2 billion dollars" and "$4.2 billion", as the same words, since a transcriber writes figures its own way.

Passing `music` to `speak` or `render_script` (a description such as "calm ambient music, soft electric piano, 80 BPM") generates a backing track and mixes the speech over it. The music tools need the music engine, and `mix`, `export` and `clone_voice` need ffmpeg. `transcribe` needs a Python with `faster-whisper`, set with `BB_WHISPER_PYTHON`.

### Local mode

With no configuration the server listens on `127.0.0.1:48765` with no sign-in, for MCP clients on the same machine. It refuses to start in this mode on any non-loopback address.

```bash
./start-mcp.sh
claude mcp add --transport http sotto http://127.0.0.1:48765/mcp   # Claude Code
```

For Cursor and other clients, add a Streamable HTTP server with the URL `http://127.0.0.1:48765/mcp`.

### Remote mode

Setting `GITHUB_CLIENT_ID` in `mcp/.env` switches to GitHub OAuth with an allow-list of logins. This mode also needs a public HTTPS URL, the OAuth app secret and a signing key; see `mcp/.env.example`. By default only Claude's hosted connectors may complete the OAuth flow; set `BB_MCP_ALLOWED_REDIRECT_URIS` to allow other clients.

### Listen links

Each tool call that makes or returns a take creates listen and audio links containing a random 256-bit token. **The token is the only credential**: the links work without sign-in until they expire (24 hours by default, `BB_MCP_LINK_TTL_HOURS`), and the first request to one starts the generation. Treat a link like the audio itself and share it only with people who should hear it. Generations are limited per user per hour (`BB_MCP_RATE_LIMIT_PER_HOUR`, default 60).

### Tests

```bash
cd mcp
.venv/bin/pip install -r requirements-dev.txt
.venv/bin/python -m pytest
```

The suite covers both modes, the allow-list, input limits, the rate limit, link expiry, the streaming routes, and every tool (script rendering, mixing, saving and cloning voices, take management, the transcript comparison, export and model switching) against fake speech and music engines. It needs no GPU; the tests that mix, export or clone need ffmpeg and are skipped without it.

The music engine has its own suite in `music/tests`, covering model choice by free GPU memory, load on first request, idle unload, input limits and the HTTP routes against a fake model:

```bash
pip install -r music/requirements-dev.txt
cd music && python -m pytest
```

## How it fits together

```
MCP client ──► mcp/server.py ──┐
                               ├──► engine HTTP API ──► Breeze TTS 2 on the GPU
Browser ────► web/ (Next.js) ──┤
                               └──► music/server.py ──► Stable Audio 3 (GPU, or CPU fallback)
```

| Path | Contents |
|---|---|
| `web/` | Next.js + shadcn/ui app. API routes in `web/src/app/api/*` proxy the engine and store voices and history on disk. |
| `mcp/` | FastMCP server and the streaming player page. |
| `music/` | Music engine: an HTTP server around Stable Audio 3, with tests. |
| `engines.json` | The engines the app and the MCP server talk to. The first entry is the default. |
| `scripts/` | Batch voice design, engine benchmarks, vocal-event scoring and Whisper transcription. |
| `docs/` | [Prompting guide](docs/PROMPTING.md) and [HTTP API reference](docs/API.md). |

## Engine modes

Every mode serves the same HTTP API, so the app and the MCP server work with any of them.

| Mode | Engine | Peak VRAM | Time to first audio | Real-time factor |
|---|---|---|---|---|
| `fast` | Official PyTorch, all CUDA graphs | 19.6 GB | 0.08–0.15 s | 0.43–0.54 |
| `lite` | Official PyTorch, decode-loop graphs only | 9.6 GB | 0.09–0.15 s | 0.43–0.53 |
| `q8` | C++ port, GGUF 8-bit, Vulkan | 4.4 GB | 0.25–0.80 s | 0.45–0.62 |
| `q4` | C++ port, GGUF 4-bit, Vulkan | 3.4 GB | 0.26–0.80 s | 0.43–0.61 |
| `eager` | Official PyTorch, no graphs | not benchmarked | | slower than real time |

Real-time factor is render time divided by audio length, so lower is faster and anything under 1 keeps up with playback. Each range covers four cases: a designed voice, a clone, a clone with a direction, and a 30-second clone.

Measured on an RTX 3090 with only that engine loaded, using `node scripts/bench-engine.mjs <label> <engine-url>`. The raw results are in [`docs/benchmarks/`](docs/benchmarks). The `q8` and `q4` rows were re-run for this table; the `fast` and `lite` rows come from an earlier run with a different test sentence of similar length.

The lowest time to first audio in each range is the designed-voice case; cloning adds the cost of encoding the reference clip.

## Setup

Requirements: an NVIDIA GPU (about 3.5 GB of free VRAM for `q4`, 4.5 GB for `q8`), Node 20+, Python 3.11+ and ffmpeg.

1. **Model and engine.** These are not included in the repo. You need one of the two:
   - **PyTorch modes** (`fast`, `lite`, `eager`): download the weights from [BreezeBlue/Breeze-TTS-2](https://huggingface.co/BreezeBlue/Breeze-TTS-2) into `models/breeze-tts-2/`, and clone the inference code from [breezeblue-ai/breeze-tts](https://github.com/breezeblue-ai/breeze-tts) into `breeze-tts/`.
   - **C++ modes** (`q8`, `q4`): get the GGUF weights and the prebuilt server from [HoppouAI/Breeze-TTS-2.cpp](https://huggingface.co/HoppouAI/Breeze-TTS-2.cpp). Put the `.gguf` files in `models/breeze-gguf/` and unpack the server into `engines/breeze-cpp/dist/`.

   `start-engine.sh` shows the exact paths each mode expects.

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
   ```

   That is enough for local mode. For remote access, `cp .env.example .env` and fill in the remote settings.

4. **Music engine** (optional). Install [Stable Audio 3](https://github.com/Stability-AI/stable-audio-3) following its README, add `fastapi` and `uvicorn` to that environment, and accept the model licence on Hugging Face so the weights can download. `start-music.sh` looks for the install in `~/stable-audio-3`; set `SA3_DIR` if it is elsewhere.

5. **Clone transcripts** (optional). Install `faster-whisper` and point `BB_WHISPER_PYTHON` in `web/.env.local` at that Python.

## Run

```bash
MODE=q8 ./start-engine.sh             # engine API on 127.0.0.1:7860
./start-ui.sh                         # studio on http://localhost:3210
./start-mcp.sh                        # MCP server on http://127.0.0.1:48765/mcp
./start-music.sh                      # music engine on 127.0.0.1:7880 (optional)
./start-compare.sh engines.all.json   # several engines at once, for the model comparison page
```

The web API has no authentication, so keep port 3210 on localhost or a private network.

## Licence and responsible use

Breeze TTS 2 weights and outputs are licensed for research and non-commercial use only. Stable Audio 3 weights are under the Stability AI Community Licence; read it on the model page before any commercial use. Only clone voices you have the right to use. The voices in the screenshots are synthetic, created with Voice Design.
