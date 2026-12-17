import { execFileSync, spawn } from "node:child_process";
import { createHash, createHmac } from "node:crypto";
import { createWriteStream, existsSync, readFileSync } from "node:fs";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";

export const CURRENT_PLUGIN_VERSION = "1.2.0";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ENGINE_ROOT = path.resolve(__dirname, "..", "..");
const LOCAL_HMAC_SECRET = "DropCut_RHFilmes_Beta_2026_v2";
const MAX_OFFLINE_GRACE_MS = 2 * 60 * 60 * 1000;

// Used ONLY when betaApiUrl is empty (local development on owner's PC)
const DEV_LOCAL_KEYS = new Map<string, { label: string; owner?: boolean }>([
  ["DCW1-8F3K9A", { label: "Testador Windows 1" }],
  ["DCW2-4P7M2Q", { label: "Testador Windows 2" }],
  ["DCM1-9X2R5T", { label: "Testador Mac 1" }],
  ["DCM2-6L8V3N", { label: "Testador Mac 2" }],
  ["DCM3-7H4Z2W", { label: "Testador Mac 3" }],
  ["DC-OWNER-ROGER", { label: "Roger Henrique (Owner)", owner: true }],
]);

interface BetaConfig {
  betaApiUrl: string;
  trialHours: number;
  strictOnlineOnly?: boolean;
}

interface StoredBetaSession {
  code: string;
  testerName: string;
  testerLabel: string;
  machineId: string;
  activatedAt: number;
  expiresAt: number;
  lastServerCheckAt: number;
  owner?: boolean;
  sig: string;
}

export interface BetaStatusResponse {
  ok: boolean;
  configuredRemote: boolean;
  authenticated: boolean;
  expired: boolean;
  owner: boolean;
  code?: string;
  testerName?: string;
  testerLabel?: string;
  platform: string;
  machineId: string;
  activatedAt?: number;
  expiresAt?: number;
  remainingMs: number;
  error?: string;
}

let cachedHardwareId: string | null = null;
let cachedAuthSnapshot: { status: BetaStatusResponse; checkedAt: number } | null = null;

function getAppSupportDir(): string {
  const base =
    process.platform === "darwin"
      ? path.join(os.homedir(), "Library", "Application Support")
      : process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming") || os.tmpdir();
  return path.join(base, "DropCut");
}

function getSessionFilePath(): string {
  return path.join(getAppSupportDir(), "beta_session.json");
}

function readOsHardwareUuid(): string {
  try {
    if (process.platform === "win32") {
      const out = execFileSync(
        "reg",
        ["query", "HKLM\\SOFTWARE\\Microsoft\\Cryptography", "/v", "MachineGuid"],
        { encoding: "utf8", windowsHide: true, timeout: 3000 }
      );
      const m = /MachineGuid\s+REG_SZ\s+([A-Za-z0-9-]+)/i.exec(out);
      if (m?.[1]) return m[1].trim();
    } else if (process.platform === "darwin") {
      const out = execFileSync(
        "ioreg",
        ["-rd1", "-c", "IOPlatformExpertDevice"],
        { encoding: "utf8", timeout: 3000 }
      );
      const m = /"IOPlatformUUID"\s*=\s*"([A-Za-z0-9-]+)"/i.exec(out);
      if (m?.[1]) return m[1].trim();
    }
  } catch {
    // Fallback to hostname/MAC fingerprint below
  }
  return "";
}

function getMachineId(): string {
  if (cachedHardwareId) return cachedHardwareId;
  const hwUuid = readOsHardwareUuid();
  if (hwUuid) {
    // Stable OS hardware UUID only: toggling Wi-Fi/Ethernet/VPN must never invalidate login
    const raw = `${hwUuid}|${os.platform()}|${os.arch()}`;
    cachedHardwareId = createHash("sha256").update(raw).digest("hex").slice(0, 32);
    return cachedHardwareId;
  }
  const ifaces = os.networkInterfaces();
  const macs: string[] = [];
  for (const list of Object.values(ifaces)) {
    for (const item of list || []) {
      if (!item.internal && item.mac && item.mac !== "00:00:00:00:00:00") {
        macs.push(item.mac);
      }
    }
  }
  macs.sort();
  const raw = `fallback|${os.platform()}|${os.arch()}|${os.hostname()}|${macs[0] || "nomac"}`;
  cachedHardwareId = createHash("sha256").update(raw).digest("hex").slice(0, 32);
  return cachedHardwareId;
}

function signSession(s: Omit<StoredBetaSession, "sig">): string {
  const hwKey = createHash("sha256").update(`${getMachineId()}|${LOCAL_HMAC_SECRET}`).digest("hex");
  return createHmac("sha256", hwKey)
    .update(`${s.code}|${s.machineId}|${s.activatedAt}|${s.expiresAt}|${s.lastServerCheckAt}|${Boolean(s.owner)}`)
    .digest("hex");
}

async function readBetaConfig(): Promise<BetaConfig> {
  const envUrl = (process.env.DROPCUT_BETA_API_URL || "").trim().replace(/\/+$/, "");
  try {
    const raw = await readFile(path.join(ENGINE_ROOT, "beta-config.json"), "utf-8");
    const parsed = JSON.parse(raw) as Partial<BetaConfig>;
    const betaApiUrl = envUrl || String(parsed.betaApiUrl || "").trim().replace(/\/+$/, "");
    return {
      betaApiUrl,
      trialHours: Number(parsed.trialHours || 48),
      strictOnlineOnly: Boolean(parsed.strictOnlineOnly) || Boolean(betaApiUrl),
    };
  } catch {
    return {
      betaApiUrl: envUrl,
      trialHours: 48,
      strictOnlineOnly: Boolean(envUrl),
    };
  }
}

async function readStoredSession(): Promise<StoredBetaSession | null> {
  try {
    const raw = await readFile(getSessionFilePath(), "utf-8");
    const parsed = JSON.parse(raw) as StoredBetaSession;
    const expectedSig = signSession({
      code: parsed.code,
      testerName: parsed.testerName,
      testerLabel: parsed.testerLabel,
      machineId: parsed.machineId,
      activatedAt: parsed.activatedAt,
      expiresAt: parsed.expiresAt,
      lastServerCheckAt: parsed.lastServerCheckAt,
      owner: parsed.owner,
    });
    if (parsed.sig !== expectedSig || parsed.machineId !== getMachineId()) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

async function writeStoredSession(session: Omit<StoredBetaSession, "sig">): Promise<void> {
  await mkdir(getAppSupportDir(), { recursive: true });
  const signed: StoredBetaSession = { ...session, sig: signSession(session) };
  await writeFile(getSessionFilePath(), JSON.stringify(signed, null, 2), "utf-8");
  cachedAuthSnapshot = null;
}

export async function getBetaStatus(): Promise<BetaStatusResponse> {
  const cfg = await readBetaConfig();
  const machineId = getMachineId();
  const stored = await readStoredSession();
  const now = Date.now();

  if (!stored) {
    return {
      ok: true,
      configuredRemote: Boolean(cfg.betaApiUrl),
      authenticated: false,
      expired: false,
      owner: false,
      platform: process.platform,
      machineId,
      remainingMs: 0,
    };
  }

  if (cfg.betaApiUrl) {
    try {
      const resp = await fetch(`${cfg.betaApiUrl}/api/beta/verify`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: stored.code, machineId }),
      });
      const data = (await resp.json()) as {
        valid?: boolean;
        expired?: boolean;
        owner?: boolean;
        testerLabel?: string;
        activatedAt?: number;
        expiresAt?: number;
        remainingMs?: number;
        error?: string;
      };
      if (data.expired || !data.valid) {
        const expAt = Number(data.expiresAt ?? stored.expiresAt);
        await writeStoredSession({
          ...stored,
          expiresAt: Math.min(stored.expiresAt, expAt || now),
          lastServerCheckAt: now,
        });
        const locked: BetaStatusResponse = {
          ok: true,
          configuredRemote: true,
          authenticated: false,
          expired: true,
          owner: false,
          code: stored.code,
          testerName: stored.testerName,
          testerLabel: data.testerLabel || stored.testerLabel,
          platform: process.platform,
          machineId,
          activatedAt: data.activatedAt ?? stored.activatedAt,
          expiresAt: expAt,
          remainingMs: 0,
          error: data.error || "Licença encerrada ou revogada.",
        };
        cachedAuthSnapshot = { status: locked, checkedAt: now };
        return locked;
      }

      const remainingMs = Math.max(0, Number(data.remainingMs ?? Number(data.expiresAt ?? stored.expiresAt) - now));
      await writeStoredSession({
        ...stored,
        testerLabel: data.testerLabel || stored.testerLabel,
        activatedAt: Number(data.activatedAt ?? stored.activatedAt),
        expiresAt: Number(data.expiresAt ?? stored.expiresAt),
        owner: Boolean(data.owner),
        lastServerCheckAt: now,
      });
      const validSt: BetaStatusResponse = {
        ok: true,
        configuredRemote: true,
        authenticated: true,
        expired: false,
        owner: Boolean(data.owner),
        code: stored.code,
        testerName: stored.testerName,
        testerLabel: data.testerLabel || stored.testerLabel,
        platform: process.platform,
        machineId,
        activatedAt: Number(data.activatedAt ?? stored.activatedAt),
        expiresAt: Number(data.expiresAt ?? stored.expiresAt),
        remainingMs,
      };
      cachedAuthSnapshot = { status: validSt, checkedAt: now };
      return validSt;
    } catch {
      // Strict grace limit: if offline for > 2 hours OR clock tampered backwards, require online check
      const offlineTooLong = now - stored.lastServerCheckAt > MAX_OFFLINE_GRACE_MS || now < stored.lastServerCheckAt;
      if (offlineTooLong) {
        return {
          ok: true,
          configuredRemote: true,
          authenticated: false,
          expired: false,
          owner: false,
          code: stored.code,
          testerName: stored.testerName,
          platform: process.platform,
          machineId,
          remainingMs: 0,
          error: "Conecte-se à internet para validar sua licença do DropCut Studio.",
        };
      }
    }
  }

  const remainingMs = stored.owner && !cfg.betaApiUrl ? 365 * 24 * 3600 * 1000 : Math.max(0, stored.expiresAt - now);
  const res: BetaStatusResponse = {
    ok: true,
    configuredRemote: Boolean(cfg.betaApiUrl),
    authenticated: remainingMs > 0,
    expired: !stored.owner && remainingMs <= 0,
    owner: Boolean(stored.owner),
    code: stored.code,
    testerName: stored.testerName,
    testerLabel: stored.testerLabel,
    platform: process.platform,
    machineId,
    activatedAt: stored.activatedAt,
    expiresAt: stored.expiresAt,
    remainingMs,
    error: !stored.owner && remainingMs <= 0 ? "Sua licença do DropCut Studio expirou!" : undefined,
  };
  cachedAuthSnapshot = { status: res, checkedAt: now };
  return res;
}

/**
 * Fast cached check enforced at engine HTTP boundary to prevent bypassing the UXP modal.
 */
export async function ensureBetaAuthorizedFast(): Promise<BetaStatusResponse> {
  if (cachedAuthSnapshot && Date.now() - cachedAuthSnapshot.checkedAt < 60_000) {
    const st = cachedAuthSnapshot.status;
    if (st.authenticated && !st.expired && (st.owner || Date.now() < (st.expiresAt || 0))) {
      return st;
    }
  }
  return getBetaStatus();
}

export async function activateBetaCode(params: {
  code: string;
  testerName?: string;
}): Promise<BetaStatusResponse> {
  const cfg = await readBetaConfig();
  const machineId = getMachineId();
  const code = (params.code || "").trim().toUpperCase();
  const testerName = (params.testerName || "").trim().slice(0, 60);
  const now = Date.now();

  if (!code) {
    throw new Error("Digite sua chave de licença do DropCut Studio.");
  }

  if (cfg.betaApiUrl || cfg.strictOnlineOnly) {
    if (!cfg.betaApiUrl) {
      throw new Error("Servidor de licenças não configurado.");
    }
    const resp = await fetch(`${cfg.betaApiUrl}/api/beta/activate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        code,
        machineId,
        testerName,
        platform: process.platform,
      }),
    });
    const data = (await resp.json()) as {
      ok?: boolean;
      valid?: boolean;
      expired?: boolean;
      owner?: boolean;
      testerLabel?: string;
      activatedAt?: number;
      expiresAt?: number;
      remainingMs?: number;
      error?: string;
    };

    if (!resp.ok || !data.valid) {
      if (data.expired) {
        await writeStoredSession({
          code,
          testerName: testerName || code,
          testerLabel: data.testerLabel || code,
          machineId,
          activatedAt: Number(data.activatedAt || now - 48 * 3600 * 1000),
          expiresAt: Number(data.expiresAt || now),
          lastServerCheckAt: now,
          owner: false,
        });
      }
      return {
        ok: false,
        configuredRemote: true,
        authenticated: false,
        expired: Boolean(data.expired),
        owner: false,
        code,
        testerName,
        testerLabel: data.testerLabel,
        platform: process.platform,
        machineId,
        remainingMs: 0,
        error: data.error || "Chave inválida, expirada ou já vinculada a outro computador.",
      };
    }

    const activatedAt = Number(data.activatedAt || now);
    const expiresAt = Number(data.expiresAt || now + cfg.trialHours * 3600 * 1000);
    await writeStoredSession({
      code,
      testerName: testerName || data.testerLabel || code,
      testerLabel: data.testerLabel || testerName || code,
      machineId,
      activatedAt,
      expiresAt,
      lastServerCheckAt: now,
      owner: Boolean(data.owner),
    });

    const st: BetaStatusResponse = {
      ok: true,
      configuredRemote: true,
      authenticated: true,
      expired: false,
      owner: Boolean(data.owner),
      code,
      testerName: testerName || data.testerLabel || code,
      testerLabel: data.testerLabel || code,
      platform: process.platform,
      machineId,
      activatedAt,
      expiresAt,
      remainingMs: Math.max(0, Number(data.remainingMs ?? expiresAt - now)),
    };
    cachedAuthSnapshot = { status: st, checkedAt: now };
    return st;
  }

  // Local dev mode ONLY when betaApiUrl is not configured
  const spec = DEV_LOCAL_KEYS.get(code);
  if (!spec) {
    return {
      ok: false,
      configuredRemote: false,
      authenticated: false,
      expired: false,
      owner: false,
      platform: process.platform,
      machineId,
      remainingMs: 0,
      error: "Chave de licença inválida.",
    };
  }

  const existing = await readStoredSession();
  const activatedAt = existing && existing.code === code ? existing.activatedAt : now;
  const expiresAt = spec.owner
    ? now + 365 * 24 * 3600 * 1000
    : existing && existing.code === code
      ? existing.expiresAt
      : activatedAt + cfg.trialHours * 3600 * 1000;

  await writeStoredSession({
    code,
    testerName: testerName || spec.label,
    testerLabel: spec.label,
    machineId,
    activatedAt,
    expiresAt,
    lastServerCheckAt: now,
    owner: spec.owner,
  });

  const remainingMs = spec.owner ? 365 * 24 * 3600 * 1000 : Math.max(0, expiresAt - now);
  const st: BetaStatusResponse = {
    ok: remainingMs > 0,
    configuredRemote: false,
    authenticated: remainingMs > 0,
    expired: !spec.owner && remainingMs <= 0,
    owner: Boolean(spec.owner),
    code,
    testerName: testerName || spec.label,
    testerLabel: spec.label,
    platform: process.platform,
    machineId,
    activatedAt,
    expiresAt,
    remainingMs,
    error: !spec.owner && remainingMs <= 0 ? "Sua licença do DropCut Studio expirou!" : undefined,
  };
  cachedAuthSnapshot = { status: st, checkedAt: now };
  return st;
}

export async function submitBetaFeedback(params: {
  category: string;
  rating: number;
  message: string;
  testerName?: string;
  premiereVersion?: string;
}): Promise<{ ok: boolean; remoteSent: boolean; savedLocally: string }> {
  const cfg = await readBetaConfig();
  const stored = await readStoredSession();
  const msg = (params.message || "").trim();
  if (!msg) throw new Error("Escreva seu feedback antes de enviar.");

  const payload = {
    code: stored?.code || "BETA-GUEST",
    testerName: (params.testerName || stored?.testerName || stored?.testerLabel || "Testador").trim(),
    platform: `${process.platform} (${os.arch()})`,
    premiereVersion: params.premiereVersion || "Premiere UXP",
    category: params.category || "Geral",
    rating: Math.max(1, Math.min(5, Number(params.rating || 5))),
    message: msg,
    createdIso: new Date().toISOString(),
  };

  let remoteSent = false;
  if (cfg.betaApiUrl) {
    try {
      const resp = await fetch(`${cfg.betaApiUrl}/api/beta/feedback`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (resp.ok) remoteSent = true;
    } catch {
      // fallback to local log
    }
  }

  const localDir = path.join(os.homedir(), "Documents", "DropCut", "Feedbacks");
  await mkdir(localDir, { recursive: true });
  const localFile = path.join(localDir, `feedback_${Date.now()}.json`);
  await writeFile(localFile, JSON.stringify({ ...payload, remoteSent }, null, 2), "utf-8");

  return { ok: true, remoteSent, savedLocally: localFile };
}

export interface LibraryPrefs {
  customSfxDir?: string;
  customOverlayDir?: string;
  customLutDir?: string;
  offlineSfxReady?: boolean;
  offlineOverlaysReady?: boolean;
  onboardingSeen?: boolean;
}

function getLibraryPrefsPath(): string {
  return path.join(getAppSupportDir(), "library_prefs.json");
}

export function getLibraryPrefsSync(): LibraryPrefs {
  try {
    const p = getLibraryPrefsPath();
    if (!existsSync(p)) return {};
    return JSON.parse(readFileSync(p, "utf-8")) as LibraryPrefs;
  } catch {
    return {};
  }
}

export async function getLibraryPrefs(): Promise<LibraryPrefs> {
  try {
    const raw = await readFile(getLibraryPrefsPath(), "utf-8");
    return JSON.parse(raw) as LibraryPrefs;
  } catch {
    return {};
  }
}

export async function saveLibraryPrefs(patch: Partial<LibraryPrefs>): Promise<LibraryPrefs> {
  const cur = await getLibraryPrefs();
  const next: LibraryPrefs = {
    ...cur,
    ...patch,
    customSfxDir: patch.customSfxDir !== undefined ? patch.customSfxDir.trim() || undefined : cur.customSfxDir,
    customOverlayDir: patch.customOverlayDir !== undefined ? patch.customOverlayDir.trim() || undefined : cur.customOverlayDir,
    customLutDir: patch.customLutDir !== undefined ? patch.customLutDir.trim() || undefined : cur.customLutDir,
  };
  await mkdir(getAppSupportDir(), { recursive: true });
  await writeFile(getLibraryPrefsPath(), JSON.stringify(next, null, 2), "utf-8");
  return next;
}

export interface UpdateCheckResult {
  ok: boolean;
  currentVersion: string;
  latestVersion: string;
  hasUpdate: boolean;
  notes: string;
  downloadUrl: string;
  winUrl: string;
  macUrl: string;
}

function compareSemver(a: string, b: string): number {
  const pa = a.replace(/^v/i, "").split(".").map((n) => parseInt(n, 10) || 0);
  const pb = b.replace(/^v/i, "").split(".").map((n) => parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length, 3);
  for (let i = 0; i < len; i++) {
    const va = pa[i] || 0;
    const vb = pb[i] || 0;
    if (va > vb) return 1;
    if (va < vb) return -1;
  }
  return 0;
}

export async function checkForPluginUpdate(): Promise<UpdateCheckResult> {
  const cfg = await readBetaConfig();
  if (!cfg.betaApiUrl) {
    return {
      ok: true,
      currentVersion: CURRENT_PLUGIN_VERSION,
      latestVersion: CURRENT_PLUGIN_VERSION,
      hasUpdate: false,
      notes: "",
      downloadUrl: "",
      winUrl: "",
      macUrl: "",
    };
  }
  const resp = await fetch(`${cfg.betaApiUrl}/api/beta/version`);
  if (!resp.ok) throw new Error(`HTTP ${resp.status} ao verificar atualizacao.`);
  const data = (await resp.json()) as {
    version?: string;
    notes?: string;
    winUrl?: string;
    macUrl?: string;
  };
  const latestVersion = String(data.version || CURRENT_PLUGIN_VERSION).trim();
  const winUrl = String(data.winUrl || "").trim();
  const macUrl = String(data.macUrl || "").trim();
  const downloadUrl = process.platform === "darwin" ? macUrl || winUrl : winUrl || macUrl;
  return {
    ok: true,
    currentVersion: CURRENT_PLUGIN_VERSION,
    latestVersion,
    hasUpdate: compareSemver(latestVersion, CURRENT_PLUGIN_VERSION) > 0,
    notes: String(data.notes || ""),
    downloadUrl,
    winUrl,
    macUrl,
  };
}

export async function downloadPluginUpdate(customUrl?: string): Promise<{
  ok: boolean;
  savedPath: string;
  bytes: number;
  version: string;
}> {
  const info = await checkForPluginUpdate();
  const url = (customUrl || info.downloadUrl || "").trim();
  if (!url || !/^https?:\/\//i.test(url)) {
    throw new Error("Nenhum link direto de instalador publicado para esta atualizacao ainda.");
  }

  const downloadsDir = path.join(os.homedir(), "Downloads");
  await mkdir(downloadsDir, { recursive: true });
  const ext = process.platform === "darwin" ? "dmg" : "exe";
  const safeVer = info.latestVersion.replace(/[^a-zA-Z0-9._-]/g, "_");
  const outPath = path.join(downloadsDir, `DropCut-Studio-v${safeVer}.${ext}`);

  const resp = await fetch(url, { redirect: "follow" });
  if (!resp.ok || !resp.body) {
    throw new Error(`Falha no download (HTTP ${resp.status}).`);
  }
  await pipeline(Readable.fromWeb(resp.body as unknown as import("node:stream/web").ReadableStream), createWriteStream(outPath));
  const bytes = (await stat(outPath)).size;

  return { ok: true, savedPath: outPath, bytes, version: info.latestVersion };
}

/**
 * Launches a silent, in-place upgrade from the downloaded installer without
 * requiring the user to uninstall or click through the setup wizard manually.
 */
export async function applyDownloadedUpdate(savedPath: string): Promise<{
  ok: boolean;
  launched: boolean;
  message: string;
}> {
  const installerPath = (savedPath || "").trim();
  if (!installerPath || !existsSync(installerPath)) {
    throw new Error("Arquivo de atualização não encontrado em Downloads.");
  }

  if (process.platform === "win32" && /\.exe$/i.test(installerPath)) {
    // Launch installer with --silent-update; it waits 1.5s, swaps engine & Premiere UXP files preserving license, and restarts engine
    spawn(installerPath, ["--silent-update"], {
      detached: true,
      stdio: "ignore",
      windowsHide: false,
    }).unref();
    return {
      ok: true,
      launched: true,
      message: "Atualizador automático iniciado! Aguarde ~5 segundos e reabra o painel DropCut no Premiere.",
    };
  }

  if (process.platform === "darwin" && /\.dmg$/i.test(installerPath)) {
    const escapedDmg = installerPath.replace(/'/g, "'\\''");
    const cmd = `sleep 1; MNT=$(mktemp -d /tmp/dropcut_upd.XXXX); hdiutil attach '${escapedDmg}' -nobrowse -mountpoint "$MNT" >/dev/null 2>&1 && ( [ -f "$MNT/Install DropCut Studio.app/Contents/Resources/install.sh" ] && bash "$MNT/Install DropCut Studio.app/Contents/Resources/install.sh" --silent-update || bash "$MNT/Install DropCut Beta.app/Contents/Resources/install.sh" --silent-update ); hdiutil detach "$MNT" >/dev/null 2>&1 || true; rmdir "$MNT" >/dev/null 2>&1 || true`;
    spawn("/bin/bash", ["-c", cmd], {
      detached: true,
      stdio: "ignore",
    }).unref();
    return {
      ok: true,
      launched: true,
      message: "Atualização automática do Mac iniciada em segundo plano! Aguarde ~6 segundos e reabra o painel no Premiere.",
    };
  }

  if (process.platform === "win32") {
    spawn("explorer.exe", [`/select,${installerPath}`], { detached: true, stdio: "ignore" }).unref();
  } else if (process.platform === "darwin") {
    spawn("open", ["-R", installerPath], { detached: true, stdio: "ignore" }).unref();
  }

  return {
    ok: true,
    launched: false,
    message: `Instalador salvo em: ${installerPath}`,
  };
}
