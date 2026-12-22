# Sotto Voice Studio — HTTP API

The web app's API, the same one the UI uses. It runs wherever the UI runs:

- this machine: `http://127.0.0.1:3210`
- another machine on your LAN or tailnet: `http://<host>:3210`

There is **no authentication** — anyone who can reach port 3210 can use it, so keep it on
localhost / LAN / Tailscale. All JSON requests need `Content-Type: application/json`.

Using the app API (rather than the engine on :7860 directly) means you get library voices by id,
each voice's pinned seed, the default strength/temperature, long-text chunking, and every take
saved to History.

## Quick start: speak with a library voice

```bash
# 1. find the voice id
curl -s http://127.0.0.1:3210/api/voices | jq -r '.[] | "\(.id)  \(.name)"' | grep -i earl
# LXRRTbWr8iny  Earl (Front Porch Philosopher)

# 2. generate (returns the history record as JSON)
curl -s http://127.0.0.1:3210/api/tts \
  -H 'Content-Type: application/json' \
  -d '{"text": "Well now, here is the thing about time.", "voiceId": "LXRRTbWr8iny"}'
# {"id":"abc123...","seed":687059884,"temperature":0,"duration":3.1,...}

# 3. download the WAV
curl -s -o earl.wav "http://127.0.0.1:3210/api/history/abc123.../audio?download"
```

Python:

```python
import requests

B = "http://127.0.0.1:3210"
take = requests.post(f"{B}/api/tts", json={
    "text": "Well now, here is the thing about time.",
    "voiceId": "LXRRTbWr8iny",          # Earl (Front Porch Philosopher)
}).json()
open("earl.wav", "wb").write(requests.get(f"{B}/api/history/{take['id']}/audio").content)
```

## Generate

### `POST /api/tts` → JSON

Waits for the whole take, saves it to History and returns the record. Fetch the audio from
`/api/history/{id}/audio`.

| Field | Type | Default | Notes |
|---|---|---|---|
| `text` | string | required | Up to 2000 characters. English or Chinese. Vocal events inline, e.g. `(laugh)`, `(sigh)`. Long text is split into ~400-char chunks automatically. |
| `voiceId` | string | none | Library voice to speak with. Omit to design a voice from `instruction`. |
| `instruction` | string | none | With `voiceId`: delivery direction ("whispering, excited"). Leave it out to keep the voice's own character. Without `voiceId`: the voice description. The UI pre-fills "Warm, friendly and relaxed, with a gentle smile in the voice." — the API does **not**. |
| `cfgScale` | number | `2` | "Strength", 0.5–8. How closely direction and vocal events are followed. |
| `temperature` | number | `0` | 0–2. 0 = steadiest delivery; the model's own default is 0.9. C++ engines only. |
| `seed` | integer | voice's pinned seed, else random | Same seed + same settings + same text = identical audio. |
| `engine` | string | first in `engines.json` | Engine id, e.g. `q8`. See `/api/status`. |
| `mode` | string | `"tts"` | Label for History: `tts`, `design`, `clone-preview`. |

Response (`HistoryItem`):

```json
{
  "id": "LABPMA-GfldA", "mode": "tts", "text": "...", "voiceId": "LXRRTbWr8iny",
  "voiceName": "Earl (Front Porch Philosopher)", "cfgScale": 2, "seed": 687059884,
  "temperature": 0, "duration": 3.12, "elapsedMs": 2400, "ttfaMs": 800,
  "engine": "q8", "engineLabel": "C++ Q8_0", "createdAt": "2026-10-07T..."
}
```

### `POST /api/tts/stream` → raw PCM stream

Same JSON body. Streams audio as it is generated: `Content-Type: audio/pcm`, mono signed
16-bit little-endian at 24 kHz (`X-Sample-Rate: 24000`). The `X-History-Id` header gives the
history id up front; the WAV is in History once the stream ends.

```bash
# play while it generates
curl -sN http://127.0.0.1:3210/api/tts/stream -H 'Content-Type: application/json' \
  -d '{"text": "Well now, here is the thing about time.", "voiceId": "LXRRTbWr8iny"}' \
  | ffplay -f s16le -ar 24000 -ch_layout mono -nodisp -autoexit -
```

```python
import requests
with requests.post("http://127.0.0.1:3210/api/tts/stream",
                   json={"text": "Well now.", "voiceId": "LXRRTbWr8iny"}, stream=True) as r:
    history_id = r.headers["X-History-Id"]
    for chunk in r.iter_content(4800):   # 0.1 s of audio
        ...                               # feed to your player
```

## Voices

| Method & path | What it does |
|---|---|
| `GET /api/voices` | List all voices (`id`, `name`, `description`, `category`, `tags`, `source`, `refText`, `designPrompt`, `seed`, `bookmarked`, …). |
| `GET /api/voices/{id}` | One voice. |
| `GET /api/voices/{id}/audio` | The reference clip (WAV). Add `?download` for an attachment. |
| `PATCH /api/voices/{id}` | JSON with any of `name`, `description`, `category`, `tags`, `refText`, `seed` (number to pin, `null` to clear), `bookmarked` (boolean). |
| `DELETE /api/voices/{id}` | Delete a voice. |
| `POST /api/voices` | Create a voice (multipart, see below). |

```bash
# pin a seed and bookmark
curl -s -X PATCH http://127.0.0.1:3210/api/voices/LXRRTbWr8iny \
  -H 'Content-Type: application/json' -d '{"seed": 687059884, "bookmarked": true}'
```

`POST /api/voices` multipart fields: `name`, `refText` (exact transcript of the clip),
`category`, `description`, `tags` (comma list), `language` (`en`|`zh`), `source`
(`clone`|`design`), `designPrompt`, `consent=true` (required for clones), and either `audio`
(any audio file; trimmed, loudness-normalised, max 20 s) or `historyId` (use a previous take as
the reference).

```bash
curl -s http://127.0.0.1:3210/api/voices \
  -F name="My Voice" -F source=clone -F consent=true -F category=Conversational \
  -F refText="Exact words spoken in the clip." -F audio=@clip.wav
```

## History

| Method & path | What it does |
|---|---|
| `GET /api/history` | All takes, newest first. `?mode=tts` to filter. |
| `GET /api/history/{id}` | One take's record. |
| `GET /api/history/{id}/audio` | The WAV. Add `?download` for an attachment. |
| `DELETE /api/history/{id}` | Delete a take. |

## Music

Needs the music engine (`./start-music.sh`). Tracks and mixes are saved to history with the modes
`music` and `mix`, so the history routes above serve their audio (44.1 kHz stereo WAV).

| Method & path | What it does |
|---|---|
| `POST /api/music` | `{"prompt", "duration", "seed"}` → history record. `duration` in seconds (5–380, default 30; the CPU model stops at 120). |
| `POST /api/music/mix` | `{"speechId", "musicId", "levelDb", "duck", "intro", "outro"}` → history record of the mix. |

Mix options: `levelDb` is the music level under the voice, relative to the voice (default `-18`);
`duck` plays the music 9 dB louder before and after the voice (default `true`); `intro` and `outro`
are seconds of music before and after the voice (defaults `3` and `4`).

`GET /api/status` also includes an `mcp` object (`status`, `mode`, `url`) and a `music` object: `status`, the `model` and `device` the next request
will use, whether it is `loaded`, and a `problem` message when no model can be loaded.

## Other

| Method & path | What it does |
|---|---|
| `GET /api/status` | Engine list with health (`ok`/`loading`/`offline`) and GPU memory. The default engine is listed first. |
| `GET /api/settings` | `{"defaultEngine"}`: the speech engine used when a request names none. |
| `PUT /api/settings` | `{"defaultEngine": "<id from engines.json>"}` sets it. The MCP server follows the same choice. |
| `POST /api/transcribe` | Multipart `audio` → `{"text", "language"}` (Whisper medium.en on CPU). |

Errors come back as `{"error": "message"}` with a 4xx/5xx status. Generations are queued per
engine, so concurrent requests wait their turn rather than failing.

## Going direct to the engine

The engine on `http://127.0.0.1:7860` (`POST /v1/audio/speech`, multipart) works without the app,
but knows nothing about the library: you must upload `ref_audio` (`data/voices/<id>/ref.wav`)
and `ref_text` (`refText` from `data/voices/<id>/meta.json`) yourself, and pass `seed`,
`cfg_scale` and `temperature` (0 there means "model default 0.9", use 0.01 for steady). Prefer
the app API unless you need to skip it.
