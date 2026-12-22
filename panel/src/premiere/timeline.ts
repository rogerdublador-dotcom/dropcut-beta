import type {
  AudioClipTrackItem,
  ClipProjectItem,
  FolderItem,
  premierepro,
  Project,
  ProjectItem,
  Sequence,
  TickTime,
  VideoClipTrackItem,
} from "@adobe/premierepro";
import type {
  AutoEditClipInput,
  AutoEditPlannedCut,
  AutoEditPlannedSfx,
  DetectedBeat,
  ScannedRotateVideo,
  StemOutput,
} from "../services/engineClient";

// eslint-disable-next-line @typescript-eslint/no-require-imports
const ppro = require("premierepro") as premierepro;

export interface SelectedTimelineAudioInfo {
  project: Project;
  sequence: Sequence;
  trackItem: AudioClipTrackItem | VideoClipTrackItem;
  isAudioItem: boolean;
  clipName: string;
  mediaPath: string;
  startTime: TickTime;
  inPointSeconds: number;
  outPointSeconds: number;
  trackIndex: number;
}

export function isVideoClipTrackItem(
  item: AudioClipTrackItem | VideoClipTrackItem
): item is VideoClipTrackItem {
  // @ts-expect-error static typing does not expose hasInstance
  return item instanceof ppro.VideoClipTrackItem;
}

export function isAudioClipTrackItem(
  item: AudioClipTrackItem | VideoClipTrackItem
): item is AudioClipTrackItem {
  // @ts-expect-error static typing does not expose hasInstance
  return item instanceof ppro.AudioClipTrackItem;
}

export async function getActiveContextSummary(): Promise<{
  projectName: string;
  sequenceName: string;
  selectionName: string;
}> {
  const project = await ppro.Project.getActiveProject();
  if (!project) {
    return {
      projectName: "Nenhum projeto",
      sequenceName: "Nenhuma sequência",
      selectionName: "Abra um projeto no Premiere",
    };
  }
  const sequence = await project.getActiveSequence();
  if (!sequence) {
    return {
      projectName: project.name || "Projeto aberto",
      sequenceName: "Nenhuma sequência ativa",
      selectionName: "Abra uma timeline",
    };
  }
  const selection = await sequence.getSelection();
  const items = await selection.getTrackItems();
  let selectionName = "Nenhum clipe selecionado";
  if (items.length === 1) {
    selectionName = (await items[0].getName()) || "1 clipe selecionado";
  } else if (items.length > 1) {
    selectionName = `${items.length} clipes selecionados`;
  }

  return {
    projectName: project.name || "Projeto sem nome",
    sequenceName: sequence.name || "Sequência ativa",
    selectionName,
  };
}

export async function getSelectedClipForAudio(): Promise<SelectedTimelineAudioInfo> {
  const project = await ppro.Project.getActiveProject();
  if (!project) {
    throw new Error("Nenhum projeto ativo no Premiere Pro.");
  }
  const sequence = await project.getActiveSequence();
  if (!sequence) {
    throw new Error("Nenhuma sequência ativa na timeline.");
  }
  const selection = await sequence.getSelection();
  const items = await selection.getTrackItems();
  if (!items || items.length === 0) {
    throw new Error("Selecione um clipe de áudio ou vídeo na timeline primeiro.");
  }

  // Prefer selected AudioClipTrackItem if user selected linked A+V
  const audioItems = items.filter(isAudioClipTrackItem);
  const chosen = audioItems[0] ?? items[0];

  const projItem = await chosen.getProjectItem();
  const clipProjItem = ppro.ClipProjectItem.cast(projItem);
  if (!clipProjItem) {
    throw new Error("O item selecionado não é um clipe de mídia válido.");
  }

  const mediaPath = await clipProjItem.getMediaFilePath();
  if (!mediaPath) {
    throw new Error("Não foi possível ler o caminho do arquivo de mídia deste clipe.");
  }

  const [startTime, inPoint, outPoint, clipName, trackIndex] = await Promise.all([
    chosen.getStartTime(),
    chosen.getInPoint(),
    chosen.getOutPoint(),
    chosen.getName(),
    chosen.getTrackIndex(),
  ]);

  return {
    project,
    sequence,
    trackItem: chosen,
    isAudioItem: isAudioClipTrackItem(chosen),
    clipName: clipName || "Clipe",
    mediaPath,
    startTime,
    inPointSeconds: inPoint.seconds,
    outPointSeconds: outPoint.seconds,
    trackIndex,
  };
}

export async function ensureBin(
  project: Project,
  binName: string
): Promise<{ folder: FolderItem; projectItem: ProjectItem } | null> {
  const rootItem = await project.getRootItem();
  const items = await rootItem.getItems();
  for (const item of items) {
    const folder = ppro.FolderItem.cast(item);
    if (folder && folder.name === binName) {
      return { folder, projectItem: item };
    }
  }

  let created = false;
  project.lockedAccess(() => {
    created = project.executeTransaction((compoundAction) => {
      compoundAction.addAction(rootItem.createBinAction(binName, true));
    }, `Criar pasta ${binName}`);
  });

  if (!created) return null;

  const refreshed = await rootItem.getItems();
  for (const item of refreshed) {
    const folder = ppro.FolderItem.cast(item);
    if (folder && folder.name === binName) {
      return { folder, projectItem: item };
    }
  }
  return null;
}

export async function findProjectItemsByPaths(
  container: FolderItem,
  targetPaths: string[]
): Promise<Map<string, ProjectItem>> {
  const normalizedTarget = new Map<string, string>();
  for (const p of targetPaths) {
    normalizedTarget.set(p.replace(/\\/g, "/").toLowerCase(), p);
  }

  const found = new Map<string, ProjectItem>();
  const queue: ProjectItem[] = await container.getItems();

  for (let i = 0; i < queue.length; i++) {
    const item = queue[i];
    const folder = ppro.FolderItem.cast(item);
    if (folder) {
      const children = await folder.getItems();
      queue.push(...children);
      continue;
    }
    const clip = ppro.ClipProjectItem.cast(item);
    if (!clip) continue;
    const mediaPath = await clip.getMediaFilePath();
    if (!mediaPath) continue;
    const norm = mediaPath.replace(/\\/g, "/").toLowerCase();
    const original = normalizedTarget.get(norm);
    if (original) {
      found.set(original, item);
    }
  }
  return found;
}

export async function importFilesIntoDropCutBin(
  project: Project,
  filePaths: string[],
  binName = "DropCut Stems"
): Promise<boolean> {
  const bin = await ensureBin(project, binName);
  const rootFolder = await project.getRootItem();
  const targetBin: ProjectItem = bin?.projectItem ?? (rootFolder as unknown as ProjectItem);
  return project.importFiles(filePaths, true, targetBin, false);
}

/**
 * Imports a batch of files (e.g. lossless rotated Sony A7 III takes) directly into
 * a named Bin inside the currently active Premiere Pro project.
 */
export async function importFilesIntoActiveProjectBin(
  filePaths: string[],
  binName = "DropCut Vertical"
): Promise<number> {
  if (filePaths.length === 0) return 0;
  const project = await ppro.Project.getActiveProject();
  if (!project) {
    throw new Error("Nenhum projeto ativo no Premiere Pro para importar os takes.");
  }
  const cleanBin = binName.trim() || "DropCut Vertical";
  const ok = await importFilesIntoDropCutBin(project, filePaths, cleanBin);
  if (!ok) {
    throw new Error(`O Premiere não conseguiu importar os arquivos na pasta "${cleanBin}".`);
  }
  return filePaths.length;
}

export async function placeStemsOnTimeline(params: {
  project?: Project;
  sequence?: Sequence;
  startTime?: TickTime;
  baseAudioTrackIndex?: number;
  stems: StemOutput[];
  originalTrackItem?: AudioClipTrackItem | VideoClipTrackItem;
  muteOriginal: boolean;
}): Promise<number> {
  const project = params.project ?? (await ppro.Project.getActiveProject());
  if (!project) {
    throw new Error("Nenhum projeto ativo no Premiere Pro.");
  }
  const sequence = params.sequence ?? (await project.getActiveSequence());
  if (!sequence) {
    throw new Error("Nenhuma sequência ativa na timeline.");
  }
  const startTime = params.startTime ?? (await sequence.getPlayerPosition());
  const baseAudioTrackIndex = params.baseAudioTrackIndex ?? 0;
  const { stems } = params;
  const bin = await ensureBin(project, "DropCut Stems");
  const rootFolder = await project.getRootItem();
  const targetBin: ProjectItem = bin?.projectItem ?? (rootFolder as unknown as ProjectItem);

  const filePaths = stems.map((s) => s.filePath);
  const imported = await project.importFiles(filePaths, true, targetBin, false);
  if (!imported) {
    throw new Error("O Premiere não conseguiu importar os arquivos WAV gerados.");
  }

  const searchFolder = bin?.folder ?? rootFolder;
  const itemMap = await findProjectItemsByPaths(searchFolder, filePaths);
  const sequenceEditor = ppro.SequenceEditor.getEditor(sequence);

  const startingTrack = Math.max(0, baseAudioTrackIndex + 1);
  let placedCount = 0;

  project.lockedAccess(() => {
    const ok = project.executeTransaction((compoundAction) => {
      stems.forEach((stem, idx) => {
        const clipItem = itemMap.get(stem.filePath);
        if (!clipItem) return;
        const trackIdx = startingTrack + idx;
        const action = sequenceEditor.createOverwriteItemAction(
          clipItem,
          startTime,
          0,
          trackIdx
        );
        compoundAction.addAction(action);
        placedCount += 1;
      });

      if (params.muteOriginal && params.originalTrackItem && isAudioClipTrackItem(params.originalTrackItem)) {
        compoundAction.addAction(params.originalTrackItem.createSetDisabledAction(true));
      }
    }, "DropCut: Inserir Stems na Timeline");

    if (!ok) {
      placedCount = 0;
    }
  });

  // Name the created audio tracks nicely if supported
  const trackCount = await sequence.getAudioTrackCount();
  for (let i = 0; i < stems.length; i++) {
    const idx = startingTrack + i;
    if (idx < trackCount) {
      try {
        const audioTrack = await sequence.getAudioTrack(idx);
        const maybeNamed = audioTrack as unknown as {
          createSetNameAction?: (name: string) => ReturnType<typeof sequenceEditor.createOverwriteItemAction>;
        };
        if (typeof maybeNamed.createSetNameAction === "function") {
          project.lockedAccess(() => {
            project.executeTransaction((compoundAction) => {
              compoundAction.addAction(maybeNamed.createSetNameAction!(`DC_${stems[i].label}`));
            }, "Nomear track de stem");
          });
        }
      } catch {
        // Track naming is optional across builds
      }
    }
  }

  return placedCount;
}

export async function removeMarkersFromSequence(onlyDropCut: boolean): Promise<number> {
  const project = await ppro.Project.getActiveProject();
  if (!project) throw new Error("Nenhum projeto ativo.");
  const sequence = await project.getActiveSequence();
  if (!sequence) throw new Error("Nenhuma sequência ativa.");

  const sequenceMarkers = await ppro.Markers.getMarkers(sequence);
  const allMarkers = sequenceMarkers.getMarkers();
  const targets = onlyDropCut
    ? allMarkers.filter((m) => (m.getComments() || "").includes("DropCut"))
    : allMarkers;

  if (targets.length === 0) return 0;

  let removed = 0;
  project.lockedAccess(() => {
    const ok = project.executeTransaction((compoundAction) => {
      for (const marker of targets) {
        compoundAction.addAction(sequenceMarkers.createRemoveMarkerAction(marker));
        removed += 1;
      }
    }, onlyDropCut ? "DropCut: Desfazer Marcadores DropCut" : "DropCut: Limpar Marcadores");

    if (!ok) removed = 0;
  });

  return removed;
}

export async function placeAudioFileAtPlayhead(
  filePath: string,
  binName: string,
  targetAudioTrackIndex?: number
): Promise<boolean> {
  const project = await ppro.Project.getActiveProject();
  if (!project) throw new Error("Nenhum projeto ativo.");
  const sequence = await project.getActiveSequence();
  if (!sequence) throw new Error("Nenhuma sequência ativa.");

  const bin = await ensureBin(project, binName);
  const rootFolder = await project.getRootItem();
  const targetBin: ProjectItem = bin?.projectItem ?? (rootFolder as unknown as ProjectItem);

  const imported = await project.importFiles([filePath], true, targetBin, false);
  if (!imported) throw new Error("Falha ao importar áudio no Premiere.");

  const searchFolder = bin?.folder ?? rootFolder;
  const itemMap = await findProjectItemsByPaths(searchFolder, [filePath]);
  const clipItem = itemMap.get(filePath);
  if (!clipItem) throw new Error("Arquivo importado não localizado no bin.");

  const playhead = await sequence.getPlayerPosition();
  const trackCount = await sequence.getAudioTrackCount();
  const audioIdx =
    typeof targetAudioTrackIndex === "number"
      ? targetAudioTrackIndex
      : Math.max(1, Math.min(trackCount, 2));
  const sequenceEditor = ppro.SequenceEditor.getEditor(sequence);

  let ok = false;
  project.lockedAccess(() => {
    ok = project.executeTransaction((compoundAction) => {
      compoundAction.addAction(
        sequenceEditor.createOverwriteItemAction(clipItem, playhead, 0, audioIdx)
      );
    }, `DropCut: Inserir áudio no cursor`);
  });

  return ok;
}

export async function addBeatMarkersToSequence(params: {
  project: Project;
  sequence: Sequence;
  offsetSeconds: number;
  beats: DetectedBeat[];
}): Promise<number> {
  const { project, sequence, offsetSeconds, beats } = params;
  if (beats.length === 0) return 0;

  const sequenceMarkers = await ppro.Markers.getMarkers(sequence);
  let added = 0;

  project.lockedAccess(() => {
    const ok = project.executeTransaction((compoundAction) => {
      for (let i = 0; i < beats.length; i++) {
        const b = beats[i];
        const markerTime = ppro.TickTime.createWithSeconds(offsetSeconds + b.timeSeconds);
        const label = b.kind === "drop" ? `DROP #${i + 1}` : `Beat`;
        const comment = `DropCut Beat (${Math.round(b.strength * 100)}%)`;
        const action = sequenceMarkers.createAddMarkerAction(
          label,
          ppro.Marker.MARKER_TYPE_COMMENT,
          markerTime,
          ppro.TickTime.TIME_ZERO,
          comment
        );
        compoundAction.addAction(action);
        added += 1;
      }
    }, "DropCut: Criar Marcadores de Batida");

    if (!ok) {
      added = 0;
    }
  });

  return added;
}

export async function markBestMusicPartOnTimeline(params: {
  startSeconds: number;
  endSeconds: number;
  offsetSeconds?: number;
  label: string;
}): Promise<boolean> {
  const project = await ppro.Project.getActiveProject();
  if (!project) throw new Error("Nenhum projeto ativo.");
  const sequence = await project.getActiveSequence();
  if (!sequence) throw new Error("Nenhuma sequência ativa.");

  const base = params.offsetSeconds ?? 0;
  const inTick = ppro.TickTime.createWithSeconds(Math.max(0, base + params.startSeconds));
  const outTick = ppro.TickTime.createWithSeconds(Math.max(0.1, base + params.endSeconds));
  const sequenceMarkers = await ppro.Markers.getMarkers(sequence);

  let ok = false;
  project.lockedAccess(() => {
    ok = project.executeTransaction((compoundAction) => {
      compoundAction.addAction(sequence.createSetInPointAction(inTick));
      compoundAction.addAction(sequence.createSetOutPointAction(outTick));
      compoundAction.addAction(
        sequenceMarkers.createAddMarkerAction(
          `IN - ${params.label}`,
          ppro.Marker.MARKER_TYPE_COMMENT,
          inTick,
          ppro.TickTime.TIME_ZERO,
          `DropCut Melhor Parte IN (${params.label})`
        )
      );
      compoundAction.addAction(
        sequenceMarkers.createAddMarkerAction(
          `OUT - ${params.label}`,
          ppro.Marker.MARKER_TYPE_COMMENT,
          outTick,
          ppro.TickTime.TIME_ZERO,
          `DropCut Melhor Parte OUT (${params.label})`
        )
      );
    }, `DropCut: Marcar Melhor Parte (${params.label})`);
  });

  if (ok) {
    await sequence.setPlayerPosition(inTick).catch(() => false);
  }
  return ok;
}

async function importAndPlaceAtPlayhead(
  filePath: string,
  binName: string,
  videoTrackIndex: number,
  audioTrackIndex: number,
  txLabel: string
): Promise<boolean> {
  const project = await ppro.Project.getActiveProject();
  if (!project) throw new Error("Nenhum projeto ativo.");
  const sequence = await project.getActiveSequence();
  if (!sequence) throw new Error("Nenhuma sequência ativa.");

  const bin = await ensureBin(project, binName);
  const rootFolder = await project.getRootItem();
  const targetBin: ProjectItem = bin?.projectItem ?? (rootFolder as unknown as ProjectItem);

  const imported = await project.importFiles([filePath], true, targetBin, false);
  if (!imported) throw new Error("Falha ao importar mídia no Premiere.");

  const searchFolder = bin?.folder ?? rootFolder;
  const itemMap = await findProjectItemsByPaths(searchFolder, [filePath]);
  const clipItem = itemMap.get(filePath);
  if (!clipItem) throw new Error("Arquivo importado não localizado no projeto.");

  const playhead = await sequence.getPlayerPosition();
  const sequenceEditor = ppro.SequenceEditor.getEditor(sequence);

  let ok = false;
  project.lockedAccess(() => {
    ok = project.executeTransaction((compoundAction) => {
      compoundAction.addAction(
        sequenceEditor.createOverwriteItemAction(
          clipItem,
          playhead,
          videoTrackIndex,
          audioTrackIndex
        )
      );
    }, txLabel);
  });

  return ok;
}

/**
 * Imports a video overlay (MP4/MOV/PNG) into "DropCut Overlays" bin and places it on V2
 * right at the Premiere blue playhead.
 */
export async function placeOverlayAtPlayhead(filePath: string): Promise<boolean> {
  const project = await ppro.Project.getActiveProject();
  if (!project) throw new Error("Nenhum projeto ativo.");
  const sequence = await project.getActiveSequence();
  if (!sequence) throw new Error("Nenhuma sequência ativa.");
  const vTrackCount = await sequence.getVideoTrackCount();
  const targetVideoIdx = vTrackCount > 1 ? 1 : 0;
  return importAndPlaceAtPlayhead(
    filePath,
    "DropCut Overlays",
    targetVideoIdx,
    0,
    "DropCut: Inserir Overlay no Cursor Azul"
  );
}

/**
 * Imports a downloaded video/audio file into "DropCut Downloads" bin and places it at the
 * blue playhead in the active Premiere sequence.
 */
export async function placeDownloadedMediaAtPlayhead(
  filePath: string,
  isAudio: boolean
): Promise<boolean> {
  return importAndPlaceAtPlayhead(
    filePath,
    "DropCut Downloads",
    0,
    isAudio ? 1 : 0,
    "DropCut: Inserir Mídia Baixada no Cursor"
  );
}

/**
 * Returns the media file path and sample timestamp for the currently selected video clip
 * on the timeline so the LUTs tab can render live Rec.709 / Look previews on real footage.
 */
export async function getSelectedVideoClipFrameInfo(): Promise<{
  mediaPath: string;
  timeSeconds: number;
  clipName: string;
}> {
  const project = await ppro.Project.getActiveProject();
  if (!project) throw new Error("Nenhum projeto ativo.");
  const sequence = await project.getActiveSequence();
  if (!sequence) throw new Error("Nenhuma sequência ativa.");
  const selection = await sequence.getSelection();
  const items = await selection.getTrackItems();
  const vClip = items.find(isVideoClipTrackItem);
  if (!vClip) {
    throw new Error("Selecione um clipe de vídeo na timeline para capturar o frame.");
  }

  const projItem = await vClip.getProjectItem();
  const clipProjItem = ppro.ClipProjectItem.cast(projItem);
  if (!clipProjItem) throw new Error("Clipe de vídeo inválido.");
  const mediaPath = await clipProjItem.getMediaFilePath();
  if (!mediaPath) throw new Error("Caminho de vídeo indisponível.");

  const [clipName, inPoint, outPoint, clipStart, playerPos] = await Promise.all([
    vClip.getName(),
    vClip.getInPoint(),
    vClip.getOutPoint(),
    vClip.getStartTime(),
    sequence.getPlayerPosition(),
  ]);

  let targetSec = inPoint.seconds + 0.5;
  const offset = playerPos.seconds - clipStart.seconds;
  if (offset >= 0 && inPoint.seconds + offset <= outPoint.seconds) {
    targetSec = inPoint.seconds + offset;
  } else if (outPoint.seconds > inPoint.seconds) {
    targetSec = (inPoint.seconds + outPoint.seconds) * 0.5;
  }

  return {
    mediaPath,
    timeSeconds: Math.max(0, targetSec),
    clipName: clipName || "Clipe",
  };
}

export interface AutoEditSourceTrackItemRef {
  videoItem: VideoClipTrackItem;
  mediaPath: string;
  startSec: number;
  inSec: number;
}

export interface AutoEditSelectionContext {
  projectName: string;
  sequenceName: string;
  sequenceWidth: number;
  sequenceHeight: number;
  clips: AutoEditClipInput[];
  maxTrackIndex: number;
  maxEndSeconds: number;
  playheadSeconds: number;
  allMarkerSeconds: number[];
  sourceTimelineItems?: AutoEditSourceTrackItemRef[];
}

/**
 * Collects either the currently selected video clips on the active Premiere timeline OR
 * external PC video files, along with sequence dimensions, playhead time, and markers.
 */
export async function getAutoEditSelectionContext(
  externalFiles?: ScannedRotateVideo[]
): Promise<AutoEditSelectionContext> {
  const project = await ppro.Project.getActiveProject();
  if (!project) throw new Error("Nenhum projeto ativo no Premiere Pro.");
  const sequence = await project.getActiveSequence();
  if (!sequence) throw new Error("Nenhuma sequência ativa na timeline.");

  const [frameSize, playhead, seqEndTime] = await Promise.all([
    sequence.getFrameSize().catch(() => ({ width: 1920, height: 1080 })),
    sequence.getPlayerPosition(),
    sequence.getEndTime().catch(() => ppro.TickTime.TIME_ZERO),
  ]);

  const allMarkerSeconds: number[] = [];
  try {
    const seqMarkers = await ppro.Markers.getMarkers(sequence);
    for (const m of seqMarkers.getMarkers()) {
      const s = m.getStart()?.seconds;
      if (typeof s === "number" && Number.isFinite(s) && s >= 0) {
        allMarkerSeconds.push(s);
      }
    }
    allMarkerSeconds.sort((a, b) => a - b);
  } catch {
    // Markers optional
  }

  if (externalFiles && externalFiles.length > 0) {
    const clips: AutoEditClipInput[] = externalFiles.map((f, idx) => ({
      clipIndex: idx,
      clipName: f.fileName || f.filePath.split(/[\\/]/).pop() || `Take ${idx + 1}`,
      mediaPath: f.filePath,
      inPointSeconds: 0,
      outPointSeconds: 0,
    }));

    return {
      projectName: project.name || "Projeto",
      sequenceName: sequence.name || "Sequência",
      sequenceWidth: Math.round(frameSize.width || 1920),
      sequenceHeight: Math.round(frameSize.height || 1080),
      clips,
      maxTrackIndex: 0,
      maxEndSeconds: Math.max(0, seqEndTime.seconds || 0),
      playheadSeconds: playhead.seconds,
      allMarkerSeconds,
    };
  }

  const selection = await sequence.getSelection();
  const items = (await selection.getTrackItems()).filter(isVideoClipTrackItem);
  if (items.length === 0) {
    throw new Error(
      "Selecione os takes de vídeo na timeline do Premiere (ou escolha 'Arquivos / Pasta do PC' no Auto Edit)."
    );
  }

  const rawClips: Array<{
    videoItem: VideoClipTrackItem;
    startSec: number;
    endSec: number;
    trackIndex: number;
    clipName: string;
    mediaPath: string;
    inSec: number;
    outSec: number;
  }> = [];

  for (const vClip of items) {
    const isAdj = await vClip.isAdjustmentLayer().catch(() => false);
    if (isAdj) continue;

    const projItem = await vClip.getProjectItem();
    const clipProjItem = ppro.ClipProjectItem.cast(projItem);
    if (!clipProjItem) continue;

    const mediaPath = await clipProjItem.getMediaFilePath();
    if (!mediaPath) continue;

    const [startTime, endTime, inPoint, outPoint, clipName, trackIndex] = await Promise.all([
      vClip.getStartTime(),
      vClip.getEndTime(),
      vClip.getInPoint(),
      vClip.getOutPoint(),
      vClip.getName(),
      vClip.getTrackIndex(),
    ]);

    rawClips.push({
      videoItem: vClip,
      startSec: startTime.seconds,
      endSec: endTime.seconds,
      trackIndex,
      clipName: clipName || "Take",
      mediaPath,
      inSec: inPoint.seconds,
      outSec: outPoint.seconds,
    });
  }

  if (rawClips.length === 0) {
    throw new Error(
      "Nenhum clipe de vídeo válido encontrado na seleção (camadas de ajuste são ignoradas)."
    );
  }

  rawClips.sort((a, b) => a.startSec - b.startSec || a.trackIndex - b.trackIndex);

  let maxTrackIndex = 0;
  let maxEndSeconds = 0;
  const clips: AutoEditClipInput[] = rawClips.map((c, idx) => {
    if (c.trackIndex > maxTrackIndex) maxTrackIndex = c.trackIndex;
    if (c.endSec > maxEndSeconds) maxEndSeconds = c.endSec;
    return {
      clipIndex: idx,
      clipName: c.clipName,
      mediaPath: c.mediaPath,
      inPointSeconds: Math.max(0, c.inSec),
      outPointSeconds: Math.max(0, c.outSec),
    };
  });

  return {
    projectName: project.name || "Projeto",
    sequenceName: sequence.name || "Sequência",
    sequenceWidth: Math.round(frameSize.width || 1920),
    sequenceHeight: Math.round(frameSize.height || 1080),
    clips,
    maxTrackIndex,
    maxEndSeconds,
    playheadSeconds: playhead.seconds,
    allMarkerSeconds,
    sourceTimelineItems: rawClips.map((c) => ({
      videoItem: c.videoItem,
      mediaPath: c.mediaPath,
      startSec: c.startSec,
      inSec: c.inSec,
    })),
  };
}

/**
 * Removes the raw source video clips (and matching linked camera audio) that were
 * already processed by Auto Edit, leaving the newly decoupled cuts clean on timeline.
 */
export async function removeOriginalAutoEditClipsFromTimeline(
  sourceRefs: AutoEditSourceTrackItemRef[]
): Promise<number> {
  if (!sourceRefs || sourceRefs.length === 0) return 0;
  const project = await ppro.Project.getActiveProject();
  if (!project) return 0;
  const sequence = await project.getActiveSequence();
  if (!sequence) return 0;

  const seqEditor = ppro.SequenceEditor.getEditor(sequence);
  const aTrackCount = await sequence.getAudioTrackCount();
  const audioTargets: AudioClipTrackItem[] = [];

  for (let a = 0; a < aTrackCount; a++) {
    const aTrack = await sequence.getAudioTrack(a);
    const aItems = aTrack.getTrackItems(ppro.Constants.TrackItemType.CLIP, false);
    for (const ai of aItems) {
      try {
        const pi = await ai.getProjectItem();
        const cpi = ppro.ClipProjectItem.cast(pi);
        const mediaPath = cpi ? await cpi.getMediaFilePath() : "";
        if (!mediaPath) continue;
        const [st, inPt] = await Promise.all([ai.getStartTime(), ai.getInPoint()]);
        const norm = mediaPath.toLowerCase();
        const matched = sourceRefs.some(
          (src) =>
            src.mediaPath.toLowerCase() === norm &&
            Math.abs(src.startSec - st.seconds) < 0.04 &&
            Math.abs(src.inSec - inPt.seconds) < 0.04
        );
        if (matched) audioTargets.push(ai);
      } catch {
        // ignore unmapped audio items
      }
    }
  }

  let removedCount = 0;
  ppro.TrackItemSelection.createEmptySelection((sel) => {
    for (const src of sourceRefs) sel.addItem(src.videoItem, true);
    project.lockedAccess(() => {
      const ok = project.executeTransaction((ca) => {
        ca.addAction(
          seqEditor.createRemoveItemsAction(sel, false, ppro.Constants.MediaType.VIDEO, false)
        );
      }, "DropCut Auto Edit: Remover brutos originais (Vídeo)");
      if (ok) removedCount += sourceRefs.length;
    });
  });

  if (audioTargets.length > 0) {
    ppro.TrackItemSelection.createEmptySelection((selA) => {
      for (const ai of audioTargets) selA.addItem(ai, true);
      project.lockedAccess(() => {
        project.executeTransaction((ca) => {
          ca.addAction(
            seqEditor.createRemoveItemsAction(selA, false, ppro.Constants.MediaType.AUDIO, false)
          );
        }, "DropCut Auto Edit: Remover brutos originais (Áudio)");
      });
    });
  }

  return removedCount;
}

/**
 * Imports any newly rotated takes and planned SFX WAVs, places the AI-decouped cuts
 * cleanly onto a dedicated upper video track (preserving original raw takes), and places
 * matched SFX cues onto dedicated lower audio tracks.
 */
export async function buildAutoEditOnTimeline(params: {
  cuts: AutoEditPlannedCut[];
  sfxCues: AutoEditPlannedSfx[];
  startSeconds: number;
  videoTrackIndex: number;
  includeCameraAudio: boolean;
}): Promise<{
  placedCuts: number;
  placedSfx: number;
  videoTrackNumber: number;
  sfxTrackNumber: number;
  startSeconds: number;
}> {
  if (params.cuts.length === 0) {
    throw new Error("Nenhum corte gerado pelo Auto Edit para inserir na timeline.");
  }

  const project = await ppro.Project.getActiveProject();
  if (!project) throw new Error("Nenhum projeto ativo.");
  const sequence = await project.getActiveSequence();
  if (!sequence) throw new Error("Nenhuma sequência ativa.");

  const rootFolder = await project.getRootItem();
  const uniqueVideoPaths = [...new Set(params.cuts.map((c) => c.mediaPathToPlace))];
  let videoMap = await findProjectItemsByPaths(rootFolder, uniqueVideoPaths);

  const missingVideos = uniqueVideoPaths.filter((p) => !videoMap.has(p));
  if (missingVideos.length > 0) {
    const okImport = await importFilesIntoDropCutBin(project, missingVideos, "DropCut AutoEdit");
    if (!okImport) {
      throw new Error("O Premiere não conseguiu importar os takes rotacionados.");
    }
    videoMap = await findProjectItemsByPaths(rootFolder, uniqueVideoPaths);
  }

  const uniqueSfxPaths = [...new Set(params.sfxCues.map((s) => s.filePath))];
  let sfxMap = new Map<string, ProjectItem>();
  if (uniqueSfxPaths.length > 0) {
    sfxMap = await findProjectItemsByPaths(rootFolder, uniqueSfxPaths);
    const missingSfx = uniqueSfxPaths.filter((p) => !sfxMap.has(p));
    if (missingSfx.length > 0) {
      await importFilesIntoDropCutBin(project, missingSfx, "DropCut SFX");
      sfxMap = await findProjectItemsByPaths(rootFolder, uniqueSfxPaths);
    }
  }

  const [aTrackCount, timebaseRaw] = await Promise.all([
    sequence.getAudioTrackCount(),
    sequence.getTimebase().catch(() => ""),
  ]);
  const tbNum = Number(timebaseRaw);
  const sequenceFps =
    Number.isFinite(tbNum) && tbNum > 0
      ? Math.max(12, Math.min(240, 254016000000 / tbNum))
      : 29.97;
  const snapToSeqFrame = (sec: number): number =>
    Math.max(0, Math.round(sec * sequenceFps) / sequenceFps);

  const sfxBaseTrackIdx = aTrackCount >= 2 ? 1 : 0;
  const trashCameraAudioTrackIdx = Math.max(sfxBaseTrackIdx + 2, aTrackCount);
  const seqEditor = ppro.SequenceEditor.getEditor(sequence);
  const touchedProjItems: Array<import("@adobe/premierepro").ClipProjectItem> = [];

  let placedCuts = 0;
  let usedTrashAudioTrack = false;

  for (const cut of params.cuts) {
    const projItem = videoMap.get(cut.mediaPathToPlace);
    if (!projItem) continue;
    const clipProjItem = ppro.ClipProjectItem.cast(projItem);
    if (!clipProjItem) continue;
    touchedProjItems.push(clipProjItem);

    const snappedIn = snapToSeqFrame(cut.inSeconds);
    const snappedOut = Math.max(snappedIn + 1 / sequenceFps, snapToSeqFrame(cut.outSeconds));
    const snappedDest = snapToSeqFrame(Math.max(0, params.startSeconds + cut.timelineStartSeconds));
    const inTick = ppro.TickTime.createWithSeconds(snappedIn);
    const outTick = ppro.TickTime.createWithSeconds(snappedOut);
    const destTick = ppro.TickTime.createWithSeconds(snappedDest);

    project.lockedAccess(() => {
      project.executeTransaction((ca) => {
        ca.addAction(clipProjItem.createSetInOutPointsAction(inTick, outTick));
        ca.addAction(clipProjItem.createSetScaleToFrameSizeAction());
      }, "DropCut Auto Edit: Preparar In/Out e Escala");
    });

    let placedOk = false;
    const primaryAudioIdx = params.includeCameraAudio ? 0 : -1;
    project.lockedAccess(() => {
      placedOk = project.executeTransaction((ca) => {
        ca.addAction(
          seqEditor.createOverwriteItemAction(
            projItem,
            destTick,
            params.videoTrackIndex,
            primaryAudioIdx
          )
        );
      }, `DropCut Auto Edit: ${cut.clipName}`);
    });

    if (!placedOk && !params.includeCameraAudio) {
      usedTrashAudioTrack = true;
      project.lockedAccess(() => {
        placedOk = project.executeTransaction((ca) => {
          ca.addAction(
            seqEditor.createOverwriteItemAction(
              projItem,
              destTick,
              params.videoTrackIndex,
              trashCameraAudioTrackIdx
            )
          );
        }, `DropCut Auto Edit: ${cut.clipName}`);
      });
    }

    if (placedOk) {
      placedCuts += 1;
    }
  }

  // Restore clean bin items without leftover In/Out marks
  if (touchedProjItems.length > 0) {
    project.lockedAccess(() => {
      project.executeTransaction((ca) => {
        for (const cpi of touchedProjItems) {
          ca.addAction(cpi.createClearInOutPointsAction());
        }
      }, "DropCut Auto Edit: Limpar In/Out temporários");
    });
  }

  // Clean up any temporary camera audio items placed when -1 was unsupported
  if (usedTrashAudioTrack && !params.includeCameraAudio) {
    try {
      const nowACount = await sequence.getAudioTrackCount();
      if (trashCameraAudioTrackIdx < nowACount) {
        const trashTrack = await sequence.getAudioTrack(trashCameraAudioTrackIdx);
        const itemsToClear = trashTrack.getTrackItems(ppro.Constants.TrackItemType.CLIP, false);
        const startMin = params.startSeconds - 0.1;
        const endMax =
          params.startSeconds +
          params.cuts.reduce((s, c) => Math.max(s, c.timelineStartSeconds + c.durationSeconds), 0) +
          0.5;
        const targets: Array<AudioClipTrackItem> = [];
        for (const it of itemsToClear) {
          const st = await it.getStartTime();
          if (st.seconds >= startMin && st.seconds <= endMax) {
            targets.push(it);
          }
        }
        if (targets.length > 0) {
          ppro.TrackItemSelection.createEmptySelection((sel) => {
            for (const t of targets) sel.addItem(t);
            project.lockedAccess(() => {
              project.executeTransaction((ca) => {
                ca.addAction(
                  seqEditor.createRemoveItemsAction(
                    sel,
                    false,
                    ppro.Constants.MediaType.AUDIO,
                    false
                  )
                );
              }, "DropCut Auto Edit: Remover áudio bruto");
            });
          });
        }
      }
    } catch {
      // Optional cleanup
    }
  }

  // Place matched SFX cues on dedicated SFX audio tracks
  let placedSfx = 0;
  if (params.sfxCues.length > 0) {
    project.lockedAccess(() => {
      project.executeTransaction((ca) => {
        for (const cue of params.sfxCues) {
          const sfxItem = sfxMap.get(cue.filePath);
          if (!sfxItem) continue;
          const cueTick = ppro.TickTime.createWithSeconds(
            Math.max(0, params.startSeconds + cue.timelineOffsetSeconds)
          );
          const sfxTrackIdx = sfxBaseTrackIdx + Math.min(1, Math.max(0, cue.trackOffset));
          ca.addAction(seqEditor.createOverwriteItemAction(sfxItem, cueTick, 0, sfxTrackIdx));
          placedSfx += 1;
        }
      }, "DropCut Auto Edit: Inserir SFX Automáticos");
    });
  }

  await sequence
    .setPlayerPosition(ppro.TickTime.createWithSeconds(Math.max(0, params.startSeconds)))
    .catch(() => false);

  return {
    placedCuts,
    placedSfx,
    videoTrackNumber: params.videoTrackIndex + 1,
    sfxTrackNumber: sfxBaseTrackIdx + 1,
    startSeconds: params.startSeconds,
  };
}

/**
 * Swaps a single cut already placed by Auto Edit with its newly rotated version at the
 * exact same timeline position and video track without disturbing any other clips.
 */
export async function replaceAutoEditClipRotationOnTimeline(params: {
  newMediaPath: string;
  timelineAbsoluteSeconds: number;
  inSeconds: number;
  outSeconds: number;
  videoTrackIndex: number;
  includeCameraAudio: boolean;
}): Promise<boolean> {
  const project = await ppro.Project.getActiveProject();
  if (!project) throw new Error("Nenhum projeto ativo.");
  const sequence = await project.getActiveSequence();
  if (!sequence) throw new Error("Nenhuma sequência ativa.");

  const rootFolder = await project.getRootItem();
  let map = await findProjectItemsByPaths(rootFolder, [params.newMediaPath]);
  if (!map.has(params.newMediaPath)) {
    const ok = await importFilesIntoDropCutBin(project, [params.newMediaPath], "DropCut AutoEdit");
    if (!ok) throw new Error("Falha ao importar take rotacionado.");
    map = await findProjectItemsByPaths(rootFolder, [params.newMediaPath]);
  }
  const projItem = map.get(params.newMediaPath);
  if (!projItem) throw new Error("Clipe rotacionado não encontrado no projeto.");
  const clipProjItem = ppro.ClipProjectItem.cast(projItem);
  if (!clipProjItem) throw new Error("Clipe inválido no projeto.");

  const inTick = ppro.TickTime.createWithSeconds(params.inSeconds);
  const outTick = ppro.TickTime.createWithSeconds(params.outSeconds);
  const destTick = ppro.TickTime.createWithSeconds(Math.max(0, params.timelineAbsoluteSeconds));
  const seqEditor = ppro.SequenceEditor.getEditor(sequence);

  project.lockedAccess(() => {
    project.executeTransaction((ca) => {
      ca.addAction(clipProjItem.createSetInOutPointsAction(inTick, outTick));
      ca.addAction(clipProjItem.createSetScaleToFrameSizeAction());
    }, "DropCut Auto Edit: Preparar Troca de Rotação");
  });

  const aCount = await sequence.getAudioTrackCount();
  const trashTrackIdx = Math.max(2, aCount);
  let swapped = false;
  let usedTrash = false;

  project.lockedAccess(() => {
    swapped = project.executeTransaction((ca) => {
      ca.addAction(
        seqEditor.createOverwriteItemAction(
          projItem,
          destTick,
          params.videoTrackIndex,
          params.includeCameraAudio ? 0 : -1
        )
      );
    }, "DropCut Auto Edit: Atualizar Rotação");
  });

  if (!swapped && !params.includeCameraAudio) {
    usedTrash = true;
    project.lockedAccess(() => {
      swapped = project.executeTransaction((ca) => {
        ca.addAction(
          seqEditor.createOverwriteItemAction(
            projItem,
            destTick,
            params.videoTrackIndex,
            trashTrackIdx
          )
        );
      }, "DropCut Auto Edit: Atualizar Rotação");
    });
  }

  project.lockedAccess(() => {
    project.executeTransaction((ca) => {
      ca.addAction(clipProjItem.createClearInOutPointsAction());
    }, "DropCut Auto Edit: Limpar In/Out");
  });

  if (usedTrash && !params.includeCameraAudio) {
    try {
      const nowACount = await sequence.getAudioTrackCount();
      if (trashTrackIdx < nowACount) {
        const trashTrack = await sequence.getAudioTrack(trashTrackIdx);
        const items = trashTrack.getTrackItems(ppro.Constants.TrackItemType.CLIP, false);
        const targets: Array<AudioClipTrackItem> = [];
        for (const it of items) {
          const st = await it.getStartTime();
          if (Math.abs(st.seconds - params.timelineAbsoluteSeconds) < 0.12) {
            targets.push(it);
          }
        }
        if (targets.length > 0) {
          ppro.TrackItemSelection.createEmptySelection((sel) => {
            for (const t of targets) sel.addItem(t);
            project.lockedAccess(() => {
              project.executeTransaction((ca) => {
                ca.addAction(
                  seqEditor.createRemoveItemsAction(
                    sel,
                    false,
                    ppro.Constants.MediaType.AUDIO,
                    false
                  )
                );
              }, "Remover áudio temporário");
            });
          });
        }
      }
    } catch {
      // Optional
    }
  }

  await sequence.setPlayerPosition(destTick).catch(() => false);
  return swapped;
}

export interface ProjectBinMediaItem {
  name: string;
  mediaPath: string;
  binPath: string;
  ext: string;
  isAudio: boolean;
}

/**
 * Recursively lists valid audio and video media clips currently imported in the
 * active Premiere Pro Project Bins (Aba Projeto / Compartilhamento).
 */
export async function listProjectBinMediaItems(): Promise<{
  projectName: string;
  items: ProjectBinMediaItem[];
}> {
  const project = await ppro.Project.getActiveProject();
  if (!project) {
    return { projectName: "Nenhum projeto", items: [] };
  }

  const rootItem = await project.getRootItem();
  const rootChildren = await rootItem.getItems();
  const queue: Array<{ item: ProjectItem; binPath: string }> = rootChildren.map((it) => ({
    item: it,
    binPath: "Raiz",
  }));

  const items: ProjectBinMediaItem[] = [];
  const seenPaths = new Set<string>();

  for (let i = 0; i < queue.length && i < 1200; i++) {
    const { item, binPath } = queue[i];
    const folder = ppro.FolderItem.cast(item);
    if (folder) {
      const nextBin = binPath === "Raiz" ? folder.name : `${binPath} / ${folder.name}`;
      const children = await folder.getItems();
      for (const child of children) {
        queue.push({ item: child, binPath: nextBin });
      }
      continue;
    }

    const clip = ppro.ClipProjectItem.cast(item);
    if (!clip) continue;
    const mediaPath = await clip.getMediaFilePath().catch(() => "");
    if (!mediaPath) continue;

    const norm = mediaPath.replace(/\\/g, "/").toLowerCase();
    if (seenPaths.has(norm)) continue;

    const extMatch = /\.([a-z0-9]+)$/i.exec(mediaPath);
    const ext = (extMatch?.[1] || "").toLowerCase();
    if (!/^(wav|mp3|m4a|aac|flac|ogg|wma|aif|aiff|mp4|mov|m4v|mkv|mts|m2ts|avi|mxf)$/.test(ext)) {
      continue;
    }

    seenPaths.add(norm);
    const isAudio = /^(wav|mp3|m4a|aac|flac|ogg|wma|aif|aiff)$/.test(ext);
    items.push({
      name: item.name || mediaPath.split(/[/\\]/).pop() || "Mídia",
      mediaPath,
      binPath,
      ext: ext.toUpperCase(),
      isAudio,
    });
  }

  // Show audio tracks and DropCut Downloads bins at the top
  items.sort((a, b) => {
    if (a.isAudio !== b.isAudio) return a.isAudio ? -1 : 1;
    const aDl = a.binPath.toLowerCase().includes("dropcut") ? 0 : 1;
    const bDl = b.binPath.toLowerCase().includes("dropcut") ? 0 : 1;
    if (aDl !== bDl) return aDl - bDl;
    return a.name.localeCompare(b.name);
  });

  return {
    projectName: project.name || "Projeto aberto",
    items: items.slice(0, 120),
  };
}
