import { access } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  ensureBuiltinSfxPack,
  listSfxItems,
  type BuiltinSfxCategory,
  type SfxItem,
} from "../audio/sfxLibrary.js";
import {
  parseVideoStreamMeta,
  resolveRotatedOutputPath,
  runFfmpegCapture,
  runFfmpegStreamRotate,
  type RotateAngle,
} from "./batchRotate.js";

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ORIENTATION_MODEL_PATH = path.resolve(
  __dirname,
  "..",
  "..",
  "assets",
  "models",
  "orientation_model_v2_0.9882.onnx"
);

export interface AutoEditClipInput {
  clipIndex: number;
  clipName: string;
  mediaPath: string;
  inPointSeconds: number;
  outPointSeconds: number;
}

export interface AutoEditPlannedCut {
  clipIndex: number;
  clipName: string;
  sourcePath: string;
  mediaPathToPlace: string;
  wasRotated: boolean;
  rotatedAngle: RotateAngle;
  inSeconds: number;
  outSeconds: number;
  durationSeconds: number;
  timelineStartSeconds: number;
  previewTimeSeconds: number;
  energyScore: number;
  reason: string;
  sfxAttached?: string;
}

export interface AutoEditPlannedSfx {
  sfxId: string;
  sfxName: string;
  category: string;
  filePath: string;
  timelineOffsetSeconds: number;
  trackOffset: number;
  reason: string;
}

export interface AutoEditJob {
  id: string;
  status: "queued" | "processing" | "done" | "error";
  progress: number;
  stage: string;
  rotatedCount: number;
  cuts: AutoEditPlannedCut[];
  sfxCues: AutoEditPlannedSfx[];
  totalDurationSeconds: number;
  gapSeconds: number;
  gapMode: "auto" | "fixed";
  error?: string;
  createdAt: number;
}

interface ClipMetaProbe {
  width: number;
  height: number;
  rotation: number;
  durationSeconds: number;
}

interface SampleBucket {
  timeSeconds: number;
  lumaMean: number;
  sharpness: number;
  motion: number;
  lumaJump: number;
  audioRms: number;
  audioBurst: number;
  score: number;
}

interface EvaluatedTakeSegment {
  clip: AutoEditClipInput;
  mediaPathToPlace: string;
  wasRotated: boolean;
  rotatedAngle: RotateAngle;
  inSeconds: number;
  outSeconds: number;
  durationSeconds: number;
  previewTimeSeconds: number;
  energyScore: number;
  lumaJumpPeak: number;
  audioBurstPeak: number;
  reason: string;
}

const DEFAULT_CUT_GAP_SECONDS = 0.28;
const MODEL_SIZE = 384;
const IMAGENET_MEAN = [0.485, 0.456, 0.406] as const;
const IMAGENET_STD = [0.229, 0.224, 0.225] as const;

type OrtModule = typeof import("onnxruntime-node");
type OrtSession = import("onnxruntime-node").InferenceSession;

let cachedOrientationSession: Promise<{ ort: OrtModule; session: OrtSession } | null> | null = null;

async function getOrientationModel(): Promise<{ ort: OrtModule; session: OrtSession } | null> {
  if (!cachedOrientationSession) {
    cachedOrientationSession = (async () => {
      try {
        await access(ORIENTATION_MODEL_PATH);
        const ortPath = require.resolve("onnxruntime-node", {
          paths: [path.resolve(__dirname, "..", "..")],
        });
        const ort = require(ortPath) as OrtModule;
        const session = await ort.InferenceSession.create(ORIENTATION_MODEL_PATH, {
          executionMode: "sequential",
        });
        return { ort, session };
      } catch {
        return null;
      }
    })();
  }
  return cachedOrientationSession;
}

function normalizeSignedRotateAngle(deg: number): RotateAngle {
  const norm = ((Math.round(deg) % 360) + 360) % 360;
  if (norm === 90) return 90;
  if (norm === 180) return 180;
  if (norm === 270) return -90;
  return 0;
}

function parseDurationSeconds(stderr: string): number {
  const m = stderr.match(/Duration:\s*(\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?/i);
  if (!m) return 0;
  const hh = Number(m[1]);
  const mm = Number(m[2]);
  const ss = Number(m[3]);
  const frac = m[4] ? Number(`0.${m[4]}`) : 0;
  return hh * 3600 + mm * 60 + ss + frac;
}

async function probeClipMeta(filePath: string): Promise<ClipMetaProbe> {
  const { stderr } = await runFfmpegCapture(["-noautorotate", "-i", filePath]);
  const meta = parseVideoStreamMeta(stderr);
  const durationSeconds = parseDurationSeconds(stderr);
  return {
    width: meta.width,
    height: meta.height,
    rotation: meta.rotation,
    durationSeconds,
  };
}

function softmax4(logits: ArrayLike<number>): [number, number, number, number] {
  const a0 = Number(logits[0] ?? 0);
  const a1 = Number(logits[1] ?? 0);
  const a2 = Number(logits[2] ?? 0);
  const a3 = Number(logits[3] ?? 0);
  const m = Math.max(a0, a1, a2, a3);
  const e0 = Math.exp(a0 - m);
  const e1 = Math.exp(a1 - m);
  const e2 = Math.exp(a2 - m);
  const e3 = Math.exp(a3 - m);
  const sum = e0 + e1 + e2 + e3 || 1;
  return [e0 / sum, e1 / sum, e2 / sum, e3 / sum];
}

function buildOrientationTensor(ort: OrtModule, rgb: Buffer): import("onnxruntime-node").Tensor {
  const pixels = MODEL_SIZE * MODEL_SIZE;
  const data = new Float32Array(3 * pixels);
  for (let i = 0; i < pixels; i++) {
    const base = i * 3;
    data[i] = (rgb[base] / 255 - IMAGENET_MEAN[0]) / IMAGENET_STD[0];
    data[pixels + i] = (rgb[base + 1] / 255 - IMAGENET_MEAN[1]) / IMAGENET_STD[1];
    data[pixels * 2 + i] = (rgb[base + 2] / 255 - IMAGENET_MEAN[2]) / IMAGENET_STD[2];
  }
  return new ort.Tensor("float32", data, [1, 3, MODEL_SIZE, MODEL_SIZE]);
}

/**
 * Evaluates each clip individually across 4 spread frames using the EfficientNetV2
 * orientation classifier (0°, 90° CW [-90], 180°, 90° CCW [+90]) and aligns the
 * clip rotation to stand upright and match the Premiere sequence aspect ratio.
 */
async function detectClipRotationForSequence(
  filePath: string,
  meta: ClipMetaProbe,
  rangeStart: number,
  rangeEnd: number,
  sequenceIsVertical: boolean
): Promise<{ finalTagAngle: RotateAngle; deltaAngle: RotateAngle; confidencePct: number }> {
  const curSignedRot = normalizeSignedRotateAngle(meta.rotation);
  const curTurned90 = curSignedRot === 90 || curSignedRot === -90;
  const effWidth = curTurned90 ? meta.height : meta.width;
  const effHeight = curTurned90 ? meta.width : meta.height;
  const curIsPortrait = effHeight > effWidth && effWidth > 0;

  if (effWidth <= 0 || effHeight <= 0) {
    return { finalTagAngle: curSignedRot, deltaAngle: 0, confidencePct: 0 };
  }

  const span = Math.max(0.4, rangeEnd - rangeStart);
  const sampleFractions = [0.2, 0.5, 0.8];
  const frameBytes = MODEL_SIZE * MODEL_SIZE * 3;

  const model = await getOrientationModel();
  let sum0 = 0; // upright (0 deg)
  let sumCW = 0; // needs 90 deg Clockwise -> FFmpeg display_rotation -90
  let sum180 = 0; // needs 180 deg flip
  let sumCCW = 0; // needs 90 deg Counter-Clockwise -> FFmpeg display_rotation +90
  let validFrames = 0;

  if (model) {
    const inputName = model.session.inputNames[0];
    const outputName = model.session.outputNames[0];

    // Extract all 3 orientation sample frames concurrently for 2-3x speedup per clip
    const rawFrames = await Promise.all(
      sampleFractions.map((frac) => {
        const t = rangeStart + span * frac;
        return runFfmpegCapture([
          "-ss",
          t.toFixed(2),
          "-i",
          filePath,
          "-vframes",
          "1",
          "-vf",
          `scale=${MODEL_SIZE + 32}:${MODEL_SIZE + 32}:force_original_aspect_ratio=increase,crop=${MODEL_SIZE}:${MODEL_SIZE}`,
          "-f",
          "rawvideo",
          "-pix_fmt",
          "rgb24",
          "-",
        ]);
      })
    );

    for (const { stdout } of rawFrames) {
      if (stdout.length < frameBytes) continue;
      const frameBuf = stdout.subarray(0, frameBytes);

      let lumaAcc = 0;
      for (let i = 0; i < frameBuf.length; i += 48) {
        lumaAcc += frameBuf[i];
      }
      const approxBrightness = lumaAcc / Math.max(1, Math.floor(frameBuf.length / 48));
      if (approxBrightness < 10 && validFrames > 0) continue;

      const tensor = buildOrientationTensor(model.ort, frameBuf);
      const outMap = await model.session.run({ [inputName]: tensor });
      const probs = softmax4(outMap[outputName].data as ArrayLike<number>);

      sum0 += probs[0];
      sumCW += probs[1];
      sum180 += probs[2];
      sumCCW += probs[3];
      validFrames += 1;
    }
  }

  if (validFrames === 0) {
    // Fallback if model missing or unreadable: only force upright for landscape in vertical seq
    if (sequenceIsVertical && !curIsPortrait) {
      return {
        finalTagAngle: normalizeSignedRotateAngle(curSignedRot - 90),
        deltaAngle: -90,
        confidencePct: 50,
      };
    }
    return { finalTagAngle: curSignedRot, deltaAngle: 0, confidencePct: 50 };
  }

  const p0 = sum0 / validFrames;
  const pCW = sumCW / validFrames;
  const p180 = sum180 / validFrames;
  const pCCW = sumCCW / validFrames;

  let deltaAngle: RotateAngle = 0;
  let chosenConf = p0;

  if (sequenceIsVertical) {
    if (!curIsPortrait) {
      // Clip is currently landscape (e.g. Sony A7 III 16:9 vertical without tag) inside a Vertical sequence.
      // Determine per-clip purely from neural scores whether -90 (CW) or +90 (CCW) stands it upright.
      if (p0 >= 0.84 && p0 > pCW + 0.5 && p0 > pCCW + 0.5) {
        // Genuinely filmed upright horizontally with overwhelming confidence
        deltaAngle = 0;
        chosenConf = p0;
      } else if (pCW >= pCCW) {
        deltaAngle = -90;
        chosenConf = pCW;
      } else {
        deltaAngle = 90;
        chosenConf = pCCW;
      }
    } else {
      // Already vertical aspect ratio matching sequence: only flip 180 if clearly upside-down
      if (p180 >= 0.62 && p180 > p0 + 0.18) {
        deltaAngle = 180;
        chosenConf = p180;
      } else {
        deltaAngle = 0;
        chosenConf = p0;
      }
    }
  } else {
    // Horizontal sequence (e.g. 16:9)
    const candidates: Array<{ ang: RotateAngle; prob: number }> = [
      { ang: 0, prob: p0 },
      { ang: -90, prob: pCW },
      { ang: 180, prob: p180 },
      { ang: 90, prob: pCCW },
    ];
    candidates.sort((a, b) => b.prob - a.prob);
    const best = candidates[0];
    if (best.ang !== 0 && best.prob >= 0.56 && best.prob > p0 + 0.12) {
      deltaAngle = best.ang;
      chosenConf = best.prob;
    }
  }

  if (deltaAngle === 0) {
    return {
      finalTagAngle: curSignedRot,
      deltaAngle: 0,
      confidencePct: Math.round(chosenConf * 100),
    };
  }

  const finalTagAngle = normalizeSignedRotateAngle(curSignedRot + deltaAngle);
  return {
    finalTagAngle,
    deltaAngle,
    confidencePct: Math.round(chosenConf * 100),
  };
}

/**
 * Generates an autorotated JPEG preview frame for the Auto Edit compact preview box.
 */
export async function getAutoEditThumbJpeg(
  filePath: string,
  timeSeconds: number
): Promise<Buffer> {
  await access(filePath);
  const { stdout } = await runFfmpegCapture([
    "-ss",
    Math.max(0, timeSeconds).toFixed(2),
    "-i",
    filePath,
    "-vframes",
    "1",
    "-vf",
    "scale=240:-2",
    "-q:v",
    "4",
    "-f",
    "image2pipe",
    "-vcodec",
    "mjpeg",
    "-",
  ]);
  return stdout;
}

/**
 * Re-rotates a take cleanly from its source media with a user-chosen absolute display angle
 * so the editor can adjust any clip right from the compact Auto Edit preview box.
 */
export async function overrideAutoEditClipRotation(params: {
  sourcePath: string;
  angle: RotateAngle;
}): Promise<{ updatedPath: string; rotatedAngle: RotateAngle }> {
  await access(params.sourcePath);
  const meta = await probeClipMeta(params.sourcePath);
  const origAngle = normalizeSignedRotateAngle(meta.rotation);

  if (params.angle === origAngle && params.angle === 0) {
    return { updatedPath: params.sourcePath, rotatedAngle: 0 };
  }

  const outPath = await resolveRotatedOutputPath(params.sourcePath, "second-folder");
  await runFfmpegStreamRotate(params.sourcePath, outPath, params.angle);
  return { updatedPath: outPath, rotatedAngle: params.angle };
}

async function sampleTakeBuckets(
  filePath: string,
  rangeStart: number,
  rangeEnd: number
): Promise<SampleBucket[]> {
  const span = Math.max(0.5, rangeEnd - rangeStart);
  const effectiveSpan = Math.min(span, 90);
  const scanStart =
    span > effectiveSpan ? rangeStart + (span - effectiveSpan) * 0.25 : rangeStart;
  const sampleFps = effectiveSpan > 40 ? 1 : 2;
  const stepSec = 1 / sampleFps;
  const w = 64;
  const h = 36;
  const frameBytes = w * h;

  const [videoOut, audioOut] = await Promise.all([
    runFfmpegCapture([
      "-ss",
      scanStart.toFixed(2),
      "-t",
      effectiveSpan.toFixed(2),
      "-i",
      filePath,
      "-vf",
      `fps=${sampleFps},scale=${w}:${h}:flags=area`,
      "-f",
      "rawvideo",
      "-pix_fmt",
      "gray",
      "-",
    ]),
    runFfmpegCapture([
      "-ss",
      scanStart.toFixed(2),
      "-t",
      effectiveSpan.toFixed(2),
      "-i",
      filePath,
      "-vn",
      "-ac",
      "1",
      "-ar",
      "8000",
      "-f",
      "f32le",
      "-",
    ]).catch(() => ({ stdout: Buffer.alloc(0), stderr: "" })),
  ]);

  const frameCount = Math.floor(videoOut.stdout.length / frameBytes);
  if (frameCount === 0) {
    return [
      {
        timeSeconds: scanStart,
        lumaMean: 100,
        sharpness: 12,
        motion: 12,
        lumaJump: 0,
        audioRms: 0.1,
        audioBurst: 1,
        score: 0.55,
      },
    ];
  }

  const audioFloats = Math.floor(audioOut.stdout.length / 4);
  const samplesPerBucket = Math.max(1, Math.round(8000 * stepSec));
  const rawAudioRms: number[] = [];
  for (let i = 0; i < frameCount; i++) {
    const aStart = i * samplesPerBucket;
    const aEnd = Math.min(audioFloats, aStart + samplesPerBucket);
    if (aEnd <= aStart) {
      rawAudioRms.push(0);
      continue;
    }
    let sumSq = 0;
    for (let s = aStart; s < aEnd; s++) {
      const sample = audioOut.stdout.readFloatLE(s * 4);
      sumSq += sample * sample;
    }
    rawAudioRms.push(Math.sqrt(sumSq / (aEnd - aStart)));
  }

  const nonZeroRms = rawAudioRms.filter((v) => v > 0.0005).sort((a, b) => a - b);
  const medianRms =
    nonZeroRms.length > 0 ? nonZeroRms[Math.floor(nonZeroRms.length * 0.5)] : 0.02;

  const buckets: SampleBucket[] = [];
  let prevFrame: Buffer | null = null;
  let prevLuma = 0;

  for (let f = 0; f < frameCount; f++) {
    const startOff = f * frameBytes;
    const frame = videoOut.stdout.subarray(startOff, startOff + frameBytes);

    let lumaSum = 0;
    let sharpSum = 0;
    let diffSum = 0;

    for (let y = 0; y < h; y++) {
      const rowOff = y * w;
      for (let x = 0; x < w; x++) {
        const px = frame[rowOff + x];
        lumaSum += px;
        if (x + 1 < w) sharpSum += Math.abs(frame[rowOff + x + 1] - px);
        if (y + 1 < h) sharpSum += Math.abs(frame[rowOff + w + x] - px);
        if (prevFrame) diffSum += Math.abs(px - prevFrame[rowOff + x]);
      }
    }

    const lumaMean = lumaSum / frameBytes;
    const sharpness = sharpSum / (frameBytes * 2);
    const motion = prevFrame ? diffSum / frameBytes : 8;
    const lumaJump = f > 0 ? Math.abs(lumaMean - prevLuma) : 0;
    prevFrame = frame;
    prevLuma = lumaMean;

    const rms = rawAudioRms[f] ?? 0;
    const audioBurst = medianRms > 0.0005 ? rms / medianRms : 1;

    const lumaHealth =
      lumaMean < 14
        ? 0.05
        : lumaMean > 246
          ? 0.35
          : Math.min(1, Math.max(0.2, (lumaMean - 14) / 110));

    const normMotion =
      motion <= 38
        ? Math.min(1, motion / 24)
        : Math.max(0.35, 1 - (motion - 38) / 55);
    const normSharpness = Math.min(1, sharpness / 22);
    const normAudio = Math.min(1, Math.max(0, (audioBurst - 0.85) / 1.8));
    const normFlash = Math.min(1, lumaJump / 30);

    const score =
      lumaHealth *
      (0.36 * normMotion + 0.32 * normSharpness + 0.18 * normAudio + 0.14 * normFlash + 0.08);

    buckets.push({
      timeSeconds: scanStart + f * stepSec,
      lumaMean,
      sharpness,
      motion,
      lumaJump,
      audioRms: rms,
      audioBurst,
      score: Math.min(1, Math.max(0, score)),
    });
  }

  return buckets;
}

function chooseAiHighlightsFromTake(
  clip: AutoEditClipInput,
  mediaPathToPlace: string,
  wasRotated: boolean,
  rotatedAngle: RotateAngle,
  meta: ClipMetaProbe,
  buckets: SampleBucket[]
): EvaluatedTakeSegment[] {
  const usableStart = Math.max(0, clip.inPointSeconds || 0);
  const clipOutValid =
    clip.outPointSeconds > usableStart + 0.4 ? clip.outPointSeconds : meta.durationSeconds;
  const usableEnd = Math.min(
    meta.durationSeconds > 0 ? meta.durationSeconds : clipOutValid,
    clipOutValid > 0 ? clipOutValid : meta.durationSeconds
  );
  const totalUsable = Math.max(0.8, usableEnd - usableStart);

  if (totalUsable <= 1.8) {
    return [
      {
        clip,
        mediaPathToPlace,
        wasRotated,
        rotatedAngle,
        inSeconds: usableStart,
        outSeconds: usableStart + totalUsable,
        durationSeconds: totalUsable,
        previewTimeSeconds: usableStart + totalUsable * 0.5,
        energyScore: buckets[0]?.score ?? 0.5,
        lumaJumpPeak: buckets[0]?.lumaJump ?? 0,
        audioBurstPeak: buckets[0]?.audioBurst ?? 1,
        reason: "Take curto aproveitado na íntegra",
      },
    ];
  }

  const smoothed = buckets.map((b, idx) => {
    const prev = buckets[Math.max(0, idx - 1)].score;
    const next = buckets[Math.min(buckets.length - 1, idx + 1)].score;
    return 0.25 * prev + 0.5 * b.score + 0.25 * next;
  });

  const maxHighlights = totalUsable >= 12 ? 2 : 1;
  const pickedIndices: number[] = [];

  const ranked = smoothed
    .map((val, idx) => ({ val, idx }))
    .sort((a, b) => b.val - a.val);

  for (const cand of ranked) {
    if (pickedIndices.length >= maxHighlights) break;
    const candTime = buckets[cand.idx].timeSeconds;
    const tooClose = pickedIndices.some(
      (pi) => Math.abs(buckets[pi].timeSeconds - candTime) < 4.2
    );
    if (tooClose) continue;
    if (pickedIndices.length > 0 && cand.val < smoothed[pickedIndices[0]] * 0.78) {
      continue;
    }
    pickedIndices.push(cand.idx);
  }

  if (pickedIndices.length === 0) pickedIndices.push(0);
  pickedIndices.sort((a, b) => a - b);

  const segments: EvaluatedTakeSegment[] = [];
  for (const idx of pickedIndices) {
    const center = buckets[idx];
    const localEnergy = smoothed[idx];

    let aiDur = 2.4;
    let paceLabel = "Dinâmico IA";
    if (localEnergy >= 0.64) {
      aiDur = 1.45 + (1 - Math.min(1, localEnergy)) * 1.4;
      paceLabel = "Corte rápido de alta energia";
    } else if (localEnergy >= 0.42) {
      aiDur = 2.15 + (0.64 - localEnergy) * 3.5;
      paceLabel = "Corte rítmico equilibrado";
    } else {
      aiDur = 3.0 + (0.42 - localEnergy) * 2.2;
      paceLabel = "Take atmosférico / respiro";
    }
    aiDur = Math.max(1.2, Math.min(4.2, Math.min(aiDur, totalUsable)));

    let segIn = center.timeSeconds - aiDur * 0.35;
    if (segIn < usableStart) segIn = usableStart;
    let segOut = segIn + aiDur;
    if (segOut > usableEnd) {
      segOut = usableEnd;
      segIn = Math.max(usableStart, segOut - aiDur);
    }

    const windowBuckets = buckets.filter(
      (b) => b.timeSeconds >= segIn && b.timeSeconds <= segOut
    );
    const lumaJumpPeak = windowBuckets.reduce((m, b) => Math.max(m, b.lumaJump), center.lumaJump);
    const audioBurstPeak = windowBuckets.reduce(
      (m, b) => Math.max(m, b.audioBurst),
      center.audioBurst
    );

    segments.push({
      clip,
      mediaPathToPlace,
      wasRotated,
      rotatedAngle,
      inSeconds: Number(segIn.toFixed(3)),
      outSeconds: Number(segOut.toFixed(3)),
      durationSeconds: Number((segOut - segIn).toFixed(3)),
      previewTimeSeconds: Number(((segIn + segOut) * 0.5).toFixed(2)),
      energyScore: Number(localEnergy.toFixed(3)),
      lumaJumpPeak,
      audioBurstPeak,
      reason: paceLabel,
    });
  }

  return segments;
}

function snapCutDurationToBeats(
  cursorSeconds: number,
  cut: EvaluatedTakeSegment,
  beatOffsets: number[]
): number {
  if (beatOffsets.length === 0) return cut.durationSeconds;
  const targetEnd = cursorSeconds + cut.durationSeconds;

  let bestBeat: number | null = null;
  let bestDist = Infinity;
  for (const beat of beatOffsets) {
    const dist = Math.abs(beat - targetEnd);
    if (dist < bestDist) {
      bestDist = dist;
      bestBeat = beat;
    }
  }

  if (bestBeat !== null && bestDist <= 0.55) {
    const snappedDur = bestBeat - cursorSeconds;
    if (snappedDur >= 1.05 && snappedDur <= cut.durationSeconds + 0.65) {
      return Number(snappedDur.toFixed(3));
    }
  }
  return cut.durationSeconds;
}

function planAutoEditSfx(
  cuts: AutoEditPlannedCut[],
  sfxCatalog: SfxItem[]
): AutoEditPlannedSfx[] {
  if (cuts.length === 0 || sfxCatalog.length === 0) return [];

  const byCat = new Map<BuiltinSfxCategory, SfxItem[]>();
  for (const item of sfxCatalog) {
    if (item.category === "Minha Pasta") continue;
    const arr = byCat.get(item.category) ?? [];
    arr.push(item);
    byCat.set(item.category, arr);
  }

  const pickCursor = new Map<string, number>();
  const pickNext = (cat: BuiltinSfxCategory, keyword?: string): SfxItem | null => {
    const list = byCat.get(cat);
    if (!list || list.length === 0) return null;
    const pool = keyword
      ? list.filter((i) => i.name.toLowerCase().includes(keyword.toLowerCase()))
      : list;
    const effectivePool = pool.length > 0 ? pool : list;
    const idx = (pickCursor.get(cat) ?? 0) % effectivePool.length;
    pickCursor.set(cat, idx + 1);
    return effectivePool[idx];
  };

  let climaxIdx = 0;
  for (let i = 1; i < cuts.length; i++) {
    if (cuts[i].energyScore > cuts[climaxIdx].energyScore) {
      climaxIdx = i;
    }
  }

  const cues: AutoEditPlannedSfx[] = [];
  let lastSfxTime = -10;

  for (let i = 0; i < cuts.length; i++) {
    const cut = cuts[i];
    const startT = cut.timelineStartSeconds;

    if (i === climaxIdx && startT >= 1.6 && startT - lastSfxTime >= 2.2) {
      const riser = pickNext("Risers");
      if (riser) {
        const cueTime = Math.max(0, Number((startT - 1.55).toFixed(3)));
        cues.push({
          sfxId: riser.id,
          sfxName: riser.name,
          category: riser.category,
          filePath: riser.filePath,
          timelineOffsetSeconds: cueTime,
          trackOffset: 1,
          reason: "Subida (Riser) preparando o take mais intenso",
        });
        cut.sfxAttached = riser.name;
        lastSfxTime = startT;
        continue;
      }
    }

    if (startT - lastSfxTime < 2.1 && i !== 0) {
      continue;
    }

    if (i === 0 && cut.energyScore >= 0.45) {
      const impact = pickNext("Impactos", "Sub");
      if (impact) {
        cues.push({
          sfxId: impact.id,
          sfxName: impact.name,
          category: impact.category,
          filePath: impact.filePath,
          timelineOffsetSeconds: 0,
          trackOffset: 0,
          reason: "Impacto inicial de abertura do Auto Edit",
        });
        cut.sfxAttached = impact.name;
        lastSfxTime = 0;
        continue;
      }
    }

    if (cut.energyScore >= 0.65 && (cut.reason.includes("alta") || i === climaxIdx)) {
      const pyroCats: BuiltinSfxCategory[] = ["CO2", "Fogos", "Impactos"];
      const chosenCat = pyroCats[i % pyroCats.length];
      const item = pickNext(chosenCat);
      if (item) {
        cues.push({
          sfxId: item.id,
          sfxName: item.name,
          category: item.category,
          filePath: item.filePath,
          timelineOffsetSeconds: Math.max(0, Number((startT - 0.05).toFixed(3))),
          trackOffset: 0,
          reason: `Pico de energia (${Math.round(cut.energyScore * 100)}%)`,
        });
        cut.sfxAttached = item.name;
        lastSfxTime = startT;
        continue;
      }
    }

    if (i > 0 && cut.durationSeconds <= 2.55) {
      const whoosh = pickNext("Transições", "Whoosh");
      if (whoosh) {
        cues.push({
          sfxId: whoosh.id,
          sfxName: whoosh.name,
          category: whoosh.category,
          filePath: whoosh.filePath,
          timelineOffsetSeconds: Math.max(0, Number((startT - 0.2).toFixed(3))),
          trackOffset: cues.length % 2,
          reason: "Transição rápida entre cortes",
        });
        cut.sfxAttached = whoosh.name;
        lastSfxTime = startT;
        continue;
      }
    }

    if (cut.durationSeconds >= 2.95 && startT - lastSfxTime >= 4.5) {
      const crowd = pickNext("Gritos & Público");
      if (crowd) {
        cues.push({
          sfxId: crowd.id,
          sfxName: crowd.name,
          category: crowd.category,
          filePath: crowd.filePath,
          timelineOffsetSeconds: startT,
          trackOffset: 1,
          reason: "Clima de público/palco em take mais aberto",
        });
        cut.sfxAttached = crowd.name;
        lastSfxTime = startT;
      }
    }
  }

  return cues;
}

export async function executeAutoEditJob(
  job: AutoEditJob,
  params: {
    clips: AutoEditClipInput[];
    sequenceWidth: number;
    sequenceHeight: number;
    autoRotate: boolean;
    autoSfx: boolean;
    beatMarkersSeconds?: number[];
    gapSeconds?: number;
    gapMode?: "auto" | "fixed";
  }
): Promise<void> {
  try {
    job.status = "processing";
    job.progress = 2;
    job.stage = "Inicializando detector neural de rotação IA...";

    const clips = params.clips;
    if (clips.length === 0) {
      throw new Error("Nenhum clipe válido enviado para o Auto Edit.");
    }

    const gapMode: "auto" | "fixed" = params.gapMode === "fixed" ? "fixed" : "auto";
    const gapSeconds =
      typeof params.gapSeconds === "number" && params.gapSeconds >= 0
        ? params.gapSeconds
        : DEFAULT_CUT_GAP_SECONDS;
    job.gapMode = gapMode;
    job.gapSeconds = gapMode === "auto" ? 0.15 : gapSeconds;

    const seqIsVertical = params.sequenceHeight > params.sequenceWidth;
    // Key by normalized file path + clip sub-range so each clip is analyzed independently
    const evaluatedSegments: EvaluatedTakeSegment[] = [];

    for (let i = 0; i < clips.length; i++) {
      const clip = clips[i];
      const basePct = Math.round((i / clips.length) * 84);
      job.progress = Math.max(3, basePct);
      job.stage = `Analisando take ${i + 1}/${clips.length}: ${clip.clipName}`;

      await access(clip.mediaPath);
      let meta = await probeClipMeta(clip.mediaPath);

      const rangeStart = Math.max(0, clip.inPointSeconds || 0);
      const rawEnd =
        clip.outPointSeconds > rangeStart + 0.5
          ? clip.outPointSeconds
          : meta.durationSeconds || 10;
      const rangeEnd = Math.min(
        meta.durationSeconds > 0 ? meta.durationSeconds : rawEnd,
        rawEnd
      );

      let mediaPathToPlace = clip.mediaPath;
      let wasRotated = false;
      let rotatedAngle: RotateAngle = normalizeSignedRotateAngle(meta.rotation);
      let confNote = "";

      if (params.autoRotate) {
        const rotCheck = await detectClipRotationForSequence(
          clip.mediaPath,
          meta,
          rangeStart,
          rangeEnd,
          seqIsVertical
        );
        if (rotCheck.deltaAngle !== 0) {
          const label =
            rotCheck.finalTagAngle === -90
              ? "90° Horário"
              : rotCheck.finalTagAngle === 90
                ? "90° Anti-Horário"
                : `${rotCheck.finalTagAngle}°`;
          job.stage = `Rotacionando (${label}, ${rotCheck.confidencePct}% IA): ${clip.clipName}`;
          const outPath = await resolveRotatedOutputPath(clip.mediaPath, "second-folder");
          await runFfmpegStreamRotate(clip.mediaPath, outPath, rotCheck.finalTagAngle);
          mediaPathToPlace = outPath;
          rotatedAngle = rotCheck.finalTagAngle;
          wasRotated = true;
          job.rotatedCount += 1;
          confNote = ` • IA ${rotCheck.confidencePct}%`;
          meta = await probeClipMeta(outPath);
        }
      }

      job.stage = `Melhores momentos (${i + 1}/${clips.length}): ${clip.clipName}`;
      const buckets = await sampleTakeBuckets(mediaPathToPlace, rangeStart, rangeEnd);
      const picks = chooseAiHighlightsFromTake(
        clip,
        mediaPathToPlace,
        wasRotated,
        rotatedAngle,
        meta,
        buckets
      );
      if (confNote) {
        for (const p of picks) p.reason += confNote;
      }
      evaluatedSegments.push(...picks);
    }

    job.progress = 90;
    job.stage = "Montando sequência com respiro e ritmo...";

    const beatOffsets = (params.beatMarkersSeconds ?? []).filter(
      (b) => Number.isFinite(b) && b >= 0
    );
    beatOffsets.sort((a, b) => a - b);

    const plannedCuts: AutoEditPlannedCut[] = [];
    let cursorSeconds = 0;

    for (let i = 0; i < evaluatedSegments.length; i++) {
      const seg = evaluatedSegments[i];
      const snappedDur = snapCutDurationToBeats(cursorSeconds, seg, beatOffsets);
      const finalOut = Math.min(seg.inSeconds + snappedDur, seg.outSeconds + 0.65);
      const finalDur = Number(Math.max(0.8, finalOut - seg.inSeconds).toFixed(3));
      const matchedBeat = beatOffsets.length > 0 && Math.abs(finalDur - seg.durationSeconds) > 0.08;

      plannedCuts.push({
        clipIndex: seg.clip.clipIndex,
        clipName: seg.clip.clipName,
        sourcePath: seg.clip.mediaPath,
        mediaPathToPlace: seg.mediaPathToPlace,
        wasRotated: seg.wasRotated,
        rotatedAngle: seg.rotatedAngle,
        inSeconds: seg.inSeconds,
        outSeconds: Number((seg.inSeconds + finalDur).toFixed(3)),
        durationSeconds: finalDur,
        timelineStartSeconds: Number(cursorSeconds.toFixed(3)),
        previewTimeSeconds: Number((seg.inSeconds + finalDur * 0.5).toFixed(2)),
        energyScore: seg.energyScore,
        reason: matchedBeat ? `${seg.reason} (Batida)` : seg.reason,
      });

      let stepGap = gapSeconds;
      if (gapMode === "auto") {
        // AI auto-pacing: glue fast high-energy/beat cuts directly, give breathing room after atmospheric cuts
        if (matchedBeat || seg.energyScore >= 0.6) {
          stepGap = 0;
        } else if (seg.energyScore >= 0.42) {
          stepGap = 0.18;
        } else {
          stepGap = 0.32;
        }
      }
      cursorSeconds += finalDur + stepGap;
    }

    const totalEnd =
      plannedCuts.length > 0
        ? plannedCuts[plannedCuts.length - 1].timelineStartSeconds +
          plannedCuts[plannedCuts.length - 1].durationSeconds
        : 0;

    let sfxCues: AutoEditPlannedSfx[] = [];
    if (params.autoSfx) {
      job.progress = 95;
      job.stage = "Selecionando efeitos sonoros (SFX) estratégicos...";
      await ensureBuiltinSfxPack();
      const sfxRes = await listSfxItems();
      sfxCues = planAutoEditSfx(plannedCuts, sfxRes.items);
    }

    job.cuts = plannedCuts;
    job.sfxCues = sfxCues;
    job.totalDurationSeconds = Number(totalEnd.toFixed(2));
    job.progress = 100;
    job.status = "done";
    job.stage = `Decupagem concluída: ${plannedCuts.length} corte(s), ${job.rotatedCount} rotacionado(s), ${sfxCues.length} SFX.`;
  } catch (err) {
    job.status = "error";
    job.error = err instanceof Error ? err.message : String(err);
    job.stage = "Erro no Auto Edit.";
  }
}
