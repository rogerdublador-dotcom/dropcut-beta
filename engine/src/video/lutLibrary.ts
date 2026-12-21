import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { access, copyFile, mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getFfmpegBinary } from "../audio/ffmpeg.js";
import { readSonyXmlMetadata } from "./sonyXmlMetadata.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ENGINE_ROOT = path.resolve(__dirname, "..", "..");
const BUILTIN_LUTS_DIR = path.join(ENGINE_ROOT, "assets", "luts");

export type LutBrandCategory =
  | "Sony"
  | "Canon"
  | "Pana / RED / BMD"
  | "iPhone / Celular"
  | "Normal / Sem Log"
  | "Show / Criativos"
  | "Minha Pasta";

export interface LutDetectResult {
  status: "detected" | "uncertain";
  isLog: boolean;
  profileLabel: string;
  recommendedCategory: LutBrandCategory;
  recommendedLutId: string;
  details: string;
}

export interface LutItem {
  id: string;
  name: string;
  subtitle: string;
  category: LutBrandCategory;
  cameraTag: string;
  isCreative: boolean;
  filePath: string;
  isBuiltin: boolean;
  subfolder?: string;
}

interface BuiltinLutSpec {
  id: string;
  fileName: string;
  name: string;
  subtitle: string;
  category: LutBrandCategory;
  cameraTag: string;
  isCreative: boolean;
  evalRgb: (r: number, g: number, b: number) => [number, number, number];
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function rec709Oetf(l: number): number {
  const x = clamp01(l);
  return x < 0.018 ? 4.5 * x : 1.099 * Math.pow(x, 0.45) - 0.099;
}

function softHighlightRolloff(lin: number, shoulder = 0.85): number {
  if (lin <= shoulder) return Math.max(0, lin);
  const excess = lin - shoulder;
  return shoulder + (1 - shoulder) * Math.tanh(excess / (1 - shoulder));
}

function adjustSaturationRgb(
  r: number,
  g: number,
  b: number,
  sat: number
): [number, number, number] {
  const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return [
    clamp01(luma + (r - luma) * sat),
    clamp01(luma + (g - luma) * sat),
    clamp01(luma + (b - luma) * sat),
  ];
}

function slog3ToLinear(x: number): number {
  const cut = 171.2102946929 / 1023;
  if (x >= cut) {
    return (Math.pow(10, (x * 1023 - 420) / 261.5) * (0.18 + 0.01)) - 0.01;
  }
  return ((x * 1023 - 95) * 0.01125) / (171.2102946929 - 95);
}

function slog2ToLinear(x: number): number {
  const p = 0.030001222851889303;
  if (x >= p) {
    return 0.219 * Math.pow(10, (x - 0.616596 - 0.03) / 0.432699) - 0.037584;
  }
  return (x - 0.030001222851889303) / 3.53881278538813;
}

function clogToLinear(x: number): number {
  return x >= 0.0730597
    ? (Math.pow(10, (x - 0.0730597) / 0.529136) - 1) / 10.1596
    : -(Math.pow(10, (0.0730597 - x) / 0.529136) - 1) / 10.1596;
}

function clog2ToLinear(x: number): number {
  if (x >= 0.092864125) {
    return (Math.pow(10, (x - 0.092864125) / 0.24136077) - 1) / 87.099375;
  }
  return 0;
}

function clog3ToLinear(x: number): number {
  if (x >= 0.125122189) {
    return (Math.pow(10, (x - 0.12783901) / 0.36726845) - 1) / 14.98325;
  }
  return 0;
}

function vlogToLinear(x: number): number {
  const cut1 = 0.181;
  if (x < cut1) return (x - 0.125) / 5.6;
  return Math.pow(10, (x - 0.598206) / 0.241514) - 0.00873;
}

function redLog3G10ToLinear(x: number): number {
  const a = 0.224282;
  const b = 155.975327;
  const c = 0.01;
  if (x < 0) return x / 15.1927;
  return (Math.pow(10, x / a) - 1) / b - c;
}

function bmdFilmGen5ToLinear(x: number): number {
  const cut = 0.005;
  const d = 0.08692876065491224;
  const e = 0.5300133392291939;
  const c = 0.005494072432257808;
  const a = 0.08692876065491224;
  const linCut = (cut - 0.005) >= 0 ? 0.005 : 0;
  void linCut;
  if (x < 0.09) return Math.max(0, (x - 0.09) * 0.04);
  return Math.pow(Math.E, (x - e) / a) - c - d * 0.01;
}

function dlogToLinear(x: number): number {
  if (x <= 0.14) return Math.max(0, (x - 0.0929) / 6.025);
  return (Math.pow(10, (x - 0.584555) / 0.256663) - 0.0108) / 0.9892;
}

function appleLogToLinear(x: number): number {
  const Rt = 0.092814;
  if (x < Rt) return 0;
  return Math.pow(2, (x - 0.576) / 0.085) * 0.18 - 0.01;
}

function hlgToLinear(x: number): number {
  const a = 0.17883277;
  const b = 1 - 4 * a;
  const c = 0.5 - a * Math.log(4 * a);
  if (x <= 0.5) return (x * x) / 3;
  return (Math.exp((x - c) / a) + b) / 12;
}

function makeLogToRec709Evaluator(
  toLinear: (x: number) => number,
  exposureGain: number,
  satBoost: number
): (r: number, g: number, b: number) => [number, number, number] {
  return (r, g, b) => {
    const lr = softHighlightRolloff(Math.max(0, toLinear(r)) * exposureGain, 0.78);
    const lg = softHighlightRolloff(Math.max(0, toLinear(g)) * exposureGain, 0.78);
    const lb = softHighlightRolloff(Math.max(0, toLinear(b)) * exposureGain, 0.78);
    const rr = rec709Oetf(lr);
    const gg = rec709Oetf(lg);
    const bb = rec709Oetf(lb);
    return adjustSaturationRgb(rr, gg, bb, satBoost);
  };
}

function sCurve(v: number, strength: number): number {
  const x = clamp01(v);
  const k = Math.pow(x, 1 + strength) / (Math.pow(x, 1 + strength) + Math.pow(1 - x, 1 + strength));
  return clamp01(x * (1 - strength * 0.5) + k * (strength * 0.5));
}

const BUILTIN_LUTS: BuiltinLutSpec[] = [
  // SONY
  {
    id: "sony_slog3_rec709",
    fileName: "Sony_SLog3_SGamut3Cine_to_Rec709.cube",
    name: "Sony S-Log3 → Rec.709",
    subtitle: "S-Gamut3.Cine (FX3 / A7S3 / A74 / A73)",
    category: "Sony",
    cameraTag: "SONY",
    isCreative: false,
    evalRgb: makeLogToRec709Evaluator(slog3ToLinear, 1.32, 1.18),
  },
  {
    id: "sony_slog2_rec709",
    fileName: "Sony_SLog2_to_Rec709.cube",
    name: "Sony S-Log2 → Rec.709",
    subtitle: "PP7 A7 III / Shows & Eventos",
    category: "Sony",
    cameraTag: "SONY",
    isCreative: false,
    evalRgb: makeLogToRec709Evaluator(slog2ToLinear, 1.26, 1.15),
  },
  {
    id: "sony_hlg3_rec709",
    fileName: "Sony_HLG3_to_Rec709.cube",
    name: "Sony HLG3 → Rec.709",
    subtitle: "BT.2100 HLG Híbrido",
    category: "Sony",
    cameraTag: "SONY",
    isCreative: false,
    evalRgb: makeLogToRec709Evaluator(hlgToLinear, 1.18, 1.08),
  },
  // CANON
  {
    id: "canon_clog_rec709",
    fileName: "Canon_CLog_to_Rec709.cube",
    name: "Canon C-Log → Rec.709",
    subtitle: "EOS R / C100 / C300",
    category: "Canon",
    cameraTag: "CANON",
    isCreative: false,
    evalRgb: makeLogToRec709Evaluator(clogToLinear, 1.38, 1.12),
  },
  {
    id: "canon_clog2_rec709",
    fileName: "Canon_CLog2_to_Rec709.cube",
    name: "Canon C-Log2 → Rec.709",
    subtitle: "C70 / R5C / Cinema Line",
    category: "Canon",
    cameraTag: "CANON",
    isCreative: false,
    evalRgb: makeLogToRec709Evaluator(clog2ToLinear, 1.55, 1.16),
  },
  {
    id: "canon_clog3_rec709",
    fileName: "Canon_CLog3_to_Rec709.cube",
    name: "Canon C-Log3 → Rec.709",
    subtitle: "EOS R5 / R6 II / R7",
    category: "Canon",
    cameraTag: "CANON",
    isCreative: false,
    evalRgb: makeLogToRec709Evaluator(clog3ToLinear, 1.42, 1.14),
  },
  // PANASONIC / RED / BMD / DJI
  {
    id: "pana_vlog_rec709",
    fileName: "Panasonic_VLog_to_Rec709.cube",
    name: "Panasonic V-Log → Rec.709",
    subtitle: "Lumix S5 II / GH5 / GH6 / S1H",
    category: "Pana / RED / BMD",
    cameraTag: "LUMIX",
    isCreative: false,
    evalRgb: makeLogToRec709Evaluator(vlogToLinear, 1.4, 1.15),
  },
  {
    id: "red_log3g10_rec709",
    fileName: "RED_Log3G10_IPP2_to_Rec709.cube",
    name: "RED Log3G10 → Rec.709",
    subtitle: "IPP2 Medium Contrast (Komodo / Raptor)",
    category: "Pana / RED / BMD",
    cameraTag: "RED",
    isCreative: false,
    evalRgb: makeLogToRec709Evaluator(redLog3G10ToLinear, 1.45, 1.16),
  },
  {
    id: "bmd_film_gen5_rec709",
    fileName: "Blackmagic_FilmGen5_to_Rec709.cube",
    name: "Blackmagic Gen5 → Rec.709",
    subtitle: "Pocket 4K/6K / Cinema Camera",
    category: "Pana / RED / BMD",
    cameraTag: "BMD",
    isCreative: false,
    evalRgb: makeLogToRec709Evaluator(bmdFilmGen5ToLinear, 1.45, 1.18),
  },
  {
    id: "dji_dlog_rec709",
    fileName: "DJI_DLog_to_Rec709.cube",
    name: "DJI D-Log → Rec.709",
    subtitle: "Mavic / Air 3 / Osmo Pocket 3",
    category: "Pana / RED / BMD",
    cameraTag: "DJI",
    isCreative: false,
    evalRgb: makeLogToRec709Evaluator(dlogToLinear, 1.48, 1.14),
  },
  // IPHONE / CELULAR
  {
    id: "apple_log_rec709",
    fileName: "Apple_Log_to_Rec709.cube",
    name: "Apple Log → Rec.709",
    subtitle: "iPhone 15/16 Pro (ProRes Log Oficial)",
    category: "iPhone / Celular",
    cameraTag: "APPLE LOG",
    isCreative: false,
    evalRgb: makeLogToRec709Evaluator(appleLogToLinear, 1.35, 1.12),
  },
  {
    id: "apple_hdr_hlg_rec709",
    fileName: "Apple_HDR_HLG_to_Rec709.cube",
    name: "iPhone HDR / HLG → Rec.709",
    subtitle: "Corrige HDR/Dolby Vision estourado de celular",
    category: "iPhone / Celular",
    cameraTag: "HDR 709",
    isCreative: false,
    evalRgb: makeLogToRec709Evaluator(hlgToLinear, 1.12, 1.06),
  },
  {
    id: "celular_normal_cinema",
    fileName: "Celular_Normal_to_Cinema.cube",
    name: "Celular Normal → Cinema",
    subtitle: "Suaviza nitidez digital e estica realces (Sem Log)",
    category: "iPhone / Celular",
    cameraTag: "CELULAR",
    isCreative: true,
    evalRgb: (r, g, b) => {
      const cr = sCurve(r * 0.98 + 0.01, 0.25);
      const cg = sCurve(g * 0.98 + 0.01, 0.24);
      const cb = sCurve(b * 0.97 + 0.01, 0.22);
      const rr = clamp01(cr * 1.02);
      const gg = clamp01(cg * 1.0);
      const bb = clamp01(cb * 0.96);
      return adjustSaturationRgb(rr, gg, bb, 0.96);
    },
  },
  // TAKES GRAVADOS EM PERFIL NORMAL (SEM LOG)
  {
    id: "normal_rec709_clean",
    fileName: "Normal_Rec709_Clean_Base.cube",
    name: "Normal → Rec.709 Clean",
    subtitle: "Takes gravados sem Log (equilibra contraste)",
    category: "Normal / Sem Log",
    cameraTag: "SEM LOG",
    isCreative: true,
    evalRgb: (r, g, b) => {
      const cr = sCurve(r, 0.22);
      const cg = sCurve(g, 0.22);
      const cb = sCurve(b, 0.22);
      return adjustSaturationRgb(cr, cg, cb, 1.05);
    },
  },
  {
    id: "normal_show_punch",
    fileName: "Normal_Show_Palco_Vibrante.cube",
    name: "Normal → Palco & Show",
    subtitle: "Para câmera sem Log (cores vivas sem estourar)",
    category: "Normal / Sem Log",
    cameraTag: "SEM LOG",
    isCreative: true,
    evalRgb: (r, g, b) => {
      const cr = sCurve(r, 0.34);
      const cg = sCurve(g, 0.32);
      const cb = sCurve(b, 0.36);
      const luma = (cr + cg + cb) / 3;
      const rr = clamp01(cr + luma * 0.05);
      const gg = clamp01(cg);
      const bb = clamp01(cb + (1 - luma) * 0.06);
      return adjustSaturationRgb(rr, gg, bb, 1.12);
    },
  },
  {
    id: "normal_skin_film",
    fileName: "Normal_Pele_Filme_Suave.cube",
    name: "Normal → Pele & Filme",
    subtitle: "Protege tons de pele em perfil padrão Rec.709",
    category: "Normal / Sem Log",
    cameraTag: "SEM LOG",
    isCreative: true,
    evalRgb: (r, g, b) => {
      const cr = softHighlightRolloff(sCurve(r, 0.28), 0.88);
      const cg = softHighlightRolloff(sCurve(g, 0.26), 0.88);
      const cb = softHighlightRolloff(sCurve(b, 0.26), 0.88);
      return adjustSaturationRgb(cr * 1.02, cg, cb * 0.96, 1.03);
    },
  },
  // CREATIVE SHOW / AFTERMOVIE
  {
    id: "creative_neon_balada",
    fileName: "DropCut_Neon_Balada.cube",
    name: "Neon Balada",
    subtitle: "Cyan nas sombras + Magenta no palco",
    category: "Show / Criativos",
    cameraTag: "SHOW",
    isCreative: true,
    evalRgb: (r, g, b) => {
      const cr = sCurve(r, 0.45);
      const cg = sCurve(g, 0.4);
      const cb = sCurve(b, 0.48);
      const sh = 1 - (cr + cg + cb) / 3;
      const hi = (cr + cg + cb) / 3;
      const rr = clamp01(cr + hi * 0.08 - sh * 0.05);
      const gg = clamp01(cg + sh * 0.03 - hi * 0.04);
      const bb = clamp01(cb + sh * 0.1 + hi * 0.09);
      return adjustSaturationRgb(rr, gg, bb, 1.18);
    },
  },
  {
    id: "creative_festival_punch",
    fileName: "DropCut_Festival_Punch.cube",
    name: "Festival Punch (Teal & Orange)",
    subtitle: "Pele quente + Azul vibrante de LED",
    category: "Show / Criativos",
    cameraTag: "SHOW",
    isCreative: true,
    evalRgb: (r, g, b) => {
      const cr = sCurve(r, 0.5);
      const cg = sCurve(g, 0.45);
      const cb = sCurve(b, 0.5);
      const luma = (cr + cg + cb) / 3;
      const rr = clamp01(cr + luma * 0.09 - (1 - luma) * 0.06);
      const gg = clamp01(cg + (1 - luma) * 0.03);
      const bb = clamp01(cb + (1 - luma) * 0.09 - luma * 0.08);
      return adjustSaturationRgb(rr, gg, bb, 1.2);
    },
  },
  {
    id: "creative_show_dvd_warm",
    fileName: "DropCut_Show_DVD_Warm.cube",
    name: "Show DVD Warm",
    subtitle: "Pele natural dourada + Contraste filme",
    category: "Show / Criativos",
    cameraTag: "DVD",
    isCreative: true,
    evalRgb: (r, g, b) => {
      const cr = sCurve(r, 0.35);
      const cg = sCurve(g, 0.34);
      const cb = sCurve(b, 0.32);
      const rr = clamp01(cr * 1.05 + 0.015);
      const gg = clamp01(cg * 1.01 + 0.005);
      const bb = clamp01(cb * 0.92);
      return adjustSaturationRgb(rr, gg, bb, 1.08);
    },
  },
  {
    id: "creative_dark_club",
    fileName: "DropCut_Dark_Club_Contrast.cube",
    name: "Dark Club Contrast",
    subtitle: "Pretos fundos de balada sem estourar luz",
    category: "Show / Criativos",
    cameraTag: "CLUB",
    isCreative: true,
    evalRgb: (r, g, b) => {
      const cr = sCurve(Math.max(0, r * 1.02 - 0.02), 0.6);
      const cg = sCurve(Math.max(0, g * 1.02 - 0.02), 0.6);
      const cb = sCurve(Math.max(0, b * 1.04 - 0.015), 0.6);
      return adjustSaturationRgb(cr, cg, cb, 1.12);
    },
  },
];

let builtinReadyPromise: Promise<void> | null = null;
const lutThumbCache = new Map<string, Buffer>();

function formatCubeFile(
  title: string,
  size: number,
  evalRgb: (r: number, g: number, b: number) => [number, number, number]
): string {
  const lines: string[] = [
    `TITLE "${title}"`,
    `LUT_3D_SIZE ${size}`,
    `DOMAIN_MIN 0.0 0.0 0.0`,
    `DOMAIN_MAX 1.0 1.0 1.0`,
  ];
  const denom = size - 1;
  // .cube standard order: R fastest, then G, then B slowest
  for (let bi = 0; bi < size; bi++) {
    const b = bi / denom;
    for (let gi = 0; gi < size; gi++) {
      const g = gi / denom;
      for (let ri = 0; ri < size; ri++) {
        const r = ri / denom;
        const [or, og, ob] = evalRgb(r, g, b);
        lines.push(`${or.toFixed(6)} ${og.toFixed(6)} ${ob.toFixed(6)}`);
      }
    }
  }
  return lines.join("\n") + "\n";
}

function escapeFfmpegFilterPath(p: string): string {
  return p.replace(/\\/g, "/").replace(/:/g, "\\:").replace(/'/g, "\\'");
}

function runFfmpegLutCapture(args: string[]): Promise<Buffer> {
  const ffmpeg = getFfmpegBinary();
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpeg, args, { windowsHide: true });
    const chunks: Buffer[] = [];
    let stderr = "";
    child.stdout.on("data", (d: Buffer) => chunks.push(d));
    child.stderr.on("data", (d: Buffer) => {
      stderr += d.toString("utf-8");
    });
    child.on("error", reject);
    child.on("close", (code) => {
      const out = Buffer.concat(chunks);
      if (code === 0 && out.length > 100) resolve(out);
      else reject(new Error(stderr.trim() || `FFmpeg LUT erro (${code})`));
    });
  });
}

async function ensureDefaultReferenceImage(): Promise<string> {
  const refPath = path.join(BUILTIN_LUTS_DIR, "ref_stage_default.jpg");
  try {
    const st = await stat(refPath);
    if (st.isFile() && st.size > 500) return refPath;
  } catch {
    // Generate rich colorful stage/skin/neon test chart once via FFmpeg
  }

  await mkdir(BUILTIN_LUTS_DIR, { recursive: true });
  const ffmpeg = getFfmpegBinary();
  await new Promise<void>((resolve, reject) => {
    const vf = [
      // Rich stage backdrop gradient + colorful spotlights + skin-tone swatch + contrast bars
      "geq=r='clip(40+150*exp(-((X-240)*(X-240)+(Y-70)*(Y-70))/3200)+140*(X/W)*0.6+35,0,255)':g='clip(35+115*exp(-((X-90)*(X-90)+(Y-85)*(Y-85))/2800)+125*exp(-((X-240)*(X-240)+(Y-70)*(Y-70))/3600)+30,0,255)':b='clip(55+185*exp(-((X-90)*(X-90)+(Y-85)*(Y-85))/3200)+90*exp(-((X-160)*(X-160)+(Y-150)*(Y-150))/2600)+45,0,255)'",
      "drawbox=x=122:y=56:w=76:h=74:color=#c99679:t=fill",
      "drawbox=x=122:y=130:w=76:h=34:color=#2a2f3d:t=fill",
      "drawbox=x=18:y=152:w=42:h=14:color=#22d3ee:t=fill",
      "drawbox=x=66:y=152:w=42:h=14:color=#f59e0b:t=fill",
      "drawbox=x=212:y=152:w=42:h=14:color=#f43f5e:t=fill",
      "drawbox=x=260:y=152:w=42:h=14:color=#e2e8f0:t=fill",
    ].join(",");
    const proc = spawn(
      ffmpeg,
      [
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        "-f",
        "lavfi",
        "-i",
        "color=c=#1b1e29:s=320x180:d=0.1",
        "-vframes",
        "1",
        "-vf",
        vf,
        "-q:v",
        "4",
        refPath,
      ],
      { windowsHide: true }
    );
    let stderr = "";
    proc.stderr.on("data", (d: Buffer) => {
      stderr += d.toString();
    });
    proc.on("error", reject);
    proc.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(stderr || `Falha ao gerar imagem base (${code})`));
    });
  });

  return refPath;
}

async function syncCommonAdobeLutsBestEffort(cubePath: string, spec: BuiltinLutSpec): Promise<void> {
  const baseAppSupport =
    process.platform === "darwin"
      ? path.join(os.homedir(), "Library", "Application Support")
      : process.env.APPDATA;
  if (!baseAppSupport) return;
  const sub = spec.isCreative ? "Creative" : "Technical";
  const destDir = path.join(baseAppSupport, "Adobe", "Common", "LUTs", sub, "DropCut");
  try {
    await mkdir(destDir, { recursive: true });
    await copyFile(cubePath, path.join(destDir, spec.fileName));
  } catch {
    // Optional OS convenience sync
  }
}

export async function ensureBuiltinLuts(): Promise<void> {
  if (!builtinReadyPromise) {
    builtinReadyPromise = (async () => {
      await mkdir(BUILTIN_LUTS_DIR, { recursive: true });
      await ensureDefaultReferenceImage();
      for (const spec of BUILTIN_LUTS) {
        const dest = path.join(BUILTIN_LUTS_DIR, spec.fileName);
        let exists = false;
        try {
          const st = await stat(dest);
          exists = st.isFile() && st.size > 1000;
        } catch {
          exists = false;
        }
        if (!exists) {
          const cubeData = formatCubeFile(spec.name, 17, spec.evalRgb);
          await writeFile(dest, cubeData, "utf-8");
        }
        void syncCommonAdobeLutsBestEffort(dest, spec);
      }
    })();
  }
  await builtinReadyPromise;
}

function getDisplayLutName(fileName: string): string {
  return path.basename(fileName, path.extname(fileName)).replace(/[_-]+/g, " ").trim();
}

export async function listLutItems(customDir?: string): Promise<{
  items: LutItem[];
  customFolders: string[];
}> {
  await ensureBuiltinLuts();

  const items: LutItem[] = BUILTIN_LUTS.map((spec) => ({
    id: spec.id,
    name: spec.name,
    subtitle: spec.subtitle,
    category: spec.category,
    cameraTag: spec.cameraTag,
    isCreative: spec.isCreative,
    filePath: path.join(BUILTIN_LUTS_DIR, spec.fileName),
    isBuiltin: true,
  }));

  const customFoldersSet = new Set<string>();
  if (customDir) {
    try {
      await access(customDir);
      async function walk(curDir: string, relSub: string): Promise<void> {
        const entries = await readdir(curDir, { withFileTypes: true });
        for (const entry of entries) {
          const fullPath = path.join(curDir, entry.name);
          if (entry.isDirectory()) {
            const nextSub = relSub ? `${relSub}/${entry.name}` : entry.name;
            await walk(fullPath, nextSub);
            continue;
          }
          if (!entry.isFile()) continue;
          const ext = path.extname(entry.name).toLowerCase();
          if (ext !== ".cube" && ext !== ".3dl") continue;

          const subLabel = relSub || "Raiz";
          customFoldersSet.add(subLabel);
          items.push({
            id: `custom_${Buffer.from(fullPath).toString("base64url").slice(0, 18)}`,
            name: getDisplayLutName(entry.name),
            subtitle: relSub ? `Minha Pasta • ${relSub}` : "Minha Pasta (.cube)",
            category: "Minha Pasta",
            cameraTag: "CUBE",
            isCreative: false,
            filePath: fullPath,
            isBuiltin: false,
            subfolder: subLabel,
          });
        }
      }
      await walk(customDir, "");
    } catch {
      // Ignore unreachable custom LUT folder
    }
  }

  return {
    items,
    customFolders: [...customFoldersSet].sort((a, b) =>
      a === "Raiz" ? -1 : b === "Raiz" ? 1 : a.localeCompare(b)
    ),
  };
}

export async function extractTimelineLutReferenceFrame(
  mediaPath: string,
  timeSeconds = 0
): Promise<string> {
  await access(mediaPath);
  const hash = createHash("sha1")
    .update(`${mediaPath}|${timeSeconds.toFixed(2)}`)
    .digest("hex")
    .slice(0, 14);
  const refDir = path.join(os.tmpdir(), "dropcut-lut-refs");
  await mkdir(refDir, { recursive: true });
  const outPath = path.join(refDir, `ref_${hash}.jpg`);

  try {
    const st = await stat(outPath);
    if (st.isFile() && st.size > 500) return outPath;
  } catch {
    // Extract fresh frame
  }

  const ffmpeg = getFfmpegBinary();
  const safeSeek = Math.max(0, timeSeconds);
  await new Promise<void>((resolve, reject) => {
    const proc = spawn(
      ffmpeg,
      [
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        "-ss",
        safeSeek.toFixed(3),
        "-i",
        mediaPath,
        "-vframes",
        "1",
        "-vf",
        "scale='if(gt(iw,ih),320,-2)':'if(gt(iw,ih),-2,180)'",
        "-q:v",
        "4",
        outPath,
      ],
      { windowsHide: true }
    );
    let stderr = "";
    proc.stderr.on("data", (d: Buffer) => {
      stderr += d.toString();
    });
    proc.on("error", reject);
    proc.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(stderr || `Falha ao extrair frame (${code})`));
    });
  });

  return outPath;
}

export async function getRawLutReferenceJpeg(customRefPath?: string): Promise<Buffer> {
  await ensureBuiltinLuts();
  const target = customRefPath || (await ensureDefaultReferenceImage());
  await access(target);
  return readFile(target);
}

export async function getLutPreviewThumbJpeg(params: {
  id: string;
  customPath?: string;
  customRefPath?: string;
}): Promise<Buffer> {
  await ensureBuiltinLuts();

  let cubePath = params.customPath;
  if (!cubePath) {
    const spec = BUILTIN_LUTS.find((s) => s.id === params.id);
    if (!spec) throw new Error("LUT não encontrada.");
    cubePath = path.join(BUILTIN_LUTS_DIR, spec.fileName);
  }
  await access(cubePath);

  const refPath = params.customRefPath || (await ensureDefaultReferenceImage());
  await access(refPath);

  const cacheKey = `${cubePath}|${refPath}`;
  const cached = lutThumbCache.get(cacheKey);
  if (cached) return cached;

  const escLut = escapeFfmpegFilterPath(cubePath);
  const jpeg = await runFfmpegLutCapture([
    "-y",
    "-hide_banner",
    "-loglevel",
    "error",
    "-i",
    refPath,
    "-vframes",
    "1",
    "-vf",
    `lut3d=file='${escLut}',scale='if(gt(iw,ih),240,-2)':'if(gt(iw,ih),-2,150)'`,
    "-f",
    "image2",
    "-vcodec",
    "mjpeg",
    "-q:v",
    "5",
    "-",
  ]);

  if (lutThumbCache.size > 150) {
    const firstKey = lutThumbCache.keys().next().value;
    if (firstKey) lutThumbCache.delete(firstKey);
  }
  lutThumbCache.set(cacheKey, jpeg);
  return jpeg;
}

/**
 * Inspects container/stream metadata, optional Sony XML sidecars (including ILCE-7M3/FX3 Item attributes),
 * and pixel contrast/saturation to detect Log vs Normal Rec.709 cleanly.
 */
export async function detectClipColorProfile(
  mediaPath: string,
  timeSeconds = 0.5
): Promise<LutDetectResult> {
  await access(mediaPath);
  const sonyXml = await readSonyXmlMetadata(mediaPath);
  const sonyXmlGamma = sonyXml?.captureGammaEquation?.toLowerCase() || null;

  const ffmpeg = getFfmpegBinary();
  const safeSeek = Math.max(0, timeSeconds);
  const { stdout, stderr } = await new Promise<{ stdout: Buffer; stderr: string }>((resolve) => {
    const proc = spawn(
      ffmpeg,
      [
        "-noautorotate",
        "-ss",
        safeSeek.toFixed(3),
        "-i",
        mediaPath,
        "-vframes",
        "1",
        "-vf",
        "scale=32:18:flags=area",
        "-f",
        "rawvideo",
        "-pix_fmt",
        "rgb24",
        "-",
      ],
      { windowsHide: true }
    );
    const chunks: Buffer[] = [];
    let err = "";
    proc.stdout.on("data", (d: Buffer) => chunks.push(d));
    proc.stderr.on("data", (d: Buffer) => {
      err += d.toString("utf-8");
    });
    proc.on("close", () => resolve({ stdout: Buffer.concat(chunks), stderr: err }));
    proc.on("error", () => resolve({ stdout: Buffer.alloc(0), stderr: err }));
  });

  const lowerErr = stderr.toLowerCase();
  const isApple =
    lowerErr.includes("com.apple.") ||
    lowerErr.includes("apple") ||
    lowerErr.includes("iphone") ||
    path.extname(mediaPath).toLowerCase() === ".mov";
  const isSonyTag = lowerErr.includes("sony") || lowerErr.includes("xavc") || Boolean(sonyXmlGamma);
  const isHlg =
    lowerErr.includes("arib-std-b67") || (sonyXmlGamma ? sonyXmlGamma.includes("hlg") : false);
  const isPqHdr = lowerErr.includes("smpte2084");
  const hasExplicitBt709 = lowerErr.includes("bt709");

  // Compute pixel luma range & saturation on 32x18 sample
  let pMin = 255;
  let pMax = 0;
  let satSum = 0;
  let count = 0;
  if (stdout.length >= 32 * 18 * 3) {
    const lumas: number[] = [];
    for (let i = 0; i < 32 * 18; i++) {
      const r = stdout[i * 3];
      const g = stdout[i * 3 + 1];
      const b = stdout[i * 3 + 2];
      const maxC = Math.max(r, g, b);
      const minC = Math.min(r, g, b);
      const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      lumas.push(luma);
      satSum += maxC > 0 ? (maxC - minC) / maxC : 0;
      count++;
    }
    lumas.sort((a, b) => a - b);
    pMin = lumas[Math.floor(lumas.length * 0.05)];
    pMax = lumas[Math.floor(lumas.length * 0.95)];
  }
  const avgSat = count > 0 ? satSum / count : 0;
  const contrastSpan = pMax - pMin;
  const looksVisuallyLog = count > 0 && pMin >= 18 && pMax <= 232 && contrastSpan < 165 && avgSat < 0.22;

  // 1. Sony XML sidecar explicit detection (supports both CaptureGammaEquation value="user9" & tag body)
  if (sonyXmlGamma) {
    const camTag = sonyXml?.cameraLabel ? `${sonyXml.cameraLabel} • ` : "";
    if (sonyXmlGamma.includes("slog3") || sonyXmlGamma.includes("s-log3") || sonyXmlGamma === "user9") {
      return {
        status: "detected",
        isLog: true,
        profileLabel: `Sony S-Log3 (${sonyXml?.modelName || "XML da câmera"})`,
        recommendedCategory: "Sony",
        recommendedLutId: "sony_slog3_rec709",
        details: `${camTag}Metadado XML encontrado (${sonyXmlGamma}). Recomendado: Sony S-Log3 → Rec.709.`,
      };
    }
    if (sonyXmlGamma.includes("slog2") || sonyXmlGamma.includes("s-log2") || sonyXmlGamma === "user7") {
      return {
        status: "detected",
        isLog: true,
        profileLabel: `Sony S-Log2 (${sonyXml?.modelName || "XML da câmera"})`,
        recommendedCategory: "Sony",
        recommendedLutId: "sony_slog2_rec709",
        details: `${camTag}Metadado XML encontrado (${sonyXmlGamma}). Recomendado: Sony S-Log2 → Rec.709.`,
      };
    }
    if (sonyXmlGamma.includes("hlg") || sonyXmlGamma.includes("bt2100")) {
      return {
        status: "detected",
        isLog: true,
        profileLabel: `Sony HLG (${sonyXml?.modelName || "XML da câmera"})`,
        recommendedCategory: "Sony",
        recommendedLutId: "sony_hlg3_rec709",
        details: `${camTag}Metadado XML HLG encontrado (${sonyXmlGamma}). Recomendado: Sony HLG3 → Rec.709.`,
      };
    }
    if (sonyXmlGamma.includes("cine") || sonyXmlGamma === "user8" || sonyXmlGamma === "user6") {
      return {
        status: "detected",
        isLog: true,
        profileLabel: `Sony Cine / Log (${sonyXml?.modelName || "XML da câmera"})`,
        recommendedCategory: "Sony",
        recommendedLutId: "sony_slog2_rec709",
        details: `${camTag}Picture Profile Cine detectado no XML (${sonyXmlGamma}).`,
      };
    }
    if (sonyXmlGamma.includes("rec709") || sonyXmlGamma.includes("itu709") || sonyXmlGamma.includes("standard")) {
      return {
        status: "detected",
        isLog: false,
        profileLabel: `Normal Rec.709 (${sonyXml?.modelName || "XML Sony"})`,
        recommendedCategory: "Normal / Sem Log",
        recommendedLutId: "normal_rec709_clean",
        details: `${camTag}XML indica perfil padrão Rec.709 (sem Log).`,
      };
    }
  }

  // 2. Explicit Apple Log / QuickTime / HDR HLG detection
  if (lowerErr.includes("apple log") || (isApple && looksVisuallyLog)) {
    return {
      status: "detected",
      isLog: true,
      profileLabel: "Apple Log (iPhone ProRes Log)",
      recommendedCategory: "iPhone / Celular",
      recommendedLutId: "apple_log_rec709",
      details: "Metadado QuickTime/Apple com perfil plano detectado. Recomendado: Apple Log → Rec.709.",
    };
  }

  if (isHlg || isPqHdr) {
    return {
      status: "detected",
      isLog: true,
      profileLabel: isApple ? "iPhone HDR / HLG (BT.2020)" : "HLG / HDR (ARIB STD-B67)",
      recommendedCategory: isApple ? "iPhone / Celular" : "Sony",
      recommendedLutId: isApple ? "apple_hdr_hlg_rec709" : "sony_hlg3_rec709",
      details: "Curva HDR HLG detectada no cabeçalho do arquivo. Recomendado converter para Rec.709.",
    };
  }

  // 3. Looks visually Log (washed highlights/blacks, desaturated) WITHOUT explicit camera tag -> ask user cleanly!
  if (looksVisuallyLog) {
    if (isSonyTag) {
      return {
        status: "detected",
        isLog: true,
        profileLabel: "Sony Log (Detectado na Imagem + XAVC)",
        recommendedCategory: "Sony",
        recommendedLutId: "sony_slog3_rec709",
        details: `Imagem com baixíssimo contraste (${Math.round(pMin)}–${Math.round(pMax)}) e tags Sony. Sugestão: S-Log3/S-Log2 → Rec.709.`,
      };
    }
    return {
      status: "uncertain",
      isLog: true,
      profileLabel: "Perfil LOG detectado (Câmera não informada)",
      recommendedCategory: "Sony",
      recommendedLutId: "sony_slog3_rec709",
      details: `A imagem parece estar em LOG (preto ${Math.round(pMin)}, branco ${Math.round(pMax)}), mas o arquivo não diz qual câmera gravou. Selecione o perfil no pop-up!`,
    };
  }

  // 4. Explicit Rec.709 / Normal profile with full contrast & normal saturation
  if ((hasExplicitBt709 || isApple) && contrastSpan >= 145) {
    return {
      status: "detected",
      isLog: false,
      profileLabel: isApple ? "Celular / iPhone Normal (Sem Log)" : "Perfil Normal Rec.709 (Sem Log)",
      recommendedCategory: isApple ? "iPhone / Celular" : "Normal / Sem Log",
      recommendedLutId: isApple ? "celular_normal_cinema" : "normal_rec709_clean",
      details: "Take gravado em perfil normal Rec.709 (sem Log). Use LUTs de acabamento ou Show/Criativos.",
    };
  }

  // 5. Fallback uncertain -> open profile selector popup!
  return {
    status: "uncertain",
    isLog: false,
    profileLabel: "Não foi possível confirmar o perfil pelos metadados",
    recommendedCategory: "Normal / Sem Log",
    recommendedLutId: "normal_rec709_clean",
    details: "O arquivo não trouxe metadado explícito de Log/Rec.709. Escolha o perfil da câmera manualmente.",
  };
}
