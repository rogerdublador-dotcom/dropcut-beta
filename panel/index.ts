import type { premierepro } from "@adobe/premierepro";
import {
  applyAudioFxToTimelineClips,
  removeTimelineAudioEffects,
} from "./src/premiere/audioEffects";
import {
  applyAftermovieFx,
  applyLutToTimelineClips,
  applyParsedPresetToTimeline,
  applyTimelineVideoTransition,
  applyWideCameraZoomToCuts,
  clearWideCameraZoomFromCuts,
  removeLumetriFromTimelineClips,
  type AftermovieFxId,
  type FxAnchorMode,
  type LutLabelColorKey,
  type LutTargetMode,
  type VideoTransitionPresetId,
  type WideCamZoomMode,
} from "./src/premiere/effects";
import {
  applyMulticamSyncToTimeline,
  getCurrentlySelectedVideoCutsForWideZoom,
  placeSyncedMulticamFilesOnPremiere,
  scanEditedCamerasForWideZoom,
  scanSequenceForMulticam,
  selectCameraCutsOnTimeline,
  type MappedTimelineCamerasResult,
  type MulticamDiskFileEntry,
  type MulticamScanResult,
} from "./src/premiere/multicam";
import { onSpeedStudioTabActivated } from "./src/speed-studio/speed-studio";
import {
  addBeatMarkersToSequence,
  buildAutoEditOnTimeline,
  getActiveContextSummary,
  getAutoEditSelectionContext,
  getSelectedClipForAudio,
  getSelectedVideoClipFrameInfo,
  importFilesIntoActiveProjectBin,
  importFilesIntoDropCutBin,
  listProjectBinMediaItems,
  markBestMusicPartOnTimeline,
  placeAudioFileAtPlayhead,
  placeDownloadedMediaAtPlayhead,
  placeOverlayAtPlayhead,
  placeStemsOnTimeline,
  removeMarkersFromSequence,
  removeOriginalAutoEditClipsFromTimeline,
  replaceAutoEditClipRotationOnTimeline,
  type ProjectBinMediaItem,
  type SelectedTimelineAudioInfo,
} from "./src/premiere/timeline";
import {
  activateBetaCodeOnEngine,
  analyzeBestMusicPartsOnEngine,
  applyUpdateOnEngine,
  cancelAutoEditJobOnEngine,
  cancelMulticamJobOnEngine,
  checkEngineHealth,
  checkUpdateOnEngine,
  detectBeatsOnEngine,
  detectLutProfileOnEngine,
  detectRotateOrientationOnEngine,
  downloadUpdateOnEngine,
  extractLutReferenceFrameOnEngine,
  getBetaStatusOnEngine,
  getDownloadJobStatus,
  getLibraryPrefsOnEngine,
  getLutRefThumbUrl,
  getLutThumbUrl,
  getMulticamJobStatusOnEngine,
  getOverlayPreviewFramesOnEngine,
  getOverlayThumbUrl,
  getRotateBatchStatus,
  getRotateThumbUrl,
  getStabilizeBatchStatus,
  getStemsJobStatus,
  inspectDownloadUrlOnEngine,
  inspectStabilizeBatchOnEngine,
  listDownloadsOnEngine,
  listLutsOnEngine,
  listOverlaysOnEngine,
  listSfxOnEngine,
  logoutBetaOnEngine,
  playerGetStatus,
  playerLoad,
  playerPause,
  playerPlay,
  playerSeek,
  playerSetEq,
  playerSetVolumes,
  playerStop,
  prepareOverlayOnEngine,
  processAudioFxOnEngine,
  requestResetCodeOnEngine,
  resetPasswordOnEngine,
  saveLibraryPrefsOnEngine,
  scanRotateFolderOnEngine,
  scanStabilizeFolderOnEngine,
  scanXmlCamerasOnEngine,
  startDownloadOnEngine,
  startMulticamJobOnEngine,
  startRotateBatchOnEngine,
  startStabilizeBatchOnEngine,
  startStemsJob,
  submitBetaFeedbackOnEngine,
  uninstallDropCutOnEngine,
  type AudioFxPresetId,
  type BetaStatusResponse,
  type BestPartCandidate,
  type DownloadFormat,
  type DownloadInspectResult,
  type DownloadPlatform,
  type DownloadedMediaItem,
  type EqBands,
  type LutItem,
  type MulticamSyncedClip,
  type OverlayItem,
  type PlayerState,
  type RotateAngle,
  type RotateInspectItem,
  type RotateStorageMode,
  type ScannedRotateVideo,
  type SfxItem,
  type StabilizeEngineMode,
  type StabilizeInspectItem,
  type StabilizeProfile,
  type StabilizeStorageMode,
  type StemMode,
  type StemOutput,
} from "./src/services/engineClient";
import {
  cleanupAutoEditOriginalsOnEngine,
  downloadOnlineAssetOnEngine,
  fixAutoEditRotationOnEngine,
  getAudioWaveformOnEngine,
  getAutoEditStatusOnEngine,
  getAutoEditThumbUrl,
  getPresetDetailOnEngine,
  listPresetsOnEngine,
  searchOnlineAudioOnEngine,
  searchOnlineOverlaysOnEngine,
  startAutoEditOnEngine,
  type AutoEditJob,
  type AutoEditMode,
  type OnlineAudioItem,
  type OnlineAudioKind,
  type OnlineOverlayItem,
  type PrfpsetSummary,
} from "./src/services/engineClient";
import { getStemIconBadgeHtml } from "./src/ui/icons";

// eslint-disable-next-line @typescript-eslint/no-require-imports
const ppro = require("premierepro") as premierepro;
// eslint-disable-next-line @typescript-eslint/no-require-imports
const uxp = require("uxp") as {
  storage: {
    localFileSystem: {
      getFileForOpening: (opts?: {
        types?: string[];
        allowMultiple?: boolean;
      }) => Promise<{ nativePath?: string } | Array<{ nativePath?: string }> | null>;
      getFolder: () => Promise<{ nativePath?: string } | null>;
    };
  };
};

interface StemSession {
  id: string;
  title: string;
  mode: StemMode;
  outputDir: string;
  outputs: StemOutput[];
  selectedKeys: Set<string>;
  timelineClip?: SelectedTimelineAudioInfo;
}

let currentStemMode: StemMode = "2stems";
let fastMode = true;
let currentFxAnchor: FxAnchorMode = "start";
let beatSubdivision: "beat" | "half" | "bar" = "beat";
let trimToClip = true;
let muteOriginal = true;
let onlyDrops = false;
let beatSensitivityPct = 55;
let fxIntensityPct = 75;
let isBusy = false;

const sessions: StemSession[] = [];
let activeSessionId: string | null = null;
let loadedPlayerSessionId: string | null = null;
let currentPlayingTitle = "";
let currentPlayingSinglePath: string | null = null;
let playerState: PlayerState = {
  loaded: false,
  isPlaying: false,
  positionSeconds: 0,
  durationSeconds: 0,
  volumes: {},
};
let listenMode: "all" | "vocals" | "inst" | string = "all";

const tapTimestamps: number[] = [];

// EQ + Audio FX state (independent profile per target)
interface TargetEqProfile {
  eq: EqBands;
  preset: AudioFxPresetId | null;
  presetLabel: string | null;
}

const BAND_KEYS: Array<keyof EqBands> = ["low60", "lowMid250", "mid1k", "highMid4k", "air10k"];
const targetProfiles = new Map<string, TargetEqProfile>();
let selectedEqTarget = "full";
let activeDragBandIdx: number | null = null;
let lastProcessedAudioPath: string | null = null;
let stemFxOverrides = new Map<string, string>();
let lastTimelineSelectionName = "Selecione um clipe na timeline";
let afxApplyMode: "preview" | "timeline" = "preview";
let eqLiveDirty = false;
let eqLastPushAt = 0;
let eqPushTimer: number | null = null;
let liveAudioSourceMeta: {
  inputPath?: string;
  mixPaths?: string[];
  inSeconds?: number;
  outSeconds?: number;
  sourceDesc: string;
} | null = null;

// IA Best Part state
let bestPartDurationSec = 30;
let lastBestParts: BestPartCandidate[] = [];
let lastBestPartPreviewPath: string | null = null;
let lastBestPartTimelineOffsetSec = 0;

// Multicam Sync & Wide Camera Zoom state
let lastMulticamScan: MulticamScanResult | null = null;
let mcSourceMode: "files" | "timeline" | "widezoom" = "files";
let mcSubTab: "cams" | "audios" = "cams";
const MAX_MC_CAMERAS = 50;
let mcCameraCount = 3;
const mcCameraFiles: string[][] = Array.from({ length: MAX_MC_CAMERAS }, () => []);
let mcExternalAudioFiles: string[] = [];
let mcUseAudioAsMaster = true;
let mcDestination: "new-sequence" | "active-timeline" = "new-sequence";
let mcSeparateTracks = true;
let mcIsolateUnsyncedLayer = true;
let mcUseXmlFallback = false;
let mcSyncActiveJobId: string | null = null;
let mcSyncAbortFlag = false;
let mcSyncAnimFrameId: number | null = null;
let mcSyncAnimAngle = 0;
let mcWzResult: MappedTimelineCamerasResult | null = null;
const mcWzSelectedCameraKeys = new Set<string>();
let mcWzTrackIndex = 0; // 0 = V1, -1 = Todas
let mcWzScopeToSong = true;
let mcWzZoomMode: WideCamZoomMode = "alternado";
let mcWzZoomIntensityPct = 10;
let lastAppliedWideZoomCuts: Array<{
  clip: import("@adobe/premierepro").VideoClipTrackItem;
  clipName: string;
  trackIndex: number;
  startSeconds: number;
}> = [];
let lastAppliedWideZoomProject: import("@adobe/premierepro").Project | null = null;

function getTargetProfile(targetId = selectedEqTarget): TargetEqProfile {
  let profile = targetProfiles.get(targetId);
  if (!profile) {
    profile = {
      eq: { low60: 0, lowMid250: 0, mid1k: 0, highMid4k: 0, air10k: 0 },
      preset: null,
      presetLabel: null,
    };
    targetProfiles.set(targetId, profile);
  }
  return profile;
}

function safeReadPref(key: string): string | undefined {
  try {
    return window.localStorage?.getItem(key) || undefined;
  } catch {
    return undefined;
  }
}

function safeWritePref(key: string, val: string): void {
  try {
    window.localStorage?.setItem(key, val);
  } catch {
    // Ignore UXP storage restriction
  }
}

function safeRemovePref(key: string): void {
  try {
    window.localStorage?.removeItem(key);
  } catch {
    // Ignore UXP storage restriction
  }
}

function updateCustomFolderClearButtons(): void {
  const sfxClear = document.getElementById("btn-sfx-clear-folder");
  if (sfxClear) sfxClear.style.display = customSfxDir ? "flex" : "none";

  const ovClear = document.getElementById("btn-overlay-clear-folder");
  if (ovClear) ovClear.style.display = customOverlayDir ? "flex" : "none";

  const dlReset = document.getElementById("btn-dl-reset-dir");
  if (dlReset) dlReset.style.display = customDownloadDir ? "inline-flex" : "none";

  const lutClear = document.getElementById("btn-lut-clear-folder");
  if (lutClear) lutClear.style.display = customLutDir ? "flex" : "none";

  const lutRefReset = document.getElementById("btn-lut-reset-frame");
  if (lutRefReset) lutRefReset.style.display = customLutRefFramePath ? "inline-flex" : "none";

  const presetClear = document.getElementById("btn-preset-clear-folder");
  if (presetClear) presetClear.style.display = customPrfpsetDir ? "flex" : "none";
  const presetHint = document.getElementById("preset-folder-hint");
  if (presetHint) {
    presetHint.style.display = customPrfpsetDir ? "block" : "none";
    presetHint.textContent = customPrfpsetDir ? `Pasta: ${customPrfpsetDir}` : "";
  }

  updateRotateDestinationHint();
}

function getParentFolder(filePath: string): string {
  const norm = filePath.replace(/[\\/][^\\/]+$/, "");
  return norm || filePath;
}

function getResolvedRotateFolderPreview(): string {
  if (rotateQueuedFiles.length === 0) {
    if (rotateStorageMode === "replace-same-folder") {
      return "Mesma pasta dos takes originais (após confirmação, exclui os antigos virados)";
    }
    return rotateCustomOutDir
      ? rotateCustomOutDir
      : 'Subpasta "DropCut_Vertical" ao lado dos takes originais';
  }

  const parents = [...new Set(rotateQueuedFiles.map((f) => getParentFolder(f.filePath)))];
  if (rotateStorageMode === "replace-same-folder") {
    return parents.length === 1
      ? parents[0]
      : `${parents[0]} (+${parents.length - 1} outra(s) pasta(s))`;
  }

  if (rotateCustomOutDir) return rotateCustomOutDir;
  const firstOut = `${parents[0]}\\DropCut_Vertical`;
  return parents.length === 1 ? firstOut : `${firstOut} (+${parents.length - 1} subpasta(s))`;
}

function updateRotateDestinationHint(): void {
  const rotOutHint = document.getElementById("rotate-output-hint");
  if (rotOutHint) {
    rotOutHint.textContent = getResolvedRotateFolderPreview();
  }
  const rotActions = document.getElementById("rotate-out-actions");
  if (rotActions) {
    rotActions.style.display = rotateStorageMode === "second-folder" ? "flex" : "none";
  }
  const rotOutReset = document.getElementById("btn-rotate-out-reset");
  if (rotOutReset) {
    rotOutReset.style.display =
      rotateStorageMode === "second-folder" && rotateCustomOutDir ? "inline-flex" : "none";
  }
}

function setGlobalLoader(visible: boolean, text = "", pct?: number): void {
  const bar = document.getElementById("global-loader-bar");
  const textEl = document.getElementById("global-loader-text");
  const pctEl = document.getElementById("global-loader-pct");
  const fill = document.getElementById("global-loader-fill");
  if (!bar || !textEl || !pctEl || !fill) return;

  bar.classList.toggle("active", visible);
  if (!visible) return;
  if (text) textEl.textContent = text;
  if (typeof pct === "number" && Number.isFinite(pct) && pct >= 0) {
    const clamped = Math.max(0, Math.min(100, pct));
    fill.classList.remove("indeterminate");
    fill.style.width = `${clamped}%`;
    pctEl.textContent = `${Math.round(clamped)}%`;
  } else {
    fill.classList.add("indeterminate");
    fill.style.width = "35%";
    pctEl.textContent = "•••";
  }
}

function setRotateProgress(visible: boolean, pct = 0, stage = ""): void {
  const wrap = $("rotate-progress-wrap");
  wrap.classList.toggle("visible", visible);
  $("rotate-progress-fill").style.width = `${Math.max(0, Math.min(100, pct))}%`;
  $("rotate-progress-stage").textContent = stage;
  $("rotate-progress-pct").textContent = `${Math.round(pct)}%`;
  setGlobalLoader(visible, stage || "Rotacionando takes sem perda...", pct);
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function formatFileSizeMb(bytes: number): string {
  if (!bytes || bytes <= 0) return "Original";
  const mb = bytes / (1024 * 1024);
  return mb >= 1024 ? `${(mb / 1024).toFixed(2)} GB` : `${mb.toFixed(1)} MB`;
}

function applyRotateAngleUi(angle: RotateAngle): void {
  rotateSelectedAngle = angle;
  document.querySelectorAll(".rot-angle-pill").forEach((p) => {
    const val = Number(p.getAttribute("data-rot"));
    p.classList.toggle("active", val === angle);
  });
  const cwCard = document.getElementById("rot-choice-cw");
  const ccwCard = document.getElementById("rot-choice-ccw");
  if (cwCard) cwCard.classList.toggle("selected", angle === -90);
  if (ccwCard) ccwCard.classList.toggle("selected", angle === 90);
}

function updateRotatePreviewBox(forceOpen = false): void {
  const box = document.getElementById("rotate-preview-box");
  if (!box) return;

  if (rotateQueuedFiles.length === 0) {
    box.style.display = "none";
    rotatePreviewTargetPath = null;
    return;
  }

  if (!forceOpen && box.style.display === "none") return;

  const target =
    rotateQueuedFiles.find((f) => f.filePath === rotatePreviewTargetPath) ?? rotateQueuedFiles[0];
  const prevTargetChanged = rotatePreviewTargetPath !== target.filePath;
  rotatePreviewTargetPath = target.filePath;

  const info = rotateInspections.get(target.filePath);
  box.style.display = "block";

  const cwImg = document.getElementById("rot-thumb-cw") as HTMLImageElement | null;
  const ccwImg = document.getElementById("rot-thumb-ccw") as HTMLImageElement | null;
  if (forceOpen || prevTargetChanged || !cwImg?.src || !ccwImg?.src) {
    if (cwImg) cwImg.src = getRotateThumbUrl(target.filePath, -90);
    if (ccwImg) ccwImg.src = getRotateThumbUrl(target.filePath, 90);
  }

  $("rotate-prev-badge").textContent = info ? info.statusText : "Compare abaixo";
  $("rotate-prev-name").textContent = target.fileName;
  $("rotate-prev-reason").textContent = info
    ? info.reason
    : "Clique na foto acima que está em pé certinha (ou escolha 180° / 0° abaixo).";
}

function renderRotateFilesUi(): void {
  $("rotate-count-badge").textContent = `${rotateQueuedFiles.length} take${rotateQueuedFiles.length === 1 ? "" : "s"}`;
  updateRotateDestinationHint();
  const listEl = $("rotate-files-list");

  if (rotateQueuedFiles.length === 0) {
    updateRotatePreviewBox(false);
    listEl.innerHTML = `
      <div class="empty-box" style="padding:12px 8px;">
        Nenhum take adicionado ainda. Selecione os arquivos da câmera ou uma pasta inteira.
      </div>
    `;
    return;
  }

  const maxVisible = 60;
  const shown = rotateQueuedFiles.slice(0, maxVisible);
  listEl.innerHTML = shown
    .map((f, idx) => {
      const inspected = rotateInspections.get(f.filePath);
      const metaBadge = inspected
        ? `<span style="color:#67e8f9;font-weight:700;">${escapeHtml(inspected.statusText)}</span> • `
        : "";
      return `
      <div class="stem-card checked rot-file-row" data-rotpath="${escapeHtml(f.filePath)}" style="padding:6px 9px;cursor:pointer;">
        <div class="stem-info" style="flex:1;min-width:0;margin-right:6px;">
          <span class="stem-title" style="font-size:11px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(f.fileName)}</span>
          <span class="stem-file">${metaBadge}${formatFileSizeMb(f.sizeBytes)} • ${escapeHtml(f.filePath)}</span>
        </div>
        <div class="tl-mini-btn rot-remove-item" data-rotidx="${idx}" role="button" style="border-color:#881337;background-color:#231018;color:#fda4af;">
          ✕
        </div>
      </div>
    `;
    })
    .join("");

  if (rotateQueuedFiles.length > maxVisible) {
    const more = document.createElement("div");
    more.style.cssText = "font-size:10.5px;color:#94a3b8;text-align:center;padding:4px 0;";
    more.textContent = `+ ${rotateQueuedFiles.length - maxVisible} outro(s) take(s) na fila...`;
    listEl.appendChild(more);
  }

  listEl.querySelectorAll(".rot-file-row").forEach((row) => {
    row.addEventListener("click", (e) => {
      if ((e.target as HTMLElement)?.classList?.contains("rot-remove-item")) return;
      const p = row.getAttribute("data-rotpath");
      if (p) {
        rotatePreviewTargetPath = p;
        updateRotatePreviewBox(true);
      }
    });
  });

  listEl.querySelectorAll(".rot-remove-item").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const idx = Number(btn.getAttribute("data-rotidx") || "-1");
      if (idx >= 0 && idx < rotateQueuedFiles.length) {
        rotateQueuedFiles.splice(idx, 1);
        renderRotateFilesUi();
      }
    });
  });
}

async function runRotateOrientationDetect(): Promise<void> {
  if (isBusy) return;
  if (rotateQueuedFiles.length === 0) {
    logMsg("Adicione pelo menos 1 vídeo/take para identificar a orientação.", "err");
    return;
  }

  try {
    setBtnDisabled("btn-rotate-detect", true);
    const online = await refreshEngineStatus();
    if (!online) throw new Error("Motor local offline.");

    logMsg(`Identificando orientação de ${rotateQueuedFiles.length} take(s)...`, "info");
    const result = await detectRotateOrientationOnEngine(
      rotateQueuedFiles.map((f) => f.filePath)
    );

    rotateInspections.clear();
    for (const item of result.items) {
      rotateInspections.set(item.filePath, item);
    }

    applyRotateAngleUi(result.recommendedAngle);
    rotatePreviewTargetPath = rotateQueuedFiles[0].filePath;
    renderRotateFilesUi();
    updateRotatePreviewBox(true);
    logMsg(result.summary, "ok");
  } catch (err) {
    logMsg(err instanceof Error ? err.message : String(err), "err");
  } finally {
    setBtnDisabled("btn-rotate-detect", false);
  }
}

async function runRotateBatchProcess(skipConfirm = false): Promise<void> {
  if (isBusy) return;
  if (rotateQueuedFiles.length === 0) {
    logMsg("Adicione pelo menos 1 vídeo/take para rotacionar.", "err");
    return;
  }

  if (rotateStorageMode === "replace-same-folder" && !skipConfirm) {
    $("rot-confirm-summary").innerHTML =
      `Você adicionou <b>${rotateQueuedFiles.length} take(s)</b> e escolheu salvar na <b>mesma pasta</b>.<br><br>Deseja excluir os takes originais virados e substituí-los pelos rotacionados sem perda?`;
    $("rot-confirm-folder").textContent = getResolvedRotateFolderPreview();
    $("rotate-confirm-modal").classList.add("open");
    return;
  }

  try {
    isBusy = true;
    setBtnDisabled("btn-rotate-start", true);
    const online = await refreshEngineStatus();
    if (!online) throw new Error("Motor local offline.");

    setRotateProgress(true, 4, "Iniciando rotação sem perda...");
    const jobId = await startRotateBatchOnEngine({
      files: rotateQueuedFiles.map((f) => f.filePath),
      angle: rotateSelectedAngle,
      mode: rotateStorageMode,
      customOutputDir: rotateStorageMode === "second-folder" ? rotateCustomOutDir : undefined,
    });

    let finalJob = await getRotateBatchStatus(jobId);
    while (finalJob.status === "queued" || finalJob.status === "processing") {
      setRotateProgress(true, finalJob.progress, finalJob.stage);
      await new Promise((r) => setTimeout(r, 350));
      finalJob = await getRotateBatchStatus(jobId);
    }

    setRotateProgress(true, finalJob.progress, finalJob.stage);
    if (finalJob.status === "error") {
      throw new Error(finalJob.error || "Falha ao rotacionar takes.");
    }

    const okPaths = finalJob.results.filter((r) => r.ok).map((r) => r.outputPath);
    logMsg(`${okPaths.length} take(s) rotacionado(s) sem perda em: ${finalJob.outputDir}`, "ok");

    let binStatusMsg = "Importação no Premiere desativada (apenas salvo na pasta).";
    if (rotateImportToBin && okPaths.length > 0) {
      const binName = ($("rotate-bin-name") as HTMLInputElement).value.trim() || "DropCut Vertical";
      try {
        const importedCount = await importFilesIntoActiveProjectBin(okPaths, binName);
        binStatusMsg = `${importedCount} take(s) importado(s) na pasta "${binName}" do Projeto no Premiere.`;
        logMsg(binStatusMsg, "ok");
      } catch (binErr) {
        binStatusMsg = `Salvo na pasta, mas o Premiere não importou: ${
          binErr instanceof Error ? binErr.message : String(binErr)
        }`;
        logMsg(binStatusMsg, "err");
      }
    }

    $("rot-done-summary").innerHTML = finalJob.replacedOriginals
      ? `<b>${okPaths.length} take(s)</b> rotacionado(s) 100% sem perda. Os originais virados foram excluídos e substituídos com sucesso.`
      : `<b>${okPaths.length} take(s)</b> rotacionado(s) 100% sem perda! Os originais continuam intactos e os novos estão em pé prontos para uso.`;
    $("rot-done-folder").textContent = finalJob.outputDir;
    $("rot-done-bin").textContent = binStatusMsg;
    $("rotate-done-modal").classList.add("open");
  } catch (err) {
    logMsg(err instanceof Error ? err.message : String(err), "err");
  } finally {
    setBtnDisabled("btn-rotate-start", false);
    isBusy = false;
  }
}

// SFX state
let sfxItems: SfxItem[] = [];
let sfxCustomFolders: string[] = [];
let currentSfxCategory = "Todos";
let currentSfxSubfolder = "Todas";
let customSfxDir: string | undefined = safeReadPref("dropcut.customSfxDir");

// Online library state (SFX / Músicas / Overlays)
let sfxSourceMode: "offline" | "online" = "offline";
let onlineAudioKind: OnlineAudioKind = "sfx";
let onlineAudioCommercialOnly = false;
let onlineAudioItems: OnlineAudioItem[] = [];
let onlineAudioLoading = false;
const onlineDownloadedPaths = new Map<string, string>();
let ovSourceMode: "offline" | "online" = "offline";
let onlineOverlayItems: OnlineOverlayItem[] = [];
let onlineOverlayLoading = false;
let savedPexelsKey = safeReadPref("dropcut.pexelsKey") || "";
let savedPixabayKey = safeReadPref("dropcut.pixabayKey") || "";

interface SfxPlayerTrackEntry {
  id: string;
  title: string;
  sourceLabel: string;
  authorLabel: string;
  licenseLabel: string;
  binName: string;
  offlineItem?: SfxItem;
  onlineItem?: OnlineAudioItem;
}

let sfxPlayerVisible = false;
let sfxAutoNextEnabled = true;
let sfxPlayerQueue: SfxPlayerTrackEntry[] = [];
let sfxPlayerIndex = -1;
let sfxCurrentWaveformPeaks: number[] = [];
let sfxCurrentFormatLabel = "";
let sfxCurrentFileSizeBytes = 0;
let sfxWaveformLoading = false;
let sfxManualStopRequested = false;
let sfxLoadSeqToken = 0;
let sfxRenderLimit = 30;
let lastPremiereCtxKey = "";
let currentPremiereProjectName = "";

// Stems organized sub-tabs & Premiere Bin picker state
let stemsSubTab: "sep" | "player" | "eq" = "sep";
let stemsSourceMode: "bin" | "timeline" | "pc" = "bin";
let stemsBinItems: ProjectBinMediaItem[] = [];
let stemsBinFilter = "Todos";
let selectedBinMediaPath: string | null = null;

// Downloads state
interface DlQueueEntry {
  queueId: string;
  url: string;
  title: string;
  platform: DownloadPlatform;
  format: DownloadFormat;
  isAudio: boolean;
  subFolder: "Áudios" | "Vídeos";
  projectName?: string;
  saveToBin: boolean;
  outputDir?: string;
  status: "queued" | "downloading" | "converting" | "done" | "error";
  progress: number;
  stage: string;
  filePath?: string;
  fileName?: string;
  error?: string;
}

let pendingDownloadPreview: DownloadInspectResult | null = null;
let dlSelectedKind: "audio" | "video" = "audio";
let dlSelectedFormat: DownloadFormat = "audio-wav";
let dlHistoryFilter = "Todos";
let dlShowAllProjects = false;
let dlSaveToPremiereBin = false;
let customDownloadDir: string | undefined = safeReadPref("dropcut.customDownloadDir");
let downloadedItems: DownloadedMediaItem[] = [];
let dlQueue: DlQueueEntry[] = [];
let dlQueueRunning = false;
let isInspectingDownload = false;

// Video Transitions & Overlays state
let trDurationSec = 0.5;
let trPosition: "start" | "end" = "start";
let overlayItems: OverlayItem[] = [];
let overlayCustomFolders: string[] = [];
let currentOverlayCategory = "Todos";
let currentOverlaySubfolder = "Todas";
let customOverlayDir: string | undefined = safeReadPref("dropcut.customOverlayDir");
let overlayRenderLimit = 24;
let activePreviewOverlay: OverlayItem | null = null;
let ovPreviewTimer: number | null = null;

// Batch Vertical / A7 III Rotation state
let rotateQueuedFiles: ScannedRotateVideo[] = [];
let rotateSelectedAngle: RotateAngle = -90;
let rotateStorageMode: RotateStorageMode = "second-folder";
let rotateCustomOutDir: string | undefined = safeReadPref("dropcut.rotateOutDir");
let rotateImportToBin = true;
let rotateInspections = new Map<string, RotateInspectItem>();
let rotatePreviewTargetPath: string | null = null;

// Hybrid XML / Gyroscope / 2-Pass Stabilization state
let stabQueuedFiles: ScannedRotateVideo[] = [];
let stabInspections = new Map<string, StabilizeInspectItem>();
let stabProfile: StabilizeProfile = "handheld";
let stabEngineMode: StabilizeEngineMode = "auto";
let stabStorageMode: StabilizeStorageMode = "second-folder";
let stabImportToBin = true;

function setStabProgress(visible: boolean, pct = 0, stage = ""): void {
  const wrap = $("stab-progress-wrap");
  const fill = $("stab-progress-fill");
  const stageEl = $("stab-progress-stage");
  const pctEl = $("stab-progress-pct");
  wrap.classList.toggle("visible", visible);
  fill.style.width = `${Math.max(0, Math.min(100, pct))}%`;
  stageEl.textContent = stage;
  pctEl.textContent = `${Math.round(pct)}%`;
  setGlobalLoader(visible, stage || "Estabilizando takes...", pct);
}

function renderStabFilesUi(): void {
  $("stab-count-badge").textContent = `${stabQueuedFiles.length} take${stabQueuedFiles.length === 1 ? "" : "s"}`;
  const listEl = $("stab-files-list");
  if (stabQueuedFiles.length === 0) {
    $("stab-inspect-banner").style.display = "none";
    listEl.innerHTML = `
      <div class="empty-box" style="padding:12px 8px;">
        Nenhum take adicionado ainda. Selecione os arquivos da câmera ou a pasta com MP4 + XML.
      </div>
    `;
    return;
  }

  const shown = stabQueuedFiles.slice(0, 60);
  listEl.innerHTML = shown
    .map((f, idx) => {
      const insp = stabInspections.get(f.filePath);
      const badge = insp
        ? `<span style="color:${insp.hasGyroTelemetry ? "#34D399" : "#7DD3FC"};font-weight:700;">${escapeHtml(insp.statusBadge)}</span> • `
        : "";
      return `
      <div class="stem-card checked" style="padding:6px 9px;">
        <div class="stem-info" style="flex:1;min-width:0;margin-right:6px;">
          <span class="stem-title" style="font-size:11px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(f.fileName)}</span>
          <span class="stem-file">${badge}${formatFileSizeMb(f.sizeBytes)} • ${escapeHtml(f.filePath)}</span>
        </div>
        <div class="tl-mini-btn stab-remove-item" data-stabidx="${idx}" role="button" style="border-color:#881337;background-color:#231018;color:#fda4af;">
          ✕
        </div>
      </div>
    `;
    })
    .join("");

  if (stabQueuedFiles.length > 60) {
    const more = document.createElement("div");
    more.style.cssText = "font-size:10.5px;color:#94a3b8;text-align:center;padding:4px 0;";
    more.textContent = `+ ${stabQueuedFiles.length - 60} outro(s) take(s) na fila...`;
    listEl.appendChild(more);
  }

  listEl.querySelectorAll(".stab-remove-item").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const idx = Number(btn.getAttribute("data-stabidx") || "-1");
      if (idx >= 0 && idx < stabQueuedFiles.length) {
        stabQueuedFiles.splice(idx, 1);
        renderStabFilesUi();
      }
    });
  });
}

async function runStabInspect(): Promise<void> {
  if (isBusy) return;
  if (stabQueuedFiles.length === 0) {
    logMsg("Adicione pelo menos 1 vídeo para analisar XML e giroscópio.", "err");
    return;
  }
  try {
    setBtnDisabled("btn-stab-inspect", true);
    const online = await refreshEngineStatus();
    if (!online) throw new Error("Motor local offline.");
    logMsg(`Lendo XML e sensor rtmd de ${stabQueuedFiles.length} take(s)...`, "info");
    const res = await inspectStabilizeBatchOnEngine(stabQueuedFiles.map((f) => f.filePath));
    stabInspections.clear();
    for (const item of res.items) {
      stabInspections.set(item.filePath, item);
    }
    const banner = $("stab-inspect-banner");
    banner.style.display = "block";
    banner.textContent = res.summary;
    renderStabFilesUi();
    logMsg(res.summary, "ok");
  } catch (err) {
    logMsg(err instanceof Error ? err.message : String(err), "err");
  } finally {
    setBtnDisabled("btn-stab-inspect", false);
  }
}

async function runStabBatchProcess(): Promise<void> {
  if (isBusy) return;
  if (stabQueuedFiles.length === 0) {
    logMsg("Adicione pelo menos 1 vídeo/take para estabilizar.", "err");
    return;
  }
  try {
    isBusy = true;
    setBtnDisabled("btn-stab-start", true);
    const online = await refreshEngineStatus();
    if (!online) throw new Error("Motor local offline.");

    setStabProgress(true, 3, "Iniciando estabilização XML / Óptica...");
    const jobId = await startStabilizeBatchOnEngine({
      files: stabQueuedFiles.map((f) => f.filePath),
      profile: stabProfile,
      engineMode: stabEngineMode,
      mode: stabStorageMode,
    });

    let job = await getStabilizeBatchStatus(jobId);
    while (job.status === "queued" || job.status === "processing") {
      setStabProgress(true, job.progress, job.stage);
      await new Promise((r) => setTimeout(r, 450));
      job = await getStabilizeBatchStatus(jobId);
    }
    setStabProgress(true, job.progress, job.stage);
    if (job.status === "error") {
      throw new Error(job.error || "Falha ao estabilizar takes.");
    }

    const okResults = job.results.filter((r) => r.ok);
    const okPaths = okResults.map((r) => r.outputPath);
    const gyroCount = okResults.filter((r) => r.methodUsed === "gyroflow").length;
    let binStatusMsg = "Importação no Premiere desativada.";
    if (stabImportToBin && okPaths.length > 0) {
      const binName = ($("stab-bin-name") as HTMLInputElement).value.trim() || "DropCut Estabilizado";
      try {
        const importedCount = await importFilesIntoActiveProjectBin(okPaths, binName);
        binStatusMsg = `${importedCount} take(s) importado(s) no Bin "${binName}" no Premiere.`;
      } catch (binErr) {
        binStatusMsg = `Salvo na pasta, mas o Premiere não importou: ${
          binErr instanceof Error ? binErr.message : String(binErr)
        }`;
      }
    }

    $("stab-done-summary").innerHTML =
      `<b>${okPaths.length} take(s)</b> estabilizado(s) com sucesso (${gyroCount > 0 ? `${gyroCount} via Giroscópio + ` : ""}${okPaths.length - gyroCount} via Óptico 2-Pass).`;
    $("stab-done-folder").textContent = job.outputDir;
    $("stab-done-bin").textContent = binStatusMsg;
    $("stabilize-done-modal").classList.add("open");
    logMsg(`Estabilização concluída: ${okPaths.length} take(s) em ${job.outputDir}`, "ok");
  } catch (err) {
    logMsg(err instanceof Error ? err.message : String(err), "err");
  } finally {
    setBtnDisabled("btn-stab-start", false);
    isBusy = false;
  }
}

// LUTs & Rec.709 state
let lutItems: LutItem[] = [];
let lutCustomFolders: string[] = [];
let currentLutCategory = "Todos";
let currentLutSubfolder = "Todas";
let customLutDir: string | undefined = safeReadPref("dropcut.customLutDir");
let lutIntensityPct = 100;
let customLutRefFramePath: string | undefined;
let customLutRefLabel = "Padrão Show / Pele";
let lutRenderLimit = 18;
let lutTargetMode: LutTargetMode = "clip";
let lutAdjColorKey: LutLabelColorKey = "magenta";
let lutRecommendedId: string | null = null;

// Video Presets (.prfpset) state
let presetBuiltinItems: PrfpsetSummary[] = [];
let presetCustomItems: PrfpsetSummary[] = [];
let presetPackNames: string[] = [];
let customPrfpsetDir: string | undefined = safeReadPref("dropcut.customPrfpsetDir");
let currentPresetSource: "builtin" | "custom" = "builtin";
let currentPresetCategory = "Todos";
let currentPresetPack = "Todos";
let presetSearchQuery = "";
let presetTargetMode: LutTargetMode = "clip";
let presetAdjColorKey: LutLabelColorKey = "magenta";
let presetRenderLimit = 40;
let presetsLoadedOnce = false;

// Auto Edit IA state
let autoEditSourceMode: "timeline" | "external" = "timeline";
let autoEditExternalFiles: ScannedRotateVideo[] = [];
let autoEditPlacementMode: "after" | "playhead" = "after";
let autoEditAutoRotate = true;
let autoEditAutoSfx = true;
let autoEditIncludeOrigAudio = false;
let autoEditEditMode: AutoEditMode = "highlights";
let autoEditDeleteOriginals = false;
let autoEditGapMode: "auto" | "fixed" = "auto";
let autoEditGapSeconds = 0.28;
let lastAutoEditJob: AutoEditJob | null = null;
let lastAutoEditStartSeconds = 0;
let lastAutoEditVideoTrackIdx = 0;
let selectedAutoEditCutIdx = 0;
let autoEditThumbBust = 0;

// 60 FPS smooth audio needle interpolation state
let playerClockAnchorPerfMs = 0;
let playerClockAnchorPos = 0;
let playerClockAnchorDuration = 0;
let smoothRafId: number | null = null;
let sfxWaveBuiltKey = "";
let sfxWaveBarEls: SVGElement[] = [];
let sfxWaveBarAmps: number[] = [];
let sfxWaveNeedleEl: SVGElement | null = null;
let sfxWaveNeedleHeadEl: SVGElement | null = null;
let lastDisplayedSecondKey = "";

function $(id: string): HTMLElement {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing element #${id}`);
  return el;
}

function setBtnDisabled(id: string, disabled: boolean): void {
  $(id).classList.toggle("disabled", disabled);
}

function formatTime(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(m).padStart(2, "0")}:${String(rem).padStart(2, "0")}`;
}

function logMsg(text: string, level: "info" | "ok" | "err" | "" = ""): void {
  const box = $("log-box");
  const line = document.createElement("div");
  line.className = `log-line ${level}`.trim();
  const time = new Date().toLocaleTimeString("pt-BR", { hour12: false });
  line.textContent = `[${time}] ${text}`;
  box.appendChild(line);
  while (box.children.length > 40) {
    box.firstElementChild?.remove();
  }
  box.scrollTop = box.scrollHeight;

  const toast = document.getElementById("footer-last-log");
  if (toast) {
    toast.textContent = text;
    toast.className = `footer-last-log ${level}`.trim();
  }
  const dot = document.getElementById("footer-log-dot");
  if (dot) {
    dot.className = `footer-dot ${level}`.trim();
  }
}

function setStemsProgress(visible: boolean, pct = 0, stage = ""): void {
  const wrap = $("stems-progress-wrap");
  const fill = $("stems-progress-fill");
  const stageEl = $("stems-progress-stage");
  const pctEl = $("stems-progress-pct");

  wrap.classList.toggle("visible", visible);
  fill.style.width = `${Math.max(0, Math.min(100, pct))}%`;
  stageEl.textContent = stage;
  pctEl.textContent = `${Math.round(pct)}%`;
  setGlobalLoader(visible, stage || "Separando faixas com IA...", pct);
}

const TAB_GROUP_MAP: Record<string, { grpId: string; subId: string }> = {
  "tab-btn-autoedit": { grpId: "nav-grp-edit", subId: "nav-sub-edit" },
  "tab-btn-speedstudio": { grpId: "nav-grp-edit", subId: "nav-sub-edit" },
  "tab-btn-rotate": { grpId: "nav-grp-edit", subId: "nav-sub-edit" },
  "tab-btn-stabilize": { grpId: "nav-grp-edit", subId: "nav-sub-edit" },
  "tab-btn-multicam": { grpId: "nav-grp-edit", subId: "nav-sub-edit" },
  "tab-btn-stems": { grpId: "nav-grp-audio", subId: "nav-sub-audio" },
  "tab-btn-bpm": { grpId: "nav-grp-audio", subId: "nav-sub-audio" },
  "tab-btn-sfx": { grpId: "nav-grp-audio", subId: "nav-sub-audio" },
  "tab-btn-fx": { grpId: "nav-grp-video", subId: "nav-sub-video" },
  "tab-btn-transitions": { grpId: "nav-grp-video", subId: "nav-sub-video" },
  "tab-btn-overlays": { grpId: "nav-grp-video", subId: "nav-sub-video" },
  "tab-btn-presets": { grpId: "nav-grp-video", subId: "nav-sub-video" },
  "tab-btn-luts": { grpId: "nav-grp-video", subId: "nav-sub-video" },
  "tab-btn-downloads": { grpId: "nav-grp-media", subId: "nav-sub-media" },
};

const lastTabByGroup: Record<string, string> = {
  "nav-grp-edit": "tab-btn-autoedit",
  "nav-grp-audio": "tab-btn-stems",
  "nav-grp-video": "tab-btn-fx",
  "nav-grp-media": "tab-btn-downloads",
};

function syncWorkspaceNav(targetBtnId: string): void {
  const meta = TAB_GROUP_MAP[targetBtnId];
  if (!meta) return;
  lastTabByGroup[meta.grpId] = targetBtnId;
  const groups = [
    { grpId: "nav-grp-edit", subId: "nav-sub-edit" },
    { grpId: "nav-grp-audio", subId: "nav-sub-audio" },
    { grpId: "nav-grp-video", subId: "nav-sub-video" },
    { grpId: "nav-grp-media", subId: "nav-sub-media" },
  ];
  for (const g of groups) {
    const grpEl = document.getElementById(g.grpId);
    const subEl = document.getElementById(g.subId);
    if (grpEl) grpEl.classList.toggle("active", g.grpId === meta.grpId);
    if (subEl) subEl.classList.toggle("active", g.subId === meta.subId);
  }
}

function switchTab(targetBtnId: string): void {
  const tabs: Array<{ btnId: string; panelId: string }> = [
    { btnId: "tab-btn-autoedit", panelId: "tab-autoedit" },
    { btnId: "tab-btn-stems", panelId: "tab-stems" },
    { btnId: "tab-btn-bpm", panelId: "tab-bpm" },
    { btnId: "tab-btn-sfx", panelId: "tab-sfx" },
    { btnId: "tab-btn-fx", panelId: "tab-fx" },
    { btnId: "tab-btn-transitions", panelId: "tab-transitions" },
    { btnId: "tab-btn-overlays", panelId: "tab-overlays" },
    { btnId: "tab-btn-presets", panelId: "tab-presets" },
    { btnId: "tab-btn-luts", panelId: "tab-luts" },
    { btnId: "tab-btn-multicam", panelId: "tab-multicam" },
    { btnId: "tab-btn-rotate", panelId: "tab-rotate" },
    { btnId: "tab-btn-stabilize", panelId: "tab-stabilize" },
    { btnId: "tab-btn-downloads", panelId: "tab-downloads" },
    { btnId: "tab-btn-speedstudio", panelId: "tab-speedstudio" },
  ];
  for (const tab of tabs) {
    $(tab.btnId).classList.toggle("active", tab.btnId === targetBtnId);
    $(tab.panelId).classList.toggle("active", tab.btnId === targetBtnId);
  }
  syncWorkspaceNav(targetBtnId);
  if (targetBtnId === "tab-btn-speedstudio") {
    onSpeedStudioTabActivated({ logMsg, setGlobalLoader });
  }
  const isTransitionsOpen = targetBtnId === "tab-btn-transitions";
  $("vfx-panel-transitions").classList.toggle("tr-anim-active", isTransitionsOpen);
  if (targetBtnId !== "tab-btn-overlays") {
    closeOverlayPreview();
  }
  if (targetBtnId === "tab-btn-downloads") {
    void refreshDownloadsList();
  }
  if (targetBtnId === "tab-btn-stems") {
    void refreshStemsBinList();
    if (stemsSubTab === "eq") {
      renderEqGraph();
    }
  }
  if (targetBtnId === "tab-btn-sfx" && sfxItems.length === 0) {
    void refreshSfxList();
  }
  if (targetBtnId === "tab-btn-overlays" && overlayItems.length === 0) {
    void refreshOverlayList();
  }
  if (targetBtnId === "tab-btn-presets" && !presetsLoadedOnce) {
    void refreshPresetsList();
  }
  if (targetBtnId === "tab-btn-luts" && lutItems.length === 0) {
    void refreshLutList();
  }
  updatePlayerUi();
}

function getActiveSession(): StemSession | null {
  return sessions.find((s) => s.id === activeSessionId) ?? sessions[0] ?? null;
}

function computeVolumesForListenMode(session: StemSession, mode: string): Record<string, number> {
  const vols: Record<string, number> = {};
  for (const st of session.outputs) {
    if (mode === "all") vols[st.key] = 1;
    else if (mode === "vocals") vols[st.key] = st.key === "vocals" ? 1 : 0;
    else if (mode === "inst") vols[st.key] = st.key !== "vocals" ? 1 : 0;
    else vols[st.key] = st.key === mode ? 1 : 0;
  }
  return vols;
}

async function loadSessionIntoPlayer(session: StemSession, forceReload = false): Promise<void> {
  if (!forceReload && loadedPlayerSessionId === session.id && playerState.loaded) {
    return;
  }
  const vols = computeVolumesForListenMode(session, listenMode);
  playerState = await playerLoad(
    session.outputs.map((o) => ({
      key: o.key,
      filePath: stemFxOverrides.get(o.key) ?? o.filePath,
      volume: vols[o.key] ?? 1,
    }))
  );
  loadedPlayerSessionId = session.id;
  currentPlayingTitle = session.title;
  currentPlayingSinglePath = null;
  liveAudioSourceMeta = {
    mixPaths: session.outputs.map((o) => o.filePath),
    sourceDesc: session.title,
  };
  await pushLiveEqNow();
  updatePlayerUi();
}

function syncPlayerClockAnchor(forceSnap = false): void {
  const now = performance.now();
  const entry = sfxPlayerIndex >= 0 ? sfxPlayerQueue[sfxPlayerIndex] ?? null : null;
  const dur = playerState.durationSeconds || entry?.onlineItem?.durationSeconds || 0;
  playerClockAnchorDuration = dur;

  if (!playerState.isPlaying || forceSnap) {
    playerClockAnchorPos = playerState.positionSeconds;
    playerClockAnchorPerfMs = now;
    return;
  }

  const predicted = playerClockAnchorPos + (now - playerClockAnchorPerfMs) / 1000;
  const drift = playerState.positionSeconds - predicted;
  // Prevent tiny backward quantized ticks from server polls while preserving manual seek jumps
  if (drift > 0.04 || Math.abs(drift) > 0.28 || predicted <= 0.02) {
    playerClockAnchorPos = playerState.positionSeconds;
    playerClockAnchorPerfMs = now;
  }
}

function stopSmoothPlayerRaf(): void {
  if (smoothRafId !== null) {
    cancelAnimationFrame(smoothRafId);
    smoothRafId = null;
  }
}

function renderLivePlaybackPositions(rawPosSec: number): void {
  const dur = Math.max(0, playerClockAnchorDuration);
  const pos = dur > 0 ? Math.max(0, Math.min(dur, rawPosSec)) : Math.max(0, rawPosSec);
  const pct = dur > 0 ? Math.min(100, (pos / dur) * 100) : 0;

  const seekFill = document.getElementById("player-seek-fill");
  if (seekFill) seekFill.style.width = `${pct}%`;

  const secKey = `${Math.floor(pos)}/${Math.floor(dur)}`;
  if (secKey !== lastDisplayedSecondKey) {
    lastDisplayedSecondKey = secKey;
    const tc = `${formatTime(pos)} / ${formatTime(dur)}`;
    const ptc = document.getElementById("player-timecode");
    if (ptc) ptc.textContent = tc;

    const gat = document.getElementById("global-audio-time");
    if (gat) gat.textContent = tc;

    if (sfxPlayerVisible) {
      const rem = Math.max(0, dur - pos);
      const sfxT = document.getElementById("sfx-pl-time");
      if (sfxT) sfxT.textContent = tc;
      const sfxR = document.getElementById("sfx-pl-rem");
      if (sfxR) sfxR.textContent = `Restante: -${formatTime(rem)}`;
    }
  }

  if (sfxPlayerVisible && !sfxWaveformLoading && sfxWaveBarEls.length > 0) {
    const w = 360;
    const ratio = dur > 0 ? Math.max(0, Math.min(1, pos / dur)) : 0;
    const activeIdx = Math.floor(ratio * sfxWaveBarEls.length);
    const active = playerState.isPlaying || ratio > 0;

    for (let i = 0; i < sfxWaveBarEls.length; i++) {
      let fill = "#283554";
      if (i < activeIdx) {
        fill = sfxWaveBarAmps[i] > 0.72 ? "#c084fc" : "#00e5ff";
      } else if (i === activeIdx && active) {
        fill = "#fde047";
      }
      if (sfxWaveBarEls[i].getAttribute("fill") !== fill) {
        sfxWaveBarEls[i].setAttribute("fill", fill);
      }
    }

    if (sfxWaveNeedleEl && sfxWaveNeedleHeadEl) {
      if (active) {
        const px = Math.max(2, Math.min(w - 2, ratio * w)).toFixed(2);
        sfxWaveNeedleEl.setAttribute("x1", px);
        sfxWaveNeedleEl.setAttribute("x2", px);
        sfxWaveNeedleEl.setAttribute("stroke-opacity", "1");
        sfxWaveNeedleHeadEl.setAttribute("x", (Number(px) - 3).toFixed(2));
        sfxWaveNeedleHeadEl.setAttribute("fill-opacity", "1");
      } else {
        sfxWaveNeedleEl.setAttribute("stroke-opacity", "0");
        sfxWaveNeedleHeadEl.setAttribute("fill-opacity", "0");
      }
    }
  }
}

function ensureSmoothPlayerRaf(): void {
  if (smoothRafId !== null || !playerState.isPlaying) return;
  const tick = () => {
    smoothRafId = null;
    if (!playerState.isPlaying) return;
    const elapsed = (performance.now() - playerClockAnchorPerfMs) / 1000;
    const livePos = playerClockAnchorPos + Math.max(0, elapsed);
    renderLivePlaybackPositions(livePos);
    smoothRafId = requestAnimationFrame(tick);
  };
  smoothRafId = requestAnimationFrame(tick);
}

function updatePlayerUi(forceAnchorSnap = true): void {
  syncPlayerClockAnchor(forceAnchorSnap);

  const iconEl = $("player-play-ico");
  iconEl.innerHTML = playerState.isPlaying
    ? `<rect x="6" y="5" width="4" height="14" rx="1" fill="#ffffff"/><rect x="14" y="5" width="4" height="14" rx="1" fill="#ffffff"/>`
    : `<polygon points="7,4 20,12 7,20" fill="#ffffff"/>`;

  // Sync always-visible global Pause / Stop bar (hidden only when SFX Studio Player is open on SFX tab)
  const gBar = $("global-audio-bar");
  const isSfxTabActive = $("tab-sfx").classList.contains("active");
  const hasActiveAudio =
    playerState.isPlaying ||
    (Boolean(currentPlayingTitle) && playerState.loaded && playerState.durationSeconds > 0);
  const showGlobalBar = hasActiveAudio && !(isSfxTabActive && sfxPlayerVisible);
  gBar.style.display = showGlobalBar ? "flex" : "none";
  if (showGlobalBar) {
    const prefix = playerState.isPlaying ? "Tocando" : "Pausado";
    $("global-audio-title").textContent = `${prefix}: ${currentPlayingTitle || "Áudio"}`;
    $("btn-global-pause").textContent = playerState.isPlaying ? "❚❚ Pausar" : "▶ Retomar";
  }

  renderSfxStudioPlayerUi();
  const displayPos = playerState.isPlaying
    ? playerClockAnchorPos + Math.max(0, (performance.now() - playerClockAnchorPerfMs) / 1000)
    : playerState.positionSeconds;
  renderLivePlaybackPositions(displayPos);

  if (playerState.isPlaying) {
    ensureSmoothPlayerRaf();
  } else {
    stopSmoothPlayerRaf();
  }

  const eqLiveLbl = document.getElementById("btn-eq-live-label");
  if (eqLiveLbl) {
    eqLiveLbl.textContent = playerState.isPlaying
      ? "Pausar Áudio (Ao Vivo)"
      : "Tocar p/ Equalizar ao Vivo";
  }

  $("listen-all").classList.toggle("active", listenMode === "all");
  $("listen-vocals").classList.toggle("active", listenMode === "vocals");
  $("listen-inst").classList.toggle("active", listenMode === "inst");

  const modeLabels: Record<string, string> = {
    all: "Ouvindo: Todas Juntas",
    vocals: "Ouvindo: Só Voz",
    inst: "Ouvindo: Só Instrumental",
    drums: "Solo: Bateria",
    bass: "Solo: Baixo",
    other: "Solo: Instrumentos",
    instrumental: "Solo: Instrumental",
  };
  $("player-mode-label").textContent = modeLabels[listenMode] ?? "Ouvindo";
}

async function applyListenMode(mode: string, startPlayback = false): Promise<void> {
  const session = getActiveSession();
  if (!session) return;
  listenMode = mode;

  try {
    await loadSessionIntoPlayer(session);
    const vols = computeVolumesForListenMode(session, mode);
    playerState = await playerSetVolumes(vols);
    if (startPlayback && !playerState.isPlaying) {
      playerState = await playerPlay();
    }
    updatePlayerUi();
    renderTracksSection();
  } catch (err) {
    logMsg(err instanceof Error ? err.message : String(err), "err");
  }
}

async function playSingleFileViaEngine(
  filePath: string,
  startSeconds = 0,
  displayLabel?: string
): Promise<void> {
  // If user clicks Listen again on the same active single track, toggle Pause/Resume smoothly!
  if (currentPlayingSinglePath === filePath && playerState.loaded && startSeconds === 0) {
    playerState = playerState.isPlaying ? await playerPause() : await playerPlay();
    updatePlayerUi();
    return;
  }

  loadedPlayerSessionId = null;
  currentPlayingSinglePath = filePath;
  currentPlayingTitle = displayLabel || filePath.split(/[/\\]/).pop() || "Áudio";
  if (filePath !== lastProcessedAudioPath) {
    liveAudioSourceMeta = {
      inputPath: filePath,
      sourceDesc: currentPlayingTitle,
    };
  }
  playerState = await playerLoad([{ key: "preview", filePath, volume: 1 }]);
  await pushLiveEqNow();
  playerState = await playerPlay(startSeconds > 0 ? startSeconds : undefined);
  updatePlayerUi();
}

async function sendSpecificStemsToTimeline(
  stemsToSend: StemOutput[],
  labelDesc: string
): Promise<void> {
  const session = getActiveSession();
  if (!session) {
    logMsg("Nenhuma faixa separada selecionada.", "err");
    return;
  }
  if (stemsToSend.length === 0) {
    logMsg("Nenhuma faixa correspondente selecionada.", "err");
    return;
  }

  try {
    const resolved = stemsToSend.map((s) => ({
      ...s,
      filePath: stemFxOverrides.get(s.key) ?? s.filePath,
    }));
    const placed = await placeStemsOnTimeline({
      project: session.timelineClip?.project,
      sequence: session.timelineClip?.sequence,
      startTime: session.timelineClip?.startTime,
      baseAudioTrackIndex:
        session.timelineClip && session.timelineClip.isAudioItem
          ? session.timelineClip.trackIndex
          : 0,
      stems: resolved,
      originalTrackItem: session.timelineClip?.trackItem,
      muteOriginal: Boolean(session.timelineClip) && muteOriginal,
    });

    logMsg(`${labelDesc}: ${placed} faixa(s) colocada(s) na timeline!`, "ok");
  } catch (err) {
    logMsg(err instanceof Error ? err.message : String(err), "err");
  }
}

function renderEqTargetPills(): void {
  const container = $("eq-target-pills");
  const session = getActiveSession();

  const targets: Array<{ id: string; label: string }> = [
    { id: "full", label: "Faixa Completa (Voz + Beat)" },
  ];

  const isFourStems = session && session.outputs.some((st) => st.key === "drums" || st.key === "bass");
  if (isFourStems && session) {
    for (const st of session.outputs) {
      targets.push({
        id: st.key,
        label: st.key === "vocals" ? "Voz" : st.label,
      });
    }
  } else {
    targets.push({ id: "vocals", label: "Voz" });
    targets.push({ id: "instrumental", label: "Beat / Instrumental" });
  }

  if (!targets.some((t) => t.id === selectedEqTarget)) {
    selectedEqTarget = "full";
  }

  container.innerHTML = "";
  for (const t of targets) {
    const pill = document.createElement("div");
    pill.className = `target-pill${selectedEqTarget === t.id ? " active" : ""}`;
    pill.setAttribute("role", "button");
    pill.textContent = t.label;
    pill.addEventListener("click", () => {
      selectedEqTarget = t.id;
      const prof = getTargetProfile(t.id);
      renderEqTargetPills();
      renderEqGraph();
      updateAudioFxActiveUi(prof.preset, prof.presetLabel);
      void pushLiveEqNow();
    });
    container.appendChild(pill);
  }
  updateEqSourceBanner();
}

function hasValidTimelineSelection(): boolean {
  return Boolean(
    lastTimelineSelectionName &&
      lastTimelineSelectionName !== "Nenhum clipe selecionado" &&
      lastTimelineSelectionName !== "Nenhuma sequência aberta" &&
      lastTimelineSelectionName !== "Nenhum projeto aberto" &&
      lastTimelineSelectionName !== "Selecione um clipe na timeline"
  );
}

function getEqTargetFriendlyName(targetId: string): string {
  if (targetId === "full") return "Faixa Completa";
  if (targetId === "vocals") return "Voz";
  if (targetId === "instrumental") return "Beat / Instrumental";
  if (targetId === "drums") return "Bateria";
  if (targetId === "bass") return "Baixo";
  if (targetId === "other") return "Instrumentos";
  return targetId;
}

function updateEqSourceBanner(): void {
  const banner = $("eq-source-banner");
  const session = getActiveSession();
  const hasTimeline = hasValidTimelineSelection();

  banner.classList.remove("ready", "warn");

  if (afxApplyMode === "timeline") {
    if (hasTimeline) {
      banner.classList.add("ready");
      banner.textContent = `Modo Timeline (Editável): aplica no clipe (${lastTimelineSelectionName})`;
    } else {
      banner.classList.add("warn");
      banner.textContent = "Modo Timeline: selecione o clipe de áudio na timeline do Premiere";
    }
    return;
  }

  if (selectedEqTarget === "full") {
    if (hasTimeline) {
      banner.classList.add("ready");
      banner.textContent = `Áudio alvo: Clipe na Timeline (${lastTimelineSelectionName})`;
    } else if (session && !session.timelineClip) {
      banner.classList.add("ready");
      banner.textContent = `Áudio alvo: Arquivo carregado (${session.title})`;
    } else {
      banner.classList.add("warn");
      banner.textContent = "Áudio alvo: Nenhuma música selecionada na timeline";
    }
    return;
  }

  const targetName = getEqTargetFriendlyName(selectedEqTarget);
  if (!session) {
    banner.classList.add("warn");
    banner.textContent = `Separe uma música primeiro para editar ${targetName}`;
  } else if (session.timelineClip && !hasTimeline) {
    banner.classList.add("warn");
    banner.textContent = "Clipe desmarcado/removido da timeline — selecione ou clique em Limpar Tudo";
  } else if (session.timelineClip && hasTimeline && lastTimelineSelectionName !== session.timelineClip.clipName) {
    banner.classList.add("warn");
    banner.textContent = `Clipe mudou (${lastTimelineSelectionName}) — separe-o ou use Faixa Completa`;
  } else {
    banner.classList.add("ready");
    banner.textContent = `Áudio alvo: ${targetName} de "${session.title}"`;
  }
}

/**
 * Renders an interactive graphical frequency-response curve using UXP-safe
 * solid-filled SVG polygons, circles, and grid rects.
 */
const EQ_SVG_W = 340;
const EQ_SVG_H = 152;
const EQ_PAD_X = 24;
const EQ_MID_Y = 76;
const EQ_SPAN_Y = 60; // +/- 12 dB -> y in [16, 136]

function sampleCatmullRom(xs: number[], ys: number[], stepsPerSeg = 8): Array<{ x: number; y: number }> {
  const pts: Array<{ x: number; y: number }> = [];
  const n = xs.length;
  for (let i = 0; i < n - 1; i++) {
    const p0x = xs[Math.max(0, i - 1)];
    const p0y = ys[Math.max(0, i - 1)];
    const p1x = xs[i];
    const p1y = ys[i];
    const p2x = xs[i + 1];
    const p2y = ys[i + 1];
    const p3x = xs[Math.min(n - 1, i + 2)];
    const p3y = ys[Math.min(n - 1, i + 2)];

    for (let s = 0; s < stepsPerSeg; s++) {
      const t = s / stepsPerSeg;
      const t2 = t * t;
      const t3 = t2 * t;
      const x =
        0.5 *
        (2 * p1x +
          (-p0x + p2x) * t +
          (2 * p0x - 5 * p1x + 4 * p2x - p3x) * t2 +
          (-p0x + 3 * p1x - 3 * p2x + p3x) * t3);
      const rawY =
        0.5 *
        (2 * p1y +
          (-p0y + p2y) * t +
          (2 * p0y - 5 * p1y + 4 * p2y - p3y) * t2 +
          (-p0y + 3 * p1y - 3 * p2y + p3y) * t3);
      const y = Math.max(12, Math.min(EQ_SVG_H - 12, rawY));
      pts.push({ x: Number(x.toFixed(1)), y: Number(y.toFixed(1)) });
    }
  }
  pts.push({ x: xs[n - 1], y: ys[n - 1] });
  return pts;
}

function renderEqGraph(): void {
  const wrap = $("eq-svg-wrap");
  const { eq } = getTargetProfile();
  const spanX = EQ_SVG_W - EQ_PAD_X * 2;
  const xs = BAND_KEYS.map((_, idx) => EQ_PAD_X + (idx / (BAND_KEYS.length - 1)) * spanX);
  const ys = BAND_KEYS.map((k) => {
    const db = eq[k];
    return Number((EQ_MID_Y - (db / 12) * EQ_SPAN_Y).toFixed(1));
  });

  for (const k of BAND_KEYS) {
    const db = eq[k];
    const lbl = $(`val-${k}`);
    lbl.textContent = `${db > 0 ? "+" : ""}${db}dB`;
    lbl.style.color = db > 0 ? "#FBBF24" : db < 0 ? "#fb7185" : "#9CA3AF";
  }

  const curvePts = sampleCatmullRom(xs, ys, 8);
  const areaPts = [
    `${curvePts[0].x},${EQ_SVG_H - 6}`,
    ...curvePts.map((p) => `${p.x},${p.y}`),
    `${curvePts[curvePts.length - 1].x},${EQ_SVG_H - 6}`,
  ].join(" ");
  const topPts = curvePts.map((p) => `${p.x},${(p.y - 1.8).toFixed(1)}`);
  const botPts = [...curvePts].reverse().map((p) => `${p.x},${(p.y + 1.8).toFixed(1)}`);
  const ribbonPts = [...topPts, ...botPts].join(" ");

  const vGuidesSvg = xs
    .map((x) => `<rect x="${x - 0.5}" y="12" width="1" height="${EQ_SVG_H - 24}" fill="#171728"/>`)
    .join("");

  const dotsSvg = xs
    .map((x, i) => {
      const db = eq[BAND_KEYS[i]];
      const isDragging = activeDragBandIdx === i;
      const color = db < 0 ? "#fb7185" : "#F59E0B";
      const rOuter = isDragging ? 9.5 : 7.5;
      const rCore = isDragging ? 5.8 : 4.8;
      return `<circle cx="${x}" cy="${ys[i]}" r="${rOuter}" fill="${color}" fill-opacity="${isDragging ? 0.34 : 0.2}"/><circle cx="${x}" cy="${ys[i]}" r="${rCore}" fill="${color}"/><circle cx="${x}" cy="${ys[i]}" r="2" fill="#111215"/>`;
    })
    .join("");

  wrap.innerHTML = `
    <svg viewBox="0 0 ${EQ_SVG_W} ${EQ_SVG_H}" width="100%" height="100%" preserveAspectRatio="none">
      ${vGuidesSvg}
      <rect x="0" y="16" width="${EQ_SVG_W}" height="1" fill="#1C1F26"/>
      <rect x="0" y="46" width="${EQ_SVG_W}" height="1" fill="#191C22"/>
      <rect x="0" y="${EQ_MID_Y}" width="${EQ_SVG_W}" height="1.2" fill="#333846"/>
      <rect x="0" y="106" width="${EQ_SVG_W}" height="1" fill="#191C22"/>
      <rect x="0" y="136" width="${EQ_SVG_W}" height="1" fill="#1C1F26"/>
      <polygon points="${areaPts}" fill="#F59E0B" fill-opacity="0.16"/>
      <polygon points="${ribbonPts}" fill="#F59E0B"/>
      ${dotsSvg}
    </svg>
  `;
}

function renderTracksSection(): void {
  const session = getActiveSession();
  const emptyEl = $("tracks-empty");
  const workEl = $("tracks-workspace");

  renderEqTargetPills();

  if (!session) {
    emptyEl.style.display = "block";
    workEl.style.display = "none";
    $("tracks-source-badge").textContent = "Aguardando separação";
    return;
  }

  emptyEl.style.display = "none";
  workEl.style.display = "flex";
  $("tracks-source-badge").textContent = `${session.outputs.length} faixas (${
    session.timelineClip ? "Timeline" : "Arquivo"
  })`;

  const picker = $("session-picker") as HTMLSelectElement;
  picker.innerHTML = "";
  for (const s of sessions) {
    const opt = document.createElement("option");
    opt.value = s.id;
    opt.textContent = `${s.title} (${s.outputs.length} faixas)`;
    opt.selected = s.id === session.id;
    picker.appendChild(opt);
  }

  const list = $("stems-list");
  list.innerHTML = "";

  for (const stem of session.outputs) {
    const isChecked = session.selectedKeys.has(stem.key);
    const isSoloingThis =
      playerState.isPlaying &&
      (listenMode === stem.key ||
        (listenMode === "vocals" && stem.key === "vocals") ||
        (listenMode === "inst" && stem.key !== "vocals" && session.outputs.length === 2));
    const activePath = stemFxOverrides.get(stem.key) ?? stem.filePath;
    const fileName = activePath.split(/[/\\]/).pop() || activePath;

    const card = document.createElement("div");
    card.className = `stem-card stem-${stem.key}${isChecked ? " checked" : ""}`;

    const left = document.createElement("div");
    left.className = "stem-left";
    left.setAttribute("role", "button");

    const chkBox = document.createElement("div");
    chkBox.className = `stem-check-box${isChecked ? " on" : ""}`;
    chkBox.textContent = isChecked ? "✓" : "";

    left.addEventListener("click", () => {
      const next = !session.selectedKeys.has(stem.key);
      if (next) session.selectedKeys.add(stem.key);
      else session.selectedKeys.delete(stem.key);
      card.classList.toggle("checked", next);
      chkBox.classList.toggle("on", next);
      chkBox.textContent = next ? "✓" : "";
    });

    const info = document.createElement("div");
    info.className = "stem-info";

    const title = document.createElement("div");
    title.className = "stem-title";
    title.textContent = stemFxOverrides.has(stem.key) ? `${stem.label} (FX)` : stem.label;

    const file = document.createElement("div");
    file.className = "stem-file";
    file.textContent = fileName;

    info.appendChild(title);
    info.appendChild(file);
    left.appendChild(chkBox);
    const iconWrap = document.createElement("div");
    iconWrap.innerHTML = getStemIconBadgeHtml(stem.key);
    if (iconWrap.firstElementChild) {
      left.appendChild(iconWrap.firstElementChild);
    }
    left.appendChild(info);

    const playBtn = document.createElement("div");
    playBtn.className = `play-btn${isSoloingThis ? " playing" : ""}`;
    playBtn.setAttribute("role", "button");
    playBtn.textContent = isSoloingThis ? "❚❚ Ouvindo" : "▶ Ouvir";
    playBtn.addEventListener("click", async () => {
      if (isSoloingThis) {
        playerState = await playerPause();
        updatePlayerUi();
        renderTracksSection();
      } else {
        await applyListenMode(stem.key, true);
      }
    });

    const tlBtn = document.createElement("div");
    tlBtn.className = "tl-mini-btn";
    tlBtn.setAttribute("role", "button");
    tlBtn.title = `Colocar apenas ${stem.label} na timeline`;
    tlBtn.textContent = "+ Timeline";
    tlBtn.addEventListener("click", () => {
      void sendSpecificStemsToTimeline([stem], `Faixa "${stem.label}"`);
    });

    card.appendChild(left);
    card.appendChild(playBtn);
    card.appendChild(tlBtn);
    list.appendChild(card);
  }

  updatePlayerUi();
}

async function refreshSfxList(): Promise<void> {
  try {
    const res = await listSfxOnEngine(customSfxDir);
    sfxItems = res.items;
    sfxCustomFolders = res.customFolders;
    if (currentSfxSubfolder !== "Todas" && !sfxCustomFolders.includes(currentSfxSubfolder)) {
      currentSfxSubfolder = "Todas";
    }
    $("sfx-count-badge").textContent = `${sfxItems.length} SFX`;
    renderSfxSubfolders();
    renderSfxList();
  } catch (err) {
    logMsg(err instanceof Error ? err.message : String(err), "err");
  }
}

function renderSfxSubfolders(): void {
  const row = $("sfx-subfolders-row");
  if (sfxCustomFolders.length === 0) {
    row.style.display = "none";
    row.innerHTML = "";
    return;
  }

  row.style.display = "flex";
  row.innerHTML = "";
  const allSubs = ["Todas", ...sfxCustomFolders];
  for (const sub of allSubs) {
    const pill = document.createElement("div");
    pill.className = `sfx-sub-pill${currentSfxSubfolder === sub ? " active" : ""}`;
    pill.setAttribute("role", "button");
    pill.textContent = sub === "Todas" ? "Subpastas: Todas" : sub;
    pill.addEventListener("click", () => {
      currentSfxSubfolder = sub;
      currentSfxCategory = "Minha Pasta";
      document.querySelectorAll(".sfx-cat-pill").forEach((p) => {
        p.classList.toggle("active", p.getAttribute("data-cat") === "Minha Pasta");
      });
      renderSfxSubfolders();
      renderSfxList();
    });
    row.appendChild(pill);
  }
}

function getFilteredOfflineSfx(): SfxItem[] {
  let filtered =
    currentSfxCategory === "Todos"
      ? sfxItems
      : sfxItems.filter((item) => item.category === currentSfxCategory);

  if (currentSfxCategory === "Minha Pasta" && currentSfxSubfolder !== "Todas") {
    filtered = filtered.filter((item) => item.subfolder === currentSfxSubfolder);
  }
  return filtered;
}

function buildOfflineSfxQueue(items: SfxItem[]): SfxPlayerTrackEntry[] {
  return items.map((item) => ({
    id: `off:${item.filePath}`,
    title: item.name,
    sourceLabel: item.subfolder ? `${item.subfolder} • Pasta` : item.category,
    authorLabel: item.subfolder ? "Pasta do Usuário" : "DropCut Pack Offline",
    licenseLabel: "Uso Livre",
    binName: "DropCut SFX",
    offlineItem: item,
  }));
}

function buildOnlineSfxQueue(items: OnlineAudioItem[]): SfxPlayerTrackEntry[] {
  return items.map((item) => ({
    id: `on:${item.url}`,
    title: item.title,
    sourceLabel: item.source,
    authorLabel: item.author ? `por ${item.author}` : item.source,
    licenseLabel: item.commercialSafe ? `${item.license} • Livre` : item.license,
    binName: "DropCut Online",
    onlineItem: item,
  }));
}

function formatByteSize(bytes: number): string {
  if (!bytes || bytes <= 0) return "";
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function renderSfxWaveformSvg(): void {
  const svg = document.getElementById("sfx-wave-svg");
  if (!svg) return;

  const peaks =
    sfxCurrentWaveformPeaks.length > 0
      ? sfxCurrentWaveformPeaks
      : Array.from({ length: 64 }, (_, i) => 0.16 + 0.14 * Math.sin(i * 0.45) ** 2);

  const nextKey = `${sfxLoadSeqToken}:${sfxWaveformLoading ? 1 : 0}:${peaks.length}:${sfxCurrentWaveformPeaks.length}`;
  if (sfxWaveBuiltKey === nextKey && sfxWaveBarEls.length > 0) {
    return;
  }
  sfxWaveBuiltKey = nextKey;

  const w = 360;
  const h = 52;
  const mid = h / 2;
  const count = peaks.length;
  const slotW = w / count;
  const barW = Math.max(2.4, slotW - 1.7);

  let html = `<line x1="0" y1="${mid}" x2="${w}" y2="${mid}" stroke="#1c2c4d" stroke-width="1"/>`;
  const amps: number[] = [];
  for (let i = 0; i < count; i++) {
    const amp = sfxWaveformLoading ? 0.18 + 0.1 * ((i % 4) / 3) : peaks[i];
    amps.push(amp);
    const barH = Math.max(4, amp * (h - 8));
    const x = Number((i * slotW + (slotW - barW) / 2).toFixed(2));
    const y = Number((mid - barH / 2).toFixed(2));
    const fill = sfxWaveformLoading ? "#1b2640" : "#283554";
    html += `<rect class="sfx-wf-bar" x="${x}" y="${y}" width="${barW.toFixed(2)}" height="${barH.toFixed(2)}" rx="1.5" fill="${fill}"/>`;
  }

  html += `<line id="sfx-wave-needle" x1="2" y1="3" x2="2" y2="${h - 3}" stroke="#ffffff" stroke-width="2.6" stroke-opacity="0"/>`;
  html += `<rect id="sfx-wave-needle-head" x="-1" y="1" width="6" height="5" rx="1.5" fill="#fde047" fill-opacity="0"/>`;

  if (sfxWaveformLoading) {
    html += `<text x="180" y="30" text-anchor="middle" fill="#67e8f9" font-size="10" font-weight="700" font-family="Bahnschrift, Segoe UI, sans-serif">Analisando ondas sonoras...</text>`;
  }

  svg.innerHTML = html;
  sfxWaveBarEls = Array.from(svg.querySelectorAll(".sfx-wf-bar")) as unknown as SVGElement[];
  sfxWaveBarAmps = amps;
  sfxWaveNeedleEl = svg.querySelector("#sfx-wave-needle") as unknown as SVGElement | null;
  sfxWaveNeedleHeadEl = svg.querySelector("#sfx-wave-needle-head") as unknown as SVGElement | null;
}

function renderSfxStudioPlayerUi(): void {
  const panelEl = document.getElementById("sfx-studio-player");
  if (!panelEl) return;

  const entry = sfxPlayerIndex >= 0 ? sfxPlayerQueue[sfxPlayerIndex] ?? null : null;
  if (!sfxPlayerVisible || !entry) {
    panelEl.style.display = "none";
    return;
  }

  panelEl.style.display = "flex";
  $("sfx-pl-title").textContent = entry.title;
  $("sfx-pl-qidx").textContent = `${sfxPlayerIndex + 1} / ${sfxPlayerQueue.length}`;
  $("sfx-pl-source").textContent = entry.sourceLabel;
  $("sfx-pl-author").textContent = entry.authorLabel;
  $("sfx-pl-license").textContent = entry.licenseLabel;

  const sizeStr = formatByteSize(sfxCurrentFileSizeBytes);
  const fmtBase = sfxCurrentFormatLabel || (entry.onlineItem ? "MP3" : "WAV");
  $("sfx-pl-format").textContent = sizeStr ? `${fmtBase} • ${sizeStr}` : fmtBase;

  const dot = $("sfx-pl-dot");
  dot.classList.remove("paused", "stopped");
  if (!playerState.isPlaying) {
    dot.classList.add(playerState.positionSeconds > 0 ? "paused" : "stopped");
  }

  $("sfx-pl-play-ico").innerHTML = playerState.isPlaying
    ? `<rect x="6" y="5" width="4" height="14" rx="1" fill="#ffffff"/><rect x="14" y="5" width="4" height="14" rx="1" fill="#ffffff"/>`
    : `<polygon points="7,4 20,12 7,20" fill="#ffffff"/>`;

  $("btn-sfx-pl-autonext").classList.toggle("active", sfxAutoNextEnabled);
  renderSfxWaveformSvg();
}

async function resolveSfxEntryFilePath(entry: SfxPlayerTrackEntry): Promise<string> {
  if (entry.offlineItem) return entry.offlineItem.filePath;
  if (entry.onlineItem) return ensureOnlineAudioDownloaded(entry.onlineItem);
  throw new Error("Faixa inválida no player.");
}

async function playSfxQueueIndex(
  queue: SfxPlayerTrackEntry[],
  index: number
): Promise<void> {
  if (queue.length === 0) return;
  const safeIdx = ((index % queue.length) + queue.length) % queue.length;
  const entry = queue[safeIdx];
  const token = ++sfxLoadSeqToken;

  sfxPlayerQueue = queue;
  sfxPlayerIndex = safeIdx;
  sfxPlayerVisible = true;
  sfxManualStopRequested = false;

  // Check if user clicked the exact same track already loaded -> toggle Play/Pause smoothly
  const existingPath = entry.offlineItem
    ? entry.offlineItem.filePath
    : onlineDownloadedPaths.get(entry.onlineItem?.url || "");
  if (existingPath && currentPlayingSinglePath === existingPath && playerState.loaded) {
    if (playerState.isPlaying) {
      sfxManualStopRequested = true;
      playerState = await playerPause();
    } else {
      playerState = await playerPlay();
    }
    updatePlayerUi();
    renderSfxList();
    if (onlineAudioItems.length > 0) renderOnlineAudioList();
    return;
  }

  sfxWaveformLoading = true;
  sfxCurrentWaveformPeaks = [];
  sfxCurrentFileSizeBytes = 0;
  sfxCurrentFormatLabel = entry.onlineItem ? "MP3" : "WAV";
  renderSfxStudioPlayerUi();
  renderSfxList();
  if (onlineAudioItems.length > 0) renderOnlineAudioList();

  try {
    const localPath = await resolveSfxEntryFilePath(entry);
    if (token !== sfxLoadSeqToken) return;

    await playSingleFileViaEngine(localPath, 0, entry.title);
    if (token !== sfxLoadSeqToken) return;

    renderSfxList();
    if (onlineAudioItems.length > 0) renderOnlineAudioList();

    // Load real PCM waveform peaks immediately in background/parallel without blocking playback
    void getAudioWaveformOnEngine(localPath, 64)
      .then((wf) => {
        if (token !== sfxLoadSeqToken) return;
        sfxCurrentWaveformPeaks = wf.peaks;
        sfxCurrentFileSizeBytes = wf.fileSizeBytes;
        sfxCurrentFormatLabel = wf.formatLabel;
        sfxWaveformLoading = false;
        renderSfxStudioPlayerUi();
      })
      .catch(() => {
        if (token !== sfxLoadSeqToken) return;
        sfxWaveformLoading = false;
        renderSfxStudioPlayerUi();
      });
  } catch (err) {
    if (token === sfxLoadSeqToken) {
      sfxWaveformLoading = false;
      renderSfxStudioPlayerUi();
    }
    throw err;
  }
}

function renderSfxList(): void {
  const list = $("sfx-list");
  const filtered = getFilteredOfflineSfx();

  if (filtered.length === 0) {
    list.innerHTML = `<div class="empty-box">Nenhum SFX nesta categoria.</div>`;
    return;
  }

  const fullQueue = buildOfflineSfxQueue(filtered);
  const slice = filtered.slice(0, sfxRenderLimit);
  list.innerHTML = "";
  for (let i = 0; i < slice.length; i++) {
    const item = slice[i];
    const row = document.createElement("div");
    const isLoadedInPlayer =
      sfxPlayerVisible && sfxPlayerQueue[sfxPlayerIndex]?.id === `off:${item.filePath}`;
    row.className = `stem-card${isLoadedInPlayer ? " checked" : ""}`;
    if (isLoadedInPlayer) row.style.borderColor = "#22d3ee";

    const left = document.createElement("div");
    left.className = "stem-left";
    left.title = "Clique para abrir no Player com ondas sonoras e reproduzir";
    const info = document.createElement("div");
    info.className = "stem-info";
    const t = document.createElement("div");
    t.className = "stem-title";
    t.textContent = item.name;
    const sub = document.createElement("div");
    sub.className = "stem-file";
    sub.textContent = item.subfolder ? `${item.subfolder} • Custom` : `${item.category} • ${item.durationHint}`;
    info.appendChild(t);
    info.appendChild(sub);

    const ico = document.createElement("div");
    const icoType =
      item.category === "Bumbo & Bass" || item.category === "Impactos"
        ? "drums"
        : item.category === "Fogos" || item.category === "Máquina de Fogo"
          ? "bass"
          : item.category === "CO2" || item.category === "Transições"
            ? "vocals"
            : "instrumental";
    ico.innerHTML = getStemIconBadgeHtml(icoType);
    if (ico.firstElementChild) left.appendChild(ico.firstElementChild);
    left.appendChild(info);

    const triggerPlay = async () => {
      try {
        await playSfxQueueIndex(fullQueue, i);
      } catch (err) {
        logMsg(err instanceof Error ? err.message : String(err), "err");
      }
    };

    left.addEventListener("click", () => void triggerPlay());

    const isPlayingSfx =
      playerState.isPlaying && currentPlayingSinglePath === item.filePath;
    const playBtn = document.createElement("div");
    playBtn.className = `play-btn${isPlayingSfx ? " playing" : ""}`;
    playBtn.setAttribute("role", "button");
    playBtn.textContent = isPlayingSfx ? "❚❚ Pausar" : "▶ Ouvir";
    playBtn.addEventListener("click", () => void triggerPlay());

    const addBtn = document.createElement("div");
    addBtn.className = "tl-mini-btn";
    addBtn.setAttribute("role", "button");
    addBtn.textContent = "+ Adicionar à Timeline";
    addBtn.addEventListener("click", async () => {
      try {
        const ok = await placeAudioFileAtPlayhead(item.filePath, "DropCut SFX");
        if (ok) logMsg(`SFX "${item.name}" adicionado à timeline!`, "ok");
      } catch (err) {
        logMsg(err instanceof Error ? err.message : String(err), "err");
      }
    });

    row.appendChild(left);
    row.appendChild(playBtn);
    row.appendChild(addBtn);
    list.appendChild(row);
  }

  if (filtered.length > slice.length) {
    const moreBtn = document.createElement("div");
    moreBtn.className = "btn-secondary";
    moreBtn.setAttribute("role", "button");
    moreBtn.style.marginTop = "4px";
    moreBtn.textContent = `Mostrar mais SFX (${filtered.length - slice.length} restantes)...`;
    moreBtn.addEventListener("click", () => {
      sfxRenderLimit += 30;
      renderSfxList();
    });
    list.appendChild(moreBtn);
  }
}

function formatOnlineDuration(sec: number): string {
  const safe = Math.max(0, Math.round(sec || 0));
  if (safe < 60) return `${safe}s`;
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

async function ensureOnlineAudioDownloaded(item: OnlineAudioItem): Promise<string> {
  const cached = onlineDownloadedPaths.get(item.url);
  if (cached) return cached;
  const dl = await downloadOnlineAssetOnEngine({
    url: item.url,
    title: item.title,
    kind: item.kind,
  });
  onlineDownloadedPaths.set(item.url, dl.filePath);
  return dl.filePath;
}

function renderOnlineAudioList(): void {
  const list = $("on-audio-list");
  if (onlineAudioLoading) {
    list.innerHTML = `<div class="empty-box">Buscando no banco online (${onlineAudioKind === "sfx" ? "Freesound" : "Jamendo"})...</div>`;
    return;
  }

  if (onlineAudioItems.length === 0) {
    list.innerHTML = `<div class="empty-box">Nenhum áudio encontrado. Tente outra busca em inglês (ex: whoosh, impact, riser, cyberpunk).</div>`;
    return;
  }

  const queue = buildOnlineSfxQueue(onlineAudioItems);
  list.innerHTML = "";
  for (let i = 0; i < onlineAudioItems.length; i++) {
    const item = onlineAudioItems[i];
    const row = document.createElement("div");
    const isLoadedInPlayer =
      sfxPlayerVisible && sfxPlayerQueue[sfxPlayerIndex]?.id === `on:${item.url}`;
    row.className = `stem-card${isLoadedInPlayer ? " checked" : ""}`;
    if (isLoadedInPlayer) row.style.borderColor = "#22d3ee";

    const left = document.createElement("div");
    left.className = "stem-left";
    left.title = "Clique para abrir no Player com ondas sonoras e reproduzir";

    const ico = document.createElement("div");
    ico.innerHTML = getStemIconBadgeHtml(item.kind === "sfx" ? "drums" : "instrumental");
    if (ico.firstElementChild) left.appendChild(ico.firstElementChild);

    const info = document.createElement("div");
    info.className = "stem-info";
    const t = document.createElement("div");
    t.className = "stem-title";
    t.textContent = item.title;
    const sub = document.createElement("div");
    sub.className = "stem-file";
    const licText = item.commercialSafe ? `${item.license} • Livre` : item.license;
    sub.textContent = `${item.source} • ${formatOnlineDuration(item.durationSeconds)} • ${item.author} • ${licText}`;
    info.appendChild(t);
    info.appendChild(sub);
    left.appendChild(info);

    const cachedPath = onlineDownloadedPaths.get(item.url);
    const isPlayingItem = Boolean(
      cachedPath && playerState.isPlaying && currentPlayingSinglePath === cachedPath
    );

    const playBtn = document.createElement("div");
    playBtn.className = `play-btn${isPlayingItem ? " playing" : ""}`;
    playBtn.setAttribute("role", "button");
    playBtn.textContent = isPlayingItem ? "❚❚ Pausar" : "▶ Ouvir";

    const triggerOnlinePlay = async () => {
      try {
        if (!onlineDownloadedPaths.has(item.url)) {
          playBtn.textContent = "Baixando...";
        }
        await playSfxQueueIndex(queue, i);
      } catch (err) {
        logMsg(err instanceof Error ? err.message : String(err), "err");
        renderOnlineAudioList();
      }
    };

    left.addEventListener("click", () => void triggerOnlinePlay());
    playBtn.addEventListener("click", () => void triggerOnlinePlay());

    const addBtn = document.createElement("div");
    addBtn.className = "tl-mini-btn";
    addBtn.setAttribute("role", "button");
    addBtn.textContent = "+ Adicionar à Timeline";
    addBtn.addEventListener("click", async () => {
      try {
        addBtn.textContent = "Baixando...";
        const localPath = await ensureOnlineAudioDownloaded(item);
        const ok = await placeAudioFileAtPlayhead(localPath, "DropCut Online");
        if (ok) {
          logMsg(`"${item.title}" baixado e adicionado à timeline!`, "ok");
        }
      } catch (err) {
        logMsg(err instanceof Error ? err.message : String(err), "err");
      } finally {
        addBtn.textContent = "+ Adicionar à Timeline";
      }
    });

    row.appendChild(left);
    row.appendChild(playBtn);
    row.appendChild(addBtn);

    if (item.kind === "music") {
      const stemBtn = document.createElement("div");
      stemBtn.className = "tl-mini-btn";
      stemBtn.setAttribute("role", "button");
      stemBtn.style.borderColor = "#6d28d9";
      stemBtn.style.backgroundColor = "#1f1235";
      stemBtn.style.color = "#e9d5ff";
      stemBtn.textContent = "Voz/Beat";
      stemBtn.addEventListener("click", async () => {
        try {
          stemBtn.textContent = "Baixando...";
          const localPath = await ensureOnlineAudioDownloaded(item);
          switchTab("tab-btn-stems");
          await runSeparationOnLocalFile(localPath);
        } catch (err) {
          logMsg(err instanceof Error ? err.message : String(err), "err");
        } finally {
          stemBtn.textContent = "Voz/Beat";
        }
      });
      row.appendChild(stemBtn);
    }

    list.appendChild(row);
  }
}

async function runOnlineAudioSearch(queryOverride?: string): Promise<void> {
  const inputEl = $("on-audio-query") as HTMLInputElement;
  const raw = typeof queryOverride === "string" ? queryOverride : inputEl.value;
  const query = raw.trim() || (onlineAudioKind === "sfx" ? "whoosh" : "electronic");
  if (typeof queryOverride === "string") {
    inputEl.value = queryOverride;
  }

  onlineAudioLoading = true;
  renderOnlineAudioList();
  setGlobalLoader(true, `Buscando "${query}" na biblioteca online...`);
  try {
    onlineAudioItems = await searchOnlineAudioOnEngine({
      query,
      kind: onlineAudioKind,
      commercialOnly: onlineAudioCommercialOnly,
    });
    logMsg(
      `${onlineAudioItems.length} ${onlineAudioKind === "sfx" ? "SFX" : "música(s)"} online encontrado(s) para "${query}".`,
      onlineAudioItems.length > 0 ? "ok" : "info"
    );
  } catch (err) {
    onlineAudioItems = [];
    logMsg(err instanceof Error ? err.message : String(err), "err");
  } finally {
    setGlobalLoader(false);
    onlineAudioLoading = false;
    renderOnlineAudioList();
  }
}

async function refreshOverlayList(): Promise<void> {
  setGlobalLoader(true, "Carregando catálogo de overlays 1080p...");
  try {
    const res = await listOverlaysOnEngine(customOverlayDir);
    overlayItems = res.items;
    overlayCustomFolders = res.customFolders;
    if (
      currentOverlaySubfolder !== "Todas" &&
      !overlayCustomFolders.includes(currentOverlaySubfolder)
    ) {
      currentOverlaySubfolder = "Todas";
    }
    renderOverlaySubfolders();
    renderOverlayList();
  } catch (err) {
    logMsg(err instanceof Error ? err.message : String(err), "err");
  } finally {
    setGlobalLoader(false);
  }
}

function updateLutRefThumbUi(): void {
  const img = document.getElementById("lut-ref-preview-img") as HTMLImageElement | null;
  if (img) {
    img.src = getLutRefThumbUrl(customLutRefFramePath);
  }
  $("lut-ref-label").textContent = customLutRefLabel;
  updateCustomFolderClearButtons();
}

async function refreshLutList(): Promise<void> {
  try {
    const res = await listLutsOnEngine(customLutDir);
    lutItems = res.items;
    lutCustomFolders = res.customFolders;
    if (currentLutSubfolder !== "Todas" && !lutCustomFolders.includes(currentLutSubfolder)) {
      currentLutSubfolder = "Todas";
    }
    updateLutRefThumbUi();
    renderLutSubfolders();
    renderLutGrid();
  } catch (err) {
    logMsg(err instanceof Error ? err.message : String(err), "err");
  }
}

function renderLutSubfolders(): void {
  const row = $("lut-subfolders-row");
  if (lutCustomFolders.length === 0) {
    row.style.display = "none";
    row.innerHTML = "";
    return;
  }
  row.style.display = "flex";
  row.innerHTML = "";
  for (const sub of ["Todas", ...lutCustomFolders]) {
    const pill = document.createElement("div");
    pill.className = `ov-sub-pill${currentLutSubfolder === sub ? " active" : ""}`;
    pill.setAttribute("role", "button");
    pill.textContent = sub === "Todas" ? "Subpastas: Todas" : sub;
    pill.addEventListener("click", () => {
      currentLutSubfolder = sub;
      currentLutCategory = "Minha Pasta";
      lutRenderLimit = 18;
      document.querySelectorAll(".lut-cat-pill").forEach((p) => {
        p.classList.toggle("active", p.getAttribute("data-lutcat") === "Minha Pasta");
      });
      renderLutSubfolders();
      renderLutGrid();
    });
    row.appendChild(pill);
  }
}

function renderLutGrid(): void {
  const grid = $("lut-grid");
  const filtered = lutItems.filter((item) => {
    if (currentLutCategory !== "Todos" && item.category !== currentLutCategory) {
      return false;
    }
    if (
      currentLutCategory === "Minha Pasta" &&
      currentLutSubfolder !== "Todas" &&
      item.subfolder !== currentLutSubfolder
    ) {
      return false;
    }
    return true;
  });

  $("lut-count-badge").textContent = `${filtered.length} LUT${filtered.length === 1 ? "" : "s"}`;

  if (filtered.length === 0) {
    grid.innerHTML = `
      <div class="empty-box" style="width:100%;">
        ${
          currentLutCategory === "Minha Pasta"
            ? 'Nenhuma LUT (.cube) carregada nesta pasta. Clique em "Carregar Pasta de .cube..." acima.'
            : "Nenhuma LUT encontrada nesta categoria."
        }
      </div>
    `;
    return;
  }

  grid.innerHTML = "";
  const sorted = [...filtered].sort((a, b) => {
    if (a.id === lutRecommendedId && b.id !== lutRecommendedId) return -1;
    if (b.id === lutRecommendedId && a.id !== lutRecommendedId) return 1;
    return 0;
  });
  const visible = sorted.slice(0, lutRenderLimit);
  for (const lut of visible) {
    const isRec = lut.id === lutRecommendedId;
    const card = document.createElement("div");
    card.className = "lut-card";
    if (isRec) {
      card.style.borderColor = "#22d3ee";
      card.style.backgroundColor = "#0e2431";
    }
    card.setAttribute("role", "button");
    card.title = `Clique para aplicar "${lut.name}" no clipe selecionado`;

    const img = document.createElement("img");
    img.className = "lut-thumb-img";
    img.src = getLutThumbUrl(lut, customLutRefFramePath);
    img.alt = lut.name;
    card.appendChild(img);

    const head = document.createElement("div");
    head.style.cssText =
      "display:flex;align-items:center;justify-content:space-between;margin-bottom:2px;";

    const tag = document.createElement("span");
    tag.className = `badge${isRec ? "" : lut.isCreative ? " violet" : lut.isBuiltin ? "" : " amber"}`;
    tag.style.cssText = "font-size:8.5px;padding:1px 6px;";
    tag.textContent = isRec ? "RECOMENDADO" : lut.cameraTag;
    head.appendChild(tag);

    const applyMini = document.createElement("span");
    applyMini.style.cssText = "font-size:9.5px;color:#22d3ee;font-weight:700;";
    applyMini.textContent = lutTargetMode === "adjustment" ? "+ Camada" : "+ Aplicar";
    head.appendChild(applyMini);
    card.appendChild(head);

    const title = document.createElement("div");
    title.style.cssText =
      "font-weight:700;font-size:11px;color:#f8fafc;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;";
    title.textContent = lut.name;
    card.appendChild(title);

    const sub = document.createElement("div");
    sub.style.cssText =
      "color:#94a3b8;font-size:9.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;margin-top:1px;";
    sub.textContent = lut.subtitle;
    card.appendChild(sub);

    card.addEventListener("click", () => {
      void applyChosenLutToTimeline(lut);
    });

    grid.appendChild(card);
  }

  if (sorted.length > lutRenderLimit) {
    const moreBtn = document.createElement("div");
    moreBtn.className = "btn-secondary";
    moreBtn.setAttribute("role", "button");
    moreBtn.style.cssText = "width:100%;margin-top:2px;margin-bottom:4px;";
    moreBtn.textContent = `Carregar mais LUTs (${sorted.length - lutRenderLimit} restantes)...`;
    moreBtn.addEventListener("click", () => {
      lutRenderLimit += 18;
      renderLutGrid();
    });
    grid.appendChild(moreBtn);
  }
}

async function applyChosenLutToTimeline(lut: LutItem): Promise<void> {
  try {
    const res = await applyLutToTimelineClips({
      lutId: lut.id,
      cubePath: lut.filePath,
      lutName: lut.name,
      isCreative: lut.isCreative,
      intensityPct: lutIntensityPct,
      targetMode: lutTargetMode,
      labelColorKey: lutAdjColorKey,
    });
    const whereText = res.usedAdjustmentLayer
      ? `em Camada de Ajuste (${lutAdjColorKey}) acima de ${res.clipsAffected} clipe(s)`
      : `em ${res.clipsAffected} clipe(s)`;

    const detailMsg = `<b>${escapeHtml(lut.name)}</b> foi aplicada via Lumetri Color ${escapeHtml(whereText)} com <b>${res.appliedParamsCount}</b> ajuste(s) de cor e contraste.`;
    $("lut-applied-body").innerHTML = detailMsg;
    $("lut-applied-modal").classList.add("open");
    logMsg(`LUT "${lut.name}" aplicada via Lumetri ${whereText}!`, "ok");
  } catch (err) {
    logMsg(err instanceof Error ? err.message : String(err), "err");
  }
}

function renderPresetPackPills(): void {
  const row = $("preset-pack-pills");
  if (currentPresetSource !== "custom" || presetPackNames.length === 0) {
    row.style.display = "none";
    row.innerHTML = "";
    return;
  }
  row.style.display = "flex";
  row.innerHTML = "";

  const allPacks = ["Todos", ...presetPackNames];
  for (const packName of allPacks) {
    const pill = document.createElement("div");
    pill.className = `sfx-cat-pill${currentPresetPack === packName ? " active" : ""}`;
    pill.setAttribute("role", "button");
    pill.textContent = packName;
    pill.addEventListener("click", () => {
      currentPresetPack = packName;
      presetRenderLimit = 40;
      renderPresetPackPills();
      renderPresetsList();
    });
    row.appendChild(pill);
  }
}

function renderPresetsList(): void {
  const box = $("presets-list");
  const hint = $("presets-count-hint");
  const sourceList = currentPresetSource === "custom" ? presetCustomItems : presetBuiltinItems;
  const q = presetSearchQuery.trim().toLowerCase();

  const filtered = sourceList.filter((item) => {
    if (currentPresetCategory !== "Todos" && item.category !== currentPresetCategory) {
      return false;
    }
    if (
      currentPresetSource === "custom" &&
      currentPresetPack !== "Todos" &&
      item.packName !== currentPresetPack
    ) {
      return false;
    }
    if (q) {
      const hay = `${item.name} ${item.packName} ${item.category} ${item.componentCount}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const sourceLabel =
    currentPresetSource === "custom" ? "Meus Packs (.prfpset)" : "Pack DropCut Pro";
  hint.textContent = `${filtered.length} preset(s) em ${sourceLabel}`;

  if (filtered.length === 0) {
    const emptyMsg =
      currentPresetSource === "custom" && !customPrfpsetDir
        ? 'Nenhuma pasta selecionada. Clique em "Carregar Pasta de .prfpset..." acima e escolha sua pasta de packs.'
        : "Nenhum preset encontrado para este filtro.";
    box.innerHTML = `<div class="empty-box">${escapeHtml(emptyMsg)}</div>`;
    return;
  }

  box.innerHTML = "";
  const visible = filtered.slice(0, presetRenderLimit);
  for (const item of visible) {
    const row = document.createElement("div");
    row.className = "stem-row";
    row.style.cursor = "pointer";
    row.title = `Clique para aplicar "${item.name}" (${item.packName})`;

    const info = document.createElement("div");
    info.className = "stem-info";

    const title = document.createElement("div");
    title.className = "stem-title";
    title.textContent = item.name;
    info.appendChild(title);

    const sub = document.createElement("div");
    sub.className = "stem-file";
    const fxNote = item.effectsSummary ? ` • ${item.effectsSummary}` : "";
    sub.textContent = `${item.packName} • ${item.category} • ${item.componentCount} FX${fxNote}`;
    info.appendChild(sub);

    const btn = document.createElement("div");
    btn.className = "tl-mini-btn";
    btn.setAttribute("role", "button");
    btn.textContent = presetTargetMode === "adjustment" ? "+ Camada" : "+ Aplicar";

    const triggerApply = (ev?: Event) => {
      if (ev) ev.stopPropagation();
      void applyChosenPresetToTimeline(item);
    };
    row.addEventListener("click", triggerApply);
    btn.addEventListener("click", triggerApply);

    row.appendChild(info);
    row.appendChild(btn);
    box.appendChild(row);
  }

  if (filtered.length > presetRenderLimit) {
    const moreBtn = document.createElement("div");
    moreBtn.className = "btn-secondary";
    moreBtn.setAttribute("role", "button");
    moreBtn.style.cssText = "width:100%;margin-top:4px;margin-bottom:0;";
    moreBtn.textContent = `Carregar mais presets (${filtered.length - presetRenderLimit} restantes)...`;
    moreBtn.addEventListener("click", () => {
      presetRenderLimit += 40;
      renderPresetsList();
    });
    box.appendChild(moreBtn);
  }
}

async function refreshPresetsList(): Promise<void> {
  setGlobalLoader(true, "Carregando biblioteca de presets .prfpset...");
  try {
    const online = await refreshEngineStatus();
    if (!online) {
      $("presets-count-hint").textContent = "Motor local offline";
      $("presets-list").innerHTML =
        '<div class="empty-box">Ligue o motor local para carregar presets .prfpset.</div>';
      return;
    }
    const res = await listPresetsOnEngine(customPrfpsetDir);
    presetBuiltinItems = res.builtin;
    presetCustomItems = res.custom;
    presetPackNames = res.packs;
    presetsLoadedOnce = true;

    const builtinBtn = document.getElementById("preset-src-builtin");
    if (builtinBtn) builtinBtn.textContent = `Pack DropCut Pro (${presetBuiltinItems.length})`;
    const customBtn = document.getElementById("preset-src-custom");
    if (customBtn) {
      customBtn.textContent =
        presetCustomItems.length > 0
          ? `Meus Packs (${presetCustomItems.length})`
          : "Meus Packs (.prfpset)";
    }

    renderPresetPackPills();
    renderPresetsList();
  } catch (err) {
    logMsg(err instanceof Error ? err.message : String(err), "err");
  } finally {
    setGlobalLoader(false);
  }
}

async function applyChosenPresetToTimeline(summary: PrfpsetSummary): Promise<void> {
  if (isBusy) return;
  isBusy = true;
  try {
    const online = await refreshEngineStatus();
    if (!online) throw new Error("Motor local offline.");
    logMsg(`Carregando preset "${summary.name}"...`, "info");
    const detail = await getPresetDetailOnEngine(summary.id, customPrfpsetDir);
    const res = await applyParsedPresetToTimeline({
      preset: detail,
      targetMode: presetTargetMode,
      labelColorKey: presetAdjColorKey,
    });
    const whereText = res.usedAdjustmentLayer
      ? `em Camada de Ajuste (${presetAdjColorKey})`
      : `em ${res.clipsAffected} clipe(s)`;
    const skipNote =
      res.skippedMatchNames.length > 0
        ? ` (${res.skippedMatchNames.length} efeito(s) não nativo(s) ignorado(s))`
        : "";
    logMsg(
      `Preset "${summary.name}" aplicado ${whereText}: ${res.appliedComponents} efeito(s)${skipNote}.`,
      "ok"
    );
  } catch (err) {
    logMsg(err instanceof Error ? err.message : String(err), "err");
  } finally {
    isBusy = false;
  }
}

function selectLutCategoryAndRecommendation(cat: string, lutId: string | null): void {
  currentLutCategory = cat;
  currentLutSubfolder = "Todas";
  lutRenderLimit = 18;
  lutRecommendedId = lutId;
  document.querySelectorAll(".lut-cat-pill").forEach((p) => {
    p.classList.toggle("active", p.getAttribute("data-lutcat") === cat);
  });
  renderLutSubfolders();
  renderLutGrid();
}

async function runDetectClipLutProfile(): Promise<void> {
  setGlobalLoader(true, "Analisando perfil LOG / Cor do clipe...");
  try {
    setBtnDisabled("btn-lut-detect-profile", true);
    const online = await refreshEngineStatus();
    if (!online) throw new Error("Motor local offline.");

    const clip = await getSelectedVideoClipFrameInfo();
    logMsg(`Analisando metadados e imagem de "${clip.clipName}"...`, "info");

    const [det, refPath] = await Promise.all([
      detectLutProfileOnEngine(clip.mediaPath, clip.timeSeconds),
      extractLutReferenceFrameOnEngine(clip.mediaPath, clip.timeSeconds),
    ]);

    customLutRefFramePath = refPath;
    customLutRefLabel = `Clipe: ${clip.clipName}`;
    updateLutRefThumbUi();

    const banner = $("lut-detect-banner");
    banner.style.display = "block";
    banner.className = `source-banner ${det.status === "detected" ? "ready" : "warn"}`;
    banner.textContent = `${det.profileLabel} — ${det.details}`;

    if (det.status === "detected") {
      selectLutCategoryAndRecommendation(det.recommendedCategory, det.recommendedLutId);
      const recLut = lutItems.find((x) => x.id === det.recommendedLutId);
      $("lut-det-modal-title").textContent = det.isLog
        ? "Perfil LOG Identificado!"
        : "Perfil Normal Identificado!";
      $("lut-det-modal-body").innerHTML = `<b>${escapeHtml(det.profileLabel)}</b><br>${escapeHtml(det.details)}`;
      const beforeImg = document.getElementById("lut-det-before-img") as HTMLImageElement | null;
      const afterImg = document.getElementById("lut-det-after-img") as HTMLImageElement | null;
      if (beforeImg) beforeImg.src = getLutRefThumbUrl(customLutRefFramePath);
      if (afterImg && recLut) afterImg.src = getLutThumbUrl(recLut, customLutRefFramePath);
      $("lut-det-rec-name").textContent = recLut ? recLut.name : det.profileLabel;
      $("lut-detect-result-modal").classList.add("open");
      logMsg(`Perfil identificado: ${det.profileLabel}`, "ok");
    } else {
      // Ambiguous metadata -> open automatic manual selection popup as requested!
      renderLutGrid();
      $("lut-manual-pick-msg").textContent = det.details;
      $("lut-manual-pick-modal").classList.add("open");
      logMsg("Perfil não confirmado automaticamente — escolha na janela.", "info");
    }
  } catch (err) {
    logMsg(err instanceof Error ? err.message : String(err), "err");
  } finally {
    setGlobalLoader(false);
    setBtnDisabled("btn-lut-detect-profile", false);
  }
}

function renderOverlaySubfolders(): void {
  const row = $("overlay-subfolders-row");
  if (overlayCustomFolders.length === 0) {
    row.style.display = "none";
    row.innerHTML = "";
    return;
  }

  row.style.display = "flex";
  row.innerHTML = "";
  for (const sub of ["Todas", ...overlayCustomFolders]) {
    const pill = document.createElement("div");
    pill.className = `ov-sub-pill${currentOverlaySubfolder === sub ? " active" : ""}`;
    pill.setAttribute("role", "button");
    pill.textContent = sub === "Todas" ? "Subpastas: Todas" : sub;
    pill.addEventListener("click", () => {
      currentOverlaySubfolder = sub;
      currentOverlayCategory = "Minha Pasta";
      document.querySelectorAll(".ov-cat-pill").forEach((p) => {
        p.classList.toggle("active", p.getAttribute("data-ovcat") === "Minha Pasta");
      });
      renderOverlaySubfolders();
      renderOverlayList();
    });
    row.appendChild(pill);
  }
}

function closeOverlayPreview(): void {
  if (ovPreviewTimer !== null) {
    window.clearInterval(ovPreviewTimer);
    ovPreviewTimer = null;
  }
  activePreviewOverlay = null;
  $("overlay-preview-stage").style.display = "none";
}

async function openOverlayPreview(ov: OverlayItem): Promise<void> {
  closeOverlayPreview();
  activePreviewOverlay = ov;
  const stage = $("overlay-preview-stage");
  const img = $("ov-stage-img") as HTMLImageElement;
  $("ov-stage-title").textContent = `Carregando prévia: ${ov.name}...`;
  stage.style.display = "flex";

  try {
    const frames = await getOverlayPreviewFramesOnEngine(
      ov.id,
      ov.category === "Minha Pasta" ? ov.filePath : undefined
    );
    if (activePreviewOverlay?.id !== ov.id) return;
    if (frames.length === 0) {
      $("ov-stage-title").textContent = `Sem prévia visual (${ov.name})`;
      return;
    }

    $("ov-stage-title").textContent = `Prévia: ${ov.name}`;
    let fIdx = 0;
    img.src = frames[0];
    if (frames.length > 1) {
      ovPreviewTimer = window.setInterval(() => {
        fIdx = (fIdx + 1) % frames.length;
        img.src = frames[fIdx];
      }, 320);
    }
  } catch (err) {
    $("ov-stage-title").textContent = `Erro na prévia: ${ov.name}`;
    logMsg(err instanceof Error ? err.message : String(err), "err");
  }
}

function renderOverlayList(): void {
  const list = $("overlay-list");
  let filtered =
    currentOverlayCategory === "Todos"
      ? overlayItems
      : overlayItems.filter((item) => item.category === currentOverlayCategory);

  if (currentOverlayCategory === "Minha Pasta" && currentOverlaySubfolder !== "Todas") {
    filtered = filtered.filter((item) => item.subfolder === currentOverlaySubfolder);
  }

  if (filtered.length === 0) {
    list.innerHTML = `<div class="empty-box">Nenhum overlay nesta categoria.</div>`;
    return;
  }

  const slice = filtered.slice(0, overlayRenderLimit);
  list.innerHTML = "";
  for (const ov of slice) {
    const row = document.createElement("div");
    row.className = "stem-card";

    const left = document.createElement("div");
    left.className = "stem-left";
    left.style.cursor = "pointer";
    left.addEventListener("click", () => void openOverlayPreview(ov));

    const swatch = document.createElement("div");
    swatch.className = "tr-preview-box";
    swatch.style.width = "52px";
    swatch.style.height = "32px";
    swatch.style.backgroundColor = "#090910";

    const thumbUrl = getOverlayThumbUrl(
      ov.id,
      ov.category === "Minha Pasta" ? ov.filePath : undefined
    );
    swatch.innerHTML = `
      <div style="position:absolute;left:0;top:0;width:100%;height:100%;background-color:${ov.previewColorB};opacity:0.25;"></div>
      <img src="${thumbUrl}" loading="lazy" alt="" style="position:relative;width:100%;height:100%;object-fit:cover;display:block;" />
    `;

    const info = document.createElement("div");
    info.className = "stem-info";
    info.innerHTML = `
      <div class="stem-title">${ov.name}</div>
      <div class="stem-file">${ov.desc}</div>
    `;

    left.appendChild(swatch);
    left.appendChild(info);

    const previewBtn = document.createElement("div");
    previewBtn.className = "play-btn";
    previewBtn.setAttribute("role", "button");
    previewBtn.textContent = "👁 Prévia";
    previewBtn.addEventListener("click", () => void openOverlayPreview(ov));

    const addBtn = document.createElement("div");
    addBtn.className = "tl-mini-btn";
    addBtn.setAttribute("role", "button");
    addBtn.textContent = "+ Inserir V2";
    addBtn.addEventListener("click", async () => {
      if (isBusy) return;
      isBusy = true;
      addBtn.textContent = "Gerando...";
      try {
        const preparedPath = await prepareOverlayOnEngine(
          ov.id,
          ov.category === "Minha Pasta" ? ov.filePath : undefined
        );
        const ok = await placeOverlayAtPlayhead(preparedPath);
        if (ok) {
          logMsg(
            `Overlay "${ov.name}" inserido em V2! Dica: use Mesclagem "${ov.recommendedBlend === "overlay" ? "Sobrepor" : "Divisão (Screen)"}" na Opacidade.`,
            "ok"
          );
        }
      } catch (err) {
        logMsg(err instanceof Error ? err.message : String(err), "err");
      } finally {
        addBtn.textContent = "+ Inserir V2";
        isBusy = false;
      }
    });

    row.appendChild(left);
    row.appendChild(previewBtn);
    row.appendChild(addBtn);
    list.appendChild(row);
  }

  if (filtered.length > slice.length) {
    const moreBtn = document.createElement("div");
    moreBtn.className = "btn-secondary";
    moreBtn.setAttribute("role", "button");
    moreBtn.style.marginTop = "4px";
    moreBtn.textContent = `Mostrar mais (${filtered.length - slice.length} restantes)...`;
    moreBtn.addEventListener("click", () => {
      overlayRenderLimit += 24;
      renderOverlayList();
    });
    list.appendChild(moreBtn);
  }
}

function renderOnlineOverlaysList(): void {
  const list = $("on-ov-list");
  if (onlineOverlayLoading) {
    list.innerHTML = `<div class="empty-box">Buscando overlays e vídeos online...</div>`;
    return;
  }

  if (onlineOverlayItems.length === 0) {
    list.innerHTML = `<div class="empty-box">Nenhum overlay encontrado. Tente buscar em inglês (ex: light leak, glitch, fireworks, smoke).</div>`;
    return;
  }

  list.innerHTML = "";
  for (const item of onlineOverlayItems) {
    const row = document.createElement("div");
    row.className = "stem-card";

    const left = document.createElement("div");
    left.className = "stem-left";

    const thumb = document.createElement("div");
    thumb.className = "tr-preview-box";
    thumb.style.width = "54px";
    thumb.style.height = "34px";
    thumb.style.backgroundColor = "#090910";
    if (item.thumbnailUrl) {
      thumb.innerHTML = `<img src="${escapeHtml(item.thumbnailUrl)}" loading="lazy" alt="" style="width:100%;height:100%;object-fit:cover;display:block;" />`;
    } else {
      thumb.innerHTML = `<div style="width:100%;height:100%;display:flex;align-items:center;justify-content:center;font-size:9px;color:#64748b;">MP4</div>`;
    }

    const info = document.createElement("div");
    info.className = "stem-info";
    const dims = item.width > 0 && item.height > 0 ? `${item.width}x${item.height} • ` : "";
    info.innerHTML = `
      <div class="stem-title">${escapeHtml(item.title)}</div>
      <div class="stem-file">${escapeHtml(item.source)} • ${dims}${formatOnlineDuration(item.durationSeconds)} • ${escapeHtml(item.license)}</div>
    `;

    left.appendChild(thumb);
    left.appendChild(info);

    const addBtn = document.createElement("div");
    addBtn.className = "tl-mini-btn";
    addBtn.setAttribute("role", "button");
    addBtn.textContent = "⬇ Inserir V2";
    addBtn.addEventListener("click", async () => {
      if (isBusy) return;
      isBusy = true;
      addBtn.textContent = "Baixando...";
      try {
        let localPath = onlineDownloadedPaths.get(item.downloadUrl);
        if (!localPath) {
          const dl = await downloadOnlineAssetOnEngine({
            url: item.downloadUrl,
            title: item.title,
            kind: "overlay",
          });
          localPath = dl.filePath;
          onlineDownloadedPaths.set(item.downloadUrl, localPath);
        }
        const ok = await placeOverlayAtPlayhead(localPath);
        if (ok) {
          logMsg(
            `Overlay online "${item.title}" baixado e inserido em V2! Dica: use Mesclagem "Divisão (Screen)" na Opacidade.`,
            "ok"
          );
        }
      } catch (err) {
        logMsg(err instanceof Error ? err.message : String(err), "err");
      } finally {
        addBtn.textContent = "⬇ Inserir V2";
        isBusy = false;
      }
    });

    row.appendChild(left);
    row.appendChild(addBtn);
    list.appendChild(row);
  }
}

async function runOnlineOverlaysSearch(queryOverride?: string): Promise<void> {
  const inputEl = $("on-ov-query") as HTMLInputElement;
  const noteEl = $("on-ov-note");
  const raw = typeof queryOverride === "string" ? queryOverride : inputEl.value;
  const query = raw.trim() || "light leak";
  if (typeof queryOverride === "string") {
    inputEl.value = queryOverride;
  }

  onlineOverlayLoading = true;
  renderOnlineOverlaysList();
  try {
    const res = await searchOnlineOverlaysOnEngine({
      query,
      pexelsKey: savedPexelsKey || undefined,
      pixabayKey: savedPixabayKey || undefined,
    });
    onlineOverlayItems = res.items;
    if (res.notes.length > 0) {
      noteEl.style.display = "block";
      noteEl.textContent = res.notes.join(" | ");
    } else {
      noteEl.style.display = "none";
      noteEl.textContent = "";
    }
    logMsg(
      `${onlineOverlayItems.length} overlay(s) online encontrado(s) para "${query}".`,
      onlineOverlayItems.length > 0 ? "ok" : "info"
    );
  } catch (err) {
    onlineOverlayItems = [];
    noteEl.style.display = "none";
    logMsg(err instanceof Error ? err.message : String(err), "err");
  } finally {
    onlineOverlayLoading = false;
    renderOnlineOverlaysList();
  }
}

function updateAudioFxActiveUi(preset: AudioFxPresetId | null, label: string | null): void {
  const badge = $("eq-active-badge");
  badge.textContent = label ? label.toUpperCase() : "SEM FX";
  document.querySelectorAll(".afx-preset").forEach((el) => {
    const id = el.getAttribute("data-afx");
    el.classList.toggle("active", Boolean(preset) && id === preset);
  });
}

function clipsMatchSession(session: StemSession, clip: SelectedTimelineAudioInfo): boolean {
  if (!session.timelineClip) return false;
  return (
    session.timelineClip.mediaPath === clip.mediaPath &&
    Math.abs(session.timelineClip.inPointSeconds - clip.inPointSeconds) < 0.05 &&
    Math.abs(session.timelineClip.outPointSeconds - clip.outPointSeconds) < 0.05
  );
}

function hasAnyEqOrPresetActive(profile: TargetEqProfile): boolean {
  if (profile.preset && profile.preset !== "custom") return true;
  return BAND_KEYS.some((k) => Math.abs(profile.eq[k]) >= 0.3);
}

async function pushLiveEqNow(): Promise<void> {
  const prof = getTargetProfile(selectedEqTarget);
  try {
    await playerSetEq({
      eq: { ...prof.eq },
      preset: prof.preset ?? "custom",
      targetKey: selectedEqTarget,
    });
  } catch {
    // Ignore transient offline engine
  }
}

function scheduleLiveEqPush(markDirty = false): void {
  const prof = getTargetProfile(selectedEqTarget);
  if (markDirty && playerState.isPlaying) {
    eqLiveDirty = true;
    updateAudioFxActiveUi(
      prof.preset,
      prof.presetLabel || (hasAnyEqOrPresetActive(prof) ? "EQ Ao Vivo" : null)
    );
  }
  const now = Date.now();
  if (now - eqLastPushAt >= 45) {
    eqLastPushAt = now;
    void pushLiveEqNow();
    return;
  }
  if (eqPushTimer !== null) window.clearTimeout(eqPushTimer);
  eqPushTimer = window.setTimeout(() => {
    eqPushTimer = null;
    eqLastPushAt = Date.now();
    void pushLiveEqNow();
  }, 45);
}

async function resolveActiveAudioSource(): Promise<{
  inputPath?: string;
  mixPaths?: string[];
  inSeconds?: number;
  outSeconds?: number;
  sourceDesc: string;
}> {
  const session = getActiveSession();
  let timelineClip: SelectedTimelineAudioInfo | null = null;
  try {
    timelineClip = await getSelectedClipForAudio();
  } catch {
    timelineClip = null;
  }

  if (selectedEqTarget === "full") {
    if (liveAudioSourceMeta && playerState.loaded) {
      return liveAudioSourceMeta;
    }
    if (timelineClip) {
      if (session && clipsMatchSession(session, timelineClip)) {
        return { mixPaths: session.outputs.map((o) => o.filePath), sourceDesc: session.title };
      }
      return {
        inputPath: timelineClip.mediaPath,
        inSeconds: timelineClip.inPointSeconds,
        outSeconds: timelineClip.outPointSeconds,
        sourceDesc: timelineClip.clipName,
      };
    }
    if (session && session.outputs.length > 0) {
      return { mixPaths: session.outputs.map((o) => o.filePath), sourceDesc: session.title };
    }
    if (currentPlayingSinglePath) {
      return {
        inputPath: currentPlayingSinglePath,
        sourceDesc: currentPlayingTitle || "Áudio",
      };
    }
    throw new Error(
      "Nenhuma música carregada! Selecione um clipe na timeline, ouça um download ou separe as faixas."
    );
  }

  if (!session) {
    throw new Error(
      "Separe a música primeiro para aplicar efeitos só na Voz ou no Beat (ou selecione Faixa Completa)."
    );
  }
  if (session.timelineClip) {
    if (!timelineClip) {
      throw new Error(
        'Nenhuma música selecionada na timeline! Selecione o clipe ou clique em "Limpar Tudo".'
      );
    }
    if (!clipsMatchSession(session, timelineClip)) {
      throw new Error(
        `O clipe selecionado ("${timelineClip.clipName}") é diferente da sessão ("${session.title}").`
      );
    }
  }
  const stem = session.outputs.find((o) => o.key === selectedEqTarget);
  if (!stem) throw new Error("Faixa selecionada não encontrada nesta separação.");
  return { inputPath: stem.filePath, sourceDesc: session.title };
}

async function startOrToggleLiveEqPlay(): Promise<void> {
  try {
    if (playerState.isPlaying) {
      playerState = await playerPause();
      updatePlayerUi();
      renderTracksSection();
      return;
    }

    const online = await refreshEngineStatus();
    if (!online) throw new Error("Motor local offline.");

    if (playerState.loaded && playerState.durationSeconds > 0) {
      await pushLiveEqNow();
      playerState = await playerPlay();
      updatePlayerUi();
      renderTracksSection();
      logMsg("Reproduzindo ao vivo — arraste os pontos do EQ em tempo real!", "info");
      return;
    }

    const src = await resolveActiveAudioSource();
    const session = getActiveSession();
    if (src.mixPaths && session) {
      await loadSessionIntoPlayer(session, true);
      playerState = await playerPlay();
    } else if (src.inputPath) {
      liveAudioSourceMeta = src;
      await playSingleFileViaEngine(src.inputPath, 0, src.sourceDesc);
    }
    eqLiveDirty = hasAnyEqOrPresetActive(getTargetProfile(selectedEqTarget));
    updatePlayerUi();
    renderTracksSection();
    logMsg(`Tocando "${src.sourceDesc}" com Equalizador em Tempo Real!`, "ok");
  } catch (err) {
    logMsg(err instanceof Error ? err.message : String(err), "err");
  }
}

async function saveCurrentEqAudioResult(reasonNote = ""): Promise<void> {
  if (isBusy) return;
  const prof = getTargetProfile(selectedEqTarget);
  if (!hasAnyEqOrPresetActive(prof)) {
    eqLiveDirty = false;
    return;
  }

  isBusy = true;
  try {
    const online = await refreshEngineStatus();
    if (!online) throw new Error("Motor local offline.");

    const src = await resolveActiveAudioSource();
    const targetName = getEqTargetFriendlyName(selectedEqTarget);
    const label = prof.presetLabel || "EQ Ao Vivo";
    logMsg(
      `${reasonNote ? `${reasonNote}: ` : ""}Salvando "${label}" em ${targetName} (${src.sourceDesc})...`,
      "info"
    );

    const res = await processAudioFxOnEngine({
      inputPath: src.inputPath,
      mixPaths: src.mixPaths,
      preset: prof.preset ?? "custom",
      inSeconds: src.inSeconds,
      outSeconds: src.outSeconds,
      eq: { ...prof.eq },
    });

    lastProcessedAudioPath = res.outputPath;
    eqLiveDirty = false;
    $("afx-result-box").style.display = "block";
    $("afx-result-name").textContent = `Salvo (${targetName}): ${res.outputPath.split(/[/\\]/).pop()}`;
    logMsg(
      `Áudio salvo com sucesso! Escolha abaixo: Ouvir, Compartilhamento (Bin) ou Timeline.`,
      "ok"
    );
  } catch (err) {
    logMsg(err instanceof Error ? err.message : String(err), "err");
  } finally {
    isBusy = false;
  }
}

async function stopAndSaveIfEqDirty(): Promise<void> {
  const shouldSave =
    eqLiveDirty ||
    (playerState.isPlaying && hasAnyEqOrPresetActive(getTargetProfile(selectedEqTarget)));
  playerState = await playerStop();
  updatePlayerUi();
  renderTracksSection();
  if (downloadedItems.length > 0) renderDownloadsList();
  if (sfxItems.length > 0) renderSfxList();
  if (shouldSave) {
    await saveCurrentEqAudioResult("Música parada");
  }
}

async function runAudioFxPreset(preset: AudioFxPresetId, label: string): Promise<void> {
  if (isBusy) return;

  if (afxApplyMode === "preview" && playerState.isPlaying) {
    const profile = getTargetProfile(selectedEqTarget);
    if (preset !== "custom") {
      profile.preset = preset;
      profile.presetLabel = label;
    } else if (!profile.presetLabel) {
      profile.presetLabel = "EQ Gráfico";
    }
    updateAudioFxActiveUi(profile.preset, profile.presetLabel);
    eqLiveDirty = true;
    await pushLiveEqNow();
    logMsg(`"${label}" aplicado ao vivo durante a reprodução! Pare a música para salvar.`, "ok");
    return;
  }

  isBusy = true;

  try {
    if (afxApplyMode === "timeline") {
      const profile = getTargetProfile(selectedEqTarget);
      if (preset !== "custom") {
        profile.preset = preset;
        profile.presetLabel = label;
      } else if (!profile.presetLabel) {
        profile.presetLabel = "EQ Gráfico";
      }
      updateAudioFxActiveUi(profile.preset, `${profile.presetLabel} (TL)`);

      const applied = await applyAudioFxToTimelineClips({
        preset,
        label,
        eq: { ...profile.eq },
      });

      logMsg(
        `"${label}" inserido em ${applied.clipsAffected} clipe(s) na timeline (${applied.appliedFilterNames.join(", ")})!`,
        "ok"
      );
      return;
    }

    const online = await refreshEngineStatus();
    if (!online) throw new Error("Motor local offline.");

    const session = getActiveSession();
    let timelineClip: SelectedTimelineAudioInfo | null = null;
    try {
      timelineClip = await getSelectedClipForAudio();
    } catch {
      timelineClip = null;
    }

    let inputPath: string | undefined;
    let mixPaths: string[] | undefined;
    let inSeconds: number | undefined;
    let outSeconds: number | undefined;
    let sourceDesc = "";

    if (selectedEqTarget === "full") {
      if (timelineClip) {
        if (session && clipsMatchSession(session, timelineClip)) {
          mixPaths = session.outputs.map((o) => o.filePath);
          sourceDesc = session.title;
        } else {
          inputPath = timelineClip.mediaPath;
          inSeconds = timelineClip.inPointSeconds;
          outSeconds = timelineClip.outPointSeconds;
          sourceDesc = timelineClip.clipName;
        }
      } else if (session && !session.timelineClip && session.outputs.length > 0) {
        mixPaths = session.outputs.map((o) => o.filePath);
        sourceDesc = session.title;
      } else {
        throw new Error(
          "Nenhuma música selecionada na timeline! Selecione um clipe na timeline ou carregue um arquivo do computador."
        );
      }
    } else {
      if (!session) {
        throw new Error(
          "Separe a música primeiro para aplicar efeitos só na Voz ou no Beat (ou selecione Faixa Completa)."
        );
      }
      if (session.timelineClip) {
        if (!timelineClip) {
          throw new Error(
            "Nenhuma música selecionada na timeline! Selecione o clipe ou clique em \"Limpar Tudo\"."
          );
        }
        if (!clipsMatchSession(session, timelineClip)) {
          throw new Error(
            `O clipe selecionado ("${timelineClip.clipName}") é diferente da sessão ("${session.title}"). Separe este novo clipe ou selecione Faixa Completa.`
          );
        }
      }
      const stem = session.outputs.find((o) => o.key === selectedEqTarget);
      if (!stem) throw new Error("Faixa selecionada não encontrada nesta separação.");
      inputPath = stem.filePath;
      sourceDesc = session.title;
    }

    const profile = getTargetProfile(selectedEqTarget);
    if (preset !== "custom") {
      profile.preset = preset;
      profile.presetLabel = label;
    } else if (!profile.presetLabel) {
      profile.presetLabel = "EQ Gráfico";
    }
    updateAudioFxActiveUi(profile.preset, profile.presetLabel);

    const targetName = getEqTargetFriendlyName(selectedEqTarget);
    logMsg(`Processando "${label}" em ${targetName} (${sourceDesc})...`, "info");

    const res = await processAudioFxOnEngine({
      inputPath,
      mixPaths,
      preset: profile.preset ?? "custom",
      inSeconds,
      outSeconds,
      eq: { ...profile.eq },
    });

    lastProcessedAudioPath = res.outputPath;
    $("afx-result-box").style.display = "block";
    $("afx-result-name").textContent = `${targetName} (${sourceDesc}): ${res.outputPath.split(/[/\\]/).pop()}`;

    if (session && selectedEqTarget !== "full") {
      // Hot-swap processed stem into the multi-track player so it plays synced with the rest!
      stemFxOverrides.set(selectedEqTarget, res.outputPath);
      renderTracksSection();
      await loadSessionIntoPlayer(session, true);
      playerState = await playerPlay();
      updatePlayerUi();
    } else {
      await playSingleFileViaEngine(res.outputPath);
    }

    logMsg(`"${label}" aplicado em ${targetName} (${sourceDesc}) e tocando!`, "ok");
  } catch (err) {
    logMsg(err instanceof Error ? err.message : String(err), "err");
  } finally {
    isBusy = false;
  }
}

async function disableAllAudioFx(): Promise<void> {
  try {
    await playerStop();
  } catch {
    // Ignore stop error
  }
  playerState = {
    loaded: false,
    isPlaying: false,
    positionSeconds: 0,
    durationSeconds: 0,
    volumes: {},
  };
  loadedPlayerSessionId = null;

  targetProfiles.clear();
  stemFxOverrides.clear();
  lastProcessedAudioPath = null;
  eqLiveDirty = false;
  $("afx-result-box").style.display = "none";
  renderEqGraph();
  updateAudioFxActiveUi(null, null);
  updatePlayerUi();

  const session = getActiveSession();
  renderTracksSection();
  if (session) {
    try {
      await loadSessionIntoPlayer(session, true);
    } catch {
      // Ignore preload error
    }
  }
  logMsg("Player parado e efeitos zerados (áudio original restaurado).", "ok");
}

async function runGlobalCleanup(): Promise<void> {
  sfxManualStopRequested = true;
  sfxPlayerVisible = false;
  try {
    await playerStop();
  } catch {
    // Ignore if player already stopped
  }

  playerState = {
    loaded: false,
    isPlaying: false,
    positionSeconds: 0,
    durationSeconds: 0,
    volumes: {},
  };
  loadedPlayerSessionId = null;
  listenMode = "all";

  sessions.length = 0;
  activeSessionId = null;

  targetProfiles.clear();
  stemFxOverrides.clear();
  lastProcessedAudioPath = null;
  selectedEqTarget = "full";
  activeDragBandIdx = null;

  tapTimestamps.length = 0;
  ($("manual-bpm-input") as HTMLInputElement).value = "";
  $("bpm-badge").textContent = "-- BPM";

  lastBestParts = [];
  lastBestPartPreviewPath = null;
  lastBestPartTimelineOffsetSec = 0;
  $("best-part-list").innerHTML = "";

  lastMulticamScan = null;
  for (let i = 0; i < mcCameraFiles.length; i++) mcCameraFiles[i] = [];
  mcExternalAudioFiles = [];
  $("mc-workspace").style.display = "none";
  $("mc-tracks-list").innerHTML = "";
  $("mc-results-list").innerHTML = "";
  $("mc-files-results-list").innerHTML = "";
  renderMulticamFilesUi();

  $("afx-result-box").style.display = "none";
  setStemsProgress(false, 0, "");

  updatePlayerUi();
  renderTrackMap();
  renderTracksSection();
  renderEqGraph();
  updateAudioFxActiveUi(null, null);
  updateEqSourceBanner();

  $("log-box").innerHTML = "";
  logMsg("Limpeza geral concluída — música parada, faixas limpas e efeitos zerados.", "ok");
}

async function runRemoveTimelineAudioFx(): Promise<void> {
  if (isBusy) return;
  isBusy = true;
  try {
    const res = await removeTimelineAudioEffects();
    if (res.removedCount === 0) {
      logMsg("Nenhum efeito de áudio extra encontrado no clipe selecionado.", "info");
    } else {
      updateAudioFxActiveUi(null, null);
      logMsg(
        `${res.removedCount} efeito(s) removido(s) de ${res.clipsCleaned} clipe(s) na timeline!`,
        "ok"
      );
    }
  } catch (err) {
    logMsg(err instanceof Error ? err.message : String(err), "err");
  } finally {
    isBusy = false;
  }
}

function renderBestPartResults(): void {
  const list = $("best-part-list");
  list.innerHTML = "";

  for (const part of lastBestParts) {
    const card = document.createElement("div");
    card.className = "stem-card";
    card.style.flexDirection = "column";
    card.style.alignItems = "stretch";

    const top = document.createElement("div");
    top.style.display = "flex";
    top.style.justifyContent = "space-between";
    top.style.alignItems = "center";
    top.style.marginBottom = "4px";
    top.innerHTML = `
      <span style="font-size:12px;font-weight:700;color:#f8fafc;">#${part.rank} ${part.label}</span>
      <span class="badge">${part.score}% CLÍMAX</span>
    `;

    const sub = document.createElement("div");
    sub.style.fontSize = "10px";
    sub.style.color = "#94a3b8";
    sub.style.marginBottom = "7px";
    sub.textContent = `${formatTime(part.startSeconds)} → ${formatTime(part.endSeconds)} • ${part.reason}`;

    const btns = document.createElement("div");
    btns.className = "split-tl-row";
    btns.style.marginBottom = "0";

    const playBtn = document.createElement("div");
    playBtn.className = "split-tl-btn";
    playBtn.setAttribute("role", "button");
    playBtn.textContent = "▶ Ouvir Trecho";
    playBtn.addEventListener("click", async () => {
      if (!lastBestPartPreviewPath) return;
      try {
        await playSingleFileViaEngine(lastBestPartPreviewPath, part.startSeconds);
        logMsg(`Ouvindo #${part.rank} (${formatTime(part.startSeconds)} → ${formatTime(part.endSeconds)}).`, "info");
      } catch (err) {
        logMsg(err instanceof Error ? err.message : String(err), "err");
      }
    });

    const markBtn = document.createElement("div");
    markBtn.className = "split-tl-btn";
    markBtn.setAttribute("role", "button");
    markBtn.style.backgroundColor = "#7c3aed";
    markBtn.style.borderColor = "#8b5cf6";
    markBtn.textContent = "✂ Marcar IN/OUT";
    markBtn.addEventListener("click", async () => {
      try {
        const ok = await markBestMusicPartOnTimeline({
          startSeconds: part.startSeconds,
          endSeconds: part.endSeconds,
          offsetSeconds: lastBestPartTimelineOffsetSec,
          label: part.label,
        });
        if (ok) {
          logMsg(
            `Trecho #${part.rank} marcado na timeline (IN/OUT + marcadores + cursor)!`,
            "ok"
          );
        }
      } catch (err) {
        logMsg(err instanceof Error ? err.message : String(err), "err");
      }
    });

    btns.appendChild(playBtn);
    btns.appendChild(markBtn);
    card.appendChild(top);
    card.appendChild(sub);
    card.appendChild(btns);
    list.appendChild(card);
  }
}

async function runBestPartAnalysis(): Promise<void> {
  if (isBusy) return;
  isBusy = true;
  setBtnDisabled("btn-best-part", true);
  setGlobalLoader(true, `IA buscando a melhor parte (${bestPartDurationSec}s)...`);

  try {
    const online = await refreshEngineStatus();
    if (!online) throw new Error("Motor local offline.");

    let timelineClip: SelectedTimelineAudioInfo | null = null;
    try {
      timelineClip = await getSelectedClipForAudio();
    } catch {
      timelineClip = null;
    }

    const session = getActiveSession();
    let inputPath: string | undefined;
    let mixPaths: string[] | undefined;
    let inSeconds: number | undefined;
    let outSeconds: number | undefined;
    let labelDesc = "";

    if (timelineClip) {
      inputPath = timelineClip.mediaPath;
      inSeconds = timelineClip.inPointSeconds;
      outSeconds = timelineClip.outPointSeconds;
      lastBestPartTimelineOffsetSec = timelineClip.startTime.seconds;
      labelDesc = timelineClip.clipName;
    } else if (session && !session.timelineClip && session.outputs.length > 0) {
      mixPaths = session.outputs.map((o) => o.filePath);
      lastBestPartTimelineOffsetSec = 0;
      labelDesc = session.title;
    } else {
      throw new Error("Selecione uma música/clipe na timeline para a IA encontrar a melhor parte.");
    }

    logMsg(`IA analisando clímax e drops de "${labelDesc}" (${bestPartDurationSec}s)...`, "info");

    const res = await analyzeBestMusicPartsOnEngine({
      inputPath,
      mixPaths,
      inSeconds,
      outSeconds,
      clipDurationSeconds: bestPartDurationSec,
    });

    lastBestParts = res.parts;
    lastBestPartPreviewPath = res.previewAudioPath;
    renderBestPartResults();
    logMsg(`IA encontrou ${res.parts.length} melhor(es) trecho(s) para Aftermovie!`, "ok");
  } catch (err) {
    logMsg(err instanceof Error ? err.message : String(err), "err");
  } finally {
    setGlobalLoader(false);
    setBtnDisabled("btn-best-part", false);
    isBusy = false;
  }
}

function renderMulticamScanUi(scan: MulticamScanResult): void {
  const ws = $("mc-workspace");
  ws.style.display = "flex";

  const select = $("mc-ref-select") as HTMLSelectElement;
  select.innerHTML = "";
  for (const tr of scan.tracks) {
    const opt = document.createElement("option");
    opt.value = String(tr.trackIndex);
    const rec = tr.trackIndex === scan.suggestedRefTrackIndex ? " ★ Mestre Recomendado" : "";
    opt.textContent = `${tr.trackLabel} — ${tr.sampleNames.join(", ")} (${tr.totalDurationSeconds}s)${rec}`;
    opt.selected = tr.trackIndex === scan.suggestedRefTrackIndex;
    select.appendChild(opt);
  }

  const list = $("mc-tracks-list");
  list.innerHTML = "";
  for (const tr of scan.tracks) {
    const row = document.createElement("div");
    row.className = "stem-card";
    row.innerHTML = `
      <div class="stem-info">
        <span class="stem-title">${tr.trackLabel} • ${tr.sampleNames.join(", ")}</span>
        <span class="stem-file">${tr.clipCount} clipe(s) • ${tr.totalDurationSeconds}s • ${
          tr.linkedVideoCount > 0 ? `${tr.linkedVideoCount} vídeo(s) linkado(s)` : "Somente áudio (Mesa/Gravador)"
        }</span>
      </div>
      <span class="badge${tr.trackIndex === scan.suggestedRefTrackIndex ? "" : " violet"}">${
        tr.trackIndex === scan.suggestedRefTrackIndex ? "MESTRE" : "CÂMERA"
      }</span>
    `;
    list.appendChild(row);
  }
}

function renderMulticamSyncResults(results: MulticamSyncedClip[]): void {
  const list = $("mc-results-list");
  list.innerHTML = "";
  for (const r of results) {
    const card = document.createElement("div");
    card.className = "stem-card";
    const deltaSign = r.deltaSeconds > 0 ? "+" : "";
    const badgeClass = r.matched ? "badge-sync-ok" : "badge-sync-warn";
    const badgeText = r.matched ? `${r.confidence}% • OK` : "Separado • NÃO SINCRONIZADO";
    card.innerHTML = `
      <div class="stem-info">
        <span class="stem-title">A${r.trackIndex + 1}: ${r.name}</span>
        <span class="stem-file">${r.note} (${deltaSign}${r.deltaSeconds.toFixed(2)}s)</span>
      </div>
      <span class="${badgeClass}">${badgeText}</span>
    `;
    list.appendChild(card);
  }
}

function getSelectedWideCameraCuts() {
  if (!mcWzResult) return [];
  const cuts = [];
  for (const cam of mcWzResult.cameras) {
    if (mcWzSelectedCameraKeys.has(cam.cameraKey)) {
      cuts.push(...cam.cuts);
    }
  }
  cuts.sort((a, b) => a.startSeconds - b.startSeconds);
  return cuts;
}

function updateWideZoomSelectionSummary(): void {
  const summaryEl = $("mc-wz-selection-summary");
  const cuts = getSelectedWideCameraCuts();
  if (!mcWzResult) {
    summaryEl.textContent = "Mapeie sua sequência para começar.";
    return;
  }
  if (cuts.length === 0) {
    summaryEl.textContent = "Marque acima qual câmera é a Câmera Aberta para aplicar nos cortes dela.";
    return;
  }
  const totalSec = cuts.reduce((acc, c) => acc + c.durationSeconds, 0);
  const mins = Math.floor(totalSec / 60);
  const secs = Math.round(totalSec % 60);
  const durLabel = mins > 0 ? `${mins}m ${String(secs).padStart(2, "0")}s` : `${secs}s`;
  const modeLabel =
    mcWzZoomMode === "respiracao"
      ? "In + Out no mesmo take"
      : mcWzZoomMode === "alternado"
        ? "Alternado (1º Zoom In, 2º Zoom Out...)"
        : mcWzZoomMode === "zoom-in"
          ? "Só Zoom In lento"
          : "Só Zoom Out lento";
  summaryEl.textContent = `Selecionado: ${cuts.length} corte(s) da Câmera Aberta (${durLabel}) • ${modeLabel} (+${mcWzZoomIntensityPct}%)`;
}

function renderWideZoomMappedCameras(): void {
  const warnEl = $("mc-wz-warning");
  const wrapEl = $("mc-wz-cameras-wrap");
  const listEl = $("mc-wz-cameras-list");
  const ctrlEl = $("mc-wz-controls");
  const badgeEl = $("mc-wz-scan-badge");

  if (!mcWzResult || mcWzResult.cameras.length === 0) {
    wrapEl.style.display = "none";
    ctrlEl.style.display = "none";
    warnEl.style.display = "none";
    listEl.innerHTML = "";
    return;
  }

  wrapEl.style.display = "flex";
  ctrlEl.style.display = "flex";
  badgeEl.textContent = `${mcWzResult.cameras.length} CÂM. • ${mcWzResult.totalCuts} CORTES`;
  $("mc-summary-badge").textContent = `${mcWzResult.cameras.length} CÂMERAS`;

  const hasAmbiguous = Boolean(mcWzResult.requiresFlattenWarning);
  if (hasAmbiguous) {
    wrapEl.style.display = "none";
    ctrlEl.style.display = "none";
    listEl.innerHTML = "";
    warnEl.style.display = "block";
    warnEl.innerHTML =
      `<b>Música ainda dentro de Sequência Aninhada / Multicam!</b> (${escapeHtml(mcWzResult.baseClipNames[0] || mcWzResult.cameras[0]?.displayName || "")})<br>Todos os cortes apontam para o mesmo clipe agrupado, então o Premiere esconde do plugin qual corte é C0134 vs C0136.<br><br><b>Como liberar os nomes individuais sem perder cortes:</b><br>1. No Premiere, selecione os cortes dessa música<br>2. Botão direito → <b>Câmera Múltipla → Achatar (Flatten)</b><br>3. Clique em 1 corte da Câmera Aberta e aperte <b>Usar 1 Take como Base</b>!`;
    return;
  }
  warnEl.style.display = "none";

  listEl.innerHTML = "";
  const swatchColors = ["#22d3ee", "#a855f7", "#10b981", "#f59e0b", "#f43f5e", "#38bdf8"];

  mcWzResult.cameras.forEach((cam, idx) => {
    const isChecked = mcWzSelectedCameraKeys.has(cam.cameraKey);
    const card = document.createElement("div");
    card.className = `stem-card${isChecked ? " checked" : ""}`;
    card.style.cursor = "pointer";
    const swatch = swatchColors[idx % swatchColors.length];

    card.innerHTML = `
      <div class="stem-left">
        <div class="stem-check-box${isChecked ? " on" : ""}">${isChecked ? "✓" : ""}</div>
        <div style="width:8px;height:8px;border-radius:4px;background-color:${swatch};margin-right:7px;flex-shrink:0;"></div>
        <div class="stem-info">
          <span class="stem-title">${escapeHtml(cam.displayName)}</span>
          <span class="stem-file">${escapeHtml(cam.subtitle)} • ${escapeHtml(cam.trackBadges.join(", "))}</span>
        </div>
      </div>
      <span class="badge${isChecked ? " cyan" : ""}" style="flex-shrink:0;">${
        isChecked ? "CÂM. ABERTA" : `${cam.clipCount} cortes`
      }</span>
    `;

    card.addEventListener("click", () => {
      if (mcWzSelectedCameraKeys.has(cam.cameraKey)) {
        mcWzSelectedCameraKeys.delete(cam.cameraKey);
      } else {
        mcWzSelectedCameraKeys.add(cam.cameraKey);
      }
      renderWideZoomMappedCameras();
    });

    listEl.appendChild(card);
  });

  updateWideZoomSelectionSummary();
}

async function runWideZoomScan(mode: "selection" | "track" | "base-clip"): Promise<void> {
  if (isBusy) return;
  isBusy = true;
  setBtnDisabled("btn-mc-wz-from-base", true);
  setBtnDisabled("btn-mc-wz-scan-track", true);
  setBtnDisabled("btn-mc-wz-scan-sel", true);
  setGlobalLoader(
    true,
    mode === "base-clip"
      ? "Identificando take selecionado e buscando todos os iguais na timeline..."
      : "Mapeando câmeras dos cortes na timeline..."
  );
  const baseBanner = $("mc-wz-base-banner");
  try {
    const res = await scanEditedCamerasForWideZoom({
      mode,
      trackIndex: mcWzTrackIndex,
      selectScannedOnTimeline: false,
      scopeToSong: mcWzScopeToSong,
    });
    mcWzResult = res;

    // Update track pill UI if base-clip automatically switched to the clicked clip's track
    if (res.scannedTrackIndex !== mcWzTrackIndex && mcWzTrackIndex !== -1) {
      mcWzTrackIndex = res.scannedTrackIndex;
      document.querySelectorAll(".mc-wz-track-pill").forEach((p) => {
        p.classList.toggle("active", Number(p.getAttribute("data-wztrack")) === mcWzTrackIndex);
      });
    }

    if (res.requiresFlattenWarning) {
      mcWzSelectedCameraKeys.clear();
      baseBanner.style.display = "none";
      renderWideZoomMappedCameras();
      setMulticamSyncModalState({
        open: true,
        status: "error",
        title: "Multicam ainda agrupado nesta música!",
        subtitle:
          "Todos os cortes dessa música apontam para o mesmo bloco Multicam agrupado — o Premiere esconde qual é C0134 vs C0136 até Achatar (Flatten).",
        statsText:
          `Faça no Premiere: selecione só os cortes dessa música → Botão direito → Câmera Múltipla → Achatar (Flatten).\n(${res.diagnosticHint})`,
        closeLabel: "Entendido",
      });
      logMsg(
        `Multicam ainda agrupado (${res.diagnosticHint}). Faça Câmera Múltipla → Achatar (Flatten) no Premiere.`,
        "info"
      );
      return;
    }

    if (mode === "base-clip" && res.matchedBaseCameraKeys.length > 0) {
      mcWzSelectedCameraKeys.clear();
      for (const k of res.matchedBaseCameraKeys) {
        mcWzSelectedCameraKeys.add(k);
      }
      const totalMatched = getSelectedWideCameraCuts().length;
      baseBanner.style.display = "block";
      const songTxt = res.songScopeInfo
        ? ` • Música: ${res.songScopeInfo.label} (${res.songScopeInfo.scopedCuts} cortes na faixa)`
        : "";
      baseBanner.textContent = `Referência Base: ${res.baseClipNames.join(" + ")} • ${totalMatched} corte(s) igual(is) selecionado(s) na timeline${songTxt}`;
    } else {
      baseBanner.style.display = "none";
      const validKeys = new Set(res.cameras.map((c) => c.cameraKey));
      for (const k of Array.from(mcWzSelectedCameraKeys)) {
        if (!validKeys.has(k)) mcWzSelectedCameraKeys.delete(k);
      }
    }

    renderWideZoomMappedCameras();
    const trackTxt =
      mode === "selection"
        ? "seleção atual"
        : mcWzTrackIndex === -1
          ? "todas as faixas"
          : `V${mcWzTrackIndex + 1}`;
    if (mode === "base-clip") {
      const totalMatched = getSelectedWideCameraCuts().length;
      logMsg(
        `Take base "${res.baseClipNames.join(", ")}" aplicado! ${totalMatched} corte(s) igual(is) encontrado(s) em ${trackTxt}.`,
        "ok"
      );
    } else {
      logMsg(
        `Mapeado (${trackTxt}): ${res.cameras.length} câmera(s) em ${res.totalCuts} corte(s). Marque qual é a Câmera Aberta!`,
        "ok"
      );
    }
  } catch (err) {
    if (mode === "base-clip") baseBanner.style.display = "none";
    logMsg(err instanceof Error ? err.message : String(err), "err");
  } finally {
    setGlobalLoader(false);
    setBtnDisabled("btn-mc-wz-from-base", false);
    setBtnDisabled("btn-mc-wz-scan-track", false);
    setBtnDisabled("btn-mc-wz-scan-sel", false);
    isBusy = false;
  }
}

async function executeWideZoomBatch(opts: {
  project: import("@adobe/premierepro").Project;
  cuts: Array<{
    clip: import("@adobe/premierepro").VideoClipTrackItem;
    clipName: string;
    trackIndex: number;
    startSeconds: number;
  }>;
  sourceLabel: string;
}): Promise<void> {
  isBusy = true;
  mcSyncAbortFlag = false;
  setMulticamButtonAnimating("widezoom", true, 2);
  setBtnDisabled("btn-mc-wz-apply-direct", true);
  setBtnDisabled("btn-mc-wz-clear", true);
  setGlobalLoader(true, `Aplicando Zoom suave em 0/${opts.cuts.length} cortes...`, 2);

  const buildZoomModalRows = (doneCount: number): MulticamModalItemRow[] =>
    opts.cuts.map((c, idx) => {
      let kindLabel = "In + Out";
      if (mcWzZoomMode === "alternado") kindLabel = idx % 2 === 0 ? "Zoom In" : "Zoom Out";
      else if (mcWzZoomMode === "zoom-in") kindLabel = "Zoom In";
      else if (mcWzZoomMode === "zoom-out") kindLabel = "Zoom Out";

      let statusText = `${kindLabel} • Na fila`;
      let statusColor = "#94a3b8";
      if (idx < doneCount) {
        statusText = `✓ ${kindLabel}`;
        statusColor = "#34d399";
      } else if (idx === doneCount) {
        statusText = `Aplicando ${kindLabel}...`;
        statusColor = "#22d3ee";
      }
      return {
        trackBadge: `#${idx + 1} V${c.trackIndex + 1}`,
        name: `${c.clipName} (${formatTime(c.startSeconds)})`,
        statusText,
        statusColor,
      };
    });

  const modeTitle =
    mcWzZoomMode === "alternado"
      ? "Loop Alternado (In → Out)"
      : mcWzZoomMode === "respiracao"
        ? "In + Out no Take"
        : mcWzZoomMode === "zoom-in"
          ? "Zoom In Lento"
          : "Zoom Out Lento";

  setMulticamSyncModalState({
    open: true,
    status: "loading",
    progress: 2,
    title: "Aplicando Zoom Suave...",
    subtitle: `${modeTitle} (+${mcWzZoomIntensityPct}%) em ${opts.cuts.length} corte(s)...`,
    items: buildZoomModalRows(0),
  });
  const wzCancelSpan = $("btn-mc-sync-cancel").querySelector("span");
  if (wzCancelSpan) wzCancelSpan.textContent = "Parar Aplicação";

  try {
    const res = await applyWideCameraZoomToCuts({
      project: opts.project,
      clips: opts.cuts.map((c) => c.clip),
      mode: mcWzZoomMode,
      intensityPct: mcWzZoomIntensityPct,
      shouldCancel: () => mcSyncAbortFlag,
      onProgress: (done, total) => {
        const pct = Math.round((done / Math.max(1, total)) * 100);
        setMulticamButtonAnimating("widezoom", true, pct);
        setGlobalLoader(true, `Aplicando Zoom Câmera Aberta: ${done}/${total} cortes...`, pct);
        setMulticamSyncModalState({
          open: true,
          status: "loading",
          progress: pct,
          title: "Aplicando Zoom Suave...",
          subtitle: `${done} de ${total} corte(s) • ${modeTitle} (+${mcWzZoomIntensityPct}%)`,
          items: buildZoomModalRows(done),
        });
      },
    });

    if (res.appliedCount > 0) {
      lastAppliedWideZoomCuts = opts.cuts.map((c) => ({
        clip: c.clip,
        clipName: c.clipName,
        trackIndex: c.trackIndex,
        startSeconds: c.startSeconds,
      }));
      lastAppliedWideZoomProject = opts.project;
      const clearLbl = document.getElementById("mc-btn-wz-clear-label");
      if (clearLbl) {
        clearLbl.textContent = `Desfazer Tudo (Remover Zoom de ${res.appliedCount} cortes)`;
      }
    }

    if (res.cancelled || mcSyncAbortFlag) {
      setMulticamSyncModalState({
        open: true,
        status: "error",
        title: "Aplicação de Zoom interrompida",
        subtitle: `Operação interrompida após aplicar em ${res.appliedCount} de ${opts.cuts.length} corte(s).`,
        statsText: `${res.appliedCount} corte(s) já atualizados na timeline`,
        closeLabel: "Fechar",
      });
      logMsg(`Aplicação de Zoom parada pelo usuário (${res.appliedCount} cortes aplicados).`, "info");
      return;
    }

    const detailTxt =
      mcWzZoomMode === "alternado"
        ? `${res.zoomInCount} Zoom In + ${res.zoomOutCount} Zoom Out (alternados em loop)`
        : `${res.appliedCount} corte(s) • +${mcWzZoomIntensityPct}%`;

    setMulticamSyncModalState({
      open: true,
      status: "success",
      title: "Zoom aplicado com sucesso!",
      subtitle: `Zoom suave (${modeTitle}) adicionado em ${res.appliedCount} corte(s) (${opts.sourceLabel}).`,
      items: buildZoomModalRows(opts.cuts.length),
      statsText: `${detailTxt}${res.skippedCount > 0 ? ` • ${res.skippedCount} pulado(s)` : ""}`,
      closeLabel: "OK, Concluir",
    });

    logMsg(
      `Zoom suave aplicado em ${res.appliedCount} corte(s) (${opts.sourceLabel})!${
        res.skippedCount > 0 ? ` (${res.skippedCount} pulado(s) por duração mínima/efeito)` : ""
      }`,
      "ok"
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    setMulticamSyncModalState({
      open: true,
      status: "error",
      title: "Erro ao aplicar Zoom",
      subtitle: "Não foi possível aplicar o zoom em todos os cortes:",
      statsText: msg,
      closeLabel: "Fechar",
    });
    logMsg(msg, "err");
  } finally {
    setGlobalLoader(false);
    setMulticamButtonAnimating("widezoom", false);
    setBtnDisabled("btn-mc-wz-apply-direct", false);
    setBtnDisabled("btn-mc-wz-clear", false);
    isBusy = false;
  }
}

async function runApplyWideCameraZoom(): Promise<void> {
  if (isBusy) return;
  if (!mcWzResult) {
    logMsg("Clique primeiro em 'Usar Take Selecionado como Base' ou 'Mapear Faixa Toda'.", "info");
    return;
  }
  const cuts = getSelectedWideCameraCuts();
  if (cuts.length === 0) {
    logMsg("Marque pelo menos uma câmera na lista acima como Câmera Aberta.", "info");
    return;
  }
  await executeWideZoomBatch({
    project: mcWzResult.project,
    cuts,
    sourceLabel: "Câmera Aberta",
  });
}

async function runApplyWideZoomDirectSelection(): Promise<void> {
  if (isBusy) return;
  try {
    const selData = await getCurrentlySelectedVideoCutsForWideZoom();
    await executeWideZoomBatch({
      project: selData.project,
      cuts: selData.cuts,
      sourceLabel: "seleção manual",
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    setMulticamSyncModalState({
      open: true,
      status: "error",
      title: "Nenhum corte selecionado",
      subtitle: msg,
      statsText: "Selecione na timeline do Premiere apenas os cortes desejados e tente novamente.",
      closeLabel: "Fechar",
    });
    logMsg(msg, "err");
  }
}

async function runClearWideCameraZoom(): Promise<void> {
  if (isBusy) return;

  isBusy = true;
  mcSyncAbortFlag = false;
  setBtnDisabled("btn-mc-wz-apply", true);
  setBtnDisabled("btn-mc-wz-clear", true);
  setGlobalLoader(true, "Localizando cortes com Zoom para desfazer...", 3);

  try {
    let targetProject = lastAppliedWideZoomProject || mcWzResult?.project || null;
    let targetCuts: Array<{
      clip: import("@adobe/premierepro").VideoClipTrackItem;
      clipName: string;
      trackIndex: number;
      startSeconds: number;
    }> = [];
    let onlyIfAnimated = false;
    let scopeLabel = "";

    if (lastAppliedWideZoomCuts.length > 0 && targetProject) {
      targetCuts = lastAppliedWideZoomCuts;
      onlyIfAnimated = false;
      scopeLabel = "última aplicação de Zoom";
    } else if (mcWzResult && getSelectedWideCameraCuts().length > 0) {
      const selected = getSelectedWideCameraCuts();
      targetProject = mcWzResult.project;
      targetCuts = selected.map((c) => ({
        clip: c.clip,
        clipName: c.clipName,
        trackIndex: c.trackIndex,
        startSeconds: c.startSeconds,
      }));
      onlyIfAnimated = true;
      scopeLabel = "câmera marcada";
    } else {
      // Fallback: scan selected track(s) in active sequence so Undo works even after reopening panel
      const scanned = await scanEditedCamerasForWideZoom({
        mode: "track",
        trackIndex: mcWzTrackIndex,
        selectScannedOnTimeline: false,
      });
      targetProject = scanned.project;
      for (const cam of scanned.cameras) {
        for (const c of cam.cuts) {
          targetCuts.push({
            clip: c.clip,
            clipName: c.clipName,
            trackIndex: c.trackIndex,
            startSeconds: c.startSeconds,
          });
        }
      }
      targetCuts.sort((a, b) => a.startSeconds - b.startSeconds);
      onlyIfAnimated = true;
      scopeLabel = mcWzTrackIndex === -1 ? "todas as faixas" : `faixa V${mcWzTrackIndex + 1}`;
    }

    if (!targetProject || targetCuts.length === 0) {
      throw new Error("Nenhum clipe encontrado na timeline para desfazer zoom.");
    }

    setGlobalLoader(true, `Desfazendo zoom em ${targetCuts.length} corte(s)...`, 6);
    setMulticamSyncModalState({
      open: true,
      status: "loading",
      progress: 6,
      title: "Desfazendo Zoom In / Out...",
      subtitle: `Verificando e restaurando escala original (${scopeLabel})...`,
      items: targetCuts.slice(0, 60).map((c, idx) => ({
        trackBadge: `#${idx + 1} V${c.trackIndex + 1}`,
        name: `${c.clipName} (${formatTime(c.startSeconds)})`,
        statusText: "Limpando...",
        statusColor: "#67e8f9",
      })),
    });
    const wzCancelSpan = $("btn-mc-sync-cancel").querySelector("span");
    if (wzCancelSpan) wzCancelSpan.textContent = "Parar Limpeza";

    const res = await clearWideCameraZoomFromCuts({
      project: targetProject,
      clips: targetCuts.map((c) => c.clip),
      onlyIfAnimated,
      shouldCancel: () => mcSyncAbortFlag,
      onProgress: (done, total) => {
        const pct = Math.round((done / Math.max(1, total)) * 100);
        setGlobalLoader(true, `Desfazendo Zoom: ${done}/${total} cortes...`, pct);
        setMulticamSyncModalState({
          open: true,
          status: "loading",
          progress: pct,
          title: "Desfazendo Zoom In / Out...",
          subtitle: `Verificados ${done} de ${total} corte(s)...`,
        });
      },
    });

    lastAppliedWideZoomCuts = [];
    lastAppliedWideZoomProject = null;
    const clearLbl = document.getElementById("mc-btn-wz-clear-label");
    if (clearLbl) {
      clearLbl.textContent = "Desfazer Tudo (Remover Zoom In / Out)";
    }

    if (res.cancelled || mcSyncAbortFlag) {
      setMulticamSyncModalState({
        open: true,
        status: "error",
        title: "Limpeza interrompida",
        subtitle: `${res.clearedCount} corte(s) tiveram o zoom removido antes de parar.`,
        statsText: `${res.clearedCount} corte(s) restaurado(s)`,
        closeLabel: "Fechar",
      });
      logMsg(`Remoção de zoom parada pelo usuário (${res.clearedCount} restaurados).`, "info");
      return;
    }

    setMulticamSyncModalState({
      open: true,
      status: "success",
      title: "Zoom desfeito com sucesso!",
      subtitle:
        res.clearedCount > 0
          ? `${res.clearedCount} corte(s) voltaram à escala original sem nenhum Zoom In/Out.`
          : "Nenhum corte nesta faixa tinha animação de Zoom para remover.",
      statsText: `${res.clearedCount} corte(s) limpo(s) • Escala original preservada`,
      closeLabel: "OK, Concluir",
    });
    logMsg(`Zoom desfeito! ${res.clearedCount} corte(s) restaurado(s).`, "ok");
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    setMulticamSyncModalState({
      open: true,
      status: "error",
      title: "Erro ao desfazer Zoom",
      subtitle: "Não foi possível restaurar todos os clipes:",
      statsText: msg,
      closeLabel: "Fechar",
    });
    logMsg(msg, "err");
  } finally {
    setGlobalLoader(false);
    setBtnDisabled("btn-mc-wz-apply", false);
    setBtnDisabled("btn-mc-wz-clear", false);
    isBusy = false;
  }
}

const CAM_COLORS = ["#22d3ee", "#a855f7", "#f59e0b", "#f43f5e", "#10b981", "#818cf8"];

function extractPickedPaths(picked: unknown): string[] {
  if (!picked) return [];
  const arr = Array.isArray(picked) ? picked : [picked];
  const paths: string[] = [];
  for (const item of arr) {
    const p = (item as { nativePath?: string })?.nativePath;
    if (p) paths.push(p);
  }
  return paths;
}

function setMcCameraCount(nextCount: number): void {
  const clamped = Math.max(2, Math.min(MAX_MC_CAMERAS, Math.round(nextCount || 3)));
  mcCameraCount = clamped;
  while (mcCameraFiles.length < MAX_MC_CAMERAS) mcCameraFiles.push([]);
  document.querySelectorAll(".mc-count-pill").forEach((p) => {
    p.classList.toggle("active", Number(p.getAttribute("data-cams") || "0") === clamped);
  });
  const inp = document.getElementById("mc-cam-count-input") as HTMLInputElement | null;
  if (inp) inp.value = String(clamped);
  renderMulticamFilesUi();
}

function renderMulticamFilesUi(): void {
  let totalVideos = 0;
  for (let i = 0; i < mcCameraCount; i++) {
    if (!mcCameraFiles[i]) mcCameraFiles[i] = [];
    totalVideos += mcCameraFiles[i].length;
  }
  const totalAudios = mcExternalAudioFiles.length;
  $("mc-summary-badge").textContent = `${mcCameraCount} CÂM • ${totalVideos + totalAudios} ARQ`;

  // Render camera slots 1..N
  const camContainer = $("mc-camera-slots");
  camContainer.innerHTML = "";
  for (let idx = 0; idx < mcCameraCount; idx++) {
    const camFiles = mcCameraFiles[idx];
    const color = CAM_COLORS[idx % CAM_COLORS.length];
    const card = document.createElement("div");
    card.className = "stem-card";
    card.style.flexDirection = "column";
    card.style.alignItems = "stretch";

    const top = document.createElement("div");
    top.style.display = "flex";
    top.style.justifyContent = "space-between";
    top.style.alignItems = "center";
    top.style.marginBottom = "6px";

    const step = mcSeparateTracks ? 2 : 1;
    const targetLabel = `V${idx * step + 1} / A${idx * step + 1}`;
    const titleWrap = document.createElement("div");
    titleWrap.style.display = "flex";
    titleWrap.style.alignItems = "center";
    titleWrap.innerHTML = `
      <span style="width:9px;height:9px;border-radius:4px;background-color:${color};margin-right:7px;display:inline-block;"></span>
      <span style="font-size:12px;font-weight:700;color:#f8fafc;">Câmera ${idx + 1}</span>
      <span style="font-size:10px;color:#94a3b8;margin-left:6px;">(${targetLabel})</span>
    `;

    const badge = document.createElement("span");
    badge.className = "badge";
    badge.textContent = camFiles.length > 0 ? `${camFiles.length} vídeo(s)` : "Vazia";

    top.appendChild(titleWrap);
    top.appendChild(badge);
    card.appendChild(top);

    if (camFiles.length > 0) {
      const names = document.createElement("div");
      names.style.fontSize = "10px";
      names.style.color = "#cbd5e1";
      names.style.marginBottom = "6px";
      names.textContent = camFiles.map((p) => p.split(/[/\\]/).pop()).join("  •  ");
      card.appendChild(names);
    }

    const rowBtns = document.createElement("div");
    rowBtns.className = "split-tl-row";
    rowBtns.style.marginBottom = "0";

    const pickBtn = document.createElement("div");
    pickBtn.className = "split-tl-btn";
    pickBtn.setAttribute("role", "button");
    pickBtn.style.flex = "1";
    pickBtn.textContent = camFiles.length > 0 ? "+ Adicionar Vídeos..." : "Selecionar Vídeos...";
    pickBtn.addEventListener("click", async () => {
      try {
        const picked = await uxp.storage.localFileSystem.getFileForOpening({
          allowMultiple: true,
          types: ["mp4", "mov", "mxf", "mts", "m2ts", "avi", "mkv", "wav", "mp3", "m4a"],
        });
        const newPaths = extractPickedPaths(picked);
        if (newPaths.length > 0) {
          for (const p of newPaths) {
            if (!mcCameraFiles[idx].includes(p)) mcCameraFiles[idx].push(p);
          }
          renderMulticamFilesUi();
          logMsg(`Câmera ${idx + 1}: ${mcCameraFiles[idx].length} arquivo(s) carregado(s).`, "ok");
        }
      } catch (err) {
        logMsg(err instanceof Error ? err.message : String(err), "err");
      }
    });

    rowBtns.appendChild(pickBtn);

    if (camFiles.length > 0) {
      const clearBtn = document.createElement("div");
      clearBtn.className = "split-tl-btn danger";
      clearBtn.setAttribute("role", "button");
      clearBtn.style.flex = "0.28";
      clearBtn.textContent = "Limpar";
      clearBtn.addEventListener("click", () => {
        mcCameraFiles[idx] = [];
        renderMulticamFilesUi();
      });
      rowBtns.appendChild(clearBtn);
    }

    card.appendChild(rowBtns);
    camContainer.appendChild(card);
  }

  // Render external audio slots
  const audioContainer = $("mc-audio-slots");
  audioContainer.innerHTML = "";
  if (mcExternalAudioFiles.length === 0) {
    const empty = document.createElement("div");
    empty.style.fontSize = "11px";
    empty.style.color = "#64748b";
    empty.style.padding = "6px 4px";
    empty.textContent =
      "Nenhum áudio externo selecionado (se não houver, a Câmera 1 será usada como Mestre).";
    audioContainer.appendChild(empty);
  } else {
    mcExternalAudioFiles.forEach((p, idx) => {
      const row = document.createElement("div");
      row.className = "stem-card";
      const info = document.createElement("div");
      info.className = "stem-info";
      info.innerHTML = `
        <span class="stem-title">Áudio Externo #${idx + 1} (A${mcCameraCount + 1})</span>
        <span class="stem-file">${p.split(/[/\\]/).pop()}</span>
      `;
      const remBtn = document.createElement("div");
      remBtn.className = "tl-mini-btn";
      remBtn.setAttribute("role", "button");
      remBtn.style.borderColor = "#881337";
      remBtn.style.color = "#fda4af";
      remBtn.textContent = "Remover";
      remBtn.addEventListener("click", () => {
        mcExternalAudioFiles.splice(idx, 1);
        renderMulticamFilesUi();
      });
      row.appendChild(info);
      row.appendChild(remBtn);
      audioContainer.appendChild(row);
    });
  }
}

type MulticamModalStatus = "loading" | "success" | "error";

interface MulticamModalItemRow {
  trackBadge: string;
  name: string;
  statusText: string;
  statusColor?: string;
}

function startMcSpinnerAnimation(): void {
  if (mcSyncAnimFrameId !== null) return;
  const tick = () => {
    mcSyncAnimAngle = (mcSyncAnimAngle + 5.2) % 360;
    const outer = document.getElementById("mc-ring-outer");
    const inner = document.getElementById("mc-ring-inner");
    const btnFilesArc = document.getElementById("mc-btn-files-arc");
    const btnTlArc = document.getElementById("mc-btn-tl-arc");
    const btnWzArc = document.getElementById("mc-btn-wz-arc");
    outer?.setAttribute("transform", `rotate(${mcSyncAnimAngle.toFixed(1)} 44 44)`);
    inner?.setAttribute("transform", `rotate(${((-mcSyncAnimAngle * 1.45) % 360).toFixed(1)} 44 44)`);
    btnFilesArc?.setAttribute("transform", `rotate(${((mcSyncAnimAngle * 1.3) % 360).toFixed(1)} 12 12)`);
    btnTlArc?.setAttribute("transform", `rotate(${((mcSyncAnimAngle * 1.3) % 360).toFixed(1)} 12 12)`);
    btnWzArc?.setAttribute("transform", `rotate(${((mcSyncAnimAngle * 1.3) % 360).toFixed(1)} 12 12)`);
    mcSyncAnimFrameId = window.requestAnimationFrame(tick);
  };
  mcSyncAnimFrameId = window.requestAnimationFrame(tick);
}

function stopMcSpinnerAnimation(): void {
  if (mcSyncAnimFrameId !== null) {
    window.cancelAnimationFrame(mcSyncAnimFrameId);
    mcSyncAnimFrameId = null;
  }
}

function setMulticamButtonAnimating(
  target: "files" | "timeline" | "widezoom",
  animating: boolean,
  pct = 0
): void {
  const btnId =
    target === "files"
      ? "btn-mc-sync-files"
      : target === "timeline"
        ? "btn-mc-sync"
        : "btn-mc-wz-apply";
  const icoId =
    target === "files"
      ? "mc-btn-files-ico"
      : target === "timeline"
        ? "mc-btn-tl-ico"
        : "mc-btn-wz-ico";
  const spinId =
    target === "files"
      ? "mc-btn-files-spin"
      : target === "timeline"
        ? "mc-btn-tl-spin"
        : "mc-btn-wz-spin";
  const labelId =
    target === "files"
      ? "mc-btn-files-label"
      : target === "timeline"
        ? "mc-btn-tl-label"
        : "mc-btn-wz-label";
  const idleText =
    target === "files"
      ? "Sincronizar Câmeras & Áudios Agora"
      : target === "timeline"
        ? "Alinhar Faixas na Timeline"
        : "Aplicar Zoom Suave na Câmera Aberta";
  const busyPrefix = target === "widezoom" ? "APLICANDO ZOOM" : "SINCRONIZANDO";

  const btn = $(btnId);
  btn.classList.remove("disabled");
  btn.classList.toggle("syncing", animating);
  $(icoId).style.display = animating ? "none" : "inline-flex";
  $(spinId).style.display = animating ? "inline-flex" : "none";
  $(labelId).textContent = animating
    ? `${busyPrefix}... ${Math.max(1, Math.round(pct))}%`
    : idleText;
}

function setMulticamSyncModalState(opts: {
  open: boolean;
  status: MulticamModalStatus;
  progress?: number;
  title?: string;
  subtitle?: string;
  items?: MulticamModalItemRow[];
  statsText?: string;
  closeLabel?: string;
}): void {
  const modal = $("mc-sync-modal");
  if (!opts.open) {
    stopMcSpinnerAnimation();
    modal.classList.remove("open");
    return;
  }

  const card = $("mc-sync-modal-card");
  const svgLoading = $("mc-sync-svg-loading");
  const icoOk = $("mc-sync-ico-ok");
  const icoErr = $("mc-sync-ico-err");
  const titleEl = $("mc-sync-modal-title");
  const subEl = $("mc-sync-modal-subtitle");
  const itemsEl = $("mc-sync-modal-items");
  const statsEl = $("mc-sync-modal-stats");
  const cancelBtn = $("btn-mc-sync-cancel");
  const closeBtn = $("btn-mc-sync-modal-close");

  card.classList.remove("success", "warn");
  if (opts.status === "loading") {
    card.style.borderColor = "#F59E0B";
    svgLoading.style.display = "flex";
    icoOk.style.display = "none";
    icoErr.style.display = "none";
    cancelBtn.style.display = "flex";
    cancelBtn.classList.remove("disabled");
    const cancelSpan = cancelBtn.querySelector("span");
    if (cancelSpan) cancelSpan.textContent = "Parar Sincronização";
    closeBtn.style.display = "none";
    const pct = Math.max(0, Math.min(100, opts.progress ?? 0));
    const dashTotal = 226.2;
    const progCircle = document.getElementById("mc-ring-progress");
    progCircle?.setAttribute("stroke-dashoffset", String((dashTotal * (1 - pct / 100)).toFixed(2)));
    const pctTextEl = document.getElementById("mc-sync-ring-pct");
    if (pctTextEl) pctTextEl.textContent = `${Math.round(pct)}%`;
    startMcSpinnerAnimation();
  } else if (opts.status === "success") {
    stopMcSpinnerAnimation();
    card.classList.add("success");
    card.style.borderColor = "#10b981";
    svgLoading.style.display = "none";
    icoOk.style.display = "flex";
    icoErr.style.display = "none";
    cancelBtn.style.display = "none";
    closeBtn.style.display = "flex";
    closeBtn.style.backgroundColor = "#059669";
    closeBtn.style.borderColor = "#6ee7b7";
    closeBtn.textContent = opts.closeLabel || "OK, Concluir";
  } else {
    stopMcSpinnerAnimation();
    card.classList.add("warn");
    card.style.borderColor = "#f43f5e";
    svgLoading.style.display = "none";
    icoOk.style.display = "none";
    icoErr.style.display = "flex";
    cancelBtn.style.display = "none";
    closeBtn.style.display = "flex";
    closeBtn.style.backgroundColor = "#9f1239";
    closeBtn.style.borderColor = "#fda4af";
    closeBtn.textContent = opts.closeLabel || "Fechar";
  }

  if (opts.title) titleEl.textContent = opts.title;
  if (opts.subtitle) subEl.textContent = opts.subtitle;

  if (opts.items && opts.items.length > 0) {
    const prevScroll = itemsEl.scrollTop;
    itemsEl.style.display = "block";
    itemsEl.innerHTML = opts.items
      .map(
        (it) => `
          <div class="mc-sync-item-row">
            <div style="display:flex;align-items:center;min-width:0;flex:1;margin-right:6px;">
              <span class="badge cyan" style="margin-right:6px;padding:1px 5px;font-size:9.5px;flex-shrink:0;">${escapeHtml(it.trackBadge)}</span>
              <span style="color:#f1f5f9;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(it.name)}</span>
            </div>
            <span style="font-size:10px;font-weight:700;color:${it.statusColor || "#67e8f9"};flex-shrink:0;">${escapeHtml(it.statusText)}</span>
          </div>
        `
      )
      .join("");
    itemsEl.scrollTop = prevScroll;
  } else if (opts.status !== "loading") {
    itemsEl.style.display = "none";
  }

  if (opts.statsText) {
    statsEl.style.display = "block";
    statsEl.textContent = opts.statsText;
    if (opts.status === "error") {
      statsEl.style.color = "#fecdd3";
      statsEl.style.borderColor = "#9f1239";
      statsEl.style.backgroundColor = "#2a0e18";
    } else {
      statsEl.style.color = "#6ee7b7";
      statsEl.style.borderColor = "#065f46";
      statsEl.style.backgroundColor = "#061a14";
    }
  } else {
    statsEl.style.display = "none";
  }

  modal.classList.add("open");
}

async function runCancellableMulticamJob(opts: {
  targetBtn: "files" | "timeline";
  referenceTrackIndex: number;
  clips: Array<{
    id: string;
    name: string;
    trackIndex: number;
    mediaPath: string;
    inSeconds: number;
    outSeconds: number;
    sequenceStartSeconds: number;
  }>;
  sequentialReferenceFromDisk?: boolean;
  refLabel: string;
  trackBadgeForClip: (clip: { trackIndex: number }) => string;
}) {
  mcSyncAbortFlag = false;
  mcSyncActiveJobId = null;

  const started = await startMulticamJobOnEngine({
    referenceTrackIndex: opts.referenceTrackIndex,
    clips: opts.clips,
    sequentialReferenceFromDisk: opts.sequentialReferenceFromDisk,
    useXmlTimeFallback: mcUseXmlFallback,
  });
  mcSyncActiveJobId = started.jobId;

  while (true) {
    if (mcSyncAbortFlag) {
      throw new Error("Sincronização cancelada pelo usuário.");
    }

    const st = await getMulticamJobStatusOnEngine(started.jobId);
    if (mcSyncAbortFlag || st.status === "cancelled") {
      throw new Error("Sincronização cancelada pelo usuário.");
    }

    const decodedSet = new Set(st.decodedClipIds || []);
    const alignedSet = new Set(st.alignedClipIds || []);

    setMulticamButtonAnimating(opts.targetBtn, true, st.progress);
    setGlobalLoader(true, st.stage || "Sincronizando câmeras...", st.progress);

    const rows: MulticamModalItemRow[] = opts.clips.map((c) => {
      const isMaster = c.trackIndex === opts.referenceTrackIndex;
      let statusText = "Na fila";
      let statusColor = "#94a3b8";
      if (st.activeClipId === c.id) {
        statusText = decodedSet.has(c.id) ? "Alinhando..." : "Lendo áudio...";
        statusColor = "#22d3ee";
      } else if (alignedSet.has(c.id)) {
        statusText = isMaster ? "✓ Mestre" : "✓ Analisado";
        statusColor = "#34d399";
      } else if (decodedSet.has(c.id)) {
        statusText = "Áudio lido";
        statusColor = "#a5b4fc";
      }
      return {
        trackBadge: opts.trackBadgeForClip(c),
        name: c.name,
        statusText,
        statusColor,
      };
    });

    setMulticamSyncModalState({
      open: true,
      status: "loading",
      progress: st.progress,
      title: "Sincronizando Câmeras...",
      subtitle: `${st.stage} • Ref: ${opts.refLabel}`,
      items: rows,
    });

    if (st.status === "done" && st.result) {
      mcSyncActiveJobId = null;
      return st.result;
    }
    if (st.status === "error") {
      mcSyncActiveJobId = null;
      throw new Error(st.error || "Falha desconhecida ao sincronizar áudio.");
    }

    await new Promise<void>((resolve) => setTimeout(resolve, 180));
  }
}

async function runMulticamFilesSync(): Promise<void> {
  if (isBusy) return;
  isBusy = true;
  mcSyncAbortFlag = false;
  setMulticamButtonAnimating("files", true, 2);
  setGlobalLoader(true, "Preparando sincronização Multicam...", 2);

  try {
    const clips: Array<{
      id: string;
      name: string;
      trackIndex: number;
      mediaPath: string;
      inSeconds: number;
      outSeconds: number;
      sequenceStartSeconds: number;
    }> = [];
    const diskEntries: MulticamDiskFileEntry[] = [];
    const trackStep = mcSeparateTracks ? 2 : 1;

    for (let camIdx = 0; camIdx < mcCameraCount; camIdx++) {
      mcCameraFiles[camIdx].forEach((filePath, fileIdx) => {
        const id = `CAM${camIdx}_F${fileIdx}`;
        const name = filePath.split(/[/\\]/).pop() || `Câmera ${camIdx + 1}`;
        clips.push({
          id,
          name,
          trackIndex: camIdx,
          mediaPath: filePath,
          inSeconds: 0,
          outSeconds: 0,
          sequenceStartSeconds: 0,
        });
        diskEntries.push({
          id,
          name,
          mediaPath: filePath,
          trackIndex: camIdx,
          isAudioOnly: false,
        });
      });
    }

    const audioTrackIdx = mcCameraCount;
    mcExternalAudioFiles.forEach((filePath, aIdx) => {
      const id = `EXT_AUD_${aIdx}`;
      const name = filePath.split(/[/\\]/).pop() || `Áudio ${aIdx + 1}`;
      clips.push({
        id,
        name,
        trackIndex: audioTrackIdx,
        mediaPath: filePath,
        inSeconds: 0,
        outSeconds: 0,
        sequenceStartSeconds: 0,
      });
      diskEntries.push({
        id,
        name,
        mediaPath: filePath,
        trackIndex: audioTrackIdx,
        isAudioOnly: true,
      });
    });

    if (clips.length < 2) {
      throw new Error(
        "Selecione pelo menos 2 arquivos (ex.: Câmera 1 + Câmera 2, ou Câmera 1 + Áudio da Mesa)."
      );
    }

    // Choose Master track: External Audio if loaded & toggled on; otherwise first camera with files
    let refTrackIndex = -1;
    if (mcExternalAudioFiles.length > 0 && mcUseAudioAsMaster) {
      refTrackIndex = audioTrackIdx;
    } else {
      for (let i = 0; i < mcCameraCount; i++) {
        if (mcCameraFiles[i].length > 0) {
          refTrackIndex = i;
          break;
        }
      }
      if (refTrackIndex < 0 && mcExternalAudioFiles.length > 0) {
        refTrackIndex = audioTrackIdx;
      }
    }

    const refLabel =
      refTrackIndex >= mcCameraCount
        ? `Áudio Mesa (A${refTrackIndex * trackStep + 1})`
        : `Câmera ${refTrackIndex + 1} (V${refTrackIndex * trackStep + 1})`;

    const online = await refreshEngineStatus();
    if (!online) throw new Error("Motor local offline.");

    logMsg(
      `Sincronizando ${clips.length} arquivo(s) usando ${refLabel} como Referência Mestre...`,
      "info"
    );

    const syncRes = await runCancellableMulticamJob({
      targetBtn: "files",
      referenceTrackIndex: refTrackIndex,
      clips,
      sequentialReferenceFromDisk: true,
      refLabel,
      trackBadgeForClip: (c) =>
        c.trackIndex >= mcCameraCount
          ? `A${c.trackIndex * trackStep + 1}`
          : `V${c.trackIndex * trackStep + 1}/A${c.trackIndex * trackStep + 1}`,
    });

    setMulticamSyncModalState({
      open: true,
      status: "loading",
      progress: 98,
      title: "Montando Faixas no Premiere...",
      subtitle: mcSeparateTracks
        ? "Posicionando câmeras e áudios em faixas separadas com espaço entre si..."
        : "Inserindo clipes sincronizados na sequência...",
      items: syncRes.results.map((r) => ({
        trackBadge:
          r.trackIndex >= mcCameraCount
            ? `A${r.trackIndex * trackStep + 1}`
            : `V${r.trackIndex * trackStep + 1}/A${r.trackIndex * trackStep + 1}`,
        name: r.name,
        statusText: r.matched ? `${r.confidence}% OK` : "Sem match",
        statusColor: r.matched ? "#34d399" : "#fbbf24",
      })),
    });

    const placed = await placeSyncedMulticamFilesOnPremiere({
      destination: mcDestination,
      files: diskEntries,
      syncedResults: syncRes.results,
      separateTracks: mcSeparateTracks,
      isolateUnsynced: true,
      markUnsyncedLayer: mcIsolateUnsyncedLayer,
    });

    // Display results in Tab 5 files results container
    const resList = $("mc-files-results-list");
    resList.innerHTML = "";
    for (const r of syncRes.results) {
      const row = document.createElement("div");
      row.className = "stem-card";
      const trackNum = r.trackIndex * placed.trackStep + 1;
      const trackName =
        r.trackIndex >= mcCameraCount
          ? `Áudio Mesa (A${trackNum})`
          : `Câm ${r.trackIndex + 1} (V${trackNum}/A${trackNum})`;
      const badgeClass = r.matched ? "badge-sync-ok" : "badge-sync-warn";
      const badgeText = r.matched ? `${r.confidence}% • OK` : "Separado • NÃO SINCRONIZADO";
      row.innerHTML = `
        <div class="stem-info">
          <span class="stem-title">${trackName}: ${r.name}</span>
          <span class="stem-file">${r.note} • entra em ${formatTime(r.newStartSeconds)}</span>
        </div>
        <span class="${badgeClass}">${badgeText}</span>
      `;
      resList.appendChild(row);
    }

    const destMsg =
      mcDestination === "new-sequence"
        ? `Sequência "${placed.sequenceName}" aberta no Programa`
        : `Timeline "${placed.sequenceName}"`;

    setMulticamSyncModalState({
      open: true,
      status: "success",
      title: "Câmeras sincronizadas com sucesso!",
      subtitle: `${placed.placedCount} arquivo(s) posicionado(s) e alinhados por áudio em ${destMsg}.`,
      items: syncRes.results.map((r) => {
        const tNum = r.trackIndex * placed.trackStep + 1;
        return {
          trackBadge: r.trackIndex >= mcCameraCount ? `A${tNum}` : `V${tNum}/A${tNum}`,
          name: r.name,
          statusText: `${r.confidence}% • ${formatTime(r.newStartSeconds)}`,
          statusColor: r.matched ? "#34d399" : "#fbbf24",
        };
      }),
      statsText: `${placed.placedCount} clipe(s) • Referência: ${refLabel}${
        mcSeparateTracks ? " • Faixas separadas" : ""
      }${
        placed.unsyncedCount > 0
          ? ` • ${placed.unsyncedCount} separado(s)${
              placed.unsyncedLayerPlaced ? ' com camada "NÃO SINCRONIZADO"' : ""
            }`
          : ""
      }`,
      closeLabel: "OK, Concluir",
    });

    logMsg(
      `Multicam pronto! ${placed.placedCount} clipe(s) na timeline (${destMsg})${
        placed.unsyncedCount > 0 ? ` • ${placed.unsyncedCount} separado(s) como NÃO SINCRONIZADO` : ""
      }.`,
      "ok"
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const wasCancelled = mcSyncAbortFlag || msg.toLowerCase().includes("cancelada");
    setMulticamSyncModalState({
      open: true,
      status: "error",
      title: wasCancelled ? "Sincronização interrompida" : "Erro na sincronização Multicam",
      subtitle: wasCancelled
        ? "Você parou a sincronização antes da conclusão. Nenhuma alteração incompleta foi aplicada."
        : "Não foi possível concluir a sincronização de todas as câmeras:",
      statsText: wasCancelled ? "Interrompido pelo usuário" : msg,
      closeLabel: "Fechar",
    });
    logMsg(msg, wasCancelled ? "info" : "err");
  } finally {
    mcSyncActiveJobId = null;
    setGlobalLoader(false);
    setMulticamButtonAnimating("files", false);
    isBusy = false;
  }
}

async function runMulticamScan(): Promise<void> {
  if (isBusy) return;
  isBusy = true;
  setBtnDisabled("btn-mc-scan", true);
  try {
    const scan = await scanSequenceForMulticam();
    lastMulticamScan = scan;
    $("mc-results-list").innerHTML = "";
    renderMulticamScanUi(scan);
    logMsg(
      `Sequência "${scan.sequenceName}" escaneada: ${scan.tracks.length} faixa(s), ${scan.clips.length} clipe(s).`,
      "ok"
    );
  } catch (err) {
    logMsg(err instanceof Error ? err.message : String(err), "err");
  } finally {
    setBtnDisabled("btn-mc-scan", false);
    isBusy = false;
  }
}

async function runMulticamSync(): Promise<void> {
  if (isBusy) return;
  isBusy = true;
  mcSyncAbortFlag = false;
  setMulticamButtonAnimating("timeline", true, 2);
  setGlobalLoader(true, "Analisando áudio e sincronizando câmeras Multicam...", 2);

  try {
    const online = await refreshEngineStatus();
    if (!online) throw new Error("Motor local offline.");

    if (!lastMulticamScan) {
      lastMulticamScan = await scanSequenceForMulticam();
      renderMulticamScanUi(lastMulticamScan);
    }

    const refTrackIndex = Number(($("mc-ref-select") as HTMLSelectElement).value);
    const step = mcSeparateTracks ? 2 : 1;

    logMsg(`Analisando waveforms e sincronizando com A${refTrackIndex + 1}...`, "info");

    const syncRes = await runCancellableMulticamJob({
      targetBtn: "timeline",
      referenceTrackIndex: refTrackIndex,
      clips: lastMulticamScan.clips,
      refLabel: `A${refTrackIndex + 1}`,
      trackBadgeForClip: (c) => `A${c.trackIndex + 1}`,
    });

    setMulticamSyncModalState({
      open: true,
      status: "loading",
      progress: 98,
      title: "Movendo Faixas na Timeline...",
      subtitle: mcSeparateTracks
        ? "Alinhando no tempo e separando faixas com espaço..."
        : "Movendo clipes sincronizados na sequência...",
      items: syncRes.results.map((r) => ({
        trackBadge: `V${r.trackIndex * step + 1}/A${r.trackIndex * step + 1}`,
        name: r.name,
        statusText: `${r.confidence}% OK`,
        statusColor: r.matched ? "#34d399" : "#fbbf24",
      })),
    });

    const moved = await applyMulticamSyncToTimeline(lastMulticamScan, syncRes.results, {
      separateTracks: mcSeparateTracks,
      isolateUnsynced: true,
      markUnsyncedLayer: mcIsolateUnsyncedLayer,
    });
    renderMulticamSyncResults(syncRes.results);

    setMulticamSyncModalState({
      open: true,
      status: "success",
      title: "Câmeras sincronizadas com sucesso!",
      subtitle: `${syncRes.syncedCount} clipe(s) sincronizado(s) na sequência "${lastMulticamScan.sequenceName}".`,
      items: syncRes.results.map((r) => {
        const sign = r.deltaSeconds > 0 ? "+" : "";
        return {
          trackBadge: `V${r.trackIndex * step + 1}/A${r.trackIndex * step + 1}`,
          name: r.name,
          statusText: r.matched
            ? `${r.confidence}% (${sign}${r.deltaSeconds.toFixed(2)}s)`
            : "Separado (NÃO SINCRONIZADO)",
          statusColor: r.matched ? "#34d399" : "#fbbf24",
        };
      }),
      statsText: `${moved.movedAudioCount} áudios e ${moved.movedVideoCount} vídeos alinhados${
        moved.separatedTracks ? " • Faixas separadas" : ""
      }${
        moved.unsyncedCount > 0
          ? ` • ${moved.unsyncedCount} separado(s)${
              moved.unsyncedLayerPlaced ? ' com camada "NÃO SINCRONIZADO"' : ""
            }`
          : ""
      }`,
      closeLabel: "OK, Concluir",
    });

    logMsg(
      `Multicam concluído! ${syncRes.syncedCount} sincronizado(s)${
        moved.unsyncedCount > 0 ? ` • ${moved.unsyncedCount} separado(s) como NÃO SINCRONIZADO` : ""
      }.`,
      "ok"
    );
    lastMulticamScan = null; // Force fresh scan positions on next run
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const wasCancelled = mcSyncAbortFlag || msg.toLowerCase().includes("cancelada");
    setMulticamSyncModalState({
      open: true,
      status: "error",
      title: wasCancelled ? "Sincronização interrompida" : "Erro na sincronização Multicam",
      subtitle: wasCancelled
        ? "Você parou a sincronização antes da conclusão."
        : "Não foi possível alinhar as faixas na timeline:",
      statsText: wasCancelled ? "Interrompido pelo usuário" : msg,
      closeLabel: "Fechar",
    });
    logMsg(msg, wasCancelled ? "info" : "err");
  } finally {
    mcSyncActiveJobId = null;
    setGlobalLoader(false);
    setMulticamButtonAnimating("timeline", false);
    isBusy = false;
  }
}

async function refreshEngineStatus(): Promise<boolean> {
  const health = await checkEngineHealth();
  const pill = $("engine-status-pill");
  const dot = $("engine-dot");
  const text = $("engine-status-text");
  if (health?.ok) {
    pill.classList.add("online");
    dot.classList.add("online");
    text.textContent = health.modelLoaded ? "Motor IA Pronto" : "Motor Online";
    return true;
  }
  pill.classList.remove("online");
  dot.classList.remove("online");
  text.textContent = "Motor Offline";
  return false;
}

async function refreshPremiereContext(): Promise<void> {
  try {
    const ctx = await getActiveContextSummary();
    const projectChanged = ctx.projectName !== currentPremiereProjectName;
    if (projectChanged) {
      currentPremiereProjectName = ctx.projectName;
      renderDownloadQueue();
      void refreshDownloadsList();
      void refreshStemsBinList();
    }
    const key = `${ctx.projectName}::${ctx.sequenceName}::${ctx.selectionName}`;
    if (key === lastPremiereCtxKey) return;
    lastPremiereCtxKey = key;
    lastTimelineSelectionName = ctx.selectionName;
    $("active-project").textContent = ctx.projectName;
    $("active-sequence").textContent = ctx.sequenceName;
    $("active-selection").textContent = ctx.selectionName;
    const aeBadge = document.getElementById("autoedit-sel-badge");
    if (aeBadge) {
      aeBadge.textContent =
        autoEditSourceMode === "external"
          ? `${autoEditExternalFiles.length} TAKE(S) DO PC`
          : ctx.selectionName.toUpperCase();
    }
    updateEqSourceBanner();
  } catch {
    // Ignore transient modal states
  }
}

function setupTabs(): void {
  const groupIds = ["nav-grp-edit", "nav-grp-audio", "nav-grp-video", "nav-grp-media"];
  for (const gid of groupIds) {
    const grpEl = document.getElementById(gid);
    if (grpEl) {
      grpEl.addEventListener("click", () => {
        const target = lastTabByGroup[gid];
        if (target) switchTab(target);
      });
    }
  }
  const ids = [
    "tab-btn-autoedit",
    "tab-btn-stems",
    "tab-btn-bpm",
    "tab-btn-sfx",
    "tab-btn-fx",
    "tab-btn-transitions",
    "tab-btn-overlays",
    "tab-btn-presets",
    "tab-btn-luts",
    "tab-btn-multicam",
    "tab-btn-rotate",
    "tab-btn-stabilize",
    "tab-btn-downloads",
    "tab-btn-speedstudio",
  ];
  for (const id of ids) {
    $(id).addEventListener("click", () => switchTab(id));
  }
}

async function waitForStemsJob(jobId: string) {
  let consecutiveFailures = 0;

  while (true) {
    try {
      const job = await getStemsJobStatus(jobId);
      consecutiveFailures = 0;
      setStemsProgress(true, job.progress, job.stage);

      if (job.status === "done") return job;
      if (job.status === "error") {
        throw new Error(job.error || "Erro desconhecido ao separar stems.");
      }
    } catch (err) {
      consecutiveFailures += 1;
      if (err instanceof Error && !err.message.toLowerCase().includes("network")) {
        throw err;
      }
      if (consecutiveFailures >= 12) {
        throw new Error("Conexão perdida com o motor local após várias tentativas.");
      }
    }

    await new Promise((r) => setTimeout(r, 800));
  }
}

async function sendSelectedStemsToTimeline(onlyImportToBin = false): Promise<void> {
  const session = getActiveSession();
  if (!session) {
    logMsg("Nenhuma faixa separada selecionada.", "err");
    return;
  }

  const chosenStems = session.outputs.filter((o) => session.selectedKeys.has(o.key));
  if (chosenStems.length === 0) {
    logMsg("Marque pelo menos 1 faixa para enviar!", "err");
    return;
  }

  if (onlyImportToBin) {
    try {
      const project = session.timelineClip?.project ?? (await ppro.Project.getActiveProject());
      if (!project) throw new Error("Nenhum projeto ativo no Premiere.");
      const ok = await importFilesIntoDropCutBin(
        project,
        chosenStems.map((s) => stemFxOverrides.get(s.key) ?? s.filePath)
      );
      if (!ok) throw new Error("Falha ao importar arquivos para o projeto.");
      logMsg(`${chosenStems.length} faixa(s) importada(s) no bin "DropCut Stems".`, "ok");
    } catch (err) {
      logMsg(err instanceof Error ? err.message : String(err), "err");
    }
    return;
  }

  await sendSpecificStemsToTimeline(chosenStems, "Faixas juntas na timeline");
}

function switchStemsSubTab(next: "sep" | "player" | "eq"): void {
  stemsSubTab = next;
  $("stems-subtab-sep").classList.toggle("active", next === "sep");
  $("stems-subtab-player").classList.toggle("active", next === "player");
  $("stems-subtab-eq").classList.toggle("active", next === "eq");

  $("stems-view-sep").style.display = next === "sep" ? "flex" : "none";
  $("stems-view-player").style.display = next === "player" ? "flex" : "none";
  $("stems-view-eq").style.display = next === "eq" ? "flex" : "none";

  if (next === "eq") {
    renderEqGraph();
  }
}

function setStemsSourceMode(mode: "bin" | "timeline" | "pc"): void {
  stemsSourceMode = mode;
  $("stems-src-bin").classList.toggle("active", mode === "bin");
  $("stems-src-tl").classList.toggle("active", mode === "timeline");
  $("stems-src-pc").classList.toggle("active", mode === "pc");

  $("stems-bin-box").style.display = mode === "bin" ? "flex" : "none";
  $("stems-tl-box").style.display = mode === "timeline" ? "flex" : "none";
  $("stems-pc-box").style.display = mode === "pc" ? "flex" : "none";
}

function renderStemsBinList(): void {
  const listEl = $("stems-bin-list");
  let filtered = stemsBinItems;
  if (stemsBinFilter === "Áudios") {
    filtered = stemsBinItems.filter((i) => i.isAudio);
  } else if (stemsBinFilter === "Vídeos") {
    filtered = stemsBinItems.filter((i) => !i.isAudio);
  } else if (stemsBinFilter === "DropCut") {
    filtered = stemsBinItems.filter((i) => i.binPath.toLowerCase().includes("dropcut"));
  }

  $("stems-bin-count-badge").textContent = `${filtered.length} ite${filtered.length === 1 ? "m" : "ns"}`;

  if (filtered.length === 0) {
    listEl.innerHTML = `<div class="empty-box" style="padding:10px;">Nenhum arquivo nesta Bin. Importe músicas/vídeos no projeto ou clique em <b>↻ Ler Bins</b>.</div>`;
    return;
  }

  if (!selectedBinMediaPath || !filtered.some((i) => i.mediaPath === selectedBinMediaPath)) {
    selectedBinMediaPath = filtered[0].mediaPath;
  }

  listEl.innerHTML = "";
  for (const item of filtered) {
    const isSel = item.mediaPath === selectedBinMediaPath;
    const card = document.createElement("div");
    card.className = `stem-card${isSel ? " checked" : ""}`;
    card.style.cursor = "pointer";
    card.style.padding = "7px 9px";
    card.style.marginBottom = "4px";

    const left = document.createElement("div");
    left.className = "stem-left";
    left.style.marginRight = "6px";

    const chk = document.createElement("div");
    chk.className = `stem-check-box${isSel ? " on" : ""}`;
    chk.textContent = isSel ? "✓" : "";

    const info = document.createElement("div");
    info.className = "stem-info";
    const title = document.createElement("div");
    title.className = "stem-title";
    title.style.overflow = "hidden";
    title.style.textOverflow = "ellipsis";
    title.style.whiteSpace = "nowrap";
    title.textContent = item.name;
    const meta = document.createElement("div");
    meta.className = "stem-file";
    meta.textContent = `Bin: ${item.binPath}`;
    info.appendChild(title);
    info.appendChild(meta);

    left.appendChild(chk);
    left.appendChild(info);

    const badge = document.createElement("span");
    badge.className = `badge${item.isAudio ? " cyan" : ""}`;
    badge.textContent = `${item.isAudio ? "Áudio" : "Vídeo"} • ${item.ext}`;

    card.appendChild(left);
    card.appendChild(badge);
    card.addEventListener("click", () => {
      selectedBinMediaPath = item.mediaPath;
      renderStemsBinList();
    });
    listEl.appendChild(card);
  }
}

async function refreshStemsBinList(): Promise<void> {
  try {
    const res = await listProjectBinMediaItems();
    stemsBinItems = res.items;
    $("stems-bin-proj-label").textContent = `Bins: ${res.projectName.replace(/\.prproj$/i, "")}`;
    renderStemsBinList();
  } catch {
    // Ignore transient Premiere modal states
  }
}

async function activateNewSession(newSession: StemSession): Promise<void> {
  sessions.unshift(newSession);
  activeSessionId = newSession.id;
  loadedPlayerSessionId = null;
  listenMode = "all";
  stemFxOverrides.clear();
  targetProfiles.clear();
  lastProcessedAudioPath = null;
  $("afx-result-box").style.display = "none";
  $("stems-subtab-count").textContent = `(${newSession.outputs.length})`;
  renderEqGraph();
  updateAudioFxActiveUi(null, null);
  renderTracksSection();
  switchStemsSubTab("player");

  try {
    await loadSessionIntoPlayer(newSession, true);
  } catch {
    // Player preloading is optional
  }
}

async function runTimelineStemSeparation(): Promise<void> {
  if (isBusy) return;
  isBusy = true;
  setBtnDisabled("btn-separate-timeline", true);
  setBtnDisabled("btn-separate-file", true);
  setBtnDisabled("btn-stems-run-bin", true);

  try {
    const online = await refreshEngineStatus();
    if (!online) throw new Error("Motor local offline. Inicie o DropCut Engine.");

    const clip = await getSelectedClipForAudio();
    logMsg(`Clipe: "${clip.clipName}" (${currentStemMode})`, "info");
    setStemsProgress(true, 3, "Enviando áudio para o motor offline...");

    const jobId = await startStemsJob({
      inputPath: clip.mediaPath,
      inSeconds: trimToClip ? clip.inPointSeconds : undefined,
      outSeconds: trimToClip ? clip.outPointSeconds : undefined,
      mode: currentStemMode,
      overlap: fastMode ? 0.05 : 0.25,
    });

    const finished = await waitForStemsJob(jobId);
    if (!finished.outputs || finished.outputs.length === 0) {
      throw new Error("Nenhum arquivo stem foi gerado.");
    }

    await activateNewSession({
      id: finished.id,
      title: clip.clipName,
      mode: currentStemMode,
      outputDir: finished.outputDir || "",
      outputs: finished.outputs,
      selectedKeys: new Set(finished.outputs.map((o) => o.key)),
      timelineClip: clip,
    });

    setStemsProgress(true, 100, "Pronto! Ouça, equalize ou envie para timeline.");
    logMsg(`Separação concluída (${finished.outputs.length} faixas) logo abaixo!`, "ok");
  } catch (err) {
    logMsg(err instanceof Error ? err.message : String(err), "err");
  } finally {
    setBtnDisabled("btn-separate-timeline", false);
    setBtnDisabled("btn-separate-file", false);
    setBtnDisabled("btn-stems-run-bin", false);
    isBusy = false;
  }
}

async function runSeparationOnLocalFile(
  nativePath: string,
  modeOverride?: StemMode
): Promise<void> {
  if (isBusy) return;
  isBusy = true;
  setBtnDisabled("btn-separate-timeline", true);
  setBtnDisabled("btn-separate-file", true);
  setBtnDisabled("btn-stems-run-bin", true);

  const chosenMode = modeOverride ?? currentStemMode;
  try {
    const online = await refreshEngineStatus();
    if (!online) throw new Error("Motor local offline. Inicie o DropCut Engine.");

    const fileName = nativePath.split(/[/\\]/).pop() || "Arquivo";
    logMsg(`Separando arquivo (${chosenMode}): ${fileName}`, "info");
    setStemsProgress(true, 3, "Iniciando separação do arquivo...");

    const jobId = await startStemsJob({
      inputPath: nativePath,
      mode: chosenMode,
      overlap: fastMode ? 0.05 : 0.25,
    });

    const finished = await waitForStemsJob(jobId);
    if (!finished.outputs || finished.outputs.length === 0) {
      throw new Error("Nenhum arquivo stem foi gerado.");
    }

    await activateNewSession({
      id: finished.id,
      title: fileName,
      mode: chosenMode,
      outputDir: finished.outputDir || "",
      outputs: finished.outputs,
      selectedKeys: new Set(finished.outputs.map((o) => o.key)),
    });

    setStemsProgress(true, 100, "Pronto! Ouça, equalize ou envie para timeline.");
    logMsg(`${finished.outputs.length} faixa(s) separada(s) em Stems & EQ!`, "ok");
  } catch (err) {
    logMsg(err instanceof Error ? err.message : String(err), "err");
  } finally {
    setBtnDisabled("btn-separate-timeline", false);
    setBtnDisabled("btn-separate-file", false);
    setBtnDisabled("btn-stems-run-bin", false);
    isBusy = false;
  }
}

async function runFileStemSeparation(): Promise<void> {
  if (isBusy) return;
  const picked = await uxp.storage.localFileSystem.getFileForOpening({
    types: ["wav", "mp3", "m4a", "aac", "mp4", "mov", "mkv"],
    allowMultiple: false,
  });
  const nativePath = extractPickedPaths(picked)[0];
  if (!nativePath) return;
  await runSeparationOnLocalFile(nativePath);
}

function setDownloadProgress(visible: boolean, pct = 0, stage = ""): void {
  const wrap = $("dl-progress-wrap");
  wrap.classList.toggle("visible", visible);
  $("dl-progress-fill").style.width = `${Math.max(0, Math.min(100, pct))}%`;
  $("dl-progress-stage").textContent = stage;
  $("dl-progress-pct").textContent = `${Math.round(pct)}%`;
  setGlobalLoader(visible, stage || "Baixando mídia...", pct);
}

function renderDownloadQueue(): void {
  const queueEl = $("dl-queue-list");
  const clearBtn = $("btn-dl-clear-queue");
  const visibleQueue = dlShowAllProjects
    ? dlQueue
    : dlQueue.filter(
        (q) =>
          !currentPremiereProjectName ||
          !q.projectName ||
          q.projectName === currentPremiereProjectName
      );

  const hasCompletedOrError = visibleQueue.some((q) => q.status === "done" || q.status === "error");
  clearBtn.style.display = hasCompletedOrError ? "inline-flex" : "none";

  if (visibleQueue.length === 0) {
    queueEl.style.display = "none";
    queueEl.innerHTML = "";
    return;
  }

  queueEl.style.display = "flex";
  queueEl.innerHTML = "";

  visibleQueue.forEach((item, idx) => {
    const card = document.createElement("div");
    card.className = "stem-card";
    card.style.flexDirection = "column";
    card.style.alignItems = "stretch";
    card.style.borderColor =
      item.status === "error"
        ? "rgba(239, 68, 68, 0.55)"
        : item.status === "done"
          ? "rgba(16, 185, 129, 0.45)"
          : "rgba(245, 158, 11, 0.45)";

    const statusBadgeText =
      item.status === "done"
        ? `✓ ${item.subFolder}/`
        : item.status === "error"
          ? "✕ Erro"
          : item.status === "queued"
            ? `#${idx + 1} Na fila`
            : `${Math.round(item.progress)}%`;

    const badgeColor =
      item.status === "done"
        ? "border-color:#10b981;color:#34d399;background-color:rgba(16,185,129,0.12);"
        : item.status === "error"
          ? "border-color:#ef4444;color:#fca5a5;background-color:rgba(239,68,68,0.12);"
          : "border-color:#f59e0b;color:#fbbf24;background-color:rgba(245,158,11,0.12);";

    const top = document.createElement("div");
    top.style.display = "flex";
    top.style.justifyContent = "space-between";
    top.style.alignItems = "center";
    top.style.marginBottom = "4px";

    const titleSpan = document.createElement("span");
    titleSpan.className = "stem-title";
    titleSpan.style.overflow = "hidden";
    titleSpan.style.textOverflow = "ellipsis";
    titleSpan.style.whiteSpace = "nowrap";
    titleSpan.style.maxWidth = "210px";
    titleSpan.textContent = `#${idx + 1} ${item.title}`;

    const rightSpan = document.createElement("span");
    rightSpan.className = "badge";
    rightSpan.setAttribute("style", badgeColor);
    rightSpan.textContent = `${item.platform} • ${item.isAudio ? "Áudio" : "Vídeo"} • ${statusBadgeText}`;

    top.appendChild(titleSpan);
    top.appendChild(rightSpan);
    card.appendChild(top);

    const stageLine = document.createElement("div");
    stageLine.style.fontSize = "10px";
    stageLine.style.color = item.status === "error" ? "#fca5a5" : "#9ca3af";
    stageLine.style.marginBottom = item.status === "downloading" || item.status === "converting" ? "5px" : "0";
    stageLine.textContent = item.status === "error" ? item.error || "Falha no download" : item.stage;
    card.appendChild(stageLine);

    if (item.status === "downloading" || item.status === "converting") {
      const track = document.createElement("div");
      track.className = "progress-track";
      track.style.marginBottom = "0";
      const fill = document.createElement("div");
      fill.className = "progress-fill";
      fill.style.width = `${Math.max(4, Math.min(100, item.progress))}%`;
      track.appendChild(fill);
      card.appendChild(track);
    }

    if (item.status === "error" || item.status === "done") {
      const row = document.createElement("div");
      row.className = "split-tl-row";
      row.style.marginTop = "5px";
      row.style.marginBottom = "0";

      if (item.status === "error") {
        const retryBtn = document.createElement("div");
        retryBtn.className = "split-tl-btn";
        retryBtn.setAttribute("role", "button");
        retryBtn.textContent = "↻ Tentar Novamente";
        retryBtn.addEventListener("click", () => {
          item.status = "queued";
          item.progress = 2;
          item.stage = `Aguardando na fila -> ${item.subFolder}/`;
          item.error = undefined;
          renderDownloadQueue();
          void processDownloadQueue();
        });
        row.appendChild(retryBtn);
      }

      const removeBtn = document.createElement("div");
      removeBtn.className = "split-tl-btn danger";
      removeBtn.setAttribute("role", "button");
      removeBtn.style.flex = "0.45";
      removeBtn.textContent = "Remover";
      removeBtn.addEventListener("click", () => {
        dlQueue = dlQueue.filter((q) => q.queueId !== item.queueId);
        renderDownloadQueue();
      });
      row.appendChild(removeBtn);
      card.appendChild(row);
    }

    queueEl.appendChild(card);
  });
}

async function refreshDownloadsList(): Promise<void> {
  try {
    const res = await listDownloadsOnEngine(customDownloadDir, {
      projectName: currentPremiereProjectName,
      includeAllProjects: dlShowAllProjects,
    });
    downloadedItems = res.items;
    $("dl-engine-badge").textContent = res.ytDlpReady
      ? "YT • TT • IG • SPOTIFY PRONTO"
      : "YT-DLP AUSENTE";
    $("dl-history-title").textContent = dlShowAllProjects
      ? "Fila & Baixados (Todos Projetos)"
      : `Fila & Baixados (${res.projectFolder})`;
    const scopePill = $("btn-dl-scope-all");
    scopePill.textContent = dlShowAllProjects ? "Todos Projetos" : `Só ${res.projectFolder}`;
    scopePill.style.borderColor = dlShowAllProjects ? "#F59E0B" : "#333846";
    scopePill.style.color = dlShowAllProjects ? "#FBBF24" : "#9CA3AF";
    const hintEl = $("dl-folder-hint");
    hintEl.textContent = `📁 Pasta do projeto "${res.projectFolder}": Áudios/ e Vídeos/`;
    hintEl.title = `Base: ${res.projectScopeDir}\nÁudios: ${res.audioDir}\nVídeos: ${res.videoDir}`;
    renderDownloadsList();
  } catch (err) {
    logMsg(err instanceof Error ? err.message : String(err), "err");
  }
}

async function sendDownloadedFileToPremiereBin(filePath: string, title: string): Promise<void> {
  const project = await ppro.Project.getActiveProject();
  if (!project) throw new Error("Nenhum projeto ativo no Premiere.");
  const ok = await importFilesIntoDropCutBin(project, [filePath], "DropCut Downloads");
  if (!ok) throw new Error("Falha ao importar para a aba Projeto/Compartilhamento.");
  logMsg(`"${title}" salvo na aba Projeto/Compartilhamento (bin "DropCut Downloads")!`, "ok");
}

function renderDownloadQualityPills(): void {
  const container = $("dl-quality-pills");
  if (!pendingDownloadPreview) {
    container.innerHTML = "";
    return;
  }

  const options =
    dlSelectedKind === "audio"
      ? pendingDownloadPreview.audioOptions
      : pendingDownloadPreview.videoOptions;

  if (!options.some((o) => o.id === dlSelectedFormat)) {
    dlSelectedFormat = options[0]?.id ?? (dlSelectedKind === "audio" ? "audio-wav" : "video-best");
  }

  container.innerHTML = "";
  for (const opt of options) {
    const pill = document.createElement("div");
    pill.className = `preset-pill${dlSelectedFormat === opt.id ? " active" : ""}`;
    pill.setAttribute("role", "button");
    pill.textContent = opt.label;
    pill.addEventListener("click", () => {
      dlSelectedFormat = opt.id;
      renderDownloadQualityPills();
    });
    container.appendChild(pill);
  }
}

function renderDownloadPreviewCard(): void {
  const card = $("dl-preview-card");
  if (!pendingDownloadPreview) {
    card.style.display = "none";
    return;
  }

  const pv = pendingDownloadPreview;
  card.style.display = "flex";
  $("dl-prev-platform").textContent = pv.platform;
  $("dl-prev-dur").textContent = pv.durationSeconds > 0 ? formatTime(pv.durationSeconds) : "Curto";
  $("dl-prev-title").textContent = pv.title;
  $("dl-prev-uploader").textContent = pv.uploader;

  const img = $("dl-prev-thumb") as HTMLImageElement;
  if (pv.thumbnail) {
    img.src = pv.thumbnail;
    img.style.display = "block";
  } else {
    img.style.display = "none";
  }

  const noteEl = $("dl-prev-note");
  if (pv.note) {
    noteEl.textContent = pv.note;
    noteEl.style.display = "block";
  } else {
    noteEl.style.display = "none";
  }

  $("dl-kind-audio").classList.toggle("selected", dlSelectedKind === "audio");
  $("dl-kind-video").classList.toggle("selected", dlSelectedKind === "video");
  renderDownloadQualityPills();
}

function renderDownloadsList(): void {
  const list = $("dl-history-list");
  let filtered = downloadedItems;

  if (dlHistoryFilter === "Áudios") {
    filtered = downloadedItems.filter((i) => i.isAudio);
  } else if (dlHistoryFilter === "Vídeos") {
    filtered = downloadedItems.filter((i) => !i.isAudio);
  } else if (dlHistoryFilter !== "Todos") {
    filtered = downloadedItems.filter((i) => i.platform === dlHistoryFilter);
  }

  if (filtered.length === 0) {
    list.innerHTML = `<div class="empty-box">Nenhum download nesta categoria ainda.</div>`;
    return;
  }

  const slice = filtered.slice(0, sfxRenderLimit);
  list.innerHTML = "";
  for (const item of slice) {
    const card = document.createElement("div");
    card.className = "stem-card";
    card.style.flexDirection = "column";
    card.style.alignItems = "stretch";

    const top = document.createElement("div");
    top.style.display = "flex";
    top.style.justifyContent = "space-between";
    top.style.alignItems = "center";
    top.style.marginBottom = "6px";
    const projTag = dlShowAllProjects && item.projectFolder ? `${item.projectFolder}/` : "";
    const subTag = item.subFolder ? `${projTag}${item.subFolder}/ • ` : "";
    top.innerHTML = `
      <span class="stem-title" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:170px;">${item.name}</span>
      <span class="badge">${subTag}${item.platform} • ${item.ext} • ${item.sizeMb}MB</span>
    `;
    card.appendChild(top);

    const actions = document.createElement("div");
    actions.className = "split-tl-row";
    actions.style.marginBottom = "0";

    if (item.isAudio) {
      const isPlayingDl =
        playerState.isPlaying && currentPlayingSinglePath === item.filePath;
      const playBtn = document.createElement("div");
      playBtn.className = "split-tl-btn";
      playBtn.setAttribute("role", "button");
      if (isPlayingDl) {
        playBtn.style.backgroundColor = "#0f2633";
        playBtn.style.borderColor = "#22d3ee";
        playBtn.style.color = "#22d3ee";
      }
      playBtn.textContent = isPlayingDl ? "❚❚ Pausar" : "▶ Ouvir";
      playBtn.addEventListener("click", async () => {
        try {
          await playSingleFileViaEngine(item.filePath, 0, item.name);
          renderDownloadsList();
        } catch (err) {
          logMsg(err instanceof Error ? err.message : String(err), "err");
        }
      });
      actions.appendChild(playBtn);
    }

    const binBtn = document.createElement("div");
    binBtn.className = "split-tl-btn";
    binBtn.setAttribute("role", "button");
    binBtn.textContent = "📁 p/ Bin";
    binBtn.title = 'Importar para a Bin "DropCut Downloads" deste projeto';
    binBtn.addEventListener("click", async () => {
      try {
        await sendDownloadedFileToPremiereBin(item.filePath, item.name);
        void refreshStemsBinList();
      } catch (err) {
        logMsg(err instanceof Error ? err.message : String(err), "err");
      }
    });

    const tlBtn = document.createElement("div");
    tlBtn.className = "split-tl-btn";
    tlBtn.setAttribute("role", "button");
    tlBtn.textContent = "🎬 + Timeline";
    tlBtn.addEventListener("click", async () => {
      try {
        const ok = await placeDownloadedMediaAtPlayhead(item.filePath, item.isAudio);
        if (ok) logMsg(`"${item.name}" inserido no cursor azul!`, "ok");
      } catch (err) {
        logMsg(err instanceof Error ? err.message : String(err), "err");
      }
    });

    const sep2Btn = document.createElement("div");
    sep2Btn.className = "split-tl-btn";
    sep2Btn.setAttribute("role", "button");
    sep2Btn.style.backgroundColor = "#7c3aed";
    sep2Btn.style.borderColor = "#8b5cf6";
    sep2Btn.textContent = "✂ Voz/Beat";
    sep2Btn.addEventListener("click", () => {
      currentStemMode = "2stems";
      $("mode-2stems").classList.add("selected");
      $("mode-4stems").classList.remove("selected");
      renderTrackMap();
      switchTab("tab-btn-stems");
      switchStemsSubTab("sep");
      void runSeparationOnLocalFile(item.filePath, "2stems");
    });

    actions.appendChild(binBtn);
    actions.appendChild(tlBtn);
    actions.appendChild(sep2Btn);
    card.appendChild(actions);
    list.appendChild(card);
  }
}

async function runInspectDownloadUrl(): Promise<void> {
  if (isInspectingDownload) return;
  const rawInput = (($("dl-url-input") as HTMLTextAreaElement).value || "").trim();
  if (!rawInput) {
    logMsg("Cole um link do YouTube, TikTok, Instagram ou Spotify primeiro.", "err");
    return;
  }

  isInspectingDownload = true;
  pendingDownloadPreview = null;
  renderDownloadPreviewCard();
  setBtnDisabled("btn-dl-inspect", true);
  try {
    const online = await refreshEngineStatus();
    if (!online) throw new Error("Motor local offline.");

    logMsg("Buscando prévia e qualidades do link...", "info");
    const preview = await inspectDownloadUrlOnEngine(rawInput);
    pendingDownloadPreview = preview;
    dlSelectedFormat =
      dlSelectedKind === "video"
        ? (preview.videoOptions[0]?.id ?? "video-best")
        : (preview.audioOptions[0]?.id ?? "audio-wav");
    renderDownloadPreviewCard();
    logMsg(`Prévia pronta: "${preview.title}" (${preview.platform})`, "ok");
  } catch (err) {
    pendingDownloadPreview = null;
    renderDownloadPreviewCard();
    logMsg(err instanceof Error ? err.message : String(err), "err");
  } finally {
    setBtnDisabled("btn-dl-inspect", false);
    isInspectingDownload = false;
  }
}

async function processDownloadQueue(): Promise<void> {
  if (dlQueueRunning) return;
  dlQueueRunning = true;

  try {
    while (true) {
      const next = dlQueue.find((q) => q.status === "queued");
      if (!next) break;

      next.status = "downloading";
      next.progress = 5;
      next.stage = `Conectando em ${next.platform}...`;
      renderDownloadQueue();
      setGlobalLoader(true, `[${next.subFolder}] Conectando em ${next.platform}...`, 5);

      try {
        const online = await refreshEngineStatus();
        if (!online) throw new Error("Motor local offline.");

        logMsg(`Iniciando download (${next.format} -> ${next.subFolder}/): ${next.title}`, "info");
        const jobId = await startDownloadOnEngine({
          url: next.url,
          format: next.format,
          platformHint: next.platform,
          titleHint: next.title,
          outputDir: next.outputDir,
          projectName: next.projectName,
        });

        let finishedFile = "";
        let finishedPath = "";
        while (true) {
          const job = await getDownloadJobStatus(jobId);
          next.progress = job.progress;
          next.stage = job.stage;
          if (job.status === "converting") next.status = "converting";
          renderDownloadQueue();
          setGlobalLoader(true, `[${next.subFolder}] ${job.stage}`, job.progress);

          if (job.status === "done") {
            finishedFile = job.fileName || job.filePath || "";
            finishedPath = job.filePath || "";
            break;
          }
          if (job.status === "error") {
            throw new Error(job.error || "Erro desconhecido no download.");
          }
          await new Promise((r) => setTimeout(r, 550));
        }

        next.status = "done";
        next.progress = 100;
        next.fileName = finishedFile;
        next.filePath = finishedPath;
        next.stage = `Concluído em ${next.subFolder}/: ${finishedFile}`;
        renderDownloadQueue();
        await refreshDownloadsList();

        if (next.saveToBin && finishedPath) {
          try {
            await sendDownloadedFileToPremiereBin(finishedPath, next.title);
          } catch (binErr) {
            logMsg(binErr instanceof Error ? binErr.message : String(binErr), "err");
          }
        }

        logMsg(
          `Baixado em ${next.subFolder}/: "${finishedFile}"! Você já pode colar outro link ou usar abaixo.`,
          "ok"
        );
      } catch (err) {
        next.status = "error";
        next.progress = 0;
        next.error = err instanceof Error ? err.message : String(err);
        next.stage = next.error;
        renderDownloadQueue();
        logMsg(`Erro em "${next.title}": ${next.error}`, "err");
      }
    }
  } finally {
    dlQueueRunning = false;
    setDownloadProgress(false, 0, "");
  }
}

async function runConfirmDownload(): Promise<void> {
  if (!pendingDownloadPreview) return;
  const pv = pendingDownloadPreview;
  const isAudio = dlSelectedKind === "audio";
  const subFolder: "Áudios" | "Vídeos" = isAudio ? "Áudios" : "Vídeos";

  dlQueue.unshift({
    queueId: `dlq_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    url: pv.resolvedUrl,
    title: pv.title,
    platform: pv.platform,
    format: dlSelectedFormat,
    isAudio,
    subFolder,
    projectName: currentPremiereProjectName || undefined,
    saveToBin: dlSaveToPremiereBin,
    outputDir: customDownloadDir,
    status: "queued",
    progress: 2,
    stage: `Na fila -> pasta ${subFolder}/`,
  });

  // Clear preview & URL immediately so user can paste the 2nd/3rd video or music right away
  pendingDownloadPreview = null;
  ($("dl-url-input") as HTMLTextAreaElement).value = "";
  renderDownloadPreviewCard();
  renderDownloadQueue();

  void processDownloadQueue();
}

async function runBeatDetection(): Promise<void> {
  if (isBusy) return;
  isBusy = true;
  setBtnDisabled("btn-detect-beats", true);
  setGlobalLoader(true, "Analisando BPM e grade rítmica...");

  try {
    const online = await refreshEngineStatus();
    if (!online) throw new Error("Motor local offline.");

    const clip = await getSelectedClipForAudio();
    const manualRaw = Number(($("manual-bpm-input") as HTMLInputElement).value.replace(",", ".").trim());
    const manualBpm = Number.isFinite(manualRaw) && manualRaw >= 50 && manualRaw <= 220 ? manualRaw : undefined;

    logMsg(`Calculando grade rítmica de "${clip.clipName}"...`, "info");
    const result = await detectBeatsOnEngine({
      inputPath: clip.mediaPath,
      inSeconds: clip.inPointSeconds,
      outSeconds: clip.outPointSeconds,
      sensitivity: beatSensitivityPct / 100,
      onlyDrops,
      subdivision: beatSubdivision,
      manualBpm,
    });

    $("bpm-badge").textContent = result.bpm > 0 ? `${result.bpm} BPM` : "-- BPM";

    const added = await addBeatMarkersToSequence({
      project: clip.project,
      sequence: clip.sequence,
      offsetSeconds: clip.startTime.seconds,
      beats: result.beats,
    });

    logMsg(`Grade ${result.bpm} BPM: ${added} marcador(es) criados!`, "ok");
  } catch (err) {
    logMsg(err instanceof Error ? err.message : String(err), "err");
  } finally {
    setGlobalLoader(false);
    setBtnDisabled("btn-detect-beats", false);
    isBusy = false;
  }
}

function bindToggle(
  rowId: string,
  switchId: string,
  initial: boolean,
  onChange: (val: boolean) => void
): void {
  let state = initial;
  $(switchId).classList.toggle("on", state);
  $(rowId).addEventListener("click", () => {
    state = !state;
    $(switchId).classList.toggle("on", state);
    onChange(state);
  });
}

function renderTrackMap(): void {
  const grid = $("track-map-grid");

  const entries: Array<{ key: StemOutput["key"]; label: string; track: string; color: string }> =
    currentStemMode === "2stems"
      ? [
          { key: "vocals", label: "Voz (Vocal)", track: "A2", color: "#67e8f9" },
          { key: "instrumental", label: "Instrumental", track: "A3", color: "#d8b4fe" },
        ]
      : [
          { key: "vocals", label: "Voz (Vocal)", track: "A2", color: "#67e8f9" },
          { key: "drums", label: "Bateria", track: "A3", color: "#fcd34d" },
          { key: "bass", label: "Baixo", track: "A4", color: "#fda4af" },
          { key: "other", label: "Instrumentos", track: "A5", color: "#d8b4fe" },
        ];

  grid.innerHTML = entries
    .map(
      (e) => `
      <div class="track-chip" style="color:${e.color};">
        <div class="track-chip-left">
          ${getStemIconBadgeHtml(e.key)}
          <span>${e.label}</span>
        </div>
        <span class="track-num">${e.track}</span>
      </div>
    `
    )
    .join("");
}

function setupControls(): void {
  $("mode-2stems").addEventListener("click", () => {
    currentStemMode = "2stems";
    $("mode-2stems").classList.add("selected");
    $("mode-4stems").classList.remove("selected");
    renderTrackMap();
  });

  $("mode-4stems").addEventListener("click", () => {
    currentStemMode = "4stems";
    $("mode-4stems").classList.add("selected");
    $("mode-2stems").classList.remove("selected");
    renderTrackMap();
  });

  $("speed-fast").addEventListener("click", () => {
    fastMode = true;
    $("speed-fast").classList.add("selected");
    $("speed-hq").classList.remove("selected");
  });

  $("speed-hq").addEventListener("click", () => {
    fastMode = false;
    $("speed-hq").classList.add("selected");
    $("speed-fast").classList.remove("selected");
  });

  const subIds: Array<[string, "beat" | "half" | "bar"]> = [
    ["sub-beat", "beat"],
    ["sub-half", "half"],
    ["sub-bar", "bar"],
  ];
  for (const [id, val] of subIds) {
    $(id).addEventListener("click", () => {
      beatSubdivision = val;
      for (const [other] of subIds) $(other).classList.toggle("selected", other === id);
    });
  }

  $("btn-tap-bpm").addEventListener("click", () => {
    const now = Date.now();
    if (tapTimestamps.length > 0 && now - tapTimestamps[tapTimestamps.length - 1] > 2500) {
      tapTimestamps.length = 0;
    }
    tapTimestamps.push(now);
    if (tapTimestamps.length > 8) tapTimestamps.shift();
    if (tapTimestamps.length >= 3) {
      let sum = 0;
      for (let i = 1; i < tapTimestamps.length; i++) {
        sum += tapTimestamps[i] - tapTimestamps[i - 1];
      }
      const avgMs = sum / (tapTimestamps.length - 1);
      const bpm = Math.round((60000 / avgMs) * 10) / 10;
      ($("manual-bpm-input") as HTMLInputElement).value = String(bpm);
      $("bpm-badge").textContent = `${bpm} BPM`;
    }
  });

  $("btn-clear-bpm").addEventListener("click", () => {
    tapTimestamps.length = 0;
    ($("manual-bpm-input") as HTMLInputElement).value = "";
  });

  $("btn-undo-markers").addEventListener("click", async () => {
    try {
      const removed = await removeMarkersFromSequence(true);
      logMsg(`${removed} marcador(es) do DropCut removidos.`, "ok");
    } catch (err) {
      logMsg(err instanceof Error ? err.message : String(err), "err");
    }
  });

  $("btn-clear-all-markers").addEventListener("click", async () => {
    try {
      const removed = await removeMarkersFromSequence(false);
      logMsg(`${removed} marcador(es) limpos da sequência.`, "ok");
    } catch (err) {
      logMsg(err instanceof Error ? err.message : String(err), "err");
    }
  });

  $("anchor-start").addEventListener("click", () => {
    currentFxAnchor = "start";
    $("anchor-start").classList.add("selected");
    $("anchor-playhead").classList.remove("selected");
  });

  $("anchor-playhead").addEventListener("click", () => {
    currentFxAnchor = "playhead";
    $("anchor-playhead").classList.add("selected");
    $("anchor-start").classList.remove("selected");
  });

  bindToggle("toggle-trim-range", "switch-trim-range", trimToClip, (v) => {
    trimToClip = v;
  });
  bindToggle("toggle-mute-original", "switch-mute-original", muteOriginal, (v) => {
    muteOriginal = v;
  });
  bindToggle("toggle-only-drops", "switch-only-drops", onlyDrops, (v) => {
    onlyDrops = v;
  });

  document.querySelectorAll(".sens-pill").forEach((pill) => {
    pill.addEventListener("click", () => {
      beatSensitivityPct = Number(pill.getAttribute("data-sens") || "55");
      document.querySelectorAll(".sens-pill").forEach((p) => p.classList.remove("active"));
      pill.classList.add("active");
    });
  });

  document.querySelectorAll(".int-pill").forEach((pill) => {
    pill.addEventListener("click", () => {
      fxIntensityPct = Number(pill.getAttribute("data-int") || "75");
      document.querySelectorAll(".int-pill").forEach((p) => p.classList.remove("active"));
      pill.classList.add("active");
    });
  });

  $("btn-global-reset").addEventListener("click", () => {
    void runGlobalCleanup();
  });

  $("btn-global-pause").addEventListener("click", async () => {
    try {
      if (playerState.isPlaying) sfxManualStopRequested = true;
      playerState = playerState.isPlaying ? await playerPause() : await playerPlay();
      updatePlayerUi();
      renderTracksSection();
      if (downloadedItems.length > 0) renderDownloadsList();
      if (sfxItems.length > 0) renderSfxList();
      if (onlineAudioItems.length > 0) renderOnlineAudioList();
    } catch (err) {
      logMsg(err instanceof Error ? err.message : String(err), "err");
    }
  });

  $("btn-global-stop").addEventListener("click", async () => {
    try {
      sfxManualStopRequested = true;
      await stopAndSaveIfEqDirty();
      currentPlayingSinglePath = null;
      currentPlayingTitle = "";
      updatePlayerUi();
      renderTracksSection();
      if (downloadedItems.length > 0) renderDownloadsList();
      if (sfxItems.length > 0) renderSfxList();
      if (onlineAudioItems.length > 0) renderOnlineAudioList();
    } catch (err) {
      logMsg(err instanceof Error ? err.message : String(err), "err");
    }
  });

  $("engine-status-pill").addEventListener("click", () => {
    void refreshEngineStatus().then((ok) => {
      logMsg(ok ? "Motor conectado!" : "Motor offline em 127.0.0.1:48720", ok ? "ok" : "err");
    });
  });

  // Organized Stems Sub-Tabs + Premiere Bin Picker
  $("stems-subtab-sep").addEventListener("click", () => switchStemsSubTab("sep"));
  $("stems-subtab-player").addEventListener("click", () => switchStemsSubTab("player"));
  $("stems-subtab-eq").addEventListener("click", () => switchStemsSubTab("eq"));

  $("stems-src-bin").addEventListener("click", () => {
    setStemsSourceMode("bin");
    void refreshStemsBinList();
  });
  $("stems-src-tl").addEventListener("click", () => setStemsSourceMode("timeline"));
  $("stems-src-pc").addEventListener("click", () => setStemsSourceMode("pc"));

  $("btn-stems-scan-bin").addEventListener("click", () => {
    void refreshStemsBinList().then(() => {
      logMsg(`Bins lidas: ${stemsBinItems.length} arquivo(s) encontrado(s).`, "ok");
    });
  });

  document.querySelectorAll(".stems-bin-filter").forEach((pill) => {
    pill.addEventListener("click", () => {
      stemsBinFilter = pill.getAttribute("data-binfilter") || "Todos";
      document.querySelectorAll(".stems-bin-filter").forEach((p) => p.classList.remove("active"));
      pill.classList.add("active");
      renderStemsBinList();
    });
  });

  $("btn-stems-run-bin").addEventListener("click", () => {
    if (!selectedBinMediaPath) {
      logMsg("Selecione um áudio ou vídeo na lista da Bin primeiro.", "err");
      return;
    }
    void runSeparationOnLocalFile(selectedBinMediaPath);
  });

  $("btn-separate-timeline").addEventListener("click", () => void runTimelineStemSeparation());
  $("btn-separate-file").addEventListener("click", () => void runFileStemSeparation());

  ($("session-picker") as HTMLSelectElement).addEventListener("change", (e) => {
    activeSessionId = (e.target as HTMLSelectElement).value;
    loadedPlayerSessionId = null;
    stemFxOverrides.clear();
    void playerStop().catch(() => {});
    const session = getActiveSession();
    if (session) void loadSessionIntoPlayer(session, true).catch(() => {});
    renderTracksSection();
  });

  $("player-play-toggle").addEventListener("click", async () => {
    const session = getActiveSession();
    if (!session) return;
    try {
      await loadSessionIntoPlayer(session);
      playerState = playerState.isPlaying ? await playerPause() : await playerPlay();
      updatePlayerUi();
      renderTracksSection();
    } catch (err) {
      logMsg(err instanceof Error ? err.message : String(err), "err");
    }
  });

  $("player-stop-btn").addEventListener("click", async () => {
    try {
      await stopAndSaveIfEqDirty();
    } catch (err) {
      logMsg(err instanceof Error ? err.message : String(err), "err");
    }
  });

  $("player-seek-track").addEventListener("click", async (e: MouseEvent) => {
    if (playerState.durationSeconds <= 0) return;
    const rect = $("player-seek-track").getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    try {
      playerState = await playerSeek(ratio * playerState.durationSeconds);
      updatePlayerUi();
    } catch {
      // Ignore
    }
  });

  $("listen-all").addEventListener("click", () => void applyListenMode("all", true));
  $("listen-vocals").addEventListener("click", () => void applyListenMode("vocals", true));
  $("listen-inst").addEventListener("click", () => void applyListenMode("inst", true));

  $("pick-all").addEventListener("click", () => {
    const s = getActiveSession();
    if (!s) return;
    s.selectedKeys = new Set(s.outputs.map((o) => o.key));
    renderTracksSection();
  });
  $("pick-vocals").addEventListener("click", () => {
    const s = getActiveSession();
    if (!s) return;
    s.selectedKeys = new Set(["vocals"]);
    renderTracksSection();
  });
  $("pick-inst").addEventListener("click", () => {
    const s = getActiveSession();
    if (!s) return;
    s.selectedKeys = new Set(s.outputs.filter((o) => o.key !== "vocals").map((o) => o.key));
    renderTracksSection();
  });

  $("btn-send-timeline").addEventListener("click", () => void sendSelectedStemsToTimeline(false));
  $("btn-only-vocals-tl").addEventListener("click", () => {
    const s = getActiveSession();
    if (!s) return;
    void sendSpecificStemsToTimeline(
      s.outputs.filter((o) => o.key === "vocals"),
      "Só Voz na timeline"
    );
  });
  $("btn-only-inst-tl").addEventListener("click", () => {
    const s = getActiveSession();
    if (!s) return;
    void sendSpecificStemsToTimeline(
      s.outputs.filter((o) => o.key !== "vocals"),
      "Só Instrumental na timeline"
    );
  });
  $("btn-import-bin").addEventListener("click", () => void sendSelectedStemsToTimeline(true));
  $("btn-detect-beats").addEventListener("click", () => void runBeatDetection());

  // Fluid direct drag-and-drop on Graphical EQ SVG curve
  const eqWrap = $("eq-svg-wrap");

  const pointerToEq = (clientX: number, clientY: number): { idx: number; db: number } => {
    const rect = eqWrap.getBoundingClientRect();
    const svgX = ((clientX - rect.left) / Math.max(1, rect.width)) * EQ_SVG_W;
    const svgY = ((clientY - rect.top) / Math.max(1, rect.height)) * EQ_SVG_H;
    const spanX = EQ_SVG_W - EQ_PAD_X * 2;

    let nearestIdx = 0;
    let bestDist = Infinity;
    for (let i = 0; i < BAND_KEYS.length; i++) {
      const bx = EQ_PAD_X + (i / (BAND_KEYS.length - 1)) * spanX;
      const d = Math.abs(svgX - bx);
      if (d < bestDist) {
        bestDist = d;
        nearestIdx = i;
      }
    }

    const rawDb = ((EQ_MID_Y - svgY) / EQ_SPAN_Y) * 12;
    let db = Math.round(Math.max(-12, Math.min(12, rawDb)));
    if (Math.abs(rawDb) < 0.65) db = 0; // Gentle center magnetic snap
    return { idx: nearestIdx, db };
  };

  eqWrap.addEventListener("mousedown", (e) => {
    const me = e as MouseEvent;
    me.preventDefault();
    const { idx, db } = pointerToEq(me.clientX, me.clientY);
    activeDragBandIdx = idx;
    getTargetProfile().eq[BAND_KEYS[idx]] = db;
    renderEqGraph();
    scheduleLiveEqPush(true);
  });

  window.addEventListener("mousemove", (e) => {
    if (activeDragBandIdx === null) return;
    const me = e as MouseEvent;
    const { db } = pointerToEq(me.clientX, me.clientY);
    const key = BAND_KEYS[activeDragBandIdx];
    const profile = getTargetProfile();
    if (profile.eq[key] !== db) {
      profile.eq[key] = db;
      renderEqGraph();
      scheduleLiveEqPush(true);
    }
  });

  window.addEventListener("mouseup", () => {
    if (activeDragBandIdx !== null) {
      activeDragBandIdx = null;
      renderEqGraph();
      void pushLiveEqNow();
    }
  });

  eqWrap.addEventListener("dblclick", (e) => {
    const me = e as MouseEvent;
    const { idx } = pointerToEq(me.clientX, me.clientY);
    getTargetProfile().eq[BAND_KEYS[idx]] = 0;
    renderEqGraph();
    scheduleLiveEqPush(true);
  });

  $("eq-flat-btn").addEventListener("click", () => {
    const profile = getTargetProfile();
    for (const k of BAND_KEYS) profile.eq[k] = 0;
    renderEqGraph();
    scheduleLiveEqPush(true);
  });

  $("btn-eq-live-play").addEventListener("click", () => void startOrToggleLiveEqPlay());
  $("btn-eq-save-stop").addEventListener("click", async () => {
    try {
      await stopAndSaveIfEqDirty();
    } catch (err) {
      logMsg(err instanceof Error ? err.message : String(err), "err");
    }
  });

  // Audio FX Apply Mode toggle (Prévia Plugin vs Direto na Timeline)
  $("afx-mode-preview").addEventListener("click", () => {
    afxApplyMode = "preview";
    $("afx-mode-preview").classList.add("selected");
    $("afx-mode-timeline").classList.remove("selected");
    $("btn-apply-custom-eq").textContent = "Aplicar EQ + Efeito e Ouvir";
    updateEqSourceBanner();
  });

  $("afx-mode-timeline").addEventListener("click", () => {
    afxApplyMode = "timeline";
    $("afx-mode-timeline").classList.add("selected");
    $("afx-mode-preview").classList.remove("selected");
    $("btn-apply-custom-eq").textContent = "Aplicar EQ no Clipe da Timeline";
    updateEqSourceBanner();
  });

  // Vocal / Beat FX Presets
  document.querySelectorAll(".afx-preset").forEach((el) => {
    el.addEventListener("click", () => {
      const preset = el.getAttribute("data-afx") as AudioFxPresetId;
      const label = el.querySelector(".fx-name")?.textContent || preset;
      void runAudioFxPreset(preset, label);
    });
  });

  $("btn-apply-custom-eq").addEventListener("click", () => {
    const prof = getTargetProfile();
    void runAudioFxPreset("custom", prof.presetLabel ? `EQ + ${prof.presetLabel}` : "EQ Gráfico");
  });

  $("btn-disable-afx").addEventListener("click", () => {
    void disableAllAudioFx();
  });

  $("btn-remove-timeline-afx").addEventListener("click", () => {
    void runRemoveTimelineAudioFx();
  });

  // IA: Melhor Parte da Música
  document.querySelectorAll(".bp-dur-pill").forEach((pill) => {
    pill.addEventListener("click", () => {
      bestPartDurationSec = Number(pill.getAttribute("data-bpdur") || "30");
      document.querySelectorAll(".bp-dur-pill").forEach((p) => p.classList.remove("active"));
      pill.classList.add("active");
    });
  });
  $("btn-best-part").addEventListener("click", () => void runBestPartAnalysis());

  // Multicam Sync: Fonte (1. Sync PC | 2. Sync Timeline | 3. Zoom Câm. Aberta)
  const setMulticamSubMode = (mode: "files" | "timeline" | "widezoom") => {
    mcSourceMode = mode;
    $("mc-source-files").classList.toggle("active", mode === "files");
    $("mc-source-timeline").classList.toggle("active", mode === "timeline");
    $("mc-source-widezoom").classList.toggle("active", mode === "widezoom");
    $("mc-files-panel").style.display = mode === "files" ? "flex" : "none";
    $("mc-timeline-panel").style.display = mode === "timeline" ? "flex" : "none";
    $("mc-widezoom-panel").style.display = mode === "widezoom" ? "flex" : "none";
    if (mode === "widezoom") {
      $("mc-summary-badge").textContent = mcWzResult
        ? `${mcWzResult.cameras.length} CÂMERAS`
        : "CÂMERA ABERTA";
    } else {
      $("mc-summary-badge").textContent = `${mcCameraCount} CÂMERAS`;
    }
  };

  $("mc-source-files").addEventListener("click", () => setMulticamSubMode("files"));
  $("mc-source-timeline").addEventListener("click", () => setMulticamSubMode("timeline"));
  $("mc-source-widezoom").addEventListener("click", () => setMulticamSubMode("widezoom"));

  document.querySelectorAll(".mc-wz-scope-pill").forEach((pill) => {
    pill.addEventListener("click", () => {
      mcWzScopeToSong = pill.getAttribute("data-wzscope") !== "all";
      document.querySelectorAll(".mc-wz-scope-pill").forEach((p) => p.classList.remove("active"));
      pill.classList.add("active");
    });
  });

  document.querySelectorAll(".mc-wz-track-pill").forEach((pill) => {
    pill.addEventListener("click", () => {
      mcWzTrackIndex = Number(pill.getAttribute("data-wztrack") ?? "0");
      document.querySelectorAll(".mc-wz-track-pill").forEach((p) => p.classList.remove("active"));
      pill.classList.add("active");
    });
  });

  document.querySelectorAll(".mc-wz-mode-pill").forEach((pill) => {
    pill.addEventListener("click", () => {
      mcWzZoomMode = (pill.getAttribute("data-wzmode") || "respiracao") as WideCamZoomMode;
      document.querySelectorAll(".mc-wz-mode-pill").forEach((p) => p.classList.remove("active"));
      pill.classList.add("active");
      updateWideZoomSelectionSummary();
    });
  });

  document.querySelectorAll(".mc-wz-int-pill").forEach((pill) => {
    pill.addEventListener("click", () => {
      mcWzZoomIntensityPct = Number(pill.getAttribute("data-wzint") || "10");
      document.querySelectorAll(".mc-wz-int-pill").forEach((p) => p.classList.remove("active"));
      pill.classList.add("active");
      updateWideZoomSelectionSummary();
    });
  });

  $("btn-mc-wz-from-base").addEventListener("click", () => void runWideZoomScan("base-clip"));
  $("btn-mc-wz-scan-track").addEventListener("click", () => void runWideZoomScan("track"));
  $("btn-mc-wz-scan-sel").addEventListener("click", () => void runWideZoomScan("selection"));
  $("btn-mc-wz-select-cuts").addEventListener("click", () => {
    if (!mcWzResult) return;
    const cuts = getSelectedWideCameraCuts();
    if (cuts.length === 0) {
      logMsg("Marque pelo menos uma câmera como Câmera Aberta primeiro.", "info");
      return;
    }
    const selCount = selectCameraCutsOnTimeline(
      mcWzResult.sequence,
      cuts.map((c) => c.clip)
    );
    logMsg(`${selCount} corte(s) da Câmera Aberta selecionados na timeline!`, "ok");
  });
  $("btn-mc-wz-apply").addEventListener("click", () => void runApplyWideCameraZoom());
  $("btn-mc-wz-apply-direct").addEventListener("click", () => void runApplyWideZoomDirectSelection());
  $("btn-mc-wz-clear").addEventListener("click", () => void runClearWideCameraZoom());

  $("mc-subtab-cams").addEventListener("click", () => {
    mcSubTab = "cams";
    $("mc-subtab-cams").classList.add("active");
    $("mc-subtab-audios").classList.remove("active");
    $("mc-panel-cams").style.display = "flex";
    $("mc-panel-audios").style.display = "none";
  });

  $("mc-subtab-audios").addEventListener("click", () => {
    mcSubTab = "audios";
    $("mc-subtab-audios").classList.add("active");
    $("mc-subtab-cams").classList.remove("active");
    $("mc-panel-audios").style.display = "flex";
    $("mc-panel-cams").style.display = "none";
  });

  document.querySelectorAll(".mc-count-pill").forEach((pill) => {
    pill.addEventListener("click", () => {
      setMcCameraCount(Number(pill.getAttribute("data-cams") || "3"));
    });
  });

  $("btn-mc-cams-minus").addEventListener("click", () => {
    setMcCameraCount(mcCameraCount - 1);
  });

  $("btn-mc-cams-plus").addEventListener("click", () => {
    setMcCameraCount(mcCameraCount + 1);
  });

  const mcCountInput = $("mc-cam-count-input") as HTMLInputElement;
  mcCountInput.addEventListener("change", () => {
    setMcCameraCount(Number(mcCountInput.value || "3"));
  });

  $("btn-mc-xml-sort").addEventListener("click", async () => {
    try {
      const folder = await uxp.storage.localFileSystem.getFolder();
      if (!folder?.nativePath) return;
      const online = await refreshEngineStatus();
      if (!online) throw new Error("Motor local offline.");
      setGlobalLoader(true, "Lendo arquivos M01.XML para separar câmeras...", 50);
      const res = await scanXmlCamerasOnEngine(folder.nativePath);
      setGlobalLoader(false);
      if (res.cameras.length === 0) {
        logMsg("Nenhum vídeo encontrado nesta pasta.", "err");
        return;
      }
      const nextCount = Math.max(2, Math.min(MAX_MC_CAMERAS, res.cameras.length));
      for (let i = 0; i < mcCameraFiles.length; i++) mcCameraFiles[i] = [];
      for (let i = 0; i < Math.min(MAX_MC_CAMERAS, res.cameras.length); i++) {
        mcCameraFiles[i] = res.cameras[i].files;
      }
      setMcCameraCount(nextCount);
      const summary = res.cameras.map((c, idx) => `Câm ${idx + 1}: ${c.label} (${c.count})`).join(" | ");
      logMsg(`XML Sony organizou ${res.totalVideos} vídeos em ${res.cameras.length} câmera(s)! ${summary}`, "ok");
    } catch (err) {
      setGlobalLoader(false);
      logMsg(err instanceof Error ? err.message : String(err), "err");
    }
  });

  $("btn-mc-pick-audios").addEventListener("click", async () => {
    try {
      const picked = await uxp.storage.localFileSystem.getFileForOpening({
        allowMultiple: true,
        types: ["wav", "mp3", "m4a", "aac", "flac"],
      });
      const paths = extractPickedPaths(picked);
      if (paths.length > 0) {
        for (const p of paths) {
          if (!mcExternalAudioFiles.includes(p)) mcExternalAudioFiles.push(p);
        }
        renderMulticamFilesUi();
        logMsg(`${mcExternalAudioFiles.length} áudio(s) externo(s) carregado(s).`, "ok");
      }
    } catch (err) {
      logMsg(err instanceof Error ? err.message : String(err), "err");
    }
  });

  bindToggle("toggle-mc-audio-master", "switch-mc-audio-master", mcUseAudioAsMaster, (v) => {
    mcUseAudioAsMaster = v;
  });

  $("mc-dest-newseq").addEventListener("click", () => {
    mcDestination = "new-sequence";
    $("mc-dest-newseq").classList.add("selected");
    $("mc-dest-timeline").classList.remove("selected");
  });

  $("mc-dest-timeline").addEventListener("click", () => {
    mcDestination = "active-timeline";
    $("mc-dest-timeline").classList.add("selected");
    $("mc-dest-newseq").classList.remove("selected");
  });

  const syncSeparateSwitches = (val: boolean) => {
    mcSeparateTracks = val;
    $("switch-mc-separate-files").classList.toggle("on", val);
    $("switch-mc-separate-tl").classList.toggle("on", val);
    renderMulticamFilesUi();
  };

  bindToggle("toggle-mc-separate-files", "switch-mc-separate-files", mcSeparateTracks, syncSeparateSwitches);
  bindToggle("toggle-mc-separate-tl", "switch-mc-separate-tl", mcSeparateTracks, syncSeparateSwitches);

  const syncUnsyncedSwitches = (val: boolean) => {
    mcIsolateUnsyncedLayer = val;
    $("switch-mc-unsynced-files").classList.toggle("on", val);
    $("switch-mc-unsynced-tl").classList.toggle("on", val);
  };

  bindToggle("toggle-mc-unsynced-files", "switch-mc-unsynced-files", mcIsolateUnsyncedLayer, syncUnsyncedSwitches);
  bindToggle("toggle-mc-unsynced-tl", "switch-mc-unsynced-tl", mcIsolateUnsyncedLayer, syncUnsyncedSwitches);

  bindToggle("toggle-mc-xml-fallback", "switch-mc-xml-fallback", mcUseXmlFallback, (v) => {
    mcUseXmlFallback = v;
  });

  $("btn-mc-sync-cancel").addEventListener("click", async () => {
    mcSyncAbortFlag = true;
    $("btn-mc-sync-cancel").classList.add("disabled");
    const span = $("btn-mc-sync-cancel").querySelector("span");
    if (span) span.textContent = "Parando...";
    $("mc-sync-modal-subtitle").textContent = "Interrompendo análise e encerrando processos...";
    if (mcSyncActiveJobId) {
      try {
        await cancelMulticamJobOnEngine(mcSyncActiveJobId);
      } catch {
        // Ignore if job already ended
      }
    }
  });

  $("btn-mc-sync-modal-close").addEventListener("click", () => {
    stopMcSpinnerAnimation();
    $("mc-sync-modal").classList.remove("open");
  });

  $("btn-mc-sync-files").addEventListener("click", () => void runMulticamFilesSync());
  $("btn-mc-scan").addEventListener("click", () => void runMulticamScan());
  $("btn-mc-sync").addEventListener("click", () => void runMulticamSync());

  $("btn-afx-play").addEventListener("click", async () => {
    if (!lastProcessedAudioPath) return;
    try {
      await playSingleFileViaEngine(lastProcessedAudioPath);
    } catch (err) {
      logMsg(err instanceof Error ? err.message : String(err), "err");
    }
  });

  $("btn-afx-bin").addEventListener("click", async () => {
    if (!lastProcessedAudioPath) return;
    try {
      const count = await importFilesIntoActiveProjectBin([lastProcessedAudioPath], "DropCut AudioFX");
      if (count > 0) {
        logMsg('Áudio equalizado adicionado na aba Compartilhamento/Projeto ("DropCut AudioFX")!', "ok");
      }
    } catch (err) {
      logMsg(err instanceof Error ? err.message : String(err), "err");
    }
  });

  $("btn-afx-send").addEventListener("click", async () => {
    if (!lastProcessedAudioPath) return;
    try {
      const ok = await placeAudioFileAtPlayhead(lastProcessedAudioPath, "DropCut AudioFX");
      if (ok) logMsg("Áudio com efeito inserido no cursor azul!", "ok");
    } catch (err) {
      logMsg(err instanceof Error ? err.message : String(err), "err");
    }
  });

  // SFX Tab
  document.querySelectorAll(".sfx-cat-pill").forEach((pill) => {
    pill.addEventListener("click", () => {
      currentSfxCategory = pill.getAttribute("data-cat") || "Todos";
      currentSfxSubfolder = "Todas";
      sfxRenderLimit = 30;
      document.querySelectorAll(".sfx-cat-pill").forEach((p) => p.classList.remove("active"));
      pill.classList.add("active");
      renderSfxSubfolders();
      renderSfxList();
    });
  });

  $("btn-sfx-folder").addEventListener("click", async () => {
    try {
      const folder = await uxp.storage.localFileSystem.getFolder();
      if (!folder?.nativePath) return;
      customSfxDir = folder.nativePath;
      safeWritePref("dropcut.customSfxDir", customSfxDir);
      currentSfxCategory = "Minha Pasta";
      currentSfxSubfolder = "Todas";
      document.querySelectorAll(".sfx-cat-pill").forEach((p) => {
        p.classList.toggle("active", p.getAttribute("data-cat") === "Minha Pasta");
      });
      updateCustomFolderClearButtons();
      await refreshSfxList();
      logMsg(`Pasta de SFX carregada (${sfxCustomFolders.length} subpasta(s)): ${customSfxDir}`, "ok");
    } catch (err) {
      logMsg(err instanceof Error ? err.message : String(err), "err");
    }
  });

  $("btn-sfx-clear-folder").addEventListener("click", async () => {
    customSfxDir = undefined;
    safeRemovePref("dropcut.customSfxDir");
    sfxCustomFolders = [];
    currentSfxSubfolder = "Todas";
    if (currentSfxCategory === "Minha Pasta") {
      currentSfxCategory = "Todos";
      document.querySelectorAll(".sfx-cat-pill").forEach((p) => {
        p.classList.toggle("active", p.getAttribute("data-cat") === "Todos");
      });
    }
    updateCustomFolderClearButtons();
    await refreshSfxList();
    logMsg("Pasta personalizada de SFX removida.", "info");
  });

  // Online Audio (Freesound CC0 SFX & Jamendo Músicas via Openverse)
  $("sfx-mode-offline").addEventListener("click", () => {
    sfxSourceMode = "offline";
    $("sfx-mode-offline").classList.add("active");
    $("sfx-mode-online").classList.remove("active");
    $("sfx-offline-panel").style.display = "flex";
    $("sfx-online-panel").style.display = "none";
  });

  $("sfx-mode-online").addEventListener("click", () => {
    sfxSourceMode = "online";
    $("sfx-mode-online").classList.add("active");
    $("sfx-mode-offline").classList.remove("active");
    $("sfx-online-panel").style.display = "flex";
    $("sfx-offline-panel").style.display = "none";
    if (onlineAudioItems.length === 0 && !onlineAudioLoading) {
      void runOnlineAudioSearch();
    }
  });

  $("on-audio-kind-sfx").addEventListener("click", () => {
    onlineAudioKind = "sfx";
    $("on-audio-kind-sfx").classList.add("selected");
    $("on-audio-kind-music").classList.remove("selected");
    void runOnlineAudioSearch();
  });

  $("on-audio-kind-music").addEventListener("click", () => {
    onlineAudioKind = "music";
    $("on-audio-kind-music").classList.add("selected");
    $("on-audio-kind-sfx").classList.remove("selected");
    void runOnlineAudioSearch();
  });

  // Studio SFX & Música Waveform Player controls
  $("btn-sfx-pl-play").addEventListener("click", async () => {
    try {
      const entry = sfxPlayerIndex >= 0 ? sfxPlayerQueue[sfxPlayerIndex] : null;
      if (!entry) return;
      if (!playerState.loaded) {
        await playSfxQueueIndex(sfxPlayerQueue, sfxPlayerIndex);
        return;
      }
      if (playerState.isPlaying) {
        sfxManualStopRequested = true;
        playerState = await playerPause();
      } else {
        sfxManualStopRequested = false;
        playerState = await playerPlay();
      }
      updatePlayerUi();
      renderSfxList();
      if (onlineAudioItems.length > 0) renderOnlineAudioList();
    } catch (err) {
      logMsg(err instanceof Error ? err.message : String(err), "err");
    }
  });

  $("btn-sfx-pl-stop").addEventListener("click", async () => {
    try {
      sfxManualStopRequested = true;
      await stopAndSaveIfEqDirty();
      updatePlayerUi();
      renderSfxList();
      if (onlineAudioItems.length > 0) renderOnlineAudioList();
    } catch (err) {
      logMsg(err instanceof Error ? err.message : String(err), "err");
    }
  });

  $("btn-sfx-pl-prev").addEventListener("click", () => {
    if (sfxPlayerQueue.length === 0) return;
    void playSfxQueueIndex(sfxPlayerQueue, sfxPlayerIndex - 1).catch((err) => {
      logMsg(err instanceof Error ? err.message : String(err), "err");
    });
  });

  $("btn-sfx-pl-next").addEventListener("click", () => {
    if (sfxPlayerQueue.length === 0) return;
    void playSfxQueueIndex(sfxPlayerQueue, sfxPlayerIndex + 1).catch((err) => {
      logMsg(err instanceof Error ? err.message : String(err), "err");
    });
  });

  $("btn-sfx-pl-autonext").addEventListener("click", () => {
    sfxAutoNextEnabled = !sfxAutoNextEnabled;
    renderSfxStudioPlayerUi();
  });

  $("btn-sfx-pl-close").addEventListener("click", async () => {
    sfxPlayerVisible = false;
    sfxManualStopRequested = true;
    try {
      if (playerState.isPlaying) {
        await stopAndSaveIfEqDirty();
      }
    } catch {
      // Ignore
    }
    updatePlayerUi();
    renderSfxList();
    if (onlineAudioItems.length > 0) renderOnlineAudioList();
  });

  $("btn-sfx-pl-timeline").addEventListener("click", async () => {
    const entry = sfxPlayerIndex >= 0 ? sfxPlayerQueue[sfxPlayerIndex] : null;
    if (!entry) return;
    const btn = $("btn-sfx-pl-timeline");
    try {
      btn.textContent = "Inserindo...";
      const localPath = await resolveSfxEntryFilePath(entry);
      const ok = await placeAudioFileAtPlayhead(localPath, entry.binName);
      if (ok) {
        logMsg(`"${entry.title}" adicionado à timeline!`, "ok");
      }
    } catch (err) {
      logMsg(err instanceof Error ? err.message : String(err), "err");
    } finally {
      btn.textContent = "+ Timeline";
    }
  });

  $("sfx-wave-well").addEventListener("click", async (e) => {
    const rect = $("sfx-wave-well").getBoundingClientRect();
    const clickX = (e as MouseEvent).clientX - rect.left;
    const ratio = Math.max(0, Math.min(1, clickX / Math.max(1, rect.width)));
    if (playerState.durationSeconds <= 0) return;
    try {
      playerState = await playerSeek(ratio * playerState.durationSeconds);
      updatePlayerUi();
    } catch (err) {
      logMsg(err instanceof Error ? err.message : String(err), "err");
    }
  });

  bindToggle("toggle-on-commercial", "switch-on-commercial", onlineAudioCommercialOnly, (v) => {
    onlineAudioCommercialOnly = v;
    if (sfxSourceMode === "online") {
      void runOnlineAudioSearch();
    }
  });

  $("btn-on-audio-search").addEventListener("click", () => void runOnlineAudioSearch());
  $("on-audio-query").addEventListener("keydown", (e) => {
    if ((e as KeyboardEvent).key === "Enter") {
      void runOnlineAudioSearch();
    }
  });

  document.querySelectorAll(".on-audio-tag").forEach((tag) => {
    tag.addEventListener("click", () => {
      const q = tag.getAttribute("data-onq") || "";
      if (q) void runOnlineAudioSearch(q);
    });
  });

  $("btn-ov-stage-close").addEventListener("click", () => closeOverlayPreview());
  $("btn-ov-stage-insert").addEventListener("click", async () => {
    const ov = activePreviewOverlay;
    if (!ov || isBusy) return;
    isBusy = true;
    try {
      const preparedPath = await prepareOverlayOnEngine(
        ov.id,
        ov.category === "Minha Pasta" ? ov.filePath : undefined
      );
      const ok = await placeOverlayAtPlayhead(preparedPath);
      if (ok) logMsg(`Overlay "${ov.name}" inserido em V2!`, "ok");
    } catch (err) {
      logMsg(err instanceof Error ? err.message : String(err), "err");
    } finally {
      isBusy = false;
    }
  });

  // Video Transitions
  $("tr-pos-start").addEventListener("click", () => {
    trPosition = "start";
    $("tr-pos-start").classList.add("selected");
    $("tr-pos-end").classList.remove("selected");
  });
  $("tr-pos-end").addEventListener("click", () => {
    trPosition = "end";
    $("tr-pos-end").classList.add("selected");
    $("tr-pos-start").classList.remove("selected");
  });

  document.querySelectorAll(".tr-dur-pill").forEach((pill) => {
    pill.addEventListener("click", () => {
      trDurationSec = Number(pill.getAttribute("data-trdur") || "0.5");
      document.querySelectorAll(".tr-dur-pill").forEach((p) => p.classList.remove("active"));
      pill.classList.add("active");
    });
  });

  document.querySelectorAll(".tr-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const trId = btn.getAttribute("data-tr") as VideoTransitionPresetId;
      const trName = btn.querySelector(".fx-name")?.textContent || trId;
      try {
        const count = await applyTimelineVideoTransition(trId, trDurationSec, trPosition);
        logMsg(`Transição "${trName}" (${trDurationSec}s) aplicada em ${count} clipe(s)!`, "ok");
      } catch (err) {
        logMsg(err instanceof Error ? err.message : String(err), "err");
      }
    });
  });

  // Video Overlays
  document.querySelectorAll(".ov-cat-pill").forEach((pill) => {
    pill.addEventListener("click", () => {
      currentOverlayCategory = pill.getAttribute("data-ovcat") || "Todos";
      currentOverlaySubfolder = "Todas";
      document.querySelectorAll(".ov-cat-pill").forEach((p) => p.classList.remove("active"));
      pill.classList.add("active");
      renderOverlaySubfolders();
      renderOverlayList();
    });
  });

  $("btn-overlay-folder").addEventListener("click", async () => {
    try {
      const folder = await uxp.storage.localFileSystem.getFolder();
      if (!folder?.nativePath) return;
      customOverlayDir = folder.nativePath;
      safeWritePref("dropcut.customOverlayDir", customOverlayDir);
      currentOverlayCategory = "Minha Pasta";
      currentOverlaySubfolder = "Todas";
      document.querySelectorAll(".ov-cat-pill").forEach((p) => {
        p.classList.toggle("active", p.getAttribute("data-ovcat") === "Minha Pasta");
      });
      updateCustomFolderClearButtons();
      await refreshOverlayList();
      logMsg(`Pasta de Overlays carregada (${overlayCustomFolders.length} subpasta(s)): ${customOverlayDir}`, "ok");
    } catch (err) {
      logMsg(err instanceof Error ? err.message : String(err), "err");
    }
  });

  $("btn-overlay-clear-folder").addEventListener("click", async () => {
    customOverlayDir = undefined;
    safeRemovePref("dropcut.customOverlayDir");
    overlayCustomFolders = [];
    currentOverlaySubfolder = "Todas";
    if (currentOverlayCategory === "Minha Pasta") {
      currentOverlayCategory = "Todos";
      document.querySelectorAll(".ov-cat-pill").forEach((p) => {
        p.classList.toggle("active", p.getAttribute("data-ovcat") === "Todos");
      });
    }
    updateCustomFolderClearButtons();
    await refreshOverlayList();
    logMsg("Pasta personalizada de Overlays removida.", "info");
  });

  // Online Overlays (Wikimedia Commons CC0 + opcional Pexels / Pixabay)
  $("ov-src-offline").addEventListener("click", () => {
    ovSourceMode = "offline";
    $("ov-src-offline").classList.add("active");
    $("ov-src-online").classList.remove("active");
    $("ov-offline-box").style.display = "flex";
    $("ov-online-box").style.display = "none";
  });

  $("ov-src-online").addEventListener("click", () => {
    ovSourceMode = "online";
    $("ov-src-online").classList.add("active");
    $("ov-src-offline").classList.remove("active");
    $("ov-online-box").style.display = "flex";
    $("ov-offline-box").style.display = "none";
    if (onlineOverlayItems.length === 0 && !onlineOverlayLoading) {
      void runOnlineOverlaysSearch();
    }
  });

  $("btn-on-ov-search").addEventListener("click", () => void runOnlineOverlaysSearch());
  $("on-ov-query").addEventListener("keydown", (e) => {
    if ((e as KeyboardEvent).key === "Enter") {
      void runOnlineOverlaysSearch();
    }
  });

  document.querySelectorAll(".on-ov-tag").forEach((tag) => {
    tag.addEventListener("click", () => {
      const q = tag.getAttribute("data-onvq") || "";
      if (q) void runOnlineOverlaysSearch(q);
    });
  });

  $("btn-on-keys-toggle").addEventListener("click", () => {
    const box = $("on-api-keys-box");
    const isHidden = window.getComputedStyle(box).display === "none";
    box.style.display = isHidden ? "flex" : "none";
  });

  $("input-pexels-key").addEventListener("change", () => {
    savedPexelsKey = ($("input-pexels-key") as HTMLInputElement).value.trim();
    if (savedPexelsKey) safeWritePref("dropcut.pexelsKey", savedPexelsKey);
    else safeRemovePref("dropcut.pexelsKey");
  });

  $("input-pixabay-key").addEventListener("change", () => {
    savedPixabayKey = ($("input-pixabay-key") as HTMLInputElement).value.trim();
    if (savedPixabayKey) safeWritePref("dropcut.pixabayKey", savedPixabayKey);
    else safeRemovePref("dropcut.pixabayKey");
  });

  // Downloads Tab (Prévia + Qualidade + Fila + Subpastas Áudios/Vídeos)
  $("btn-dl-inspect").addEventListener("click", () => void runInspectDownloadUrl());

  $("dl-url-input").addEventListener("keydown", (ev) => {
    if (ev.key === "Enter" && !ev.shiftKey) {
      ev.preventDefault();
      void runInspectDownloadUrl();
    }
  });

  $("dl-url-input").addEventListener("input", () => {
    const val = (($("dl-url-input") as HTMLTextAreaElement).value || "").trim();
    if (pendingDownloadPreview && val !== pendingDownloadPreview.originalUrl) {
      pendingDownloadPreview = null;
      renderDownloadPreviewCard();
    }
  });

  $("btn-dl-scope-all").addEventListener("click", () => {
    dlShowAllProjects = !dlShowAllProjects;
    renderDownloadQueue();
    void refreshDownloadsList();
  });

  $("btn-dl-clear-queue").addEventListener("click", () => {
    dlQueue = dlQueue.filter((q) => q.status === "queued" || q.status === "downloading" || q.status === "converting");
    renderDownloadQueue();
  });

  $("btn-dl-clear-url").addEventListener("click", () => {
    ($("dl-url-input") as HTMLTextAreaElement).value = "";
    pendingDownloadPreview = null;
    renderDownloadPreviewCard();
    if (!dlQueueRunning) {
      setDownloadProgress(false, 0, "");
    }
  });

  $("dl-kind-audio").addEventListener("click", () => {
    dlSelectedKind = "audio";
    renderDownloadPreviewCard();
  });

  $("dl-kind-video").addEventListener("click", () => {
    dlSelectedKind = "video";
    renderDownloadPreviewCard();
  });

  $("btn-dl-confirm").addEventListener("click", () => void runConfirmDownload());

  $("dl-dest-plugin").addEventListener("click", () => {
    dlSaveToPremiereBin = false;
    $("dl-dest-plugin").classList.add("selected");
    $("dl-dest-bin").classList.remove("selected");
  });

  $("dl-dest-bin").addEventListener("click", () => {
    dlSaveToPremiereBin = true;
    $("dl-dest-bin").classList.add("selected");
    $("dl-dest-plugin").classList.remove("selected");
  });

  $("btn-dl-pick-dir").addEventListener("click", async () => {
    try {
      const folder = await uxp.storage.localFileSystem.getFolder();
      if (!folder?.nativePath) return;
      customDownloadDir = folder.nativePath;
      safeWritePref("dropcut.customDownloadDir", customDownloadDir);
      updateCustomFolderClearButtons();
      await refreshDownloadsList();
      logMsg(`Pasta de downloads alterada: ${customDownloadDir}`, "ok");
    } catch (err) {
      logMsg(err instanceof Error ? err.message : String(err), "err");
    }
  });

  $("btn-dl-reset-dir").addEventListener("click", async () => {
    customDownloadDir = undefined;
    safeRemovePref("dropcut.customDownloadDir");
    updateCustomFolderClearButtons();
    await refreshDownloadsList();
    logMsg("Pasta de downloads voltou para o padrão.", "info");
  });

  $("btn-dl-cancel").addEventListener("click", () => {
    pendingDownloadPreview = null;
    renderDownloadPreviewCard();
    setDownloadProgress(false, 0, "");
  });

  document.querySelectorAll(".dl-filter-pill").forEach((pill) => {
    pill.addEventListener("click", () => {
      dlHistoryFilter = pill.getAttribute("data-dlfilter") || "Todos";
      document.querySelectorAll(".dl-filter-pill").forEach((p) => p.classList.remove("active"));
      pill.classList.add("active");
      renderDownloadsList();
    });
  });

  $("dl-refresh-btn").addEventListener("click", () => void refreshDownloadsList());

  // Video FX
  const fxMap: Array<[string, AftermovieFxId, string]> = [
    ["fx-punch-zoom", "punch-zoom", "Punch Zoom"],
    ["fx-beat-flash", "beat-flash", "Beat Flash"],
    ["fx-whip-blur", "whip-blur", "Whip Blur"],
    ["fx-rgb-glitch", "rgb-glitch", "RGB Glitch"],
    ["fx-bass-shake", "bass-shake", "Bass Shake"],
    ["fx-slow-zoom-out", "slow-zoom-out", "Drop Zoom Out"],
  ];

  for (const [btnId, fxId, label] of fxMap) {
    $(btnId).addEventListener("click", async () => {
      try {
        const count = await applyAftermovieFx(fxId, fxIntensityPct, currentFxAnchor);
        logMsg(`${label} aplicado em ${count} clipe(s)!`, "ok");
      } catch (err) {
        logMsg(err instanceof Error ? err.message : String(err), "err");
      }
    });
  }

  // Tab 6: Vertical A7 III / Lossless Batch Rotation
  $("btn-rotate-pick-files").addEventListener("click", async () => {
    try {
      const picked = await uxp.storage.localFileSystem.getFileForOpening({
        allowMultiple: true,
        types: ["mp4", "mov", "m4v", "mts", "mkv"],
      });
      const paths = extractPickedPaths(picked);
      if (paths.length === 0) return;

      const existing = new Set(rotateQueuedFiles.map((f) => f.filePath.toLowerCase()));
      let added = 0;
      for (const p of paths) {
        if (!existing.has(p.toLowerCase())) {
          const name = p.split(/[\\/]/).pop() || p;
          rotateQueuedFiles.push({ filePath: p, fileName: name, sizeBytes: 0 });
          existing.add(p.toLowerCase());
          added += 1;
        }
      }
      renderRotateFilesUi();
      logMsg(`${added} take(s) adicionado(s) à fila de rotação.`, "ok");
    } catch (err) {
      logMsg(err instanceof Error ? err.message : String(err), "err");
    }
  });

  $("btn-rotate-pick-folder").addEventListener("click", async () => {
    try {
      const folder = await uxp.storage.localFileSystem.getFolder();
      if (!folder?.nativePath) return;
      const online = await refreshEngineStatus();
      if (!online) throw new Error("Motor local offline.");

      const videos = await scanRotateFolderOnEngine(folder.nativePath);
      const existing = new Set(rotateQueuedFiles.map((f) => f.filePath.toLowerCase()));
      let added = 0;
      for (const v of videos) {
        if (!existing.has(v.filePath.toLowerCase())) {
          rotateQueuedFiles.push(v);
          existing.add(v.filePath.toLowerCase());
          added += 1;
        }
      }
      renderRotateFilesUi();
      logMsg(`${added} take(s) encontrado(s) na pasta ${folder.nativePath}`, added > 0 ? "ok" : "info");
    } catch (err) {
      logMsg(err instanceof Error ? err.message : String(err), "err");
    }
  });

  $("btn-rotate-clear").addEventListener("click", () => {
    rotateQueuedFiles = [];
    rotateInspections.clear();
    rotatePreviewTargetPath = null;
    setRotateProgress(false, 0, "");
    renderRotateFilesUi();
  });

  $("btn-rotate-detect").addEventListener("click", () => void runRotateOrientationDetect());

  $("rot-choice-cw").addEventListener("click", () => {
    applyRotateAngleUi(-90);
  });

  $("rot-choice-ccw").addEventListener("click", () => {
    applyRotateAngleUi(90);
  });

  document.querySelectorAll(".rot-angle-pill").forEach((pill) => {
    pill.addEventListener("click", () => {
      const deg = Number(pill.getAttribute("data-rot") || "-90");
      const angle: RotateAngle =
        deg === 90 || deg === -90 || deg === 180 || deg === 0 ? deg : -90;
      applyRotateAngleUi(angle);
      updateRotatePreviewBox(false);
    });
  });

  $("rot-mode-second").addEventListener("click", () => {
    rotateStorageMode = "second-folder";
    $("rot-mode-second").classList.add("selected");
    $("rot-mode-replace").classList.remove("selected");
    updateRotateDestinationHint();
  });

  $("rot-mode-replace").addEventListener("click", () => {
    rotateStorageMode = "replace-same-folder";
    $("rot-mode-replace").classList.add("selected");
    $("rot-mode-second").classList.remove("selected");
    updateRotateDestinationHint();
  });

  $("btn-rotate-out-dir").addEventListener("click", async () => {
    try {
      const folder = await uxp.storage.localFileSystem.getFolder();
      if (!folder?.nativePath) return;
      rotateCustomOutDir = folder.nativePath;
      safeWritePref("dropcut.rotateOutDir", rotateCustomOutDir);
      updateCustomFolderClearButtons();
      logMsg(`Pasta de saída de rotação definida: ${rotateCustomOutDir}`, "ok");
    } catch (err) {
      logMsg(err instanceof Error ? err.message : String(err), "err");
    }
  });

  $("btn-rotate-out-reset").addEventListener("click", () => {
    rotateCustomOutDir = undefined;
    safeRemovePref("dropcut.rotateOutDir");
    updateCustomFolderClearButtons();
    logMsg('Destino voltou para subpasta "DropCut_Vertical".', "info");
  });

  bindToggle("toggle-rotate-bin", "switch-rotate-bin", rotateImportToBin, (v) => {
    rotateImportToBin = v;
    $("rotate-bin-name-wrap").style.display = v ? "block" : "none";
  });

  $("btn-rotate-start").addEventListener("click", () => void runRotateBatchProcess(false));

  $("btn-rot-confirm-go").addEventListener("click", () => {
    $("rotate-confirm-modal").classList.remove("open");
    void runRotateBatchProcess(true);
  });

  $("btn-rot-confirm-cancel").addEventListener("click", () => {
    $("rotate-confirm-modal").classList.remove("open");
  });

  $("btn-rot-done-ok").addEventListener("click", () => {
    $("rotate-done-modal").classList.remove("open");
  });

  // Tab 6B: Hybrid XML / Gyroscope / 2-Pass Stabilization
  $("btn-stab-pick-files").addEventListener("click", async () => {
    try {
      const picked = await uxp.storage.localFileSystem.getFileForOpening({
        allowMultiple: true,
        types: ["mp4", "mov", "m4v", "mts", "m2ts", "mkv", "avi", "mxf"],
      });
      const paths = extractPickedPaths(picked);
      if (paths.length === 0) return;
      const existing = new Set(stabQueuedFiles.map((f) => f.filePath.toLowerCase()));
      let added = 0;
      for (const p of paths) {
        if (!existing.has(p.toLowerCase())) {
          const name = p.split(/[\\/]/).pop() || p;
          stabQueuedFiles.push({ filePath: p, fileName: name, sizeBytes: 0 });
          existing.add(p.toLowerCase());
          added += 1;
        }
      }
      renderStabFilesUi();
      logMsg(`${added} take(s) adicionado(s) para estabilização.`, "ok");
    } catch (err) {
      logMsg(err instanceof Error ? err.message : String(err), "err");
    }
  });

  $("btn-stab-pick-folder").addEventListener("click", async () => {
    try {
      const folder = await uxp.storage.localFileSystem.getFolder();
      if (!folder?.nativePath) return;
      const online = await refreshEngineStatus();
      if (!online) throw new Error("Motor local offline.");
      const videos = await scanStabilizeFolderOnEngine(folder.nativePath);
      const existing = new Set(stabQueuedFiles.map((f) => f.filePath.toLowerCase()));
      let added = 0;
      for (const v of videos) {
        if (!existing.has(v.filePath.toLowerCase())) {
          stabQueuedFiles.push(v);
          existing.add(v.filePath.toLowerCase());
          added += 1;
        }
      }
      renderStabFilesUi();
      logMsg(`${added} take(s) carregado(s) da pasta ${folder.nativePath}`, added > 0 ? "ok" : "info");
    } catch (err) {
      logMsg(err instanceof Error ? err.message : String(err), "err");
    }
  });

  $("btn-stab-clear").addEventListener("click", () => {
    stabQueuedFiles = [];
    stabInspections.clear();
    setStabProgress(false, 0, "");
    renderStabFilesUi();
  });

  $("btn-stab-inspect").addEventListener("click", () => void runStabInspect());

  document.querySelectorAll(".stab-profile-pill").forEach((pill) => {
    pill.addEventListener("click", () => {
      const p = pill.getAttribute("data-stabprof");
      stabProfile = p === "steady" || p === "locked" ? p : "handheld";
      document.querySelectorAll(".stab-profile-pill").forEach((x) => x.classList.remove("active"));
      pill.classList.add("active");
    });
  });

  document.querySelectorAll(".stab-engine-pill").forEach((pill) => {
    pill.addEventListener("click", () => {
      const m = pill.getAttribute("data-stabeng");
      stabEngineMode = m === "vidstab" ? "vidstab" : "auto";
      document.querySelectorAll(".stab-engine-pill").forEach((x) => x.classList.remove("active"));
      pill.classList.add("active");
    });
  });

  $("stab-mode-second").addEventListener("click", () => {
    stabStorageMode = "second-folder";
    $("stab-mode-second").classList.add("selected");
    $("stab-mode-replace").classList.remove("selected");
  });

  $("stab-mode-replace").addEventListener("click", () => {
    stabStorageMode = "replace-same-folder";
    $("stab-mode-replace").classList.add("selected");
    $("stab-mode-second").classList.remove("selected");
  });

  bindToggle("toggle-stab-bin", "switch-stab-bin", stabImportToBin, (v) => {
    stabImportToBin = v;
    $("stab-bin-name-wrap").style.display = v ? "block" : "none";
  });

  $("btn-stab-start").addEventListener("click", () => void runStabBatchProcess());
  $("btn-stab-done-ok").addEventListener("click", () => {
    $("stabilize-done-modal").classList.remove("open");
  });

  // Tab 7: Rec.709 Camera LUTs & Custom .cube Loader
  document.querySelectorAll(".lut-cat-pill").forEach((pill) => {
    pill.addEventListener("click", () => {
      currentLutCategory = pill.getAttribute("data-lutcat") || "Todos";
      currentLutSubfolder = "Todas";
      lutRenderLimit = 18;
      document.querySelectorAll(".lut-cat-pill").forEach((p) => p.classList.remove("active"));
      pill.classList.add("active");
      renderLutSubfolders();
      renderLutGrid();
    });
  });

  $("btn-lut-folder").addEventListener("click", async () => {
    try {
      const folder = await uxp.storage.localFileSystem.getFolder();
      if (!folder?.nativePath) return;
      customLutDir = folder.nativePath;
      safeWritePref("dropcut.customLutDir", customLutDir);
      currentLutCategory = "Minha Pasta";
      currentLutSubfolder = "Todas";
      lutRenderLimit = 18;
      document.querySelectorAll(".lut-cat-pill").forEach((p) => {
        p.classList.toggle("active", p.getAttribute("data-lutcat") === "Minha Pasta");
      });
      updateCustomFolderClearButtons();
      await refreshLutList();
      logMsg(`Pasta de LUTs carregada (${lutCustomFolders.length} subpasta(s)): ${customLutDir}`, "ok");
    } catch (err) {
      logMsg(err instanceof Error ? err.message : String(err), "err");
    }
  });

  $("btn-lut-clear-folder").addEventListener("click", async () => {
    customLutDir = undefined;
    safeRemovePref("dropcut.customLutDir");
    lutCustomFolders = [];
    currentLutSubfolder = "Todas";
    if (currentLutCategory === "Minha Pasta") {
      currentLutCategory = "Todos";
      document.querySelectorAll(".lut-cat-pill").forEach((p) => {
        p.classList.toggle("active", p.getAttribute("data-lutcat") === "Todos");
      });
    }
    updateCustomFolderClearButtons();
    await refreshLutList();
    logMsg("Pasta personalizada de LUTs removida.", "info");
  });

  $("btn-lut-grab-frame").addEventListener("click", async () => {
    try {
      setBtnDisabled("btn-lut-grab-frame", true);
      const online = await refreshEngineStatus();
      if (!online) throw new Error("Motor local offline.");
      const clip = await getSelectedVideoClipFrameInfo();
      const refPath = await extractLutReferenceFrameOnEngine(clip.mediaPath, clip.timeSeconds);
      customLutRefFramePath = refPath;
      customLutRefLabel = `Clipe: ${clip.clipName}`;
      updateLutRefThumbUi();
      renderLutGrid();
      logMsg(`Prévias das LUTs atualizadas com frame de "${clip.clipName}"!`, "ok");
    } catch (err) {
      logMsg(err instanceof Error ? err.message : String(err), "err");
    } finally {
      setBtnDisabled("btn-lut-grab-frame", false);
    }
  });

  $("btn-lut-reset-frame").addEventListener("click", () => {
    customLutRefFramePath = undefined;
    customLutRefLabel = "Padrão Show / Pele";
    updateLutRefThumbUi();
    renderLutGrid();
  });

  document.querySelectorAll(".lut-int-pill").forEach((pill) => {
    pill.addEventListener("click", () => {
      lutIntensityPct = Number(pill.getAttribute("data-lutint") || "100");
      document.querySelectorAll(".lut-int-pill").forEach((p) => p.classList.remove("active"));
      pill.classList.add("active");
    });
  });

  $("btn-lut-remove").addEventListener("click", async () => {
    try {
      const removed = await removeLumetriFromTimelineClips();
      logMsg(`${removed} efeito(s) Lumetri/LUT removido(s) da seleção.`, "ok");
    } catch (err) {
      logMsg(err instanceof Error ? err.message : String(err), "err");
    }
  });

  $("btn-lut-detect-profile").addEventListener("click", () => void runDetectClipLutProfile());

  $("lut-target-clip").addEventListener("click", () => {
    lutTargetMode = "clip";
    $("lut-target-clip").classList.add("selected");
    $("lut-target-adj").classList.remove("selected");
    $("lut-adj-colors-row").style.display = "none";
    renderLutGrid();
  });

  $("lut-target-adj").addEventListener("click", () => {
    lutTargetMode = "adjustment";
    $("lut-target-adj").classList.add("selected");
    $("lut-target-clip").classList.remove("selected");
    $("lut-adj-colors-row").style.display = "flex";
    renderLutGrid();
  });

  document.querySelectorAll(".lut-color-pill").forEach((pill) => {
    pill.addEventListener("click", () => {
      lutAdjColorKey = (pill.getAttribute("data-lutcolor") as LutLabelColorKey) || "magenta";
      document.querySelectorAll(".lut-color-pill").forEach((p) => p.classList.remove("active"));
      pill.classList.add("active");
    });
  });

  document.querySelectorAll(".lut-pick-opt").forEach((opt) => {
    opt.addEventListener("click", () => {
      const cat = opt.getAttribute("data-pickcat") || "Todos";
      const lutId = opt.getAttribute("data-picklut") || null;
      $("lut-manual-pick-modal").classList.remove("open");
      selectLutCategoryAndRecommendation(cat, lutId);
      const banner = $("lut-detect-banner");
      banner.style.display = "block";
      banner.className = "source-banner ready";
      banner.textContent = `Perfil selecionado manualmente: ${opt.querySelector(".fx-name")?.textContent || cat}`;
    });
  });

  $("btn-lut-pick-close").addEventListener("click", () => {
    $("lut-manual-pick-modal").classList.remove("open");
  });

  $("btn-lut-detect-ok").addEventListener("click", () => {
    $("lut-detect-result-modal").classList.remove("open");
  });

  $("btn-lut-apply-rec").addEventListener("click", () => {
    $("lut-detect-result-modal").classList.remove("open");
    const rec = lutItems.find((x) => x.id === lutRecommendedId);
    if (rec) void applyChosenLutToTimeline(rec);
  });

  $("btn-lut-applied-ok").addEventListener("click", () => {
    $("lut-applied-modal").classList.remove("open");
  });

  // Video Presets (.prfpset)
  document.querySelectorAll(".preset-src-pill").forEach((pill) => {
    pill.addEventListener("click", () => {
      const src = (pill.getAttribute("data-psrc") as "builtin" | "custom") || "builtin";
      currentPresetSource = src;
      currentPresetPack = "Todos";
      presetRenderLimit = 40;
      document.querySelectorAll(".preset-src-pill").forEach((p) => p.classList.remove("active"));
      pill.classList.add("active");
      renderPresetPackPills();
      renderPresetsList();
    });
  });

  $("preset-target-clip").addEventListener("click", () => {
    presetTargetMode = "clip";
    $("preset-target-clip").classList.add("selected");
    $("preset-target-adj").classList.remove("selected");
    $("preset-adj-colors-row").style.display = "none";
    renderPresetsList();
  });

  $("preset-target-adj").addEventListener("click", () => {
    presetTargetMode = "adjustment";
    $("preset-target-clip").classList.remove("selected");
    $("preset-target-adj").classList.add("selected");
    $("preset-adj-colors-row").style.display = "flex";
    renderPresetsList();
  });

  document.querySelectorAll(".preset-color-pill").forEach((pill) => {
    pill.addEventListener("click", () => {
      const col = (pill.getAttribute("data-pcolor") as LutLabelColorKey) || "magenta";
      presetAdjColorKey = col;
      document.querySelectorAll(".preset-color-pill").forEach((p) => p.classList.remove("active"));
      pill.classList.add("active");
    });
  });

  document.querySelectorAll(".preset-cat-pill").forEach((pill) => {
    pill.addEventListener("click", () => {
      currentPresetCategory = pill.getAttribute("data-pcat") || "Todos";
      presetRenderLimit = 40;
      document.querySelectorAll(".preset-cat-pill").forEach((p) => p.classList.remove("active"));
      pill.classList.add("active");
      renderPresetsList();
    });
  });

  const runPresetSearch = () => {
    presetSearchQuery = ($("preset-search-input") as HTMLInputElement).value;
    presetRenderLimit = 40;
    renderPresetsList();
  };
  $("btn-preset-search").addEventListener("click", runPresetSearch);
  $("preset-search-input").addEventListener("keydown", (e) => {
    if ((e as KeyboardEvent).key === "Enter") runPresetSearch();
  });

  $("btn-preset-folder").addEventListener("click", async () => {
    try {
      const folder = await uxp.storage.localFileSystem.getFolder();
      if (!folder?.nativePath) return;
      customPrfpsetDir = folder.nativePath;
      safeWritePref("dropcut.customPrfpsetDir", customPrfpsetDir);
      currentPresetSource = "custom";
      currentPresetCategory = "Todos";
      currentPresetPack = "Todos";
      presetRenderLimit = 40;
      document.querySelectorAll(".preset-src-pill").forEach((p) => {
        p.classList.toggle("active", p.getAttribute("data-psrc") === "custom");
      });
      document.querySelectorAll(".preset-cat-pill").forEach((p) => {
        p.classList.toggle("active", p.getAttribute("data-pcat") === "Todos");
      });
      updateCustomFolderClearButtons();
      await refreshPresetsList();
      logMsg(
        `Packs .prfpset carregados (${presetCustomItems.length} presets nativos em ${presetPackNames.length} pasta(s)).`,
        "ok"
      );
    } catch (err) {
      logMsg(err instanceof Error ? err.message : String(err), "err");
    }
  });

  $("btn-preset-clear-folder").addEventListener("click", async () => {
    customPrfpsetDir = undefined;
    safeRemovePref("dropcut.customPrfpsetDir");
    presetCustomItems = [];
    presetPackNames = [];
    currentPresetPack = "Todos";
    currentPresetSource = "builtin";
    document.querySelectorAll(".preset-src-pill").forEach((p) => {
      p.classList.toggle("active", p.getAttribute("data-psrc") === "builtin");
    });
    updateCustomFolderClearButtons();
    await refreshPresetsList();
    logMsg("Pasta de .prfpset removida.", "info");
  });

  // Auto Edit IA
  const openAutoEditSpacingModal = () => {
    if (isBusy) return;
    document.querySelectorAll(".ae-modal-choice").forEach((opt) => {
      const val = opt.getAttribute("data-aegap");
      const matches =
        autoEditGapMode === "auto"
          ? val === "auto"
          : val !== "auto" && Number(val) === autoEditGapSeconds;
      opt.classList.toggle("selected", matches);
    });
    $("autoedit-spacing-modal").classList.add("open");
  };

  $("btn-top-auto-edit").addEventListener("click", () => {
    const isAlreadyOnAe = $("tab-btn-autoedit").classList.contains("active");
    if (!isAlreadyOnAe) {
      switchTab("tab-btn-autoedit");
      return;
    }
    openAutoEditSpacingModal();
  });

  $("ae-src-timeline").addEventListener("click", () => {
    autoEditSourceMode = "timeline";
    updateAutoEditSourceUi();
  });

  $("ae-src-external").addEventListener("click", () => {
    autoEditSourceMode = "external";
    updateAutoEditSourceUi();
  });

  const pickAutoEditVideoFiles = async () => {
    try {
      const picked = await uxp.storage.localFileSystem.getFileForOpening({
        allowMultiple: true,
        types: ["mp4", "mov", "m4v", "mts", "mkv"],
      });
      const paths = extractPickedPaths(picked);
      if (paths.length === 0) return;
      autoEditSourceMode = "external";
      const added = addExternalAutoEditEntries(
        paths.map((p) => ({
          filePath: p,
          fileName: p.split(/[\\/]/).pop() || p,
          sizeBytes: 0,
        }))
      );
      updateAutoEditSourceUi();
      logMsg(`${added} take(s) adicionado(s) ao Auto Edit.`, "ok");
    } catch (err) {
      logMsg(err instanceof Error ? err.message : String(err), "err");
    }
  };

  $("btn-ae-pick-files").addEventListener("click", () => void pickAutoEditVideoFiles());
  $("ae-dropzone").addEventListener("click", () => void pickAutoEditVideoFiles());

  $("btn-ae-pick-folder").addEventListener("click", async () => {
    try {
      const folder = await uxp.storage.localFileSystem.getFolder();
      if (!folder?.nativePath) return;
      const online = await refreshEngineStatus();
      if (!online) throw new Error("Motor local offline.");
      const videos = await scanRotateFolderOnEngine(folder.nativePath);
      autoEditSourceMode = "external";
      const added = addExternalAutoEditEntries(videos);
      updateAutoEditSourceUi();
      logMsg(
        `${added} take(s) carregado(s) da pasta ${folder.nativePath}`,
        added > 0 ? "ok" : "info"
      );
    } catch (err) {
      logMsg(err instanceof Error ? err.message : String(err), "err");
    }
  });

  $("btn-ae-clear-files").addEventListener("click", () => {
    autoEditExternalFiles = [];
    updateAutoEditSourceUi();
  });

  const bindAeDropTarget = (targetEl: HTMLElement) => {
    targetEl.addEventListener("dragover", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      $("ae-dropzone").classList.add("dragover");
    });
    targetEl.addEventListener("dragleave", (ev) => {
      ev.preventDefault();
      $("ae-dropzone").classList.remove("dragover");
    });
    targetEl.addEventListener("drop", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      $("ae-dropzone").classList.remove("dragover");
      const dropped = extractDroppedVideoPaths((ev as DragEvent).dataTransfer);
      if (dropped.length === 0) {
        logMsg(
          "Solte arquivos de vídeo (.mp4, .mov, .m4v, .mts) ou clique em Escolher Arquivos / Abrir Pasta.",
          "info"
        );
        return;
      }
      autoEditSourceMode = "external";
      const added = addExternalAutoEditEntries(
        dropped.map((p) => ({
          filePath: p,
          fileName: p.split(/[\\/]/).pop() || p,
          sizeBytes: 0,
        }))
      );
      updateAutoEditSourceUi();
      logMsg(`${added} take(s) arrastado(s) para o Auto Edit!`, "ok");
    });
  };
  bindAeDropTarget($("ae-dropzone"));
  bindAeDropTarget($("ae-external-box"));

  $("ae-pos-after").addEventListener("click", () => {
    autoEditPlacementMode = "after";
    $("ae-pos-after").classList.add("selected");
    $("ae-pos-playhead").classList.remove("selected");
  });

  $("ae-pos-playhead").addEventListener("click", () => {
    autoEditPlacementMode = "playhead";
    $("ae-pos-playhead").classList.add("selected");
    $("ae-pos-after").classList.remove("selected");
  });

  $("ae-mode-highlights").addEventListener("click", () => {
    autoEditEditMode = "highlights";
    $("ae-mode-highlights").classList.add("selected");
    $("ae-mode-complete").classList.remove("selected");
  });

  $("ae-mode-complete").addEventListener("click", () => {
    autoEditEditMode = "complete";
    $("ae-mode-complete").classList.add("selected");
    $("ae-mode-highlights").classList.remove("selected");
  });

  $("toggle-ae-rotate").addEventListener("click", () => {
    autoEditAutoRotate = !autoEditAutoRotate;
    $("switch-ae-rotate").classList.toggle("on", autoEditAutoRotate);
  });

  $("toggle-ae-sfx").addEventListener("click", () => {
    autoEditAutoSfx = !autoEditAutoSfx;
    $("switch-ae-sfx").classList.toggle("on", autoEditAutoSfx);
  });

  $("toggle-ae-orig-audio").addEventListener("click", () => {
    autoEditIncludeOrigAudio = !autoEditIncludeOrigAudio;
    $("switch-ae-orig-audio").classList.toggle("on", autoEditIncludeOrigAudio);
  });

  $("toggle-ae-delete-originals").addEventListener("click", () => {
    autoEditDeleteOriginals = !autoEditDeleteOriginals;
    $("switch-ae-delete-originals").classList.toggle("on", autoEditDeleteOriginals);
  });

  $("btn-run-autoedit").addEventListener("click", () => {
    openAutoEditSpacingModal();
  });

  $("btn-stop-autoedit").addEventListener("click", () => {
    if (!activeAutoEditJobId && !isBusy) return;
    autoEditCancelRequested = true;
    setBtnDisabled("btn-stop-autoedit", true);
    $("btn-stop-autoedit-label").textContent = "PARANDO...";
    if (activeAutoEditJobId) {
      void cancelAutoEditJobOnEngine(activeAutoEditJobId).catch(() => {});
    }
    logMsg("Parando decupagem com IA...", "info");
  });

  document.querySelectorAll(".ae-gap-pill").forEach((pill) => {
    pill.addEventListener("click", () => {
      const raw = pill.getAttribute("data-aegap") || "auto";
      if (raw === "auto") {
        autoEditGapMode = "auto";
      } else {
        autoEditGapMode = "fixed";
        autoEditGapSeconds = Number(raw);
      }
      document.querySelectorAll(".ae-gap-pill").forEach((p) => p.classList.remove("active"));
      pill.classList.add("active");
    });
  });

  document.querySelectorAll(".ae-modal-choice").forEach((btn) => {
    btn.addEventListener("click", () => {
      const raw = btn.getAttribute("data-aegap") || "auto";
      if (raw === "auto") {
        autoEditGapMode = "auto";
      } else {
        autoEditGapMode = "fixed";
        autoEditGapSeconds = Number(raw);
      }
      document.querySelectorAll(".ae-gap-pill").forEach((p) => {
        p.classList.toggle("active", (p.getAttribute("data-aegap") || "") === raw);
      });
      $("autoedit-spacing-modal").classList.remove("open");
      void runAutoEditPipeline();
    });
  });

  $("btn-ae-spacing-cancel").addEventListener("click", () => {
    $("autoedit-spacing-modal").classList.remove("open");
  });

  $("btn-ae-done-ok").addEventListener("click", () => {
    $("autoedit-done-modal").classList.remove("open");
  });

  document.querySelectorAll(".ae-rot-fix-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const ang = Number(btn.getAttribute("data-aerot") || "0") as RotateAngle;
      void handleQuickFixAutoEditRotation(ang);
    });
  });
}

let activeAutoEditJobId: string | null = null;
let autoEditCancelRequested = false;

function setAutoEditProgress(visible: boolean, pct = 0, stage = ""): void {
  const wrap = $("autoedit-progress-wrap");
  const fill = $("autoedit-progress-fill");
  const stageEl = $("autoedit-progress-stage");
  const pctEl = $("autoedit-progress-pct");
  const heroBtn = $("btn-run-autoedit");
  const stopBtn = $("btn-stop-autoedit");
  const topBtn = $("btn-top-auto-edit");
  const heroTitle = $("ae-hero-title");
  const heroSub = $("ae-hero-sub");
  const stagePills = $("ae-stage-pills");
  const stepRot = $("ae-step-rot");
  const stepCut = $("ae-step-cut");
  const stepTl = $("ae-step-tl");

  wrap.classList.toggle("visible", visible);
  stagePills.classList.toggle("visible", visible);
  heroBtn.classList.toggle("running", visible);
  topBtn.classList.toggle("running", visible);
  stopBtn.style.display = visible ? "flex" : "none";
  if (!visible) {
    setBtnDisabled("btn-stop-autoedit", false);
    $("btn-stop-autoedit-label").textContent = "PARAR";
  }

  const clamped = Math.max(0, Math.min(100, pct));
  fill.style.width = `${clamped}%`;
  stageEl.textContent = stage;
  pctEl.textContent = `${Math.round(clamped)}%`;
  setGlobalLoader(visible, stage ? `Auto Edit IA: ${stage}` : "Auto Edit IA em andamento...", clamped);

  if (visible) {
    heroTitle.textContent = `DECUPANDO COM IA... ${Math.round(clamped)}%`;
    heroSub.textContent = stage || "Processando vídeo...";
    const sLow = stage.toLowerCase();
    const inTl = clamped >= 88 || sLow.includes("sfx") || sLow.includes("montando");
    const inCut = !inTl && (sLow.includes("melhores momentos") || clamped >= 55);
    stepRot.className = `ae-stage-step ${inCut || inTl ? "done" : "active"}`;
    stepCut.className = `ae-stage-step ${inTl ? "done" : inCut ? "active" : ""}`;
    stepTl.className = `ae-stage-step ${inTl ? "active" : ""}`;
  } else {
    heroTitle.textContent = "EXECUTAR AUTO EDIT IA";
    heroSub.textContent = "Decupa, rotaciona na vertical e aplica SFX";
    stepRot.className = "ae-stage-step";
    stepCut.className = "ae-stage-step";
    stepTl.className = "ae-stage-step";
  }
}

function updateAutoEditPreviewBox(): void {
  const box = $("autoedit-preview-box");
  if (!lastAutoEditJob || lastAutoEditJob.cuts.length === 0) {
    box.style.display = "none";
    return;
  }
  const cut = lastAutoEditJob.cuts[selectedAutoEditCutIdx] ?? lastAutoEditJob.cuts[0];
  if (!cut) {
    box.style.display = "none";
    return;
  }
  box.style.display = "block";
  const img = document.getElementById("ae-prev-img") as HTMLImageElement | null;
  if (img) {
    img.src = getAutoEditThumbUrl(
      cut.mediaPathToPlace,
      cut.previewTimeSeconds,
      autoEditThumbBust
    );
  }
  $("ae-prev-title").textContent = `${selectedAutoEditCutIdx + 1}. ${cut.clipName} (${cut.durationSeconds.toFixed(2)}s)`;
  const rotLabel =
    cut.rotatedAngle === -90
      ? "90° Horário"
      : cut.rotatedAngle === 90
        ? "90° Anti-Horário"
        : cut.rotatedAngle === 180
          ? "180° Invertido"
          : "0° Original";
  $("ae-prev-meta").textContent =
    `Trecho ${cut.inSeconds.toFixed(1)}s–${cut.outSeconds.toFixed(1)}s • Rotação atual: ${rotLabel}`;
  document.querySelectorAll(".ae-rot-fix-btn").forEach((b) => {
    const val = Number(b.getAttribute("data-aerot") || "0");
    b.classList.toggle("active", val === cut.rotatedAngle);
  });
}

function renderAutoEditReport(job: AutoEditJob): void {
  const box = $("autoedit-report-list");
  const badge = $("autoedit-summary-badge");
  badge.textContent = `${job.cuts.length} CORTES • ${job.totalDurationSeconds.toFixed(1)}s`;
  box.innerHTML = "";

  job.cuts.forEach((cut, idx) => {
    const row = document.createElement("div");
    row.className = "stem-row";
    row.style.cursor = "pointer";
    if (idx === selectedAutoEditCutIdx) {
      row.style.borderColor = "#22d3ee";
      row.style.backgroundColor = "#0e2230";
    }

    const thumb = document.createElement("img");
    thumb.src = getAutoEditThumbUrl(
      cut.mediaPathToPlace,
      cut.previewTimeSeconds,
      autoEditThumbBust
    );
    thumb.alt = cut.clipName;
    thumb.style.cssText =
      "width:40px;height:40px;object-fit:contain;border-radius:6px;background-color:#040508;border:1px solid #2b324d;margin-right:8px;flex-shrink:0;";
    row.appendChild(thumb);

    const info = document.createElement("div");
    info.className = "stem-info";

    const title = document.createElement("div");
    title.className = "stem-title";
    title.textContent = `${idx + 1}. ${cut.clipName} (${cut.durationSeconds.toFixed(2)}s)`;
    info.appendChild(title);

    const rotNote = cut.wasRotated ? ` • Girado (${cut.rotatedAngle}°)` : "";
    const sfxNote = cut.sfxAttached ? ` • SFX: ${cut.sfxAttached}` : "";
    const sub = document.createElement("div");
    sub.className = "stem-file";
    sub.textContent = `Trecho ${cut.inSeconds.toFixed(1)}s–${cut.outSeconds.toFixed(1)}s • Energia ${Math.round(cut.energyScore * 100)}%${rotNote}${sfxNote}`;
    info.appendChild(sub);

    const energyBadge = document.createElement("span");
    energyBadge.className = `badge${cut.wasRotated ? " amber" : " cyan"}`;
    energyBadge.style.cssText = "flex-shrink:0;margin-left:6px;";
    energyBadge.textContent = cut.wasRotated
      ? `${cut.rotatedAngle}°`
      : `${Math.round(cut.energyScore * 100)}%`;

    row.addEventListener("click", () => {
      selectedAutoEditCutIdx = idx;
      updateAutoEditPreviewBox();
      renderAutoEditReport(job);
    });

    row.appendChild(info);
    row.appendChild(energyBadge);
    box.appendChild(row);
  });

  updateAutoEditPreviewBox();
}

async function handleQuickFixAutoEditRotation(angle: RotateAngle): Promise<void> {
  if (!lastAutoEditJob || isBusy) return;
  const cut = lastAutoEditJob.cuts[selectedAutoEditCutIdx];
  if (!cut) return;

  isBusy = true;
  try {
    const res = await fixAutoEditRotationOnEngine(cut.sourcePath, angle);
    await replaceAutoEditClipRotationOnTimeline({
      newMediaPath: res.updatedPath,
      timelineAbsoluteSeconds: lastAutoEditStartSeconds + cut.timelineStartSeconds,
      inSeconds: cut.inSeconds,
      outSeconds: cut.outSeconds,
      videoTrackIndex: lastAutoEditVideoTrackIdx,
      includeCameraAudio: autoEditIncludeOrigAudio,
    });
    cut.mediaPathToPlace = res.updatedPath;
    cut.rotatedAngle = res.rotatedAngle;
    cut.wasRotated = res.rotatedAngle !== 0;
    autoEditThumbBust += 1;
    renderAutoEditReport(lastAutoEditJob);
    logMsg(`Rotação de "${cut.clipName}" atualizada na timeline (${res.rotatedAngle}°)!`, "ok");
  } catch (err) {
    logMsg(err instanceof Error ? err.message : String(err), "err");
  } finally {
    isBusy = false;
  }
}

async function waitForAutoEditJob(jobId: string): Promise<AutoEditJob> {
  while (true) {
    if (autoEditCancelRequested) {
      throw new Error("AUTOEDIT_CANCELLED");
    }
    const job = await getAutoEditStatusOnEngine(jobId);
    if (autoEditCancelRequested || job.status === "cancelled") {
      throw new Error("AUTOEDIT_CANCELLED");
    }
    setAutoEditProgress(true, job.progress, job.stage);
    if (job.status === "done") return job;
    if (job.status === "error") {
      throw new Error(job.error || "Falha ao executar Auto Edit.");
    }
    await new Promise((r) => setTimeout(r, 450));
  }
}

function extractDroppedVideoPaths(dt: DataTransfer | null): string[] {
  if (!dt) return [];
  const validExt = /\.(mp4|mov|m4v|mts|mkv)$/i;
  const found: string[] = [];

  if (dt.files && dt.files.length > 0) {
    for (let i = 0; i < dt.files.length; i++) {
      const f = dt.files[i] as unknown as { nativePath?: string; path?: string; name?: string };
      const p = f?.nativePath || f?.path || "";
      if (p && validExt.test(p)) found.push(p);
    }
  }

  if (found.length === 0) {
    const uriText = dt.getData("text/uri-list") || dt.getData("text/plain") || "";
    for (const rawLine of uriText.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith("#")) continue;
      let decoded = line;
      if (line.toLowerCase().startsWith("file:///")) {
        decoded = decodeURIComponent(line.slice(8)).replace(/\//g, "\\");
      } else if (line.toLowerCase().startsWith("file://")) {
        decoded = decodeURIComponent(line.slice(7)).replace(/\//g, "\\");
      }
      if (validExt.test(decoded)) found.push(decoded);
    }
  }

  return [...new Set(found)];
}

function addExternalAutoEditEntries(entries: ScannedRotateVideo[]): number {
  const existing = new Set(autoEditExternalFiles.map((f) => f.filePath.toLowerCase()));
  let added = 0;
  for (const item of entries) {
    if (!item.filePath) continue;
    const key = item.filePath.toLowerCase();
    if (!existing.has(key)) {
      autoEditExternalFiles.push(item);
      existing.add(key);
      added += 1;
    }
  }
  return added;
}

function renderAutoEditExternalFiles(): void {
  const box = $("ae-ext-files-list");
  if (autoEditExternalFiles.length === 0) {
    box.innerHTML =
      '<div class="empty-box" style="padding:10px;">Nenhum take externo adicionado ainda.</div>';
    return;
  }

  box.innerHTML = "";
  autoEditExternalFiles.forEach((f, idx) => {
    const row = document.createElement("div");
    row.className = "stem-row";
    row.style.padding = "5px 8px";

    const info = document.createElement("div");
    info.className = "stem-info";
    const t = document.createElement("div");
    t.className = "stem-title";
    t.style.fontSize = "11px";
    t.textContent = `${idx + 1}. ${f.fileName}`;
    const sub = document.createElement("div");
    sub.className = "stem-file";
    sub.textContent = getParentFolder(f.filePath);
    info.appendChild(t);
    info.appendChild(sub);

    const rmBtn = document.createElement("div");
    rmBtn.className = "play-btn";
    rmBtn.setAttribute("role", "button");
    rmBtn.style.cssText =
      "min-height:22px;padding:2px 7px;font-size:10px;border-color:#881337;color:#fda4af;";
    rmBtn.textContent = "✕";
    rmBtn.addEventListener("click", () => {
      autoEditExternalFiles.splice(idx, 1);
      updateAutoEditSourceUi();
    });

    row.appendChild(info);
    row.appendChild(rmBtn);
    box.appendChild(row);
  });
}

function updateAutoEditSourceUi(): void {
  const isExternal = autoEditSourceMode === "external";
  $("ae-src-timeline").classList.toggle("selected", !isExternal);
  $("ae-src-external").classList.toggle("selected", isExternal);
  $("ae-external-box").style.display = isExternal ? "flex" : "none";

  const aeBadge = document.getElementById("autoedit-sel-badge");
  if (aeBadge) {
    aeBadge.textContent = isExternal
      ? `${autoEditExternalFiles.length} TAKE(S) DO PC`
      : lastTimelineSelectionName.toUpperCase();
  }
  renderAutoEditExternalFiles();
}

async function runAutoEditPipeline(): Promise<void> {
  if (isBusy) return;
  if (autoEditSourceMode === "external" && autoEditExternalFiles.length === 0) {
    logMsg(
      'Adicione ou arraste takes na aba Auto Edit (ou troque para "Timeline do Premiere").',
      "err"
    );
    return;
  }

  isBusy = true;
  autoEditCancelRequested = false;
  activeAutoEditJobId = null;
  setBtnDisabled("btn-run-autoedit", true);
  setAutoEditProgress(
    true,
    4,
    autoEditSourceMode === "external"
      ? `Preparando ${autoEditExternalFiles.length} take(s) do PC...`
      : "Lendo takes selecionados na timeline..."
  );

  try {
    const online = await refreshEngineStatus();
    if (!online) throw new Error("Motor local offline.");

    const sel = await getAutoEditSelectionContext(
      autoEditSourceMode === "external" ? autoEditExternalFiles : undefined
    );
    const startSeconds =
      autoEditPlacementMode === "after"
        ? sel.maxEndSeconds <= 0.05
          ? 0
          : Number((sel.maxEndSeconds + 1.0).toFixed(2))
        : Math.max(0, sel.playheadSeconds);
    const destVideoTrackIdx =
      autoEditSourceMode === "external"
        ? autoEditPlacementMode === "after"
          ? 0
          : 1
        : autoEditPlacementMode === "after"
          ? sel.maxTrackIndex
          : sel.maxTrackIndex + 1;

    const beatOffsets = sel.allMarkerSeconds
      .filter((t) => t >= startSeconds)
      .map((t) => Number((t - startSeconds).toFixed(3)));

    logMsg(
      `Auto Edit IA iniciado para ${sel.clips.length} take(s) (${sel.sequenceWidth}x${sel.sequenceHeight})...`,
      "info"
    );

    const jobId = await startAutoEditOnEngine({
      clips: sel.clips,
      sequenceWidth: sel.sequenceWidth,
      sequenceHeight: sel.sequenceHeight,
      autoRotate: autoEditAutoRotate,
      autoSfx: autoEditAutoSfx,
      editMode: autoEditEditMode,
      beatMarkersSeconds: beatOffsets.length > 0 ? beatOffsets : undefined,
      gapSeconds: autoEditGapSeconds,
      gapMode: autoEditGapMode,
    });
    activeAutoEditJobId = jobId;
    if (autoEditCancelRequested) {
      void cancelAutoEditJobOnEngine(jobId).catch(() => {});
      throw new Error("AUTOEDIT_CANCELLED");
    }

    const job = await waitForAutoEditJob(jobId);
    if (autoEditCancelRequested) {
      throw new Error("AUTOEDIT_CANCELLED");
    }
    setAutoEditProgress(true, 97, "Montando sequência e inserindo SFX no Premiere...");

    const timelineRes = await buildAutoEditOnTimeline({
      cuts: job.cuts,
      sfxCues: job.sfxCues,
      startSeconds,
      videoTrackIndex: destVideoTrackIdx,
      includeCameraAudio: autoEditIncludeOrigAudio,
    });

    let deletedOriginalsCount = 0;
    if (autoEditDeleteOriginals) {
      setAutoEditProgress(true, 99, "Removendo clipes originais após decupagem...");
      if (autoEditSourceMode === "timeline" && sel.sourceTimelineItems?.length) {
        deletedOriginalsCount = await removeOriginalAutoEditClipsFromTimeline(sel.sourceTimelineItems);
      } else if (autoEditSourceMode === "external") {
        const activePlacedPaths = new Set(job.cuts.map((c) => c.mediaPathToPlace.toLowerCase()));
        const safeDiskToTrash = sel.clips
          .map((c) => c.mediaPath)
          .filter((p) => !activePlacedPaths.has(p.toLowerCase()));
        if (safeDiskToTrash.length > 0) {
          const cleanRes = await cleanupAutoEditOriginalsOnEngine(safeDiskToTrash).catch(() => ({
            ok: false,
            removedCount: 0,
          }));
          deletedOriginalsCount = cleanRes.removedCount;
        }
        autoEditExternalFiles = [];
        renderAutoEditExternalFiles();
      }
    }

    lastAutoEditJob = job;
    lastAutoEditStartSeconds = startSeconds;
    lastAutoEditVideoTrackIdx = destVideoTrackIdx;
    selectedAutoEditCutIdx = 0;
    autoEditThumbBust += 1;

    renderAutoEditReport(job);
    setAutoEditProgress(false);

    const modeDesc =
      job.gapMode === "auto"
        ? "Automático IA"
        : job.gapSeconds === 0
          ? "Colado (0s)"
          : `${job.gapSeconds}s entre takes`;
    const cutModeDesc = autoEditEditMode === "complete" ? "Decupagem Completa" : "Melhores Cortes";
    const cleanedInfo =
      job.filteredBadSeconds && job.filteredBadSeconds > 0
        ? ` • ${job.filteredBadSeconds.toFixed(1)}s tremidos/baixos filtrados`
        : "";
    const delInfo =
      autoEditDeleteOriginals && deletedOriginalsCount > 0
        ? ` • ${deletedOriginalsCount} bruto(s) removido(s)`
        : "";

    $("ae-done-body").innerHTML =
      `Decupagem concluída com sucesso (<b>${escapeHtml(cutModeDesc)}</b>) na track <b>V${timelineRes.videoTrackNumber}</b> (espaçamento: <b>${escapeHtml(modeDesc)}</b>).`;
    $("ae-done-stats").textContent =
      `${timelineRes.placedCuts} cortes (${job.totalDurationSeconds.toFixed(1)}s) • ${job.rotatedCount} rotacionados • ${timelineRes.placedSfx} SFX (A${timelineRes.sfxTrackNumber})${cleanedInfo}${delInfo}`;
    $("autoedit-done-modal").classList.add("open");

    logMsg(
      `Auto Edit (${cutModeDesc}) concluído em V${timelineRes.videoTrackNumber}: ${timelineRes.placedCuts} corte(s) (${job.totalDurationSeconds.toFixed(1)}s), ${job.rotatedCount} rotacionado(s), ${timelineRes.placedSfx} SFX${cleanedInfo}${delInfo}!`,
      "ok"
    );
  } catch (err) {
    setAutoEditProgress(false);
    if (
      autoEditCancelRequested ||
      (err instanceof Error && err.message === "AUTOEDIT_CANCELLED")
    ) {
      logMsg("Decupagem com IA interrompida pelo usuário.", "info");
    } else {
      logMsg(err instanceof Error ? err.message : String(err), "err");
    }
  } finally {
    activeAutoEditJobId = null;
    autoEditCancelRequested = false;
    isBusy = false;
    setBtnDisabled("btn-run-autoedit", false);
  }
}

let activeBetaStatus: BetaStatusResponse | null = null;
let betaFbCategory = "Auto Edit IA";
let betaFbRating = 5;

function formatBetaRemaining(ms: number): string {
  if (ms <= 0) return "Expirado";
  const hrs = Math.floor(ms / 3600000);
  if (hrs >= 24 * 365 * 5) return "PRO Vitalício";
  if (hrs >= 24) {
    const days = Math.floor(hrs / 24);
    return `${days}d`;
  }
  const mins = Math.floor((ms % 3600000) / 60000);
  if (hrs >= 1) return `${hrs}h${mins > 0 ? ` ${mins}m` : ""}`;
  return `${Math.max(1, mins)}m`;
}

let offlineRetryTimer: ReturnType<typeof setTimeout> | null = null;

function applyBetaUiState(st: BetaStatusResponse | null, engineOffline = false): void {
  activeBetaStatus = st;
  const gate = $("beta-gate-modal");
  const titleEl = $("beta-gate-title");
  const introEl = $("beta-gate-intro");
  const expBox = $("beta-gate-expired-box");
  const formEl = $("beta-gate-form");
  const errEl = $("beta-gate-err");
  const timerLbl = $("beta-timer-label");
  const accBtnLbl = $("account-btn-label");

  if (engineOffline || !st) {
    gate.classList.add("open");
    titleEl.textContent = "Conectando ao DropCut Engine...";
    introEl.style.display = "block";
    introEl.textContent =
      "Aguardando o motor local responder em 127.0.0.1:48720. Se acabou de ligar o PC, aguarde alguns segundos ou clique em Reconectar Motor.";
    expBox.style.display = "none";
    formEl.style.display = "none";
    errEl.style.display = "none";
    timerLbl.textContent = "Suporte";
    accBtnLbl.textContent = "Conta";
    if (!offlineRetryTimer) {
      offlineRetryTimer = setTimeout(() => {
        offlineRetryTimer = null;
        void refreshBetaGate();
      }, 3000);
    }
    return;
  }

  if (offlineRetryTimer) {
    clearTimeout(offlineRetryTimer);
    offlineRetryTimer = null;
  }

  if (st.authenticated && !st.expired && !st.kicked) {
    gate.classList.remove("open");
    errEl.style.display = "none";
    const planLabel = st.owner
      ? "Criador (PRO)"
      : st.lifetimeNumber
        ? `Vitalício #${String(st.lifetimeNumber).padStart(3, "0")}/300`
        : formatBetaRemaining(st.remainingMs);
    timerLbl.textContent = st.owner ? "Criador" : "Suporte";
    accBtnLbl.textContent = st.owner ? "Criador" : st.email ? st.email.split("@")[0].slice(0, 14) : "Conta";
    $("beta-fb-meta").textContent = `${st.email || st.testerName || st.testerLabel || "Cliente PRO"} • ${st.platform}`;
    $("acc-email").textContent = st.email || st.testerLabel || st.testerName || "Conta Ativa";
    $("acc-plan").textContent = planLabel;
    $("acc-device").textContent = `${st.deviceName || "Este PC"} (${st.platform})`;
    void maybeShowWelcomeTourOnFirstRun();
    return;
  }

  $("account-modal").classList.remove("open");
  gate.classList.add("open");
  introEl.innerHTML =
    'Entre com o mesmo <b>e-mail da compra</b> e sua senha para liberar todos os recursos neste computador (<b>1 PC ativo por licença</b>).';
  timerLbl.textContent = st.expired ? "Encerrada" : "Suporte";
  accBtnLbl.textContent = "Login";

  if (st.expired && !st.kicked) {
    titleEl.textContent = "Licença Desativada";
    introEl.style.display = "none";
    expBox.style.display = "block";
    formEl.style.display = "flex";
    errEl.style.display = st.error ? "block" : "none";
    errEl.textContent = st.error || "";
  } else {
    titleEl.textContent = st.kicked ? "Sessão Ativada em Outro PC" : "Entrar no DropCut Studio";
    introEl.style.display = "block";
    expBox.style.display = "none";
    formEl.style.display = "flex";
    if (st.error) {
      errEl.style.display = "block";
      errEl.textContent = st.error;
    } else {
      errEl.style.display = "none";
    }
  }
}

async function refreshBetaGate(): Promise<void> {
  try {
    const st = await getBetaStatusOnEngine();
    applyBetaUiState(st, false);
  } catch {
    applyBetaUiState(null, true);
  }
}

let welcomeTourChecked = false;
let updateCheckRan = false;
let latestUpdateUrl = "";

async function runSilentUpdateCheck(openModal = false): Promise<void> {
  if (!openModal && updateCheckRan) return;
  updateCheckRan = true;
  const btn = $("btn-open-update");
  const lbl = $("update-btn-label");
  const titleEl = $("update-modal-title");
  const versEl = $("update-modal-vers");
  const notesEl = $("update-modal-notes");
  const dlBtn = $("btn-update-download");
  const statusEl = $("update-modal-status");
  if (openModal) {
    statusEl.style.display = "none";
    $("update-modal").classList.add("open");
    versEl.textContent = "Verificando versão no servidor...";
  }
  try {
    const info = await checkUpdateOnEngine();
    latestUpdateUrl = info.downloadUrl || "";
    versEl.textContent = `Instalada: v${info.currentVersion}  •  Última: v${info.latestVersion}`;
    if (info.hasUpdate) {
      lbl.textContent = `Nova v${info.latestVersion}!`;
      btn.style.borderColor = "#10b981";
      btn.style.backgroundColor = "#064e3b";
      btn.style.color = "#6ee7b7";
      titleEl.textContent = `Nova Atualização v${info.latestVersion}!`;
      notesEl.textContent = info.notes || "Nova versão disponível com melhorias e correções.";
      dlBtn.style.display = latestUpdateUrl ? "flex" : "none";
      if (!latestUpdateUrl) {
        statusEl.style.display = "block";
        statusEl.style.color = "#fde68a";
        statusEl.textContent = "Atualização anunciada! Peça o novo link direto ao @rogerhenriqueofficial se o download automático ainda não foi publicado.";
      }
      if (!openModal) {
        logMsg(`Nova atualização DropCut v${info.latestVersion} disponível! Clique em Update no rodapé para baixar.`, "ok");
      }
    } else {
      lbl.textContent = `v${info.currentVersion}`;
      btn.style.borderColor = "#333846";
      btn.style.backgroundColor = "#1C1F26";
      btn.style.color = "#D1D5DB";
      titleEl.textContent = "DropCut Atualizado!";
      notesEl.textContent = `Você já está na última versão (v${info.currentVersion}).${info.notes ? ` Novidades: ${info.notes}` : ""}`;
      dlBtn.style.display = "none";
    }
  } catch (err) {
    if (openModal) {
      versEl.textContent = "Falha ao verificar servidor";
      notesEl.textContent = err instanceof Error ? err.message : String(err);
      dlBtn.style.display = "none";
    }
  }
}

async function maybeShowWelcomeTourOnFirstRun(): Promise<void> {
  void runSilentUpdateCheck(false);
  if (welcomeTourChecked) return;
  welcomeTourChecked = true;
  try {
    const prefs = await getLibraryPrefsOnEngine();
    if (!customSfxDir && prefs.customSfxDir) {
      customSfxDir = prefs.customSfxDir;
      safeWritePref("dropcut.customSfxDir", customSfxDir);
      updateCustomFolderClearButtons();
    }
    if (!customOverlayDir && prefs.customOverlayDir) {
      customOverlayDir = prefs.customOverlayDir;
      safeWritePref("dropcut.customOverlayDir", customOverlayDir);
      updateCustomFolderClearButtons();
    }
    if (!safeReadPref("dropcut.v1WelcomeSeen") && !prefs.onboardingSeen) {
      $("welcome-tour-modal").classList.add("open");
    }
  } catch {
    // ignore
  }
}

function setupUxpDockedScrollSupport(): void {
  const mainContent = document.getElementById("main-content");
  const sfxScrollWrap = document.querySelector("#tab-sfx .sfx-scroll-wrap") as HTMLElement | null;

  // IMPORTANT: Never override documentElement/body style.height with window.innerHeight in Adobe UXP:
  // under Windows DPI scaling (125%/150%) or floating windows, window.innerHeight exceeds the CSS
  // viewport and clips the footer / breaks native scrolling! Pure CSS height:100vh handles sizing.
  document.documentElement.style.height = "";
  document.body.style.height = "";

  const subpixelRemainder = new WeakMap<HTMLElement, number>();

  const isScrollableInDir = (el: HTMLElement, dy: number): boolean => {
    const oy = window.getComputedStyle(el).overflowY;
    if (oy !== "auto" && oy !== "scroll") return false;
    if (el.scrollHeight <= el.clientHeight + 2) return false;
    if (dy > 0) return el.scrollTop + el.clientHeight < el.scrollHeight - 1;
    if (dy < 0) return el.scrollTop > 1;
    return false;
  };

  const findScrollTarget = (target: EventTarget | null, dy: number): HTMLElement | null => {
    let cur = target instanceof HTMLElement ? target : null;
    while (cur && cur !== document.documentElement) {
      if (isScrollableInDir(cur, dy)) {
        return cur;
      }
      cur = cur.parentElement;
    }

    const sfxTab = document.getElementById("tab-sfx");
    if (sfxTab?.classList.contains("active") && sfxScrollWrap && isScrollableInDir(sfxScrollWrap, dy)) {
      return sfxScrollWrap;
    }
    if (mainContent && isScrollableInDir(mainContent, dy)) {
      return mainContent;
    }
    if (document.body.scrollHeight > document.body.clientHeight + 2) {
      return document.body;
    }
    if (document.documentElement.scrollHeight > document.documentElement.clientHeight + 2) {
      return document.documentElement;
    }
    return mainContent;
  };

  // Docked UXP panels on Windows can swallow native mouse wheel / trackpad scrolling inside flex containers;
  // only apply fallback scroll if native scrolling did not move scrollTop after the event tick.
  document.addEventListener(
    "wheel",
    (ev: WheelEvent) => {
      if (ev.ctrlKey) return;
      let dy = ev.deltaY;
      if (ev.deltaMode === 1) dy *= 34;
      else if (ev.deltaMode === 2) dy *= 240;
      if (!Number.isFinite(dy) || Math.abs(dy) < 0.05) return;

      const scroller = findScrollTarget(ev.target, dy);
      if (!scroller) return;

      const beforeTop = scroller.scrollTop;
      setTimeout(() => {
        if (Math.abs(scroller.scrollTop - beforeTop) >= 0.5) {
          return;
        }
        const total = dy + (subpixelRemainder.get(scroller) ?? 0);
        const step = Math.trunc(total);
        subpixelRemainder.set(scroller, total - step);
        if (step !== 0) {
          const maxTop = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
          scroller.scrollTop = Math.max(0, Math.min(maxTop, beforeTop + step));
        }
      }, 24);
    },
    { passive: true }
  );
}

function dismissWelcomeTour(): void {
  $("welcome-tour-modal").classList.remove("open");
  safeWritePref("dropcut.v1WelcomeSeen", "1");
  void saveLibraryPrefsOnEngine({ onboardingSeen: true });
}

function setupBetaModals(): void {
  $("btn-open-welcome-tour").addEventListener("click", () => {
    $("welcome-tour-modal").classList.add("open");
  });
  $("btn-tour-start").addEventListener("click", () => {
    dismissWelcomeTour();
  });
  $("btn-tour-go-sfx").addEventListener("click", () => {
    dismissWelcomeTour();
    $("tab-btn-sfx").click();
  });
  $("btn-tour-go-ov").addEventListener("click", () => {
    dismissWelcomeTour();
    $("tab-btn-overlays").click();
  });

  $("btn-open-update").addEventListener("click", (ev) => {
    ev.stopPropagation();
    void runSilentUpdateCheck(true);
  });
  $("btn-update-refresh").addEventListener("click", () => {
    void runSilentUpdateCheck(true);
  });
  $("btn-update-close").addEventListener("click", () => {
    $("update-modal").classList.remove("open");
  });
  $("btn-update-download").addEventListener("click", async () => {
    const statusEl = $("update-modal-status");
    try {
      setGlobalLoader(true, "Baixando e aplicando atualização automática do DropCut...", 50);
      const res = await downloadUpdateOnEngine(latestUpdateUrl);
      setGlobalLoader(true, `Instalando DropCut v${res.version} (sem desinstalar)...`, 85);
      const applied = await applyUpdateOnEngine(res.savedPath);
      setGlobalLoader(false);
      statusEl.style.display = "block";
      statusEl.style.color = "#34d399";
      statusEl.textContent = applied.launched
        ? `✓ v${res.version} (${(res.bytes / 1048576).toFixed(1)} MB) baixada! ${applied.message}`
        : `✓ Baixado (${(res.bytes / 1048576).toFixed(1)} MB) em: ${res.savedPath}. Execute o instalador para atualizar sem perder sua licença!`;
      logMsg(`Atualização v${res.version}: ${applied.message}`, "ok");
    } catch (err) {
      setGlobalLoader(false);
      statusEl.style.display = "block";
      statusEl.style.color = "#fda4af";
      statusEl.textContent = err instanceof Error ? err.message : String(err);
    }
  });

  const setBetaAuthTab = (resetMode: boolean) => {
    $("beta-panel-login").style.display = resetMode ? "none" : "flex";
    $("beta-panel-reset").style.display = resetMode ? "flex" : "none";
    const tabLogin = $("beta-tab-login");
    const tabReset = $("beta-tab-reset");
    tabLogin.style.borderColor = resetMode ? "#272B35" : "#F59E0B";
    tabLogin.style.color = resetMode ? "#9CA3AF" : "#FBBF24";
    tabReset.style.borderColor = resetMode ? "#F59E0B" : "#272B35";
    tabReset.style.color = resetMode ? "#FBBF24" : "#9CA3AF";
    $("beta-gate-err").style.display = "none";
  };

  $("beta-tab-login").addEventListener("click", () => setBetaAuthTab(false));
  $("beta-tab-reset").addEventListener("click", () => setBetaAuthTab(true));

  $("btn-beta-activate").addEventListener("click", async () => {
    const emailVal = ($("beta-in-name") as HTMLInputElement).value.trim();
    const passVal = ($("beta-in-code") as HTMLInputElement).value;
    const errEl = $("beta-gate-err");
    try {
      setGlobalLoader(true, "Autenticando conta DropCut Studio...", 55);
      const st = await activateBetaCodeOnEngine({ email: emailVal, password: passVal });
      setGlobalLoader(false);
      applyBetaUiState(st, false);
      if (st.authenticated) {
        logMsg(`DropCut Studio conectado para ${st.email || st.testerLabel || "Conta Ativa"} (${st.deviceName || st.platform}).`, "ok");
      } else {
        errEl.style.display = "block";
        errEl.style.color = "#FCA5A5";
        errEl.textContent = st.error || "E-mail ou senha incorretos.";
      }
    } catch (err) {
      setGlobalLoader(false);
      errEl.style.display = "block";
      errEl.style.color = "#FCA5A5";
      errEl.textContent = err instanceof Error ? err.message : "Erro ao validar no motor local.";
    }
  });

  $("btn-beta-send-code").addEventListener("click", async () => {
    const email = ($("beta-reset-email") as HTMLInputElement).value.trim();
    const errEl = $("beta-gate-err");
    try {
      setGlobalLoader(true, "Enviando código para seu e-mail...", 50);
      const out = await requestResetCodeOnEngine(email);
      setGlobalLoader(false);
      errEl.style.display = "block";
      errEl.style.color = "#34D399";
      errEl.textContent = out.message || "Código enviado! Verifique seu e-mail.";
    } catch (err) {
      setGlobalLoader(false);
      errEl.style.display = "block";
      errEl.style.color = "#FCA5A5";
      errEl.textContent = err instanceof Error ? err.message : "Erro ao enviar código.";
    }
  });

  $("btn-beta-reset-submit").addEventListener("click", async () => {
    const email = ($("beta-reset-email") as HTMLInputElement).value.trim();
    const code = ($("beta-reset-code") as HTMLInputElement).value.trim();
    const newPassword = ($("beta-reset-newpass") as HTMLInputElement).value;
    const errEl = $("beta-gate-err");
    try {
      setGlobalLoader(true, "Salvando nova senha e entrando...", 55);
      await resetPasswordOnEngine({ email, code, newPassword });
      const st = await activateBetaCodeOnEngine({ email, password: newPassword });
      setGlobalLoader(false);
      applyBetaUiState(st, false);
      if (st.authenticated) {
        logMsg(`Senha definida e conta conectada (${st.email}).`, "ok");
      } else {
        setBetaAuthTab(false);
        ($("beta-in-name") as HTMLInputElement).value = email;
        errEl.style.display = "block";
        errEl.style.color = "#34D399";
        errEl.textContent = "Senha salva! Agora entre com sua senha.";
      }
    } catch (err) {
      setGlobalLoader(false);
      errEl.style.display = "block";
      errEl.style.color = "#FCA5A5";
      errEl.textContent = err instanceof Error ? err.message : "Erro ao redefinir senha.";
    }
  });

  // Account modal (Logoff, Change Password, Uninstall)
  let uninstallConfirmStep = false;
  const resetUninstallBtn = () => {
    uninstallConfirmStep = false;
    $("btn-acc-uninstall").innerHTML = "<span>Desinstalar DropCut deste computador</span>";
  };

  $("btn-open-account").addEventListener("click", (ev) => {
    ev.stopPropagation();
    $("acc-status").style.display = "none";
    ($("acc-cur-pass") as HTMLInputElement).value = "";
    ($("acc-new-pass") as HTMLInputElement).value = "";
    resetUninstallBtn();
    $("account-modal").classList.add("open");
  });

  $("btn-acc-close").addEventListener("click", () => {
    resetUninstallBtn();
    $("account-modal").classList.remove("open");
  });

  $("btn-acc-change-pass").addEventListener("click", async () => {
    const email = activeBetaStatus?.email || "";
    const currentPassword = ($("acc-cur-pass") as HTMLInputElement).value;
    const newPassword = ($("acc-new-pass") as HTMLInputElement).value;
    const statusEl = $("acc-status");
    if (!email) {
      statusEl.style.display = "block";
      statusEl.style.color = "#FCA5A5";
      statusEl.textContent = "Alteração de senha disponível apenas para contas por e-mail.";
      return;
    }
    try {
      setGlobalLoader(true, "Atualizando senha da conta...", 60);
      const out = await resetPasswordOnEngine({ email, currentPassword, newPassword });
      setGlobalLoader(false);
      ($("acc-cur-pass") as HTMLInputElement).value = "";
      ($("acc-new-pass") as HTMLInputElement).value = "";
      statusEl.style.display = "block";
      statusEl.style.color = "#34D399";
      statusEl.textContent = `✓ ${out.message}`;
    } catch (err) {
      setGlobalLoader(false);
      statusEl.style.display = "block";
      statusEl.style.color = "#FCA5A5";
      statusEl.textContent = err instanceof Error ? err.message : "Erro ao atualizar senha.";
    }
  });

  $("btn-acc-logout").addEventListener("click", async () => {
    const statusEl = $("acc-status");
    try {
      setGlobalLoader(true, "Deslogando conta deste computador...", 60);
      await logoutBetaOnEngine();
      setGlobalLoader(false);
      $("account-modal").classList.remove("open");
      applyBetaUiState(
        {
          ok: true,
          configuredRemote: true,
          authenticated: false,
          expired: false,
          kicked: false,
          owner: false,
          platform: activeBetaStatus?.platform || "win32",
          machineId: activeBetaStatus?.machineId || "",
          remainingMs: 0,
        },
        false
      );
      logMsg("Você saiu da sua conta DropCut Studio neste computador.", "ok");
    } catch (err) {
      setGlobalLoader(false);
      statusEl.style.display = "block";
      statusEl.style.color = "#FCA5A5";
      statusEl.textContent = err instanceof Error ? err.message : "Erro ao deslogar.";
    }
  });

  $("btn-acc-uninstall").addEventListener("click", async () => {
    const statusEl = $("acc-status");
    if (!uninstallConfirmStep) {
      uninstallConfirmStep = true;
      $("btn-acc-uninstall").innerHTML = "<span>⚠ Clique novamente para CONFIRMAR Desinstalação</span>";
      return;
    }
    try {
      setGlobalLoader(true, "Desinstalando DropCut Studio deste computador...", 75);
      const res = await uninstallDropCutOnEngine();
      setGlobalLoader(false);
      resetUninstallBtn();
      statusEl.style.display = "block";
      statusEl.style.color = "#34D399";
      statusEl.textContent = `✓ ${res.message}`;
      logMsg(res.message, "ok");
    } catch (err) {
      setGlobalLoader(false);
      resetUninstallBtn();
      statusEl.style.display = "block";
      statusEl.style.color = "#FCA5A5";
      statusEl.textContent = err instanceof Error ? err.message : "Erro ao desinstalar.";
    }
  });

  $("btn-beta-retry-engine").addEventListener("click", async () => {
    await refreshEngineStatus();
    await refreshBetaGate();
  });

  const openFeedback = (ev?: Event) => {
    if (ev && typeof ev.stopPropagation === "function") ev.stopPropagation();
    $("beta-fb-status").style.display = "none";
    $("beta-feedback-modal").classList.add("open");
  };
  $("btn-open-feedback").addEventListener("click", (ev) => openFeedback(ev));
  $("btn-beta-lock-feedback").addEventListener("click", (ev) => openFeedback(ev));
  $("btn-beta-fb-close").addEventListener("click", () => {
    $("beta-feedback-modal").classList.remove("open");
  });

  document.querySelectorAll(".beta-fbcat-pill").forEach((pill) => {
    pill.addEventListener("click", () => {
      betaFbCategory = pill.getAttribute("data-fbcat") || "Geral";
      document.querySelectorAll(".beta-fbcat-pill").forEach((p) => p.classList.remove("active"));
      pill.classList.add("active");
    });
  });

  document.querySelectorAll(".beta-fbrating-pill").forEach((pill) => {
    pill.addEventListener("click", () => {
      betaFbRating = Number(pill.getAttribute("data-fbrating") || "5");
      document.querySelectorAll(".beta-fbrating-pill").forEach((p) => p.classList.remove("active"));
      pill.classList.add("active");
    });
  });

  $("btn-beta-fb-send").addEventListener("click", async () => {
    const msgEl = $("beta-fb-message") as HTMLTextAreaElement;
    const statusEl = $("beta-fb-status");
    const msg = msgEl.value.trim();
    if (!msg) {
      statusEl.style.display = "block";
      statusEl.style.color = "#fda4af";
      statusEl.textContent = "Escreva sua sugestão ou feedback antes de enviar.";
      return;
    }

    try {
      setGlobalLoader(true, "Enviando mensagem de suporte...", 70);
      const res = await submitBetaFeedbackOnEngine({
        category: betaFbCategory,
        rating: betaFbRating,
        message: msg,
        testerName: ($("beta-in-name") as HTMLInputElement).value.trim() || activeBetaStatus?.testerName,
        premiereVersion: "Premiere Pro UXP",
      });
      setGlobalLoader(false);
      msgEl.value = "";
      statusEl.style.display = "block";
      statusEl.style.color = "#34d399";
      statusEl.textContent = res.remoteSent
        ? "✓ Mensagem enviada direto para o Roger! Muito obrigado!"
        : `✓ Mensagem salva localmente (${res.savedLocally}).`;
      logMsg("Mensagem enviada com sucesso!", "ok");
    } catch (err) {
      setGlobalLoader(false);
      statusEl.style.display = "block";
      statusEl.style.color = "#fda4af";
      statusEl.textContent = err instanceof Error ? err.message : String(err);
    }
  });
}

window.addEventListener("load", () => {
  setupTabs();
  setupControls();
  setupBetaModals();
  setupUxpDockedScrollSupport();
  updateCustomFolderClearButtons();
  ($("input-pexels-key") as HTMLInputElement).value = savedPexelsKey;
  ($("input-pixabay-key") as HTMLInputElement).value = savedPixabayKey;

  const statusFooter = document.getElementById("status-footer");
  const logToggleBadge = document.getElementById("footer-log-toggle");
  const logBoxEl = document.getElementById("log-box");
  if (statusFooter && logBoxEl) {
    statusFooter.addEventListener("click", () => {
      const opened = logBoxEl.classList.toggle("open");
      if (logToggleBadge) {
        logToggleBadge.textContent = opened ? "Logs ▾" : "Logs ▴";
      }
      if (opened) {
        logBoxEl.scrollTop = logBoxEl.scrollHeight;
      }
    });
  }

  renderTrackMap();
  renderEqGraph();
  renderTracksSection();
  renderMulticamFilesUi();
  renderRotateFilesUi();
  renderStabFilesUi();
  void refreshEngineStatus();
  void refreshBetaGate();
  void refreshPremiereContext();

  setInterval(() => {
    void refreshPremiereContext();
  }, 1200);

  setInterval(() => {
    if (!isBusy) {
      void refreshEngineStatus();
    }
  }, 12000);

  setInterval(() => {
    void refreshBetaGate();
  }, 15000);

  setInterval(() => {
    if (playerState.isPlaying) {
      void playerGetStatus().then((st) => {
        if (st) {
          const wasPlaying = playerState.isPlaying;
          playerState = st;
          updatePlayerUi(false);
          if (wasPlaying && !st.isPlaying) {
            renderTracksSection();
            if (downloadedItems.length > 0) renderDownloadsList();
            if (sfxItems.length > 0) renderSfxList();
            if (onlineAudioItems.length > 0) renderOnlineAudioList();

            if (
              !sfxManualStopRequested &&
              sfxAutoNextEnabled &&
              sfxPlayerVisible &&
              sfxPlayerQueue.length > 1 &&
              sfxPlayerIndex >= 0
            ) {
              void playSfxQueueIndex(sfxPlayerQueue, sfxPlayerIndex + 1).catch((err) => {
                logMsg(err instanceof Error ? err.message : String(err), "err");
              });
            }
          }
        }
      });
    }
  }, 110);

  logMsg("DropCut Studio v1.4 pronto para edição.", "ok");
});
