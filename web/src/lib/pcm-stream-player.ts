"use client";

/**
 * Plays a live stream of mono s16le PCM through Web Audio, scheduling each chunk back to back.
 * Buffers `prebuffer` seconds before starting; if the network/engine falls behind it re-buffers
 * briefly instead of clicking. Create it inside a user gesture so the AudioContext may start.
 */
export class PcmStreamPlayer {
  private ctx: AudioContext;
  private nextTime = 0;
  private leftover: number | null = null;
  private pending: Float32Array[] = [];
  private pendingSecs = 0;
  private started = false;
  private sources = new Set<AudioBufferSourceNode>();
  private finished = false;
  private endResolve!: () => void;
  /** Resolves once everything received has finished playing. */
  readonly ended = new Promise<void>((r) => (this.endResolve = r));
  receivedSecs = 0;
  firstPlayAt: number | null = null;

  constructor(private sampleRate = 24000, private prebuffer = 0.35, private rebuffer = 0.25) {
    // iOS mutes Web Audio with the ring/silent switch unless the page declares itself a player.
    const session = (navigator as Navigator & { audioSession?: { type: string } }).audioSession;
    if (session) session.type = "playback";
    this.ctx = new AudioContext({ sampleRate });
    // Some browsers (Safari, Chrome without sticky activation) create the context suspended.
    this.resume();
  }

  private resume() {
    if (this.ctx.state === "suspended") this.ctx.resume().catch(() => {});
  }

  /** Seconds of audio played so far. */
  get playedSecs() {
    if (!this.started) return 0;
    return Math.max(0, Math.min(this.receivedSecs, this.ctx.currentTime - (this.startedAt ?? 0)));
  }
  private startedAt: number | null = null;

  /** Feed raw bytes; returns the decoded samples (for live waveform drawing). */
  push(bytes: Uint8Array): Float32Array {
    let start = 0;
    const total = bytes.length + (this.leftover !== null ? 1 : 0);
    const n = Math.floor(total / 2);
    const out = new Float32Array(n);
    let i = 0;
    if (this.leftover !== null && bytes.length) {
      out[i++] = ((((bytes[0] << 8) | this.leftover) << 16) >> 16) / 32768;
      start = 1;
      this.leftover = null;
    }
    for (let b = start; b + 1 < bytes.length; b += 2) out[i++] = (((bytes[b + 1] << 8) | bytes[b]) << 16 >> 16) / 32768;
    if ((bytes.length - start) % 2 === 1) this.leftover = bytes[bytes.length - 1];
    if (!out.length) return out;

    this.receivedSecs += out.length / this.sampleRate;
    if (!this.started) {
      this.pending.push(out);
      this.pendingSecs += out.length / this.sampleRate;
      if (this.pendingSecs >= this.prebuffer) this.flush();
    } else {
      this.schedule(out);
    }
    return out;
  }

  private flush() {
    this.resume();
    this.started = true;
    this.nextTime = this.ctx.currentTime + 0.05;
    this.startedAt = this.nextTime;
    this.firstPlayAt = performance.now() + 50;
    for (const p of this.pending) this.schedule(p);
    this.pending = [];
  }

  private schedule(samples: Float32Array) {
    const now = this.ctx.currentTime;
    if (this.nextTime < now + 0.01) {
      // Underrun: leave a short gap and keep the playhead estimate honest.
      const gap = now + this.rebuffer - this.nextTime;
      this.nextTime = now + this.rebuffer;
      if (this.startedAt !== null) this.startedAt += gap;
    }
    const buf = this.ctx.createBuffer(1, samples.length, this.sampleRate);
    buf.copyToChannel(samples as Float32Array<ArrayBuffer>, 0);
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    src.connect(this.ctx.destination);
    src.onended = () => {
      this.sources.delete(src);
      if (this.finished && this.sources.size === 0) this.endResolve();
    };
    src.start(this.nextTime);
    this.sources.add(src);
    this.nextTime += buf.duration;
  }

  /** No more data is coming. */
  finish() {
    this.finished = true;
    if (!this.started && this.pending.length) this.flush();
    if (this.sources.size === 0) this.endResolve();
  }

  stop() {
    this.finished = true;
    for (const s of this.sources) {
      try {
        s.stop();
      } catch {}
    }
    this.sources.clear();
    this.endResolve();
    this.ctx.close().catch(() => {});
  }

  close() {
    this.ended.then(() => this.ctx.close().catch(() => {}));
  }
}
