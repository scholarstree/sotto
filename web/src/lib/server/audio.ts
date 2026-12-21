import "server-only";
import { spawn } from "node:child_process";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";

export function pcm16ToWav(pcm: Buffer, sampleRate: number, channels = 1): Buffer {
  const header = Buffer.alloc(44);
  const byteRate = sampleRate * channels * 2;
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write("WAVE", 8);
  header.write("fmt ", 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(channels * 2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

export function wavDuration(wav: Buffer): number {
  const sampleRate = wav.readUInt32LE(24);
  const blockAlign = wav.readUInt16LE(32);
  return (wav.length - 44) / (sampleRate * blockAlign);
}

function run(cmd: string, args: string[], timeoutMs = 120_000): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    const t = setTimeout(() => p.kill("SIGKILL"), timeoutMs);
    p.stdout.on("data", (d) => (stdout += d));
    p.stderr.on("data", (d) => (stderr += d));
    p.on("error", reject);
    p.on("close", (code) => {
      clearTimeout(t);
      if (code === 0) resolve({ stdout, stderr });
      else reject(new Error(`${cmd} exited ${code}: ${stderr.slice(-500)}`));
    });
  });
}

/**
 * Normalize any uploaded/recorded audio (webm, mp3, m4a, wav…) into a clean
 * 24 kHz mono 16-bit WAV, trimmed of leading/trailing silence and capped in length.
 */
export async function normalizeToWav(input: Buffer, maxSeconds = 20): Promise<Buffer> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "bb-audio-"));
  const src = path.join(dir, "in");
  const dst = path.join(dir, "out.wav");
  try {
    await fs.writeFile(src, input);
    await run("ffmpeg", [
      "-hide_banner", "-loglevel", "error", "-y", "-i", src,
      "-af",
      "silenceremove=start_periods=1:start_threshold=-45dB:start_silence=0.1," +
        "areverse,silenceremove=start_periods=1:start_threshold=-45dB:start_silence=0.2,areverse," +
        "loudnorm=I=-18:TP=-2:LRA=11",
      "-t", String(maxSeconds), "-ac", "1", "-ar", "24000", "-sample_fmt", "s16", dst,
    ]);
    return await fs.readFile(dst);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

const TRANSCRIBE_PY = process.env.BB_WHISPER_PYTHON ?? "python3";
const TRANSCRIBE_SCRIPT = path.resolve(process.cwd(), "../scripts/transcribe.py");

export async function transcribe(wav: Buffer): Promise<{ text: string; language: string }> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "bb-stt-"));
  const file = path.join(dir, "in.wav");
  try {
    await fs.writeFile(file, wav);
    const { stdout } = await run(TRANSCRIBE_PY, ["-I", TRANSCRIBE_SCRIPT, file], 180_000);
    const line = stdout.trim().split("\n").pop() ?? "{}";
    return JSON.parse(line);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}
