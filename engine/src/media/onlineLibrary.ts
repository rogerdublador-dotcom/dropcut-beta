import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { getFfmpegBinary } from "../audio/ffmpeg.js";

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

const PT_TO_EN_AUDIO_HINTS: Record<string, string> = {
  fogos: "fireworks",
  fogo: "fire flame",
  publico: "crowd cheer applause",
  público: "crowd cheer applause",
  gritos: "crowd scream cheer",
  fumaca: "smoke co2",
  fumaça: "smoke co2",
  transicao: "whoosh transition",
  transição: "whoosh transition",
  bumbo: "kick bass boom",
  impacto: "cinematic boom impact",
  eletronica: "electronic dance",
  eletrônica: "electronic dance",
  show: "concert stage crowd",
  palco: "concert stage",
  luzes: "stage lights laser",
  particulas: "particles glitter",
  partículas: "particles glitter",
  confete: "confetti",
};

function translateHintIfNeeded(q: string): string {
  const trimmed = q.trim();
  if (!trimmed) return "cinematic";
  const lower = trimmed.toLowerCase();
  return PT_TO_EN_AUDIO_HINTS[lower] ?? trimmed;
}

function formatLicenseLabel(lic: string | undefined): { label: string; commercialSafe: boolean } {
  const l = (lic || "").toLowerCase();
  if (l === "cc0" || l === "pdm" || l.includes("zero")) {
    return { label: "CC0 (100% Livre)", commercialSafe: true };
  }
  if (l === "by" || l === "by-sa") {
    return { label: `CC-${l.toUpperCase()} (Comercial)`, commercialSafe: true };
  }
  if (l.includes("nc")) {
    return { label: `CC-${l.toUpperCase()} (Não-Comercial)`, commercialSafe: false };
  }
  return { label: lic ? lic.toUpperCase() : "CC", commercialSafe: false };
}

/**
 * Queries Openverse public REST API (Freesound CC0 SFX & Jamendo royalty-free music)
 * with zero API key required.
 */
export async function searchOnlineAudio(params: {
  query: string;
  kind: OnlineAudioKind;
  commercialOnly?: boolean;
}): Promise<OnlineAudioItem[]> {
  const searchQuery = translateHintIfNeeded(params.query);
  const url = new URL("https://api.openverse.org/v1/audio/");
  url.searchParams.set("q", searchQuery);
  url.searchParams.set("page_size", "20");

  if (params.kind === "sfx") {
    url.searchParams.set("source", "freesound");
    url.searchParams.set("license", "cc0");
  } else {
    url.searchParams.set("source", "jamendo");
    if (params.commercialOnly !== false) {
      url.searchParams.set("license", "cc0,by,by-sa");
    }
  }

  const res = await fetch(url.toString(), {
    headers: { "User-Agent": "DropCutStudio/0.1 (PremierePro)" },
    signal: AbortSignal.timeout(12000),
  });

  if (!res.ok) {
    throw new Error(`Erro ao consultar banco online (${res.status}).`);
  }

  const data = (await res.json()) as {
    results?: Array<{
      id?: string;
      title?: string;
      creator?: string;
      duration?: number;
      license?: string;
      source?: string;
      url?: string;
    }>;
  };

  const out: OnlineAudioItem[] = [];
  for (const r of data.results ?? []) {
    if (!r.url) continue;
    const licInfo = formatLicenseLabel(r.license);
    if (params.commercialOnly && !licInfo.commercialSafe) continue;

    out.push({
      id: r.id || createHash("sha1").update(r.url).digest("hex").slice(0, 12),
      title: (r.title || "Áudio Online").trim(),
      author: (r.creator || "Criador").trim(),
      durationSeconds: Math.round(Number(r.duration ?? 0) / 1000),
      license: licInfo.label,
      commercialSafe: licInfo.commercialSafe,
      source: r.source === "jamendo" ? "Jamendo" : "Freesound CC0",
      url: r.url,
      kind: params.kind,
    });
  }
  return out;
}

async function searchPexelsVideos(query: string, apiKey: string): Promise<OnlineOverlayItem[]> {
  const url = `https://api.pexels.com/videos/search?query=${encodeURIComponent(query)}&per_page=10`;
  const res = await fetch(url, {
    headers: { Authorization: apiKey },
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) {
    throw new Error(`Pexels API HTTP ${res.status} (verifique sua chave Pexels)`);
  }
  const json = (await res.json()) as {
    videos?: Array<{
      id?: number;
      duration?: number;
      image?: string;
      user?: { name?: string };
      video_files?: Array<{
        quality?: string;
        file_type?: string;
        width?: number;
        height?: number;
        link?: string;
      }>;
    }>;
  };

  const out: OnlineOverlayItem[] = [];
  for (const v of json.videos ?? []) {
    const mp4Files = (v.video_files ?? []).filter((f) => f.link && (f.file_type || "").includes("mp4"));
    mp4Files.sort((a, b) => Number(b.width ?? 0) - Number(a.width ?? 0));
    const best = mp4Files.find((f) => Number(f.width ?? 0) <= 1920) ?? mp4Files[0];
    if (!best?.link) continue;
    out.push({
      id: `pexels_${v.id ?? out.length}`,
      title: `${query} (${v.user?.name || "Pexels"})`,
      author: v.user?.name || "Pexels",
      durationSeconds: Number(v.duration ?? 0),
      width: Number(best.width ?? 1920),
      height: Number(best.height ?? 1080),
      thumbnailUrl: v.image || "",
      downloadUrl: best.link,
      license: "Pexels License (Comercial)",
      source: "Pexels",
      extHint: ".mp4",
    });
  }
  return out;
}

async function searchPixabayVideos(query: string, apiKey: string): Promise<OnlineOverlayItem[]> {
  const url = `https://pixabay.com/api/videos/?key=${encodeURIComponent(apiKey)}&q=${encodeURIComponent(query)}&per_page=10`;
  const res = await fetch(url, { signal: AbortSignal.timeout(10000) });
  if (!res.ok) {
    throw new Error(`Pixabay API HTTP ${res.status} (verifique sua chave Pixabay)`);
  }
  const json = (await res.json()) as {
    hits?: Array<{
      id?: number;
      tags?: string;
      duration?: number;
      user?: string;
      videos?: {
        large?: { url?: string; width?: number; height?: number; thumbnail?: string };
        medium?: { url?: string; width?: number; height?: number; thumbnail?: string };
      };
    }>;
  };

  const out: OnlineOverlayItem[] = [];
  for (const h of json.hits ?? []) {
    const vid = h.videos?.large?.url ? h.videos.large : h.videos?.medium;
    if (!vid?.url) continue;
    out.push({
      id: `pixabay_${h.id ?? out.length}`,
      title: (h.tags || query).split(",").slice(0, 3).join(" • ").trim(),
      author: h.user || "Pixabay",
      durationSeconds: Number(h.duration ?? 0),
      width: Number(vid.width ?? 1920),
      height: Number(vid.height ?? 1080),
      thumbnailUrl: vid.thumbnail || "",
      downloadUrl: vid.url,
      license: "Pixabay License (Comercial)",
      source: "Pixabay",
      extHint: ".mp4",
    });
  }
  return out;
}

async function searchWikimediaVideos(query: string): Promise<OnlineOverlayItem[]> {
  const searchUrl = new URL("https://commons.wikimedia.org/w/api.php");
  searchUrl.searchParams.set("action", "query");
  searchUrl.searchParams.set("generator", "search");
  searchUrl.searchParams.set("gsrsearch", `${query} filetype:video`);
  searchUrl.searchParams.set("gsrnamespace", "6");
  searchUrl.searchParams.set("gsrlimit", "8");
  searchUrl.searchParams.set("prop", "imageinfo");
  searchUrl.searchParams.set("iiprop", "url|size|mime|extmetadata");
  searchUrl.searchParams.set("iiurlwidth", "320");
  searchUrl.searchParams.set("format", "json");

  const res = await fetch(searchUrl.toString(), {
    headers: { "User-Agent": "DropCutStudio/0.1 (PremierePro)" },
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) return [];

  const json = (await res.json()) as {
    query?: {
      pages?: Record<
        string,
        {
          pageid?: number;
          title?: string;
          imageinfo?: Array<{
            url?: string;
            thumburl?: string;
            width?: number;
            height?: number;
            duration?: number;
            extmetadata?: { LicenseShortName?: { value?: string }; Artist?: { value?: string } };
          }>;
        }
      >;
    };
  };

  const out: OnlineOverlayItem[] = [];
  for (const page of Object.values(json.query?.pages ?? {})) {
    const info = page.imageinfo?.[0];
    if (!info?.url) continue;
    const cleanTitle = (page.title || "Video")
      .replace(/^File:/i, "")
      .replace(/\.(webm|ogv|mp4|mov)$/i, "")
      .replace(/[_-]+/g, " ")
      .trim();
    const licRaw = info.extmetadata?.LicenseShortName?.value || "CC / Public";
    out.push({
      id: `wm_${page.pageid ?? out.length}`,
      title: cleanTitle,
      author: "Wikimedia Commons",
      durationSeconds: Math.round(Number(info.duration ?? 0)),
      width: Number(info.width ?? 1280),
      height: Number(info.height ?? 720),
      thumbnailUrl: info.thumburl || "",
      downloadUrl: info.url,
      license: licRaw.replace(/<[^>]+>/g, "").slice(0, 26),
      source: "Wikimedia Grátis",
      extHint: path.extname(info.url).toLowerCase() || ".webm",
    });
  }
  return out;
}

export async function searchOnlineOverlays(params: {
  query: string;
  pixabayKey?: string;
  pexelsKey?: string;
}): Promise<{ items: OnlineOverlayItem[]; notes: string[] }> {
  const q = translateHintIfNeeded(params.query);
  const items: OnlineOverlayItem[] = [];
  const notes: string[] = [];

  const tasks: Array<Promise<void>> = [];

  if (params.pexelsKey?.trim()) {
    tasks.push(
      searchPexelsVideos(q, params.pexelsKey.trim())
        .then((res) => {
          items.push(...res);
        })
        .catch((e) => {
          notes.push(e instanceof Error ? e.message : String(e));
        })
    );
  }

  if (params.pixabayKey?.trim()) {
    tasks.push(
      searchPixabayVideos(q, params.pixabayKey.trim())
        .then((res) => {
          items.push(...res);
        })
        .catch((e) => {
          notes.push(e instanceof Error ? e.message : String(e));
        })
    );
  }

  if (!params.pexelsKey?.trim() && !params.pixabayKey?.trim()) {
    tasks.push(
      searchWikimediaVideos(q)
        .then((res) => {
          items.push(...res);
        })
        .catch(() => {})
    );
    notes.push("Mostrando banco aberto Wikimedia. Adicione chaves gratuitas Pexels/Pixabay para overlays 4K!");
  }

  await Promise.all(tasks);
  return { items, notes };
}

function getOnlineMediaDir(kind: "sfx" | "music" | "overlay", isTempPreview = false): string {
  if (isTempPreview) {
    return path.join(os.tmpdir(), "dropcut-online-preview");
  }
  const home = process.env.USERPROFILE || process.env.HOME || process.cwd();
  const sub = kind === "overlay" ? "Overlays" : kind === "music" ? "Musicas" : "SFX";
  return path.join(home, "Documents", "DropCut", "Banco Online", sub);
}

function sanitizeFileSlug(name: string): string {
  return (
    name
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-zA-Z0-9_-]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 48) || "dropcut_media"
  );
}

/**
 * Downloads an online audio/video asset, transcoding non-MP4 overlays (e.g. .webm/.ogv)
 * into clean Premiere-ready .mp4 so timeline insertion always works cleanly.
 */
export async function downloadOnlineAsset(params: {
  url: string;
  title: string;
  kind: "sfx" | "music" | "overlay";
  isPreviewOnly?: boolean;
}): Promise<{ filePath: string }> {
  const targetDir = getOnlineMediaDir(params.kind, Boolean(params.isPreviewOnly));
  await mkdir(targetDir, { recursive: true });

  const urlExtMatch = params.url.split("?")[0].match(/\.(mp3|wav|ogg|flac|m4a|mp4|mov|webm|ogv)$/i);
  const rawExt = (urlExtMatch?.[0] || (params.kind === "overlay" ? ".mp4" : ".mp3")).toLowerCase();
  const slug = sanitizeFileSlug(params.title);
  const hash = createHash("sha1").update(params.url).digest("hex").slice(0, 8);

  const needsMp4Transcode = params.kind === "overlay" && rawExt !== ".mp4" && rawExt !== ".mov";
  const finalExt = needsMp4Transcode ? ".mp4" : rawExt;
  const finalPath = path.join(targetDir, `${slug}_${hash}${finalExt}`);

  try {
    const st = await stat(finalPath);
    if (st.isFile() && st.size > 1024) {
      return { filePath: finalPath };
    }
  } catch {
    // Download fresh
  }

  const res = await fetch(params.url, {
    headers: { "User-Agent": "DropCutStudio/0.1 (PremierePro)" },
    signal: AbortSignal.timeout(45000),
  });
  if (!res.ok) {
    throw new Error(`Falha ao baixar mídia online (HTTP ${res.status}).`);
  }

  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length < 512) {
    throw new Error("Arquivo online baixado veio vazio.");
  }

  if (!needsMp4Transcode) {
    await writeFile(finalPath, buf);
    return { filePath: finalPath };
  }

  const tmpRaw = path.join(os.tmpdir(), `dc_online_${hash}${rawExt}`);
  await writeFile(tmpRaw, buf);
  const ffmpeg = getFfmpegBinary();
  await new Promise<void>((resolve, reject) => {
    const proc = spawn(
      ffmpeg,
      [
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        "-i",
        tmpRaw,
        "-c:v",
        "libx264",
        "-preset",
        "fast",
        "-crf",
        "18",
        "-pix_fmt",
        "yuv420p",
        "-an",
        finalPath,
      ],
      { windowsHide: true }
    );
    let err = "";
    proc.stderr.on("data", (d: Buffer) => {
      err += d.toString();
    });
    proc.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(err || `Erro ao converter vídeo online (${code})`));
    });
    proc.on("error", reject);
  });

  return { filePath: finalPath };
}
