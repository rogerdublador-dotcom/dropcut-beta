import { createHash, randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import fsSync from "node:fs";
import { access, mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { getFfmpegBinary } from "../audio/ffmpeg.js";

export type SpeedStyle = "cinematic" | "action";
export type SpeedApplyMethod = "render" | "native";
export type SpeedSegmentMode = "bezier" | "linear" | "smooth" | "step";
export type SpeedInterpolationQuality = "fast" | "blend" | "optical";
export type SpeedAudioMode = "sync-pitch-keep" | "sync-pitch-shift" | "keep-original" | "mute";
export type SpeedCodecPreset = "h264-high" | "h264-fast" | "prores-422";

export interface SpeedBezierHandle {
  du: number;
  ds: number;
}

export interface SpeedControlPoint {
  id: string;
  u: number;
  speed: number;
  segmentMode: SpeedSegmentMode;
  handleOut: SpeedBezierHandle;
  handleIn: SpeedBezierHandle;
}

export interface ReverseFlowSegment {
  enabled: boolean;
  startU: number;
  endU: number;
  speed: number;
}

export interface SmartRampParams {
  startSpeed: number;
  endSpeed: number;
  minSpeed: number;
  maxSpeed: number;
  accelPointU: number;
  decelPointU: number;
  sharpness: number;
  intensityPct: number;
}

export interface SpeedCurveSpec {
  style: SpeedStyle;
  points: SpeedControlPoint[];
  reverseSegment?: ReverseFlowSegment;
  smartParams?: SmartRampParams;
}

export interface SpeedPreset {
  id: string;
  name: string;
  style: SpeedStyle;
  description: string;
  isBuiltin: boolean;
  recommendedInterpolation: SpeedInterpolationQuality;
  curve: SpeedCurveSpec;
}

export interface SpeedStudioClipInput {
  clipId: string;
  clipName: string;
  mediaPath: string;
  trackIndex: number;
  startSeconds: number;
  endSeconds: number;
  inSeconds: number;
  outSeconds: number;
  curveOverride?: SpeedCurveSpec;
}

export interface SpeedStudioRenderOptions {
  method: SpeedApplyMethod;
  interpolation: SpeedInterpolationQuality;
  audioMode: SpeedAudioMode;
  codec: SpeedCodecPreset;
  targetFps?: number;
  insertIntoTimeline: boolean;
  binName: string;
}

export interface SpeedBatchItemReport {
  clipId: string;
  clipName: string;
  ok: boolean;
  methodUsed: SpeedApplyMethod;
  outputPath?: string;
  sourceDurationSec: number;
  outputDurationSec: number;
  elapsedMs: number;
  error?: string;
}

export interface SpeedStudioJob {
  id: string;
  status: "queued" | "processing" | "done" | "error" | "cancelled";
  progress: number;
  stage: string;
  currentClipIndex: number;
  totalClips: number;
  currentClipName?: string;
  results: SpeedBatchItemReport[];
  error?: string;
  abortController: AbortController;
  createdAt: number;
}

const SPEED_MIN = 0.1;
const SPEED_MAX = 16.0;

function clampSpeed(v: number): number {
  if (!Number.isFinite(v)) return 1.0;
  return Math.max(SPEED_MIN, Math.min(SPEED_MAX, v));
}

function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(1, v));
}

function normalizeCurveSpec(curve: SpeedCurveSpec): SpeedCurveSpec {
  const raw = (curve.points || [])
    .map((p, idx) => ({
      id: p.id || `pt-${idx}`,
      u: clamp01(p.u),
      speed: clampSpeed(p.speed),
      segmentMode: p.segmentMode || "bezier",
      handleOut: {
        du: Number.isFinite(p.handleOut?.du) ? Math.max(0, p.handleOut.du) : 0.08,
        ds: Number.isFinite(p.handleOut?.ds) ? p.handleOut.ds : 0,
      },
      handleIn: {
        du: Number.isFinite(p.handleIn?.du) ? Math.min(0, p.handleIn.du) : -0.08,
        ds: Number.isFinite(p.handleIn?.ds) ? p.handleIn.ds : 0,
      },
    }))
    .sort((a, b) => a.u - b.u);

  if (raw.length === 0) {
    raw.push(
      {
        id: "p0",
        u: 0,
        speed: 1,
        segmentMode: "bezier",
        handleOut: { du: 0.25, ds: 0 },
        handleIn: { du: 0, ds: 0 },
      },
      {
        id: "p1",
        u: 1,
        speed: 1,
        segmentMode: "bezier",
        handleOut: { du: 0, ds: 0 },
        handleIn: { du: -0.25, ds: 0 },
      }
    );
  } else if (raw.length === 1) {
    raw[0].u = 0;
    raw.push({
      id: "p1",
      u: 1,
      speed: raw[0].speed,
      segmentMode: "bezier",
      handleOut: { du: 0, ds: 0 },
      handleIn: { du: -0.25, ds: 0 },
    });
  }

  raw[0].u = 0;
  raw[raw.length - 1].u = 1;
  for (let i = 1; i < raw.length - 1; i++) {
    raw[i].u = Math.max(raw[i - 1].u + 0.015, Math.min(1 - (raw.length - 1 - i) * 0.015, raw[i].u));
  }
  for (let i = 0; i < raw.length - 1; i++) {
    const segW = Math.max(0.005, raw[i + 1].u - raw[i].u);
    raw[i].handleOut.du = Math.max(0, Math.min(segW, raw[i].handleOut.du));
    raw[i + 1].handleIn.du = Math.min(0, Math.max(-segW, raw[i + 1].handleIn.du));
  }

  let rev: ReverseFlowSegment | undefined;
  if (curve.reverseSegment && curve.reverseSegment.enabled) {
    const startU = Math.max(0.08, Math.min(0.82, curve.reverseSegment.startU));
    const endU = Math.max(startU + 0.05, Math.min(0.92, curve.reverseSegment.endU));
    rev = { enabled: true, startU, endU, speed: clampSpeed(curve.reverseSegment.speed || 1.2) };
  }

  return { style: curve.style || "cinematic", points: raw, reverseSegment: rev, smartParams: curve.smartParams };
}

function cubicVal(p0: number, p1: number, p2: number, p3: number, t: number): number {
  const u = 1 - t;
  return u * u * u * p0 + 3 * u * u * t * p1 + 3 * u * t * t * p2 + t * t * t * p3;
}

function solveBezierTauForU(x0: number, x1: number, x2: number, x3: number, targetU: number): number {
  if (targetU <= x0) return 0;
  if (targetU >= x3) return 1;
  let lo = 0;
  let hi = 1;
  let tau = (targetU - x0) / Math.max(1e-7, x3 - x0);
  for (let iter = 0; iter < 18; iter++) {
    const x = cubicVal(x0, x1, x2, x3, tau);
    const err = x - targetU;
    if (Math.abs(err) < 1e-6) break;
    if (err < 0) lo = tau;
    else hi = tau;
    const mt = 1 - tau;
    const dx = 3 * mt * mt * (x1 - x0) + 6 * mt * tau * (x2 - x1) + 3 * tau * tau * (x3 - x2);
    const next = dx > 1e-6 ? tau - err / dx : (lo + hi) * 0.5;
    tau = next > lo && next < hi ? next : (lo + hi) * 0.5;
  }
  return tau;
}

function evaluateSpeedAtU(curve: SpeedCurveSpec, uInput: number): number {
  const u = clamp01(uInput);
  const pts = curve.points;
  if (u <= pts[0].u) return clampSpeed(pts[0].speed);
  if (u >= pts[pts.length - 1].u) return clampSpeed(pts[pts.length - 1].speed);

  let segIdx = 0;
  for (let i = 0; i < pts.length - 1; i++) {
    if (u >= pts[i].u && u <= pts[i + 1].u) {
      segIdx = i;
      break;
    }
  }
  const p0 = pts[segIdx];
  const p1 = pts[segIdx + 1];
  const localT = (u - p0.u) / Math.max(1e-6, p1.u - p0.u);

  if (p0.segmentMode === "step") return clampSpeed(u >= p1.u ? p1.speed : p0.speed);
  if (p0.segmentMode === "linear") return clampSpeed(p0.speed + (p1.speed - p0.speed) * localT);
  if (p0.segmentMode === "smooth") {
    const st = localT * localT * (3 - 2 * localT);
    return clampSpeed(p0.speed + (p1.speed - p0.speed) * st);
  }

  const tau = solveBezierTauForU(p0.u, p0.u + p0.handleOut.du, p1.u + p1.handleIn.du, p1.u, u);
  return clampSpeed(
    cubicVal(p0.speed, p0.speed + p0.handleOut.ds, p1.speed + p1.handleIn.ds, p1.speed, tau)
  );
}

interface PiecewiseSegment {
  srcStart: number;
  srcEnd: number;
  outStart: number;
  outEnd: number;
  speed: number;
}

function buildPiecewiseSegments(
  curve: SpeedCurveSpec,
  inSec: number,
  outSec: number,
  uFrom = 0,
  uTo = 1,
  bins = 28
): { segments: PiecewiseSegment[]; totalOutDur: number; minSpeed: number } {
  const totalSrcDur = Math.max(0.1, outSec - inSec);
  const subSrcDur = totalSrcDur * Math.max(0.01, uTo - uFrom);
  const segments: PiecewiseSegment[] = [];
  let accOut = 0;
  let minSpeed = Number.POSITIVE_INFINITY;

  for (let i = 0; i < bins; i++) {
    const f0 = i / bins;
    const f1 = (i + 1) / bins;
    const u0 = uFrom + (uTo - uFrom) * f0;
    const u1 = uFrom + (uTo - uFrom) * f1;
    const uMid = (u0 + u1) * 0.5;
    const duSub = u1 - u0;

    const gA = evaluateSpeedAtU(curve, uMid - duSub * 0.28867513);
    const gB = evaluateSpeedAtU(curve, uMid + duSub * 0.28867513);
    minSpeed = Math.min(minSpeed, gA, gB);

    const segSrcLen = subSrcDur / bins;
    const segOutLen = segSrcLen * 0.5 * (1 / gA + 1 / gB);
    const effSpeed = segSrcLen / Math.max(1e-5, segOutLen);

    segments.push({
      srcStart: inSec + u0 * totalSrcDur,
      srcEnd: inSec + u1 * totalSrcDur,
      outStart: accOut,
      outEnd: accOut + segOutLen,
      speed: effSpeed,
    });
    accOut += segOutLen;
  }

  return { segments, totalOutDur: accOut, minSpeed };
}

/**
 * Generates an FFmpeg `setpts` expression mapping input local time (T relative to trim start=0)
 * to continuous output timestamps for piecewise segments.
 */
function buildSetptsExpression(segments: PiecewiseSegment[], offsetSrcZero: number): string {
  // Walk backwards to nest if(lt(T, t_end), outStart + (T - t_start)/speed, fallback)
  let expr = `${segments[segments.length - 1].outEnd.toFixed(6)}/TB`;
  for (let i = segments.length - 1; i >= 0; i--) {
    const s = segments[i];
    const t0 = Math.max(0, s.srcStart - offsetSrcZero);
    const t1 = Math.max(t0 + 1e-5, s.srcEnd - offsetSrcZero);
    const rateInv = 1 / Math.max(SPEED_MIN, s.speed);
    const branchVal = `(${s.outStart.toFixed(6)}+(T-${t0.toFixed(6)})*${rateInv.toFixed(6)})/TB`;
    if (i === segments.length - 1) {
      expr = branchVal;
    } else {
      expr = `if(lt(T,${t1.toFixed(6)}),${branchVal},${expr})`;
    }
  }
  return `'${expr}'`;
}

export interface ProbedVideoMeta {
  width: number;
  height: number;
  fps: number;
  durationSec: number;
  hasAudio: boolean;
  audioSampleRate: number;
}

const probeCache = new Map<string, ProbedVideoMeta>();
let detectedHwEncoderPromise: Promise<"h264_nvenc" | "h264_amf" | "h264_qsv" | "h264_videotoolbox" | null> | null = null;

export async function detectHardwareH264Encoder(): Promise<
  "h264_nvenc" | "h264_amf" | "h264_qsv" | "h264_videotoolbox" | null
> {
  if (detectedHwEncoderPromise) return detectedHwEncoderPromise;
  detectedHwEncoderPromise = (async () => {
    const ffmpeg = getFfmpegBinary();
    const candidates: Array<"h264_nvenc" | "h264_amf" | "h264_qsv" | "h264_videotoolbox"> =
      process.platform === "darwin"
        ? ["h264_videotoolbox"]
        : ["h264_nvenc", "h264_amf", "h264_qsv"];
    for (const enc of candidates) {
      const ok = await new Promise<boolean>((resolve) => {
        const child = spawn(
          ffmpeg,
          [
            "-hide_banner",
            "-loglevel",
            "error",
            "-f",
            "lavfi",
            "-i",
            "nullsrc=s=128x128:d=0.04",
            "-c:v",
            enc,
            "-f",
            "null",
            "-",
          ],
          { windowsHide: true }
        );
        const timer = setTimeout(() => {
          try {
            child.kill();
          } catch {
            // ignore
          }
          resolve(false);
        }, 1200);
        child.on("error", () => {
          clearTimeout(timer);
          resolve(false);
        });
        child.on("close", (code) => {
          clearTimeout(timer);
          resolve(code === 0);
        });
      });
      if (ok) return enc;
    }
    return null;
  })();
  return detectedHwEncoderPromise;
}

export async function probeMediaForSpeedStudio(filePath: string): Promise<ProbedVideoMeta> {
  const st = await stat(filePath);
  const cacheKey = `${filePath.toLowerCase()}|${st.size}|${Math.round(st.mtimeMs)}`;
  const cached = probeCache.get(cacheKey);
  if (cached) return cached;

  const ffmpeg = getFfmpegBinary();

  const stderr = await new Promise<string>((resolve, reject) => {
    const child = spawn(ffmpeg, ["-hide_banner", "-i", filePath], { windowsHide: true });
    let errBuf = "";
    child.stderr.on("data", (c: Buffer) => {
      errBuf += c.toString("utf-8");
    });
    child.on("error", reject);
    child.on("close", () => resolve(errBuf));
  });

  const durMatch = stderr.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/i);
  let durationSec = 0;
  if (durMatch) {
    durationSec = Number(durMatch[1]) * 3600 + Number(durMatch[2]) * 60 + Number(durMatch[3]);
  }

  const videoLine = stderr.split(/\r?\n/).find((l) => /Stream #.*Video:/i.test(l)) || "";
  const dimMatch = videoLine.match(/,\s*(\d{2,5})x(\d{2,5})(?:\s|,|\[)/);
  const fpsMatch = videoLine.match(/(\d+(?:\.\d+)?)\s*(?:fps|tbr)/i);

  const audioLine = stderr.split(/\r?\n/).find((l) => /Stream #.*Audio:/i.test(l)) || "";
  const srMatch = audioLine.match(/(\d{4,6})\s*Hz/i);

  const width = dimMatch ? Number(dimMatch[1]) : 1920;
  const height = dimMatch ? Number(dimMatch[2]) : 1080;
  const fps = fpsMatch ? Math.max(12, Math.min(240, Number(fpsMatch[1]))) : 30;

  const res: ProbedVideoMeta = {
    width,
    height,
    fps,
    durationSec: durationSec > 0 ? durationSec : 5,
    hasAudio: Boolean(audioLine),
    audioSampleRate: srMatch ? Number(srMatch[1]) : 48000,
  };
  probeCache.set(cacheKey, res);
  return res;
}

/**
 * Extracts a lightweight 320px JPEG storyboard strip (24-36 frames) using direct input seek (-ss)
 * in < 0.4s for instant, zero-render live speed-curve preview inside Adobe UXP.
 */
export async function extractSpeedStudioPreviewFrames(params: {
  mediaPath: string;
  inSeconds: number;
  outSeconds: number;
  maxFrames?: number;
}): Promise<{ frames: string[]; sourceDurationSec: number; elapsedMs: number; cached: boolean }> {
  const t0 = Date.now();
  await access(params.mediaPath);
  const meta = await probeMediaForSpeedStudio(params.mediaPath);

  const inSec = Math.max(0, params.inSeconds || 0);
  const outSec =
    params.outSeconds > inSec + 0.08
      ? Math.min(meta.durationSec || params.outSeconds, params.outSeconds)
      : Math.max(inSec + 0.25, meta.durationSec);
  const srcDur = Math.max(0.25, outSec - inSec);
  const maxFrames = Math.max(12, Math.min(40, params.maxFrames || 28));
  const extractFps = Math.max(2, Math.min(24, maxFrames / srcDur));

  const cacheHash = createHash("md5")
    .update(`${params.mediaPath.toLowerCase()}|${inSec.toFixed(3)}|${outSec.toFixed(3)}|${maxFrames}`)
    .digest("hex")
    .slice(0, 16);
  const framesDir = path.join(os.tmpdir(), "dropcut-engine", "spd-preview", cacheHash);

  const readFrames = async (): Promise<string[]> => {
    const names = (await readdir(framesDir).catch(() => []))
      .filter((n) => n.endsWith(".jpg"))
      .sort();
    const out: string[] = [];
    for (const n of names) {
      const b = await readFile(path.join(framesDir, n));
      out.push(`data:image/jpeg;base64,${b.toString("base64")}`);
    }
    return out;
  };

  if (fsSync.existsSync(framesDir)) {
    const existing = await readFrames();
    if (existing.length >= 4) {
      return {
        frames: existing,
        sourceDurationSec: Number(srcDur.toFixed(3)),
        elapsedMs: Date.now() - t0,
        cached: true,
      };
    }
  }

  await mkdir(framesDir, { recursive: true });
  const ffmpeg = getFfmpegBinary();

  await new Promise<void>((resolve, reject) => {
    const args = [
      "-y",
      "-hide_banner",
      "-loglevel",
      "error",
      ...(inSec > 0.05 ? ["-ss", inSec.toFixed(4)] : []),
      "-t",
      srcDur.toFixed(4),
      "-i",
      params.mediaPath,
      "-an",
      "-sn",
      "-dn",
      "-vf",
      `fps=${extractFps.toFixed(3)},scale=320:-2`,
      "-frames:v",
      String(maxFrames),
      "-q:v",
      "7",
      path.join(framesDir, "p_%03d.jpg"),
    ];
    const child = spawn(ffmpeg, args, { windowsHide: true });
    let stderr = "";
    child.stderr.on("data", (c: Buffer) => {
      stderr += c.toString("utf-8");
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(stderr.trim() || `Preview FFmpeg erro ${code}`));
    });
  });

  const frames = await readFrames();
  return {
    frames,
    sourceDurationSec: Number(srcDur.toFixed(3)),
    elapsedMs: Date.now() - t0,
    cached: false,
  };
}

function getCustomPresetsPath(): string {
  const baseDir =
    process.platform === "darwin"
      ? path.join(os.homedir(), "Library", "Application Support")
      : process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming") || os.tmpdir();
  return path.join(baseDir, "DropCut", "speed_studio_presets.json");
}

export const ENGINE_DEFAULT_PRESETS_META: Array<{
  id: string;
  name: string;
  style: SpeedStyle;
  description: string;
}> = [
  { id: "smooth-flow", name: "Smooth Flow", style: "cinematic", description: "Desaceleração fluida Bézier com retorno suave." },
  { id: "velocity-drop", name: "Velocity Drop", style: "cinematic", description: "Aceleração crescente e freada suave no drop." },
  { id: "cinematic-slow", name: "Cinematic Slow", style: "cinematic", description: "Entrada 2.2x seguida por slow motion prolongado." },
  { id: "reverse-flow", name: "Reverse Flow", style: "cinematic", description: "Fluxo com reverso no centro e retomada acelerada." },
  { id: "impact", name: "Impact", style: "action", description: "Aceleração agressiva pré-corte e travada no impacto." },
  { id: "hyper-motion", name: "Hyper Motion", style: "action", description: "Hiper-velocidade até 8.0x com pico curto de destaque." },
  { id: "action-punch", name: "Action Punch", style: "action", description: "Explosão de velocidade com punch lento e saída rápida." },
  { id: "whip-ramp", name: "Whip Ramp", style: "action", description: "Chicote rápido nas bordas e centro focado." },
];

export async function loadCustomSpeedPresets(): Promise<SpeedPreset[]> {
  try {
    const raw = await readFile(getCustomPresetsPath(), "utf-8");
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as SpeedPreset[]) : [];
  } catch {
    return [];
  }
}

export async function saveCustomSpeedPreset(preset: SpeedPreset): Promise<SpeedPreset[]> {
  const existing = await loadCustomSpeedPresets();
  const clean: SpeedPreset = {
    ...preset,
    id: preset.id || `custom-${randomUUID().slice(0, 8)}`,
    isBuiltin: false,
    curve: normalizeCurveSpec(preset.curve),
  };
  const next = existing.filter((p) => p.id !== clean.id);
  next.unshift(clean);
  const filePath = getCustomPresetsPath();
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, JSON.stringify(next, null, 2), "utf-8");
  return next;
}

export async function deleteCustomSpeedPreset(id: string): Promise<SpeedPreset[]> {
  const existing = await loadCustomSpeedPresets();
  const next = existing.filter((p) => p.id !== id);
  const filePath = getCustomPresetsPath();
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, JSON.stringify(next, null, 2), "utf-8");
  return next;
}

async function resolveUniqueOutputPath(inputPath: string, ext: ".mp4" | ".mov"): Promise<string> {
  const parsed = path.parse(inputPath);
  const outDir = path.join(parsed.dir, "DropCut_SpeedStudio");
  await mkdir(outDir, { recursive: true });
  let candidate = path.join(outDir, `${parsed.name}_speedramp${ext}`);
  let idx = 2;
  while (idx < 200) {
    try {
      await access(candidate);
      candidate = path.join(outDir, `${parsed.name}_speedramp_v${idx}${ext}`);
      idx += 1;
    } catch {
      return candidate;
    }
  }
  return path.join(outDir, `${parsed.name}_speedramp_${randomUUID().slice(0, 6)}${ext}`);
}

/**
 * Coalesces fine piecewise segments into stable audio chunks (>= 0.20s out duration)
 * for click-free time-stretching via FFmpeg `rubberband` (0.01..100x) or `atempo`.
 */
function buildCoalescedAudioSegments(
  segments: PiecewiseSegment[],
  offsetZero: number
): Array<{ localStart: number; localEnd: number; tempo: number }> {
  const out: Array<{ localStart: number; localEnd: number; tempo: number }> = [];
  let curStart = segments[0].srcStart - offsetZero;
  let curSrcLen = 0;
  let curOutLen = 0;

  for (let i = 0; i < segments.length; i++) {
    const s = segments[i];
    curSrcLen += s.srcEnd - s.srcStart;
    curOutLen += s.outEnd - s.outStart;

    const isLast = i === segments.length - 1;
    const nextTempo = !isLast ? segments[i + 1].speed : s.speed;
    const avgTempo = curSrcLen / Math.max(1e-4, curOutLen);
    const relChange = Math.abs(nextTempo - avgTempo) / Math.max(0.05, avgTempo);

    if (isLast || (curOutLen >= 0.22 && relChange >= 0.08)) {
      const localEnd = curStart + curSrcLen;
      out.push({
        localStart: Math.max(0, curStart),
        localEnd: Math.max(curStart + 0.02, localEnd),
        tempo: clampSpeed(avgTempo),
      });
      curStart = localEnd;
      curSrcLen = 0;
      curOutLen = 0;
    }
  }

  return out;
}

function buildAudioChainForChunk(
  inputLabel: string,
  outLabel: string,
  localStart: number,
  localEnd: number,
  tempo: number,
  mode: SpeedAudioMode,
  isReversed = false
): string {
  const base = `[${inputLabel}]atrim=start=${localStart.toFixed(6)}:end=${localEnd.toFixed(6)},asetpts=PTS-STARTPTS${
    isReversed ? ",areverse" : ""
  }`;
  if (mode === "sync-pitch-shift") {
    // Classic varispeed pitch shift (rate scaling + resample to project rate)
    return `${base},asetrate=48000*${tempo.toFixed(5)},aresample=48000[${outLabel}]`;
  }
  // Pitch-preserved time stretching via compiled librubberband (0.01x..100x)
  return `${base},rubberband=tempo=${tempo.toFixed(5)}:formant=preserved:transients=smooth:smoothing=on[${outLabel}]`;
}

function runFfmpegSpeedProcess(params: {
  args: string[];
  expectedOutDurationSec: number;
  signal: AbortSignal;
  onProgress: (pct01: number) => void;
}): Promise<void> {
  const ffmpeg = getFfmpegBinary();
  return new Promise((resolve, reject) => {
    if (params.signal.aborted) {
      reject(new Error("Renderização cancelada pelo usuário."));
      return;
    }

    const child = spawn(ffmpeg, params.args, { windowsHide: true });
    let stderr = "";
    let stdoutBuf = "";

    const onAbort = () => {
      try {
        child.kill("SIGKILL");
      } catch {
        // ignore
      }
      reject(new Error("Renderização cancelada pelo usuário."));
    };
    params.signal.addEventListener("abort", onAbort, { once: true });

    child.stdout.on("data", (chunk: Buffer) => {
      stdoutBuf += chunk.toString("utf-8");
      const lines = stdoutBuf.split(/\r?\n/);
      stdoutBuf = lines.pop() ?? "";
      for (const line of lines) {
        if (line.startsWith("out_time_us=")) {
          const us = Number(line.slice("out_time_us=".length));
          if (Number.isFinite(us) && params.expectedOutDurationSec > 0) {
            const pct = Math.min(0.99, Math.max(0, us / 1_000_000 / params.expectedOutDurationSec));
            params.onProgress(pct);
          }
        }
      }
    });

    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf-8");
      if (stderr.length > 8192) stderr = stderr.slice(-8192);
    });

    child.on("error", (err) => {
      params.signal.removeEventListener("abort", onAbort);
      reject(err);
    });

    child.on("close", (code) => {
      params.signal.removeEventListener("abort", onAbort);
      if (params.signal.aborted) {
        reject(new Error("Renderização cancelada pelo usuário."));
        return;
      }
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(stderr.trim().split(/\r?\n/).slice(-4).join(" ") || `FFmpeg erro código ${code}`));
      }
    });
  });
}

export async function renderSingleClipSpeedRamp(params: {
  clip: SpeedStudioClipInput;
  curve: SpeedCurveSpec;
  options: SpeedStudioRenderOptions;
  signal: AbortSignal;
  onClipProgress: (pct01: number) => void;
}): Promise<SpeedBatchItemReport> {
  const tStart = Date.now();
  const { clip, options } = params;
  const curve = normalizeCurveSpec(clip.curveOverride || params.curve);

  const meta = await probeMediaForSpeedStudio(clip.mediaPath);
  const inSec = Math.max(0, clip.inSeconds || 0);
  const outSec =
    clip.outSeconds > inSec + 0.08
      ? Math.min(meta.durationSec || clip.outSeconds, clip.outSeconds)
      : Math.max(inSec + 0.2, meta.durationSec || clip.endSeconds - clip.startSeconds);
  const srcDur = Math.max(0.1, outSec - inSec);

  // Fast input pre-seek skips decoding minutes of unused 4K frames before the cut while keeping 1.5s pre-roll for frame accuracy
  const preSeek = inSec > 1.5 ? Math.max(0, inSec - 1.5) : 0;
  const localIn = inSec - preSeek;
  const localOut = localIn + srcDur;

  const targetFps =
    options.targetFps && options.targetFps >= 23 && options.targetFps <= 120
      ? options.targetFps
      : meta.fps;

  const isProRes = options.codec === "prores-422";
  const outputPath = await resolveUniqueOutputPath(clip.mediaPath, isProRes ? ".mov" : ".mp4");

  const filterSteps: string[] = [];
  let videoOutLabel = "vout";
  let audioOutLabel: string | null = null;
  let totalOutDur = srcDur;
  let minSpeed = 1.0;

  const rev = curve.reverseSegment && curve.reverseSegment.enabled ? curve.reverseSegment : undefined;

  if (!rev) {
    const plan = buildPiecewiseSegments(curve, localIn, localOut, 0, 1, 24);
    totalOutDur = plan.totalOutDur;
    minSpeed = plan.minSpeed;

    const ptsExpr = buildSetptsExpression(plan.segments, localIn);
    let vChain = `[0:v]trim=start=${localIn.toFixed(6)}:end=${localOut.toFixed(6)},setpts=PTS-STARTPTS,setpts=${ptsExpr}`;

    if (options.interpolation === "optical" && minSpeed < 0.85) {
      vChain += `,minterpolate=fps=${targetFps.toFixed(3)}:mi_mode=mci:mc_mode=obmc:me_mode=bilat:me=ds:search_param=16:scd=fdiff`;
    } else if (options.interpolation === "blend") {
      vChain += `,fps=${targetFps.toFixed(3)},tblend=all_mode=average:all_opacity=0.35`;
    } else {
      vChain += `,fps=${targetFps.toFixed(3)}`;
    }
    vChain += `[${videoOutLabel}]`;
    filterSteps.push(vChain);

    if (meta.hasAudio && options.audioMode !== "mute") {
      if (options.audioMode === "keep-original") {
        audioOutLabel = "aout";
        filterSteps.push(
          `[0:a]atrim=start=${localIn.toFixed(6)}:end=${localOut.toFixed(6)},asetpts=PTS-STARTPTS[${audioOutLabel}]`
        );
      } else {
        const chunks = buildCoalescedAudioSegments(plan.segments, localIn);
        if (chunks.length > 0) {
          filterSteps.push(
            `[0:a]atrim=start=${localIn.toFixed(6)}:end=${localOut.toFixed(6)},asetpts=PTS-STARTPTS,aresample=48000,asplit=${chunks.length}${chunks
              .map((_, i) => `[asrc${i}]`)
              .join("")}`
          );
          const concatInputs: string[] = [];
          for (let i = 0; i < chunks.length; i++) {
            const c = chunks[i];
            filterSteps.push(
              buildAudioChainForChunk(`asrc${i}`, `ac${i}`, c.localStart, c.localEnd, c.tempo, options.audioMode)
            );
            concatInputs.push(`[ac${i}]`);
          }
          audioOutLabel = "aout";
          filterSteps.push(`${concatInputs.join("")}concat=n=${chunks.length}:v=0:a=1[${audioOutLabel}]`);
        }
      }
    }
  } else {
    // Reverse Flow: Forward (0..endU) -> Reverse (startU..endU) -> Forward (startU..1)
    const p1 = buildPiecewiseSegments(curve, localIn, localOut, 0, rev.endU, 14);
    const revStartSec = localIn + rev.startU * srcDur;
    const revEndSec = localIn + rev.endU * srcDur;
    const revDurOut = (revEndSec - revStartSec) / Math.max(SPEED_MIN, rev.speed);
    const p3 = buildPiecewiseSegments(curve, localIn, localOut, rev.startU, 1, 14);

    totalOutDur = p1.totalOutDur + revDurOut + p3.totalOutDur;
    minSpeed = Math.min(p1.minSpeed, rev.speed, p3.minSpeed);

    const pts1 = buildSetptsExpression(p1.segments, localIn);
    const pts3 = buildSetptsExpression(p3.segments, revStartSec);

    filterSteps.push(
      `[0:v]split=3[vs1][vs2][vs3]`,
      `[vs1]trim=start=${localIn.toFixed(6)}:end=${revEndSec.toFixed(6)},setpts=PTS-STARTPTS,setpts=${pts1}[vr1]`,
      `[vs2]trim=start=${revStartSec.toFixed(6)}:end=${revEndSec.toFixed(6)},setpts=PTS-STARTPTS,reverse,setpts=PTS/${rev.speed.toFixed(6)}[vr2]`,
      `[vs3]trim=start=${revStartSec.toFixed(6)}:end=${localOut.toFixed(6)},setpts=PTS-STARTPTS,setpts=${pts3}[vr3]`
    );

    let postConcat = `[vr1][vr2][vr3]concat=n=3:v=1:a=0`;
    if (options.interpolation === "optical" && minSpeed < 0.85) {
      postConcat += `,minterpolate=fps=${targetFps.toFixed(3)}:mi_mode=mci:mc_mode=obmc:me_mode=bilat:me=ds:search_param=16`;
    } else if (options.interpolation === "blend") {
      postConcat += `,fps=${targetFps.toFixed(3)},tblend=all_mode=average:all_opacity=0.35`;
    } else {
      postConcat += `,fps=${targetFps.toFixed(3)}`;
    }
    postConcat += `[${videoOutLabel}]`;
    filterSteps.push(postConcat);

    if (meta.hasAudio && options.audioMode !== "mute") {
      if (options.audioMode === "keep-original") {
        audioOutLabel = "aout";
        filterSteps.push(
          `[0:a]atrim=start=${localIn.toFixed(6)}:end=${localOut.toFixed(6)},asetpts=PTS-STARTPTS[${audioOutLabel}]`
        );
      } else {
        const c1 = buildCoalescedAudioSegments(p1.segments, localIn);
        const c3 = buildCoalescedAudioSegments(p3.segments, revStartSec);
        const revSpanLocal = Math.max(0.05, revEndSec - revStartSec);
        const splitCount = c1.length + 1 + c3.length;

        filterSteps.push(
          `[0:a]atrim=start=${localIn.toFixed(6)}:end=${localOut.toFixed(6)},asetpts=PTS-STARTPTS,aresample=48000,asplit=${splitCount}${Array.from({ length: splitCount }, (_, i) => `[araw${i}]`).join("")}`
        );

        const concatIds: string[] = [];
        let cursor = 0;
        for (const seg of c1) {
          const idx = cursor++;
          filterSteps.push(
            buildAudioChainForChunk(
              `araw${idx}`,
              `ac${idx}`,
              seg.localStart,
              seg.localEnd,
              seg.tempo,
              options.audioMode
            )
          );
          concatIds.push(`[ac${idx}]`);
        }

        const revIdx = cursor++;
        filterSteps.push(
          buildAudioChainForChunk(
            `araw${revIdx}`,
            `ac${revIdx}`,
            revStartSec - localIn,
            revStartSec - localIn + revSpanLocal,
            rev.speed,
            options.audioMode,
            true
          )
        );
        concatIds.push(`[ac${revIdx}]`);

        for (const seg of c3) {
          const idx = cursor++;
          filterSteps.push(
            buildAudioChainForChunk(
              `araw${idx}`,
              `ac${idx}`,
              (revStartSec - localIn) + seg.localStart,
              (revStartSec - localIn) + seg.localEnd,
              seg.tempo,
              options.audioMode
            )
          );
          concatIds.push(`[ac${idx}]`);
        }

        audioOutLabel = "aout";
        filterSteps.push(`${concatIds.join("")}concat=n=${concatIds.length}:v=0:a=1[${audioOutLabel}]`);
      }
    }
  }

  const hwEnc = isProRes ? null : await detectHardwareH264Encoder();
  const codecArgs: string[] = isProRes
    ? ["-c:v", "prores_ks", "-profile:v", "2", "-pix_fmt", "yuv422p10le"]
    : hwEnc === "h264_videotoolbox"
      ? ["-c:v", "h264_videotoolbox", "-b:v", options.codec === "h264-fast" ? "18M" : "35M", "-pix_fmt", "yuv420p"]
      : hwEnc === "h264_nvenc"
      ? ["-c:v", "h264_nvenc", "-preset", "p4", "-rc", "vbr", "-cq", options.codec === "h264-fast" ? "20" : "16", "-pix_fmt", "yuv420p"]
      : hwEnc === "h264_amf"
        ? ["-c:v", "h264_amf", "-quality", options.codec === "h264-fast" ? "speed" : "balanced", "-qp_i", options.codec === "h264-fast" ? "20" : "16", "-pix_fmt", "yuv420p"]
        : hwEnc === "h264_qsv"
          ? ["-c:v", "h264_qsv", "-preset", "veryfast", "-global_quality", options.codec === "h264-fast" ? "20" : "16", "-pix_fmt", "yuv420p"]
          : options.codec === "h264-fast"
            ? ["-c:v", "libx264", "-preset", "superfast", "-crf", "17", "-pix_fmt", "yuv420p"]
            : ["-c:v", "libx264", "-preset", "veryfast", "-crf", "15", "-pix_fmt", "yuv420p"];

  const audioCodecArgs: string[] = audioOutLabel
    ? isProRes
      ? ["-c:a", "pcm_s16le"]
      : ["-c:a", "aac", "-b:a", "320k"]
    : ["-an"];

  const args: string[] = [
    "-y",
    "-hide_banner",
    "-loglevel",
    "error",
    "-progress",
    "pipe:1",
    ...(preSeek > 0 ? ["-ss", preSeek.toFixed(6)] : []),
    "-t",
    (localOut + 0.35).toFixed(6),
    "-i",
    clip.mediaPath,
    "-filter_complex",
    filterSteps.join(";"),
    "-map",
    `[${videoOutLabel}]`,
    ...(audioOutLabel ? ["-map", `[${audioOutLabel}]`] : []),
    ...codecArgs,
    ...audioCodecArgs,
    "-movflags",
    "+faststart",
    outputPath,
  ];

  try {
    await runFfmpegSpeedProcess({
      args,
      expectedOutDurationSec: totalOutDur,
      signal: params.signal,
      onProgress: params.onClipProgress,
    });

    const outStat = await stat(outputPath);
    if (!outStat.isFile() || outStat.size < 1024) {
      throw new Error("Arquivo de saída renderizado está vazio ou inválido.");
    }

    return {
      clipId: clip.clipId,
      clipName: clip.clipName,
      ok: true,
      methodUsed: "render",
      outputPath,
      sourceDurationSec: Number(srcDur.toFixed(3)),
      outputDurationSec: Number(totalOutDur.toFixed(3)),
      elapsedMs: Date.now() - tStart,
    };
  } catch (err) {
    await rm(outputPath, { force: true }).catch(() => {});
    return {
      clipId: clip.clipId,
      clipName: clip.clipName,
      ok: false,
      methodUsed: "render",
      sourceDurationSec: Number(srcDur.toFixed(3)),
      outputDurationSec: Number(totalOutDur.toFixed(3)),
      elapsedMs: Date.now() - tStart,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function executeSpeedStudioBatchJob(params: {
  job: SpeedStudioJob;
  clips: SpeedStudioClipInput[];
  curve: SpeedCurveSpec;
  options: SpeedStudioRenderOptions;
}): Promise<void> {
  const { job, clips, curve, options } = params;
  job.status = "processing";
  job.totalClips = clips.length;
  job.results = [];

  try {
    for (let i = 0; i < clips.length; i++) {
      if (job.abortController.signal.aborted) {
        job.status = "cancelled";
        job.stage = "Processamento cancelado pelo usuário.";
        return;
      }
      const clip = clips[i];
      job.currentClipIndex = i;
      job.currentClipName = clip.clipName;
      job.stage = `Renderizando (${i + 1}/${clips.length}): ${clip.clipName}`;

      const report = await renderSingleClipSpeedRamp({
        clip,
        curve,
        options,
        signal: job.abortController.signal,
        onClipProgress: (clipPct) => {
          const totalPct = ((i + clipPct) / Math.max(1, clips.length)) * 100;
          job.progress = Math.min(99, Math.round(totalPct));
        },
      });

      job.results.push(report);
      if (job.abortController.signal.aborted) {
        job.status = "cancelled";
        job.stage = "Processamento cancelado pelo usuário.";
        return;
      }
      job.progress = Math.round(((i + 1) / Math.max(1, clips.length)) * 100);
    }

    const okCount = job.results.filter((r) => r.ok).length;
    if (okCount === 0 && job.results.length > 0) {
      job.status = "error";
      job.error = job.results[0].error || "Falha ao processar os clipes no Speed Studio.";
      job.stage = "Erro na renderização Speed Studio.";
      return;
    }

    job.status = "done";
    job.progress = 100;
    job.stage = `Concluído: ${okCount}/${clips.length} clipe(s) processado(s) com Speed Studio.`;
  } catch (err) {
    if (job.abortController.signal.aborted) {
      job.status = "cancelled";
      job.stage = "Processamento cancelado pelo usuário.";
      return;
    }
    job.status = "error";
    job.error = err instanceof Error ? err.message : String(err);
    job.stage = "Erro no processamento Speed Studio.";
  }
}
