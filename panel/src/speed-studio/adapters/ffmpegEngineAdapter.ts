import type { premierepro, Project, Sequence } from "@adobe/premierepro";
import type {
  SpeedBatchItemReport,
  SpeedCurveSpec,
  SpeedPreset,
  SpeedStudioClipInput,
  SpeedStudioJobStatus,
  SpeedStudioRenderOptions,
} from "../core/types";
import { findProjectItemsByPaths, importFilesIntoDropCutBin } from "../../premiere/timeline";
import { ENGINE_BASE_URL } from "../../services/engineClient";

// eslint-disable-next-line @typescript-eslint/no-require-imports
const ppro = require("premierepro") as premierepro;

export interface EngineSpeedStatus {
  ok: boolean;
  module: string;
  version: string;
  ffmpegVersion: string;
  hardwareEncoder?: string | null;
  activeJobs: number;
}

export interface SpeedPreviewFramesResponse {
  frames: string[];
  sourceDurationSec: number;
  elapsedMs: number;
  cached: boolean;
}

export async function getSpeedStudioEngineStatus(): Promise<EngineSpeedStatus> {
  const res = await fetch(`${ENGINE_BASE_URL}/api/v1/speed-studio/status`);
  if (!res.ok) throw new Error(`HTTP ${res.status} ao verificar Speed Studio Engine.`);
  return (await res.json()) as EngineSpeedStatus;
}

export async function fetchSpeedStudioPreviewFrames(payload: {
  mediaPath: string;
  inSeconds: number;
  outSeconds: number;
  maxFrames?: number;
}): Promise<SpeedPreviewFramesResponse> {
  const res = await fetch(`${ENGINE_BASE_URL}/api/v1/speed-studio/preview-frames`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const data = (await res.json()) as SpeedPreviewFramesResponse & { error?: string };
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status} ao extrair prévia.`);
  return data;
}

export async function fetchCustomSpeedPresets(): Promise<SpeedPreset[]> {
  const res = await fetch(`${ENGINE_BASE_URL}/api/v1/speed-studio/presets`);
  if (!res.ok) throw new Error(`HTTP ${res.status} ao carregar presets do Speed Studio.`);
  const data = (await res.json()) as { custom?: SpeedPreset[] };
  return data.custom ?? [];
}

export async function saveCustomSpeedPresetOnEngine(preset: SpeedPreset): Promise<SpeedPreset[]> {
  const res = await fetch(`${ENGINE_BASE_URL}/api/v1/speed-studio/presets`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "save", preset }),
  });
  const data = (await res.json()) as { custom?: SpeedPreset[]; error?: string };
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status} ao salvar preset.`);
  return data.custom ?? [];
}

export async function deleteCustomSpeedPresetOnEngine(id: string): Promise<SpeedPreset[]> {
  const res = await fetch(`${ENGINE_BASE_URL}/api/v1/speed-studio/presets`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "delete", id }),
  });
  const data = (await res.json()) as { custom?: SpeedPreset[]; error?: string };
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status} ao remover preset.`);
  return data.custom ?? [];
}

export async function startSpeedStudioRenderJob(payload: {
  clips: SpeedStudioClipInput[];
  curve: SpeedCurveSpec;
  options: SpeedStudioRenderOptions;
}): Promise<string> {
  const res = await fetch(`${ENGINE_BASE_URL}/api/v1/speed-studio/render`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const data = (await res.json()) as { jobId?: string; error?: string };
  if (!res.ok || !data.jobId) {
    throw new Error(data.error || `HTTP ${res.status} ao iniciar render no Speed Studio.`);
  }
  return data.jobId;
}

export async function pollSpeedStudioJobProgress(jobId: string): Promise<SpeedStudioJobStatus> {
  const res = await fetch(
    `${ENGINE_BASE_URL}/api/v1/speed-studio/progress?jobId=${encodeURIComponent(jobId)}`
  );
  const data = (await res.json()) as SpeedStudioJobStatus & { error?: string };
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status} ao consultar progresso.`);
  return data;
}

export async function cancelSpeedStudioRenderJob(jobId: string): Promise<void> {
  await fetch(`${ENGINE_BASE_URL}/api/v1/speed-studio/cancel`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jobId }),
  });
}

/**
 * Imports successfully rendered Speed Studio clips into Premiere Pro Bin and optionally places
 * them on the track directly above each source clip using an undoable transaction.
 */
export async function importAndPlaceSpeedRenderedClips(params: {
  project: Project;
  sequence: Sequence;
  reports: SpeedBatchItemReport[];
  clips: SpeedStudioClipInput[];
  options: SpeedStudioRenderOptions;
}): Promise<{ importedCount: number; placedCount: number }> {
  const okReports = params.reports.filter((r) => r.ok && r.outputPath);
  if (okReports.length === 0) return { importedCount: 0, placedCount: 0 };

  const binName = (params.options.binName || "DropCut Speed Studio").trim();
  const paths = okReports.map((r) => r.outputPath!);
  await importFilesIntoDropCutBin(params.project, paths, binName);

  const root = await params.project.getRootItem();
  const projItemMap = await findProjectItemsByPaths(root, paths);

  let placedCount = 0;
  if (params.options.insertIntoTimeline) {
    const seqEditor = ppro.SequenceEditor.getEditor(params.sequence);
    const clipMap = new Map(params.clips.map((c) => [c.clipId, c]));

    params.project.lockedAccess(() => {
      params.project.executeTransaction((compoundAction) => {
        for (const rep of okReports) {
          if (!rep.outputPath) continue;
          const projItem = projItemMap.get(rep.outputPath);
          const origClip = clipMap.get(rep.clipId);
          if (!projItem || !origClip) continue;

          const targetVideoTrack = origClip.trackIndex + 1;
          const targetAudioTrack = origClip.trackIndex + 1;
          const timeTick = ppro.TickTime.createWithSeconds(origClip.startSeconds);

          compoundAction.addAction(
            seqEditor.createOverwriteItemAction(
              projItem,
              timeTick,
              targetVideoTrack,
              targetAudioTrack
            )
          );
          placedCount += 1;
        }
      }, "DropCut Speed Studio: Inserir Speed Ramp na Timeline");
    });
  }

  return { importedCount: projItemMap.size, placedCount };
}
