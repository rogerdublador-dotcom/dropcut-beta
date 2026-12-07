import {
  buildTimeMapping,
  clamp01,
  clampSpeed,
  normalizeCurveSpec,
  SPEED_MAX_LIMIT,
  SPEED_MIN_LIMIT,
} from "../core/curveEngine";
import type { SpeedControlPoint, SpeedCurveSpec, TimeMappingSummary } from "../core/types";

const VIEW_W = 340;
const VIEW_H = 186;
const PAD_L = 34;
const PAD_R = 12;
const PAD_T = 14;
const PAD_B = 22;
const PLOT_W = VIEW_W - PAD_L - PAD_R;
const PLOT_H = VIEW_H - PAD_T - PAD_B;

function speedToNormY(speed: number): number {
  const s = clampSpeed(speed);
  if (s <= 1.0) {
    return ((s - SPEED_MIN_LIMIT) / (1.0 - SPEED_MIN_LIMIT)) * 0.36;
  }
  return 0.36 + (Math.log(s) / Math.log(SPEED_MAX_LIMIT)) * 0.64;
}

function normYToSpeed(ny: number): number {
  const c = clamp01(ny);
  if (c <= 0.36) {
    return clampSpeed(SPEED_MIN_LIMIT + (c / 0.36) * (1.0 - SPEED_MIN_LIMIT));
  }
  const logFrac = (c - 0.36) / 0.64;
  return clampSpeed(Math.exp(logFrac * Math.log(SPEED_MAX_LIMIT)));
}

function uToX(u: number): number {
  return PAD_L + clamp01(u) * PLOT_W;
}

function xToU(x: number): number {
  return clamp01((x - PAD_L) / PLOT_W);
}

function speedToY(speed: number): number {
  return PAD_T + (1 - speedToNormY(speed)) * PLOT_H;
}

function yToSpeed(y: number): number {
  return normYToSpeed(1 - (y - PAD_T) / PLOT_H);
}

export interface CurveViewController {
  setCurve(curve: SpeedCurveSpec, sourceDurationSec?: number): TimeMappingSummary;
  setSourceDuration(sec: number): TimeMappingSummary;
  setPlayheadU(u: number | null, isReverse?: boolean): void;
  getSelectedPointId(): string;
  selectPoint(id: string): void;
  addPointAt(u: number, speed: number): SpeedControlPoint | null;
  deleteSelectedPoint(): boolean;
}

export function mountSpeedCurveEditor(params: {
  container: HTMLElement;
  initialCurve: SpeedCurveSpec;
  sourceDurationSec: number;
  onChange: (curve: SpeedCurveSpec, summary: TimeMappingSummary, selectedPointId: string) => void;
}): CurveViewController {
  let curve = normalizeCurveSpec(params.initialCurve);
  let srcDuration = Math.max(0.2, params.sourceDurationSec || 4.0);
  let selectedPointId =
    curve.points[Math.min(1, curve.points.length - 1)]?.id || curve.points[0]?.id || "";

  type DragState =
    | { kind: "point"; index: number }
    | { kind: "handleIn"; index: number }
    | { kind: "handleOut"; index: number }
    | null;
  let drag: DragState = null;

  function clientToSvg(clientX: number, clientY: number): { x: number; y: number } {
    const rect = params.container.getBoundingClientRect();
    const rx = rect.width > 0 ? ((clientX - rect.left) / rect.width) * VIEW_W : 0;
    const ry = rect.height > 0 ? ((clientY - rect.top) / rect.height) * VIEW_H : 0;
    return { x: rx, y: ry };
  }

  function redraw(): TimeMappingSummary {
    curve = normalizeCurveSpec(curve);
    if (!curve.points.some((p) => p.id === selectedPointId)) {
      selectedPointId = curve.points[0]?.id || "";
    }
    const mapping = buildTimeMapping(curve, srcDuration, 140);
    const isAction = curve.style === "action";
    const accent = isAction ? "#fb7185" : "#22d3ee";
    const accentFill = isAction ? "#881337" : "#083344";

    const parts: string[] = [];
    parts.push(
      `<rect x="${PAD_L}" y="${PAD_T}" width="${PLOT_W}" height="${PLOT_H}" rx="6" fill="#070c18" stroke="#1e294b" stroke-width="1"/>`
    );

    const gridSpeeds = [0.25, 0.5, 1, 2, 4, 8, 16];
    for (const gs of gridSpeeds) {
      const y = speedToY(gs);
      const isOne = gs === 1;
      parts.push(
        `<line x1="${PAD_L}" y1="${y.toFixed(1)}" x2="${PAD_L + PLOT_W}" y2="${y.toFixed(1)}" stroke="${isOne ? "#38bdf8" : "#18223d"}" stroke-width="${isOne ? 1.2 : 1}" stroke-dasharray="${isOne ? "4,3" : "2,3"}" stroke-opacity="${isOne ? 0.65 : 0.85}"/>`,
        `<text x="${PAD_L - 4}" y="${(y + 3).toFixed(1)}" text-anchor="end" fill="${isOne ? "#67e8f9" : "#64748b"}" font-size="8.5" font-family="Consolas, monospace" font-weight="${isOne ? "700" : "400"}">${gs}x</text>`
      );
    }

    for (const frac of [0, 0.25, 0.5, 0.75, 1]) {
      const x = uToX(frac);
      const anchor = frac === 0 ? "start" : frac === 1 ? "end" : "middle";
      parts.push(
        `<line x1="${x.toFixed(1)}" y1="${PAD_T}" x2="${x.toFixed(1)}" y2="${PAD_T + PLOT_H}" stroke="#151f38" stroke-width="1"/>`,
        `<text x="${x.toFixed(1)}" y="${VIEW_H - 6}" text-anchor="${anchor}" fill="#64748b" font-size="8.5" font-family="Consolas, monospace">${(frac * srcDuration).toFixed(1)}s</text>`
      );
    }

    if (curve.reverseSegment && curve.reverseSegment.enabled) {
      const rx0 = uToX(curve.reverseSegment.startU);
      const rx1 = uToX(curve.reverseSegment.endU);
      const rw = Math.max(4, rx1 - rx0);
      parts.push(
        `<rect x="${rx0.toFixed(1)}" y="${PAD_T}" width="${rw.toFixed(1)}" height="${PLOT_H}" fill="#be123c" fill-opacity="0.22" stroke="#fb7185" stroke-width="1" stroke-dasharray="3,2"/>`,
        `<text x="${((rx0 + rx1) * 0.5).toFixed(1)}" y="${PAD_T + 12}" text-anchor="middle" fill="#fda4af" font-size="8" font-weight="700" font-family="Segoe UI, sans-serif">REV ${curve.reverseSegment.speed.toFixed(1)}x</text>`
      );
    }

    if (mapping.samples.length > 1) {
      const ptsStr = mapping.samples.map(
        (s) => `${uToX(s.u).toFixed(1)},${speedToY(s.speed).toFixed(1)}`
      );
      const baseY = speedToY(SPEED_MIN_LIMIT).toFixed(1);
      const areaD = `M ${uToX(0).toFixed(1)},${baseY} L ${ptsStr.join(" L ")} L ${uToX(1).toFixed(1)},${baseY} Z`;
      parts.push(
        `<path d="${areaD}" fill="${accentFill}" fill-opacity="0.42"/>`,
        `<path d="M ${ptsStr.join(" L ")}" fill="none" stroke="${accent}" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>`
      );
    }

    const selIdx = curve.points.findIndex((p) => p.id === selectedPointId);
    if (selIdx !== -1) {
      const sp = curve.points[selIdx];
      const px = uToX(sp.u);
      const py = speedToY(sp.speed);

      if (selIdx > 0 && curve.points[selIdx - 1].segmentMode === "bezier") {
        const hx = uToX(sp.u + sp.handleIn.du);
        const hy = speedToY(clampSpeed(sp.speed + sp.handleIn.ds));
        parts.push(
          `<line x1="${px.toFixed(1)}" y1="${py.toFixed(1)}" x2="${hx.toFixed(1)}" y2="${hy.toFixed(1)}" stroke="#fbbf24" stroke-width="1.4"/>`,
          `<circle cx="${hx.toFixed(1)}" cy="${hy.toFixed(1)}" r="4.5" fill="#fbbf24" stroke="#090e1c" stroke-width="1.3"/>`
        );
      }

      if (selIdx < curve.points.length - 1 && sp.segmentMode === "bezier") {
        const hx = uToX(sp.u + sp.handleOut.du);
        const hy = speedToY(clampSpeed(sp.speed + sp.handleOut.ds));
        parts.push(
          `<line x1="${px.toFixed(1)}" y1="${py.toFixed(1)}" x2="${hx.toFixed(1)}" y2="${hy.toFixed(1)}" stroke="#fbbf24" stroke-width="1.4"/>`,
          `<circle cx="${hx.toFixed(1)}" cy="${hy.toFixed(1)}" r="4.5" fill="#fbbf24" stroke="#090e1c" stroke-width="1.3"/>`
        );
      }
    }

    curve.points.forEach((pt) => {
      const cx = uToX(pt.u);
      const cy = speedToY(pt.speed);
      const isSel = pt.id === selectedPointId;
      parts.push(
        `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${isSel ? 6.5 : 4.8}" fill="${isSel ? "#ffffff" : accent}" stroke="${isSel ? accent : "#070c18"}" stroke-width="${isSel ? 2.4 : 1.5}"/>`
      );
    });

    params.container.innerHTML = `<svg viewBox="0 0 ${VIEW_W} ${VIEW_H}" width="100%" height="100%" preserveAspectRatio="none">${parts.join("")}</svg>`;
    return mapping;
  }

  params.container.addEventListener("mousedown", (ev) => {
    const me = ev as MouseEvent;
    const { x, y } = clientToSvg(me.clientX, me.clientY);

    // Priority 1: Bezier handles on currently selected point
    const selIdx = curve.points.findIndex((p) => p.id === selectedPointId);
    if (selIdx !== -1) {
      const sp = curve.points[selIdx];
      if (selIdx > 0 && curve.points[selIdx - 1].segmentMode === "bezier") {
        const hx = uToX(sp.u + sp.handleIn.du);
        const hy = speedToY(clampSpeed(sp.speed + sp.handleIn.ds));
        if (Math.hypot(hx - x, hy - y) <= 14) {
          me.preventDefault();
          drag = { kind: "handleIn", index: selIdx };
          return;
        }
      }
      if (selIdx < curve.points.length - 1 && sp.segmentMode === "bezier") {
        const hx = uToX(sp.u + sp.handleOut.du);
        const hy = speedToY(clampSpeed(sp.speed + sp.handleOut.ds));
        if (Math.hypot(hx - x, hy - y) <= 14) {
          me.preventDefault();
          drag = { kind: "handleOut", index: selIdx };
          return;
        }
      }
    }

    // Priority 2: Closest control point
    let bestDist = 20;
    let bestIdx = -1;
    curve.points.forEach((pt, idx) => {
      const d = Math.hypot(uToX(pt.u) - x, speedToY(pt.speed) - y);
      if (d < bestDist) {
        bestDist = d;
        bestIdx = idx;
      }
    });
    if (bestIdx !== -1) {
      me.preventDefault();
      selectedPointId = curve.points[bestIdx].id;
      drag = { kind: "point", index: bestIdx };
      const s = redraw();
      params.onChange(curve, s, selectedPointId);
    }
  });

  window.addEventListener("mousemove", (ev) => {
    if (!drag) return;
    const me = ev as MouseEvent;
    const { x, y } = clientToSvg(me.clientX, me.clientY);
    const pt = curve.points[drag.index];
    if (!pt) return;

    if (drag.kind === "point") {
      pt.speed = Number(yToSpeed(y).toFixed(2));
      if (drag.index > 0 && drag.index < curve.points.length - 1) {
        const minU = curve.points[drag.index - 1].u + 0.02;
        const maxU = curve.points[drag.index + 1].u - 0.02;
        pt.u = Number(Math.max(minU, Math.min(maxU, xToU(x))).toFixed(3));
      }
      const s = redraw();
      params.onChange(curve, s, selectedPointId);
    } else if (drag.kind === "handleIn" && drag.index > 0) {
      const prev = curve.points[drag.index - 1];
      const minDu = -(pt.u - prev.u);
      pt.handleIn.du = Number(Math.max(minDu, Math.min(0, xToU(x) - pt.u)).toFixed(3));
      pt.handleIn.ds = Number((yToSpeed(y) - pt.speed).toFixed(2));
      const s = redraw();
      params.onChange(curve, s, selectedPointId);
    } else if (drag.kind === "handleOut" && drag.index < curve.points.length - 1) {
      const next = curve.points[drag.index + 1];
      const maxDu = next.u - pt.u;
      pt.handleOut.du = Number(Math.max(0, Math.min(maxDu, xToU(x) - pt.u)).toFixed(3));
      pt.handleOut.ds = Number((yToSpeed(y) - pt.speed).toFixed(2));
      const s = redraw();
      params.onChange(curve, s, selectedPointId);
    }
  });

  window.addEventListener("mouseup", () => {
    drag = null;
  });

  params.container.addEventListener("dblclick", (ev) => {
    const me = ev as MouseEvent;
    const { x, y } = clientToSvg(me.clientX, me.clientY);
    if (x < PAD_L || x > PAD_L + PLOT_W || y < PAD_T || y > PAD_T + PLOT_H) return;
    const added = controller.addPointAt(Number(xToU(x).toFixed(3)), Number(yToSpeed(y).toFixed(2)));
    if (added) {
      const s = redraw();
      params.onChange(curve, s, selectedPointId);
    }
  });

  const controller: CurveViewController = {
    setCurve(nextCurve, newSrcDur) {
      curve = normalizeCurveSpec(nextCurve);
      if (typeof newSrcDur === "number" && newSrcDur > 0.1) srcDuration = newSrcDur;
      const summary = redraw();
      params.onChange(curve, summary, selectedPointId);
      return summary;
    },
    setSourceDuration(sec) {
      srcDuration = Math.max(0.2, sec || 4.0);
      return redraw();
    },
    setPlayheadU() {
      // Static mode — no continuous animation loop
    },
    getSelectedPointId() {
      return selectedPointId;
    },
    selectPoint(id) {
      selectedPointId = id;
      const summary = redraw();
      params.onChange(curve, summary, selectedPointId);
    },
    addPointAt(u, speed) {
      if (curve.points.length >= 10) return null;
      const cu = clamp01(u);
      if (cu <= 0.02 || cu >= 0.98) return null;
      const newPt: SpeedControlPoint = {
        id: `pt-${Date.now().toString(36).slice(-4)}`,
        u: Number(cu.toFixed(3)),
        speed: clampSpeed(Number(speed.toFixed(2))),
        segmentMode: "bezier",
        handleOut: { du: 0.06, ds: 0 },
        handleIn: { du: -0.06, ds: 0 },
      };
      curve = normalizeCurveSpec({
        ...curve,
        points: [...curve.points, newPt],
      });
      selectedPointId = newPt.id;
      const s = redraw();
      params.onChange(curve, s, selectedPointId);
      return newPt;
    },
    deleteSelectedPoint() {
      const idx = curve.points.findIndex((p) => p.id === selectedPointId);
      if (idx <= 0 || idx >= curve.points.length - 1 || curve.points.length <= 2) return false;
      const filtered = curve.points.filter((p) => p.id !== selectedPointId);
      curve = normalizeCurveSpec({ ...curve, points: filtered });
      selectedPointId = curve.points[Math.min(idx, curve.points.length - 1)].id;
      const s = redraw();
      params.onChange(curve, s, selectedPointId);
      return true;
    },
  };

  const initSummary = redraw();
  params.onChange(curve, initSummary, selectedPointId);
  return controller;
}
