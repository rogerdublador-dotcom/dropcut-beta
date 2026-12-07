import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { extractAudioToWav, extractMonoPcmFloat32 } from "./ffmpeg.js";

export interface BestPartCandidate {
  rank: number;
  label: string;
  reason: string;
  startSeconds: number;
  endSeconds: number;
  peakDropSeconds: number;
  score: number; // 0..100
}

export interface BestPartAnalysisResult {
  totalDurationSeconds: number;
  clipDurationSeconds: number;
  previewAudioPath: string;
  parts: BestPartCandidate[];
}

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 1;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor(sorted.length * p)));
  return sorted[idx] || 1e-6;
}

/**
 * Analyzes an audio/video file (or mixed stems) offline to locate the top 3 highest-impact
 * sections (climax drops, chorus hooks, high-energy build-ups) ideal for Aftermovie edits.
 */
export async function findBestMusicParts(opts: {
  inputPath?: string;
  mixPaths?: string[];
  inSeconds?: number;
  outSeconds?: number;
  clipDurationSeconds?: number;
}): Promise<BestPartAnalysisResult> {
  const sampleRate = 11025;
  const targetSource = opts.inputPath ?? opts.mixPaths?.[0];
  if (!targetSource) {
    throw new Error("Caminho do áudio não informado.");
  }

  let mono: Float32Array;
  if (opts.mixPaths && opts.mixPaths.length > 0 && !opts.inputPath) {
    const tracks = await Promise.all(
      opts.mixPaths.map((p) =>
        extractMonoPcmFloat32({
          inputPath: p,
          sampleRate,
          inSeconds: opts.inSeconds,
          outSeconds: opts.outSeconds,
        })
      )
    );
    const maxLen = tracks.reduce((m, t) => Math.max(m, t.length), 0);
    mono = new Float32Array(maxLen);
    const inv = 1 / Math.max(1, tracks.length * 0.7);
    for (const tr of tracks) {
      for (let i = 0; i < tr.length; i++) {
        mono[i] += tr[i] * inv;
      }
    }
  } else {
    mono = await extractMonoPcmFloat32({
      inputPath: targetSource,
      sampleRate,
      inSeconds: opts.inSeconds,
      outSeconds: opts.outSeconds,
    });
  }

  const totalDurationSeconds = mono.length / sampleRate;
  if (totalDurationSeconds < 2) {
    throw new Error("Áudio muito curto para encontrar a melhor parte.");
  }

  const desiredClipDur = Math.max(5, Math.min(120, Number(opts.clipDurationSeconds || 30)));
  const clipDur = Math.min(desiredClipDur, Math.max(2, totalDurationSeconds));

  // Always ensure a directly playable WAV preview path (also works if source was .mp4/.mov)
  let previewAudioPath = targetSource;
  if (!/\.wav$/i.test(targetSource) || typeof opts.inSeconds === "number" || !opts.inputPath) {
    const outDir = path.join(os.tmpdir(), "dropcut-engine", "bestpart");
    await mkdir(outDir, { recursive: true });
    previewAudioPath = path.join(outDir, `preview_${randomUUID().slice(0, 8)}.wav`);
    await extractAudioToWav({
      inputPath: targetSource,
      outputWavPath: previewAudioPath,
      inSeconds: opts.inSeconds,
      outSeconds: opts.outSeconds,
    });
  }

  // Extract 0.25s frames: RMS, Sub-bass (<160Hz IIR), Vocal/Brightness HF diff, Positive Flux
  const frameSec = 0.25;
  const hop = Math.max(256, Math.round(sampleRate * frameSec));
  const frameCount = Math.floor(mono.length / hop);

  const rmsArr: number[] = new Array(frameCount);
  const bassArr: number[] = new Array(frameCount);
  const brightArr: number[] = new Array(frameCount);
  const fluxArr: number[] = new Array(frameCount);

  // Simple 1-pole lowpass at ~160 Hz: alpha = dt / (rc + dt)
  const rc = 1 / (2 * Math.PI * 160);
  const dt = 1 / sampleRate;
  const alpha = dt / (rc + dt);
  let lp = 0;
  let prevSample = 0;

  for (let f = 0; f < frameCount; f++) {
    const start = f * hop;
    const end = start + hop;
    let sumSq = 0;
    let bassSq = 0;
    let brightSq = 0;

    for (let i = start; i < end; i++) {
      const s = mono[i];
      lp = lp + alpha * (s - lp);
      const hp = s - prevSample;
      prevSample = s;

      sumSq += s * s;
      bassSq += lp * lp;
      brightSq += hp * hp;
    }

    rmsArr[f] = Math.sqrt(sumSq / hop);
    bassArr[f] = Math.sqrt(bassSq / hop);
    brightArr[f] = Math.sqrt(brightSq / hop);
  }

  for (let f = 0; f < frameCount; f++) {
    const prevIdx = Math.max(0, f - 2);
    const prevBass = bassArr[prevIdx];
    const prevRms = rmsArr[prevIdx];
    const jump = Math.max(0, rmsArr[f] - prevRms) + Math.max(0, bassArr[f] - prevBass) * 1.4;
    fluxArr[f] = jump;
  }

  const p95Rms = Math.max(1e-5, percentile(rmsArr, 0.95));
  const p95Bass = Math.max(1e-5, percentile(bassArr, 0.95));
  const p95Bright = Math.max(1e-5, percentile(brightArr, 0.95));
  const p95Flux = Math.max(1e-5, percentile(fluxArr, 0.95));

  const nRms = rmsArr.map((v) => Math.min(1.15, v / p95Rms));
  const nBass = bassArr.map((v) => Math.min(1.15, v / p95Bass));
  const nBright = brightArr.map((v) => Math.min(1.15, v / p95Bright));
  const nFlux = fluxArr.map((v) => Math.min(1.15, v / p95Flux));

  const winFrames = Math.max(4, Math.min(frameCount, Math.round(clipDur / frameSec)));
  if (winFrames >= frameCount - 2) {
    const peakFrame = nFlux.indexOf(Math.max(...nFlux));
    return {
      totalDurationSeconds: Number(totalDurationSeconds.toFixed(2)),
      clipDurationSeconds: Number(totalDurationSeconds.toFixed(2)),
      previewAudioPath,
      parts: [
        {
          rank: 1,
          label: "Trecho Completo (Clímax)",
          reason: "Alta energia contínua + grave forte",
          startSeconds: 0,
          endSeconds: Number(totalDurationSeconds.toFixed(2)),
          peakDropSeconds: Number((peakFrame * frameSec).toFixed(2)),
          score: 95,
        },
      ],
    };
  }

  interface RawWindow {
    startFrame: number;
    score: number;
    dropScore: number;
    vocalScore: number;
    peakDropFrame: number;
  }

  const candidates: RawWindow[] = [];
  const stepFrames = 2; // 0.5s sliding resolution

  for (let start = 0; start <= frameCount - winFrames; start += stepFrames) {
    let sumRms = 0;
    let sumBass = 0;
    let sumBright = 0;
    let sumFlux = 0;
    let tailRms = 0;
    const tailCount = Math.max(2, Math.floor(winFrames * 0.2));
    const tailStart = start + winFrames - tailCount;

    let bestOpeningFlux = 0;
    let bestOpeningFrame = start;
    const openingEnd = Math.min(start + winFrames, start + Math.max(4, Math.floor(winFrames * 0.35)));

    for (let f = start; f < start + winFrames; f++) {
      sumRms += nRms[f];
      sumBass += nBass[f];
      sumBright += nBright[f];
      sumFlux += nFlux[f];
      if (f >= tailStart) tailRms += nRms[f];
      if (f <= openingEnd && nFlux[f] + nBass[f] * 0.4 > bestOpeningFlux) {
        bestOpeningFlux = nFlux[f] + nBass[f] * 0.4;
        bestOpeningFrame = f;
      }
    }

    const avgRms = sumRms / winFrames;
    const avgBass = sumBass / winFrames;
    const avgBright = sumBright / winFrames;
    const avgFlux = sumFlux / winFrames;
    const avgTail = tailRms / tailCount;

    // Contrast bonus if the track surges near the opening of this window (classic buildup -> drop!)
    const preStart = Math.max(0, bestOpeningFrame - 6);
    let preEnergy = 0;
    const preLen = Math.max(1, bestOpeningFrame - preStart);
    for (let p = preStart; p < bestOpeningFrame; p++) {
      preEnergy += nRms[p];
    }
    const buildupContrast = Math.max(0, avgRms - preEnergy / preLen);

    const dropScore = avgBass * 0.48 + avgFlux * 0.32 + buildupContrast * 0.45;
    const vocalScore = avgBright * 0.55 + avgRms * 0.45;
    const tailPenalty = avgTail < 0.25 ? 0.12 : 0;

    const total =
      avgRms * 0.34 +
      avgBass * 0.28 +
      avgBright * 0.18 +
      avgFlux * 0.12 +
      Math.min(0.22, buildupContrast * 0.25) -
      tailPenalty;

    candidates.push({
      startFrame: start,
      score: total,
      dropScore,
      vocalScore,
      peakDropFrame: bestOpeningFrame,
    });
  }

  candidates.sort((a, b) => b.score - a.score);

  const selected: RawWindow[] = [];
  const minSepFrames = Math.max(16, Math.round(winFrames * 0.55));
  for (const cand of candidates) {
    if (selected.every((s) => Math.abs(s.startFrame - cand.startFrame) >= minSepFrames)) {
      selected.push(cand);
      if (selected.length >= 3) break;
    }
  }

  const topScore = Math.max(0.25, selected[0]?.score ?? 1);
  const parts: BestPartCandidate[] = selected.map((w, idx) => {
    // Snap window start cleanly 1.25s before major opening drop when helpful
    let startSec = w.startFrame * frameSec;
    const peakDropSeconds = w.peakDropFrame * frameSec;
    if (peakDropSeconds - startSec > 4.5 && peakDropSeconds - 1.5 > 0) {
      startSec = Math.max(0, peakDropSeconds - 1.5);
    }
    const endSec = Math.min(totalDurationSeconds, startSec + clipDur);

    const normalizedPct = Math.round(Math.min(99, Math.max(62, (w.score / topScore) * 97 - idx * 3)));

    const isDropHeavy = w.dropScore >= w.vocalScore * 0.92;
    const label =
      idx === 0
        ? isDropHeavy
          ? "Drop Principal (Clímax)"
          : "Refrão Explosivo (Principal)"
        : idx === 1
          ? "Alta Energia / Virada"
          : "Trecho Épico Alternativo";

    const reason = isDropHeavy
      ? "Grave forte + virada de drop no início"
      : "Voz/refrão em destaque com energia alta";

    return {
      rank: idx + 1,
      label,
      reason,
      startSeconds: Number(startSec.toFixed(2)),
      endSeconds: Number(endSec.toFixed(2)),
      peakDropSeconds: Number(peakDropSeconds.toFixed(2)),
      score: normalizedPct,
    };
  });

  return {
    totalDurationSeconds: Number(totalDurationSeconds.toFixed(2)),
    clipDurationSeconds: Number(clipDur.toFixed(2)),
    previewAudioPath,
    parts,
  };
}
