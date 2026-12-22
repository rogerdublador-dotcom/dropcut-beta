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
import { readSonyXmlMetadata } from "./sonyXmlMetadata.js";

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

export type AutoEditMode = "highlights" | "complete";

export interface AutoEditJob {
  id: string;
  status: "queued" | "processing" | "done" | "error" | "cancelled";
  progress: number;
  stage: string;
  rotatedCount: number;
  editMode: AutoEditMode;
  discardedTakesCount: number;
  filteredBadSeconds: number;
  cuts: AutoEditPlannedCut[];
  sfxCues: AutoEditPlannedSfx[];
  totalDurationSeconds: number;
  gapSeconds: number;
  gapMode: "auto" | "fixed";
  abortController?: AbortController;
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
  lumaStd: number;
  sharpness: number;
  topSharpness: number;
  edgeDensity: number;
  motion: number;
  shakeScore: number;
  lumaJump: number;
  audioRms: number;
  audioBurst: number;
  isShaky: boolean;
  isLowCamera: boolean;
  isBadFrame: boolean;
  isBoundary: boolean;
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
  badSecondsFiltered?: number;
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

/**
 * Estimates horizontal & vertical frame shift (dx, dy) between consecutive 1D projections
 * to detect handheld camera jitter / rapid directional reversals cleanly.
 */
function estimateProjectionShift1D(
  prevProj: Float32Array,
  currProj: Float32Array,
  maxShift: number
): number {
  const n = currProj.length;
  if (n <= maxShift * 2 + 4) return 0;
  let bestShift = 0;
  let bestErr = Infinity;
  for (let s = -maxShift; s <= maxShift; s++) {
    let err = 0;
    let count = 0;
    const start = Math.max(0, -s);
    const end = Math.min(n, n - s);
    for (let i = start; i < end; i++) {
      err += Math.abs(currProj[i] - prevProj[i + s]);
      count += 1;
    }
    const meanErr = count > 0 ? err / count : Infinity;
    if (meanErr < bestErr) {
      bestErr = meanErr;
      bestShift = s;
    }
  }
  return bestShift;
}

async function sampleTakeBuckets(
  filePath: string,
  rangeStart: number,
  rangeEnd: number
): Promise<SampleBucket[]> {
  const span = Math.max(0.5, rangeEnd - rangeStart);
  const effectiveSpan = Math.min(span, 240);
  const scanStart =
    span > effectiveSpan ? rangeStart + (span - effectiveSpan) * 0.1 : rangeStart;
  const sampleFps = effectiveSpan > 90 ? 4 : 6;
  const stepSec = 1 / sampleFps;
  const w = 128;
  const h = 72;
  const frameBytes = w * h;
  const topEndRow = Math.floor(h * 0.38);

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
        lumaStd: 30,
        sharpness: 12,
        topSharpness: 12,
        edgeDensity: 0.15,
        motion: 8,
        shakeScore: 0,
        lumaJump: 0,
        audioRms: 0.1,
        audioBurst: 1,
        isShaky: false,
        isLowCamera: false,
        isBadFrame: false,
        isBoundary: false,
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

  const rawMetrics: Array<{
    timeSeconds: number;
    lumaMean: number;
    lumaStd: number;
    sharpness: number;
    topSharpness: number;
    edgeDensity: number;
    motion: number;
    shakeScore: number;
    lumaJump: number;
    audioRms: number;
    audioBurst: number;
  }> = [];

  let prevFrame: Buffer | null = null;
  let prevLuma = 0;
  let prevColProj: Float32Array | null = null;
  let prevRowProj: Float32Array | null = null;
  let prevDx = 0;
  let prevDy = 0;

  for (let f = 0; f < frameCount; f++) {
    const startOff = f * frameBytes;
    const frame = videoOut.stdout.subarray(startOff, startOff + frameBytes);

    let lumaSum = 0;
    let lumaSqSum = 0;
    let sharpSum = 0;
    let topSharpSum = 0;
    let strongEdges = 0;
    let diffSum = 0;

    const colProj = new Float32Array(w);
    const rowProj = new Float32Array(h);

    for (let y = 0; y < h; y++) {
      const rowOff = y * w;
      let rowAcc = 0;
      for (let x = 0; x < w; x++) {
        const px = frame[rowOff + x];
        lumaSum += px;
        lumaSqSum += px * px;
        rowAcc += px;
        colProj[x] += px;

        const gx = x + 1 < w ? Math.abs(frame[rowOff + x + 1] - px) : 0;
        const gy = y + 1 < h ? Math.abs(frame[rowOff + w + x] - px) : 0;
        const g = gx + gy;
        sharpSum += g;
        if (y < topEndRow) topSharpSum += g;
        if (gx >= 11 || gy >= 11) strongEdges += 1;
        if (prevFrame) diffSum += Math.abs(px - prevFrame[rowOff + x]);
      }
      rowProj[y] = rowAcc / w;
    }
    for (let x = 0; x < w; x++) colProj[x] /= h;

    const lumaMean = lumaSum / frameBytes;
    const lumaVar = Math.max(0, lumaSqSum / frameBytes - lumaMean * lumaMean);
    const lumaStd = Math.sqrt(lumaVar);
    const sharpness = sharpSum / (frameBytes * 2);
    const topSharpness = topSharpSum / Math.max(1, topEndRow * w * 2);
    const edgeDensity = strongEdges / frameBytes;
    const motion = prevFrame ? diffSum / frameBytes : 6;
    const lumaJump = f > 0 ? Math.abs(lumaMean - prevLuma) : 0;

    // Camera shake estimator via 2nd derivative of 1D projection translation + sign reversals
    let shakeScore = 0;
    if (prevColProj && prevRowProj) {
      const dx = estimateProjectionShift1D(prevColProj, colProj, 9);
      const dy = estimateProjectionShift1D(prevRowProj, rowProj, 7);
      const jitterX = Math.abs(dx - prevDx);
      const jitterY = Math.abs(dy - prevDy);
      const revX = dx * prevDx < 0 && Math.abs(dx - prevDx) >= 2 ? 1.5 : 0;
      const revY = dy * prevDy < 0 && Math.abs(dy - prevDy) >= 2 ? 1.8 : 0;
      shakeScore = jitterX * 0.75 + jitterY * 1.15 + revX + revY;
      prevDx = dx;
      prevDy = dy;
    }

    prevFrame = frame;
    prevLuma = lumaMean;
    prevColProj = colProj;
    prevRowProj = rowProj;

    const rms = rawAudioRms[f] ?? 0;
    const audioBurst = medianRms > 0.0005 ? rms / medianRms : 1;

    rawMetrics.push({
      timeSeconds: scanStart + f * stepSec,
      lumaMean,
      lumaStd,
      sharpness,
      topSharpness,
      edgeDensity,
      motion,
      shakeScore,
      lumaJump,
      audioRms: rms,
      audioBurst,
    });
  }

  // Healthy visual baselines for this clip
  const healthy = rawMetrics.filter((m) => m.lumaMean >= 16 && m.lumaMean <= 240);
  const healthySharpness = healthy.map((m) => m.sharpness).sort((a, b) => a - b);
  const healthyTopSharp = healthy.map((m) => m.topSharpness).sort((a, b) => a - b);
  const healthyLuma = healthy.map((m) => m.lumaMean).sort((a, b) => a - b);

  const medianSharpness =
    healthySharpness.length > 0
      ? healthySharpness[Math.floor(healthySharpness.length * 0.5)]
      : 7;
  const medianTopSharp =
    healthyTopSharp.length > 0
      ? healthyTopSharp[Math.floor(healthyTopSharp.length * 0.5)]
      : medianSharpness;
  const medianLuma =
    healthyLuma.length > 0 ? healthyLuma[Math.floor(healthyLuma.length * 0.5)] : 90;

  const rawBadFlags = rawMetrics.map((m) => {
    const isDarkOrBlown = m.lumaMean < 15 || m.lumaMean > 241;
    const isCoveredOrFlat = m.edgeDensity < 0.042 && m.lumaStd < 16;
    const isLowCamera =
      isDarkOrBlown ||
      isCoveredOrFlat ||
      (m.topSharpness < Math.max(1.8, medianTopSharp * 0.36) &&
        (m.motion > 13 || m.lumaMean < medianLuma * 0.62));
    const isBlurry = m.sharpness < Math.max(2.4, medianSharpness * 0.45);
    const isShaky =
      m.shakeScore >= 5.2 ||
      (m.shakeScore >= 3.4 && m.motion >= 18) ||
      (m.motion > 26 && m.sharpness < medianSharpness * 0.85);
    return {
      isLowCamera,
      isShaky,
      isRawBad: isLowCamera || isBlurry || isShaky,
    };
  });

  // Guard-band: trim transitional shakes entering/leaving a bad zone cleanly
  const buckets: SampleBucket[] = rawMetrics.map((m, f) => {
    const cur = rawBadFlags[f];
    const prevBad = f > 0 && rawBadFlags[f - 1].isRawBad;
    const nextBad = f + 1 < rawMetrics.length && rawBadFlags[f + 1].isRawBad;
    const isEdgeTransition = (prevBad || nextBad) && (m.shakeScore >= 2.6 || m.motion >= 19);
    const isBadFrame = cur.isRawBad || isEdgeTransition;
    const isBoundary =
      f > 0 && (m.motion > 30 || m.lumaJump > 24 || cur.isShaky || cur.isLowCamera);

    const lumaHealth =
      m.lumaMean < 15
        ? 0.04
        : m.lumaMean > 241
          ? 0.22
          : Math.min(1, Math.max(0.28, (m.lumaMean - 14) / 100));

    // Penalize camera shake cleanly while rewarding smooth gimbal / subject motion (4..18)
    const stabilityPenalty = Math.max(0.15, 1 - Math.max(0, m.shakeScore - 1.5) / 5.5);
    const controlledMotion =
      m.motion <= 20
        ? Math.min(1, m.motion / 14)
        : Math.max(0.12, 1 - (m.motion - 20) / 24);
    const sharpRatio = medianSharpness > 0 ? m.sharpness / medianSharpness : 1;
    const normSharpness = Math.min(1, Math.max(0.1, sharpRatio * 0.74));
    const normEdges = Math.min(1, m.edgeDensity / 0.24);
    const normAudio = Math.min(1, Math.max(0, (m.audioBurst - 0.85) / 1.8));
    const normFlash = Math.min(1, m.lumaJump / 28);

    let score =
      lumaHealth *
      stabilityPenalty *
      (0.36 * normSharpness + 0.14 * normEdges + 0.24 * controlledMotion + 0.18 * normAudio + 0.08 * normFlash + 0.06);
    if (isBadFrame) score *= 0.05;

    return {
      ...m,
      isShaky: cur.isShaky,
      isLowCamera: cur.isLowCamera,
      isBadFrame,
      isBoundary,
      score: Math.min(1, Math.max(0, score)),
    };
  });

  return buckets;
}

function chooseCompleteCleanTakes(
  clip: AutoEditClipInput,
  mediaPathToPlace: string,
  wasRotated: boolean,
  rotatedAngle: RotateAngle,
  meta: ClipMetaProbe,
  buckets: SampleBucket[],
  usableStart: number,
  usableEnd: number,
  stepSec: number
): { segments: EvaluatedTakeSegment[]; badSecondsFiltered: number; fullyDiscarded: boolean } {
  const badBuckets = buckets.filter((b) => b.isBadFrame).length;
  const badSecondsFiltered = Number((badBuckets * stepSec).toFixed(2));
  const cleanBuckets = buckets.length - badBuckets;

  // Reject entire take if >= 88% of frames are shaky / floor / unusable blur
  if (buckets.length >= 4 && cleanBuckets / buckets.length < 0.12) {
    return { segments: [], badSecondsFiltered, fullyDiscarded: true };
  }

  // Group contiguous clean runs (!isBadFrame), allowing at most a single minor frame bridge only if not low-camera/shaky
  const cleanRuns: Array<{ startIdx: number; endIdx: number }> = [];
  let runStart = -1;
  for (let i = 0; i < buckets.length; i++) {
    const b = buckets[i];
    if (!b.isBadFrame) {
      if (runStart < 0) runStart = i;
    } else {
      if (runStart >= 0) {
        cleanRuns.push({ startIdx: runStart, endIdx: i - 1 });
        runStart = -1;
      }
    }
  }
  if (runStart >= 0) {
    cleanRuns.push({ startIdx: runStart, endIdx: buckets.length - 1 });
  }

  const minRunSec = Math.min(1.05, Math.max(0.75, usableEnd - usableStart));
  const maxChunkSec = 4.2;
  const segments: EvaluatedTakeSegment[] = [];

  for (const run of cleanRuns) {
    const rawIn = Math.max(usableStart, buckets[run.startIdx].timeSeconds);
    const rawOut = Math.min(usableEnd, buckets[run.endIdx].timeSeconds + stepSec);
    const runDur = rawOut - rawIn;
    if (runDur < minRunSec) continue;

    if (runDur <= maxChunkSec) {
      const slice = buckets.slice(run.startIdx, run.endIdx + 1);
      const avgScore = slice.reduce((acc, s) => acc + s.score, 0) / Math.max(1, slice.length);
      const lumaJumpPeak = slice.reduce((m, b) => Math.max(m, b.lumaJump), 0);
      const audioBurstPeak = slice.reduce((m, b) => Math.max(m, b.audioBurst), 1);

      segments.push({
        clip,
        mediaPathToPlace,
        wasRotated,
        rotatedAngle,
        inSeconds: Number(rawIn.toFixed(3)),
        outSeconds: Number(rawOut.toFixed(3)),
        durationSeconds: Number(runDur.toFixed(3)),
        previewTimeSeconds: Number(((rawIn + rawOut) * 0.5).toFixed(2)),
        energyScore: Number(avgScore.toFixed(3)),
        lumaJumpPeak,
        audioBurstPeak,
        reason: "Decupagem completa (take limpo e estável)",
        badSecondsFiltered,
      });
    } else {
      // Subdivide long continuous clean runs into rhythmic 2.4..3.8s cuts
      let curIdx = run.startIdx;
      while (curIdx <= run.endIdx) {
        const targetEndIdx = Math.min(
          run.endIdx,
          curIdx + Math.round(3.4 / stepSec) - 1
        );
        const remainingAfter = (run.endIdx - targetEndIdx) * stepSec;
        const chunkEndIdx = remainingAfter < 1.25 ? run.endIdx : targetEndIdx;

        const segIn = Math.max(usableStart, buckets[curIdx].timeSeconds);
        const segOut = Math.min(usableEnd, buckets[chunkEndIdx].timeSeconds + stepSec);
        const segDur = segOut - segIn;
        if (segDur >= minRunSec) {
          const slice = buckets.slice(curIdx, chunkEndIdx + 1);
          const avgScore = slice.reduce((acc, s) => acc + s.score, 0) / Math.max(1, slice.length);
          const lumaJumpPeak = slice.reduce((m, b) => Math.max(m, b.lumaJump), 0);
          const audioBurstPeak = slice.reduce((m, b) => Math.max(m, b.audioBurst), 1);

          segments.push({
            clip,
            mediaPathToPlace,
            wasRotated,
            rotatedAngle,
            inSeconds: Number(segIn.toFixed(3)),
            outSeconds: Number(segOut.toFixed(3)),
            durationSeconds: Number(segDur.toFixed(3)),
            previewTimeSeconds: Number(((segIn + segOut) * 0.5).toFixed(2)),
            energyScore: Number(avgScore.toFixed(3)),
            lumaJumpPeak,
            audioBurstPeak,
            reason: "Decupagem completa (take limpo e contínuo)",
            badSecondsFiltered,
          });
        }
        curIdx = chunkEndIdx + 1;
      }
    }
  }

  return { segments, badSecondsFiltered, fullyDiscarded: segments.length === 0 };
}

function chooseAiHighlightsFromTake(
  clip: AutoEditClipInput,
  mediaPathToPlace: string,
  wasRotated: boolean,
  rotatedAngle: RotateAngle,
  meta: ClipMetaProbe,
  buckets: SampleBucket[],
  editMode: AutoEditMode = "highlights"
): { segments: EvaluatedTakeSegment[]; badSecondsFiltered: number; fullyDiscarded: boolean } {
  const usableStart = Math.max(0, clip.inPointSeconds || 0);
  const clipOutValid =
    clip.outPointSeconds > usableStart + 0.4 ? clip.outPointSeconds : meta.durationSeconds;
  const usableEnd = Math.min(
    meta.durationSeconds > 0 ? meta.durationSeconds : clipOutValid,
    clipOutValid > 0 ? clipOutValid : meta.durationSeconds
  );
  const totalUsable = Math.max(0.8, usableEnd - usableStart);
  const stepSec =
    buckets.length >= 2 ? Math.max(0.14, buckets[1].timeSeconds - buckets[0].timeSeconds) : 0.2;

  if (editMode === "complete") {
    return chooseCompleteCleanTakes(
      clip,
      mediaPathToPlace,
      wasRotated,
      rotatedAngle,
      meta,
      buckets,
      usableStart,
      usableEnd,
      stepSec
    );
  }

  const badBuckets = buckets.filter((b) => b.isBadFrame).length;
  const badSecondsFiltered = Number((badBuckets * stepSec).toFixed(2));
  const cleanBuckets = buckets.length - badBuckets;

  // Discard whole clip if nearly completely shaky / floor-pointed / unusable
  if (buckets.length >= 5 && cleanBuckets / buckets.length < 0.14) {
    return { segments: [], badSecondsFiltered, fullyDiscarded: true };
  }

  if (totalUsable <= 1.8) {
    // Even on short clips, trim leading/trailing covered-lens or whip-pan edges when clean middle exists
    let firstClean = 0;
    while (firstClean < buckets.length - 1 && buckets[firstClean].isBadFrame) firstClean++;
    let lastClean = buckets.length - 1;
    while (lastClean > firstClean && buckets[lastClean].isBadFrame) lastClean--;

    const trimIn =
      firstClean > 0 && lastClean - firstClean >= 2
        ? Math.max(usableStart, buckets[firstClean].timeSeconds)
        : usableStart;
    const trimOut =
      lastClean < buckets.length - 1 && lastClean - firstClean >= 2
        ? Math.min(usableEnd, buckets[lastClean].timeSeconds + stepSec)
        : usableStart + totalUsable;
    const finalDur = Math.max(0.8, trimOut - trimIn);

    return {
      segments: [
        {
          clip,
          mediaPathToPlace,
          wasRotated,
          rotatedAngle,
          inSeconds: Number(trimIn.toFixed(3)),
          outSeconds: Number((trimIn + finalDur).toFixed(3)),
          durationSeconds: Number(finalDur.toFixed(3)),
          previewTimeSeconds: Number((trimIn + finalDur * 0.5).toFixed(2)),
          energyScore: buckets[firstClean]?.score ?? 0.5,
          lumaJumpPeak: buckets[firstClean]?.lumaJump ?? 0,
          audioBurstPeak: buckets[firstClean]?.audioBurst ?? 1,
          reason: "Take curto limpo sem tremor",
          badSecondsFiltered,
        },
      ],
      badSecondsFiltered,
      fullyDiscarded: false,
    };
  }

  // Boundary-aware smoothing (never blur scores across shot jumps / whip-pans / bad frames)
  const smoothed = buckets.map((b, idx) => {
    if (b.isBadFrame) return b.score;
    let wSum = 0.56;
    let valSum = 0.56 * b.score;
    if (idx > 0 && !buckets[idx - 1].isBadFrame && !b.isBoundary) {
      valSum += 0.22 * buckets[idx - 1].score;
      wSum += 0.22;
    }
    if (idx + 1 < buckets.length && !buckets[idx + 1].isBadFrame && !buckets[idx + 1].isBoundary) {
      valSum += 0.22 * buckets[idx + 1].score;
      wSum += 0.22;
    }
    return valSum / wSum;
  });

  const maxHighlights = totalUsable >= 24 ? 4 : totalUsable >= 15 ? 3 : totalUsable >= 7 ? 2 : 1;
  const pickedIndices: number[] = [];

  const ranked = smoothed
    .map((val, idx) => ({ val, idx }))
    .sort((a, b) => b.val - a.val);

  for (const cand of ranked) {
    if (pickedIndices.length >= maxHighlights) break;
    if (buckets[cand.idx].isBadFrame) continue;
    const candTime = buckets[cand.idx].timeSeconds;
    const tooClose = pickedIndices.some(
      (pi) => Math.abs(buckets[pi].timeSeconds - candTime) < 3.6
    );
    if (tooClose) continue;
    if (pickedIndices.length > 0 && cand.val < smoothed[pickedIndices[0]] * 0.72) {
      continue;
    }
    pickedIndices.push(cand.idx);
  }

  if (pickedIndices.length === 0) {
    if (ranked.length > 0 && !buckets[ranked[0].idx].isBadFrame) {
      pickedIndices.push(ranked[0].idx);
    } else {
      return { segments: [], badSecondsFiltered, fullyDiscarded: true };
    }
  }
  pickedIndices.sort((a, b) => a - b);

  const segments: EvaluatedTakeSegment[] = [];
  for (const idx of pickedIndices) {
    const center = buckets[idx];
    const peakEnergy = smoothed[idx];

    const targetMinDur = peakEnergy >= 0.65 ? 1.25 : 1.75;
    const targetMaxDur = peakEnergy >= 0.65 ? 2.75 : peakEnergy >= 0.42 ? 3.35 : 3.9;
    const keepThreshold = peakEnergy * 0.52;

    // Expand Left & Right from the action peak, stopping strictly before any whip-pan, shake, low-camera, or blur
    let inIdx = idx;
    let outIdx = idx;

    while (true) {
      const curDur = (outIdx - inIdx + 1) * stepSec;
      if (curDur >= targetMaxDur) break;

      const canLeft =
        inIdx > 0 &&
        !buckets[inIdx - 1].isBadFrame &&
        !buckets[inIdx].isBoundary &&
        (curDur < targetMinDur || smoothed[inIdx - 1] >= keepThreshold);

      const canRight =
        outIdx + 1 < buckets.length &&
        !buckets[outIdx + 1].isBadFrame &&
        !buckets[outIdx + 1].isBoundary &&
        (curDur < targetMinDur || smoothed[outIdx + 1] >= keepThreshold);

      if (!canLeft && !canRight) break;
      if (canLeft && (!canRight || smoothed[inIdx - 1] >= smoothed[outIdx + 1])) {
        inIdx -= 1;
      } else if (canRight) {
        outIdx += 1;
      }
    }

    // Audio transient guard: avoid clipping a loud vocal phrase / drum hit right on the boundary
    if (inIdx > 0 && !buckets[inIdx - 1].isBadFrame && !buckets[inIdx].isBoundary && buckets[inIdx].audioBurst >= 1.45) {
      inIdx -= 1;
    }
    if (
      outIdx + 1 < buckets.length &&
      !buckets[outIdx + 1].isBadFrame &&
      !buckets[outIdx + 1].isBoundary &&
      buckets[outIdx].audioBurst >= 1.45
    ) {
      outIdx += 1;
    }

    let segIn = Math.max(usableStart, buckets[inIdx].timeSeconds);
    let segOut = Math.min(usableEnd, buckets[outIdx].timeSeconds + stepSec);

    if (segOut - segIn < 1.15) {
      const need = 1.15 - (segOut - segIn);
      segIn = Math.max(usableStart, segIn - need * 0.4);
      segOut = Math.min(usableEnd, segIn + 1.15);
      if (segOut - segIn < 1.15) {
        segIn = Math.max(usableStart, segOut - 1.15);
      }
    }

    const windowBuckets = buckets.slice(inIdx, outIdx + 1);
    const lumaJumpPeak = windowBuckets.reduce((m, b) => Math.max(m, b.lumaJump), center.lumaJump);
    const audioBurstPeak = windowBuckets.reduce(
      (m, b) => Math.max(m, b.audioBurst),
      center.audioBurst
    );

    let paceLabel = "Foco nítido + ritmo equilibrado";
    if (peakEnergy >= 0.64) {
      paceLabel = audioBurstPeak >= 1.5 ? "Pico vocal/palco com foco nítido" : "Corte rápido estável de alta energia";
    } else if (peakEnergy < 0.42) {
      paceLabel = "Take estável / atmosférico";
    }

    segments.push({
      clip,
      mediaPathToPlace,
      wasRotated,
      rotatedAngle,
      inSeconds: Number(segIn.toFixed(3)),
      outSeconds: Number(segOut.toFixed(3)),
      durationSeconds: Number((segOut - segIn).toFixed(3)),
      previewTimeSeconds: Number(((segIn + segOut) * 0.5).toFixed(2)),
      energyScore: Number(peakEnergy.toFixed(3)),
      lumaJumpPeak,
      audioBurstPeak,
      reason: paceLabel,
      badSecondsFiltered,
    });
  }

  return { segments, badSecondsFiltered, fullyDiscarded: false };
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

function throwIfAutoEditAborted(job: AutoEditJob, signal?: AbortSignal): void {
  if (signal?.aborted || job.status === "cancelled") {
    throw new Error("AUTOEDIT_ABORTED");
  }
}

export async function executeAutoEditJob(
  job: AutoEditJob,
  params: {
    clips: AutoEditClipInput[];
    sequenceWidth: number;
    sequenceHeight: number;
    autoRotate: boolean;
    autoSfx: boolean;
    editMode?: AutoEditMode;
    beatMarkersSeconds?: number[];
    gapSeconds?: number;
    gapMode?: "auto" | "fixed";
    signal?: AbortSignal;
  }
): Promise<void> {
  try {
    throwIfAutoEditAborted(job, params.signal);
    job.status = "processing";
    job.progress = 2;
    job.stage = "Inicializando detector neural de rotação e estabilidade IA...";

    const clips = params.clips;
    if (clips.length === 0) {
      throw new Error("Nenhum clipe válido enviado para o Auto Edit.");
    }

    const editMode: AutoEditMode = params.editMode === "complete" ? "complete" : "highlights";
    job.editMode = editMode;
    job.discardedTakesCount = 0;
    job.filteredBadSeconds = 0;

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
    const fallbackBestPerClip: EvaluatedTakeSegment[] = [];

    for (let i = 0; i < clips.length; i++) {
      throwIfAutoEditAborted(job, params.signal);
      const clip = clips[i];
      const basePct = Math.round((i / clips.length) * 84);
      job.progress = Math.max(3, basePct);
      job.stage = `Analisando tremor e nitidez (${i + 1}/${clips.length}): ${clip.clipName}`;

      await access(clip.mediaPath);
      let meta = await probeClipMeta(clip.mediaPath);
      throwIfAutoEditAborted(job, params.signal);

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
        throwIfAutoEditAborted(job, params.signal);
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
          throwIfAutoEditAborted(job, params.signal);
          mediaPathToPlace = outPath;
          rotatedAngle = rotCheck.finalTagAngle;
          wasRotated = true;
          job.rotatedCount += 1;
          confNote = ` • IA ${rotCheck.confidencePct}%`;
          meta = await probeClipMeta(outPath);
        }
      }

      job.stage =
        editMode === "complete"
          ? `Decupagem completa (${i + 1}/${clips.length}): ${clip.clipName}`
          : `Melhores momentos (${i + 1}/${clips.length}): ${clip.clipName}`;
      const buckets = await sampleTakeBuckets(mediaPathToPlace, rangeStart, rangeEnd);
      throwIfAutoEditAborted(job, params.signal);
      const analyzed = chooseAiHighlightsFromTake(
        clip,
        mediaPathToPlace,
        wasRotated,
        rotatedAngle,
        meta,
        buckets,
        editMode
      );
      job.filteredBadSeconds = Number((job.filteredBadSeconds + analyzed.badSecondsFiltered).toFixed(1));
      const sonyXml = await readSonyXmlMetadata(clip.mediaPath).catch(() => null);
      if (analyzed.fullyDiscarded) {
        job.discardedTakesCount += 1;
        // Keep one fallback segment just in case EVERY take in the batch is rejected
        if (fallbackBestPerClip.length === 0 && buckets.length > 0) {
          const bestB = [...buckets].sort((a, b) => b.score - a.score)[0];
          const fIn = Math.max(rangeStart, bestB.timeSeconds);
          const fOut = Math.min(rangeEnd, fIn + 1.5);
          fallbackBestPerClip.push({
            clip,
            mediaPathToPlace,
            wasRotated,
            rotatedAngle,
            inSeconds: Number(fIn.toFixed(3)),
            outSeconds: Number(fOut.toFixed(3)),
            durationSeconds: Number(Math.max(0.8, fOut - fIn).toFixed(3)),
            previewTimeSeconds: Number(((fIn + fOut) * 0.5).toFixed(2)),
            energyScore: bestB.score,
            lumaJumpPeak: bestB.lumaJump,
            audioBurstPeak: bestB.audioBurst,
            reason: "Melhor trecho disponível (lote inteiro instável)",
          });
        }
      } else {
        for (const p of analyzed.segments) {
          if (confNote) p.reason += confNote;
          if (sonyXml?.isSlowMotion) {
            p.energyScore = Math.min(1, Number((p.energyScore + 0.08).toFixed(3)));
            p.reason += ` • Slow Motion (${Math.round(sonyXml.captureFps)}fps XML)`;
          }
        }
        evaluatedSegments.push(...analyzed.segments);
      }
    }

    throwIfAutoEditAborted(job, params.signal);
    if (evaluatedSegments.length === 0 && fallbackBestPerClip.length > 0) {
      evaluatedSegments.push(...fallbackBestPerClip);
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
      throwIfAutoEditAborted(job, params.signal);
      job.progress = 95;
      job.stage = "Selecionando efeitos sonoros (SFX) estratégicos...";
      await ensureBuiltinSfxPack();
      const sfxRes = await listSfxItems();
      sfxCues = planAutoEditSfx(plannedCuts, sfxRes.items);
    }

    throwIfAutoEditAborted(job, params.signal);
    job.cuts = plannedCuts;
    job.sfxCues = sfxCues;
    job.totalDurationSeconds = Number(totalEnd.toFixed(2));
    job.progress = 100;
    job.status = "done";
    job.stage = `Decupagem concluída: ${plannedCuts.length} corte(s), ${job.rotatedCount} rotacionado(s), ${sfxCues.length} SFX.`;
  } catch (err) {
    if (params.signal?.aborted || job.status === "cancelled" || (err instanceof Error && err.message === "AUTOEDIT_ABORTED")) {
      job.status = "cancelled";
      job.stage = "Decupagem interrompida pelo usuário.";
      return;
    }
    job.status = "error";
    job.error = err instanceof Error ? err.message : String(err);
    job.stage = "Erro no Auto Edit.";
  }
}
