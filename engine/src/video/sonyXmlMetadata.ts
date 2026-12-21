import { execFile, spawn } from "node:child_process";
import { access, readdir, readFile, rm, stat } from "node:fs/promises";
import path from "node:path";
import { getFfmpegBinary } from "../audio/ffmpeg.js";

const VIDEO_EXTS = new Set([".mp4", ".mov", ".m4v", ".mts", ".m2ts", ".avi", ".mkv", ".mxf"]);

// Sony models that record real gyroscope + accelerometer IMU samples inside MP4 rtmd
const SONY_GYRO_MODELS = new Set([
  "ILCE-7SM3",
  "ILME-FX3",
  "ILME-FX30",
  "ILME-FX6",
  "ILME-FX9",
  "ILCE-7M4",
  "ILCE-7C",
  "ILCE-7CM2",
  "ILCE-7CR",
  "ILCE-1",
  "ILCE-9M3",
  "ZV-E1",
  "ZV-E10",
  "ZV-E10M2",
  "ZV-1",
  "ZV-1M2",
  "DSC-RX0M2",
]);

export interface SonyXmlMetadata {
  xmlPath: string;
  manufacturer: string;
  modelName: string;
  serialNo: string;
  cameraLabel: string;
  cameraGroupKey: string;
  umidRef: string;
  durationFrames: number;
  tcStartFrames: number;
  tcStartText: string;
  tcFps: number;
  creationDateIso: string;
  creationMs: number;
  videoCodec: string;
  width: number;
  height: number;
  captureFps: number;
  formatFps: number;
  isSlowMotion: boolean;
  audioChannels: number;
  captureGammaEquation: string;
  gammaProfileLabel: string;
  recommendedLutId: string;
}

export interface ClipGyroInspection {
  filePath: string;
  fileName: string;
  xml: SonyXmlMetadata | null;
  hasXml: boolean;
  hasRtmdStream: boolean;
  hasGyroTelemetry: boolean;
  recommendedMethod: "gyroflow" | "vidstab";
  cameraLabel: string;
  fpsText: string;
  statusBadge: string;
  summary: string;
}

export interface XmlCameraGroup {
  cameraIndex: number;
  cameraKey: string;
  label: string;
  modelName: string;
  count: number;
  files: string[];
}

export async function findCompanionXmlPaths(videoPath: string): Promise<string[]> {
  const parsed = path.parse(videoPath);
  const candidates = [
    path.join(parsed.dir, `${parsed.name}M01.XML`),
    path.join(parsed.dir, `${parsed.name}M01.xml`),
    path.join(parsed.dir, `${parsed.name}.XML`),
    path.join(parsed.dir, `${parsed.name}.xml`),
  ];
  const existing: string[] = [];
  for (const c of candidates) {
    try {
      await access(c);
      if (!existing.some((x) => x.toLowerCase() === c.toLowerCase())) {
        existing.push(c);
      }
    } catch {
      // ignore missing companion XML
    }
  }
  return existing;
}

function parseXmlAttr(tag: string, attrName: string): string {
  const m = new RegExp(`\\b${attrName}\\s*=\\s*"([^"]*)"`, "i").exec(tag);
  return m?.[1]?.trim() ?? "";
}

function parseFpsNumber(raw: string): number {
  const m = /([0-9]+(?:\.[0-9]+)?)/.exec(raw || "");
  return m ? Number(m[1]) : 0;
}

function formatSonyTcDigits(rawVal: string): string {
  const digits = (rawVal || "").replace(/\D/g, "").padStart(8, "0");
  // Sony LtcChangeTable stores SS:MM:HH:FF reversed or FF:SS:MM:HH — preserve readable pair layout
  if (digits.length === 8) {
    return `${digits.slice(6, 8)}:${digits.slice(4, 6)}:${digits.slice(2, 4)}:${digits.slice(0, 2)}`;
  }
  return rawVal || "";
}

function mapSonyGammaEquation(rawGamma: string, modelName: string): {
  label: string;
  lutId: string;
} {
  const g = (rawGamma || "").trim().toLowerCase();
  if (!g) return { label: "", lutId: "" };
  if (g.includes("slog3") || g.includes("s-log3") || g === "user9") {
    return {
      label: modelName ? `Sony S-Log3 (${modelName} • ${rawGamma})` : `Sony S-Log3 (${rawGamma})`,
      lutId: "sony_slog3_rec709",
    };
  }
  if (g.includes("slog2") || g.includes("s-log2") || g === "user7") {
    return {
      label: modelName ? `Sony S-Log2 (${modelName} • ${rawGamma})` : `Sony S-Log2 (${rawGamma})`,
      lutId: "sony_slog2_rec709",
    };
  }
  if (g.includes("hlg") || g.includes("bt2100")) {
    return {
      label: modelName ? `Sony HLG (${modelName})` : "Sony HLG",
      lutId: "sony_hlg_rec709",
    };
  }
  if (g.includes("cine") || g === "user8" || g === "user6") {
    return {
      label: modelName ? `Sony Cine / Log (${modelName} • ${rawGamma})` : `Sony Cine (${rawGamma})`,
      lutId: "sony_slog2_rec709",
    };
  }
  if (g.includes("rec709") || g.includes("itu709") || g.includes("standard")) {
    return { label: "Sony Rec.709 (Normal)", lutId: "normal_rec709_clean" };
  }
  return { label: `Sony Profile (${rawGamma})`, lutId: "" };
}

function friendlySonyModelLabel(manufacturer: string, modelName: string): string {
  const map: Record<string, string> = {
    "ILCE-7M3": "Sony A7 III",
    "ILCE-7M4": "Sony A7 IV",
    "ILCE-7SM3": "Sony A7S III",
    "ILME-FX3": "Sony FX3",
    "ILME-FX30": "Sony FX30",
    "ILME-FX6": "Sony FX6",
    "ILCE-7C": "Sony A7C",
    "ILCE-7CM2": "Sony A7C II",
    "ZV-E1": "Sony ZV-E1",
    "ZV-E10": "Sony ZV-E10",
  };
  if (map[modelName]) return `${map[modelName]} (${modelName})`;
  if (manufacturer && modelName) return `${manufacturer} ${modelName}`;
  return modelName || manufacturer || "Câmera Desconhecida";
}

export async function readSonyXmlMetadata(videoPath: string): Promise<SonyXmlMetadata | null> {
  const paths = await findCompanionXmlPaths(videoPath);
  if (paths.length === 0) return null;

  for (const xmlPath of paths) {
    try {
      const xml = await readFile(xmlPath, "utf-8");
      if (!xml.includes("NonRealTimeMeta") && !xml.includes("Device") && !xml.includes("VideoFormat")) {
        continue;
      }

      const targetTag = /<TargetMaterial[^>]*>/i.exec(xml)?.[0] || "";
      const umidRef = parseXmlAttr(targetTag, "umidRef");

      const durTag = /<Duration[^>]*>/i.exec(xml)?.[0] || "";
      const durationFrames = Number(parseXmlAttr(durTag, "value") || "0");

      const ltcTableTag = /<LtcChangeTable[^>]*>/i.exec(xml)?.[0] || "";
      const tcFps = Number(parseXmlAttr(ltcTableTag, "tcFps") || "24");
      const firstLtc = /<LtcChange[^>]*>/i.exec(xml)?.[0] || "";
      const tcRawVal = parseXmlAttr(firstLtc, "value");
      const tcStartFrames = Number(parseXmlAttr(firstLtc, "frameCount") || "0");
      const tcStartText = formatSonyTcDigits(tcRawVal);

      const creationTag = /<CreationDate[^>]*>/i.exec(xml)?.[0] || "";
      const creationDateIso = parseXmlAttr(creationTag, "value");
      const creationMs = creationDateIso ? Date.parse(creationDateIso) || 0 : 0;

      const vfTag = /<VideoFrame[^>]*>/i.exec(xml)?.[0] || "";
      const videoCodec = parseXmlAttr(vfTag, "videoCodec");
      const captureFps = parseFpsNumber(parseXmlAttr(vfTag, "captureFps"));
      const formatFps = parseFpsNumber(parseXmlAttr(vfTag, "formatFps"));

      const vlTag = /<VideoLayout[^>]*>/i.exec(xml)?.[0] || "";
      const width = Number(parseXmlAttr(vlTag, "pixel") || "0");
      const height = Number(parseXmlAttr(vlTag, "numOfVerticalLine") || "0");

      const audioTag = /<AudioFormat[^>]*>/i.exec(xml)?.[0] || "";
      const audioChannels = Number(parseXmlAttr(audioTag, "numOfChannel") || "0");

      const devTag = /<Device[^>]*>/i.exec(xml)?.[0] || "";
      const manufacturer = parseXmlAttr(devTag, "manufacturer");
      const modelName = parseXmlAttr(devTag, "modelName").toUpperCase();
      const serialNo = parseXmlAttr(devTag, "serialNo");

      // Sony stores CaptureGammaEquation as <Item name="CaptureGammaEquation" value="user9"/> OR tag body
      let captureGammaEquation = "";
      const itemGammaMatch = /<Item[^>]*name\s*=\s*"CaptureGammaEquation"[^>]*>/i.exec(xml)?.[0];
      if (itemGammaMatch) {
        captureGammaEquation = parseXmlAttr(itemGammaMatch, "value");
      } else {
        const bodyMatch = /<CaptureGammaEquation[^>]*>([^<]+)<\/CaptureGammaEquation>/i.exec(xml);
        if (bodyMatch?.[1]) captureGammaEquation = bodyMatch[1].trim();
      }

      const mappedGamma = mapSonyGammaEquation(captureGammaEquation, modelName);
      const isSlowMotion = captureFps > 0 && formatFps > 0 && captureFps > formatFps * 1.35;
      const serialSuffix = serialNo && serialNo !== "4294967295" ? ` #${serialNo.slice(-4)}` : "";
      const cameraGroupKey = `${modelName || "GENERIC"}${serialSuffix}`;

      return {
        xmlPath,
        manufacturer,
        modelName,
        serialNo,
        cameraLabel: friendlySonyModelLabel(manufacturer, modelName) + serialSuffix,
        cameraGroupKey,
        umidRef,
        durationFrames,
        tcStartFrames,
        tcStartText,
        tcFps,
        creationDateIso,
        creationMs,
        videoCodec,
        width,
        height,
        captureFps,
        formatFps,
        isSlowMotion,
        audioChannels,
        captureGammaEquation,
        gammaProfileLabel: mappedGamma.label,
        recommendedLutId: mappedGamma.lutId,
      };
    } catch {
      // try next companion XML
    }
  }
  return null;
}

/**
 * Inspects both Sony sidecar XML and internal MP4 rtmd stream (detecting whether real gyro IMU
 * samples 0xe437/0xe438 exist, vs optical-only bodies like ILCE-7M3 / A7 III).
 */
export async function inspectClipGyroCapability(filePath: string): Promise<ClipGyroInspection> {
  const xml = await readSonyXmlMetadata(filePath);
  const ffmpeg = getFfmpegBinary();

  let hasRtmdStream = false;
  let hasGyroTelemetry = false;

  const stderr = await new Promise<string>((resolve) => {
    const proc = spawn(ffmpeg, ["-hide_banner", "-i", filePath], { windowsHide: true });
    let err = "";
    proc.stderr.on("data", (d: Buffer) => {
      err += d.toString("utf-8");
    });
    proc.on("close", () => resolve(err));
    proc.on("error", () => resolve(err));
  });

  hasRtmdStream = /rtmd|timed metadata/i.test(stderr);

  if (hasRtmdStream) {
    // Fast probe: read 0.08s of data stream 0:d:0 into stdout to detect 0xe437/0xe438 gyro IMU tags
    const rtmdBuf = await new Promise<Buffer>((resolve) => {
      const proc = spawn(
        ffmpeg,
        ["-hide_banner", "-loglevel", "error", "-i", filePath, "-t", "0.08", "-map", "0:d:0", "-f", "data", "-"],
        { windowsHide: true }
      );
      const chunks: Buffer[] = [];
      let total = 0;
      proc.stdout.on("data", (d: Buffer) => {
        if (total < 65536) {
          chunks.push(d);
          total += d.length;
        }
      });
      proc.on("close", () => resolve(Buffer.concat(chunks)));
      proc.on("error", () => resolve(Buffer.alloc(0)));
    });
    const hex = rtmdBuf.toString("hex");
    hasGyroTelemetry = hex.includes("e437") || hex.includes("e438");
  } else if (xml && SONY_GYRO_MODELS.has(xml.modelName)) {
    // Known gyro Sony body without rtmd flag in stderr fallback
    hasGyroTelemetry = true;
  }

  const fpsVal = xml?.formatFps || xml?.captureFps || 0;
  const fpsText = fpsVal > 0 ? `${fpsVal.toFixed(2).replace(/\.00$/, "")}fps` : "";
  const camLabel = xml?.cameraLabel || (hasGyroTelemetry ? "Câmera c/ Giroscópio" : "Câmera Padrão");
  const recommendedMethod: "gyroflow" | "vidstab" = hasGyroTelemetry ? "gyroflow" : "vidstab";

  const statusBadge = hasGyroTelemetry
    ? "Giroscópio + XML"
    : xml
      ? `Óptico 2-Pass (${xml.modelName || "XML"})`
      : "Óptico 2-Pass";

  const summary = hasGyroTelemetry
    ? `${camLabel} • Giroscópio detectado no MP4+XML (pronto para estabilização de sensor!).`
    : xml
      ? `${camLabel} • XML lido (${fpsText || "FPS auto"}), sem trilha de giroscópio no sensor — usando estabilização óptica 2-Pass.`
      : "Estabilização óptica 2-Pass (vidstab) compatível com qualquer câmera.";

  return {
    filePath,
    fileName: path.basename(filePath),
    xml,
    hasXml: Boolean(xml),
    hasRtmdStream,
    hasGyroTelemetry,
    recommendedMethod,
    cameraLabel: camLabel,
    fpsText,
    statusBadge,
    summary,
  };
}

export async function scanFolderAndGroupCamerasByXml(dirPath: string): Promise<{
  cameras: XmlCameraGroup[];
  totalVideos: number;
  xmlMatchedCount: number;
}> {
  const videoFiles: string[] = [];

  async function walk(current: string, depth: number): Promise<void> {
    if (depth > 3 || videoFiles.length >= 400) return;
    const entries = await readdir(current, { withFileTypes: true }).catch(() => []);
    for (const ent of entries) {
      if (ent.name.startsWith(".")) continue;
      const full = path.join(current, ent.name);
      if (ent.isDirectory()) {
        // Ignore DropCut output folders
        if (/^(DropCut_|output-stems)/i.test(ent.name)) continue;
        await walk(full, depth + 1);
      } else if (ent.isFile() && VIDEO_EXTS.has(path.extname(ent.name).toLowerCase())) {
        videoFiles.push(full);
      }
    }
  }

  await walk(dirPath, 0);

  const grouped = new Map<
    string,
    { label: string; modelName: string; items: Array<{ filePath: string; sortKey: number; name: string }> }
  >();
  let xmlMatchedCount = 0;

  for (const vf of videoFiles) {
    const xml = await readSonyXmlMetadata(vf);
    let key = "OUTRAS_CAMERAS";
    let label = "Outras Câmeras / Sem XML";
    let modelName = "";
    let sortKey = 0;

    if (xml) {
      xmlMatchedCount += 1;
      key = xml.cameraGroupKey;
      label = xml.cameraLabel;
      modelName = xml.modelName;
      sortKey = xml.creationMs || (await stat(vf).then((s) => s.mtimeMs).catch(() => 0));
    } else {
      sortKey = await stat(vf).then((s) => s.mtimeMs).catch(() => 0);
    }

    let bucket = grouped.get(key);
    if (!bucket) {
      bucket = { label, modelName, items: [] };
      grouped.set(key, bucket);
    }
    bucket.items.push({ filePath: vf, sortKey, name: path.basename(vf) });
  }

  const cameras: XmlCameraGroup[] = [];
  let idx = 1;
  for (const [key, bucket] of grouped.entries()) {
    bucket.items.sort((a, b) => (a.sortKey !== b.sortKey ? a.sortKey - b.sortKey : a.name.localeCompare(b.name)));
    cameras.push({
      cameraIndex: idx++,
      cameraKey: key,
      label: bucket.label,
      modelName: bucket.modelName,
      count: bucket.items.length,
      files: bucket.items.map((x) => x.filePath),
    });
  }

  return { cameras, totalVideos: videoFiles.length, xmlMatchedCount };
}

export async function moveFileToSystemTrash(filePath: string): Promise<boolean> {
  return new Promise((resolve) => {
    if (process.platform === "win32") {
      const escaped = filePath.replace(/'/g, "''");
      const psCmd = `Add-Type -AssemblyName Microsoft.VisualBasic; [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile('${escaped}', 'OnlyErrorDialogs', 'SendToRecycleBin')`;
      execFile("powershell.exe", ["-NoProfile", "-Command", psCmd], { windowsHide: true }, (err) => resolve(!err));
    } else if (process.platform === "darwin") {
      const escaped = filePath.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
      execFile("osascript", ["-e", `tell application "Finder" to delete POSIX file "${escaped}"`], (err) => resolve(!err));
    } else {
      rm(filePath, { force: true }).then(() => resolve(true)).catch(() => resolve(false));
    }
  });
}

/**
 * Deletes/trashes a video file AND its companion Sony M01.XML / .XML sidecar so no orphaned XML remains.
 */
export async function trashVideoWithCompanionXml(videoPath: string, permanent = false): Promise<{
  videoRemoved: boolean;
  xmlRemovedCount: number;
}> {
  const xmls = await findCompanionXmlPaths(videoPath);
  const removeFn = async (target: string): Promise<boolean> => {
    if (permanent) {
      return rm(target, { force: true }).then(() => true).catch(() => false);
    }
    return moveFileToSystemTrash(target);
  };

  const videoRemoved = await removeFn(videoPath);
  let xmlRemovedCount = 0;
  if (videoRemoved) {
    for (const xp of xmls) {
      if (await removeFn(xp)) xmlRemovedCount += 1;
    }
  }
  return { videoRemoved, xmlRemovedCount };
}
