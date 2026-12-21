import os from "node:os";
import { readSonyXmlMetadata } from "../video/sonyXmlMetadata.js";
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

const ENV_HZ = 200; // 5ms ultra-crisp temporal envelope resolution

/**
 * Computes a 200 Hz log-compressed onset-flux + high-passed energy envelope (5ms steps).
 * Log compression equalizes dynamic range between clipped camera mics near PA speakers
 * and clean mixing-desk / recorder WAVs, locking onto sharp vocal/percussive transients.
 */
function buildOnsetEnvelope(pcm: Float32Array, sampleRate: number): Float32Array {
  const step = Math.max(1, Math.round(sampleRate / ENV_HZ));
  const len = Math.floor(pcm.length / step);
  if (len <= 0) return new Float32Array(0);

  const rawRms = new Float32Array(len);
  let prevSample = 0;

  for (let i = 0; i < len; i++) {
    const start = i * step;
    const end = start + step;
    let sumSq = 0;
    for (let j = start; j < end; j++) {
      const hp = pcm[j] - prevSample * 0.92;
      prevSample = pcm[j];
      sumSq += hp * hp;
    }
    const rms = Math.sqrt(sumSq / step);
    rawRms[i] = Math.log1p(18 * rms);
  }

  // Blend compressed energy + positive onset flux
  const onset = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    const diff = i > 0 ? Math.max(0, rawRms[i] - rawRms[i - 1]) : rawRms[0];
    onset[i] = 0.52 * rawRms[i] + 0.48 * diff * 2.4;
  }

  // Subtract local 2-second moving average so steady room/crowd rumble vanishes
  const meanWin = ENV_HZ; // +/-1s
  const prefix = new Float64Array(len + 1);
  for (let i = 0; i < len; i++) prefix[i + 1] = prefix[i] + onset[i];
  const zeroMean = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    const a = Math.max(0, i - meanWin);
    const b = Math.min(len, i + meanWin);
    const avg = (prefix[b] - prefix[a]) / Math.max(1, b - a);
    zeroMean[i] = onset[i] - avg;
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
 * cached FFT cross-correlation over 100 Hz onset envelopes, overlap confidence weighting,
 * and allocation-free bucket peak scanning.
 */
function findTopCoarseLags(
  ref: PreparedRef,
  tgtEnv: Float32Array,
  prefTgtSq: Float64Array,
  topK = 10
): Array<{ lagSec: number; score: number }> {
  const nRef = ref.env.length;
  const nTgt = tgtEnv.length;
  if (nRef < 40 || nTgt < 40) return [{ lagSec: 0, score: 0 }];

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

  const minOverlap = Math.min(nRef, nTgt, Math.round(ENV_HZ * 2.5)); // >= 2.5s overlap
  const kMin = -nTgt + minOverlap;
  const kMax = nRef - minOverlap;
  if (kMax < kMin) return [{ lagSec: 0, score: 0 }];

  // Scan once into 0.75s buckets so peaks >= 1.5s apart are cleanly resolved
  const minSepBins = Math.round(ENV_HZ * 1.5);
  const bucketWidth = Math.max(1, Math.floor(minSepBins / 2));
  const numBuckets = Math.floor((kMax - kMin) / bucketWidth) + 1;
  const bScore = new Float64Array(numBuckets);
  const bRawScore = new Float64Array(numBuckets);
  const bLag = new Int32Array(numBuckets);
  const prefRefSq = ref.prefRefSq;

  // Weight short edge overlaps slightly lower so tiny 2.5s edge noise cannot beat long full matches
  const desiredOverlap = Math.min(nRef, nTgt, ENV_HZ * 8);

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
    const overlapWeight = 0.65 + 0.35 * Math.min(1, overlapLen / Math.max(1, desiredOverlap));
    const weighted = norm * overlapWeight;

    const bIdx = Math.floor((k - kMin) / bucketWidth);
    if (weighted > bScore[bIdx]) {
      bScore[bIdx] = weighted;
      bRawScore[bIdx] = norm;
      bLag[bIdx] = k;
    }
  }

  const bucketWinners: Array<{ lagSamples: number; weighted: number; score: number }> = [];
  for (let b = 0; b < numBuckets; b++) {
    if (bScore[b] > 0) {
      bucketWinners.push({ lagSamples: bLag[b], weighted: bScore[b], score: bRawScore[b] });
    }
  }
  bucketWinners.sort((a, b) => b.weighted - a.weighted);

  const chosen: Array<{ lagSec: number; score: number }> = [];
  for (const c of bucketWinners) {
    if (chosen.every((prev) => Math.abs(prev.lagSec * ENV_HZ - c.lagSamples) > minSepBins)) {
      chosen.push({ lagSec: c.lagSamples / ENV_HZ, score: c.score });
      if (chosen.length >= topK) break;
    }
  }
  return chosen.length > 0 ? chosen : [{ lagSec: 0, score: 0 }];
}

/**
 * Picks up to `maxSlices` well-spaced, non-clipped, high-transient slices across a clip
 * so alignment does not rely on one potentially repetitive or crowd-noisy segment.
 */
function pickDiverseSlices(
  pcm: Float32Array,
  sampleRate: number,
  sliceSeconds = 14,
  maxSlices = 3
): Array<{ startSample: number; slice: Float32Array }> {
  const sliceLen = Math.min(pcm.length, Math.round(sliceSeconds * sampleRate));
  if (sliceLen >= pcm.length * 0.85) {
    return [{ startSample: 0, slice: pcm.subarray(0, sliceLen) }];
  }

  const hop = Math.round(sampleRate * 1.0);
  const blockLen = Math.round(sampleRate * 1.0);
  const nBlocks = Math.floor(pcm.length / hop);
  if (nBlocks <= 2) {
    return [{ startSample: 0, slice: pcm.subarray(0, sliceLen) }];
  }

  const transientEnergy = new Float64Array(nBlocks);
  for (let b = 0; b < nBlocks; b++) {
    const s = b * hop;
    const e = Math.min(pcm.length, s + blockLen);
    let hpSq = 0;
    let rawPeak = 0;
    let prev = s > 0 ? pcm[s - 1] : 0;
    for (let i = s; i < e; i++) {
      const x = pcm[i];
      const absX = Math.abs(x);
      if (absX > rawPeak) rawPeak = absX;
      const hp = x - prev * 0.94;
      prev = x;
      hpSq += hp * hp;
    }
    const rmsHp = Math.sqrt(hpSq / Math.max(1, e - s));
    // Slight penalty for heavily clipped blocks (peak >= 0.985) so clean transients win
    const clipPenalty = rawPeak >= 0.985 ? 0.65 : 1.0;
    transientEnergy[b] = rmsHp * clipPenalty;
  }

  const winBlocks = Math.max(1, Math.floor(sliceLen / hop));
  const candidates: Array<{ startBlock: number; score: number }> = [];
  let running = 0;
  for (let b = 0; b < nBlocks; b++) {
    running += transientEnergy[b];
    if (b >= winBlocks) running -= transientEnergy[b - winBlocks];
    if (b >= winBlocks - 1) {
      candidates.push({ startBlock: b - winBlocks + 1, score: running });
    }
  }
  candidates.sort((a, b) => b.score - a.score);

  const chosenBlocks: number[] = [];
  const minBlockGap = Math.max(winBlocks, Math.round(sliceSeconds * 0.9));
  for (const c of candidates) {
    if (chosenBlocks.every((cb) => Math.abs(cb - c.startBlock) >= minBlockGap)) {
      chosenBlocks.push(c.startBlock);
      if (chosenBlocks.length >= maxSlices) break;
    }
  }

  if (chosenBlocks.length === 0) chosenBlocks.push(0);
  chosenBlocks.sort((a, b) => a - b);

  return chosenBlocks.map((b) => {
    const startSample = Math.max(0, Math.min(pcm.length - sliceLen, b * hop));
    return { startSample, slice: pcm.subarray(startSample, startSample + sliceLen) };
  });
}

/**
 * Prepares a Hann-tapered, high-passed, zero-mean float64 slice for sharp GCC-PHAT.
 */
function prepareGccWindow(slice: Float32Array, applyHann: boolean): Float64Array {
  const n = slice.length;
  const out = new Float64Array(n);
  let mean = 0;
  let prev = 0;
  for (let i = 0; i < n; i++) {
    const hp = slice[i] - prev * 0.93;
    prev = slice[i];
    out[i] = hp;
    mean += hp;
  }
  mean /= Math.max(1, n);
  for (let i = 0; i < n; i++) {
    let v = out[i] - mean;
    if (applyHann && n > 16) {
      const taper = Math.min(1, i / (n * 0.04), (n - 1 - i) / (n * 0.04));
      if (taper < 1) {
        v *= 0.5 * (1 - Math.cos(Math.PI * taper));
      }
    }
    out[i] = v;
  }
  return out;
}

/**
 * Performs frequency-weighted GCC-PHAT fine alignment inside `+-searchMarginSec`
 * around `coarseLagSec`, with parabolic sub-sample peak interpolation (< 1ms precision).
 */
function refineLagGccPhat(
  refPcm: Float32Array,
  tgtSlice: Float32Array,
  tgtSliceStartSec: number,
  sampleRate: number,
  coarseLagSec: number,
  searchMarginSec = 4.0
): { lagSec: number; sharpness: number; psr: number } {
  const expectedRefStartSec = coarseLagSec + tgtSliceStartSec;
  const winStartSec = Math.max(0, expectedRefStartSec - searchMarginSec);
  const winEndSec = Math.min(
    refPcm.length / sampleRate,
    expectedRefStartSec + tgtSlice.length / sampleRate + searchMarginSec
  );

  const winStartSample = Math.floor(winStartSec * sampleRate);
  const winEndSample = Math.ceil(winEndSec * sampleRate);
  const refRaw = refPcm.subarray(winStartSample, Math.max(winStartSample + 1, winEndSample));
  if (refRaw.length < sampleRate * 0.5 || tgtSlice.length < sampleRate * 0.5) {
    return { lagSec: coarseLagSec, sharpness: 0, psr: 1 };
  }

  const refWindow = prepareGccWindow(refRaw, false);
  const tgtWindow = prepareGccWindow(tgtSlice, true);

  const m = nextPow2(refWindow.length + tgtWindow.length);
  const rRe = new Float64Array(m);
  const rIm = new Float64Array(m);
  const tRe = new Float64Array(m);
  const tIm = new Float64Array(m);

  rRe.set(refWindow);
  tRe.set(tgtWindow);

  fft(rRe, rIm, false);
  fft(tRe, tIm, false);

  // Band-limited GCC-PHAT at 12kHz: keep 120 Hz .. 5400 Hz for sharp vocals & drums
  const minBin = Math.max(1, Math.floor((120 * m) / sampleRate));
  const maxBin = Math.min(m >> 1, Math.ceil((5400 * m) / sampleRate));
  const halfM = m >> 1;

  const cRe = new Float64Array(m);
  const cIm = new Float64Array(m);
  for (let i = 0; i <= halfM; i++) {
    if (i < minBin || i > maxBin) continue;
    const xr = rRe[i] * tRe[i] + rIm[i] * tIm[i];
    const xi = rIm[i] * tRe[i] - rRe[i] * tIm[i];
    const mag = Math.hypot(xr, xi) + 1e-9;
    const vr = xr / mag;
    const vi = xi / mag;
    cRe[i] = vr;
    cIm[i] = vi;
    if (i > 0 && i < halfM) {
      cRe[m - i] = vr;
      cIm[m - i] = -vi;
    }
  }
  fft(cRe, cIm, true);

  let peakVal = -Infinity;
  let peakIdx = 0;
  let sumSq = 0;
  const maxAllowedPos = refWindow.length;
  const minAllowedNeg = m - tgtWindow.length;

  for (let i = 0; i < m; i++) {
    if (i > maxAllowedPos && i < minAllowedNeg) continue;
    const v = cRe[i];
    sumSq += v * v;
    if (v > peakVal) {
      peakVal = v;
      peakIdx = i;
    }
  }

  // Compute Peak-to-Second-Peak Ratio (excluding +/-35ms around main peak) to prevent ambiguous/false locks
  const exclSamples = Math.round(sampleRate * 0.035);
  let secondPeakVal = 0;
  for (let i = 0; i < m; i++) {
    if (i > maxAllowedPos && i < minAllowedNeg) continue;
    const distWrap = Math.min(Math.abs(i - peakIdx), m - Math.abs(i - peakIdx));
    if (distWrap <= exclSamples) continue;
    if (cRe[i] > secondPeakVal) secondPeakVal = cRe[i];
  }

  // Parabolic sub-sample refinement for < 0.15ms timing precision
  const prevIdx = (peakIdx - 1 + m) % m;
  const nextIdx = (peakIdx + 1) % m;
  const yL = cRe[prevIdx];
  const yC = peakVal;
  const yR = cRe[nextIdx];
  const denom = yL - 2 * yC + yR;
  let subOffset = 0;
  if (Math.abs(denom) > 1e-12) {
    subOffset = Math.max(-0.5, Math.min(0.5, (0.5 * (yL - yR)) / denom));
  }

  const validSamples = Math.max(1, maxAllowedPos + (m - minAllowedNeg));
  const rmsNoise = Math.sqrt(sumSq / validSamples) + 1e-12;
  const sharpness = peakVal / rmsNoise;
  const psr = secondPeakVal > 1e-9 ? peakVal / secondPeakVal : sharpness;

  const signedLagWin = (peakIdx <= maxAllowedPos ? peakIdx : peakIdx - m) + subOffset;
  const refinedRefSliceStartSec = winStartSec + signedLagWin / sampleRate;
  const refinedLagSec = refinedRefSliceStartSec - tgtSliceStartSec;

  return { lagSec: refinedLagSec, sharpness, psr };
}

function sharpnessToConfidence(sharpness: number, consensusCount: number, psr = 1.2): number {
  const base = ((sharpness - 3.6) / 13.5) * 88;
  const psrBonus = psr >= 1.45 ? 6 : psr >= 1.25 ? 3 : 0;
  const bonus = consensusCount >= 3 ? 14 : consensusCount === 2 ? 8 : 0;
  return Math.round(Math.max(0, Math.min(99, base + bonus + psrBonus)));
}

export interface MulticamProgressInfo {
  progress: number;
  stage: string;
  activeClipId?: string;
  decodedClipIds: string[];
  alignedClipIds: string[];
}

/**
 * Aligns multiple camera/audio clips against a master reference track (and performs
 * a second-pass bridge alignment against already-synced cameras for distant/missed takes)
 * using 8kHz multi-slice onset-flux FFT + band-limited GCC-PHAT with sub-sample precision.
 */
export async function syncMulticamClips(opts: {
  referenceTrackIndex: number;
  clips: MulticamClipInput[];
  sequentialReferenceFromDisk?: boolean;
  useXmlTimeFallback?: boolean;
  signal?: AbortSignal;
  onProgress?: (info: MulticamProgressInfo) => void;
}): Promise<MulticamSyncResult> {
  const sampleRate = 12000;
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
    const pct = Math.max(2, Math.min(54, Math.round((completedDecodeCount / Math.max(1, totalClips)) * 54)));
    opts.onProgress?.({
      progress: pct,
      stage: activeName
        ? `Lendo áudio HQ (12kHz) (${completedDecodeCount}/${totalClips}): ${activeName}`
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
    progress: 56,
    stage: "Indexando transientes sonoros HQ (200Hz)...",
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

  const buildPreparedRef = (clip: MulticamClipInput, seqStart: number): PreparedRef => {
    const pcm = pcmCache.get(clip.id)!;
    const env = buildOnsetEnvelope(pcm, sampleRate);
    return {
      clip: { ...clip, sequenceStartSeconds: seqStart },
      pcm,
      env,
      prefRefSq: buildPrefixSq(env),
      fftCache: new Map(),
    };
  };

  const refData: PreparedRef[] = refClips.map((c) => buildPreparedRef(c, c.sequenceStartSeconds));

  const alignClipAgainstPool = (
    clip: MulticamClipInput,
    pool: PreparedRef[],
    noteOnMatch: string
  ): {
    desiredStart: number;
    confidence: number;
    sharpness: number;
    consensusCount: number;
    coarseScore: number;
    matched: boolean;
    note: string;
  } => {
    const tgtPcm = pcmCache.get(clip.id)!;
    if (tgtPcm.length < sampleRate * 1.5) {
      return {
        desiredStart: clip.sequenceStartSeconds,
        confidence: 0,
        sharpness: 0,
        consensusCount: 0,
        coarseScore: 0,
        matched: false,
        note: "Clipe muito curto (< 1.5s)",
      };
    }

    const tgtEnv = buildOnsetEnvelope(tgtPcm, sampleRate);
    const prefTgtSq = buildPrefixSq(tgtEnv);
    const clipSec = tgtPcm.length / sampleRate;
    const dynSliceSec = clipSec >= 40 ? 12 : clipSec >= 18 ? 8 : clipSec >= 7 ? 4 : 12;
    const maxSlices = clipSec >= 45 ? 5 : clipSec >= 18 ? 4 : 3;
    const slices = pickDiverseSlices(tgtPcm, sampleRate, dynSliceSec, maxSlices);
    const secondaryAnchorIdx = slices.length >= 3 ? Math.floor(slices.length / 2) : -1;

    let bestRank = -1;
    let bestCandidate = {
      desiredStart: clip.sequenceStartSeconds,
      sharpness: 0,
      psr: 1.0,
      consensusCount: 0,
      confidence: 0,
      coarseScore: 0,
    };

    for (const ref of pool) {
      checkCancelled();
      const coarsePeaks = findTopCoarseLags(ref, tgtEnv, prefTgtSq, 10);

      // Deduplicate coarse peaks and verify against up to 2 diverse anchor slices
      const verifiedLags: Array<{
        lagSec: number;
        sharpness: number;
        psr: number;
        coarseScore: number;
        anchorIdx: number;
      }> = [];

      for (const peak of coarsePeaks) {
        checkCancelled();
        const r0 = refineLagGccPhat(
          ref.pcm,
          slices[0].slice,
          slices[0].startSample / sampleRate,
          sampleRate,
          peak.lagSec,
          4.0
        );
        verifiedLags.push({
          lagSec: r0.lagSec,
          sharpness: r0.sharpness,
          psr: r0.psr,
          coarseScore: peak.score,
          anchorIdx: 0,
        });

        if (secondaryAnchorIdx > 0 && r0.sharpness < 7.0) {
          const slSec = slices[secondaryAnchorIdx];
          const rMid = refineLagGccPhat(
            ref.pcm,
            slSec.slice,
            slSec.startSample / sampleRate,
            sampleRate,
            peak.lagSec,
            4.0
          );
          if (rMid.sharpness > r0.sharpness) {
            verifiedLags.push({
              lagSec: rMid.lagSec,
              sharpness: rMid.sharpness,
              psr: rMid.psr,
              coarseScore: peak.score,
              anchorIdx: secondaryAnchorIdx,
            });
          }
        }
      }

      verifiedLags.sort((a, b) => b.sharpness * Math.min(1.5, b.psr) - a.sharpness * Math.min(1.5, a.psr));
      const topToVerify: typeof verifiedLags = [];
      for (const cand of verifiedLags) {
        if (topToVerify.every((t) => Math.abs(t.lagSec - cand.lagSec) > 0.04)) {
          topToVerify.push(cand);
          if (topToVerify.length >= 4) break;
        }
      }

      for (const cand of topToVerify) {
        let consensusCount = cand.sharpness >= 4.5 ? 1 : 0;
        let sharpnessSum = cand.sharpness;
        let psrSum = cand.psr;
        let lagWeightedSum = cand.lagSec * cand.sharpness;
        let lagWeightSum = cand.sharpness;

        if (slices.length > 1 && cand.sharpness >= 4.1) {
          for (let sIdx = 0; sIdx < slices.length; sIdx++) {
            if (sIdx === cand.anchorIdx) continue;
            const sl = slices[sIdx];
            const slStartSec = sl.startSample / sampleRate;
            const rSub = refineLagGccPhat(
              ref.pcm,
              sl.slice,
              slStartSec,
              sampleRate,
              cand.lagSec,
              1.1
            );
            // Sub-frame consensus check (<= 22ms spread across distant segments)
            if (Math.abs(rSub.lagSec - cand.lagSec) <= 0.022 && rSub.sharpness >= 4.4) {
              consensusCount += 1;
              sharpnessSum += rSub.sharpness;
              psrSum += rSub.psr;
              lagWeightedSum += rSub.lagSec * rSub.sharpness;
              lagWeightSum += rSub.sharpness;
            }
          }
        }

        const avgSharpness = sharpnessSum / Math.max(1, consensusCount || 1);
        const avgPsr = psrSum / Math.max(1, consensusCount || 1);
        const finalLagSec = lagWeightSum > 0 ? lagWeightedSum / lagWeightSum : cand.lagSec;
        const consensusBoost =
          consensusCount >= 4
            ? 2.0
            : consensusCount === 3
              ? 1.75
              : consensusCount === 2
                ? 1.42
                : 1.0;
        const psrFactor = Math.min(1.45, Math.max(0.85, avgPsr * 0.9));
        const rank =
          avgSharpness * consensusBoost * psrFactor * (1 + Math.max(0, cand.coarseScore));

        if (rank > bestRank) {
          bestRank = rank;
          bestCandidate = {
            desiredStart: ref.clip.sequenceStartSeconds + finalLagSec,
            sharpness: avgSharpness,
            psr: avgPsr,
            consensusCount,
            confidence: sharpnessToConfidence(avgSharpness, consensusCount, avgPsr),
            coarseScore: cand.coarseScore,
          };
        }
      }

      // Only stop checking remaining reference clips when multi-slice consensus is overwhelming
      if (bestCandidate.consensusCount >= 3 && bestCandidate.sharpness >= 11.0 && bestCandidate.psr >= 1.35) {
        break;
      }
    }

    // Calibrated against 12kHz GCC-PHAT noise floor + Peak-to-Second-Peak verification
    const isMatched =
      (bestCandidate.consensusCount >= 2 && bestCandidate.sharpness >= 4.6 && bestCandidate.confidence >= 25) ||
      (bestCandidate.sharpness >= 7.0 && bestCandidate.psr >= 1.24) ||
      (bestCandidate.coarseScore >= 0.38 && bestCandidate.sharpness >= 5.8 && bestCandidate.psr >= 1.2);

    return {
      desiredStart: isMatched ? bestCandidate.desiredStart : clip.sequenceStartSeconds,
      confidence: isMatched ? bestCandidate.confidence : Math.min(35, bestCandidate.confidence),
      sharpness: bestCandidate.sharpness,
      consensusCount: bestCandidate.consensusCount,
      coarseScore: bestCandidate.coarseScore,
      matched: isMatched,
      note: isMatched
        ? `${noteOnMatch}${bestCandidate.consensusCount >= 2 ? ` • ${bestCandidate.consensusCount} trechos OK` : ""}`
        : "Não sincronizado (sem correspondência de áudio)",
    };
  };

  const targetClips = opts.clips.filter((c) => c.trackIndex !== opts.referenceTrackIndex);
  interface PendingMatch {
    clip: MulticamClipInput;
    desiredStart: number;
    confidence: number;
    matched: boolean;
    note: string;
  }

  const pending: PendingMatch[] = [];

  // Pass 1: Sync all target clips against the Master Reference track
  for (let tIdx = 0; tIdx < targetClips.length; tIdx++) {
    checkCancelled();
    const clip = targetClips[tIdx];
    const pct = 58 + Math.round((tIdx / Math.max(1, targetClips.length)) * 28);
    opts.onProgress?.({
      progress: Math.min(86, pct),
      stage: `Sincronizando (${tIdx + 1}/${targetClips.length}): ${clip.name}`,
      activeClipId: clip.id,
      decodedClipIds: [...decodedClipIds],
      alignedClipIds: [...alignedClipIds],
    });

    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    checkCancelled();

    const res = alignClipAgainstPool(clip, refData, "Sincronizado por áudio");
    pending.push({
      clip,
      desiredStart: res.desiredStart,
      confidence: res.confidence,
      matched: res.matched,
      note: res.note,
    });
    if (res.matched) {
      alignedClipIds.push(clip.id);
    }
  }

  // Pass 2 (Transitive Bridge Sync): Try aligning remaining unmatched clips against
  // high-confidence synced cameras (handles distant mics or takes recorded between master stops)
  const unmatchedIndices = pending
    .map((p, idx) => (!p.matched ? idx : -1))
    .filter((idx) => idx >= 0);

  if (unmatchedIndices.length > 0) {
    const bridgePool: PreparedRef[] = pending
      .filter((p) => p.matched && p.confidence >= 60 && (pcmCache.get(p.clip.id)?.length ?? 0) >= sampleRate * 4)
      .map((p) => buildPreparedRef(p.clip, p.desiredStart));

    if (bridgePool.length > 0) {
      for (let u = 0; u < unmatchedIndices.length; u++) {
        checkCancelled();
        const pIdx = unmatchedIndices[u];
        const item = pending[pIdx];
        const pct = 87 + Math.round((u / Math.max(1, unmatchedIndices.length)) * 10);
        opts.onProgress?.({
          progress: Math.min(97, pct),
          stage: `Verificação cruzada entre câmeras: ${item.clip.name}`,
          activeClipId: item.clip.id,
          decodedClipIds: [...decodedClipIds],
          alignedClipIds: [...alignedClipIds],
        });

        await new Promise<void>((resolve) => setTimeout(resolve, 0));
        checkCancelled();

        const bridgeRes = alignClipAgainstPool(item.clip, bridgePool, "Sincronizado via câmera");
        if (bridgeRes.matched) {
          pending[pIdx] = {
            clip: item.clip,
            desiredStart: bridgeRes.desiredStart,
            confidence: bridgeRes.confidence,
            matched: true,
            note: bridgeRes.note,
          };
        }
        alignedClipIds.push(item.clip.id);
      }
    } else {
      for (const idx of unmatchedIndices) {
        alignedClipIds.push(pending[idx].clip.id);
      }
    }
  }

  // Pass 3: Optional Sony XML CreationDate / Timecode metadata fallback & diagnostics for unmatched clips
  const stillUnmatched = pending
    .map((p, idx) => ({ p, idx }))
    .filter((x) => !x.p.matched);
  if (stillUnmatched.length > 0) {
    const refXml = refClips[0]?.mediaPath ? await readSonyXmlMetadata(refClips[0].mediaPath).catch(() => null) : null;
    for (const item of stillUnmatched) {
      const clipXml = item.p.clip.mediaPath ? await readSonyXmlMetadata(item.p.clip.mediaPath).catch(() => null) : null;
      if (!clipXml) continue;

      if (opts.useXmlTimeFallback && refXml && refXml.creationMs > 0 && clipXml.creationMs > 0) {
        const refOffsetSec = (clipXml.creationMs - refXml.creationMs) / 1000;
        if (Math.abs(refOffsetSec) <= 12 * 3600) {
          const desiredStart = refClips[0].sequenceStartSeconds + refOffsetSec - item.p.clip.inSeconds;
          pending[item.idx] = {
            clip: item.p.clip,
            desiredStart,
            confidence: 65,
            matched: true,
            note: `Sincronizado via XML Relógio (${clipXml.tcStartText || clipXml.modelName})`,
          };
          continue;
        }
      }

      pending[item.idx] = {
        ...item.p,
        note: `${item.p.note} • XML: ${clipXml.modelName || "Sony"}${clipXml.tcStartText ? ` TC ${clipXml.tcStartText}` : ""}`,
      };
    }
  }

  checkCancelled();
  opts.onProgress?.({
    progress: 98,
    stage: "Finalizando posições na timeline...",
    decodedClipIds: [...decodedClipIds],
    alignedClipIds: [...alignedClipIds],
  });

  // Prevent negative timeline start times by shifting the whole synced group right if any clip starts < 0s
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
    const newStart = p.matched ? p.desiredStart + globalShiftSeconds : p.clip.sequenceStartSeconds;
    const durSec = (pcmCache.get(p.clip.id)?.length ?? 0) / sampleRate;
    results.push({
      id: p.clip.id,
      name: p.clip.name,
      trackIndex: p.clip.trackIndex,
      oldStartSeconds: Number(p.clip.sequenceStartSeconds.toFixed(4)),
      newStartSeconds: Number(newStart.toFixed(4)),
      deltaSeconds: p.matched ? Number((newStart - p.clip.sequenceStartSeconds).toFixed(4)) : 0,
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
