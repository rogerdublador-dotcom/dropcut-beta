import os from "node:os";
import { extractMonoPcmFloat32 } from "./ffmpeg.js";

export interface MulticamClipInput {
  id: string;
  name: string;
  trackIndex: number;
  mediaPath: string;
  inSeconds: number;
  outSeconds: number;
  sequenceStartSeconds: number;
}

export interface MulticamSyncedClip {
  id: string;
  name: string;
  trackIndex: number;
  oldStartSeconds: number;
  newStartSeconds: number;
  deltaSeconds: number;
  durationSeconds: number;
  confidence: number; // 0..100
  matched: boolean;
  note: string;
}

export interface MulticamSyncResult {
  referenceTrackIndex: number;
  referenceClipName: string;
  globalShiftSeconds: number;
  syncedCount: number;
  results: MulticamSyncedClip[];
}

function nextPow2(n: number): number {
  let p = 1;
  while (p < n) p <<= 1;
  return p;
}

/**
 * In-place iterative Cooley-Tukey Radix-2 FFT.
 * `inverse = false` computes forward DFT; `inverse = true` computes normalized IFFT.
 */
function fft(re: Float64Array, im: Float64Array, inverse: boolean): void {
  const n = re.length;

  // Bit-reversal permutation
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    while (j & bit) {
      j ^= bit;
      bit >>= 1;
    }
    j ^= bit;
    if (i < j) {
      const tr = re[i];
      re[i] = re[j];
      re[j] = tr;
      const ti = im[i];
      im[i] = im[j];
      im[j] = ti;
    }
  }

  const sign = inverse ? 1 : -1;
  for (let len = 2; len <= n; len <<= 1) {
    const half = len >> 1;
    const ang = (sign * 2 * Math.PI) / len;
    const wlenRe = Math.cos(ang);
    const wlenIm = Math.sin(ang);

    for (let i = 0; i < n; i += len) {
      let wRe = 1;
      let wIm = 0;
      for (let j = 0; j < half; j++) {
        const uRe = re[i + j];
        const uIm = im[i + j];
        const vRe = re[i + j + half] * wRe - im[i + j + half] * wIm;
        const vIm = re[i + j + half] * wIm + im[i + j + half] * wRe;

        re[i + j] = uRe + vRe;
        im[i + j] = uIm + vIm;
        re[i + j + half] = uRe - vRe;
        im[i + j + half] = uIm - vIm;

        const nextWRe = wRe * wlenRe - wIm * wlenIm;
        wIm = wRe * wlenIm + wIm * wlenRe;
        wRe = nextWRe;
      }
    }
  }

  if (inverse) {
    const inv = 1 / n;
    for (let i = 0; i < n; i++) {
      re[i] *= inv;
      im[i] *= inv;
    }
  }
}

const COARSE_ENV_HZ = 50;

/**
 * Computes fast energy envelope at 50 Hz (20ms steps) using high-passed onset emphasis
 * so steady background rumble does not mask musical rhythm & speech transients.
 */
function buildEnvelope50Hz(pcm: Float32Array, sampleRate: number): Float32Array {
  const step = Math.max(1, Math.round(sampleRate / COARSE_ENV_HZ));
  const len = Math.floor(pcm.length / step);
  const env = new Float32Array(len);
  let prev = 0;

  for (let i = 0; i < len; i++) {
    const start = i * step;
    const end = start + step;
    let sumSq = 0;
    for (let j = start; j < end; j++) {
      const hp = pcm[j] - prev * 0.92;
      prev = pcm[j];
      sumSq += hp * hp;
    }
    env[i] = Math.sqrt(sumSq / step);
  }

  // Subtract local 2-second mean so envelope correlates sharp rhythmic/vocal contours
  const meanWin = COARSE_ENV_HZ; // +/-1s
  const prefix = new Float64Array(len + 1);
  for (let i = 0; i < len; i++) prefix[i + 1] = prefix[i] + env[i];
  const zeroMean = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    const a = Math.max(0, i - meanWin);
    const b = Math.min(len, i + meanWin);
    const avg = (prefix[b] - prefix[a]) / Math.max(1, b - a);
    zeroMean[i] = env[i] - avg;
  }
  return zeroMean;
}

function buildPrefixSq(arr: Float32Array): Float64Array {
  const pref = new Float64Array(arr.length + 1);
  for (let i = 0; i < arr.length; i++) {
    const v = arr[i];
    pref[i + 1] = pref[i] + v * v;
  }
  return pref;
}

interface PreparedRef {
  clip: MulticamClipInput;
  pcm: Float32Array;
  env: Float32Array;
  prefRefSq: Float64Array;
  fftCache: Map<number, { rRe: Float64Array; rIm: Float64Array }>;
}

/**
 * Finds top coarse lag offsets (in seconds, ref relative to target start) using
 * cached FFT cross-correlation over 50 Hz envelopes and allocation-free bucket peak scanning.
 */
function findTopCoarseLags(
  ref: PreparedRef,
  tgtEnv: Float32Array,
  prefTgtSq: Float64Array,
  topK = 4
): Array<{ lagSec: number; score: number }> {
  const nRef = ref.env.length;
  const nTgt = tgtEnv.length;
  if (nRef < 25 || nTgt < 25) return [{ lagSec: 0, score: 0 }];

  const m = nextPow2(nRef + nTgt);
  let refSpec = ref.fftCache.get(m);
  if (!refSpec) {
    const rRe = new Float64Array(m);
    const rIm = new Float64Array(m);
    rRe.set(ref.env);
    fft(rRe, rIm, false);
    refSpec = { rRe, rIm };
    ref.fftCache.set(m, refSpec);
  }

  const tRe = new Float64Array(m);
  const tIm = new Float64Array(m);
  tRe.set(tgtEnv);
  fft(tRe, tIm, false);

  const { rRe, rIm } = refSpec;
  const cRe = new Float64Array(m);
  const cIm = new Float64Array(m);
  for (let i = 0; i < m; i++) {
    cRe[i] = rRe[i] * tRe[i] + rIm[i] * tIm[i];
    cIm[i] = rIm[i] * tRe[i] - rRe[i] * tIm[i];
  }
  fft(cRe, cIm, true);

  const minOverlap = Math.min(nRef, nTgt, COARSE_ENV_HZ * 3); // >= 3s overlap
  const kMin = -nTgt + minOverlap;
  const kMax = nRef - minOverlap;
  if (kMax < kMin) return [{ lagSec: 0, score: 0 }];

  // Scan once into coarse 2.5s buckets (zero heap allocation during k-loop)
  const minSepBins = Math.round(COARSE_ENV_HZ * 2.5);
  const bucketWidth = Math.max(1, Math.floor(minSepBins / 2));
  const numBuckets = Math.floor((kMax - kMin) / bucketWidth) + 1;
  const bScore = new Float64Array(numBuckets);
  const bLag = new Int32Array(numBuckets);
  const prefRefSq = ref.prefRefSq;

  for (let k = kMin; k <= kMax; k++) {
    const idx = k >= 0 ? k : m + k;
    const rawCorr = cRe[idx];
    if (rawCorr <= 0) continue;

    const rStart = k > 0 ? k : 0;
    const tStart = k < 0 ? -k : 0;
    const refAvail = nRef - rStart;
    const tgtAvail = nTgt - tStart;
    const overlapLen = refAvail < tgtAvail ? refAvail : tgtAvail;
    if (overlapLen < minOverlap) continue;

    const eRef = prefRefSq[rStart + overlapLen] - prefRefSq[rStart];
    const eTgt = prefTgtSq[tStart + overlapLen] - prefTgtSq[tStart];
    const denom = Math.sqrt(eRef * eTgt + 1e-12);
    const norm = rawCorr / denom;

    const bIdx = Math.floor((k - kMin) / bucketWidth);
    if (norm > bScore[bIdx]) {
      bScore[bIdx] = norm;
      bLag[bIdx] = k;
    }
  }

  // Collect positive bucket winners and select top-K well-separated peaks
  const bucketWinners: Array<{ lagSamples: number; score: number }> = [];
  for (let b = 0; b < numBuckets; b++) {
    if (bScore[b] > 0) {
      bucketWinners.push({ lagSamples: bLag[b], score: bScore[b] });
    }
  }
  bucketWinners.sort((a, b) => b.score - a.score);

  const chosen: Array<{ lagSec: number; score: number }> = [];
  for (const c of bucketWinners) {
    if (chosen.every((prev) => Math.abs(prev.lagSec * COARSE_ENV_HZ - c.lagSamples) > minSepBins)) {
      chosen.push({ lagSec: c.lagSamples / COARSE_ENV_HZ, score: c.score });
      if (chosen.length >= topK) break;
    }
  }
  return chosen.length > 0 ? chosen : [{ lagSec: 0, score: 0 }];
}

/**
 * Picks the most energetic <= 24s segment inside a PCM signal for clean fine GCC-PHAT alignment.
 */
function pickActiveSlice(
  pcm: Float32Array,
  sampleRate: number,
  sliceSeconds = 24
): { startSample: number; slice: Float32Array } {
  const sliceLen = Math.min(pcm.length, Math.round(sliceSeconds * sampleRate));
  if (sliceLen >= pcm.length) {
    return { startSample: 0, slice: pcm };
  }

  const hop = Math.round(sampleRate * 1.0);
  const blockLen = Math.round(sampleRate * 1.0);
  const nBlocks = Math.floor(pcm.length / hop);
  const energies = new Float64Array(nBlocks);

  for (let b = 0; b < nBlocks; b++) {
    const s = b * hop;
    const e = Math.min(pcm.length, s + blockLen);
    let sq = 0;
    for (let i = s; i < e; i++) sq += pcm[i] * pcm[i];
    energies[b] = sq / Math.max(1, e - s);
  }

  const winBlocks = Math.max(1, Math.floor(sliceLen / hop));
  let bestB = 0;
  let bestSum = -1;
  let running = 0;
  for (let b = 0; b < nBlocks; b++) {
    running += energies[b];
    if (b >= winBlocks) running -= energies[b - winBlocks];
    if (b >= winBlocks - 1 && running > bestSum) {
      bestSum = running;
      bestB = b - winBlocks + 1;
    }
  }

  const startSample = Math.max(0, Math.min(pcm.length - sliceLen, bestB * hop));
  return { startSample, slice: pcm.subarray(startSample, startSample + sliceLen) };
}

/**
 * Performs GCC-PHAT fine waveform alignment inside a +-5s window around a coarse lag estimate.
 * Returns sub-millisecond refined lag (sec) and peak-to-noise sharpness confidence.
 */
function refineLagGccPhat(
  refPcm: Float32Array,
  tgtSlice: Float32Array,
  tgtSliceStartSec: number,
  sampleRate: number,
  coarseLagSec: number
): { lagSec: number; sharpness: number; confidence: number } {
  const expectedRefStartSec = coarseLagSec + tgtSliceStartSec;
  const searchMarginSec = 5.0;
  const winStartSec = Math.max(0, expectedRefStartSec - searchMarginSec);
  const winEndSec = Math.min(
    refPcm.length / sampleRate,
    expectedRefStartSec + tgtSlice.length / sampleRate + searchMarginSec
  );

  const winStartSample = Math.floor(winStartSec * sampleRate);
  const winEndSample = Math.ceil(winEndSec * sampleRate);
  const refWindow = refPcm.subarray(winStartSample, Math.max(winStartSample + 1, winEndSample));
  if (refWindow.length < sampleRate * 0.5 || tgtSlice.length < sampleRate * 0.5) {
    return { lagSec: coarseLagSec, sharpness: 0, confidence: 0 };
  }

  const m = nextPow2(refWindow.length + tgtSlice.length);
  const rRe = new Float64Array(m);
  const rIm = new Float64Array(m);
  const tRe = new Float64Array(m);
  const tIm = new Float64Array(m);

  rRe.set(refWindow);
  tRe.set(tgtSlice);

  fft(rRe, rIm, false);
  fft(tRe, tIm, false);

  // Cross-spectrum with GCC-PHAT whitening (boosts sharp phase alignment, rejects room reverb!)
  const cRe = new Float64Array(m);
  const cIm = new Float64Array(m);
  for (let i = 0; i < m; i++) {
    const xr = rRe[i] * tRe[i] + rIm[i] * tIm[i];
    const xi = rIm[i] * tRe[i] - rRe[i] * tIm[i];
    const mag = Math.hypot(xr, xi) + 1e-9;
    cRe[i] = xr / mag;
    cIm[i] = xi / mag;
  }
  fft(cRe, cIm, true);

  let peakVal = -Infinity;
  let peakIdx = 0;
  let sumSq = 0;
  const maxAllowedPos = refWindow.length;
  const minAllowedNeg = m - tgtSlice.length;

  for (let i = 0; i < m; i++) {
    if (i > maxAllowedPos && i < minAllowedNeg) continue;
    const v = cRe[i];
    sumSq += v * v;
    if (v > peakVal) {
      peakVal = v;
      peakIdx = i;
    }
  }

  const validSamples = Math.max(1, maxAllowedPos + (m - minAllowedNeg));
  const rmsNoise = Math.sqrt(sumSq / validSamples) + 1e-12;
  const sharpness = peakVal / rmsNoise;

  const signedLagWin = peakIdx <= maxAllowedPos ? peakIdx : peakIdx - m;
  const refinedRefSliceStartSec = winStartSec + signedLagWin / sampleRate;
  const refinedLagSec = refinedRefSliceStartSec - tgtSliceStartSec;

  // Calibrated for 16s @ 2.4kHz GCC-PHAT sharpness
  const confidence = Math.round(Math.max(0, Math.min(99, ((sharpness - 3.9) / 13.5) * 100)));

  return { lagSec: refinedLagSec, sharpness, confidence };
}

export interface MulticamProgressInfo {
  progress: number;
  stage: string;
  activeClipId?: string;
  decodedClipIds: string[];
  alignedClipIds: string[];
}

/**
 * Aligns multiple camera/audio clips against a master reference track (Syncaila-style)
 * completely offline using two-stage FFT envelope + GCC-PHAT cross-correlation.
 */
export async function syncMulticamClips(opts: {
  referenceTrackIndex: number;
  clips: MulticamClipInput[];
  sequentialReferenceFromDisk?: boolean;
  signal?: AbortSignal;
  onProgress?: (info: MulticamProgressInfo) => void;
}): Promise<MulticamSyncResult> {
  const sampleRate = 2400;
  const checkCancelled = () => {
    if (opts.signal?.aborted) {
      throw new Error("Sincronização cancelada pelo usuário.");
    }
  };
  checkCancelled();

  const refClips = opts.clips
    .filter((c) => c.trackIndex === opts.referenceTrackIndex)
    .map((c) => ({ ...c }));

  if (!opts.sequentialReferenceFromDisk) {
    refClips.sort((a, b) => a.sequenceStartSeconds - b.sequenceStartSeconds);
  }

  if (refClips.length === 0) {
    throw new Error(`Track de referência A${opts.referenceTrackIndex + 1} não possui clipes.`);
  }

  // Parallel FFmpeg audio decoding across CPU cores (up to 8 concurrent workers)
  const pcmCache = new Map<string, Float32Array>();
  const mediaSegmentCache = new Map<string, Promise<Float32Array>>();
  const decodedClipIds: string[] = [];
  const alignedClipIds: string[] = [];
  const totalClips = opts.clips.length;
  const concurrency = Math.min(8, Math.max(4, os.cpus().length || 4), totalClips);

  let nextIdx = 0;
  let completedDecodeCount = 0;

  const emitDecodeProgress = (activeId?: string, activeName?: string) => {
    const pct = Math.max(2, Math.min(58, Math.round((completedDecodeCount / Math.max(1, totalClips)) * 58)));
    opts.onProgress?.({
      progress: pct,
      stage: activeName
        ? `Lendo áudio em paralelo (${completedDecodeCount}/${totalClips}): ${activeName}`
        : `Lendo áudios (${completedDecodeCount}/${totalClips})...`,
      activeClipId: activeId,
      decodedClipIds: [...decodedClipIds],
      alignedClipIds: [...alignedClipIds],
    });
  };

  emitDecodeProgress(opts.clips[0]?.id, opts.clips[0]?.name);

  const worker = async () => {
    while (true) {
      checkCancelled();
      const idx = nextIdx++;
      if (idx >= totalClips) break;
      const clip = opts.clips[idx];

      const segKey = `${clip.mediaPath.toLowerCase()}::${clip.inSeconds}::${clip.outSeconds}`;
      let p = mediaSegmentCache.get(segKey);
      if (!p) {
        p = extractMonoPcmFloat32({
          inputPath: clip.mediaPath,
          sampleRate,
          inSeconds: clip.inSeconds,
          outSeconds: clip.outSeconds,
          signal: opts.signal,
        });
        mediaSegmentCache.set(segKey, p);
      }

      const pcm = await p;
      checkCancelled();
      pcmCache.set(clip.id, pcm);
      decodedClipIds.push(clip.id);
      if (clip.trackIndex === opts.referenceTrackIndex) {
        alignedClipIds.push(clip.id);
      }
      completedDecodeCount += 1;
      emitDecodeProgress(clip.id, clip.name);
    }
  };

  await Promise.all(Array.from({ length: concurrency }, () => worker()));

  checkCancelled();
  opts.onProgress?.({
    progress: 60,
    stage: "Indexando assinaturas sonoras de referência...",
    decodedClipIds: [...decodedClipIds],
    alignedClipIds: [...alignedClipIds],
  });

  // When reference clips come raw from disk with start=0, stack multiple sequential takes end-to-end
  if (opts.sequentialReferenceFromDisk && refClips.length > 1) {
    let cursor = 0;
    for (const rc of refClips) {
      const pcm = pcmCache.get(rc.id)!;
      rc.sequenceStartSeconds = cursor;
      cursor += pcm.length / sampleRate;
    }
  }

  // Build envelopes & precomputed square prefix sums ONCE per reference clip
  const refData: PreparedRef[] = refClips.map((c) => {
    const pcm = pcmCache.get(c.id)!;
    const env = buildEnvelope50Hz(pcm, sampleRate);
    return {
      clip: c,
      pcm,
      env,
      prefRefSq: buildPrefixSq(env),
      fftCache: new Map(),
    };
  });

  const targetClips = opts.clips.filter((c) => c.trackIndex !== opts.referenceTrackIndex);
  interface PendingMatch {
    clip: MulticamClipInput;
    desiredStart: number;
    confidence: number;
    matched: boolean;
    note: string;
  }

  const pending: PendingMatch[] = [];

  for (let tIdx = 0; tIdx < targetClips.length; tIdx++) {
    checkCancelled();
    const clip = targetClips[tIdx];
    const pct = 62 + Math.round((tIdx / Math.max(1, targetClips.length)) * 35);
    opts.onProgress?.({
      progress: Math.min(97, pct),
      stage: `Sincronizando (${tIdx + 1}/${targetClips.length}): ${clip.name}`,
      activeClipId: clip.id,
      decodedClipIds: [...decodedClipIds],
      alignedClipIds: [...alignedClipIds],
    });

    // Cooperative yield every clip so HTTP status/cancel stays instant
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    checkCancelled();

    const tgtPcm = pcmCache.get(clip.id)!;
    if (tgtPcm.length < sampleRate * 1.5) {
      pending.push({
        clip,
        desiredStart: clip.sequenceStartSeconds,
        confidence: 0,
        matched: false,
        note: "Clipe muito curto (< 1.5s)",
      });
      alignedClipIds.push(clip.id);
      continue;
    }

    const tgtEnv = buildEnvelope50Hz(tgtPcm, sampleRate);
    const prefTgtSq = buildPrefixSq(tgtEnv);
    const { startSample: tgtSliceStart, slice: tgtSlice } = pickActiveSlice(tgtPcm, sampleRate, 16);
    const tgtSliceStartSec = tgtSliceStart / sampleRate;

    let bestOverall = {
      desiredStart: clip.sequenceStartSeconds,
      sharpness: 0,
      confidence: 0,
      coarseScore: 0,
    };

    let lockedEarly = false;
    for (const ref of refData) {
      if (lockedEarly) break;
      checkCancelled();
      const coarsePeaks = findTopCoarseLags(ref, tgtEnv, prefTgtSq, 4);
      for (const peak of coarsePeaks) {
        checkCancelled();
        const refined = refineLagGccPhat(
          ref.pcm,
          tgtSlice,
          tgtSliceStartSec,
          sampleRate,
          peak.lagSec
        );
        const combinedRank = refined.sharpness * (1 + Math.max(0, peak.score));
        const currentBestRank = bestOverall.sharpness * (1 + Math.max(0, bestOverall.coarseScore));
        if (combinedRank > currentBestRank) {
          bestOverall = {
            desiredStart: ref.clip.sequenceStartSeconds + refined.lagSec,
            sharpness: refined.sharpness,
            confidence: refined.confidence,
            coarseScore: peak.score,
          };
        }
        // Strong confident lock achieved -> skip weaker peaks & remaining refs
        if (refined.sharpness >= 12.5) {
          lockedEarly = true;
          break;
        }
      }
    }

    const isMatched =
      bestOverall.sharpness >= 4.7 ||
      (bestOverall.coarseScore >= 0.38 && bestOverall.sharpness >= 4.0);
    pending.push({
      clip,
      desiredStart: isMatched ? bestOverall.desiredStart : clip.sequenceStartSeconds,
      confidence: bestOverall.confidence,
      matched: isMatched,
      note: isMatched ? "Sincronizado por áudio" : "Áudio sem correspondência clara (mantido)",
    });
    alignedClipIds.push(clip.id);
  }

  checkCancelled();
  opts.onProgress?.({
    progress: 98,
    stage: "Finalizando posições na timeline...",
    decodedClipIds: [...decodedClipIds],
    alignedClipIds: [...alignedClipIds],
  });

  // Prevent negative timeline start times by shifting the whole group right if any clip starts < 0s
  let minDesired = refClips[0].sequenceStartSeconds;
  for (const r of refClips) minDesired = Math.min(minDesired, r.sequenceStartSeconds);
  for (const p of pending) {
    if (p.matched) minDesired = Math.min(minDesired, p.desiredStart);
  }
  const globalShiftSeconds = minDesired < 0 ? Math.abs(minDesired) : 0;

  const results: MulticamSyncedClip[] = [];

  for (const r of refClips) {
    const newStart = r.sequenceStartSeconds + globalShiftSeconds;
    const durSec = (pcmCache.get(r.id)?.length ?? 0) / sampleRate;
    results.push({
      id: r.id,
      name: r.name,
      trackIndex: r.trackIndex,
      oldStartSeconds: Number(r.sequenceStartSeconds.toFixed(4)),
      newStartSeconds: Number(newStart.toFixed(4)),
      deltaSeconds: Number((newStart - r.sequenceStartSeconds).toFixed(4)),
      durationSeconds: Number(durSec.toFixed(4)),
      confidence: 100,
      matched: true,
      note: "Referência Mestre",
    });
  }

  for (const p of pending) {
    const newStart = p.desiredStart + globalShiftSeconds;
    const durSec = (pcmCache.get(p.clip.id)?.length ?? 0) / sampleRate;
    results.push({
      id: p.clip.id,
      name: p.clip.name,
      trackIndex: p.clip.trackIndex,
      oldStartSeconds: Number(p.clip.sequenceStartSeconds.toFixed(4)),
      newStartSeconds: Number(newStart.toFixed(4)),
      deltaSeconds: Number((newStart - p.clip.sequenceStartSeconds).toFixed(4)),
      durationSeconds: Number(durSec.toFixed(4)),
      confidence: p.confidence,
      matched: p.matched,
      note: p.note,
    });
  }

  return {
    referenceTrackIndex: opts.referenceTrackIndex,
    referenceClipName: refClips[0].name,
    globalShiftSeconds: Number(globalShiftSeconds.toFixed(4)),
    syncedCount: pending.filter((p) => p.matched).length,
    results,
  };
}
