import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { access, mkdir, rm, stat } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import { processAudioFx, type ProcessAudioFxRequest } from "./audio/audioFx.js";
import { detectBeats, type BeatGridSubdivision } from "./audio/beatDetector.js";
import { findBestMusicParts } from "./audio/bestPartFinder.js";
import {
  resolveOutputDir,
  type StemMode,
  type StemOutput,
} from "./audio/demucsRunner.js";
import { extractAudioToWav } from "./audio/ffmpeg.js";
import {
  syncMulticamClips,
  type MulticamClipInput,
  type MulticamSyncResult,
} from "./audio/multicamSync.js";
import { stemPlayer, type PlayerTrackInput } from "./audio/playerManager.js";
import { ensureBuiltinSfxPack, listSfxItems } from "./audio/sfxLibrary.js";
import { readWavFile } from "./audio/wav.js";
import { extractAudioWaveform } from "./audio/waveform.js";
import {
  detectPlatform,
  executeDownloadJob,
  inspectDownloadUrl,
  listDownloadedMedia,
  type DownloadFormat,
  type DownloadJob,
  type DownloadPlatform,
} from "./media/downloader.js";
import {
  downloadOnlineAsset,
  searchOnlineAudio,
  searchOnlineOverlays,
  type OnlineAudioKind,
} from "./media/onlineLibrary.js";
import {
  ensureAllBuiltinOverlays,
  getOverlayPreviewFrames,
  getOverlayThumbnailJpeg,
  listOverlayItems,
  prepareBuiltinOverlay,
} from "./video/overlayLibrary.js";
import {
  executeRotateBatchJob,
  getRotatePreviewThumbJpeg,
  inspectVideosOrientationBatch,
  scanVideosForRotation,
  type RotateAngle,
  type RotateBatchJob,
  type RotateStorageMode,
} from "./video/batchRotate.js";
import {
  detectClipColorProfile,
  ensureBuiltinLuts,
  extractTimelineLutReferenceFrame,
  getLutPreviewThumbJpeg,
  getRawLutReferenceJpeg,
  listLutItems,
} from "./video/lutLibrary.js";
import { createAdjustmentLayerTemplateProject } from "./video/adjustmentTemplate.js";
import {
  resolvePrprojMulticamAngles,
  type ResolvePrprojMulticamRequest,
} from "./premiere/prprojMulticam.js";
import { getPresetDetailById, listPresetsLibrary } from "./video/prfpsetLibrary.js";
import {
  executeAutoEditJob,
  getAutoEditThumbJpeg,
  overrideAutoEditClipRotation,
  type AutoEditClipInput,
  type AutoEditJob,
  type AutoEditMode,
} from "./video/autoEditor.js";
import {
  deleteCustomSpeedPreset,
  detectHardwareH264Encoder,
  ENGINE_DEFAULT_PRESETS_META,
  executeSpeedStudioBatchJob,
  extractSpeedStudioPreviewFrames,
  loadCustomSpeedPresets,
  saveCustomSpeedPreset,
  type SpeedCurveSpec,
  type SpeedPreset,
  type SpeedStudioClipInput,
  type SpeedStudioJob,
  type SpeedStudioRenderOptions,
} from "./video/speedStudio.js";
import {
  scanFolderAndGroupCamerasByXml,
  trashVideoWithCompanionXml,
} from "./video/sonyXmlMetadata.js";
import {
  executeStabilizeBatchJob,
  inspectStabilizeBatch,
  type StabilizeBatchJob,
  type StabilizeEngineMode,
  type StabilizeProfile,
  type StabilizeStorageMode,
} from "./video/stabilizer.js";
import { renderLocalActivatePage } from "./beta/activatePage.js";
import {
  activateBetaCode,
  applyDownloadedUpdate,
  checkForPluginUpdate,
  CURRENT_PLUGIN_VERSION,
  downloadPluginUpdate,
  ensureBetaAuthorizedFast,
  getBetaStatus,
  getLibraryPrefs,
  installPremierePluginFromEngine,
  logoutBetaSession,
  requestEmailResetCode,
  resetAccountPassword,
  saveLibraryPrefs,
  submitBetaFeedback,
  uninstallDropCutLocal,
} from "./beta/betaClient.js";

const PORT = Number(process.env.DROPCUT_PORT || 48720);
const HOST = "127.0.0.1";
const __dirname = path.dirname(fileURLToPath(import.meta.url));

interface StemJob {
  id: string;
  status: "queued" | "extracting" | "separating" | "done" | "error";
  progress: number;
  stage: string;
  outputs?: StemOutput[];
  outputDir?: string;
  error?: string;
  createdAt: number;
}

interface MulticamJob {
  id: string;
  status: "processing" | "done" | "error" | "cancelled";
  progress: number;
  stage: string;
  activeClipId?: string;
  decodedClipIds: string[];
  alignedClipIds: string[];
  result?: MulticamSyncResult;
  error?: string;
  abortController: AbortController;
  createdAt: number;
}

const jobs = new Map<string, StemJob>();
const downloadJobs = new Map<string, DownloadJob>();
const rotateJobs = new Map<string, RotateBatchJob>();
const stabilizeJobs = new Map<string, StabilizeBatchJob>();
const autoEditJobs = new Map<string, AutoEditJob>();
const multicamJobs = new Map<string, MulticamJob>();
const speedStudioJobs = new Map<string, SpeedStudioJob>();
let modelReady = false;

function sendJson(res: http.ServerResponse, statusCode: number, data: unknown): void {
  const body = JSON.stringify(data);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
  });
  res.end(body);
}

async function readJsonBody<T>(req: http.IncomingMessage): Promise<T> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  const raw = Buffer.concat(chunks).toString("utf-8").trim();
  return (raw ? JSON.parse(raw) : {}) as T;
}

function runWorkerSeparation(
  job: StemJob,
  workerData: {
    wavPath: string;
    sourcePath: string;
    outputDir: string;
    mode: StemMode;
    overlap?: number;
  }
): Promise<StemOutput[]> {
  return new Promise((resolve, reject) => {
    const workerPath = path.join(__dirname, "audio", "stemWorker.js");
    const worker = new Worker(workerPath, { workerData });

    worker.on(
      "message",
      (msg: {
        type: "progress" | "done" | "error";
        pct?: number;
        stage?: string;
        outputs?: StemOutput[];
        error?: string;
      }) => {
        if (msg.type === "progress") {
          if (typeof msg.pct === "number") job.progress = msg.pct;
          if (msg.stage) job.stage = msg.stage;
          if ((msg.pct ?? 0) >= 20) modelReady = true;
        } else if (msg.type === "done") {
          modelReady = true;
          resolve(msg.outputs ?? []);
        } else if (msg.type === "error") {
          reject(new Error(msg.error || "Erro no worker de separação."));
        }
      }
    );

    worker.on("error", reject);
    worker.on("exit", (code) => {
      if (code !== 0) {
        reject(new Error(`Worker encerrou com código ${code}`));
      }
    });
  });
}

async function processStemJob(
  job: StemJob,
  payload: {
    inputPath: string;
    inSeconds?: number;
    outSeconds?: number;
    mode: StemMode;
    overlap?: number;
  }
): Promise<void> {
  const tempDir = path.join(os.tmpdir(), "dropcut-engine", job.id);
  const extractedWav = path.join(tempDir, "source.wav");

  try {
    await access(payload.inputPath);
    await mkdir(tempDir, { recursive: true });

    job.status = "extracting";
    job.progress = 5;
    job.stage = "Extraindo áudio do clipe...";

    await extractAudioToWav({
      inputPath: payload.inputPath,
      outputWavPath: extractedWav,
      inSeconds: payload.inSeconds,
      outSeconds: payload.outSeconds,
    });

    job.status = "separating";
    const outputDir = await resolveOutputDir(payload.inputPath, job.id);
    job.outputDir = outputDir;

    const outputs = await runWorkerSeparation(job, {
      wavPath: extractedWav,
      sourcePath: payload.inputPath,
      outputDir,
      mode: payload.mode,
      overlap: payload.overlap,
    });

    job.status = "done";
    job.progress = 100;
    job.stage = "Stems prontos!";
    job.outputs = outputs;
  } catch (err) {
    job.status = "error";
    job.stage = "Falha no processamento";
    job.error = err instanceof Error ? err.message : String(err);
  } finally {
    await rm(tempDir, { recursive: true, force: true }).catch(() => {});
  }
}

const server = http.createServer(async (req, res) => {
  if (req.method === "OPTIONS") {
    res.writeHead(204, {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
    });
    res.end();
    return;
  }

  const rawUrl = req.url || "/";
  const parsedUrl = new URL(rawUrl, `http://${HOST}:${PORT}`);
  const urlPath = parsedUrl.pathname;

  try {
    if (req.method === "GET" && (urlPath === "/" || urlPath === "/activate")) {
      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
      });
      res.end(renderLocalActivatePage());
      return;
    }

    if (
      req.method === "GET" &&
      (urlPath === "/assets/creator-hero.jpg" ||
        urlPath === "/assets/panel-preview.png" ||
        urlPath === "/assets/dropcut-icon-256.png")
    ) {
      const fileName = path.basename(urlPath);
      const contentType = fileName.endsWith(".png") ? "image/png" : "image/jpeg";
      const candidates = [
        path.resolve(__dirname, "..", "assets", fileName),
        path.resolve(__dirname, "..", "..", "scripts", "assets", fileName),
      ];
      for (const fp of candidates) {
        try {
          await access(fp);
          const st = await stat(fp);
          res.writeHead(200, {
            "Content-Type": contentType,
            "Content-Length": String(st.size),
            "Cache-Control": "public, max-age=86400",
          });
          createReadStream(fp).pipe(res);
          return;
        } catch {
          // try next
        }
      }
      sendJson(res, 404, { error: `Asset ${fileName} not found` });
      return;
    }

    if (req.method === "GET" && urlPath === "/health") {
      sendJson(res, 200, {
        ok: true,
        engine: "DropCut Engine",
        version: CURRENT_PLUGIN_VERSION,
        modelLoaded: modelReady,
      });
      return;
    }

    if (req.method === "GET" && urlPath === "/api/v1/beta/status") {
      const st = await getBetaStatus();
      sendJson(res, 200, st);
      return;
    }

    if (req.method === "POST" && urlPath === "/api/v1/beta/activate") {
      const body = await readJsonBody<{ email?: string; password?: string; code?: string; testerName?: string }>(req);
      const st = await activateBetaCode({
        email: body.email || "",
        password: body.password || "",
        code: body.code || "",
        testerName: body.testerName,
      });
      sendJson(res, st.ok ? 200 : st.expired ? 403 : 400, st);
      return;
    }

    if (req.method === "POST" && urlPath === "/api/v1/beta/logout") {
      const out = await logoutBetaSession();
      sendJson(res, 200, out);
      return;
    }

    if (req.method === "POST" && urlPath === "/api/v1/beta/request-code") {
      const body = await readJsonBody<{ email?: string }>(req);
      const out = await requestEmailResetCode(body.email || "");
      sendJson(res, 200, out);
      return;
    }

    if (req.method === "POST" && urlPath === "/api/v1/beta/reset-password") {
      const body = await readJsonBody<{
        email?: string;
        code?: string;
        currentPassword?: string;
        newPassword?: string;
      }>(req);
      const out = await resetAccountPassword({
        email: body.email || "",
        code: body.code,
        currentPassword: body.currentPassword,
        newPassword: body.newPassword || "",
      });
      sendJson(res, 200, out);
      return;
    }

    if (req.method === "POST" && urlPath === "/api/v1/beta/install-premiere-plugin") {
      const out = await installPremierePluginFromEngine();
      sendJson(res, 200, out);
      return;
    }

    if (req.method === "POST" && urlPath === "/api/v1/beta/uninstall") {
      const out = await uninstallDropCutLocal();
      sendJson(res, 200, out);
      return;
    }

    if (req.method === "POST" && urlPath === "/api/v1/beta/feedback") {
      const body = await readJsonBody<{
        category?: string;
        rating?: number;
        message?: string;
        testerName?: string;
        premiereVersion?: string;
      }>(req);
      const out = await submitBetaFeedback({
        category: body.category || "Geral",
        rating: Number(body.rating ?? 5),
        message: body.message || "",
        testerName: body.testerName,
        premiereVersion: body.premiereVersion,
      });
      sendJson(res, 200, out);
      return;
    }

    if (req.method === "GET" && urlPath === "/api/v1/beta/library-prefs") {
      const prefs = await getLibraryPrefs();
      sendJson(res, 200, { ok: true, prefs });
      return;
    }

    if (req.method === "POST" && urlPath === "/api/v1/beta/library-prefs") {
      const body = await readJsonBody<{
        customSfxDir?: string;
        customOverlayDir?: string;
        customLutDir?: string;
        offlineSfxReady?: boolean;
        offlineOverlaysReady?: boolean;
        onboardingSeen?: boolean;
      }>(req);
      const prefs = await saveLibraryPrefs(body || {});
      sendJson(res, 200, { ok: true, prefs });
      return;
    }

    if (req.method === "POST" && urlPath === "/api/v1/beta/prepare-packs") {
      const body = await readJsonBody<{ prepareSfx?: boolean; prepareOverlays?: boolean }>(req);
      let sfxDir = "";
      let overlaysCount = 0;
      let overlaysDir = "";
      if (body.prepareSfx !== false) {
        sfxDir = await ensureBuiltinSfxPack();
      }
      if (body.prepareOverlays) {
        const ovRes = await ensureAllBuiltinOverlays();
        overlaysCount = ovRes.count;
        overlaysDir = ovRes.dir;
      }
      const prefs = await saveLibraryPrefs({
        offlineSfxReady: body.prepareSfx !== false ? true : undefined,
        offlineOverlaysReady: body.prepareOverlays ? true : undefined,
      });
      sendJson(res, 200, { ok: true, sfxDir, overlaysCount, overlaysDir, prefs });
      return;
    }

    if (req.method === "GET" && urlPath === "/api/v1/beta/check-update") {
      const info = await checkForPluginUpdate();
      sendJson(res, 200, info);
      return;
    }

    if (req.method === "POST" && urlPath === "/api/v1/beta/download-update") {
      const body = await readJsonBody<{ url?: string }>(req);
      const out = await downloadPluginUpdate(body?.url);
      sendJson(res, 200, out);
      return;
    }

    if (req.method === "POST" && urlPath === "/api/v1/beta/apply-update") {
      const body = await readJsonBody<{ savedPath?: string }>(req);
      const out = await applyDownloadedUpdate(body?.savedPath || "");
      sendJson(res, 200, out);
      return;
    }

    if (req.method === "POST" && urlPath === "/api/v1/beta/open-premiere") {
      let launched = false;
      if (process.platform === "darwin") {
        const appsDir = "/Applications";
        const cmd = `APP_PATH=$(ls -d ${appsDir}/Adobe\\ Premiere\\ Pro*/Adobe\\ Premiere\\ Pro*.app 2>/dev/null | head -n 1); if [ -n "$APP_PATH" ]; then open "$APP_PATH"; fi`;
        execFile("/bin/bash", ["-c", cmd], (err) => {
          void err;
        });
        launched = true;
      } else if (process.platform === "win32") {
        const ps = `$p = Get-ChildItem 'C:\\Program Files\\Adobe\\Adobe Premiere Pro*' -Filter 'Adobe Premiere Pro.exe' -Recurse -ErrorAction SilentlyContinue | Sort-Object FullName -Descending | Select-Object -First 1; if ($p) { Start-Process -FilePath $p.FullName }`;
        execFile("powershell.exe", ["-NoProfile", "-Command", ps], { windowsHide: true }, (err) => {
          void err;
        });
        launched = true;
      }
      sendJson(res, 200, { ok: true, launched });
      return;
    }

    const betaGate = await ensureBetaAuthorizedFast();
    if (!betaGate.authenticated || betaGate.expired || betaGate.kicked) {
      sendJson(res, 403, {
        error:
          betaGate.error ||
          "Acesso não autorizado ou sessão ativa em outro computador. Faça login com seu e-mail no DropCut.",
      });
      return;
    }

    if (req.method === "GET" && urlPath === "/audio") {
      const filePath = parsedUrl.searchParams.get("path");
      if (!filePath || !/\.(wav|mp3|m4a|aac)$/i.test(filePath)) {
        sendJson(res, 400, { error: "Invalid audio path" });
        return;
      }
      const info = await stat(filePath);
      const total = info.size;
      const ext = path.extname(filePath).toLowerCase();
      const contentType =
        ext === ".mp3" ? "audio/mpeg" : ext === ".m4a" || ext === ".aac" ? "audio/mp4" : "audio/wav";

      const range = req.headers.range;
      if (range) {
        const match = /bytes=(\d+)-(\d*)/.exec(range);
        const start = match ? Number(match[1]) : 0;
        const end = match && match[2] ? Math.min(total - 1, Number(match[2])) : total - 1;
        res.writeHead(206, {
          "Content-Type": contentType,
          "Content-Range": `bytes ${start}-${end}/${total}`,
          "Accept-Ranges": "bytes",
          "Content-Length": end - start + 1,
          "Access-Control-Allow-Origin": "*",
        });
        createReadStream(filePath, { start, end }).pipe(res);
      } else {
        res.writeHead(200, {
          "Content-Type": contentType,
          "Content-Length": total,
          "Accept-Ranges": "bytes",
          "Access-Control-Allow-Origin": "*",
        });
        createReadStream(filePath).pipe(res);
      }
      return;
    }

    if (req.method === "GET" && urlPath === "/player/status") {
      sendJson(res, 200, stemPlayer.getState());
      return;
    }

    if (req.method === "POST" && urlPath === "/player/load") {
      const body = await readJsonBody<{ tracks?: PlayerTrackInput[] }>(req);
      const tracks = body.tracks ?? [];
      for (const tr of tracks) {
        await access(tr.filePath);
      }
      const state = await stemPlayer.load(tracks);
      sendJson(res, 200, state);
      return;
    }

    if (req.method === "POST" && urlPath === "/player/play") {
      const body = await readJsonBody<{ seconds?: number }>(req);
      const state = await stemPlayer.play(body.seconds);
      sendJson(res, 200, state);
      return;
    }

    if (req.method === "POST" && urlPath === "/player/pause") {
      const state = await stemPlayer.pause();
      sendJson(res, 200, state);
      return;
    }

    if (req.method === "POST" && urlPath === "/player/stop") {
      const state = await stemPlayer.stop();
      sendJson(res, 200, state);
      return;
    }

    if (req.method === "POST" && urlPath === "/player/seek") {
      const body = await readJsonBody<{ seconds?: number }>(req);
      const state = await stemPlayer.seek(Number(body.seconds ?? 0));
      sendJson(res, 200, state);
      return;
    }

    if (req.method === "POST" && urlPath === "/player/volumes") {
      const body = await readJsonBody<{ volumes?: Record<string, number> }>(req);
      const state = await stemPlayer.setVolumes(body.volumes ?? {});
      sendJson(res, 200, state);
      return;
    }

    if (req.method === "POST" && urlPath === "/player/eq") {
      const body = await readJsonBody<{
        eq?: ProcessAudioFxRequest["eq"];
        preset?: string;
        targetKey?: string;
      }>(req);
      const state = await stemPlayer.setEq({
        eq: body.eq ?? { low60: 0, lowMid250: 0, mid1k: 0, highMid4k: 0, air10k: 0 },
        preset: body.preset,
        targetKey: body.targetKey,
      });
      sendJson(res, 200, state);
      return;
    }

    if (req.method === "GET" && urlPath === "/player/waveform") {
      const filePath = parsedUrl.searchParams.get("path") || "";
      const peaks = Number(parsedUrl.searchParams.get("peaks") || "64");
      if (!filePath) {
        sendJson(res, 400, { error: "path query parameter is required" });
        return;
      }
      const data = await extractAudioWaveform(filePath, peaks);
      sendJson(res, 200, data);
      return;
    }

    if (req.method === "GET" && urlPath === "/sfx/list") {
      const customDir = parsedUrl.searchParams.get("customDir") || undefined;
      const result = await listSfxItems(customDir);
      sendJson(res, 200, result);
      return;
    }

    if (req.method === "GET" && urlPath === "/overlays/list") {
      const customDir = parsedUrl.searchParams.get("customDir") || undefined;
      const result = await listOverlayItems(customDir);
      sendJson(res, 200, result);
      return;
    }

    if (req.method === "POST" && urlPath === "/overlays/prepare") {
      const body = await readJsonBody<{ id?: string; customPath?: string }>(req);
      if (!body.id) {
        sendJson(res, 400, { error: "id is required" });
        return;
      }
      const filePath = await prepareBuiltinOverlay(body.id, body.customPath);
      sendJson(res, 200, { filePath });
      return;
    }

    if (req.method === "GET" && urlPath === "/overlays/thumb") {
      const id = parsedUrl.searchParams.get("id") || "custom";
      const customPath = parsedUrl.searchParams.get("path") || undefined;
      if (customPath) await access(customPath);
      const jpeg = await getOverlayThumbnailJpeg(id, customPath);
      res.writeHead(200, {
        "Content-Type": "image/jpeg",
        "Content-Length": jpeg.length,
        "Cache-Control": "public, max-age=3600",
        "Access-Control-Allow-Origin": "*",
      });
      res.end(jpeg);
      return;
    }

    if (req.method === "GET" && urlPath === "/overlays/preview-frames") {
      const id = parsedUrl.searchParams.get("id") || "custom";
      const customPath = parsedUrl.searchParams.get("path") || undefined;
      if (customPath) await access(customPath);
      const frames = await getOverlayPreviewFrames(id, customPath);
      sendJson(res, 200, { frames });
      return;
    }

    if (req.method === "GET" && urlPath === "/luts/list") {
      const customDir = parsedUrl.searchParams.get("customDir") || undefined;
      const result = await listLutItems(customDir);
      sendJson(res, 200, result);
      return;
    }

    if (req.method === "GET" && urlPath === "/presets/list") {
      const customDir = parsedUrl.searchParams.get("customDir") || undefined;
      const result = await listPresetsLibrary(customDir);
      sendJson(res, 200, result);
      return;
    }

    if (req.method === "POST" && urlPath === "/presets/detail") {
      const body = await readJsonBody<{ id?: string; customDir?: string }>(req);
      if (!body.id) {
        sendJson(res, 400, { error: "id is required" });
        return;
      }
      const detail = await getPresetDetailById(body.id, body.customDir);
      if (!detail) {
        sendJson(res, 404, { error: "Preset not found" });
        return;
      }
      sendJson(res, 200, detail);
      return;
    }

    if (req.method === "GET" && urlPath === "/luts/ref-thumb") {
      const customRefPath = parsedUrl.searchParams.get("ref") || undefined;
      const jpeg = await getRawLutReferenceJpeg(customRefPath);
      res.writeHead(200, {
        "Content-Type": "image/jpeg",
        "Content-Length": jpeg.length,
        "Cache-Control": "no-store",
        "Access-Control-Allow-Origin": "*",
      });
      res.end(jpeg);
      return;
    }

    if (req.method === "GET" && urlPath === "/luts/thumb") {
      const id = parsedUrl.searchParams.get("id") || "custom";
      const customPath = parsedUrl.searchParams.get("path") || undefined;
      const customRefPath = parsedUrl.searchParams.get("ref") || undefined;
      const jpeg = await getLutPreviewThumbJpeg({ id, customPath, customRefPath });
      res.writeHead(200, {
        "Content-Type": "image/jpeg",
        "Content-Length": jpeg.length,
        "Cache-Control": "public, max-age=3600",
        "Access-Control-Allow-Origin": "*",
      });
      res.end(jpeg);
      return;
    }

    if (req.method === "POST" && urlPath === "/luts/extract-ref") {
      const body = await readJsonBody<{ mediaPath?: string; timeSeconds?: number }>(req);
      if (!body.mediaPath) {
        sendJson(res, 400, { error: "mediaPath is required" });
        return;
      }
      const refPath = await extractTimelineLutReferenceFrame(
        body.mediaPath,
        Number(body.timeSeconds ?? 0)
      );
      sendJson(res, 200, { refPath });
      return;
    }

    if (req.method === "POST" && urlPath === "/luts/detect-profile") {
      const body = await readJsonBody<{ mediaPath?: string; timeSeconds?: number }>(req);
      if (!body.mediaPath) {
        sendJson(res, 400, { error: "mediaPath is required" });
        return;
      }
      const result = await detectClipColorProfile(body.mediaPath, Number(body.timeSeconds ?? 0.5));
      sendJson(res, 200, result);
      return;
    }

    if (req.method === "POST" && urlPath === "/premiere/adjustment-template") {
      const body = await readJsonBody<{ width?: number; height?: number; layerName?: string }>(req);
      const result = await createAdjustmentLayerTemplateProject(body.width, body.height, body.layerName);
      sendJson(res, 200, result);
      return;
    }

    if (req.method === "POST" && urlPath === "/online/audio/search") {
      const body = await readJsonBody<{
        query?: string;
        kind?: OnlineAudioKind;
        commercialOnly?: boolean;
      }>(req);
      const items = await searchOnlineAudio({
        query: body.query || "fireworks",
        kind: body.kind === "music" ? "music" : "sfx",
        commercialOnly: body.commercialOnly !== false,
      });
      sendJson(res, 200, { items });
      return;
    }

    if (req.method === "POST" && urlPath === "/online/overlays/search") {
      const body = await readJsonBody<{
        query?: string;
        pixabayKey?: string;
        pexelsKey?: string;
      }>(req);
      const result = await searchOnlineOverlays({
        query: body.query || "light leak",
        pixabayKey: body.pixabayKey,
        pexelsKey: body.pexelsKey,
      });
      sendJson(res, 200, result);
      return;
    }

    if (req.method === "POST" && urlPath === "/online/download") {
      const body = await readJsonBody<{
        url?: string;
        title?: string;
        kind?: "sfx" | "music" | "overlay";
        isPreviewOnly?: boolean;
      }>(req);
      if (!body.url) {
        sendJson(res, 400, { error: "url is required" });
        return;
      }
      const resDl = await downloadOnlineAsset({
        url: body.url,
        title: body.title || "dropcut_online",
        kind: body.kind || "sfx",
        isPreviewOnly: Boolean(body.isPreviewOnly),
      });
      sendJson(res, 200, resDl);
      return;
    }

    if (req.method === "POST" && urlPath === "/rotate/scan-folder") {
      const body = await readJsonBody<{ dirPath?: string }>(req);
      if (!body.dirPath) {
        sendJson(res, 400, { error: "dirPath is required" });
        return;
      }
      const videos = await scanVideosForRotation(body.dirPath);
      sendJson(res, 200, { videos });
      return;
    }

    if (req.method === "POST" && urlPath === "/rotate/detect") {
      const body = await readJsonBody<{ files?: string[] }>(req);
      const files = Array.isArray(body.files) ? body.files.filter(Boolean) : [];
      if (files.length === 0) {
        sendJson(res, 400, { error: "files array is required" });
        return;
      }
      const analysis = await inspectVideosOrientationBatch(files);
      sendJson(res, 200, analysis);
      return;
    }

    if (req.method === "GET" && urlPath === "/rotate/thumb") {
      const filePath = parsedUrl.searchParams.get("path") || "";
      if (!filePath) {
        sendJson(res, 400, { error: "path is required" });
        return;
      }
      const rawAngle = Number(parsedUrl.searchParams.get("angle") ?? "-90");
      const angle: RotateAngle =
        rawAngle === 90 || rawAngle === -90 || rawAngle === 180 || rawAngle === 0
          ? rawAngle
          : -90;
      const jpeg = await getRotatePreviewThumbJpeg(filePath, angle);
      res.writeHead(200, {
        "Content-Type": "image/jpeg",
        "Content-Length": jpeg.length,
        "Cache-Control": "no-store",
        "Access-Control-Allow-Origin": "*",
      });
      res.end(jpeg);
      return;
    }

    if (req.method === "POST" && urlPath === "/rotate/start") {
      const body = await readJsonBody<{
        files?: string[];
        angle?: RotateAngle;
        mode?: RotateStorageMode;
        customOutputDir?: string;
      }>(req);

      const files = Array.isArray(body.files) ? body.files.filter(Boolean) : [];
      if (files.length === 0) {
        sendJson(res, 400, { error: "files array is required" });
        return;
      }

      const rawAngle = Number(body.angle ?? -90);
      const angle: RotateAngle =
        rawAngle === 90 || rawAngle === -90 || rawAngle === 180 || rawAngle === 0
          ? rawAngle
          : -90;
      const mode: RotateStorageMode =
        body.mode === "replace-same-folder" ? "replace-same-folder" : "second-folder";

      const job: RotateBatchJob = {
        id: randomUUID(),
        status: "queued",
        progress: 0,
        stage: "Preparando arquivos...",
        angle,
        mode,
        outputDir:
          mode === "replace-same-folder"
            ? path.dirname(files[0])
            : body.customOutputDir || path.join(path.dirname(files[0]), "DropCut_Vertical"),
        replacedOriginals: mode === "replace-same-folder",
        total: files.length,
        completed: 0,
        results: [],
        createdAt: Date.now(),
      };
      rotateJobs.set(job.id, job);

      void executeRotateBatchJob(
        job,
        files,
        mode === "second-folder" ? body.customOutputDir : undefined
      );
      sendJson(res, 202, { jobId: job.id });
      return;
    }

    if (req.method === "GET" && urlPath.startsWith("/rotate/status/")) {
      const jobId = urlPath.slice("/rotate/status/".length);
      const job = rotateJobs.get(jobId);
      if (!job) {
        sendJson(res, 404, { error: "Rotate job not found" });
        return;
      }
      sendJson(res, 200, job);
      return;
    }

    if (req.method === "POST" && urlPath === "/stabilize/scan-folder") {
      const body = await readJsonBody<{ dirPath?: string }>(req);
      if (!body.dirPath) {
        sendJson(res, 400, { error: "dirPath is required" });
        return;
      }
      const videos = await scanVideosForRotation(body.dirPath);
      sendJson(res, 200, { videos });
      return;
    }

    if (req.method === "POST" && urlPath === "/stabilize/inspect") {
      const body = await readJsonBody<{ files?: string[] }>(req);
      const files = Array.isArray(body.files) ? body.files.filter(Boolean) : [];
      if (files.length === 0) {
        sendJson(res, 400, { error: "files array is required" });
        return;
      }
      const inspection = await inspectStabilizeBatch(files);
      sendJson(res, 200, inspection);
      return;
    }

    if (req.method === "POST" && urlPath === "/stabilize/start") {
      const body = await readJsonBody<{
        files?: string[];
        profile?: StabilizeProfile;
        engineMode?: StabilizeEngineMode;
        mode?: StabilizeStorageMode;
        customOutputDir?: string;
      }>(req);

      const files = Array.isArray(body.files) ? body.files.filter(Boolean) : [];
      if (files.length === 0) {
        sendJson(res, 400, { error: "files array is required" });
        return;
      }
      const profile: StabilizeProfile =
        body.profile === "steady" || body.profile === "locked" ? body.profile : "handheld";
      const engineMode: StabilizeEngineMode =
        body.engineMode === "gyroflow" || body.engineMode === "vidstab" ? body.engineMode : "auto";
      const mode: StabilizeStorageMode =
        body.mode === "replace-same-folder" ? "replace-same-folder" : "second-folder";

      const job: StabilizeBatchJob = {
        id: randomUUID(),
        status: "queued",
        progress: 0,
        stage: "Preparando estabilização...",
        profile,
        engineMode,
        mode,
        outputDir:
          mode === "replace-same-folder"
            ? path.dirname(files[0])
            : body.customOutputDir || path.join(path.dirname(files[0]), "DropCut_Stabilized"),
        replacedOriginals: mode === "replace-same-folder",
        total: files.length,
        completed: 0,
        results: [],
        createdAt: Date.now(),
      };
      stabilizeJobs.set(job.id, job);

      void executeStabilizeBatchJob(
        job,
        files,
        mode === "second-folder" ? body.customOutputDir : undefined
      );
      sendJson(res, 202, { jobId: job.id });
      return;
    }

    if (req.method === "GET" && urlPath.startsWith("/stabilize/status/")) {
      const jobId = urlPath.slice("/stabilize/status/".length);
      const job = stabilizeJobs.get(jobId);
      if (!job) {
        sendJson(res, 404, { error: "Stabilize job not found" });
        return;
      }
      sendJson(res, 200, job);
      return;
    }

    if (req.method === "POST" && urlPath === "/auto-edit/start") {
      const body = await readJsonBody<{
        clips?: AutoEditClipInput[];
        sequenceWidth?: number;
        sequenceHeight?: number;
        autoRotate?: boolean;
        autoSfx?: boolean;
        editMode?: AutoEditMode;
        beatMarkersSeconds?: number[];
        gapSeconds?: number;
        gapMode?: "auto" | "fixed";
      }>(req);

      const clips = Array.isArray(body.clips) ? body.clips.filter((c) => c?.mediaPath) : [];
      if (clips.length === 0) {
        sendJson(res, 400, { error: "clips array is required" });
        return;
      }

      const gapMode: "auto" | "fixed" = body.gapMode === "fixed" ? "fixed" : "auto";
      const editMode: AutoEditMode = body.editMode === "complete" ? "complete" : "highlights";
      const abortController = new AbortController();
      const job: AutoEditJob = {
        id: randomUUID(),
        status: "queued",
        progress: 0,
        stage: "Preparando Auto Edit IA...",
        rotatedCount: 0,
        editMode,
        discardedTakesCount: 0,
        filteredBadSeconds: 0,
        cuts: [],
        sfxCues: [],
        totalDurationSeconds: 0,
        gapSeconds: typeof body.gapSeconds === "number" ? body.gapSeconds : 0.28,
        gapMode,
        abortController,
        createdAt: Date.now(),
      };
      autoEditJobs.set(job.id, job);

      void executeAutoEditJob(job, {
        clips,
        sequenceWidth: Number(body.sequenceWidth) || 1920,
        sequenceHeight: Number(body.sequenceHeight) || 1080,
        autoRotate: body.autoRotate !== false,
        autoSfx: body.autoSfx !== false,
        editMode,
        beatMarkersSeconds: Array.isArray(body.beatMarkersSeconds)
          ? body.beatMarkersSeconds
          : undefined,
        gapSeconds: body.gapSeconds,
        gapMode,
        signal: abortController.signal,
      });
      sendJson(res, 202, { jobId: job.id });
      return;
    }

    if (req.method === "POST" && urlPath === "/auto-edit/cleanup-originals") {
      const body = await readJsonBody<{ paths?: string[] }>(req);
      const uniquePaths = Array.from(
        new Set((body.paths || []).map((p) => String(p || "").trim()).filter(Boolean))
      );
      let removedCount = 0;
      let xmlRemovedCount = 0;

      for (const filePath of uniquePaths) {
        if (!/\.(mp4|mov|m4v|mts|m2ts|avi|mkv|mxf|webm)$/i.test(filePath)) continue;
        try {
          await access(filePath);
          const resTrash = await trashVideoWithCompanionXml(filePath, false);
          if (resTrash.videoRemoved) {
            removedCount += 1;
            xmlRemovedCount += resTrash.xmlRemovedCount;
          }
        } catch {
          // file already moved/missing
        }
      }
      sendJson(res, 200, { ok: true, removedCount, xmlRemovedCount });
      return;
    }

    if (req.method === "GET" && urlPath === "/auto-edit/thumb") {
      const filePath = parsedUrl.searchParams.get("path") || "";
      const timeSec = Number(parsedUrl.searchParams.get("t") ?? "0") || 0;
      if (!filePath) {
        sendJson(res, 400, { error: "path is required" });
        return;
      }
      const jpeg = await getAutoEditThumbJpeg(filePath, timeSec);
      res.writeHead(200, {
        "Content-Type": "image/jpeg",
        "Content-Length": jpeg.length,
        "Cache-Control": "no-store",
        "Access-Control-Allow-Origin": "*",
      });
      res.end(jpeg);
      return;
    }

    if (req.method === "POST" && urlPath === "/auto-edit/fix-rotation") {
      const body = await readJsonBody<{ sourcePath?: string; angle?: RotateAngle }>(req);
      if (!body.sourcePath) {
        sendJson(res, 400, { error: "sourcePath is required" });
        return;
      }
      const rawAngle = Number(body.angle ?? 0);
      const angle: RotateAngle =
        rawAngle === -90 || rawAngle === 90 || rawAngle === 180 || rawAngle === 0
          ? rawAngle
          : 0;
      const result = await overrideAutoEditClipRotation({
        sourcePath: body.sourcePath,
        angle,
      });
      sendJson(res, 200, result);
      return;
    }

    if (req.method === "POST" && urlPath.startsWith("/auto-edit/cancel/")) {
      const jobId = decodeURIComponent(urlPath.slice("/auto-edit/cancel/".length));
      const job = autoEditJobs.get(jobId);
      if (!job) {
        sendJson(res, 404, { error: "Auto Edit job not found" });
        return;
      }
      if (job.status === "queued" || job.status === "processing") {
        job.status = "cancelled";
        job.stage = "Parando decupagem com IA...";
        job.abortController?.abort();
      }
      sendJson(res, 200, { ok: true, id: job.id, status: job.status });
      return;
    }

    if (req.method === "GET" && urlPath.startsWith("/auto-edit/status/")) {
      const jobId = urlPath.slice("/auto-edit/status/".length);
      const job = autoEditJobs.get(jobId);
      if (!job) {
        sendJson(res, 404, { error: "Auto Edit job not found" });
        return;
      }
      const { abortController: _ac, ...safeJob } = job;
      sendJson(res, 200, safeJob);
      return;
    }

    if (req.method === "GET" && urlPath === "/downloads/list") {
      const customDir = parsedUrl.searchParams.get("customDir") || undefined;
      const projectName = parsedUrl.searchParams.get("projectName") || undefined;
      const includeAllProjects = parsedUrl.searchParams.get("allProjects") === "1";
      const result = await listDownloadedMedia(customDir, { projectName, includeAllProjects });
      sendJson(res, 200, result);
      return;
    }

    if (req.method === "POST" && urlPath === "/downloads/inspect") {
      const body = await readJsonBody<{ url?: string }>(req);
      if (!body.url || !body.url.trim()) {
        sendJson(res, 400, { error: "url is required" });
        return;
      }
      const preview = await inspectDownloadUrl(body.url.trim());
      sendJson(res, 200, preview);
      return;
    }

    if (req.method === "POST" && urlPath === "/downloads/start") {
      const body = await readJsonBody<{
        url?: string;
        format?: DownloadFormat;
        platformHint?: DownloadPlatform;
        titleHint?: string;
        outputDir?: string;
        projectName?: string;
      }>(req);
      if (!body.url || !body.url.trim()) {
        sendJson(res, 400, { error: "url is required" });
        return;
      }
      const format: DownloadFormat = body.format || "audio-wav";
      const platform = body.platformHint || detectPlatform(body.url.trim());
      const dlJob: DownloadJob = {
        id: randomUUID(),
        url: body.url.trim(),
        platform,
        format,
        status: "queued",
        progress: 2,
        stage: "Na fila...",
        createdAt: Date.now(),
      };
      downloadJobs.set(dlJob.id, dlJob);
      void executeDownloadJob(dlJob, {
        url: body.url.trim(),
        format,
        platformHint: platform,
        titleHint: body.titleHint,
        outputDir: body.outputDir,
        projectName: body.projectName,
      });
      sendJson(res, 202, { jobId: dlJob.id });
      return;
    }

    if (req.method === "GET" && urlPath.startsWith("/downloads/jobs/")) {
      const jobId = urlPath.slice("/downloads/jobs/".length);
      const dlJob = downloadJobs.get(jobId);
      if (!dlJob) {
        sendJson(res, 404, { error: "Download job not found" });
        return;
      }
      sendJson(res, 200, dlJob);
      return;
    }

    if (req.method === "POST" && urlPath === "/audio/process-fx") {
      const body = await readJsonBody<ProcessAudioFxRequest>(req);
      const allPaths = [...(body.mixPaths ?? []), ...(body.inputPath ? [body.inputPath] : [])];
      if (allPaths.length === 0) {
        sendJson(res, 400, { error: "inputPath or mixPaths is required" });
        return;
      }
      for (const p of allPaths) {
        await access(p);
      }
      const result = await processAudioFx(body);
      sendJson(res, 200, result);
      return;
    }

    if (req.method === "POST" && urlPath === "/audio/best-part") {
      const body = await readJsonBody<{
        inputPath?: string;
        mixPaths?: string[];
        inSeconds?: number;
        outSeconds?: number;
        clipDurationSeconds?: number;
      }>(req);
      const allPaths = [...(body.mixPaths ?? []), ...(body.inputPath ? [body.inputPath] : [])];
      if (allPaths.length === 0) {
        sendJson(res, 400, { error: "inputPath or mixPaths is required" });
        return;
      }
      for (const p of allPaths) {
        await access(p);
      }
      const analysis = await findBestMusicParts(body);
      sendJson(res, 200, analysis);
      return;
    }

    if (req.method === "POST" && urlPath === "/multicam/sync") {
      const body = await readJsonBody<{
        referenceTrackIndex?: number;
        clips?: MulticamClipInput[];
        sequentialReferenceFromDisk?: boolean;
      }>(req);
      const clips = body.clips ?? [];
      if (clips.length < 2) {
        sendJson(res, 400, { error: "Pelo menos 2 clipes são necessários para sincronizar." });
        return;
      }
      for (const clip of clips) {
        await access(clip.mediaPath);
      }
      const syncResult = await syncMulticamClips({
        referenceTrackIndex: Number(body.referenceTrackIndex ?? 0),
        clips,
        sequentialReferenceFromDisk: Boolean(body.sequentialReferenceFromDisk),
      });
      sendJson(res, 200, syncResult);
      return;
    }

    if (req.method === "POST" && urlPath === "/multicam/scan-xml-cameras") {
      const body = await readJsonBody<{ dirPath?: string }>(req);
      if (!body.dirPath) {
        sendJson(res, 400, { error: "Informe dirPath da pasta com os arquivos." });
        return;
      }
      const grouped = await scanFolderAndGroupCamerasByXml(body.dirPath);
      sendJson(res, 200, { ok: true, ...grouped });
      return;
    }

    if (req.method === "POST" && urlPath === "/multicam/start") {
      const body = await readJsonBody<{
        referenceTrackIndex?: number;
        clips?: MulticamClipInput[];
        sequentialReferenceFromDisk?: boolean;
        useXmlTimeFallback?: boolean;
      }>(req);
      const clips = body.clips ?? [];
      if (clips.length < 2) {
        sendJson(res, 400, { error: "Pelo menos 2 clipes são necessários para sincronizar." });
        return;
      }
      for (const clip of clips) {
        await access(clip.mediaPath);
      }

      const job: MulticamJob = {
        id: randomUUID(),
        status: "processing",
        progress: 1,
        stage: `Iniciando análise de ${clips.length} arquivo(s)...`,
        decodedClipIds: [],
        alignedClipIds: [],
        abortController: new AbortController(),
        createdAt: Date.now(),
      };
      multicamJobs.set(job.id, job);

      void syncMulticamClips({
        referenceTrackIndex: Number(body.referenceTrackIndex ?? 0),
        clips,
        sequentialReferenceFromDisk: Boolean(body.sequentialReferenceFromDisk),
        useXmlTimeFallback: Boolean(body.useXmlTimeFallback),
        signal: job.abortController.signal,
        onProgress: (info) => {
          if (job.status === "cancelled") return;
          job.progress = info.progress;
          job.stage = info.stage;
          job.activeClipId = info.activeClipId;
          job.decodedClipIds = info.decodedClipIds;
          job.alignedClipIds = info.alignedClipIds;
        },
      })
        .then((syncResult) => {
          if (job.status === "cancelled") return;
          job.status = "done";
          job.progress = 100;
          job.stage = "Sincronização concluída!";
          job.activeClipId = undefined;
          job.result = syncResult;
        })
        .catch((err) => {
          if (job.status === "cancelled" || job.abortController.signal.aborted) {
            job.status = "cancelled";
            job.stage = "Sincronização interrompida pelo usuário.";
            return;
          }
          job.status = "error";
          job.error = err instanceof Error ? err.message : String(err);
          job.stage = "Erro na sincronização Multicam";
        });

      sendJson(res, 200, { jobId: job.id, status: job.status });
      return;
    }

    if (req.method === "GET" && urlPath.startsWith("/multicam/status/")) {
      const jobId = decodeURIComponent(urlPath.slice("/multicam/status/".length));
      const job = multicamJobs.get(jobId);
      if (!job) {
        sendJson(res, 404, { error: "Job Multicam não encontrado." });
        return;
      }
      sendJson(res, 200, {
        id: job.id,
        status: job.status,
        progress: job.progress,
        stage: job.stage,
        activeClipId: job.activeClipId,
        decodedClipIds: job.decodedClipIds,
        alignedClipIds: job.alignedClipIds,
        result: job.result,
        error: job.error,
      });
      return;
    }

    if (req.method === "POST" && urlPath.startsWith("/multicam/cancel/")) {
      const jobId = decodeURIComponent(urlPath.slice("/multicam/cancel/".length));
      const job = multicamJobs.get(jobId);
      if (!job) {
        sendJson(res, 404, { error: "Job Multicam não encontrado." });
        return;
      }
      if (job.status === "processing") {
        job.status = "cancelled";
        job.stage = "Parando sincronização...";
        job.abortController.abort();
      }
      sendJson(res, 200, { ok: true, id: job.id, status: job.status });
      return;
    }

    if (req.method === "POST" && urlPath === "/multicam/resolve-prproj-angles") {
      const body = await readJsonBody<ResolvePrprojMulticamRequest>(req);
      if (!body.prprojPath || !Array.isArray(body.cuts) || body.cuts.length === 0) {
        sendJson(res, 400, { error: "Informe prprojPath e a lista de cortes." });
        return;
      }
      const result = await resolvePrprojMulticamAngles(body);
      sendJson(res, 200, result);
      return;
    }

    if (req.method === "GET" && urlPath === "/api/v1/speed-studio/status") {
      const hardwareEncoder = await detectHardwareH264Encoder().catch(() => null);
      sendJson(res, 200, {
        ok: true,
        module: "DropCut Speed Studio",
        version: "1.0.0",
        ffmpegVersion: "6.1.1",
        hardwareEncoder,
        capabilities: {
          setpts: true,
          rubberband: true,
          atempo: true,
          minterpolate: true,
          tblend: true,
          reverse: true,
          codecs: ["h264-high", "h264-fast", "prores-422"],
        },
        activeJobs: Array.from(speedStudioJobs.values()).filter((j) => j.status === "processing").length,
      });
      return;
    }

    if (req.method === "POST" && urlPath === "/api/v1/speed-studio/preview-frames") {
      const body = await readJsonBody<{
        mediaPath?: string;
        inSeconds?: number;
        outSeconds?: number;
        maxFrames?: number;
      }>(req);
      if (!body.mediaPath) {
        sendJson(res, 400, { error: "Informe mediaPath para gerar prévia rápida." });
        return;
      }
      const resPreview = await extractSpeedStudioPreviewFrames({
        mediaPath: body.mediaPath,
        inSeconds: Number(body.inSeconds ?? 0),
        outSeconds: Number(body.outSeconds ?? 0),
        maxFrames: Number(body.maxFrames ?? 28),
      });
      sendJson(res, 200, resPreview);
      return;
    }

    if (req.method === "GET" && urlPath === "/api/v1/speed-studio/presets") {
      const custom = await loadCustomSpeedPresets();
      sendJson(res, 200, { builtinMeta: ENGINE_DEFAULT_PRESETS_META, custom });
      return;
    }

    if (req.method === "POST" && urlPath === "/api/v1/speed-studio/presets") {
      const body = await readJsonBody<{ action?: "save" | "delete"; preset?: SpeedPreset; id?: string }>(req);
      if (body.action === "delete" && body.id) {
        const custom = await deleteCustomSpeedPreset(body.id);
        sendJson(res, 200, { ok: true, custom });
        return;
      }
      if (!body.preset || !body.preset.name || !body.preset.curve) {
        sendJson(res, 400, { error: "Informe preset válido para salvar." });
        return;
      }
      const custom = await saveCustomSpeedPreset(body.preset);
      sendJson(res, 200, { ok: true, custom });
      return;
    }

    if (req.method === "POST" && urlPath === "/api/v1/speed-studio/render") {
      const body = await readJsonBody<{
        clips?: SpeedStudioClipInput[];
        curve?: SpeedCurveSpec;
        options?: SpeedStudioRenderOptions;
      }>(req);

      const clips = body.clips ?? [];
      if (clips.length === 0) {
        sendJson(res, 400, { error: "Informe pelo menos 1 clipe válido para o Speed Studio." });
        return;
      }
      if (!body.curve || !Array.isArray(body.curve.points) || body.curve.points.length < 2) {
        sendJson(res, 400, { error: "Curva de velocidade inválida." });
        return;
      }

      const options: SpeedStudioRenderOptions = {
        method: body.options?.method || "render",
        interpolation: body.options?.interpolation || "optical",
        audioMode: body.options?.audioMode || "sync-pitch-keep",
        codec: body.options?.codec || "h264-high",
        targetFps: body.options?.targetFps,
        insertIntoTimeline: body.options?.insertIntoTimeline !== false,
        binName: body.options?.binName || "DropCut Speed Studio",
      };

      const job: SpeedStudioJob = {
        id: randomUUID(),
        status: "queued",
        progress: 0,
        stage: `Iniciando lote com ${clips.length} clipe(s)...`,
        currentClipIndex: 0,
        totalClips: clips.length,
        results: [],
        abortController: new AbortController(),
        createdAt: Date.now(),
      };
      speedStudioJobs.set(job.id, job);

      void executeSpeedStudioBatchJob({ job, clips, curve: body.curve, options });
      sendJson(res, 200, { jobId: job.id, status: job.status });
      return;
    }

    if (
      req.method === "GET" &&
      (urlPath === "/api/v1/speed-studio/progress" || urlPath.startsWith("/api/v1/speed-studio/progress/"))
    ) {
      const jobId =
        urlPath === "/api/v1/speed-studio/progress"
          ? parsedUrl.searchParams.get("jobId") || ""
          : decodeURIComponent(urlPath.slice("/api/v1/speed-studio/progress/".length));
      const job = speedStudioJobs.get(jobId);
      if (!job) {
        sendJson(res, 404, { error: "Job do Speed Studio não encontrado." });
        return;
      }
      sendJson(res, 200, {
        id: job.id,
        status: job.status,
        progress: job.progress,
        stage: job.stage,
        currentClipIndex: job.currentClipIndex,
        totalClips: job.totalClips,
        currentClipName: job.currentClipName,
        results: job.results,
        error: job.error,
      });
      return;
    }

    if (
      req.method === "POST" &&
      (urlPath === "/api/v1/speed-studio/cancel" || urlPath.startsWith("/api/v1/speed-studio/cancel/"))
    ) {
      let jobId =
        urlPath.startsWith("/api/v1/speed-studio/cancel/")
          ? decodeURIComponent(urlPath.slice("/api/v1/speed-studio/cancel/".length))
          : "";
      if (!jobId) {
        const body = await readJsonBody<{ jobId?: string }>(req);
        jobId = body.jobId || "";
      }
      const job = speedStudioJobs.get(jobId);
      if (!job) {
        sendJson(res, 404, { error: "Job do Speed Studio não encontrado." });
        return;
      }
      if (job.status === "queued" || job.status === "processing") {
        job.status = "cancelled";
        job.stage = "Cancelando renderização no FFmpeg...";
        job.abortController.abort();
      }
      sendJson(res, 200, { ok: true, id: job.id, status: job.status });
      return;
    }

    if (req.method === "POST" && urlPath === "/jobs/stems") {
      const body = await readJsonBody<{
        inputPath?: string;
        inSeconds?: number;
        outSeconds?: number;
        mode?: StemMode;
        overlap?: number;
      }>(req);

      if (!body.inputPath) {
        sendJson(res, 400, { error: "inputPath is required" });
        return;
      }

      const mode: StemMode = body.mode === "4stems" ? "4stems" : "2stems";
      const job: StemJob = {
        id: randomUUID(),
        status: "queued",
        progress: 0,
        stage: "Na fila...",
        createdAt: Date.now(),
      };
      jobs.set(job.id, job);

      void processStemJob(job, {
        inputPath: body.inputPath,
        inSeconds: body.inSeconds,
        outSeconds: body.outSeconds,
        mode,
        overlap: body.overlap,
      });

      sendJson(res, 202, { jobId: job.id });
      return;
    }

    if (req.method === "GET" && urlPath.startsWith("/jobs/")) {
      const jobId = urlPath.slice("/jobs/".length);
      const job = jobs.get(jobId);
      if (!job) {
        sendJson(res, 404, { error: "Job not found" });
        return;
      }
      sendJson(res, 200, job);
      return;
    }

    if (req.method === "POST" && urlPath === "/detect-beats") {
      const body = await readJsonBody<{
        inputPath?: string;
        inSeconds?: number;
        outSeconds?: number;
        sensitivity?: number;
        onlyDrops?: boolean;
        subdivision?: BeatGridSubdivision;
        manualBpm?: number;
      }>(req);

      if (!body.inputPath) {
        sendJson(res, 400, { error: "inputPath is required" });
        return;
      }

      await access(body.inputPath);
      const tempDir = path.join(os.tmpdir(), "dropcut-engine", `beats-${randomUUID()}`);
      const wavPath = path.join(tempDir, "beats.wav");
      try {
        await mkdir(tempDir, { recursive: true });
        await extractAudioToWav({
          inputPath: body.inputPath,
          outputWavPath: wavPath,
          inSeconds: body.inSeconds,
          outSeconds: body.outSeconds,
        });
        const decoded = await readWavFile(wavPath);
        const analysis = detectBeats(decoded.channels, decoded.sampleRate, {
          sensitivity: body.sensitivity,
          onlyDrops: body.onlyDrops,
          subdivision: body.subdivision,
          manualBpm: body.manualBpm,
        });
        sendJson(res, 200, analysis);
      } finally {
        await rm(tempDir, { recursive: true, force: true }).catch(() => {});
      }
      return;
    }

    sendJson(res, 404, { error: "Not found" });
  } catch (err) {
    sendJson(res, 500, {
      error: err instanceof Error ? err.message : String(err),
    });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`[DropCut Engine] Offline server listening at http://${HOST}:${PORT}`);
  void stemPlayer.warmup().catch(() => {});
  void ensureBuiltinSfxPack().catch(() => {});
  void ensureBuiltinLuts().catch(() => {});
});
