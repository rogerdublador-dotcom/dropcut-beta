import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import { mkdir, readdir, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getFfmpegBinary } from "../audio/ffmpeg.js";
import { getLibraryPrefsSync } from "../beta/betaClient.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export interface OverlayItem {
  id: string;
  name: string;
  category: "Light Leaks" | "Flash & Strobe" | "Filme & Retrô" | "Show & Atmosfera" | "Minha Pasta";
  subfolder?: string;
  desc: string;
  previewColorA: string;
  previewColorB: string;
  filePath: string;
  recommendedBlend: "screen" | "overlay";
}

export interface OverlayListResponse {
  items: OverlayItem[];
  customFolders: string[];
}

interface BuiltinOverlaySpec {
  id: string;
  fileName: string;
  name: string;
  category: Exclude<OverlayItem["category"], "Minha Pasta">;
  desc: string;
  previewColorA: string;
  previewColorB: string;
  recommendedBlend: "screen" | "overlay";
  lavfiInput: string;
  vf: string;
}

const BUILTIN_OVERLAYS: BuiltinOverlaySpec[] = [
  {
    id: "ov-light-warm",
    fileName: "DropCut_LightLeak_Quente.mp4",
    name: "Light Leak Show Quente",
    category: "Light Leaks",
    desc: "Vazamento dourado/âmbar orgânico (Screen)",
    previewColorA: "#f59e0b",
    previewColorB: "#ef4444",
    recommendedBlend: "screen",
    lavfiInput: "color=c=black:s=480x270:d=4:r=30",
    vf: "geq=r='clip(255*pow(max(0,0.55+0.45*sin(X/130-T*2.1)+0.35*cos(Y/110+T*1.4)),1.7),0,255)':g='clip(145*pow(max(0,0.45+0.45*sin(X/130-T*2.1)+0.3*cos(Y/110+T*1.4)),2.2),0,255)':b='clip(35*sin(T*2+X/90),0,90)',scale=1920:1080:flags=bilinear,format=yuv420p",
  },
  {
    id: "ov-light-neon",
    fileName: "DropCut_LightLeak_Neon.mp4",
    name: "Light Leak Neon Festival",
    category: "Light Leaks",
    desc: "Glow cyan + magenta dinâmico (Screen)",
    previewColorA: "#22d3ee",
    previewColorB: "#a855f7",
    recommendedBlend: "screen",
    lavfiInput: "color=c=black:s=480x270:d=4:r=30",
    vf: "geq=r='clip(210*pow(max(0,sin(X/110+T*2.0)*cos(Y/100-T)),1.6),0,255)':g='clip(220*pow(max(0,cos(X/130-T*1.8)*sin(Y/120+T)),2.0),0,255)':b='clip(255*pow(max(0,0.5+0.5*sin((X+Y)/150+T*2.2)),1.5),0,255)',scale=1920:1080:flags=bilinear,format=yuv420p",
  },
  {
    id: "ov-anamorphic-streak",
    fileName: "DropCut_LensFlare_Azul.mp4",
    name: "Lens Flare Anamórfico",
    category: "Light Leaks",
    desc: "Feixe horizontal de lente show (Screen)",
    previewColorA: "#38bdf8",
    previewColorB: "#0284c7",
    recommendedBlend: "screen",
    lavfiInput: "color=c=black:s=480x270:d=4:r=30",
    vf: "geq=r='clip(110*exp(-abs(Y-135)/9)*(0.5+0.5*sin(T*4.5)),0,255)':g='clip(210*exp(-abs(Y-135)/11)*(0.5+0.5*sin(T*4.5)),0,255)':b='clip(255*exp(-abs(Y-135)/14)*(0.5+0.5*sin(T*4.5)),0,255)',scale=1920:1080:flags=bilinear,format=yuv420p",
  },
  {
    id: "ov-strobe-arena",
    fileName: "DropCut_Strobe_Arena.mp4",
    name: "Strobe Arena 128 BPM",
    category: "Flash & Strobe",
    desc: "Pulso rápido de luz palco (Screen)",
    previewColorA: "#f8fafc",
    previewColorB: "#38bdf8",
    recommendedBlend: "screen",
    lavfiInput: "color=c=black:s=480x270:d=4:r=30",
    vf: "geq=r='clip(255*pow(abs(sin(T*6.7)),10),0,255)':g='clip(255*pow(abs(sin(T*6.7)),10),0,255)':b='clip(255*pow(abs(sin(T*6.7)),8),0,255)',scale=1920:1080:flags=bilinear,format=yuv420p",
  },
  {
    id: "ov-flash-white-hit",
    fileName: "DropCut_Flash_Impacto.mp4",
    name: "Flash Luz Impacto",
    category: "Flash & Strobe",
    desc: "Clarão rápido no drop (Screen)",
    previewColorA: "#ffffff",
    previewColorB: "#94a3b8",
    recommendedBlend: "screen",
    lavfiInput: "color=c=white:s=480x270:d=1.2:r=30",
    vf: "fade=t=out:st=0.05:d=0.65,scale=1920:1080:flags=bilinear,format=yuv420p",
  },
  {
    id: "ov-film-grain",
    fileName: "DropCut_Film_Grain_35mm.mp4",
    name: "Film Grain 35mm",
    category: "Filme & Retrô",
    desc: "Textura granulada cinema (Overlay)",
    previewColorA: "#94a3b8",
    previewColorB: "#334155",
    recommendedBlend: "overlay",
    lavfiInput: "color=c=#808080:s=1920x1080:d=4:r=30",
    vf: "noise=alls=36:allf=t+u,format=yuv420p",
  },
  {
    id: "ov-crt-scanlines",
    fileName: "DropCut_Scanlines_VHS.mp4",
    name: "CRT / VHS Scanlines",
    category: "Filme & Retrô",
    desc: "Linhas retrô + ruído analógico (Screen)",
    previewColorA: "#22d3ee",
    previewColorB: "#0f172a",
    recommendedBlend: "screen",
    lavfiInput: "color=c=black:s=640x360:d=4:r=30",
    vf: "geq=r='if(mod(Y,4),8,95)':g='if(mod(Y,4),10,145)':b='if(mod(Y,4),14,195)',noise=alls=14:allf=t,scale=1920:1080:flags=neighbor,format=yuv420p",
  },
  {
    id: "ov-bokeh-sparks",
    fileName: "DropCut_Faiscas_Palco.mp4",
    name: "Faíscas & Poeira Show",
    category: "Show & Atmosfera",
    desc: "Partículas brilhantes em voo (Screen)",
    previewColorA: "#fbbf24",
    previewColorB: "#7c3aed",
    recommendedBlend: "screen",
    lavfiInput: "color=c=black:s=640x360:d=4:r=30",
    vf: "noise=alls=95:allf=t+u,geq=lum='if(gt(lum(X,Y),244),255,0)':cb=128:cr=128,gblur=sigma=2.2,scale=1920:1080:flags=bilinear,format=yuv420p",
  },
];

function getBuiltinOverlaysDir(): string {
  const distCandidate = path.join(__dirname, "..", "..", "assets", "overlays");
  if (fs.existsSync(path.join(__dirname, "..", "..", "package.json"))) {
    return distCandidate;
  }
  return path.join(process.cwd(), "assets", "overlays");
}

async function renderOverlayVideo(spec: BuiltinOverlaySpec, outPath: string): Promise<void> {
  const ffmpeg = getFfmpegBinary();
  const args = [
    "-y",
    "-hide_banner",
    "-loglevel",
    "error",
    "-f",
    "lavfi",
    "-i",
    spec.lavfiInput,
    "-vf",
    spec.vf,
    "-c:v",
    "libx264",
    "-preset",
    "ultrafast",
    "-crf",
    "18",
    outPath,
  ];

  await new Promise<void>((resolve, reject) => {
    const proc = spawn(ffmpeg, args, { windowsHide: true });
    let stderr = "";
    proc.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    proc.on("error", reject);
    proc.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`Overlay render failed (${code}): ${stderr.trim()}`));
    });
  });
}

const VIDEO_EXT_RE = /\.(mp4|mov|mxf|mkv|avi|webm|png)$/i;

async function scanCustomOverlaysRecursive(
  rootDir: string,
  currentDir: string,
  depth: number,
  outItems: OverlayItem[],
  folderSet: Set<string>
): Promise<void> {
  if (depth > 4) return;
  const entries = await readdir(currentDir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    const full = path.join(currentDir, entry.name);
    if (entry.isDirectory()) {
      await scanCustomOverlaysRecursive(rootDir, full, depth + 1, outItems, folderSet);
    } else if (entry.isFile() && VIDEO_EXT_RE.test(entry.name)) {
      const relDir = path.relative(rootDir, currentDir);
      const subfolder = !relDir || relDir === "." ? "Raiz" : relDir.split(path.sep)[0];
      folderSet.add(subfolder);
      outItems.push({
        id: `custom-ov:${relDir ? `${relDir}/` : ""}${entry.name}`,
        name: path.basename(entry.name, path.extname(entry.name)),
        category: "Minha Pasta",
        subfolder,
        desc: subfolder === "Raiz" ? "Meu Overlay" : `Subpasta: ${subfolder}`,
        previewColorA: "#22d3ee",
        previewColorB: "#7c3aed",
        filePath: full,
        recommendedBlend: "screen",
      });
    }
  }
}

export async function listOverlayItems(customDir?: string): Promise<OverlayListResponse> {
  const baseDir = getBuiltinOverlaysDir();
  const items: OverlayItem[] = BUILTIN_OVERLAYS.map((o) => ({
    id: o.id,
    name: o.name,
    category: o.category,
    desc: o.desc,
    previewColorA: o.previewColorA,
    previewColorB: o.previewColorB,
    filePath: path.join(baseDir, o.fileName),
    recommendedBlend: o.recommendedBlend,
  }));

  const effectiveDir = (customDir && customDir.trim()) || getLibraryPrefsSync().customOverlayDir;
  const folderSet = new Set<string>();
  if (effectiveDir && fs.existsSync(effectiveDir)) {
    await scanCustomOverlaysRecursive(effectiveDir, effectiveDir, 0, items, folderSet);
  }

  return {
    items,
    customFolders: Array.from(folderSet).sort((a, b) => a.localeCompare(b, "pt-BR")),
  };
}

export async function ensureAllBuiltinOverlays(): Promise<{ count: number; dir: string }> {
  const dir = getBuiltinOverlaysDir();
  await mkdir(dir, { recursive: true });
  for (const spec of BUILTIN_OVERLAYS) {
    const target = path.join(dir, spec.fileName);
    if (!fs.existsSync(target)) {
      await renderOverlayVideo(spec, target);
    }
  }
  return { count: BUILTIN_OVERLAYS.length, dir };
}

export async function prepareBuiltinOverlay(overlayId: string, customPath?: string): Promise<string> {
  if (customPath && fs.existsSync(customPath)) {
    return customPath;
  }

  const spec = BUILTIN_OVERLAYS.find((o) => o.id === overlayId);
  if (!spec) {
    throw new Error(`Overlay "${overlayId}" não encontrado.`);
  }

  const dir = getBuiltinOverlaysDir();
  await mkdir(dir, { recursive: true });
  const target = path.join(dir, spec.fileName);
  if (!fs.existsSync(target)) {
    await renderOverlayVideo(spec, target);
  }
  return target;
}

function getThumbCacheDir(): string {
  return path.join(os.tmpdir(), "dropcut-engine", "ov-thumbs");
}

function runFfmpegCapture(args: string[]): Promise<void> {
  const ffmpeg = getFfmpegBinary();
  return new Promise<void>((resolve, reject) => {
    const proc = spawn(ffmpeg, args, { windowsHide: true });
    let stderr = "";
    proc.stderr.on("data", (c: Buffer) => {
      stderr += c.toString();
    });
    proc.on("error", reject);
    proc.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(stderr.trim() || `FFmpeg exited ${code}`));
    });
  });
}

/**
 * Extracts & caches a bright representative JPEG thumbnail (160x90) for any built-in
 * or custom overlay/transition file (.mp4, .mov, .mkv, .avi, .png).
 */
export async function getOverlayThumbnailJpeg(overlayId: string, customPath?: string): Promise<Buffer> {
  const sourcePath = await prepareBuiltinOverlay(overlayId, customPath);
  const cacheDir = getThumbCacheDir();
  await mkdir(cacheDir, { recursive: true });

  const key = createHash("md5").update(sourcePath).digest("hex").slice(0, 14);
  const cachedPath = path.join(cacheDir, `${key}.jpg`);
  if (fs.existsSync(cachedPath)) {
    return readFile(cachedPath);
  }

  const isStaticImg = /\.(png|jpe?g|webp)$/i.test(sourcePath);
  const vf = isStaticImg
    ? "scale=160:90:force_original_aspect_ratio=increase,crop=160:90"
    : "thumbnail=16,scale=160:90:force_original_aspect_ratio=increase,crop=160:90";

  try {
    await runFfmpegCapture([
      "-y",
      "-hide_banner",
      "-loglevel",
      "error",
      ...(isStaticImg ? [] : ["-ss", "0.15"]),
      "-i",
      sourcePath,
      "-vf",
      vf,
      "-frames:v",
      "1",
      "-q:v",
      "6",
      cachedPath,
    ]);
  } catch {
    // Fallback without seek for ultra-short <0.2s clips
    await runFfmpegCapture([
      "-y",
      "-hide_banner",
      "-loglevel",
      "error",
      "-i",
      sourcePath,
      "-vf",
      "scale=160:90:force_original_aspect_ratio=increase,crop=160:90",
      "-frames:v",
      "1",
      "-q:v",
      "6",
      cachedPath,
    ]);
  }

  return readFile(cachedPath);
}

/**
 * Extracts up to 6 lightweight storyboard JPEG frames (260x146) as data URLs for instant
 * animated preview inside Adobe UXP (works universally even on ProRes .mov files).
 */
export async function getOverlayPreviewFrames(overlayId: string, customPath?: string): Promise<string[]> {
  const sourcePath = await prepareBuiltinOverlay(overlayId, customPath);
  const cacheDir = getThumbCacheDir();
  const key = createHash("md5").update(sourcePath).digest("hex").slice(0, 14);
  const framesDir = path.join(cacheDir, `anim_${key}`);

  const readExisting = async (): Promise<string[]> => {
    const names = (await readdir(framesDir).catch(() => []))
      .filter((n) => n.endsWith(".jpg"))
      .sort();
    const out: string[] = [];
    for (const name of names) {
      const buf = await readFile(path.join(framesDir, name));
      out.push(`data:image/jpeg;base64,${buf.toString("base64")}`);
    }
    return out;
  };

  if (fs.existsSync(framesDir)) {
    const existing = await readExisting();
    if (existing.length > 0) return existing;
  }

  await mkdir(framesDir, { recursive: true });
  const isStaticImg = /\.(png|jpe?g|webp)$/i.test(sourcePath);

  try {
    await runFfmpegCapture([
      "-y",
      "-hide_banner",
      "-loglevel",
      "error",
      ...(isStaticImg ? [] : ["-t", "2.4"]),
      "-i",
      sourcePath,
      "-vf",
      isStaticImg
        ? "scale=260:146:force_original_aspect_ratio=increase,crop=260:146"
        : "fps=3,scale=260:146:force_original_aspect_ratio=increase,crop=260:146",
      "-frames:v",
      isStaticImg ? "1" : "6",
      "-q:v",
      "6",
      path.join(framesDir, "f_%02d.jpg"),
    ]);
  } catch {
    // Fallback to single frame
    const single = await getOverlayThumbnailJpeg(overlayId, customPath);
    return [`data:image/jpeg;base64,${single.toString("base64")}`];
  }

  const created = await readExisting();
  if (created.length > 0) return created;
  const single = await getOverlayThumbnailJpeg(overlayId, customPath);
  return [`data:image/jpeg;base64,${single.toString("base64")}`];
}
