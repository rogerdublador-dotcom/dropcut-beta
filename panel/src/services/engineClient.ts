export const ENGINE_BASE_URL = "http://127.0.0.1:48720";

export function getAudioStreamUrl(filePath: string): string {
  return `${ENGINE_BASE_URL}/audio?path=${encodeURIComponent(filePath)}`;
}

export type StemMode = "2stems" | "4stems";

export interface EngineHealth {
  ok: boolean;
  engine: string;
  version: string;
  modelLoaded: boolean;
}

export interface StemOutput {
  key: "vocals" | "instrumental" | "drums" | "bass" | "other";
  label: string;
  filePath: string;
}

export interface StemJobStatus {
  id: string;
  status: "queued" | "extracting" | "separating" | "done" | "error";
  progress: number;
  stage: string;
  outputs?: StemOutput[];
  outputDir?: string;
  error?: string;
}

export interface DetectedBeat {
  timeSeconds: number;
  strength: number;
  kind: "drop" | "beat";
}

export interface BeatAnalysisResult {
  bpm: number;
  durationSeconds: number;
  beats: DetectedBeat[];
}

export interface PlayerState {
  loaded: boolean;
  isPlaying: boolean;
  positionSeconds: number;
  durationSeconds: number;
  volumes: Record<string, number>;
}

async function postJson<T>(path: string, body: unknown): Promise<T> {
  const res = await fetch(`${ENGINE_BASE_URL}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = (await res.json()) as T & { error?: string };
  if (!res.ok) {
    throw new Error(data.error || `HTTP ${res.status}`);
  }
  return data;
}

export async function playerLoad(
  tracks: Array<{ key: string; filePath: string; volume: number }>
): Promise<PlayerState> {
  return postJson<PlayerState>("/player/load", { tracks });
}

export async function playerPlay(seconds?: number): Promise<PlayerState> {
  return postJson<PlayerState>("/player/play", typeof seconds === "number" ? { seconds } : {});
}

export async function playerPause(): Promise<PlayerState> {
  return postJson<PlayerState>("/player/pause", {});
}

export async function playerStop(): Promise<PlayerState> {
  return postJson<PlayerState>("/player/stop", {});
}

export async function playerSeek(seconds: number): Promise<PlayerState> {
  return postJson<PlayerState>("/player/seek", { seconds });
}

export async function playerSetVolumes(volumes: Record<string, number>): Promise<PlayerState> {
  return postJson<PlayerState>("/player/volumes", { volumes });
}

export async function playerSetEq(payload: {
  eq: EqBands;
  preset?: string;
  targetKey?: string;
}): Promise<PlayerState> {
  return postJson<PlayerState>("/player/eq", payload);
}

export async function playerGetStatus(): Promise<PlayerState | null> {
  try {
    const res = await fetch(`${ENGINE_BASE_URL}/player/status`);
    if (!res.ok) return null;
    return (await res.json()) as PlayerState;
  } catch {
    return null;
  }
}

export async function checkEngineHealth(): Promise<EngineHealth | null> {
  try {
    const res = await fetch(`${ENGINE_BASE_URL}/health`, { method: "GET" });
    if (!res.ok) return null;
    return (await res.json()) as EngineHealth;
  } catch {
    return null;
  }
}

export async function startStemsJob(payload: {
  inputPath: string;
  inSeconds?: number;
  outSeconds?: number;
  mode: StemMode;
  overlap?: number;
}): Promise<string> {
  const res = await fetch(`${ENGINE_BASE_URL}/jobs/stems`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const data = (await res.json()) as { jobId?: string; error?: string };
  if (!res.ok || !data.jobId) {
    throw new Error(data.error || `HTTP ${res.status}`);
  }
  return data.jobId;
}

export async function getStemsJobStatus(jobId: string): Promise<StemJobStatus> {
  const res = await fetch(`${ENGINE_BASE_URL}/jobs/${encodeURIComponent(jobId)}`);
  const data = (await res.json()) as StemJobStatus & { error?: string };
  if (!res.ok) {
    throw new Error(data.error || `HTTP ${res.status}`);
  }
  return data;
}

export async function detectBeatsOnEngine(payload: {
  inputPath: string;
  inSeconds?: number;
  outSeconds?: number;
  sensitivity?: number;
  onlyDrops?: boolean;
  subdivision?: "beat" | "half" | "bar";
  manualBpm?: number;
}): Promise<BeatAnalysisResult> {
  return postJson<BeatAnalysisResult>("/detect-beats", payload);
}

export type AudioFxPresetId =
  | "custom"
  | "voz-radio"
  | "delay-show"
  | "reverb-palco"
  | "presenca-vocal"
  | "bass-punch"
  | "limpar-abafado";

export interface EqBands {
  low60: number;
  lowMid250: number;
  mid1k: number;
  highMid4k: number;
  air10k: number;
}

export async function processAudioFxOnEngine(payload: {
  inputPath?: string;
  mixPaths?: string[];
  preset: AudioFxPresetId;
  inSeconds?: number;
  outSeconds?: number;
  eq?: EqBands;
  delayMs?: number;
  delayMix?: number;
  reverbMix?: number;
}): Promise<{ outputPath: string }> {
  return postJson<{ outputPath: string }>("/audio/process-fx", payload);
}

export interface SfxItem {
  id: string;
  name: string;
  category:
    | "Fogos"
    | "CO2"
    | "Máquina de Fogo"
    | "Gritos & Público"
    | "Transições"
    | "Risers"
    | "Bumbo & Bass"
    | "Impactos"
    | "Minha Pasta";
  subfolder?: string;
  filePath: string;
  durationHint: string;
}

export interface SfxListResponse {
  items: SfxItem[];
  customFolders: string[];
}

export async function listSfxOnEngine(customDir?: string): Promise<SfxListResponse> {
  const qs = customDir ? `?customDir=${encodeURIComponent(customDir)}` : "";
  const res = await fetch(`${ENGINE_BASE_URL}/sfx/list${qs}`);
  const data = (await res.json()) as { items?: SfxItem[]; customFolders?: string[]; error?: string };
  if (!res.ok) {
    throw new Error(data.error || `HTTP ${res.status}`);
  }
  return {
    items: data.items ?? [],
    customFolders: data.customFolders ?? [],
  };
}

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

export async function listOverlaysOnEngine(customDir?: string): Promise<OverlayListResponse> {
  const qs = customDir ? `?customDir=${encodeURIComponent(customDir)}` : "";
  const res = await fetch(`${ENGINE_BASE_URL}/overlays/list${qs}`);
  const data = (await res.json()) as {
    items?: OverlayItem[];
    customFolders?: string[];
    error?: string;
  };
  if (!res.ok) {
    throw new Error(data.error || `HTTP ${res.status}`);
  }
  return {
    items: data.items ?? [],
    customFolders: data.customFolders ?? [],
  };
}

export async function prepareOverlayOnEngine(id: string, customPath?: string): Promise<string> {
  const res = await postJson<{ filePath: string }>("/overlays/prepare", { id, customPath });
  return res.filePath;
}

export function getOverlayThumbUrl(id: string, customPath?: string): string {
  const qs = customPath
    ? `id=${encodeURIComponent(id)}&path=${encodeURIComponent(customPath)}`
    : `id=${encodeURIComponent(id)}`;
  return `${ENGINE_BASE_URL}/overlays/thumb?${qs}`;
}

export async function getOverlayPreviewFramesOnEngine(
  id: string,
  customPath?: string
): Promise<string[]> {
  const qs = customPath
    ? `id=${encodeURIComponent(id)}&path=${encodeURIComponent(customPath)}`
    : `id=${encodeURIComponent(id)}`;
  const res = await fetch(`${ENGINE_BASE_URL}/overlays/preview-frames?${qs}`);
  const data = (await res.json()) as { frames?: string[]; error?: string };
  if (!res.ok) {
    throw new Error(data.error || `HTTP ${res.status}`);
  }
  return data.frames ?? [];
}

export type DownloadFormat =
  | "audio-wav"
  | "audio-mp3"
  | "audio-m4a"
  | "video-mp4"
  | "video-best"
  | "video-1080"
  | "video-720"
  | "video-480";

export type DownloadPlatform = "YouTube" | "TikTok" | "Instagram" | "Spotify" | "Web";

export interface QualityOption {
  id: DownloadFormat;
  label: string;
  kind: "audio" | "video";
}

export interface DownloadInspectResult {
  originalUrl: string;
  resolvedUrl: string;
  platform: DownloadPlatform;
  title: string;
  uploader: string;
  durationSeconds: number;
  thumbnail?: string;
  note?: string;
  audioOptions: QualityOption[];
  videoOptions: QualityOption[];
}

export interface DownloadJobStatus {
  id: string;
  url: string;
  platform: DownloadPlatform;
  format: DownloadFormat;
  subFolder?: "Áudios" | "Vídeos" | "Raiz";
  status: "queued" | "downloading" | "converting" | "done" | "error";
  progress: number;
  stage: string;
  filePath?: string;
  fileName?: string;
  error?: string;
}

export interface DownloadedMediaItem {
  id: string;
  name: string;
  filePath: string;
  platform: DownloadPlatform;
  isAudio: boolean;
  subFolder?: "Áudios" | "Vídeos" | "Raiz";
  projectFolder?: string;
  ext: string;
  sizeMb: number;
}

export async function inspectDownloadUrlOnEngine(url: string): Promise<DownloadInspectResult> {
  return postJson<DownloadInspectResult>("/downloads/inspect", { url });
}

export async function listDownloadsOnEngine(
  customDir?: string,
  opts?: { projectName?: string; includeAllProjects?: boolean }
): Promise<{
  downloadDir: string;
  projectScopeDir: string;
  projectFolder: string;
  audioDir: string;
  videoDir: string;
  ytDlpReady: boolean;
  items: DownloadedMediaItem[];
}> {
  const params = new URLSearchParams();
  if (customDir) params.set("customDir", customDir);
  if (opts?.projectName) params.set("projectName", opts.projectName);
  if (opts?.includeAllProjects) params.set("allProjects", "1");
  const qs = params.toString() ? `?${params.toString()}` : "";
  const res = await fetch(`${ENGINE_BASE_URL}/downloads/list${qs}`);
  const data = (await res.json()) as {
    downloadDir?: string;
    projectScopeDir?: string;
    projectFolder?: string;
    audioDir?: string;
    videoDir?: string;
    ytDlpReady?: boolean;
    items?: DownloadedMediaItem[];
    error?: string;
  };
  if (!res.ok) {
    throw new Error(data.error || `HTTP ${res.status}`);
  }
  return {
    downloadDir: data.downloadDir || "",
    projectScopeDir: data.projectScopeDir || data.downloadDir || "",
    projectFolder: data.projectFolder || "Geral",
    audioDir: data.audioDir || "",
    videoDir: data.videoDir || "",
    ytDlpReady: Boolean(data.ytDlpReady),
    items: data.items ?? [],
  };
}

export async function startDownloadOnEngine(payload: {
  url: string;
  format: DownloadFormat;
  platformHint?: DownloadPlatform;
  titleHint?: string;
  outputDir?: string;
  projectName?: string;
}): Promise<string> {
  const data = await postJson<{ jobId: string }>("/downloads/start", payload);
  return data.jobId;
}

export async function getDownloadJobStatus(jobId: string): Promise<DownloadJobStatus> {
  const res = await fetch(`${ENGINE_BASE_URL}/downloads/jobs/${encodeURIComponent(jobId)}`);
  const data = (await res.json()) as DownloadJobStatus & { error?: string };
  if (!res.ok && !data.id) {
    throw new Error(data.error || `HTTP ${res.status}`);
  }
  return data;
}

export interface BestPartCandidate {
  rank: number;
  label: string;
  reason: string;
  startSeconds: number;
  endSeconds: number;
  peakDropSeconds: number;
  score: number;
}

export interface BestPartAnalysisResult {
  totalDurationSeconds: number;
  clipDurationSeconds: number;
  previewAudioPath: string;
  parts: BestPartCandidate[];
}

export async function analyzeBestMusicPartsOnEngine(payload: {
  inputPath?: string;
  mixPaths?: string[];
  inSeconds?: number;
  outSeconds?: number;
  clipDurationSeconds?: number;
}): Promise<BestPartAnalysisResult> {
  return postJson<BestPartAnalysisResult>("/audio/best-part", payload);
}

export interface MulticamClipInput {
  id: string;
  name: string;
  trackIndex: number;
  mediaPath: string;
  inSeconds: number;
  outSeconds: number;
  sequenceStartSeconds: number;
}

export interface MulticamSyncedClip {
  id: string;
  name: string;
  trackIndex: number;
  oldStartSeconds: number;
  newStartSeconds: number;
  deltaSeconds: number;
  durationSeconds?: number;
  confidence: number;
  matched: boolean;
  note: string;
}

export interface MulticamSyncResult {
  referenceTrackIndex: number;
  referenceClipName: string;
  globalShiftSeconds: number;
  syncedCount: number;
  results: MulticamSyncedClip[];
}

export async function syncMulticamOnEngine(payload: {
  referenceTrackIndex: number;
  clips: MulticamClipInput[];
  sequentialReferenceFromDisk?: boolean;
}): Promise<MulticamSyncResult> {
  return postJson<MulticamSyncResult>("/multicam/sync", payload);
}

export interface MulticamJobStatus {
  id: string;
  status: "processing" | "done" | "error" | "cancelled";
  progress: number;
  stage: string;
  activeClipId?: string;
  decodedClipIds: string[];
  alignedClipIds: string[];
  result?: MulticamSyncResult;
  error?: string;
}

export async function startMulticamJobOnEngine(payload: {
  referenceTrackIndex: number;
  clips: MulticamClipInput[];
  sequentialReferenceFromDisk?: boolean;
  useXmlTimeFallback?: boolean;
}): Promise<{ jobId: string; status: string }> {
  return postJson<{ jobId: string; status: string }>("/multicam/start", payload);
}

export interface XmlCameraGroup {
  cameraIndex: number;
  cameraKey: string;
  label: string;
  modelName: string;
  count: number;
  files: string[];
}

export async function scanXmlCamerasOnEngine(dirPath: string): Promise<{
  ok: boolean;
  cameras: XmlCameraGroup[];
  totalVideos: number;
  xmlMatchedCount: number;
}> {
  return postJson<{
    ok: boolean;
    cameras: XmlCameraGroup[];
    totalVideos: number;
    xmlMatchedCount: number;
  }>("/multicam/scan-xml-cameras", { dirPath });
}

export async function getMulticamJobStatusOnEngine(jobId: string): Promise<MulticamJobStatus> {
  const res = await fetch(`${ENGINE_BASE_URL}/multicam/status/${encodeURIComponent(jobId)}`);
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} ao consultar job Multicam`);
  }
  return (await res.json()) as MulticamJobStatus;
}

export async function cancelMulticamJobOnEngine(jobId: string): Promise<void> {
  await postJson(`/multicam/cancel/${encodeURIComponent(jobId)}`, {});
}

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

export interface RotateBatchJobStatus {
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
}

export async function scanRotateFolderOnEngine(dirPath: string): Promise<ScannedRotateVideo[]> {
  const res = await postJson<{ videos: ScannedRotateVideo[] }>("/rotate/scan-folder", { dirPath });
  return res.videos ?? [];
}

export async function startRotateBatchOnEngine(payload: {
  files: string[];
  angle: RotateAngle;
  mode: RotateStorageMode;
  customOutputDir?: string;
}): Promise<string> {
  const res = await postJson<{ jobId: string }>("/rotate/start", payload);
  return res.jobId;
}

export async function getRotateBatchStatus(jobId: string): Promise<RotateBatchJobStatus> {
  const res = await fetch(`${ENGINE_BASE_URL}/rotate/status/${encodeURIComponent(jobId)}`);
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} ao consultar job de rotação`);
  }
  return (await res.json()) as RotateBatchJobStatus;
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

export interface RotateDetectResult {
  items: RotateInspectItem[];
  recommendedAngle: RotateAngle;
  summary: string;
}

export async function detectRotateOrientationOnEngine(
  files: string[]
): Promise<RotateDetectResult> {
  return postJson<RotateDetectResult>("/rotate/detect", { files });
}

export function getRotateThumbUrl(filePath: string, angle: RotateAngle): string {
  return `${ENGINE_BASE_URL}/rotate/thumb?path=${encodeURIComponent(filePath)}&angle=${angle}&t=${Date.now()}`;
}

export type StabilizeProfile = "handheld" | "steady" | "locked";
export type StabilizeEngineMode = "auto" | "gyroflow" | "vidstab";
export type StabilizeStorageMode = "second-folder" | "replace-same-folder";

export interface StabilizeInspectItem {
  filePath: string;
  fileName: string;
  hasXml: boolean;
  hasRtmdStream: boolean;
  hasGyroTelemetry: boolean;
  recommendedMethod: "gyroflow" | "vidstab";
  cameraLabel: string;
  fpsText: string;
  statusBadge: string;
  summary: string;
}

export interface StabilizeInspectResponse {
  gyroflowInstalled: boolean;
  gyroflowPath: string | null;
  items: StabilizeInspectItem[];
  gyroClipsCount: number;
  opticalClipsCount: number;
  summary: string;
}

export interface StabilizeBatchJobStatus {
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
  results: Array<{
    inputPath: string;
    outputPath: string;
    fileName: string;
    ok: boolean;
    methodUsed: "gyroflow" | "vidstab";
    cameraLabel: string;
    error?: string;
  }>;
  error?: string;
}

export async function scanStabilizeFolderOnEngine(dirPath: string): Promise<ScannedRotateVideo[]> {
  const res = await postJson<{ videos: ScannedRotateVideo[] }>("/stabilize/scan-folder", { dirPath });
  return res.videos ?? [];
}

export async function inspectStabilizeBatchOnEngine(files: string[]): Promise<StabilizeInspectResponse> {
  return postJson<StabilizeInspectResponse>("/stabilize/inspect", { files });
}

export async function startStabilizeBatchOnEngine(payload: {
  files: string[];
  profile: StabilizeProfile;
  engineMode: StabilizeEngineMode;
  mode: StabilizeStorageMode;
  customOutputDir?: string;
}): Promise<string> {
  const res = await postJson<{ jobId: string }>("/stabilize/start", payload);
  return res.jobId;
}

export async function getStabilizeBatchStatus(jobId: string): Promise<StabilizeBatchJobStatus> {
  const res = await fetch(`${ENGINE_BASE_URL}/stabilize/status/${encodeURIComponent(jobId)}`);
  if (!res.ok) throw new Error(`HTTP ${res.status} ao consultar job de estabilização.`);
  return (await res.json()) as StabilizeBatchJobStatus;
}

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

export async function detectLutProfileOnEngine(
  mediaPath: string,
  timeSeconds = 0.5
): Promise<LutDetectResult> {
  return postJson<LutDetectResult>("/luts/detect-profile", { mediaPath, timeSeconds });
}

export type OnlineAudioKind = "sfx" | "music";

export interface OnlineAudioItem {
  id: string;
  title: string;
  author: string;
  durationSeconds: number;
  license: string;
  commercialSafe: boolean;
  source: string;
  url: string;
  kind: OnlineAudioKind;
}

export interface OnlineOverlayItem {
  id: string;
  title: string;
  author: string;
  durationSeconds: number;
  width: number;
  height: number;
  thumbnailUrl: string;
  downloadUrl: string;
  license: string;
  source: string;
  extHint: string;
}

export async function searchOnlineAudioOnEngine(payload: {
  query: string;
  kind: OnlineAudioKind;
  commercialOnly?: boolean;
}): Promise<OnlineAudioItem[]> {
  const res = await postJson<{ items: OnlineAudioItem[] }>("/online/audio/search", payload);
  return res.items ?? [];
}

export async function searchOnlineOverlaysOnEngine(payload: {
  query: string;
  pixabayKey?: string;
  pexelsKey?: string;
}): Promise<{ items: OnlineOverlayItem[]; notes: string[] }> {
  return postJson<{ items: OnlineOverlayItem[]; notes: string[] }>("/online/overlays/search", payload);
}

export async function downloadOnlineAssetOnEngine(payload: {
  url: string;
  title: string;
  kind: "sfx" | "music" | "overlay";
  isPreviewOnly?: boolean;
}): Promise<{ filePath: string }> {
  return postJson<{ filePath: string }>("/online/download", payload);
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

export async function listLutsOnEngine(customDir?: string): Promise<{
  items: LutItem[];
  customFolders: string[];
}> {
  const qs = customDir ? `?customDir=${encodeURIComponent(customDir)}` : "";
  const res = await fetch(`${ENGINE_BASE_URL}/luts/list${qs}`);
  if (!res.ok) throw new Error(`HTTP ${res.status} ao listar LUTs`);
  return (await res.json()) as { items: LutItem[]; customFolders: string[] };
}

export function getLutRefThumbUrl(customRefPath?: string): string {
  const qs = customRefPath ? `?ref=${encodeURIComponent(customRefPath)}` : "";
  return `${ENGINE_BASE_URL}/luts/ref-thumb${qs}`;
}

export function getLutThumbUrl(
  item: LutItem,
  customRefPath?: string
): string {
  const q = new URLSearchParams({ id: item.id });
  if (!item.isBuiltin) q.set("path", item.filePath);
  if (customRefPath) q.set("ref", customRefPath);
  return `${ENGINE_BASE_URL}/luts/thumb?${q.toString()}`;
}

export async function extractLutReferenceFrameOnEngine(
  mediaPath: string,
  timeSeconds: number
): Promise<string> {
  const res = await postJson<{ refPath: string }>("/luts/extract-ref", {
    mediaPath,
    timeSeconds,
  });
  return res.refPath;
}

export async function requestAdjustmentTemplateOnEngine(
  width: number,
  height: number,
  layerName?: string
): Promise<{ prprojPath: string; sequenceGuid: string }> {
  return postJson<{ prprojPath: string; sequenceGuid: string }>(
    "/premiere/adjustment-template",
    { width, height, layerName }
  );
}

export interface AudioWaveformData {
  peaks: number[];
  durationSeconds: number;
  fileSizeBytes: number;
  formatLabel: string;
}

export async function getAudioWaveformOnEngine(
  filePath: string,
  peaks = 64
): Promise<AudioWaveformData> {
  const qs = `path=${encodeURIComponent(filePath)}&peaks=${peaks}`;
  const res = await fetch(`${ENGINE_BASE_URL}/player/waveform?${qs}`);
  if (!res.ok) throw new Error(`HTTP ${res.status} ao extrair ondas sonoras`);
  return (await res.json()) as AudioWaveformData;
}

export interface ParsedPresetKeyframe {
  offsetSeconds: number;
  value: number | [number, number];
}

export interface ParsedPresetParam {
  index: number;
  name: string;
  kind: "number" | "boolean" | "point";
  isTimeVarying: boolean;
  startValue: number | boolean | [number, number];
  keyframes: ParsedPresetKeyframe[];
}

export interface ParsedPresetComponent {
  matchName: string;
  displayName: string;
  params: ParsedPresetParam[];
}

export interface PrfpsetSummary {
  id: string;
  name: string;
  category: string;
  packName: string;
  folderPath: string;
  filePath: string;
  durationSeconds: number;
  effectsSummary: string;
  componentCount: number;
  isNativeOnly: boolean;
  isBuiltin: boolean;
}

export interface PrfpsetDetail extends PrfpsetSummary {
  components: ParsedPresetComponent[];
}

export async function listPresetsOnEngine(customDir?: string): Promise<{
  builtin: PrfpsetSummary[];
  custom: PrfpsetSummary[];
  packs: string[];
}> {
  const qs = customDir ? `?customDir=${encodeURIComponent(customDir)}` : "";
  const res = await fetch(`${ENGINE_BASE_URL}/presets/list${qs}`);
  if (!res.ok) throw new Error(`HTTP ${res.status} ao listar presets`);
  return (await res.json()) as {
    builtin: PrfpsetSummary[];
    custom: PrfpsetSummary[];
    packs: string[];
  };
}

export async function getPresetDetailOnEngine(
  id: string,
  customDir?: string
): Promise<PrfpsetDetail> {
  return postJson<PrfpsetDetail>("/presets/detail", { id, customDir });
}

export interface AutoEditClipInput {
  clipIndex: number;
  clipName: string;
  mediaPath: string;
  inPointSeconds: number;
  outPointSeconds: number;
}

export interface AutoEditPlannedCut {
  clipIndex: number;
  clipName: string;
  sourcePath: string;
  mediaPathToPlace: string;
  wasRotated: boolean;
  rotatedAngle: RotateAngle;
  inSeconds: number;
  outSeconds: number;
  durationSeconds: number;
  timelineStartSeconds: number;
  previewTimeSeconds: number;
  energyScore: number;
  reason: string;
  sfxAttached?: string;
}

export interface AutoEditPlannedSfx {
  sfxId: string;
  sfxName: string;
  category: string;
  filePath: string;
  timelineOffsetSeconds: number;
  trackOffset: number;
  reason: string;
}

export type AutoEditMode = "highlights" | "complete";

export interface AutoEditJob {
  id: string;
  status: "queued" | "processing" | "done" | "error" | "cancelled";
  progress: number;
  stage: string;
  rotatedCount: number;
  editMode?: AutoEditMode;
  discardedTakesCount?: number;
  filteredBadSeconds?: number;
  cuts: AutoEditPlannedCut[];
  sfxCues: AutoEditPlannedSfx[];
  totalDurationSeconds: number;
  gapSeconds: number;
  gapMode: "auto" | "fixed";
  error?: string;
  createdAt: number;
}

export async function startAutoEditOnEngine(params: {
  clips: AutoEditClipInput[];
  sequenceWidth: number;
  sequenceHeight: number;
  autoRotate: boolean;
  autoSfx: boolean;
  editMode?: AutoEditMode;
  beatMarkersSeconds?: number[];
  gapSeconds?: number;
  gapMode?: "auto" | "fixed";
}): Promise<string> {
  const res = await postJson<{ jobId: string }>("/auto-edit/start", params);
  return res.jobId;
}

export async function cleanupAutoEditOriginalsOnEngine(
  paths: string[]
): Promise<{ ok: boolean; removedCount: number }> {
  return postJson<{ ok: boolean; removedCount: number }>("/auto-edit/cleanup-originals", { paths });
}

export async function getAutoEditStatusOnEngine(jobId: string): Promise<AutoEditJob> {
  const res = await fetch(`${ENGINE_BASE_URL}/auto-edit/status/${encodeURIComponent(jobId)}`);
  if (!res.ok) throw new Error(`HTTP ${res.status} ao consultar Auto Edit`);
  return (await res.json()) as AutoEditJob;
}

export async function cancelAutoEditJobOnEngine(jobId: string): Promise<void> {
  await postJson(`/auto-edit/cancel/${encodeURIComponent(jobId)}`, {});
}

export function getAutoEditThumbUrl(
  filePath: string,
  timeSeconds: number,
  cacheBust = 0
): string {
  const qs = `path=${encodeURIComponent(filePath)}&t=${timeSeconds.toFixed(2)}&cb=${cacheBust}`;
  return `${ENGINE_BASE_URL}/auto-edit/thumb?${qs}`;
}

export async function fixAutoEditRotationOnEngine(
  sourcePath: string,
  angle: RotateAngle
): Promise<{ updatedPath: string; rotatedAngle: RotateAngle }> {
  return postJson<{ updatedPath: string; rotatedAngle: RotateAngle }>(
    "/auto-edit/fix-rotation",
    { sourcePath, angle }
  );
}

export interface PrprojCutQuery {
  index: number;
  startSeconds: number;
  endSeconds: number;
  inSeconds: number;
  outSeconds: number;
  trackIndex: number;
  clipName: string;
}

export interface PrprojResolvedCutAngle {
  index: number;
  matched: boolean;
  nestedSeqUid?: string;
  nestedSeqName?: string;
  angleTrackIndex?: number;
  innerTrackCount?: number;
  angleSourceMethod?: string;
}

export interface ResolvePrprojMulticamResponse {
  resolved: boolean;
  totalQueried: number;
  matchedInPrproj: number;
  resolvedAngleCount: number;
  distinctAnglesFound: number;
  sequenceMatchedName?: string;
  angles: PrprojResolvedCutAngle[];
  diagnostic: string;
}

export async function resolvePrprojMulticamAnglesOnEngine(payload: {
  prprojPath: string;
  sequenceName?: string;
  sequenceGuid?: string;
  cuts: PrprojCutQuery[];
}): Promise<ResolvePrprojMulticamResponse> {
  return postJson<ResolvePrprojMulticamResponse>("/multicam/resolve-prproj-angles", payload);
}

export interface BetaStatusResponse {
  ok: boolean;
  configuredRemote: boolean;
  authenticated: boolean;
  expired: boolean;
  kicked?: boolean;
  owner: boolean;
  email?: string;
  code?: string;
  deviceName?: string;
  plan?: string;
  lifetimeNumber?: number | null;
  testerName?: string;
  testerLabel?: string;
  platform: string;
  machineId: string;
  activatedAt?: number;
  expiresAt?: number;
  remainingMs: number;
  error?: string;
}

export async function getBetaStatusOnEngine(): Promise<BetaStatusResponse> {
  const res = await fetch(`${ENGINE_BASE_URL}/api/v1/beta/status`);
  if (!res.ok) throw new Error(`HTTP ${res.status} ao verificar licença.`);
  return (await res.json()) as BetaStatusResponse;
}

export async function activateBetaCodeOnEngine(payload: {
  email?: string;
  password?: string;
  code?: string;
  testerName?: string;
}): Promise<BetaStatusResponse> {
  const res = await fetch(`${ENGINE_BASE_URL}/api/v1/beta/activate`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return (await res.json()) as BetaStatusResponse;
}

export async function logoutBetaOnEngine(): Promise<{ ok: boolean; remoteCleared: boolean }> {
  return postJson<{ ok: boolean; remoteCleared: boolean }>("/api/v1/beta/logout", {});
}

export async function requestResetCodeOnEngine(email: string): Promise<{
  ok: boolean;
  emailSent?: boolean;
  message: string;
}> {
  return postJson<{ ok: boolean; emailSent?: boolean; message: string }>("/api/v1/beta/request-code", { email });
}

export async function resetPasswordOnEngine(payload: {
  email: string;
  code?: string;
  currentPassword?: string;
  newPassword: string;
}): Promise<{ ok: boolean; message: string }> {
  return postJson<{ ok: boolean; message: string }>("/api/v1/beta/reset-password", payload);
}

export async function uninstallDropCutOnEngine(): Promise<{ ok: boolean; removed: string[]; message: string }> {
  return postJson<{ ok: boolean; removed: string[]; message: string }>("/api/v1/beta/uninstall", {});
}

export async function submitBetaFeedbackOnEngine(payload: {
  category: string;
  rating: number;
  message: string;
  testerName?: string;
  premiereVersion?: string;
}): Promise<{ ok: boolean; remoteSent: boolean; savedLocally: string }> {
  return postJson<{ ok: boolean; remoteSent: boolean; savedLocally: string }>("/api/v1/beta/feedback", payload);
}

export interface LibraryPrefs {
  customSfxDir?: string;
  customOverlayDir?: string;
  customLutDir?: string;
  offlineSfxReady?: boolean;
  offlineOverlaysReady?: boolean;
  onboardingSeen?: boolean;
}

export async function getLibraryPrefsOnEngine(): Promise<LibraryPrefs> {
  try {
    const res = await fetch(`${ENGINE_BASE_URL}/api/v1/beta/library-prefs`);
    if (!res.ok) return {};
    const json = (await res.json()) as { prefs?: LibraryPrefs };
    return json.prefs || {};
  } catch {
    return {};
  }
}

export async function saveLibraryPrefsOnEngine(patch: Partial<LibraryPrefs>): Promise<void> {
  try {
    await fetch(`${ENGINE_BASE_URL}/api/v1/beta/library-prefs`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    });
  } catch {
    // ignore when offline
  }
}

export interface UpdateCheckResponse {
  ok: boolean;
  currentVersion: string;
  latestVersion: string;
  hasUpdate: boolean;
  notes: string;
  downloadUrl: string;
  winUrl: string;
  macUrl: string;
}

export async function checkUpdateOnEngine(): Promise<UpdateCheckResponse> {
  const res = await fetch(`${ENGINE_BASE_URL}/api/v1/beta/check-update`);
  if (!res.ok) throw new Error(`HTTP ${res.status} ao verificar atualizacoes.`);
  return (await res.json()) as UpdateCheckResponse;
}

export async function downloadUpdateOnEngine(url?: string): Promise<{
  ok: boolean;
  savedPath: string;
  bytes: number;
  version: string;
}> {
  return postJson<{ ok: boolean; savedPath: string; bytes: number; version: string }>(
    "/api/v1/beta/download-update",
    { url }
  );
}

export async function applyUpdateOnEngine(savedPath: string): Promise<{
  ok: boolean;
  launched: boolean;
  message: string;
}> {
  return postJson<{ ok: boolean; launched: boolean; message: string }>(
    "/api/v1/beta/apply-update",
    { savedPath }
  );
}
