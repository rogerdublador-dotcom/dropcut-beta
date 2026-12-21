import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { access, copyFile, mkdir, rename, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { getFfmpegBinary } from "../audio/ffmpeg.js";
import {
  findCompanionXmlPaths,
  inspectClipGyroCapability,
  type ClipGyroInspection,
} from "./sonyXmlMetadata.js";
import { detectHardwareH264Encoder } from "./speedStudio.js";

export type StabilizeProfile = "handheld" | "steady" | "locked";
export type StabilizeEngineMode = "auto" | "gyroflow" | "vidstab";
export type StabilizeStorageMode = "second-folder" | "replace-same-folder";

export interface StabilizeBatchResultItem {
  inputPath: string;
  outputPath: string;
  fileName: string;
  ok: boolean;
  methodUsed: "gyroflow" | "vidstab";
  cameraLabel: string;
  error?: string;
}

export interface StabilizeBatchJob {
  id: string;
  status: "queued" | "processing" | "done" | "error";
  progress: number;
  stage: string;
  profile: StabilizeProfile;
  engineMode: StabilizeEngineMode;
  mode: StabilizeStorageMode;
  outputDir: string;
  replacedOriginals: boolean;
  total: number;
  completed: number;
  results: StabilizeBatchResultItem[];
  createdAt: number;
  error?: string;
}

const STABILIZE_PRESETS: Record<
  StabilizeProfile,
  {
    label: string;
    shakiness: number;
    accuracy: number;
    smoothing: number;
    zoom: number;
    optzoom: number;
    gfSmoothness: number;
  }
> = {
  handheld: {
    label: "Suave (Show / Handheld)",
    shakiness: 6,
    accuracy: 12,
    smoothing: 15,
    zoom: 3,
    optzoom: 1,
    gfSmoothness: 0.32,
  },
  steady: {
    label: "Cinematográfico (Steadycam)",
    shakiness: 8,
    accuracy: 15,
    smoothing: 28,
    zoom: 5,
    optzoom: 2,
    gfSmoothness: 0.55,
  },
  locked: {
    label: "Travado (Tripé / Tele)",
    shakiness: 10,
    accuracy: 15,
    smoothing: 45,
    zoom: 8,
    optzoom: 2,
    gfSmoothness: 0.78,
  },
};

export function findGyroflowBinary(): string | null {
  const candidates: string[] = [];
  if (process.platform === "win32") {
    const localApp = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
    const prog = process.env["ProgramFiles"] || "C:\\Program Files";
    const prog86 = process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)";
    candidates.push(
      path.join(localApp, "DropCut", "bin", "gyroflow", "gyroflow.exe"),
      path.join(prog, "Gyroflow", "gyroflow.exe"),
      path.join(prog86, "Gyroflow", "gyroflow.exe"),
      path.join(localApp, "Gyroflow", "gyroflow.exe")
    );
  } else if (process.platform === "darwin") {
    candidates.push(
      path.join(os.homedir(), "Library", "Application Support", "DropCut", "bin", "Gyroflow.app", "Contents", "MacOS", "gyroflow"),
      "/Applications/Gyroflow.app/Contents/MacOS/gyroflow",
      path.join(os.homedir(), "Applications", "Gyroflow.app", "Contents", "MacOS", "gyroflow")
    );
  }
  for (const p of candidates) {
    if (existsSync(p)) return p;
  }
  return null;
}

export async function inspectStabilizeBatch(files: string[]): Promise<{
  gyroflowInstalled: boolean;
  gyroflowPath: string | null;
  items: ClipGyroInspection[];
  gyroClipsCount: number;
  opticalClipsCount: number;
  summary: string;
}> {
  const gyroflowPath = findGyroflowBinary();
  const items: ClipGyroInspection[] = [];
  for (const f of files) {
    items.push(await inspectClipGyroCapability(f));
  }
  const gyroClipsCount = items.filter((i) => i.hasGyroTelemetry).length;
  const opticalClipsCount = items.length - gyroClipsCount;

  const summary =
    gyroClipsCount > 0 && gyroflowPath
      ? `${gyroClipsCount} take(s) com Giroscópio Sony/XML pronto(s) + ${opticalClipsCount} take(s) Óptico 2-Pass.`
      : gyroClipsCount > 0 && !gyroflowPath
        ? `${gyroClipsCount} take(s) com Giroscópio detectado(s). Estabilização Óptica 2-Pass pronta (instale o Gyroflow no PC se quiser usar o sensor bruto).`
        : `${items.length} take(s) analisado(s) (${items[0]?.cameraLabel || "Câmera"}) — Estabilização Óptica 2-Pass pronta com leitura de XML!`;

  return {
    gyroflowInstalled: Boolean(gyroflowPath),
    gyroflowPath,
    items,
    gyroClipsCount,
    opticalClipsCount,
    summary,
  };
}

function buildVidstabH264Args(hwEnc: "h264_nvenc" | "h264_amf" | "h264_qsv" | "h264_videotoolbox" | null): string[] {
  if (hwEnc === "h264_videotoolbox") {
    return ["-c:v", "h264_videotoolbox", "-b:v", "35M", "-pix_fmt", "yuv420p"];
  }
  if (hwEnc === "h264_nvenc") {
    return ["-c:v", "h264_nvenc", "-preset", "p4", "-rc", "vbr", "-cq", "16", "-pix_fmt", "yuv420p"];
  }
  if (hwEnc === "h264_amf") {
    return ["-c:v", "h264_amf", "-quality", "balanced", "-qp_i", "16", "-pix_fmt", "yuv420p"];
  }
  if (hwEnc === "h264_qsv") {
    return ["-c:v", "h264_qsv", "-preset", "veryfast", "-global_quality", "16", "-pix_fmt", "yuv420p"];
  }
  return ["-c:v", "libx264", "-preset", "fast", "-crf", "16", "-pix_fmt", "yuv420p"];
}

function runProcessWait(
  bin: string,
  args: string[],
  cwd?: string
): Promise<{ code: number; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { cwd, windowsHide: true });
    let stderr = "";
    child.stderr.on("data", (d: Buffer) => {
      stderr += d.toString("utf-8");
    });
    child.on("error", reject);
    child.on("close", (code) => resolve({ code: code ?? 1, stderr }));
  });
}

async function stabilizeViaVidstab2Pass(
  inputPath: string,
  outputPath: string,
  profile: StabilizeProfile,
  onSubProgress?: (phase: "detect" | "transform") => void
): Promise<void> {
  const ffmpeg = getFfmpegBinary();
  const spec = STABILIZE_PRESETS[profile];
  const tempDir = os.tmpdir();
  const trfName = `dropcut_stab_${randomUUID().slice(0, 10)}.trf`;
  const trfFull = path.join(tempDir, trfName);

  try {
    onSubProgress?.("detect");
    const pass1 = await runProcessWait(
      ffmpeg,
      [
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        "-i",
        inputPath,
        "-vf",
        `vidstabdetect=fileformat=ascii:shakiness=${spec.shakiness}:accuracy=${spec.accuracy}:result=${trfName}`,
        "-f",
        "null",
        "-",
      ],
      tempDir
    );
    if (pass1.code !== 0) {
      throw new Error(pass1.stderr.trim() || "Falha na análise de movimento vidstab (Passe 1).");
    }

    onSubProgress?.("transform");
    const hwEnc = await detectHardwareH264Encoder().catch(() => null);
    const vArgs = buildVidstabH264Args(hwEnc);

    const pass2 = await runProcessWait(
      ffmpeg,
      [
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        "-i",
        inputPath,
        "-vf",
        `vidstabtransform=input=${trfName}:smoothing=${spec.smoothing}:zoom=${spec.zoom}:optzoom=${spec.optzoom}:interpol=bicubic,unsharp=5:5:0.4:3:3:0.0`,
        ...vArgs,
        "-c:a",
        "copy",
        "-map_metadata",
        "0",
        "-movflags",
        "+faststart",
        outputPath,
      ],
      tempDir
    );

    if (pass2.code !== 0) {
      // Retry audio re-encoded as AAC if original audio stream (e.g., twos PCM inside MP4) fails -c:a copy
      const pass2AudioFallback = await runProcessWait(
        ffmpeg,
        [
          "-y",
          "-hide_banner",
          "-loglevel",
          "error",
          "-i",
          inputPath,
          "-vf",
          `vidstabtransform=input=${trfName}:smoothing=${spec.smoothing}:zoom=${spec.zoom}:optzoom=${spec.optzoom}:interpol=bicubic,unsharp=5:5:0.4:3:3:0.0`,
          ...vArgs,
          "-c:a",
          "aac",
          "-b:a",
          "320k",
          "-map_metadata",
          "0",
          "-movflags",
          "+faststart",
          outputPath,
        ],
        tempDir
      );
      if (pass2AudioFallback.code !== 0) {
        throw new Error(pass2AudioFallback.stderr.trim() || pass2.stderr.trim() || "Falha no render estabilizado.");
      }
    }
  } finally {
    await rm(trfFull, { force: true }).catch(() => {});
  }
}

async function stabilizeViaGyroflow(
  gyroflowBin: string,
  inputPath: string,
  outputPath: string,
  profile: StabilizeProfile
): Promise<void> {
  const spec = STABILIZE_PRESETS[profile];
  const presetJson = JSON.stringify({
    stabilization: {
      smoothness: spec.gfSmoothness,
      use_gravity_vectors: false,
      fov: 1.0,
    },
  });
  const outParamsJson = JSON.stringify({
    output_folder: path.dirname(outputPath),
    output_filename: path.basename(outputPath),
    codec: "H.264/AVC",
    use_gpu: true,
    audio: true,
  });

  const res = await runProcessWait(gyroflowBin, [
    inputPath,
    "--preset",
    presetJson,
    "--out-params",
    outParamsJson,
    "--overwrite",
  ]);
  if (res.code !== 0) {
    throw new Error(res.stderr.trim() || `Gyroflow CLI retornou erro (${res.code}).`);
  }
  await access(outputPath);
}

async function resolveStabilizeOutputPath(
  inputPath: string,
  mode: StabilizeStorageMode,
  customOutputDir?: string
): Promise<string> {
  const parsed = path.parse(inputPath);
  const outExt = ".mp4";
  if (mode === "replace-same-folder") {
    return path.join(parsed.dir, `${parsed.name}${outExt}`);
  }
  const destDir = customOutputDir?.trim()
    ? path.resolve(customOutputDir.trim())
    : path.join(parsed.dir, "DropCut_Stabilized");
  let candidate = path.join(destDir, `${parsed.name}_STB${outExt}`);
  let n = 2;
  while (existsSync(candidate)) {
    candidate = path.join(destDir, `${parsed.name}_STB_${n}${outExt}`);
    n += 1;
  }
  return candidate;
}

export async function executeStabilizeBatchJob(
  job: StabilizeBatchJob,
  files: string[],
  customOutputDir?: string
): Promise<void> {
  try {
    job.status = "processing";
    job.progress = 2;
    const gyroflowBin = findGyroflowBinary();
    const outputDirs = new Set<string>();

    for (let i = 0; i < files.length; i++) {
      const inputPath = files[i];
      const baseName = path.basename(inputPath);
      job.stage = `Lendo XML e giroscópio (${i + 1}/${files.length}): ${baseName}`;
      job.progress = Math.max(3, Math.round((i / Math.max(1, files.length)) * 96));

      let finalOutputPath = inputPath;
      let tempPath: string | null = null;
      let methodUsed: "gyroflow" | "vidstab" = "vidstab";
      let cameraLabel = "Câmera Padrão";

      try {
        await access(inputPath);
        const insp = await inspectClipGyroCapability(inputPath);
        cameraLabel = insp.cameraLabel;

        const wantGyro =
          (job.engineMode === "gyroflow" || (job.engineMode === "auto" && insp.hasGyroTelemetry)) &&
          Boolean(gyroflowBin);
        methodUsed = wantGyro ? "gyroflow" : "vidstab";

        finalOutputPath = await resolveStabilizeOutputPath(inputPath, job.mode, customOutputDir);
        await mkdir(path.dirname(finalOutputPath), { recursive: true });

        const targetToWrite =
          job.mode === "replace-same-folder"
            ? path.join(
                path.dirname(finalOutputPath),
                `.dropcut_stb_${randomUUID().slice(0, 8)}_${path.parse(finalOutputPath).name}.mp4`
              )
            : finalOutputPath;

        if (job.mode === "replace-same-folder") {
          tempPath = targetToWrite;
        }

        if (wantGyro && gyroflowBin) {
          job.stage = `Estabilizando c/ Giroscópio XML (${i + 1}/${files.length}): ${baseName}`;
          await stabilizeViaGyroflow(gyroflowBin, inputPath, targetToWrite, job.profile);
        } else {
          await stabilizeViaVidstab2Pass(inputPath, targetToWrite, job.profile, (phase) => {
            job.stage =
              phase === "detect"
                ? `Analisando tremor (${i + 1}/${files.length}): ${baseName}`
                : `Estabilizando vídeo 2-Pass (${i + 1}/${files.length}): ${baseName}`;
          });
        }

        const outStat = await stat(targetToWrite);
        if (!outStat.isFile() || outStat.size < 2048) {
          throw new Error("Arquivo estabilizado ficou vazio ou corrompido.");
        }

        if (job.mode === "replace-same-folder" && tempPath) {
          try {
            await rm(inputPath, { force: true });
            await rename(tempPath, finalOutputPath);
            tempPath = null;
          } catch {
            throw new Error(
              "Take original bloqueado pelo Premiere. Remova da timeline ou use 'Criar 2ª Pasta'."
            );
          }
        } else {
          // Copy companion Sony M01.XML alongside _STB file so LUTs/Timecode keep matching
          const xmls = await findCompanionXmlPaths(inputPath);
          if (xmls.length > 0) {
            const outBase = path.parse(finalOutputPath).name;
            const xmlDst = path.join(path.dirname(finalOutputPath), `${outBase}M01.XML`);
            await copyFile(xmls[0], xmlDst).catch(() => {});
          }
        }

        outputDirs.add(path.dirname(finalOutputPath));
        job.results.push({
          inputPath,
          outputPath: finalOutputPath,
          fileName: path.basename(finalOutputPath),
          ok: true,
          methodUsed,
          cameraLabel,
        });
      } catch (err) {
        if (tempPath) await rm(tempPath, { force: true }).catch(() => {});
        job.results.push({
          inputPath,
          outputPath: finalOutputPath,
          fileName: baseName,
          ok: false,
          methodUsed,
          cameraLabel,
          error: err instanceof Error ? err.message : String(err),
        });
      }

      job.completed = i + 1;
      job.progress = Math.round(((i + 1) / Math.max(1, files.length)) * 100);
    }

    if (outputDirs.size > 0) {
      job.outputDir = [...outputDirs][0];
    }

    const okCount = job.results.filter((r) => r.ok).length;
    if (okCount === 0) {
      throw new Error(job.results[0]?.error || "Nenhum take pôde ser estabilizado.");
    }

    job.status = "done";
    job.progress = 100;
    job.stage = `${okCount}/${files.length} take(s) estabilizado(s) com sucesso!`;
  } catch (err) {
    job.status = "error";
    job.error = err instanceof Error ? err.message : String(err);
    job.stage = `Erro: ${job.error}`;
  }
}
