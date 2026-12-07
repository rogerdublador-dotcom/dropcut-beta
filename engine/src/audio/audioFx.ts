import { spawn } from "node:child_process";
import { mkdir, stat } from "node:fs/promises";
import path from "node:path";
import { getFfmpegBinary } from "./ffmpeg.js";

export type AudioFxPresetId =
  | "custom"
  | "voz-radio"
  | "delay-show"
  | "reverb-palco"
  | "presenca-vocal"
  | "bass-punch"
  | "limpar-abafado";

export interface EqBands {
  low60: number;
  lowMid250: number;
  mid1k: number;
  highMid4k: number;
  air10k: number;
}

export interface ProcessAudioFxRequest {
  inputPath?: string;
  mixPaths?: string[];
  preset: AudioFxPresetId;
  inSeconds?: number;
  outSeconds?: number;
  eq?: EqBands;
  delayMs?: number;
  delayMix?: number;
  reverbMix?: number;
}

function buildFilterChain(req: ProcessAudioFxRequest): string {
  const filters: string[] = [];

  // Always apply EQ if any band is non-zero (even alongside a preset!)
  const eq = req.eq;
  if (eq) {
    if (Math.abs(eq.low60) >= 0.3) filters.push(`equalizer=f=60:t=q:w=1.0:g=${eq.low60.toFixed(1)}`);
    if (Math.abs(eq.lowMid250) >= 0.3) filters.push(`equalizer=f=250:t=q:w=1.1:g=${eq.lowMid250.toFixed(1)}`);
    if (Math.abs(eq.mid1k) >= 0.3) filters.push(`equalizer=f=1000:t=q:w=1.1:g=${eq.mid1k.toFixed(1)}`);
    if (Math.abs(eq.highMid4k) >= 0.3) filters.push(`equalizer=f=4000:t=q:w=1.2:g=${eq.highMid4k.toFixed(1)}`);
    if (Math.abs(eq.air10k) >= 0.3) filters.push(`equalizer=f=10000:t=q:w=1.3:g=${eq.air10k.toFixed(1)}`);
  }

  if (req.preset === "voz-radio") {
    filters.push("highpass=f=380", "lowpass=f=2400", "acompressor=threshold=-18dB:ratio=4", "volume=1.35");
  } else if (req.preset === "delay-show") {
    const ms = Math.max(80, Math.min(700, req.delayMs ?? 260));
    const mix = Math.max(0.1, Math.min(0.8, (req.delayMix ?? 42) / 100));
    const echo2 = Math.round(ms * 2);
    const mix2 = Number((mix * 0.5).toFixed(2));
    filters.push(`aecho=0.8:0.85:${ms}|${echo2}:${mix.toFixed(2)}|${mix2}`);
  } else if (req.preset === "reverb-palco") {
    const rev = Math.max(0.1, Math.min(0.85, (req.reverbMix ?? 48) / 100));
    const r2 = Number((rev * 0.72).toFixed(2));
    const r3 = Number((rev * 0.45).toFixed(2));
    filters.push(`aecho=0.8:0.9:42|74|118:${rev.toFixed(2)}|${r2}|${r3}`);
  } else if (req.preset === "presenca-vocal") {
    filters.push(
      "highpass=f=90",
      "equalizer=f=3200:t=q:w=1.2:g=4.5",
      "equalizer=f=9000:t=q:w=1.4:g=3.2",
      "acompressor=threshold=-16dB:ratio=3"
    );
  } else if (req.preset === "bass-punch") {
    filters.push(
      "equalizer=f=65:t=q:w=1.1:g=6.5",
      "equalizer=f=125:t=q:w=1.2:g=3.5",
      "alimiter=limit=0.95"
    );
  } else if (req.preset === "limpar-abafado") {
    filters.push(
      "highpass=f=100",
      "equalizer=f=260:t=q:w=1.2:g=-4.0",
      "equalizer=f=4500:t=q:w=1.3:g=3.8"
    );
  }

  if (filters.length === 0) {
    filters.push("anull");
  } else {
    filters.push("alimiter=limit=0.96");
  }
  return filters.join(",");
}

async function resolveFxOutputPath(sourcePath: string, preset: string): Promise<string> {
  const base =
    path
      .basename(sourcePath, path.extname(sourcePath))
      .replace(/[^a-zA-Z0-9_-]+/g, "_")
      .slice(0, 32) || "audio";
  const tag = preset.toUpperCase().replace(/[^A-Z0-9]+/g, "_");
  const fileName = `${base}_${tag}_${Date.now().toString().slice(-4)}.wav`;

  const parentDir = path.dirname(sourcePath);
  const preferredDir = path.join(parentDir, "DropCut_FX");
  try {
    await stat(parentDir);
    await mkdir(preferredDir, { recursive: true });
    return path.join(preferredDir, fileName);
  } catch {
    const home = process.env.USERPROFILE || process.env.HOME || process.cwd();
    const fallbackDir = path.join(home, "Documents", "DropCut", "FX");
    await mkdir(fallbackDir, { recursive: true });
    return path.join(fallbackDir, fileName);
  }
}

export async function processAudioFx(req: ProcessAudioFxRequest): Promise<{ outputPath: string }> {
  const ffmpeg = getFfmpegBinary();
  const mixList = (req.mixPaths ?? []).filter(Boolean);
  const primaryInput = mixList[0] ?? req.inputPath;
  if (!primaryInput) {
    throw new Error("Nenhuma fonte de áudio informada.");
  }

  const outputPath = await resolveFxOutputPath(primaryInput, req.preset);
  const filterChain = buildFilterChain(req);
  const args: string[] = ["-y", "-hide_banner", "-loglevel", "error"];

  if (mixList.length > 1) {
    for (const p of mixList) {
      args.push("-i", p);
    }
    const labels = mixList.map((_, i) => `[${i}:a]`).join("");
    args.push(
      "-filter_complex",
      `${labels}amix=inputs=${mixList.length}:normalize=0,${filterChain}[outa]`,
      "-map",
      "[outa]"
    );
  } else {
    const hasRange =
      typeof req.inSeconds === "number" &&
      typeof req.outSeconds === "number" &&
      req.outSeconds > req.inSeconds;

    if (hasRange) {
      const inSec = Math.max(0, req.inSeconds!);
      const duration = Math.max(0.05, req.outSeconds! - inSec);
      const coarseSeek = Math.max(0, inSec - 2);
      const fineSeek = inSec - coarseSeek;
      if (coarseSeek > 0) args.push("-ss", coarseSeek.toFixed(4));
      args.push("-i", primaryInput);
      if (fineSeek > 0.001) args.push("-ss", fineSeek.toFixed(4));
      args.push("-t", duration.toFixed(4));
    } else {
      args.push("-i", primaryInput);
    }
    args.push("-vn", "-af", filterChain);
  }

  args.push("-ac", "2", "-ar", "44100", "-c:a", "pcm_s16le", outputPath);

  await new Promise<void>((resolve, reject) => {
    const proc = spawn(ffmpeg, args, { windowsHide: true });
    let stderr = "";
    proc.stderr.on("data", (d: Buffer) => {
      stderr += d.toString();
    });
    proc.on("error", reject);
    proc.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`FFmpeg FX erro (${code}): ${stderr.trim()}`));
    });
  });

  return { outputPath };
}
