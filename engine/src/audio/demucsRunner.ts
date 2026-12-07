import { mkdir, stat } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { separateTracks } from "demucs/dist/apply.js";
import { ONNXHTDemucs } from "demucs/dist/onnx-htdemucs.js";
import { mixStemChannels, readWavFile, writeWavFile } from "./wav.js";

const require = createRequire(import.meta.url);

export type StemMode = "2stems" | "4stems";

export interface StemOutput {
  key: "vocals" | "instrumental" | "drums" | "bass" | "other";
  label: string;
  filePath: string;
}

let cachedModelPromise: Promise<ONNXHTDemucs> | null = null;
let modelLoaded = false;

export function isDemucsModelLoaded(): boolean {
  return modelLoaded;
}

/**
 * Lazily loads and caches the HTDemucs ONNX model directly from disk with memory arena
 * disabled to prevent C++ std::bad_alloc fragmentation on long concert/show tracks.
 */
export async function getDemucsModel(): Promise<ONNXHTDemucs> {
  if (!cachedModelPromise) {
    cachedModelPromise = (async () => {
      const pkgJsonPath = require.resolve("demucs/package.json");
      const weightsPath = path.join(path.dirname(pkgJsonPath), "htdemucs.onnx");
      const demucsReq = createRequire(pkgJsonPath);
      const ort = demucsReq("onnxruntime-node") as typeof import("onnxruntime-node");

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const Ctor = ONNXHTDemucs as unknown as { new (): ONNXHTDemucs };
      const model = new Ctor();
      const session = await ort.InferenceSession.create(weightsPath, {
        enableCpuMemArena: false,
        executionMode: "sequential",
      });
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (model as any).session = session;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (model as any).inputNames = session.inputNames;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (model as any).outputNames = session.outputNames;

      modelLoaded = true;
      return model;
    })();
  }
  return cachedModelPromise;
}

/**
 * Ensures an output folder is writable next to the source media, falling back to
 * Documents/DropCut/Stems if the media folder is read-only.
 */
export async function resolveOutputDir(sourcePath: string, jobId: string): Promise<string> {
  const safeBase =
    path
      .basename(sourcePath, path.extname(sourcePath))
      .replace(/[^a-zA-Z0-9_-]+/g, "_")
      .slice(0, 40) || "clip";
  const folderName = `${safeBase}_${jobId.slice(0, 6)}`;

  const parentDir = path.dirname(sourcePath);
  const preferredDir = path.join(parentDir, "DropCut_Stems", folderName);
  try {
    await stat(parentDir);
    await mkdir(preferredDir, { recursive: true });
    return preferredDir;
  } catch {
    const home = process.env.USERPROFILE || process.env.HOME || process.cwd();
    const fallbackDir = path.join(home, "Documents", "DropCut", "Stems", folderName);
    await mkdir(fallbackDir, { recursive: true });
    return fallbackDir;
  }
}

export async function runStemSeparation(params: {
  wavPath: string;
  sourcePath: string;
  outputDir: string;
  mode: StemMode;
  overlap?: number;
  onProgress?: (pct: number, stage: string) => void;
}): Promise<StemOutput[]> {
  params.onProgress?.(12, "Carregando modelo IA (HTDemucs)...");
  const model = await getDemucsModel();

  params.onProgress?.(20, "Lendo áudio extraído...");
  const decoded = await readWavFile(params.wavPath);
  const totalSamples = decoded.channels[0].length;
  const sr = decoded.sampleRate;

  // Allocate ONLY the needed output buffers (2 stems vs 4 stems) instead of demucs's huge 4-stem float buffer
  const outStems: Record<string, [Float32Array, Float32Array]> =
    params.mode === "2stems"
      ? {
          vocals: [new Float32Array(totalSamples), new Float32Array(totalSamples)],
          instrumental: [new Float32Array(totalSamples), new Float32Array(totalSamples)],
        }
      : {
          vocals: [new Float32Array(totalSamples), new Float32Array(totalSamples)],
          drums: [new Float32Array(totalSamples), new Float32Array(totalSamples)],
          bass: [new Float32Array(totalSamples), new Float32Array(totalSamples)],
          other: [new Float32Array(totalSamples), new Float32Array(totalSamples)],
        };

  // Process in capped <=45s blocks with 2.5s context padding so peak RAM stays small on long tracks (avoids bad_alloc)
  const blockSamples = Math.round(45 * sr);
  const padSamples = Math.round(2.5 * sr);
  const blockCount = Math.max(1, Math.ceil(totalSamples / blockSamples));

  params.onProgress?.(24, "Separando voz e instrumentos (offline)...");

  for (let b = 0; b < blockCount; b++) {
    const coreStart = b * blockSamples;
    const coreEnd = Math.min(totalSamples, coreStart + blockSamples);
    const padStart = Math.max(0, coreStart - padSamples);
    const padEnd = Math.min(totalSamples, coreEnd + padSamples);

    const subL = decoded.channels[0].slice(padStart, padEnd);
    const subR = decoded.channels[1].slice(padStart, padEnd);

    const blockTracks = await separateTracks(
      model,
      {
        channelData: [subL, subR],
        sampleRate: sr,
      },
      (step, total) => {
        if (total > 0) {
          const blockFrac = (b + step / total) / blockCount;
          const pct = 24 + Math.round(blockFrac * 68);
          params.onProgress?.(pct, `Separando bloco ${b + 1}/${blockCount} (${step}/${total})...`);
        }
      },
      params.overlap ?? 0.25
    );

    const cutLeft = coreStart - padStart;
    const copyLen = coreEnd - coreStart;

    if (params.mode === "2stems") {
      const vSrc = blockTracks.vocals.channelData;
      const dSrc = blockTracks.drums.channelData;
      const bSrc = blockTracks.bass.channelData;
      const oSrc = blockTracks.other.channelData;
      const [vOutL, vOutR] = outStems.vocals;
      const [iOutL, iOutR] = outStems.instrumental;

      for (let i = 0; i < copyLen; i++) {
        const si = cutLeft + i;
        const di = coreStart + i;
        vOutL[di] = vSrc[0][si];
        vOutR[di] = vSrc[1][si];
        iOutL[di] = Math.max(-1, Math.min(1, dSrc[0][si] + bSrc[0][si] + oSrc[0][si]));
        iOutR[di] = Math.max(-1, Math.min(1, dSrc[1][si] + bSrc[1][si] + oSrc[1][si]));
      }
    } else {
      for (const key of ["vocals", "drums", "bass", "other"] as const) {
        const src = blockTracks[key].channelData;
        const [outL, outR] = outStems[key];
        for (let i = 0; i < copyLen; i++) {
          const si = cutLeft + i;
          const di = coreStart + i;
          outL[di] = src[0][si];
          outR[di] = src[1][si];
        }
      }
    }
  }

  params.onProgress?.(94, "Salvando faixas WAV...");
  const baseName =
    path
      .basename(params.sourcePath, path.extname(params.sourcePath))
      .replace(/[^a-zA-Z0-9_-]+/g, "_")
      .slice(0, 32) || "audio";

  const outputs: StemOutput[] = [];

  if (params.mode === "2stems") {
    const vocalsPath = path.join(params.outputDir, `${baseName}_VOZ.wav`);
    const instPath = path.join(params.outputDir, `${baseName}_INSTRUMENTAL.wav`);

    await writeWavFile(vocalsPath, sr, outStems.vocals);
    await writeWavFile(instPath, sr, outStems.instrumental);

    outputs.push(
      { key: "vocals", label: "Voz", filePath: vocalsPath },
      { key: "instrumental", label: "Instrumental", filePath: instPath }
    );
  } else {
    const stemDefs: Array<{ key: "vocals" | "drums" | "bass" | "other"; suffix: string; label: string }> = [
      { key: "vocals", suffix: "VOZ", label: "Voz" },
      { key: "drums", suffix: "BATERIA", label: "Bateria" },
      { key: "bass", suffix: "BAIXO", label: "Baixo" },
      { key: "other", suffix: "INSTRUMENTOS", label: "Instrumentos" },
    ];

    for (const def of stemDefs) {
      const outPath = path.join(params.outputDir, `${baseName}_${def.suffix}.wav`);
      await writeWavFile(outPath, sr, outStems[def.key]);
      outputs.push({ key: def.key, label: def.label, filePath: outPath });
    }
  }

  // Note: `mixStemChannels` remains imported only if needed; keep clean
  void mixStemChannels;
  params.onProgress?.(100, "Concluído!");
  return outputs;
}
