import { spawn, execFile } from "node:child_process";
import fs from "node:fs";
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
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
  ext: string;
  sizeMb: number;
  modifiedAt: number;
}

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
  if (customDir && customDir.trim()) return customDir;
  return path.join(os.homedir(), "Downloads", "DropCut Downloads");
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
    s.includes("requested content is not available")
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

      // Convert .webp / .avif / anything else into universal JPEG for Adobe UXP <img>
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
  const trimmed = rawUrl.trim();
  const parsed = new URL(trimmed);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("A URL deve começar com http:// ou https://");
  }

  const ytDlp = await resolveYtDlpBinary();
  if (!ytDlp) {
    throw new Error(`yt-dlp não encontrado em "${getBundledYtDlpPath()}".`);
  }

  const platform = detectPlatform(trimmed);
  let targetArg = trimmed;
  let note: string | undefined;
  let fallbackThumb: string | undefined;
  let fallbackTitle: string | undefined;

  if (platform === "Spotify") {
    const sp = await resolveSpotifyTrackQuery(trimmed);
    targetArg = sp.searchQuery;
    fallbackTitle = sp.displayTitle;
    fallbackThumb = sp.thumbnail;
    note = "Spotify usa proteção DRM; prévia localizada no YouTube para você confirmar.";
  }

  const args = [
    "--dump-single-json",
    "--no-playlist",
    "--no-warnings",
    "--skip-download",
    targetArg,
  ];

  let jsonText = "";
  try {
    const { stdout } = await execFileAsync(ytDlp, args, {
      windowsHide: true,
      maxBuffer: 20 * 1024 * 1024,
    });
    jsonText = stdout;
  } catch (err) {
    const stderr =
      (err as { stderr?: string })?.stderr || (err instanceof Error ? err.message : String(err));
    throw new Error(friendlyDownloadError(stderr, platform));
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const infoRaw = JSON.parse(jsonText) as Record<string, any>;
  const info = Array.isArray(infoRaw.entries) && infoRaw.entries[0] ? infoRaw.entries[0] : infoRaw;

  const resolvedUrl = String(info.webpage_url || targetArg);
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
    originalUrl: trimmed,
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
}

async function readDownloadIndex(outDir: string): Promise<Record<string, DownloadMetaRecord>> {
  const idxPath = path.join(outDir, ".dropcut-downloads.json");
  try {
    const raw = await readFile(idxPath, "utf8");
    return JSON.parse(raw) as Record<string, DownloadMetaRecord>;
  } catch {
    return {};
  }
}

async function saveDownloadIndexEntry(
  outDir: string,
  fileName: string,
  record: DownloadMetaRecord
): Promise<void> {
  const idxPath = path.join(outDir, ".dropcut-downloads.json");
  const cur = await readDownloadIndex(outDir);
  cur[fileName] = record;
  await writeFile(idxPath, JSON.stringify(cur, null, 2), "utf8").catch(() => {});
}

export async function executeDownloadJob(
  job: DownloadJob,
  opts: {
    url: string;
    format: DownloadFormat;
    platformHint?: DownloadPlatform;
    titleHint?: string;
    outputDir?: string;
  }
): Promise<void> {
  try {
    const targetInput = opts.url.trim();
    const isSearch = targetInput.startsWith("ytsearch");
    if (!isSearch) {
      const parsed = new URL(targetInput);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        throw new Error("A URL deve começar com http:// ou https://");
      }
    }

    const ytDlp = await resolveYtDlpBinary();
    if (!ytDlp) {
      throw new Error(
        `Motor yt-dlp não encontrado em "${getBundledYtDlpPath()}".`
      );
    }

    const ffmpegPath = getFfmpegBinary();
    const outDir = getDownloadsDir(opts.outputDir);
    await mkdir(outDir, { recursive: true });

    job.status = "downloading";
    job.progress = 8;
    job.stage = `Conectando em ${job.platform}...`;

    const args: string[] = [
      "--no-playlist",
      "--newline",
      "--no-warnings",
      "--restrict-filenames",
      "--ffmpeg-location",
      path.dirname(ffmpegPath),
      "-o",
      path.join(outDir, "%(title).75B_[%(id)s].%(ext)s"),
      "--print",
      "after_move:filepath",
    ];

    if (opts.format === "audio-wav") {
      args.push("-x", "--audio-format", "wav", "--audio-quality", "0");
    } else if (opts.format === "audio-mp3") {
      args.push("-x", "--audio-format", "mp3", "--audio-quality", "0");
    } else if (opts.format === "audio-m4a") {
      args.push("-x", "--audio-format", "m4a", "--audio-quality", "0");
    } else if (opts.format === "video-1080") {
      args.push(
        "-f",
        "bv*[height<=1080][ext=mp4]+ba[ext=m4a]/bv*[height<=1080]+ba/b[height<=1080]/b",
        "--merge-output-format",
        "mp4"
      );
    } else if (opts.format === "video-720") {
      args.push(
        "-f",
        "bv*[height<=720][ext=mp4]+ba[ext=m4a]/bv*[height<=720]+ba/b[height<=720]/b",
        "--merge-output-format",
        "mp4"
      );
    } else if (opts.format === "video-480") {
      args.push(
        "-f",
        "bv*[height<=480][ext=mp4]+ba[ext=m4a]/bv*[height<=480]+ba/b[height<=480]/b",
        "--merge-output-format",
        "mp4"
      );
    } else {
      args.push("-f", "bv*[ext=mp4]+ba[ext=m4a]/b[ext=mp4]/bv*+ba/b", "--merge-output-format", "mp4");
    }

    args.push(targetInput);

    const downloadedPath = await new Promise<string>((resolve, reject) => {
      const proc = spawn(ytDlp, args, { windowsHide: true });
      let stderr = "";
      let printedFilePath = "";

      proc.stdout.on("data", (chunk: Buffer) => {
        const text = chunk.toString();
        const lines = text.split(/\r?\n/);
        for (const rawLine of lines) {
          const line = rawLine.trim();
          if (!line) continue;

          const pctMatch = /\[download\]\s+(\d+(?:\.\d+)?)%/.exec(line);
          if (pctMatch) {
            const p = Number(pctMatch[1]);
            if (Number.isFinite(p)) {
              job.progress = Math.max(10, Math.min(88, Math.round(10 + p * 0.78)));
              job.stage = `Baixando de ${job.platform}... ${Math.round(p)}%`;
            }
          } else if (
            line.includes("[ExtractAudio]") ||
            line.includes("[Merger]") ||
            line.includes("[VideoRemuxer]")
          ) {
            job.status = "converting";
            job.progress = 92;
            job.stage = opts.format.startsWith("video")
              ? "Finalizando vídeo MP4..."
              : "Extraindo áudio limpo...";
          } else if (fs.existsSync(line)) {
            printedFilePath = line;
          }
        }
      });

      proc.stderr.on("data", (chunk: Buffer) => {
        stderr += chunk.toString();
      });

      proc.on("error", reject);
      proc.on("close", (code) => {
        if (code === 0 && printedFilePath && fs.existsSync(printedFilePath)) {
          resolve(printedFilePath);
        } else if (code === 0) {
          reject(new Error("Download terminou, mas o arquivo final não foi localizado no disco."));
        } else {
          reject(new Error(friendlyDownloadError(stderr, job.platform)));
        }
      });
    });

    const baseFile = path.basename(downloadedPath);
    await saveDownloadIndexEntry(outDir, baseFile, {
      platform: opts.platformHint ?? job.platform,
      title: opts.titleHint,
    });

    job.status = "done";
    job.progress = 100;
    job.stage = "Download concluído!";
    job.filePath = downloadedPath;
    job.fileName = baseFile;
  } catch (err) {
    job.status = "error";
    job.stage = "Falha no download";
    job.error = err instanceof Error ? err.message : String(err);
  }
}

export async function listDownloadedMedia(customDir?: string): Promise<{
  downloadDir: string;
  ytDlpReady: boolean;
  items: DownloadedMediaItem[];
}> {
  const downloadDir = getDownloadsDir(customDir);
  const ytDlp = await resolveYtDlpBinary();
  const items: DownloadedMediaItem[] = [];
  const metaIndex = await readDownloadIndex(downloadDir);

  if (fs.existsSync(downloadDir)) {
    const entries = await readdir(downloadDir, { withFileTypes: true }).catch(() => []);
    for (const e of entries) {
      if (!e.isFile()) continue;
      const ext = path.extname(e.name).toLowerCase();
      if (!/\.(wav|mp3|m4a|aac|mp4|mov|mkv|webm)$/i.test(ext)) continue;
      const full = path.join(downloadDir, e.name);
      const info = await stat(full).catch(() => null);
      if (!info) continue;
      const rec = metaIndex[e.name];
      const inferredPlatform: DownloadPlatform =
        rec?.platform ?? (/_\[[A-Za-z0-9_-]{11}\]/.test(e.name) ? "YouTube" : "Web");

      items.push({
        id: e.name,
        name: rec?.title || path.basename(e.name, ext),
        filePath: full,
        platform: inferredPlatform,
        isAudio: /\.(wav|mp3|m4a|aac)$/i.test(ext),
        ext: ext.replace(".", "").toUpperCase(),
        sizeMb: Number((info.size / (1024 * 1024)).toFixed(1)),
        modifiedAt: info.mtimeMs,
      });
    }
    items.sort((a, b) => b.modifiedAt - a.modifiedAt);
  }

  return {
    downloadDir,
    ytDlpReady: Boolean(ytDlp),
    items: items.slice(0, 60),
  };
}
