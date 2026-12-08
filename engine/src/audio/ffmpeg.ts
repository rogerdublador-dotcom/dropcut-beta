import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
let ffmpegStatic: string | null = null;
try {
  ffmpegStatic = require("ffmpeg-static") as string | null;
} catch {
  ffmpegStatic = null;
}

export interface ExtractAudioOptions {
  inputPath: string;
  outputWavPath: string;
  inSeconds?: number;
  outSeconds?: number;
}

export function getFfmpegBinary(): string {
  const exe = process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg";
  const candidates: string[] = [];
  if (ffmpegStatic) candidates.push(ffmpegStatic);
  candidates.push(
    path.resolve(__dirname, "..", "..", "node_modules", "ffmpeg-static", exe),
    path.resolve(__dirname, "..", "..", "bin", exe),
    path.resolve(__dirname, "..", "..", "..", "bin", exe)
  );
  if (process.platform === "win32") {
    const localApp = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
    candidates.push(
      path.join(localApp, "DropCut", "engine", "node_modules", "ffmpeg-static", "ffmpeg.exe"),
      path.join(localApp, "DropCut", "bin", "ffmpeg.exe"),
      "C:\\ffmpeg\\bin\\ffmpeg.exe"
    );
  } else if (process.platform === "darwin") {
    const appSup = path.join(os.homedir(), "Library", "Application Support", "DropCut");
    candidates.push(
      path.join(appSup, "engine", "node_modules", "ffmpeg-static", "ffmpeg"),
      path.join(appSup, "bin", "ffmpeg"),
      "/opt/homebrew/bin/ffmpeg",
      "/usr/local/bin/ffmpeg"
    );
  }

  for (const c of candidates) {
    try {
      if (c && fs.existsSync(c) && fs.statSync(c).size > 100_000) {
        return c;
      }
    } catch {
      // keep probing
    }
  }

  // Try system PATH as final fallback
  try {
    const cmd = process.platform === "win32" ? "where" : "which";
    const out = execFileSync(cmd, ["ffmpeg"], { encoding: "utf8", windowsHide: true, timeout: 3000 });
    const first = out.split(/\r?\n/).map((s) => s.trim()).find((s) => s && fs.existsSync(s));
    if (first) return first;
  } catch {
    // not in PATH
  }

  throw new Error(
    "FFmpeg nao encontrado no computador (o antivirus/Windows Defender pode ter bloqueado 'ffmpeg.exe'). Adicione '%LOCALAPPDATA%\\DropCut' nas exclusoes ou reinstale o DropCut."
  );
}

function buildInputArgs(opts: {
  inputPath: string;
  inSeconds?: number;
  outSeconds?: number;
}): string[] {
  const args: string[] = ["-y", "-hide_banner", "-loglevel", "error"];
  const hasRange =
    typeof opts.inSeconds === "number" &&
    typeof opts.outSeconds === "number" &&
    opts.outSeconds > opts.inSeconds;

  if (hasRange) {
    const inSec = Math.max(0, opts.inSeconds!);
    const duration = Math.max(0.05, opts.outSeconds! - inSec);
    // Coarse seek 2s before target for fast decoding on long show files, then accurate seek.
    const coarseSeek = Math.max(0, inSec - 2);
    const fineSeek = inSec - coarseSeek;

    if (coarseSeek > 0) {
      args.push("-ss", coarseSeek.toFixed(4));
    }
    args.push("-i", opts.inputPath);
    if (fineSeek > 0.001) {
      args.push("-ss", fineSeek.toFixed(4));
    }
    args.push("-t", duration.toFixed(4));
  } else {
    args.push("-i", opts.inputPath);
  }
  return args;
}

/**
 * Extracts and resamples audio from any video/audio media file into a 44.1 kHz
 * stereo 16-bit PCM WAV file, optionally trimmed to [inSeconds, outSeconds].
 */
export async function extractAudioToWav(opts: ExtractAudioOptions): Promise<void> {
  const ffmpeg = getFfmpegBinary();
  const args = buildInputArgs(opts);

  args.push(
    "-vn",
    "-ac",
    "2",
    "-ar",
    "44100",
    "-c:a",
    "pcm_s16le",
    opts.outputWavPath
  );

  await new Promise<void>((resolve, reject) => {
    const proc = spawn(ffmpeg, args, { windowsHide: true });
    let stderr = "";
    proc.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    proc.on("error", reject);
    proc.on("close", (code) => {
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(`FFmpeg failed (code ${code}): ${stderr.trim() || "Unknown error"}`));
      }
    });
  });
}

/**
 * Decodes any video/audio file directly to in-memory mono Float32 PCM at `sampleRate`
 * without creating intermediate disk files.
 */
export async function extractMonoPcmFloat32(opts: {
  inputPath: string;
  sampleRate: number;
  inSeconds?: number;
  outSeconds?: number;
  signal?: AbortSignal;
}): Promise<Float32Array> {
  if (opts.signal?.aborted) {
    throw new Error("Sincronização cancelada pelo usuário.");
  }

  const ffmpeg = getFfmpegBinary();
  const args = buildInputArgs(opts);

  args.push(
    "-map",
    "0:a:0?",
    "-vn",
    "-sn",
    "-dn",
    "-ac",
    "1",
    "-ar",
    String(opts.sampleRate),
    "-f",
    "f32le",
    "pipe:1"
  );

  const pcmBuffer = await new Promise<Buffer>((resolve, reject) => {
    const proc = spawn(ffmpeg, args, { windowsHide: true });
    const chunks: Buffer[] = [];
    let stderr = "";
    let cancelled = false;

    const onAbort = () => {
      cancelled = true;
      try {
        proc.kill("SIGKILL");
      } catch {
        try {
          proc.kill();
        } catch {
          // Ignore already exited
        }
      }
      reject(new Error("Sincronização cancelada pelo usuário."));
    };

    opts.signal?.addEventListener("abort", onAbort, { once: true });

    proc.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
    proc.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    proc.on("error", (err) => {
      opts.signal?.removeEventListener("abort", onAbort);
      if (!cancelled) reject(err);
    });
    proc.on("close", (code) => {
      opts.signal?.removeEventListener("abort", onAbort);
      if (cancelled) return;
      if (code === 0) {
        resolve(Buffer.concat(chunks));
      } else {
        reject(new Error(`FFmpeg PCM decode failed (code ${code}): ${stderr.trim() || "Unknown error"}`));
      }
    });
  });

  const sampleCount = Math.floor(pcmBuffer.byteLength / 4);
  if (sampleCount === 0) return new Float32Array(0);
  if (pcmBuffer.byteOffset % 4 === 0) {
    return new Float32Array(pcmBuffer.buffer, pcmBuffer.byteOffset, sampleCount);
  }
  const copyBuf = new Uint8Array(sampleCount * 4);
  pcmBuffer.copy(copyBuf, 0, 0, sampleCount * 4);
  return new Float32Array(copyBuf.buffer);
}
