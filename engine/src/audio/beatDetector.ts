export interface DetectedBeat {
  timeSeconds: number;
  strength: number;
  kind: "drop" | "beat";
}

export interface BeatAnalysisResult {
  bpm: number;
  durationSeconds: number;
  beats: DetectedBeat[];
}

export type BeatGridSubdivision = "beat" | "half" | "bar";

/**
 * Estimates BPM (or uses manualBpm), aligns a rhythmic phase grid to the
 * strongest bass/onset transients, and returns quantized beat/drop timestamps.
 */
export function detectBeats(
  channels: Float32Array[],
  sampleRate: number,
  options: {
    sensitivity?: number;
    onlyDrops?: boolean;
    subdivision?: BeatGridSubdivision;
    manualBpm?: number;
  } = {}
): BeatAnalysisResult {
  const sensitivity = Math.max(0.1, Math.min(1.0, options.sensitivity ?? 0.55));
  const subdivision: BeatGridSubdivision = options.subdivision ?? "beat";
  const numFrames = channels[0]?.length ?? 0;
  const durationSeconds = numFrames / sampleRate;

  if (numFrames < sampleRate * 0.5) {
    return { bpm: 0, durationSeconds, beats: [] };
  }

  // Downmix to mono
  const mono = new Float32Array(numFrames);
  const chCount = channels.length;
  for (let ch = 0; ch < chCount; ch++) {
    const src = channels[ch];
    for (let i = 0; i < numFrames; i++) {
      mono[i] += src[i] / chCount;
    }
  }

  // 1-pole low-pass (~165 Hz) to emphasize kick/bass transients
  const rc = 1 / (2 * Math.PI * 165);
  const dt = 1 / sampleRate;
  const alpha = dt / (rc + dt);
  const lowMono = new Float32Array(numFrames);
  let prevLow = 0;
  for (let i = 0; i < numFrames; i++) {
    prevLow = prevLow + alpha * (mono[i] - prevLow);
    lowMono[i] = prevLow;
  }

  const hopSize = 512;
  const winSize = 1024;
  const envLen = Math.max(1, Math.floor((numFrames - winSize) / hopSize));
  const energy = new Float32Array(envLen);

  for (let f = 0; f < envLen; f++) {
    const start = f * hopSize;
    let sumFull = 0;
    let sumLow = 0;
    for (let j = 0; j < winSize; j++) {
      const s = mono[start + j];
      const l = lowMono[start + j];
      sumFull += s * s;
      sumLow += l * l;
    }
    energy[f] = Math.sqrt(sumLow / winSize) * 0.72 + Math.sqrt(sumFull / winSize) * 0.28;
  }

  const flux = new Float32Array(envLen);
  let maxFlux = 1e-6;
  for (let f = 1; f < envLen; f++) {
    const diff = energy[f] - energy[f - 1];
    flux[f] = diff > 0 ? diff : 0;
    if (flux[f] > maxFlux) maxFlux = flux[f];
  }

  const envRate = sampleRate / hopSize;
  const bpm =
    options.manualBpm && options.manualBpm >= 50 && options.manualBpm <= 220
      ? Math.round(options.manualBpm * 10) / 10
      : estimateBpm(flux, envRate);

  if (bpm <= 0) {
    return { bpm: 0, durationSeconds: Number(durationSeconds.toFixed(3)), beats: [] };
  }

  // Find best grid phase alignment (0 .. beatPeriodSec) maximizing onset energy
  const beatPeriodSec = 60 / bpm;
  const phaseStepSec = 0.01;
  let bestPhaseSec = 0;
  let bestPhaseScore = -1;

  for (let ph = 0; ph < beatPeriodSec; ph += phaseStepSec) {
    let score = 0;
    for (let t = ph; t < Math.min(durationSeconds, 45); t += beatPeriodSec) {
      const centerFrame = Math.round(t * envRate);
      for (let off = -2; off <= 2; off++) {
        const idx = centerFrame + off;
        if (idx >= 0 && idx < flux.length) {
          score += flux[idx] * (off === 0 ? 1.0 : 0.45);
        }
      }
    }
    if (score > bestPhaseScore) {
      bestPhaseScore = score;
      bestPhaseSec = ph;
    }
  }

  // Build quantized beat grid and score each beat's local onset energy
  const rawGrid: Array<{ timeSeconds: number; strength: number; index: number }> = [];
  let idxCounter = 0;
  for (let t = bestPhaseSec; t < durationSeconds - 0.03; t += beatPeriodSec) {
    const f = Math.round(t * envRate);
    let localPeak = 0;
    for (let off = -3; off <= 3; off++) {
      const k = f + off;
      if (k >= 0 && k < flux.length && flux[k] > localPeak) {
        localPeak = flux[k];
      }
    }
    rawGrid.push({
      timeSeconds: Number(t.toFixed(3)),
      strength: Number(Math.min(1, localPeak / maxFlux).toFixed(3)),
      index: idxCounter++,
    });
  }

  const strengths = rawGrid.map((g) => g.strength).sort((a, b) => a - b);
  const dropFloor =
    strengths.length > 0 ? strengths[Math.floor(strengths.length * (1 - sensitivity * 0.45))] : 0.35;

  const stepMod = subdivision === "bar" ? 4 : subdivision === "half" ? 2 : 1;

  const beats: DetectedBeat[] = [];
  for (const g of rawGrid) {
    const isBarStart = g.index % 4 === 0;
    const isDrop = (isBarStart && g.strength >= dropFloor * 0.85) || g.strength >= dropFloor;
    if (g.index % stepMod !== 0) continue;
    if (options.onlyDrops && !isDrop) continue;
    beats.push({
      timeSeconds: g.timeSeconds,
      strength: g.strength,
      kind: isDrop ? "drop" : "beat",
    });
  }

  return {
    bpm,
    durationSeconds: Number(durationSeconds.toFixed(3)),
    beats,
  };
}

function estimateBpm(flux: Float32Array, envRate: number): number {
  const minBpm = 75;
  const maxBpm = 172;
  const minLag = Math.floor((60 / maxBpm) * envRate);
  const maxLag = Math.ceil((60 / minBpm) * envRate);
  const limit = Math.min(flux.length, Math.round(envRate * 45));

  let bestLag = minLag;
  let bestScore = -1;

  for (let lag = minLag; lag <= maxLag; lag++) {
    let sum = 0;
    for (let i = 0; i < limit - lag; i++) {
      sum += flux[i] * flux[i + lag];
    }
    // Slight preference for common 110–145 BPM dance/aftermovie range to avoid half/double-time errors
    const candidateBpm = (60 * envRate) / lag;
    const prior = candidateBpm >= 100 && candidateBpm <= 150 ? 1.08 : 1.0;
    const weighted = sum * prior;
    if (weighted > bestScore) {
      bestScore = weighted;
      bestLag = lag;
    }
  }

  const rawBpm = (60 * envRate) / bestLag;
  return Math.round(rawBpm * 10) / 10;
}
