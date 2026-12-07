import type {
  CurveSamplePoint,
  ReverseFlowSegment,
  SmartRampParams,
  SpeedControlPoint,
  SpeedCurveSpec,
  TimeMappingSummary,
} from "./types";

export const SPEED_MIN_LIMIT = 0.1;
export const SPEED_MAX_LIMIT = 16.0;

export function clampSpeed(val: number): number {
  if (!Number.isFinite(val)) return 1.0;
  return Math.max(SPEED_MIN_LIMIT, Math.min(SPEED_MAX_LIMIT, val));
}

export function clamp01(val: number): number {
  if (!Number.isFinite(val)) return 0;
  return Math.max(0, Math.min(1, val));
}

export function cloneCurveSpec(curve: SpeedCurveSpec): SpeedCurveSpec {
  return {
    style: curve.style,
    points: curve.points.map((p) => ({
      id: p.id,
      u: p.u,
      speed: p.speed,
      segmentMode: p.segmentMode,
      handleOut: { ...p.handleOut },
      handleIn: { ...p.handleIn },
    })),
    reverseSegment: curve.reverseSegment ? { ...curve.reverseSegment } : undefined,
    smartParams: curve.smartParams ? { ...curve.smartParams } : undefined,
  };
}

/**
 * Normalizes a speed curve specification: validates bounds, enforces strict monotonic u,
 * pins endpoints at u=0 and u=1, and constrains Bezier handles inside each segment interval
 * so v(u) stays a single-valued mathematical function.
 */
export function normalizeCurveSpec(curve: SpeedCurveSpec): SpeedCurveSpec {
  const raw = curve.points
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
        speed: 1.0,
        segmentMode: "bezier",
        handleOut: { du: 0.25, ds: 0 },
        handleIn: { du: 0, ds: 0 },
      },
      {
        id: "p1",
        u: 1,
        speed: 1.0,
        segmentMode: "bezier",
        handleOut: { du: 0, ds: 0 },
        handleIn: { du: -0.25, ds: 0 },
      }
    );
  } else if (raw.length === 1) {
    const s = raw[0].speed;
    raw[0].u = 0;
    raw.push({
      id: "p1",
      u: 1,
      speed: s,
      segmentMode: "bezier",
      handleOut: { du: 0, ds: 0 },
      handleIn: { du: -0.25, ds: 0 },
    });
  }

  raw[0].u = 0;
  raw[raw.length - 1].u = 1;

  for (let i = 1; i < raw.length - 1; i++) {
    const prevU = raw[i - 1].u;
    const minAllowed = prevU + 0.015;
    const maxAllowed = 1 - (raw.length - 1 - i) * 0.015;
    raw[i].u = Math.max(minAllowed, Math.min(maxAllowed, raw[i].u));
  }

  // Clamp Bezier horizontal handles within segment boundaries to keep Bx(t) monotonic
  for (let i = 0; i < raw.length - 1; i++) {
    const segW = Math.max(0.005, raw[i + 1].u - raw[i].u);
    raw[i].handleOut.du = Math.max(0, Math.min(segW, raw[i].handleOut.du));
    raw[i + 1].handleIn.du = Math.min(0, Math.max(-segW, raw[i + 1].handleIn.du));
  }

  let rev: ReverseFlowSegment | undefined;
  if (curve.reverseSegment && curve.reverseSegment.enabled) {
    const startU = Math.max(0.08, Math.min(0.82, curve.reverseSegment.startU));
    const endU = Math.max(startU + 0.05, Math.min(0.92, curve.reverseSegment.endU));
    rev = {
      enabled: true,
      startU,
      endU,
      speed: clampSpeed(curve.reverseSegment.speed || 1.2),
    };
  }

  return {
    style: curve.style || "cinematic",
    points: raw,
    reverseSegment: rev,
    smartParams: curve.smartParams ? { ...curve.smartParams } : undefined,
  };
}

function cubicVal(p0: number, p1: number, p2: number, p3: number, t: number): number {
  const u = 1 - t;
  return u * u * u * p0 + 3 * u * u * t * p1 + 3 * u * t * t * p2 + t * t * t * p3;
}

function solveBezierTauForU(x0: number, x1: number, x2: number, x3: number, targetU: number): number {
  if (targetU <= x0) return 0;
  if (targetU >= x3) return 1;

  // Bisection + Newton safeguard over monotonically non-decreasing cubic Bx(tau)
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
    const dx =
      3 * mt * mt * (x1 - x0) +
      6 * mt * tau * (x2 - x1) +
      3 * tau * tau * (x3 - x2);
    const next = dx > 1e-6 ? tau - err / dx : (lo + hi) * 0.5;
    tau = next > lo && next < hi ? next : (lo + hi) * 0.5;
  }

  return tau;
}

/**
 * Evaluates instantaneous playback speed v(u) at normalized source position u in [0..1].
 */
export function evaluateSpeedAtU(normalized: SpeedCurveSpec, uInput: number): number {
  const u = clamp01(uInput);
  const pts = normalized.points;
  if (pts.length === 0) return 1.0;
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
  const span = Math.max(1e-6, p1.u - p0.u);
  const localT = (u - p0.u) / span;

  if (p0.segmentMode === "step") {
    return clampSpeed(u >= p1.u ? p1.speed : p0.speed);
  }
  if (p0.segmentMode === "linear") {
    return clampSpeed(p0.speed + (p1.speed - p0.speed) * localT);
  }
  if (p0.segmentMode === "smooth") {
    // Cosine / smoothstep easing when user selects smooth auto-curve
    const smoothT = localT * localT * (3 - 2 * localT);
    return clampSpeed(p0.speed + (p1.speed - p0.speed) * smoothT);
  }

  // Default: Cubic Bezier curve using editable handles
  const x0 = p0.u;
  const x1 = p0.u + p0.handleOut.du;
  const x2 = p1.u + p1.handleIn.du;
  const x3 = p1.u;

  const y0 = p0.speed;
  const y1 = p0.speed + p0.handleOut.ds;
  const y2 = p1.speed + p1.handleIn.ds;
  const y3 = p1.speed;

  const tau = solveBezierTauForU(x0, x1, x2, x3, u);
  return clampSpeed(cubicVal(y0, y1, y2, y3, tau));
}

/**
 * Integrates dt_out = dt_src / v(t_src) across [0..sourceDurationSec] to compute
 * exact output timeline mapping, final duration, min/max speed, and reverse-flow duration.
 */
export function buildTimeMapping(
  curveInput: SpeedCurveSpec,
  sourceDurationSec: number,
  sampleCount = 240
): TimeMappingSummary {
  const curve = normalizeCurveSpec(curveInput);
  const srcDur = Math.max(0.1, Number.isFinite(sourceDurationSec) ? sourceDurationSec : 4.0);
  const steps = Math.max(64, Math.min(1024, sampleCount));

  const samples: CurveSamplePoint[] = [];
  let accumOut = 0;
  let minSpeed = Number.POSITIVE_INFINITY;
  let maxSpeed = 0;

  const firstSpeed = evaluateSpeedAtU(curve, 0);
  minSpeed = Math.min(minSpeed, firstSpeed);
  maxSpeed = Math.max(maxSpeed, firstSpeed);
  samples.push({ u: 0, srcTimeSec: 0, outTimeSec: 0, speed: firstSpeed });

  const du = 1 / steps;
  const dtSrc = srcDur * du;

  for (let i = 1; i <= steps; i++) {
    const u0 = (i - 1) * du;
    const u1 = i * du;
    const uMid = (u0 + u1) * 0.5;
    // Two-point Gauss-midpoint integration per step for < 0.05ms accuracy on steep Bezier ramps
    const gA = evaluateSpeedAtU(curve, uMid - du * 0.28867513);
    const gB = evaluateSpeedAtU(curve, uMid + du * 0.28867513);
    const dtOut = dtSrc * 0.5 * (1 / gA + 1 / gB);
    accumOut += dtOut;

    const s1 = evaluateSpeedAtU(curve, u1);
    minSpeed = Math.min(minSpeed, gA, gB, s1);
    maxSpeed = Math.max(maxSpeed, gA, gB, s1);

    samples.push({
      u: u1,
      srcTimeSec: u1 * srcDur,
      outTimeSec: accumOut,
      speed: s1,
    });
  }

  let totalOutDur = accumOut;
  let hasReverse = false;
  if (curve.reverseSegment && curve.reverseSegment.enabled) {
    hasReverse = true;
    const revSpanSrc = (curve.reverseSegment.endU - curve.reverseSegment.startU) * srcDur;
    const revDurOut = revSpanSrc / Math.max(SPEED_MIN_LIMIT, curve.reverseSegment.speed);
    // Reverse Flow plays reverse pass + forward re-entry pass over the looped range
    totalOutDur += revDurOut * 2;
  }

  const avgSpeed = totalOutDur > 0 ? srcDur / accumOut : 1.0;

  return {
    sourceDurationSec: srcDur,
    outputDurationSec: Number(totalOutDur.toFixed(3)),
    minSpeed: Number(minSpeed.toFixed(2)),
    maxSpeed: Number(maxSpeed.toFixed(2)),
    avgSpeed: Number(avgSpeed.toFixed(2)),
    hasSlowMotion: minSpeed < 0.85,
    hasReverse,
    samples,
  };
}

/**
 * Generates an editable 5-point Bezier curve from high-level Smart Speed Ramp controls
 * (start/end speeds, min/max speeds, acceleration/deceleration points, transition sharpness, intensity).
 */
export function buildCurveFromSmartParams(
  smart: SmartRampParams,
  style: "cinematic" | "action",
  reverseSegment?: ReverseFlowSegment
): SpeedCurveSpec {
  const intensityScale = Math.max(0.25, Math.min(2.0, (smart.intensityPct || 100) / 100));
  const scaleAroundOne = (s: number) => clampSpeed(1 + (s - 1) * intensityScale);

  const sStart = scaleAroundOne(smart.startSpeed);
  const sMax = scaleAroundOne(smart.maxSpeed);
  const sMin = scaleAroundOne(smart.minSpeed);
  const sEnd = scaleAroundOne(smart.endSpeed);

  const accelU = Math.max(0.08, Math.min(0.45, smart.accelPointU));
  const decelU = Math.max(accelU + 0.14, Math.min(0.88, smart.decelPointU));
  const resumeU = Math.min(0.94, decelU + (1 - decelU) * 0.55);

  const sharpness01 = clamp01((smart.sharpness ?? (style === "action" ? 75 : 25)) / 100);
  // Smooth curves get longer horizontal Bezier handles; abrupt transitions collapse handle length toward 0
  const handleFrac = (1 - sharpness01 * 0.88) * 0.44;
  const segMode = sharpness01 >= 0.94 ? "linear" : "bezier";

  const pts: SpeedControlPoint[] = [
    {
      id: "pt-start",
      u: 0,
      speed: sStart,
      segmentMode: segMode,
      handleOut: { du: accelU * handleFrac, ds: 0 },
      handleIn: { du: 0, ds: 0 },
    },
    {
      id: "pt-accel",
      u: accelU,
      speed: sMax,
      segmentMode: segMode,
      handleOut: { du: (decelU - accelU) * handleFrac, ds: 0 },
      handleIn: { du: -accelU * handleFrac, ds: 0 },
    },
    {
      id: "pt-decel",
      u: decelU,
      speed: sMin,
      segmentMode: segMode,
      handleOut: { du: (resumeU - decelU) * handleFrac, ds: 0 },
      handleIn: { du: -(decelU - accelU) * handleFrac, ds: 0 },
    },
    {
      id: "pt-resume",
      u: resumeU,
      speed: style === "action" ? Math.max(sMin, sEnd * 1.15) : sMin + (sEnd - sMin) * 0.45,
      segmentMode: segMode,
      handleOut: { du: (1 - resumeU) * handleFrac, ds: 0 },
      handleIn: { du: -(resumeU - decelU) * handleFrac, ds: 0 },
    },
    {
      id: "pt-end",
      u: 1,
      speed: sEnd,
      segmentMode: segMode,
      handleOut: { du: 0, ds: 0 },
      handleIn: { du: -(1 - resumeU) * handleFrac, ds: 0 },
    },
  ];

  return normalizeCurveSpec({
    style,
    points: pts,
    reverseSegment,
    smartParams: { ...smart },
  });
}

/**
 * Extracts sensible Smart Speed Ramp parameter values from an existing curve so
 * switching presets immediately reflects editable values in the Smart Ramp sliders.
 */
export function deriveSmartParamsFromCurve(curve: SpeedCurveSpec): SmartRampParams {
  if (curve.smartParams) return { ...curve.smartParams };
  const pts = curve.points;
  const startSpeed = pts[0]?.speed ?? 1.0;
  const endSpeed = pts[pts.length - 1]?.speed ?? 1.0;
  let minSpeed = startSpeed;
  let maxSpeed = startSpeed;
  let accelPointU = 0.25;
  let decelPointU = 0.55;

  for (const p of pts) {
    if (p.speed > maxSpeed) {
      maxSpeed = p.speed;
      if (p.u > 0 && p.u < 0.85) accelPointU = p.u;
    }
    if (p.speed < minSpeed) {
      minSpeed = p.speed;
      if (p.u > 0.1 && p.u < 0.95) decelPointU = p.u;
    }
  }
  if (decelPointU <= accelPointU + 0.05) {
    decelPointU = Math.min(0.85, accelPointU + 0.25);
  }

  return {
    startSpeed: Number(startSpeed.toFixed(2)),
    endSpeed: Number(endSpeed.toFixed(2)),
    minSpeed: Number(minSpeed.toFixed(2)),
    maxSpeed: Number(maxSpeed.toFixed(2)),
    accelPointU: Number(accelPointU.toFixed(2)),
    decelPointU: Number(decelPointU.toFixed(2)),
    sharpness: curve.style === "action" ? 72 : 22,
    intensityPct: 100,
  };
}
