import type { StemOutput } from "../services/engineClient";

const STEM_ICON_SVG: Record<StemOutput["key"], { color: string; bg: string; svg: string }> = {
  vocals: {
    color: "#22d3ee",
    bg: "#0e2936",
    // Solid filled microphone silhouette
    svg: `<svg viewBox="0 0 24 24" width="15" height="15">
      <rect x="9" y="2" width="6" height="11" rx="3" fill="#22d3ee"/>
      <path d="M5 10a1 1 0 0 1 2 0 5 5 0 0 0 10 0 1 1 0 1 1 2 0 7 7 0 0 1-6 6.92V19h3a1 1 0 1 1 0 2H8a1 1 0 1 1 0-2h3v-2.08A7 7 0 0 1 5 10z" fill="#22d3ee"/>
    </svg>`,
  },
  drums: {
    color: "#f59e0b",
    bg: "#2f200b",
    // Solid filled drum + drumsticks silhouette
    svg: `<svg viewBox="0 0 24 24" width="15" height="15">
      <path d="M5.7 3.3a1 1 0 0 1 1.4 0L11 7.2a1 1 0 0 1-1.4 1.4L5.7 4.7a1 1 0 0 1 0-1.4zm12.6 0a1 1 0 0 1 0 1.4l-3.9 3.9A1 1 0 0 1 13 7.2l3.9-3.9a1 1 0 0 1 1.4 0z" fill="#fbbf24"/>
      <ellipse cx="12" cy="11" rx="8" ry="3.2" fill="#f59e0b"/>
      <path d="M4 12.6c1.9 1.3 4.8 2 8 2s6.1-.7 8-2V17c0 2-3.6 3.5-8 3.5S4 19 4 17v-4.4z" fill="#d97706"/>
    </svg>`,
  },
  bass: {
    color: "#f43f5e",
    bg: "#33121c",
    // Solid filled electric bass guitar silhouette
    svg: `<svg viewBox="0 0 24 24" width="15" height="15">
      <path d="M19.8 2.8a1.4 1.4 0 0 1 1.4 1.4l-.8 2.4-2.8-2.8 2.2-.8a1.4 1.4 0 0 1 0-.2zm-3.1 2.1l2.4 2.4-4.7 4.7c.7 1.3.5 3.1-.7 4.3-1.4 1.4-3.7 1.7-5.5.8l-1.4 1.4a2.2 2.2 0 0 1-3.1 0 2.2 2.2 0 0 1 0-3.1l1.4-1.4c-.9-1.8-.6-4.1.8-5.5 1.2-1.2 3-1.4 4.3-.7l4.7-4.7z" fill="#f43f5e"/>
      <circle cx="9.2" cy="14.8" r="1.4" fill="#33121c"/>
    </svg>`,
  },
  other: {
    color: "#a855f7",
    bg: "#26143b",
    // Solid filled keyboard / synthesizer keys
    svg: `<svg viewBox="0 0 24 24" width="15" height="15">
      <rect x="2" y="5" width="20" height="14" rx="2.5" fill="#a855f7"/>
      <rect x="6.5" y="5" width="2" height="8" rx="0.8" fill="#26143b"/>
      <rect x="11" y="5" width="2" height="8" rx="0.8" fill="#26143b"/>
      <rect x="15.5" y="5" width="2" height="8" rx="0.8" fill="#26143b"/>
      <rect x="7.2" y="13" width="0.8" height="6" fill="#26143b"/>
      <rect x="11.7" y="13" width="0.8" height="6" fill="#26143b"/>
      <rect x="16.2" y="13" width="0.8" height="6" fill="#26143b"/>
    </svg>`,
  },
  instrumental: {
    color: "#a855f7",
    bg: "#26143b",
    // Solid filled double eighth music note
    svg: `<svg viewBox="0 0 24 24" width="15" height="15">
      <path d="M9 4.5a1 1 0 0 1 .8-.98l10-1.5A1 1 0 0 1 21 3v12.5a3.5 3.5 0 1 1-2-3.16V6.3l-8 1.2V17.5a3.5 3.5 0 1 1-2-3.16V4.5z" fill="#a855f7"/>
    </svg>`,
  },
};

export function getStemIconBadgeHtml(key: StemOutput["key"]): string {
  const def = STEM_ICON_SVG[key] ?? STEM_ICON_SVG.other;
  return `<div style="width:28px;height:28px;border-radius:14px;background-color:${def.bg};border:1px solid ${def.color};display:flex;align-items:center;justify-content:center;flex-shrink:0;margin-right:9px;">${def.svg}</div>`;
}
