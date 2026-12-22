import { spawn, execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { getFfmpegBinary } from "../audio/ffmpeg.js";

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));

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

export type DownloadSubFolder = "Áudios" | "Vídeos" | "Raiz";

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

export interface DownloadJob {
  id: string;
  url: string;
  platform: DownloadPlatform;
  format: DownloadFormat;
  subFolder?: DownloadSubFolder;
  status: "queued" | "downloading" | "converting" | "done" | "error";
  progress: number;
  stage: string;
  filePath?: string;
  fileName?: string;
  error?: string;
  createdAt: number;
}

export interface DownloadedMediaItem {
  id: string;
  name: string;
  filePath: string;
  platform: DownloadPlatform;
  isAudio: boolean;
  subFolder: DownloadSubFolder;
  projectFolder?: string;
  ext: string;
  sizeMb: number;
  modifiedAt: number;
}

const YT_DLP_UTF8_ENV: NodeJS.ProcessEnv = {
  ...process.env,
  PYTHONIOENCODING: "utf-8",
  PYTHONUTF8: "1",
};

export function getBundledYtDlpPath(): string {
  const pkgRoot = fs.existsSync(path.join(__dirname, "..", "..", "package.json"))
    ? path.join(__dirname, "..", "..")
    : process.cwd();
  return path.join(pkgRoot, "assets", "bin", process.platform === "win32" ? "yt-dlp.exe" : "yt-dlp");
}

export async function resolveYtDlpBinary(): Promise<string | null> {
  const bundled = getBundledYtDlpPath();
  if (fs.existsSync(bundled)) {
    return bundled;
  }

  try {
    const cmd = process.platform === "win32" ? "where.exe" : "which";
    const { stdout } = await execFileAsync(cmd, ["yt-dlp"], { windowsHide: true });
    const first = stdout.trim().split(/\r?\n/)[0]?.trim();
    if (first && fs.existsSync(first)) return first;
  } catch {
    // Not in PATH
  }
  return null;
}

export function getDownloadsDir(customDir?: string): string {
  if (customDir && customDir.trim()) return customDir.trim();
  return path.join(os.homedir(), "Downloads", "DropCut Downloads");
}

export function sanitizeProjectFolderName(rawProjectName?: string): string | null {
  if (!rawProjectName) return null;
  let cleaned = rawProjectName.trim();
  if (!cleaned) return null;
  const low = cleaned.toLowerCase();
  if (
    low === "nenhum projeto" ||
    low === "nenhum" ||
    low === "projeto aberto" ||
    low === "projeto sem nome"
  ) {
    return null;
  }
  cleaned = cleaned.replace(/\.prproj$/i, "").trim();
  cleaned = cleaned.replace(/[\\/:*?"<>|]+/g, "_").replace(/\s+/g, " ").trim();
  if (!cleaned) return null;
  return cleaned.slice(0, 64);
}

export function getProjectDownloadsRoot(baseDir: string, projectName?: string): {
  scopeDir: string;
  projectFolder: string;
} {
  const safeProj = sanitizeProjectFolderName(projectName);
  if (safeProj) {
    return {
      scopeDir: path.join(baseDir, "Projetos", safeProj),
      projectFolder: safeProj,
    };
  }
  return {
    scopeDir: path.join(baseDir, "Projetos", "Geral"),
    projectFolder: "Geral",
  };
}

export function getOrganizedSubdir(
  baseDir: string,
  format: DownloadFormat,
  projectName?: string
): { scopeDir: string; targetDir: string; subFolder: "Áudios" | "Vídeos"; projectFolder: string } {
  const { scopeDir, projectFolder } = getProjectDownloadsRoot(baseDir, projectName);
  const isAudio = format.startsWith("audio");
  const subFolder: "Áudios" | "Vídeos" = isAudio ? "Áudios" : "Vídeos";
  return {
    scopeDir,
    targetDir: path.join(scopeDir, subFolder),
    subFolder,
    projectFolder,
  };
}

/**
 * Extracts and normalizes a media URL even if the user pasted extra share-sheet text
 * from Instagram/TikTok/YouTube, and removes single-video Mix/Radio list noise.
 */
export function extractCleanMediaUrl(rawInput: string): string {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    throw new Error("Cole um link válido antes de continuar.");
  }
  if (trimmed.startsWith("ytsearch")) {
    return trimmed;
  }

  const match = /https?:\/\/[^\s"'<>]+/i.exec(trimmed);
  const candidate = (match ? match[0] : trimmed).replace(/[),.;]+$/, "");
  const parsed = new URL(candidate);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("A URL deve começar com http:// ou https://");
  }

  const host = parsed.hostname.toLowerCase();
  if (host.includes("youtube.com") && parsed.pathname === "/watch" && parsed.searchParams.has("v")) {
    parsed.searchParams.delete("list");
    parsed.searchParams.delete("index");
    parsed.searchParams.delete("start_radio");
    parsed.searchParams.delete("pp");
  } else if (host.includes("youtu.be")) {
    parsed.searchParams.delete("list");
    parsed.searchParams.delete("index");
    parsed.searchParams.delete("start_radio");
  }

  return parsed.toString();
}

export function detectPlatform(rawUrl: string): DownloadPlatform {
  const low = rawUrl.toLowerCase();
  if (low.includes("youtube.com") || low.includes("youtu.be")) return "YouTube";
  if (low.includes("tiktok.com")) return "TikTok";
  if (low.includes("instagram.com") || low.includes("instagr.am")) return "Instagram";
  if (low.includes("open.spotify.com") || low.includes("spotify.com")) return "Spotify";
  return "Web";
}

function friendlyDownloadError(stderr: string, platform: DownloadPlatform): string {
  const s = stderr.toLowerCase();
  if (
    s.includes("sign in") ||
    s.includes("login required") ||
    s.includes("cookies") ||
    s.includes("private") ||
    s.includes("requested content is not available") ||
    s.includes("empty media response")
  ) {
    return `${platform} exigiu login ou o vídeo é privado/restrito. Use um link público aberto ou baixe manualmente e carregue pelo botão de arquivo.`;
  }
  if (s.includes("captcha") || s.includes("robot") || s.includes("429") || s.includes("blocked")) {
    return `${platform} bloqueou ou pediu verificação anti-robô para este link no momento.`;
  }
  if (s.includes("unsupported url") || s.includes("is not a valid url")) {
    return "Link inválido ou plataforma não suportada para download direto.";
  }
  const cleanLine = stderr.trim().split(/\r?\n/).filter(Boolean).pop();
  return cleanLine || `Falha ao processar link (${platform}).`;
}

function getPlatformExtraAttempts(platform: DownloadPlatform): string[][] {
  if (platform === "TikTok" || platform === "Instagram") {
    return [
      ["--impersonate", "Chrome-136"],
      ["--impersonate", "Chrome-152"],
      [],
    ];
  }
  if (platform === "YouTube" || platform === "Spotify") {
    return [
      [],
      ["--extractor-args", "youtube:player_client=android,tv_embedded,web"],
      ["--impersonate", "Chrome-136"],
    ];
  }
  return [[], ["--impersonate", "Chrome-136"]];
}

async function resolveSpotifyTrackQuery(spotifyUrl: string): Promise<{
  searchQuery: string;
  displayTitle: string;
  thumbnail?: string;
}> {
  const parsed = new URL(spotifyUrl);
  if (!parsed.pathname.includes("/track/")) {
    throw new Error(
      "Para links do Spotify, cole o link de uma música específica (/track/...). Álbuns/playlists inteiros possuem bloqueio DRM."
    );
  }
  const oembedUrl = `https://open.spotify.com/oembed?url=${encodeURIComponent(spotifyUrl)}`;
  const res = await fetch(oembedUrl);
  if (!res.ok) {
    throw new Error("Não foi possível ler o título público deste link do Spotify.");
  }
  const data = (await res.json()) as { title?: string; thumbnail_url?: string };
  if (!data.title) {
    throw new Error("Título não encontrado neste link do Spotify.");
  }
  return {
    searchQuery: `ytsearch1:${data.title} audio`,
    displayTitle: data.title,
    thumbnail: data.thumbnail_url,
  };
}

async function convertImageBytesToJpegDataUrl(rawBytes: Buffer): Promise<string | undefined> {
  const ffmpeg = getFfmpegBinary();
  return new Promise((resolve) => {
    const proc = spawn(
      ffmpeg,
      [
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        "-i",
        "pipe:0",
        "-vf",
        "scale=220:-1",
        "-frames:v",
        "1",
        "-f",
        "image2pipe",
        "-vcodec",
        "mjpeg",
        "pipe:1",
      ],
      { windowsHide: true }
    );
    const chunks: Buffer[] = [];
    proc.stdout.on("data", (c: Buffer) => chunks.push(c));
    proc.on("error", () => resolve(undefined));
    proc.on("close", (code) => {
      if (code === 0 && chunks.length > 0) {
        const out = Buffer.concat(chunks);
        if (out.length > 100) {
          resolve(`data:image/jpeg;base64,${out.toString("base64")}`);
          return;
        }
      }
      resolve(undefined);
    });
    proc.stdin.end(rawBytes);
  });
}

async function fetchThumbnailDataUrl(candidateUrls: Array<string | undefined>): Promise<string | undefined> {
  const unique = Array.from(
    new Set(candidateUrls.filter((u): u is string => Boolean(u && u.startsWith("http"))))
  );

  for (const url of unique) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 4500);
      const res = await fetch(url, {
        signal: controller.signal,
        headers: {
          "User-Agent":
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36",
        },
      });
      clearTimeout(timer);
      if (!res.ok) continue;

      const arrBuf = await res.arrayBuffer();
      const raw = Buffer.from(arrBuf);
      if (raw.length < 200) continue;

      const ctype = (res.headers.get("content-type") || "").toLowerCase();
      if (ctype.includes("jpeg") || ctype.includes("jpg")) {
        return `data:image/jpeg;base64,${raw.toString("base64")}`;
      }
      if (ctype.includes("png")) {
        return `data:image/png;base64,${raw.toString("base64")}`;
      }

      const converted = await convertImageBytesToJpegDataUrl(raw);
      if (converted) return converted;
    } catch {
      // Try next thumbnail candidate
    }
  }
  return undefined;
}

/**
 * Fetches metadata, thumbnail, duration, and selectable audio/video qualities BEFORE
 * downloading so the user can review & confirm what will be downloaded.
 */
export async function inspectDownloadUrl(rawUrl: string): Promise<DownloadInspectResult> {
  const cleanedUrl = extractCleanMediaUrl(rawUrl);

  const ytDlp = await resolveYtDlpBinary();
  if (!ytDlp) {
    throw new Error(`yt-dlp não encontrado em "${getBundledYtDlpPath()}".`);
  }

  const platform = detectPlatform(cleanedUrl);
  let targetArg = cleanedUrl;
  let note: string | undefined;
  let fallbackThumb: string | undefined;
  let fallbackTitle: string | undefined;

  if (platform === "Spotify") {
    const sp = await resolveSpotifyTrackQuery(cleanedUrl);
    targetArg = sp.searchQuery;
    fallbackTitle = sp.displayTitle;
    fallbackThumb = sp.thumbnail;
    note = "Spotify usa proteção DRM; prévia localizada no YouTube para você confirmar.";
  }

  const extraAttempts = getPlatformExtraAttempts(platform);
  let jsonText = "";
  let lastStderr = "";

  for (const extra of extraAttempts) {
    const args = [
      "--dump-single-json",
      "--no-playlist",
      "--no-warnings",
      "--encoding",
      "utf-8",
      "--socket-timeout",
      "15",
      "--skip-download",
      ...extra,
      targetArg,
    ];
    try {
      const { stdout } = await execFileAsync(ytDlp, args, {
        windowsHide: true,
        timeout: 45_000,
        maxBuffer: 24 * 1024 * 1024,
        env: YT_DLP_UTF8_ENV,
      });
      if (stdout && stdout.trim().startsWith("{")) {
        jsonText = stdout;
        break;
      }
    } catch (err) {
      lastStderr =
        (err as { stderr?: string })?.stderr || (err instanceof Error ? err.message : String(err));
    }
  }

  if (!jsonText) {
    throw new Error(friendlyDownloadError(lastStderr, platform));
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const infoRaw = JSON.parse(jsonText) as Record<string, any>;
  const info = Array.isArray(infoRaw.entries) && infoRaw.entries[0] ? infoRaw.entries[0] : infoRaw;

  const resolvedUrl =
    platform === "Spotify"
      ? String(info.webpage_url || targetArg)
      : cleanedUrl;
  const title = String(info.title || fallbackTitle || "Mídia sem título");
  const uploader = String(info.uploader || info.channel || info.creator || platform);
  const durationSeconds = Number(info.duration || 0);

  const thumbCandidates: Array<string | undefined> = [
    typeof info.thumbnail === "string" ? info.thumbnail : undefined,
    fallbackThumb,
  ];
  if (Array.isArray(info.thumbnails)) {
    const rev = [...info.thumbnails].reverse();
    for (const item of rev.slice(0, 6)) {
      if (typeof item?.url === "string") thumbCandidates.push(item.url);
    }
  }
  const thumbnail =
    (await fetchThumbnailDataUrl(thumbCandidates)) ??
    (String(info.thumbnail || fallbackThumb || "") || undefined);

  const heights = new Set<number>();
  if (Array.isArray(info.formats)) {
    for (const f of info.formats) {
      if (typeof f?.height === "number" && f.height > 0 && f.vcodec && f.vcodec !== "none") {
        heights.add(f.height);
      }
    }
  }
  const maxHeight = heights.size > 0 ? Math.max(...heights) : 1080;

  const audioOptions: QualityOption[] = [
    { id: "audio-wav", label: "WAV Studio (Sem Perda)", kind: "audio" },
    { id: "audio-mp3", label: "MP3 320 kbps", kind: "audio" },
    { id: "audio-m4a", label: "M4A / AAC (Leve)", kind: "audio" },
  ];

  const videoOptions: QualityOption[] = [
    { id: "video-best", label: `Máxima (${maxHeight}p)`, kind: "video" },
  ];
  if (maxHeight >= 1080) {
    videoOptions.push({ id: "video-1080", label: "1080p Full HD", kind: "video" });
  }
  if (maxHeight >= 720) {
    videoOptions.push({ id: "video-720", label: "720p HD", kind: "video" });
  }
  videoOptions.push({ id: "video-480", label: "480p Rápido", kind: "video" });

  return {
    originalUrl: cleanedUrl,
    resolvedUrl,
    platform,
    title,
    uploader,
    durationSeconds,
    thumbnail,
    note,
    audioOptions,
    videoOptions,
  };
}

interface DownloadMetaRecord {
  platform: DownloadPlatform;
  title?: string;
  subFolder?: DownloadSubFolder;
}

async function readDownloadIndex(baseDir: string): Promise<Record<string, DownloadMetaRecord>> {
  const idxPath = path.join(baseDir, ".dropcut-downloads.json");
  try {
    const raw = await readFile(idxPath, "utf8");
    return JSON.parse(raw) as Record<string, DownloadMetaRecord>;
  } catch {
    return {};
  }
}

async function saveDownloadIndexEntry(
  baseDir: string,
  subFolder: DownloadSubFolder,
  fileName: string,
  record: DownloadMetaRecord
): Promise<void> {
  const idxPath = path.join(baseDir, ".dropcut-downloads.json");
  const cur = await readDownloadIndex(baseDir);
  const relKey = subFolder === "Raiz" ? fileName : `${subFolder}/${fileName}`;
  cur[relKey] = { ...record, subFolder };
  cur[fileName] = { ...record, subFolder };
  await writeFile(idxPath, JSON.stringify(cur, null, 2), "utf8").catch(() => {});
}

function buildFormatArgs(format: DownloadFormat): string[] {
  if (format === "audio-wav") {
    return ["-x", "--audio-format", "wav", "--audio-quality", "0"];
  }
  if (format === "audio-mp3") {
    return ["-x", "--audio-format", "mp3", "--audio-quality", "0"];
  }
  if (format === "audio-m4a") {
    return ["-x", "--audio-format", "m4a", "--audio-quality", "0"];
  }
  if (format === "video-1080") {
    return [
      "-f",
      "bv*[height<=1080][vcodec^=avc]+ba[ext=m4a]/bv*[height<=1080][ext=mp4]+ba[ext=m4a]/bv*[height<=1080]+ba/b[height<=1080]/b",
      "--merge-output-format",
      "mp4",
    ];
  }
  if (format === "video-720") {
    return [
      "-f",
      "bv*[height<=720][vcodec^=avc]+ba[ext=m4a]/bv*[height<=720][ext=mp4]+ba[ext=m4a]/bv*[height<=720]+ba/b[height<=720]/b",
      "--merge-output-format",
      "mp4",
    ];
  }
  if (format === "video-480") {
    return [
      "-f",
      "bv*[height<=480][vcodec^=avc]+ba[ext=m4a]/bv*[height<=480][ext=mp4]+ba[ext=m4a]/bv*[height<=480]+ba/b[height<=480]/b",
      "--merge-output-format",
      "mp4",
    ];
  }
  return [
    "-f",
    "bv*[vcodec^=avc]+ba[ext=m4a]/bv*[ext=mp4]+ba[ext=m4a]/b[ext=mp4]/bv*+ba/b",
    "--merge-output-format",
    "mp4",
  ];
}

async function findFallbackRecentOutput(
  targetDir: string,
  startedAtMs: number,
  isAudio: boolean
): Promise<string | null> {
  const allowedRe = isAudio ? /\.(wav|mp3|m4a|aac)$/i : /\.(mp4|mov|mkv|webm)$/i;
  const entries = await readdir(targetDir, { withFileTypes: true }).catch(() => []);
  let bestPath: string | null = null;
  let bestMtime = 0;

  for (const e of entries) {
    if (!e.isFile() || !allowedRe.test(e.name)) continue;
    const full = path.join(targetDir, e.name);
    const st = await stat(full).catch(() => null);
    if (!st || st.size <= 0) continue;
    if (st.mtimeMs >= startedAtMs - 2500 && st.mtimeMs > bestMtime) {
      bestMtime = st.mtimeMs;
      bestPath = full;
    }
  }
  return bestPath;
}

export async function executeDownloadJob(
  job: DownloadJob,
  opts: {
    url: string;
    format: DownloadFormat;
    platformHint?: DownloadPlatform;
    titleHint?: string;
    outputDir?: string;
    projectName?: string;
  }
): Promise<void> {
  try {
    const targetInput = extractCleanMediaUrl(opts.url);

    const ytDlp = await resolveYtDlpBinary();
    if (!ytDlp) {
      throw new Error(
        `Motor yt-dlp não encontrado em "${getBundledYtDlpPath()}".`
      );
    }

    const ffmpegPath = getFfmpegBinary();
    const baseDir = getDownloadsDir(opts.outputDir);
    const { scopeDir, targetDir, subFolder } = getOrganizedSubdir(
      baseDir,
      opts.format,
      opts.projectName
    );
    job.subFolder = subFolder;

    await mkdir(baseDir, { recursive: true });
    await mkdir(scopeDir, { recursive: true });
    await mkdir(targetDir, { recursive: true });

    job.status = "downloading";
    job.progress = 8;
    job.stage = `Conectando em ${job.platform}...`;

    const isAudio = opts.format.startsWith("audio");
    const extraAttempts = getPlatformExtraAttempts(opts.platformHint ?? job.platform);
    const formatArgs = buildFormatArgs(opts.format);

    let downloadedPath = "";
    let lastError: Error | null = null;

    for (let attemptIdx = 0; attemptIdx < extraAttempts.length; attemptIdx++) {
      const extra = extraAttempts[attemptIdx];
      const startedAtMs = Date.now();
      const pathMarkerFile = path.join(os.tmpdir(), `dropcut_dl_${randomUUID()}.txt`);

      const args: string[] = [
        "--no-playlist",
        "--newline",
        "--no-warnings",
        "--no-part",
        "--force-overwrites",
        "--restrict-filenames",
        "--encoding",
        "utf-8",
        "--socket-timeout",
        "15",
        "--ffmpeg-location",
        path.dirname(ffmpegPath),
        "-o",
        path.join(targetDir, "%(title).70B_[%(id)s].%(ext)s"),
        "--print-to-file",
        "after_move:filepath",
        pathMarkerFile,
        ...extra,
        ...formatArgs,
        targetInput,
      ];

      try {
        downloadedPath = await new Promise<string>((resolve, reject) => {
          const proc = spawn(ytDlp, args, {
            windowsHide: true,
            env: YT_DLP_UTF8_ENV,
          });
          let stderr = "";
          let lastStdoutPath = "";

          proc.stdout.on("data", (chunk: Buffer) => {
            const text = chunk.toString("utf8");
            const lines = text.split(/\r?\n/);
            for (const rawLine of lines) {
              const line = rawLine.trim();
              if (!line) continue;

              const pctMatch = /\[download\]\s+(\d+(?:\.\d+)?)%/.exec(line);
              if (pctMatch) {
                const p = Number(pctMatch[1]);
                if (Number.isFinite(p)) {
                  job.progress = Math.max(10, Math.min(88, Math.round(10 + p * 0.78)));
                  job.stage = `Baixando de ${job.platform} (${subFolder})... ${Math.round(p)}%`;
                }
              } else if (
                line.includes("[ExtractAudio]") ||
                line.includes("[Merger]") ||
                line.includes("[VideoRemuxer]")
              ) {
                job.status = "converting";
                job.progress = 92;
                job.stage = isAudio
                  ? `Salvando áudio em ${subFolder}/...`
                  : `Finalizando MP4 em ${subFolder}/...`;
              } else if (fs.existsSync(line)) {
                lastStdoutPath = line;
              }
            }
          });

          proc.stderr.on("data", (chunk: Buffer) => {
            stderr += chunk.toString("utf8");
          });

          proc.on("error", reject);
          proc.on("close", async (code) => {
            try {
              let resolvedFile = "";
              if (fs.existsSync(pathMarkerFile)) {
                const markerRaw = await readFile(pathMarkerFile, "utf8").catch(() => "");
                const candidate = markerRaw
                  .split(/\r?\n/)
                  .map((s) => s.trim())
                  .filter(Boolean)
                  .pop();
                if (candidate && fs.existsSync(candidate)) {
                  resolvedFile = candidate;
                }
              }
              if (!resolvedFile && lastStdoutPath && fs.existsSync(lastStdoutPath)) {
                resolvedFile = lastStdoutPath;
              }
              if (!resolvedFile && code === 0) {
                const scanned = await findFallbackRecentOutput(targetDir, startedAtMs, isAudio);
                if (scanned) resolvedFile = scanned;
              }

              await rm(pathMarkerFile, { force: true }).catch(() => {});

              if (code === 0 && resolvedFile && fs.existsSync(resolvedFile)) {
                resolve(resolvedFile);
              } else if (code === 0) {
                reject(new Error("Download terminou, mas o arquivo final não foi localizado no disco."));
              } else {
                reject(new Error(friendlyDownloadError(stderr, job.platform)));
              }
            } catch (closeErr) {
              await rm(pathMarkerFile, { force: true }).catch(() => {});
              reject(closeErr);
            }
          });
        });

        break;
      } catch (err) {
        await rm(pathMarkerFile, { force: true }).catch(() => {});
        lastError = err instanceof Error ? err : new Error(String(err));
        if (attemptIdx < extraAttempts.length - 1) {
          job.status = "downloading";
          job.progress = 12;
          job.stage = `Tentando rota alternativa em ${job.platform}...`;
        }
      }
    }

    if (!downloadedPath) {
      throw lastError ?? new Error(`Falha ao baixar de ${job.platform}.`);
    }

    const baseFile = path.basename(downloadedPath);
    await saveDownloadIndexEntry(scopeDir, subFolder, baseFile, {
      platform: opts.platformHint ?? job.platform,
      title: opts.titleHint,
      subFolder,
    });
    await saveDownloadIndexEntry(baseDir, subFolder, baseFile, {
      platform: opts.platformHint ?? job.platform,
      title: opts.titleHint,
      subFolder,
    });

    job.status = "done";
    job.progress = 100;
    job.stage = `Salvo em ${subFolder}/`;
    job.filePath = downloadedPath;
    job.fileName = baseFile;
  } catch (err) {
    job.status = "error";
    job.stage = "Falha no download";
    job.error = err instanceof Error ? err.message : String(err);
  }
}

export async function listDownloadedMedia(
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
  const downloadDir = getDownloadsDir(customDir);
  const { scopeDir, projectFolder } = getProjectDownloadsRoot(downloadDir, opts?.projectName);
  const audioDir = path.join(scopeDir, "Áudios");
  const videoDir = path.join(scopeDir, "Vídeos");
  const ytDlp = await resolveYtDlpBinary();
  const items: DownloadedMediaItem[] = [];
  const seenPaths = new Set<string>();
  const scopeMetaIndex = await readDownloadIndex(scopeDir);
  const baseMetaIndex = await readDownloadIndex(downloadDir);

  const scanDirs: Array<{ dirPath: string; subFolder: DownloadSubFolder; projName: string }> = [
    { dirPath: audioDir, subFolder: "Áudios", projName: projectFolder },
    { dirPath: videoDir, subFolder: "Vídeos", projName: projectFolder },
  ];

  if (opts?.includeAllProjects) {
    const projetosRoot = path.join(downloadDir, "Projetos");
    if (fs.existsSync(projetosRoot)) {
      const projEntries = await readdir(projetosRoot, { withFileTypes: true }).catch(() => []);
      for (const p of projEntries) {
        if (!p.isDirectory() || p.name === projectFolder) continue;
        const pRoot = path.join(projetosRoot, p.name);
        scanDirs.push(
          { dirPath: path.join(pRoot, "Áudios"), subFolder: "Áudios", projName: p.name },
          { dirPath: path.join(pRoot, "Vídeos"), subFolder: "Vídeos", projName: p.name }
        );
      }
    }
    scanDirs.push(
      { dirPath: path.join(downloadDir, "Áudios"), subFolder: "Áudios", projName: "Anteriores" },
      { dirPath: path.join(downloadDir, "Vídeos"), subFolder: "Vídeos", projName: "Anteriores" },
      { dirPath: downloadDir, subFolder: "Raiz", projName: "Anteriores" }
    );
  }

  for (const target of scanDirs) {
    if (!fs.existsSync(target.dirPath)) continue;
    const entries = await readdir(target.dirPath, { withFileTypes: true }).catch(() => []);
    for (const e of entries) {
      if (!e.isFile()) continue;
      const ext = path.extname(e.name).toLowerCase();
      if (!/\.(wav|mp3|m4a|aac|mp4|mov|mkv|webm)$/i.test(ext)) continue;
      const full = path.join(target.dirPath, e.name);
      if (seenPaths.has(full)) continue;
      seenPaths.add(full);

      const info = await stat(full).catch(() => null);
      if (!info || info.size <= 0) continue;

      const relKey = target.subFolder === "Raiz" ? e.name : `${target.subFolder}/${e.name}`;
      const rec = scopeMetaIndex[relKey] ?? scopeMetaIndex[e.name] ?? baseMetaIndex[relKey] ?? baseMetaIndex[e.name];
      const isAudio = /\.(wav|mp3|m4a|aac)$/i.test(ext);
      const inferredPlatform: DownloadPlatform =
        rec?.platform ?? (/_\[[A-Za-z0-9_-]{11}\]/.test(e.name) ? "YouTube" : "Web");

      items.push({
        id: `${target.projName}/${relKey}`,
        name: rec?.title || path.basename(e.name, ext),
        filePath: full,
        platform: inferredPlatform,
        isAudio,
        subFolder: target.subFolder,
        projectFolder: target.projName,
        ext: ext.replace(".", "").toUpperCase(),
        sizeMb: Number((info.size / (1024 * 1024)).toFixed(1)),
        modifiedAt: info.mtimeMs,
      });
    }
  }

  items.sort((a, b) => b.modifiedAt - a.modifiedAt);

  return {
    downloadDir,
    projectScopeDir: scopeDir,
    projectFolder,
    audioDir,
    videoDir,
    ytDlpReady: Boolean(ytDlp),
    items: items.slice(0, 80),
  };
}
