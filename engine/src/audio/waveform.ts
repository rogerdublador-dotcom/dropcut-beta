import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { getFfmpegBinary } from "./ffmpeg.js";

export interface WaveformData {
  peaks: number[];
  durationSeconds: number;
  fileSizeBytes: number;
  formatLabel: string;
}

const waveformCache = new Map<string, WaveformData>();

function runFfmpegMonoPcm(filePath: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const ffmpeg = getFfmpegBinary();
    const proc = spawn(
      ffmpeg,
      [
        "-hide_banner",
        "-loglevel",
        "error",
        "-i",
        filePath,
        "-vn",
        "-ac",
        "1",
        "-ar",
        "4000",
        "-f",
        "s16le",
        "pipe:1",
      ],
      { windowsHide: true }
    );

    const chunks: Buffer[] = [];
    let errText = "";
    proc.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
    proc.stderr.on("data", (chunk: Buffer) => {
      errText += chunk.toString("utf8");
    });
    proc.on("error", reject);
    proc.on("close", (code) => {
      if (code === 0 && chunks.length > 0) {
        resolve(Buffer.concat(chunks));
      } else if (chunks.length > 0) {
        resolve(Buffer.concat(chunks));
      } else {
        reject(new Error(errText.trim() || `ffmpeg exited with code ${code}`));
      }
    });
  });
}

/**
 * Extracts normalized waveform peak amplitudes (0..1) and file metadata from
 * any audio file using a single fast downsampled ffmpeg pass (cached in memory).
 */
export async function extractAudioWaveform(
  filePath: string,
  peakCount = 64
): Promise<WaveformData> {
  const count = Math.max(16, Math.min(128, Math.round(peakCount || 64)));
  const cacheKey = `${filePath}::${count}`;
  const cached = waveformCache.get(cacheKey);
  if (cached) return cached;

  const st = await fs.stat(filePath);
  const ext = path.extname(filePath).replace(".", "").toUpperCase() || "AUDIO";

  const pcm = await runFfmpegMonoPcm(filePath);
  const totalSamples = Math.floor(pcm.length / 2);
  const durationSeconds = totalSamples > 0 ? totalSamples / 4000 : 0;

  const rawPeaks: number[] = [];
  if (totalSamples <= 0) {
    for (let i = 0; i < count; i++) rawPeaks.push(0.15);
  } else {
    const step = totalSamples / count;
    for (let i = 0; i < count; i++) {
      const start = Math.floor(i * step);
      const end = Math.min(totalSamples, Math.max(start + 1, Math.floor((i + 1) * step)));
      let maxAbs = 0;
      // Sample stride keeps computation <2ms even on 10-minute files
      const stride = Math.max(1, Math.floor((end - start) / 180));
      for (let s = start; s < end; s += stride) {
        const amp = Math.abs(pcm.readInt16LE(s * 2)) / 32768;
        if (amp > maxAbs) maxAbs = amp;
      }
      rawPeaks.push(maxAbs);
    }
  }

  const maxPeak = rawPeaks.reduce((m, v) => (v > m ? v : m), 0);
  const peaks = rawPeaks.map((v) => {
    const norm = maxPeak > 0.01 ? v / maxPeak : v;
    return Number(Math.max(0.08, Math.min(1, norm)).toFixed(3));
  });

  const data: WaveformData = {
    peaks,
    durationSeconds: Number(durationSeconds.toFixed(2)),
    fileSizeBytes: st.size,
    formatLabel: ext,
  };

  if (waveformCache.size >= 200) {
    const firstKey = waveformCache.keys().next().value;
    if (firstKey) waveformCache.delete(firstKey);
  }
  waveformCache.set(cacheKey, data);
  return data;
}
