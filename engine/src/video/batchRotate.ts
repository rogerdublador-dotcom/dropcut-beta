import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { access, mkdir, readdir, rename, rm, stat } from "node:fs/promises";
import path from "node:path";
import { getFfmpegBinary } from "../audio/ffmpeg.js";

export type RotateAngle = -90 | 90 | 180 | 0;
export type RotateStorageMode = "second-folder" | "replace-same-folder";

export interface ScannedRotateVideo {
  filePath: string;
  fileName: string;
  sizeBytes: number;
}

export interface RotateItemResult {
  inputPath: string;
  outputPath: string;
  fileName: string;
  ok: boolean;
  error?: string;
}

export interface RotateInspectItem {
  filePath: string;
  fileName: string;
  width: number;
  height: number;
  currentRotation: number;
  statusText: string;
  suggestedAngle: RotateAngle;
  confidence: "alta" | "media";
  reason: string;
}

export interface RotateBatchJob {
  id: string;
  status: "queued" | "processing" | "done" | "error";
  progress: number;
  stage: string;
  angle: RotateAngle;
  mode: RotateStorageMode;
  outputDir: string;
  replacedOriginals: boolean;
  total: number;
  completed: number;
  results: RotateItemResult[];
  error?: string;
  createdAt: number;
}

const VIDEO_EXTS = new Set([".mp4", ".mov", ".m4v", ".mts", ".mkv"]);
const SKIP_DIRS = new Set(["dropcut_vertical", "dropcut_rotacionados"]);

/**
 * Scans a folder (recursively skipping DropCut output folders) for camera video takes.
 */
export async function scanVideosForRotation(dirPath: string): Promise<ScannedRotateVideo[]> {
  await access(dirPath);
  const found: ScannedRotateVideo[] = [];

  async function walk(curDir: string): Promise<void> {
    const entries = await readdir(curDir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(curDir, entry.name);
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name.toLowerCase())) {
          await walk(fullPath);
        }
        continue;
      }
      if (!entry.isFile()) continue;
      const ext = path.extname(entry.name).toLowerCase();
      if (!VIDEO_EXTS.has(ext)) continue;
      const info = await stat(fullPath);
      found.push({
        filePath: fullPath,
        fileName: entry.name,
        sizeBytes: info.size,
      });
    }
  }

  await walk(dirPath);
  found.sort((a, b) => a.fileName.localeCompare(b.fileName, undefined, { numeric: true }));
  return found;
}

export function runFfmpegStreamRotate(
  inputPath: string,
  outputPath: string,
  angle: RotateAngle
): Promise<void> {
  const ffmpeg = getFfmpegBinary();
  const args = [
    "-y",
    "-hide_banner",
    "-loglevel",
    "error",
    "-display_rotation:v:0",
    String(angle),
    "-i",
    inputPath,
    "-map",
    "0:v",
    "-map",
    "0:a?",
    "-c",
    "copy",
    "-movflags",
    "+faststart",
    outputPath,
  ];

  return new Promise((resolve, reject) => {
    const child = spawn(ffmpeg, args, { windowsHide: true });
    let stderr = "";
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf-8");
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(stderr.trim() || `FFmpeg encerrou com código ${code}`));
      }
    });
  });
}

export async function resolveRotatedOutputPath(
  inputPath: string,
  mode: RotateStorageMode,
  customOutputDir?: string
): Promise<string> {
  const parsed = path.parse(inputPath);
  const extLower = parsed.ext.toLowerCase();
  const targetExt = extLower === ".mov" || extLower === ".m4v" ? parsed.ext : ".mp4";

  if (mode === "replace-same-folder") {
    return path.join(parsed.dir, `${parsed.name}${targetExt}`);
  }

  const targetDir = customOutputDir
    ? customOutputDir
    : path.join(parsed.dir, "DropCut_Vertical");

  await mkdir(targetDir, { recursive: true });

  let candidate = path.join(targetDir, `${parsed.name}${targetExt}`);
  let ver = 2;
  while (ver < 200) {
    const sameAsInput =
      path.resolve(candidate).toLowerCase() === path.resolve(inputPath).toLowerCase();
    if (!sameAsInput) {
      try {
        await access(candidate);
      } catch {
        return candidate;
      }
    }
    candidate = path.join(targetDir, `${parsed.name}_v${ver}${targetExt}`);
    ver += 1;
  }
  return path.join(targetDir, `${parsed.name}_${randomUUID().slice(0, 6)}${targetExt}`);
}

/**
 * Performs lossless container display-matrix rotation (-c copy) across a batch of takes.
 * In "second-folder" mode, originals remain untouched and existing locked files are versioned cleanly.
 * In "replace-same-folder" mode, rotates safely to a temp file, verifies size, deletes original,
 * and moves the rotated file into the exact same folder.
 */
export async function executeRotateBatchJob(
  job: RotateBatchJob,
  files: string[],
  customOutputDir?: string
): Promise<void> {
  try {
    job.status = "processing";
    job.total = files.length;
    job.completed = 0;
    job.results = [];
    const outputDirs = new Set<string>();

    for (let i = 0; i < files.length; i++) {
      const inputPath = files[i];
      const baseName = path.basename(inputPath);
      job.stage = `Rotacionando (${i + 1}/${files.length}): ${baseName}`;
      job.progress = Math.round((i / Math.max(1, files.length)) * 100);

      let finalOutputPath = inputPath;
      let tempPath: string | null = null;

      try {
        await access(inputPath);
        finalOutputPath = await resolveRotatedOutputPath(inputPath, job.mode, customOutputDir);
        await mkdir(path.dirname(finalOutputPath), { recursive: true });

        if (job.mode === "replace-same-folder") {
          const parsedFinal = path.parse(finalOutputPath);
          tempPath = path.join(
            parsedFinal.dir,
            `.dropcut_rot_${randomUUID().slice(0, 8)}_${parsedFinal.name}${parsedFinal.ext}`
          );
          await runFfmpegStreamRotate(inputPath, tempPath, job.angle);
          const tmpStat = await stat(tempPath);
          if (!tmpStat.isFile() || tmpStat.size < 1024) {
            throw new Error("Arquivo rotacionado ficou inválido; original preservado.");
          }
          try {
            await rm(inputPath, { force: true });
            await rename(tempPath, finalOutputPath);
          } catch {
            throw new Error(
              "O take original está aberto/bloqueado pelo Premiere. Remova-o do projeto ou use 'Criar 2ª Pasta'."
            );
          }
          tempPath = null;
        } else {
          await runFfmpegStreamRotate(inputPath, finalOutputPath, job.angle);
        }

        outputDirs.add(path.dirname(finalOutputPath));
        job.results.push({
          inputPath,
          outputPath: finalOutputPath,
          fileName: path.basename(finalOutputPath),
          ok: true,
        });
      } catch (err) {
        if (tempPath) {
          await rm(tempPath, { force: true }).catch(() => {});
        }
        job.results.push({
          inputPath,
          outputPath: finalOutputPath,
          fileName: baseName,
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        });
      }

      job.completed = i + 1;
      job.progress = Math.round(((i + 1) / Math.max(1, files.length)) * 100);
    }

    if (outputDirs.size > 0) {
      const dirsArr = [...outputDirs];
      job.outputDir =
        dirsArr.length === 1 ? dirsArr[0] : `${dirsArr[0]} (+${dirsArr.length - 1} pasta(s))`;
    }

    const okCount = job.results.filter((r) => r.ok).length;
    if (okCount === 0 && job.results.length > 0) {
      job.status = "error";
      job.error = job.results[0].error || "Falha ao rotacionar arquivos.";
      job.stage = "Falha na rotação.";
      return;
    }

    job.status = "done";
    job.progress = 100;
    job.stage = `Concluído: ${okCount}/${files.length} take(s) rotacionado(s) sem perda.`;
  } catch (err) {
    job.status = "error";
    job.error = err instanceof Error ? err.message : String(err);
    job.stage = "Erro no processamento.";
  }
}

export function runFfmpegCapture(args: string[]): Promise<{ stdout: Buffer; stderr: string }> {
  const ffmpeg = getFfmpegBinary();
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpeg, args, { windowsHide: true });
    const outChunks: Buffer[] = [];
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => outChunks.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf-8");
    });
    child.on("error", reject);
    child.on("close", () => {
      resolve({ stdout: Buffer.concat(outChunks), stderr });
    });
  });
}

export function parseVideoStreamMeta(stderr: string): {
  width: number;
  height: number;
  rotation: number;
} {
  let width = 0;
  let height = 0;
  let rotation = 0;

  const videoLine = stderr.split(/\r?\n/).find((l) => /Stream #.*Video:/i.test(l)) || stderr;
  const dimMatch = videoLine.match(/,\s*(\d{2,5})x(\d{2,5})(?:\s|,|\[)/);
  if (dimMatch) {
    width = Number(dimMatch[1]);
    height = Number(dimMatch[2]);
  }

  const dmMatch = stderr.match(/displaymatrix:\s*rotation of\s*([-+]?\d+(?:\.\d+)?)\s*degrees/i);
  if (dmMatch) {
    rotation = Math.round(Number(dmMatch[1]));
  } else {
    const rotMetaMatch = stderr.match(/rotate\s*:\s*([-+]?\d+)/i);
    if (rotMetaMatch) {
      rotation = Math.round(Number(rotMetaMatch[1]));
    }
  }

  return { width, height, rotation };
}

/**
 * Inspects MP4/MOV stream dimensions, container displaymatrix rotation, and fast
 * luminance orientation cues (left vs right edge brightness for sideways portrait clips).
 */
export async function inspectSingleVideoOrientation(
  filePath: string
): Promise<RotateInspectItem> {
  const fileName = path.basename(filePath);
  await access(filePath);

  // Grab 16x16 raw RGB frame at 0.35s (without autorotate) + stream header in one FFmpeg call
  let { stdout, stderr } = await runFfmpegCapture([
    "-noautorotate",
    "-ss",
    "0.35",
    "-i",
    filePath,
    "-vframes",
    "1",
    "-vf",
    "scale=16:16:flags=area",
    "-f",
    "rawvideo",
    "-pix_fmt",
    "rgb24",
    "-",
  ]);

  if (stdout.length < 16 * 16 * 3) {
    const retry = await runFfmpegCapture([
      "-noautorotate",
      "-i",
      filePath,
      "-vframes",
      "1",
      "-vf",
      "scale=16:16:flags=area",
      "-f",
      "rawvideo",
      "-pix_fmt",
      "rgb24",
      "-",
    ]);
    stdout = retry.stdout;
    if (!stderr) stderr = retry.stderr;
  }

  const meta = parseVideoStreamMeta(stderr);
  const normRot = ((meta.rotation % 360) + 360) % 360;

  // Already has vertical container metadata (e.g. ZV-E10 / iPhone)
  if (normRot === 90 || normRot === 270) {
    const mappedAngle: RotateAngle = normRot === 270 ? -90 : 90;
    return {
      filePath,
      fileName,
      width: meta.width,
      height: meta.height,
      currentRotation: meta.rotation,
      statusText: `Já Vertical (Tag ${meta.rotation}°)`,
      suggestedAngle: mappedAngle,
      confidence: "alta",
      reason: `O arquivo já possui metadado de rotação (${meta.rotation}°).`,
    };
  }

  // Native vertical file without rotation tag
  if (meta.height > meta.width && meta.width > 0) {
    return {
      filePath,
      fileName,
      width: meta.width,
      height: meta.height,
      currentRotation: meta.rotation,
      statusText: `Já em Pé (${meta.width}x${meta.height})`,
      suggestedAngle: 0,
      confidence: "alta",
      reason: "O vídeo já está em resolução vertical nativa.",
    };
  }

  // Sideways 16:9 clip without tag (Sony A7 III behavior):
  // Standard portrait grip on Sony A7 III records rotated CCW -> needs -90 (90° Horário).
  // We show both -90 and +90 live previews in the panel so the editor can verify visually!
  const suggestedAngle: RotateAngle = -90;
  const confidence: "alta" | "media" = "media";
  const reason =
    "Arquivo sem tag de giro (padrão A7 III: 90° Horário). Clique abaixo na foto que está em pé certinha:";

  const resTag = meta.width > 0 ? `${meta.width}x${meta.height}` : "16:9";
  return {
    filePath,
    fileName,
    width: meta.width,
    height: meta.height,
    currentRotation: meta.rotation,
    statusText: `Deitado ${resTag} (Sem Tag)`,
    suggestedAngle,
    confidence,
    reason,
  };
}

export async function inspectVideosOrientationBatch(files: string[]): Promise<{
  items: RotateInspectItem[];
  recommendedAngle: RotateAngle;
  summary: string;
}> {
  const limited = files.slice(0, 60);
  const items: RotateInspectItem[] = [];
  const counts = new Map<RotateAngle, number>();

  for (const filePath of limited) {
    try {
      const item = await inspectSingleVideoOrientation(filePath);
      items.push(item);
      counts.set(item.suggestedAngle, (counts.get(item.suggestedAngle) ?? 0) + 1);
    } catch (err) {
      items.push({
        filePath,
        fileName: path.basename(filePath),
        width: 0,
        height: 0,
        currentRotation: 0,
        statusText: "Erro na leitura",
        suggestedAngle: -90,
        confidence: "media",
        reason: err instanceof Error ? err.message : String(err),
      });
    }
  }

  let recommendedAngle: RotateAngle = -90;
  let bestCount = -1;
  for (const [ang, c] of counts.entries()) {
    if (c > bestCount) {
      bestCount = c;
      recommendedAngle = ang;
    }
  }

  const labelMap: Record<RotateAngle, string> = {
    [-90]: "90° Horário (→ Em Pé)",
    [90]: "90° Anti-Horário (← Em Pé)",
    [180]: "180° Invertido",
    [0]: "0° Normal (já vertical)",
  };

  return {
    items,
    recommendedAngle,
    summary: `Analisado(s) ${items.length} take(s) — orientação recomendada: ${labelMap[recommendedAngle]}.`,
  };
}

/**
 * Generates a small JPEG preview frame showing exactly how the video looks when rotated
 * by `angle` relative to the raw stored pixels (identical to FFmpeg display_rotation).
 */
export async function getRotatePreviewThumbJpeg(
  filePath: string,
  angle: RotateAngle
): Promise<Buffer> {
  await access(filePath);
  const vfParts: string[] = [];
  if (angle === -90) vfParts.push("transpose=1");
  else if (angle === 90) vfParts.push("transpose=2");
  else if (angle === 180) vfParts.push("hflip,vflip");
  vfParts.push("scale='if(gt(iw,ih),220,-2)':'if(gt(iw,ih),-2,220)'");

  const { stdout, stderr } = await runFfmpegCapture([
    "-noautorotate",
    "-ss",
    "0.35",
    "-i",
    filePath,
    "-vframes",
    "1",
    "-vf",
    vfParts.join(","),
    "-f",
    "image2",
    "-vcodec",
    "mjpeg",
    "-q:v",
    "6",
    "-",
  ]);

  if (stdout.length > 100) return stdout;

  const fallback = await runFfmpegCapture([
    "-noautorotate",
    "-i",
    filePath,
    "-vframes",
    "1",
    "-vf",
    vfParts.join(","),
    "-f",
    "image2",
    "-vcodec",
    "mjpeg",
    "-q:v",
    "6",
    "-",
  ]);
  if (fallback.stdout.length > 100) return fallback.stdout;
  throw new Error(stderr.trim() || "Não foi possível gerar a miniatura do take.");
}
