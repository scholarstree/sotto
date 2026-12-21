# Prompting Breeze TTS 2

How to write voice-design prompts, reference text, voice directions and vocal events for **Breeze TTS 2**,
the model behind this studio. The advice comes from three places:

- **Official:** BreezeBlue's model card and their two public benchmarks, which include
  [1,000 voice-design prompts](https://huggingface.co/datasets/BreezeBlue/TTS-Voice-Design-Benchmark),
  [700 voice-direction prompts](https://huggingface.co/datasets/BreezeBlue/TTS-Voice-Direction-Benchmark),
  and the rubrics they are judged with. The model is tuned to do well on these, so copying their style is the safest bet.
- **Tested here:** experiments run on this machine (marked 🧪).
- **Learned the hard way:** mistakes we made while building the library (marked ⚠️).

---

## TL;DR cheat sheet

| Do | Don't |
|---|---|
| Write **~20-word tag-style** prompts: *who → sound → pace → attitude → role* | Write vague one-liners ("a nice woman") or 60-word essays |
| Make the preview text an **in-character line** for the role | Use a generic test sentence ("The quick brown fox…") |
| Use **cfg 4** for design, **1** for plain cloning, **2–4** with a direction | Crank cfg to 8 hoping for "more" |
| Generate **2–3 takes** and keep the one whose transcript is exact | Save the first take blindly |
| Keep directions to **one clear idea, ~14 words** | Stack 6 conflicting moods in one direction |
| Use `[laugh]`, `[sigh]`, `[cough]` inline, 1–2 per line | Pepper every sentence with events |
| Stay in **English or Chinese** | Use Hindi, Spanish, etc. The model only supports EN/ZH |
| Describe **qualities** ("gravelly, slow, dry wit") | Name celebrities or real people |

---

## 1. The four modes

The engine picks a template from what you send it. Each one wants different prompting.

| You send | Mode | Typical cfg | Use it for |
|---|---|---|---|
| text only | **Plain TTS** (random voice) | 1 | Quick tests only; the voice changes every seed |
| text + instruction | **Voice Design** (instruction = voice description) | 4 | Creating new voices |
| text + reference voice | **Voice Clone** | 1 | Day-to-day narration with a library voice |
| text + reference voice + instruction | **Voice Direction** (instruction = performance) | 2–4 | Same voice, different mood/pace/intent |

In the app, the **Voice prompt / Voice direction** box *is* the instruction. Its label switches with the
selected voice, because with a library voice selected the instruction directs the delivery and no longer
describes a new voice.

**cfg ("instruction strength")** sets how hard the model follows the instruction. The model card recommends
`4` for design and direction. Lower it (2–3) if the result sounds over-acted. It has no effect without an
instruction.

---

## 2. Voice design prompts

### 2.1 Anatomy: five slots, ~20 words

Across BreezeBlue's 1,000 official prompts the median length is **20 words** (range 11–31). They read like
casting notes, written as short tag phrases separated by periods or commas, in roughly this order:

| # | Slot | Examples |
|---|---|---|
| 1 | **Who:** gender, age band, accent | `Female, 40s, British RP.` · `Masculine, late 50s, gentle rural accent.` |
| 2 | **Sound:** pitch, timbre, texture | `Mid-low pitch, smooth clear texture.` · `Gravelly, resonant.` · `Bright, brassy.` |
| 3 | **Pace and articulation** | `Measured unhurried pace, crisp articulation.` · `Fast, rhythmic, rising inflections.` |
| 4 | **Attitude and emotion** | `Calm, composed, quietly knowing.` · `Cynical, smug, cool sarcasm.` |
| 5 | **Role anchor:** who they are or what they're doing | `Seasoned executive mentor sharing candid career advice.` · `Jaded music critic vibe.` |

**Contrasts work.** The official rubric explicitly rewards honouring pairs like *"authoritative yet
empathetic"*, *"gentle but dangerous"* or *"young but weary"*. They are the cheapest way to make a voice
distinctive instead of generic.

**What gets judged (and so what the model optimises for).** BreezeBlue's rubric scores whether the result is
*"convincing and specific"*, meaning *"goes beyond a generic same-type voice"*, and penalises a
*"generic_voice"* or a *"key_role_cue_missing"*. Prompts with a concrete role anchor and one or two unusual
traits score best.

### 2.2 Official examples (from the benchmark)

> **Female, 40s-50s, British RP. Professional, articulate, sharp. Mid-range pitch, crisp rhythmic pace.
> Controlled indignation, unwavering resolve. Clear enunciation, authoritative yet empathetic.**

> **Masculine, late 50s to early 60s. Warm, grandfatherly baritone. Steady, welcoming pace. Civic-minded,
> hospitable, slightly formal yet affectionate. Gentle rural-adjacent accent, seasoned community leader.**

> **Male, mid-20s-30s, British Estuary. Cynical, sharp, fast-paced, slightly raspy. Smug, gatekeeping
> confidence. Jaded music critic vibe, high tension masked by cool sarcasm.**

> **Feminine, mid-30s, Mediterranean-accented English. Professional, warm, inquisitive. Clear resonant
> texture, rhythmic melodic cadence. Moderate pace, precise articulation, genuine curiosity.**

### 2.3 Good vs bad

**❌ Too vague**
> `A nice woman.`

The model has to invent age, accent, pitch, pace and role, so you get a generic voice that changes from seed
to seed.

**✅ Fixed**
> `Female, mid-30s, General American. Mid-range, warm and clear. Moderate pace. Friendly, upbeat, reassuring.
> Customer-support lead who genuinely likes helping.`

---

**❌ Sentence-style with a missing sound slot** ⚠️ (our original "Margot")
> `A measured British female narrator in her forties, clear, serene and grounded, cool composure, unhurried
> philosophical reading.`

It isn't bad, since it has *who*, *pace* and *attitude*. But it never says pitch or texture, and the role
("philosophical reading") locks her into a solemn register.

**✅ Fixed** (our "Margot II")
> `Female, 40s, British RP. Mid-low pitch, smooth clear texture. Measured unhurried pace, crisp
> articulation. Calm, composed, quietly knowing. Seasoned executive mentor sharing candid career advice, warm
> yet discerning.`

---

**❌ Extreme and contradictory** ⚠️ (our first "Nora": the take hallucinated words and trailed off)
> `A sleepy, low, mellow female voice, barely above a whisper, like a bedtime ASMR story, very slow.`

Stacking "barely above a whisper" + "very slow" + "sleepy" pushed the model to its edges. The reference
take mumbled ("let it in, and let it vary here"), and every clone made from it inherited the problem.

**✅ Fixed** (the redesigned Nora passed transcription)
> `A sleepy, mellow young woman speaking softly in a gentle bedtime ASMR whisper, calm and relaxed.`

Better still, in the official style:
> `Female, late 20s. Soft, breathy, warm whisper. Slow, gentle cadence, unhurried pauses. Calm, soothing,
> intimate. ASMR host guiding a bedtime wind-down.`

---

**❌ Celebrity or real-person reference**
> `Sounds exactly like [famous documentary presenter].`

The official rubric tells judges to ignore celebrity knowledge. Imitating a real person is also exactly
what the licence prohibits (impersonation). Describe the *qualities* instead:

**✅**
> `Male, 50s, refined British RP. Rich, warm baritone. Measured, unhurried pace. Gentle wonder, calm
> authority. Wildlife documentary narrator.`

---

**❌ Essay-length**
> `She is a 42-year-old marketing director from Manchester who grew up in a big family and loves jazz, has a
> slightly raspy voice because she used to smoke, speaks quickly when excited but slows down when…` (60+
> words)

Biography doesn't translate into sound. Keep only the audible parts: accent, raspy texture, pace changes.

**✅**
> `Female, early 40s, Mancunian accent. Slightly raspy, mid-low pitch. Quick when animated, slows to make a
> point. Warm, blunt, funny. Marketing director who tells it straight.`

---

**❌ Numbers and technical specs**
> `Pitch 180 Hz, 145 words per minute, -18 LUFS.`

Nothing in the official data uses numbers. Use words: *mid-low pitch, brisk pace, soft-spoken*.

### 2.4 Office-politics channel templates

All six below passed a 3-take transcript check on the first try 🧪 (see the "Office Politics" category in
the library):

| Voice | Prompt |
|---|---|
| Margot II | `Female, 40s, British RP. Mid-low pitch, smooth clear texture. Measured unhurried pace, crisp articulation. Calm, composed, quietly knowing. Seasoned executive mentor sharing candid career advice, warm yet discerning.` |
| Penelope | `Female, mid-40s, British RP. Mid-range, velvety, clear. Moderate pace, crisp rhythmic cadence. Composed, wry, dry understated humour. Former senior executive revealing unwritten workplace rules, confidential yet authoritative.` |
| Catherine | `Female, late 40s, soft British RP. Warm, resonant, slightly husky. Unhurried pace, gentle pauses. Empathetic, reassuring, grounded. Trusted senior colleague over coffee, candid and protective, calm authority.` |
| Victoria | `Female, early 40s, crisp British RP. Mid-range pitch, clean precise texture. Brisk measured pace, sharp enunciation. Cool, strategic, unflappable. Boardroom strategist explaining power dynamics, discreet, quietly confident.` |
| Dana | `Female, late 30s, General American accent. Mid-low pitch, warm smooth texture. Conversational moderate pace, clear articulation. Direct, wry, reassuring. Sharp manager who has your back, candid insider advice, grounded confidence.` |
| Elise | `Female, mid-40s, neutral mid-Atlantic accent. Low-mid pitch, velvety, intimate close-mic texture. Unhurried conversational pace, thoughtful pauses. Calm, perceptive, quietly confident. Podcast host decoding office politics, knowing and discreet.` |

---

## 3. Preview text (it becomes the voice)

When you save a designed take to the library, that take becomes the voice's **cloning reference**. Every
future line is generated by imitating it, so its pacing, energy and mood carry into everything that voice
says. **The preview text matters as much as the prompt.**

### Rules

1. **Write an in-character line** for the role. Every official benchmark transcript is written in the
   speaker's own voice and situation.
2. **6–12 seconds** (about 20–35 words). Shorter gives the clone too little to go on; longer raises the
   chance of a stumble.
3. **Make it sound like your real content.** For a YouTube narrator, write a line from a real script.
4. **No vocal-event tags in a reference.** The app strips them from the saved transcript, but the sound
   stays in the audio, and the model may then cough or laugh randomly in every clone.
5. **Plain, well-punctuated sentences.** Commas and full stops become natural pauses.

### Good vs bad

**❌ Generic** ⚠️ (we did this for the first starter voices)
> `Hello! It's so nice to finally meet you. Let me tell you a little bit about myself, and how I sound when I talk.`

**❌ Wrong register for the use** ⚠️ (our Stoic voices)
> `You cannot control what happens to you. You can only control how you respond.`

This is fine for a Stoic channel. But reuse that voice for upbeat explainers and it keeps the solemn,
weighty delivery.

**✅ In-character** (office-politics mentor)
> `Here's what nobody tells you when you start. The loudest person in the meeting is rarely the one making
> the decision. Watch who everyone looks at before they speak.`

**✅ In-character** (official example, cynical critic)
> `You hear that crackle under the bassline? Yeah, that's not bad wiring, mate, that's a warning.`

---

## 4. Voice direction (performing with an existing voice)

Select a library voice, then type a direction. The voice's identity comes from its reference, and the
direction changes only the **performance**. BreezeBlue's direction prompts have a median length of
**14 words**: one clear instruction, written as a sentence.

### The nine kinds of direction the model is trained and judged on

| Category | Official example |
|---|---|
| **Emotion** | `The speaker's voice is thick with amusement, sounding as though they are trying to hold back a laugh.` |
| **Acoustic attributes** (pace, volume, whisper…) | `A very quiet voice that barely rises above a whisper.` |
| **Accent** | `Use a moderate, consistent General American English accent throughout the line.` |
| **Communicative intent** | `Speak with urgent, commanding clarity, projecting loudly to guide listeners to safety…` |
| **Role** | `Act as an energetic audio show host. Speak with a bright, lively tone, using fast-paced, welcoming inflections…` |
| **Physiological state** | `A breathless voice, gasping between almost every word.` |
| **Vocal events** | `Produce a cough before speaking, then deliver the line.` |
| **Composition** (several at once) | `A Scottish sports commentator calling a historic victory.` |
| **Variation** (a change mid-line) | `Start with genuine, amused laughter while speaking, then suddenly shift to a cold, irritated, and stern tone at the word 'but'.` |

The judging rubric checks emotion **nuance**, not just broad mood. *"Restrained irritation"* is scored
differently from *"angry"*, so be precise.

### Good vs bad

**❌ Mood soup**
> `Happy, sad, angry, excited, whispering, fast, slow, dramatic.`

**✅ One idea, precise nuance**
> `Quietly frustrated but staying professional, slightly clipped delivery.`

---

**❌ A direction that fights the voice**
> (on Hazel, a deep, velvety, slow ASMR voice) `High-pitched, squeaky, hyperactive cartoon.`

Direction steers the *performance*, not the *identity*. Large identity changes either fail or wreck speaker
similarity. **Design a new voice instead.**

**✅ A direction that works with the voice**
> (on Hazel) `Slightly more awake and warm, as if greeting a friend, still soft-spoken.`

---

**❌ A vague transition**
> `Change mood halfway.`

**✅ An anchored transition** (the official pattern names the trigger word)
> `Start upbeat and casual, then at the word 'however' slow down into a serious, cautionary tone.`

### Office-politics direction ideas (for Margot / Penelope)

- `Candid career mentor sharing insider advice: warm, wry and quietly confident, conversational pace.`
- `Lower and more confidential, as if sharing something you shouldn't say out loud.`
- `Dry, amused disbelief, like recounting a ridiculous meeting.`
- `Firm and protective, warning the listener about a common trap.`
- `Start lightly amused, then at the word 'but' turn calm and serious.`

---

## 5. Vocal events

Inline non-speech sounds written in the text itself. The model card says to use **parentheses in English**
`(laugh) (cough) (clears throat) (sigh)` and **square brackets in Chinese** `[笑] [咳嗽] [清嗓子] [叹气]`.
BreezeBlue's own direction benchmark, however, writes English events in **brackets** (`[cough]`,
`[inhales sharply]`).

🧪 **Our test** (Margot II, 2 seeds each, timing measured with Whisper word timestamps):

| Tag | Read aloud as a word? | Audible event produced |
|---|---|---|
| `(cough)` at start | no | 1 of 2 takes (1.0 s before speech) |
| `[cough]` at start | no | **2 of 2** takes (1.0–2.2 s before speech) |
| `(laugh)` mid-line | no | 1 of 2 takes (0.70 s gap vs 0.32 s without the tag) |
| `[laugh]` mid-line | no | **2 of 2** takes (0.60–0.98 s gap) |

**Takeaways.** Both syntaxes are safe because neither gets read aloud. Brackets fired a bit more reliably
in our small test. Events are **probabilistic**, so if one matters, render 2 takes and pick.

Known tags: `laugh`, `chuckle`, `sigh`, `cough`, `clears throat`, `breath`, `inhales sharply`.

**❌** `[laugh] Well [sigh] I guess [cough] we should [laugh] start.` Too many tags, and the takes get messy.
**✅** `Well, [sigh] I guess we should start.` One well-placed event per sentence at most.

**Tip:** you can also ask for an event in the **direction** instead of the text:
`Produce a cough before speaking, then deliver the line.`

---

## 6. Cloning from your own audio

- **6–15 s of one speaker**, with no music, reverb or background noise. The app trims silence and
  normalises loudness, but it can't remove noise.
- **The transcript must be exact.** The app transcribes with Whisper; always proofread it, especially
  names and numbers.
- **The clone copies the mood of the sample.** Record in the style you want to hear back.
- English Whisper (`medium.en`) is the default. For Chinese samples, type the transcript yourself, or run
  with `BB_WHISPER_MODEL=medium`.
- **Only clone voices you have the right to use.** This is required by the licence and enforced by the
  consent box in the app.

---

## 7. Settings and workflow

| Setting | Recommendation |
|---|---|
| cfg, design | **4** (the model card's recommendation; all our library voices use it) |
| cfg, clone without direction | **1** (ignored anyway) |
| cfg, direction | **2–3** for subtle, **4** for strong; lower it if it sounds over-acted |
| Seed | Leave unlocked while exploring; **lock** it to reproduce or A/B a single change |
| Takes | Design **2–3 takes** and keep the cleanest. `scripts/design-voices.mjs` does this automatically with a Whisper check |
| Text length | The engine caps one request at a 512-token prompt and about **2 minutes** of audio. The app splits long text at sentence boundaries into chunks of 400 characters or less and joins them, so you can paste a full script (up to 2,000 characters). Without a reference voice, the first chunk becomes the reference for the rest so the voice stays consistent |
| Language | **English and Chinese only.** Write the instruction in the same language as the text |

### Batch-designing voices

Describe voices in a JSON spec and let the script take care of best-of-N takes, saving and showcase
samples:

```bash
node scripts/design-voices.mjs scripts/voice-specs/office-politics.json            # all voices
node scripts/design-voices.mjs scripts/voice-specs/office-politics.json Penelope   # just one
TAKES=5 node scripts/design-voices.mjs ...                                         # more takes per voice
```

Samples land in `data/samples/<category>/`.

---

## 8. Troubleshooting

| Symptom | Likely cause | Fix |
|---|---|---|
| Mumbled, invented or cut-off words in a designed voice | Extreme or contradictory prompt (whisper + very slow + sleepy) | Soften the extremes; generate more takes; check with transcription |
| Every line from a voice sounds the same mood | The reference take carried that mood | Redesign with an in-character, neutral-ish preview line, or use direction |
| Direction does nothing | cfg too low, or the direction asks for an identity change | Raise cfg to 3–4; for identity changes, design a new voice |
| Generic voice | Prompt lacks a role anchor or a distinctive trait | Add slot 5 (role) and a contrast pair |
| Random laughs or coughs in a clone | Events baked into the reference audio | Redesign the reference without tags |
| Garbage or foreign-sounding speech | Unsupported language (e.g. Hindi) | English/Chinese only |
| First generation after an engine restart is slow (~7 s) | Fast-mode CUDA graphs compiling for a new shape | One-time; later requests start in ~0.1 s |

---

## 9. Licence reminder

The Breeze TTS 2 weights and **self-hosted outputs are for research and non-commercial use only**. For a
monetised channel, either use BreezeBlue's paid hosted platform (commercial rights for audio generated
there) or a commercially licensed model such as Qwen3-TTS (Apache 2.0). Never clone or imitate a real person without their permission.

### Sources

- Model card: <https://huggingface.co/BreezeBlue/Breeze-TTS-2>
- Voice design benchmark and rubric: <https://github.com/breezeblue-ai/tts-voice-design-benchmark>
- Voice design prompts: <https://huggingface.co/datasets/BreezeBlue/TTS-Voice-Design-Benchmark>
- Voice direction benchmark and category rubrics: <https://github.com/breezeblue-ai/TTS-Voice-Direction-Benchmark>
- Voice direction prompts: <https://huggingface.co/datasets/BreezeBlue/TTS-Voice-Direction-Benchmark>
