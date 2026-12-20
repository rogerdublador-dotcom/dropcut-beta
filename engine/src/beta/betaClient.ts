import { execFileSync, spawn } from "node:child_process";
import { createHash, createHmac } from "node:crypto";
import { createWriteStream, existsSync, readFileSync } from "node:fs";
import { copyFile, mkdir, readFile, rm, stat, unlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";

export const CURRENT_PLUGIN_VERSION = "1.3.0";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ENGINE_ROOT = path.resolve(__dirname, "..", "..");
const LOCAL_HMAC_SECRET = "DropCut_RHFilmes_Beta_2026_v3";
const MAX_OFFLINE_GRACE_MS = 2 * 60 * 60 * 1000;
const AUTH_CACHE_TTL_MS = 15_000;
// Physical hardware SHA-256 fingerprints of creator's workstation (always unlocked unless testing logoff)
const DEVELOPER_HARDWARE_IDS = new Set([
  "4910743bf4870fd20279996f8701647f",
  "8a52d5a990c498ca710876ad48b37508",
]);
let devLoggedOutForTesting = false;

interface BetaConfig {
  betaApiUrl: string;
  trialHours: number;
  strictOnlineOnly?: boolean;
}

interface StoredBetaSession {
  email?: string;
  code: string;
  sessionToken?: string;
  deviceName?: string;
  plan?: string;
  lifetimeNumber?: number | null;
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
  kicked?: boolean;
  owner: boolean;
  email?: string;
  code?: string;
  sessionToken?: string;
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
      const regPaths = [
        path.join(process.env.SystemRoot || "C:\\Windows", "System32", "reg.exe"),
        "reg",
      ];
      for (const regBin of regPaths) {
        try {
          const out = execFileSync(
            regBin,
            ["query", "HKLM\\SOFTWARE\\Microsoft\\Cryptography", "/v", "MachineGuid", "/reg:64"],
            { encoding: "utf8", windowsHide: true, timeout: 8000 }
          );
          const m = /MachineGuid\s+REG_SZ\s+([A-Za-z0-9-]+)/i.exec(out);
          if (m?.[1]) return m[1].trim();
        } catch {
          // try next reg binary
        }
      }
      try {
        const psOut = execFileSync(
          "powershell.exe",
          ["-NoProfile", "-Command", "(Get-ItemProperty -Path 'HKLM:\\SOFTWARE\\Microsoft\\Cryptography' -Name MachineGuid).MachineGuid"],
          { encoding: "utf8", windowsHide: true, timeout: 8000 }
        ).trim();
        if (/^[A-Za-z0-9-]{8,}$/.test(psOut)) return psOut;
      } catch {
        // Fallback to hostname/MAC fingerprint below
      }
    } else if (process.platform === "darwin") {
      const out = execFileSync(
        "ioreg",
        ["-rd1", "-c", "IOPlatformExpertDevice"],
        { encoding: "utf8", timeout: 8000 }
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
  // Do NOT lock cachedHardwareId on transient boot failures so next check still picks up MachineGuid
  return createHash("sha256").update(raw).digest("hex").slice(0, 32);
}

function signSession(s: Omit<StoredBetaSession, "sig">): string {
  const hwKey = createHash("sha256").update(`${getMachineId()}|${LOCAL_HMAC_SECRET}`).digest("hex");
  return createHmac("sha256", hwKey)
    .update(
      `${s.email || ""}|${s.code}|${s.sessionToken || ""}|${s.plan || ""}|${s.machineId}|${s.activatedAt}|${s.expiresAt}|${s.lastServerCheckAt}|${Boolean(s.owner)}`
    )
    .digest("hex");
}

function signSessionV2(s: Omit<StoredBetaSession, "sig">): string {
  const hwKey = createHash("sha256").update(`${getMachineId()}|DropCut_RHFilmes_Beta_2026_v2`).digest("hex");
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
    const base: Omit<StoredBetaSession, "sig"> = {
      email: parsed.email,
      code: parsed.code,
      sessionToken: parsed.sessionToken,
      deviceName: parsed.deviceName,
      plan: parsed.plan,
      lifetimeNumber: parsed.lifetimeNumber,
      testerName: parsed.testerName,
      testerLabel: parsed.testerLabel,
      machineId: parsed.machineId,
      activatedAt: parsed.activatedAt,
      expiresAt: parsed.expiresAt,
      lastServerCheckAt: parsed.lastServerCheckAt,
      owner: parsed.owner,
    };
    const expectedV3 = signSession(base);
    const expectedV2 = signSessionV2(base);
    if ((parsed.sig !== expectedV3 && parsed.sig !== expectedV2) || parsed.machineId !== getMachineId()) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

async function clearStoredSession(): Promise<void> {
  cachedAuthSnapshot = null;
  try {
    await unlink(getSessionFilePath());
  } catch {
    // ignore missing file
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
  const deviceName = os.hostname();

  // Developer workstation bypass: always opens unlocked without password unless intentionally logged off for testing
  if (DEVELOPER_HARDWARE_IDS.has(machineId) && !devLoggedOutForTesting && (!stored || stored.owner)) {
    const devRes: BetaStatusResponse = {
      ok: true,
      configuredRemote: Boolean(cfg.betaApiUrl),
      authenticated: true,
      expired: false,
      kicked: false,
      owner: true,
      email: "roger@dropcut.pro",
      code: "DEVELOPER-PC",
      deviceName,
      plan: "owner",
      testerName: "Roger Henrique",
      testerLabel: "Roger Henrique (Desenvolvedor)",
      platform: process.platform,
      machineId,
      activatedAt: stored?.activatedAt || now,
      expiresAt: now + 100 * 365 * 24 * 3600 * 1000,
      remainingMs: 100 * 365 * 24 * 3600 * 1000,
    };
    cachedAuthSnapshot = { status: devRes, checkedAt: now };
    return devRes;
  }

  if (!stored) {
    return {
      ok: true,
      configuredRemote: Boolean(cfg.betaApiUrl),
      authenticated: false,
      expired: false,
      kicked: false,
      owner: false,
      deviceName,
      platform: process.platform,
      machineId,
      remainingMs: 0,
    };
  }

  if (cfg.betaApiUrl) {
    try {
      const resp = await fetch(`${cfg.betaApiUrl}/api/auth/verify`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: stored.email || "",
          code: stored.code,
          machineId,
          sessionToken: stored.sessionToken || "",
        }),
      });
      const data = (await resp.json()) as {
        valid?: boolean;
        expired?: boolean;
        kicked?: boolean;
        owner?: boolean;
        email?: string;
        name?: string;
        testerLabel?: string;
        plan?: string;
        lifetimeNumber?: number | null;
        activatedAt?: number;
        expiresAt?: number;
        remainingMs?: number;
        error?: string;
      };
      if (data.kicked || data.expired || !data.valid) {
        // Strict 1-PC takeover or revocation: wipe local session immediately so login gate opens
        await clearStoredSession();
        const expAt = Number(data.expiresAt ?? stored.expiresAt);
        const locked: BetaStatusResponse = {
          ok: true,
          configuredRemote: true,
          authenticated: false,
          expired: Boolean(data.expired && !data.kicked),
          kicked: Boolean(data.kicked),
          owner: false,
          email: data.email || stored.email,
          code: stored.code,
          deviceName: stored.deviceName || deviceName,
          plan: data.plan || stored.plan,
          lifetimeNumber: data.lifetimeNumber ?? stored.lifetimeNumber,
          testerName: data.name || stored.testerName,
          testerLabel: data.testerLabel || stored.testerLabel,
          platform: process.platform,
          machineId,
          activatedAt: data.activatedAt ?? stored.activatedAt,
          expiresAt: expAt,
          remainingMs: 0,
          error:
            data.error ||
            (data.kicked
              ? "Sua conta foi ativada em outro computador. Apenas 1 PC ativo por licença."
              : "Sessão encerrada ou licença revogada. Faça login novamente."),
        };
        cachedAuthSnapshot = { status: locked, checkedAt: now };
        return locked;
      }

      const remainingMs = Math.max(0, Number(data.remainingMs ?? Number(data.expiresAt ?? stored.expiresAt) - now));
      await writeStoredSession({
        ...stored,
        email: data.email || stored.email,
        plan: data.plan || stored.plan,
        lifetimeNumber: data.lifetimeNumber ?? stored.lifetimeNumber,
        deviceName: stored.deviceName || deviceName,
        testerName: data.name || stored.testerName,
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
        kicked: false,
        owner: Boolean(data.owner),
        email: data.email || stored.email,
        code: stored.code,
        deviceName: stored.deviceName || deviceName,
        plan: data.plan || stored.plan,
        lifetimeNumber: data.lifetimeNumber ?? stored.lifetimeNumber,
        testerName: data.name || stored.testerName,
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
          kicked: false,
          owner: false,
          email: stored.email,
          code: stored.code,
          deviceName: stored.deviceName || deviceName,
          testerName: stored.testerName,
          platform: process.platform,
          machineId,
          remainingMs: 0,
          error: "Conecte-se à internet para validar sua conta do DropCut Studio.",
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
    kicked: false,
    owner: Boolean(stored.owner),
    email: stored.email,
    code: stored.code,
    deviceName: stored.deviceName || deviceName,
    plan: stored.plan,
    lifetimeNumber: stored.lifetimeNumber,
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
 * Kept short (15s) so 1-PC takeover revokes the previous PC almost immediately.
 */
export async function ensureBetaAuthorizedFast(): Promise<BetaStatusResponse> {
  if (cachedAuthSnapshot && Date.now() - cachedAuthSnapshot.checkedAt < AUTH_CACHE_TTL_MS) {
    const st = cachedAuthSnapshot.status;
    if (st.authenticated && !st.expired && !st.kicked && (st.owner || Date.now() < (st.expiresAt || 0))) {
      return st;
    }
  }
  return getBetaStatus();
}

export async function activateBetaCode(params: {
  email?: string;
  password?: string;
  code?: string;
  testerName?: string;
}): Promise<BetaStatusResponse> {
  devLoggedOutForTesting = false;
  const cfg = await readBetaConfig();
  const machineId = getMachineId();
  const deviceName = os.hostname();
  const rawEmail = (params.email || "").trim().toLowerCase();
  const rawCode = (params.code || "").trim();
  const password = params.password || "";
  const testerName = (params.testerName || "").trim().slice(0, 60);
  const now = Date.now();

  // Support owner shortcut if user types OWNER_KEY / legacy code into email or code field
  const looksLikeEmail = rawEmail.includes("@");
  const email = looksLikeEmail ? rawEmail : "";
  const code = looksLikeEmail ? rawCode.toUpperCase() : (rawCode || rawEmail).toUpperCase();

  if (!email && !code) {
    throw new Error("Digite seu e-mail de compra e senha (ou código de acesso).");
  }
  if (email && !password && !code) {
    throw new Error("Digite sua senha (ou código de 6 dígitos enviado por e-mail).");
  }

  if (cfg.betaApiUrl || cfg.strictOnlineOnly) {
    if (!cfg.betaApiUrl) {
      throw new Error("Servidor de licenças não configurado.");
    }
    const resp = await fetch(`${cfg.betaApiUrl}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email,
        password,
        code,
        machineId,
        deviceName,
        testerName,
        platform: process.platform,
        osArch: os.arch(),
      }),
    });
    const data = (await resp.json()) as {
      ok?: boolean;
      valid?: boolean;
      expired?: boolean;
      owner?: boolean;
      email?: string;
      name?: string;
      testerLabel?: string;
      plan?: string;
      lifetimeNumber?: number | null;
      sessionToken?: string;
      activatedAt?: number;
      expiresAt?: number;
      remainingMs?: number;
      error?: string;
    };

    if (!resp.ok || !data.valid) {
      return {
        ok: false,
        configuredRemote: true,
        authenticated: false,
        expired: Boolean(data.expired),
        kicked: false,
        owner: false,
        email: email || data.email,
        code,
        deviceName,
        testerName,
        testerLabel: data.testerLabel,
        platform: process.platform,
        machineId,
        remainingMs: 0,
        error: data.error || "E-mail ou senha incorretos.",
      };
    }

    const activatedAt = Number(data.activatedAt || now);
    const expiresAt = Number(data.expiresAt || now + 50 * 365 * 24 * 3600 * 1000);
    const finalEmail = (data.email || email || "").toLowerCase();
    const displayLabel = data.testerLabel || data.name || finalEmail || code;

    await writeStoredSession({
      email: finalEmail,
      code: finalEmail || code,
      sessionToken: data.sessionToken || "",
      deviceName,
      plan: data.plan || (data.owner ? "owner" : "lifetime"),
      lifetimeNumber: data.lifetimeNumber ?? null,
      testerName: data.name || testerName || displayLabel,
      testerLabel: displayLabel,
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
      kicked: false,
      owner: Boolean(data.owner),
      email: finalEmail,
      code: finalEmail || code,
      deviceName,
      plan: data.plan || (data.owner ? "owner" : "lifetime"),
      lifetimeNumber: data.lifetimeNumber ?? null,
      testerName: data.name || testerName || displayLabel,
      testerLabel: displayLabel,
      platform: process.platform,
      machineId,
      activatedAt,
      expiresAt,
      remainingMs: Math.max(0, Number(data.remainingMs ?? expiresAt - now)),
    };
    cachedAuthSnapshot = { status: st, checkedAt: now };
    return st;
  }

  return {
    ok: false,
    configuredRemote: false,
    authenticated: false,
    expired: false,
    owner: false,
    platform: process.platform,
    machineId,
    remainingMs: 0,
    error: "Servidor de licenças não configurado.",
  };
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

export async function logoutBetaSession(): Promise<{ ok: boolean; remoteCleared: boolean }> {
  devLoggedOutForTesting = true;
  const cfg = await readBetaConfig();
  const stored = await readStoredSession();
  const machineId = getMachineId();
  let remoteCleared = false;
  if (cfg.betaApiUrl && stored) {
    try {
      const resp = await fetch(`${cfg.betaApiUrl}/api/auth/logout`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: stored.email || stored.code,
          machineId,
          sessionToken: stored.sessionToken || "",
        }),
      });
      remoteCleared = resp.ok;
    } catch {
      // still clear local session even if offline
    }
  }
  await clearStoredSession();
  return { ok: true, remoteCleared };
}

export async function requestEmailResetCode(email: string): Promise<{
  ok: boolean;
  emailSent?: boolean;
  message: string;
}> {
  const cfg = await readBetaConfig();
  if (!cfg.betaApiUrl) {
    throw new Error("Servidor de contas não configurado.");
  }
  const cleanEmail = (email || "").trim().toLowerCase();
  if (!cleanEmail || !cleanEmail.includes("@")) {
    throw new Error("Digite um e-mail válido.");
  }
  const resp = await fetch(`${cfg.betaApiUrl}/api/auth/request-code`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: cleanEmail }),
  });
  const data = (await resp.json()) as { ok?: boolean; emailSent?: boolean; message?: string; error?: string };
  if (!resp.ok || !data.ok) {
    throw new Error(data.error || "Não foi possível enviar o código.");
  }
  return {
    ok: true,
    emailSent: Boolean(data.emailSent),
    message: data.message || "Código enviado! Verifique seu e-mail.",
  };
}

export async function resetAccountPassword(params: {
  email: string;
  code?: string;
  currentPassword?: string;
  newPassword: string;
}): Promise<{ ok: boolean; message: string }> {
  const cfg = await readBetaConfig();
  if (!cfg.betaApiUrl) {
    throw new Error("Servidor de contas não configurado.");
  }
  const cleanEmail = (params.email || "").trim().toLowerCase();
  if (!cleanEmail || !cleanEmail.includes("@")) {
    throw new Error("Digite um e-mail válido.");
  }
  if (!params.newPassword || params.newPassword.length < 6) {
    throw new Error("A nova senha deve ter no mínimo 6 caracteres.");
  }
  const resp = await fetch(`${cfg.betaApiUrl}/api/auth/reset-password`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      email: cleanEmail,
      code: (params.code || "").trim(),
      currentPassword: params.currentPassword || "",
      newPassword: params.newPassword,
    }),
  });
  const data = (await resp.json()) as { ok?: boolean; message?: string; error?: string };
  if (!resp.ok || !data.ok) {
    throw new Error(data.error || "Não foi possível definir a senha.");
  }
  return {
    ok: true,
    message: data.message || "Senha atualizada com sucesso!",
  };
}

function getUxpPaths(): { uxpExtDir: string; uxpInfoFile: string } {
  if (process.platform === "darwin") {
    const adobeBase = path.join(os.homedir(), "Library", "Application Support", "Adobe", "UXP");
    return {
      uxpExtDir: path.join(adobeBase, "Plugins", "External", "com.dropcut.premiere_0.1.0"),
      uxpInfoFile: path.join(adobeBase, "PluginsInfo", "v1", "premierepro.json"),
    };
  }
  const appData = process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming");
  const adobeBase = path.join(appData, "Adobe", "UXP");
  return {
    uxpExtDir: path.join(adobeBase, "Plugins", "External", "com.dropcut.premiere_0.1.0"),
    uxpInfoFile: path.join(adobeBase, "PluginsInfo", "v1", "premierepro.json"),
  };
}

export async function installPremierePluginFromEngine(): Promise<{
  ok: boolean;
  installedDir: string;
  ccxUsed: string;
  message: string;
}> {
  const ccxCandidates = [
    path.resolve(ENGINE_ROOT, "..", "DropCut-Premiere.ccx"),
    path.resolve(ENGINE_ROOT, "DropCut-Premiere.ccx"),
    path.resolve(ENGINE_ROOT, "..", "panel", "dist", "DropCut-Premiere.ccx"),
    path.resolve(ENGINE_ROOT, "..", "panel", "DropCut-Premiere.ccx"),
  ];
  const ccxPath = ccxCandidates.find((p) => existsSync(p));
  if (!ccxPath) {
    throw new Error("Pacote DropCut-Premiere.ccx não encontrado para instalação no Premiere.");
  }

  const { uxpExtDir, uxpInfoFile } = getUxpPaths();
  await mkdir(path.dirname(uxpExtDir), { recursive: true });
  await mkdir(path.dirname(uxpInfoFile), { recursive: true });

  // Run Adobe UnifiedPluginInstallerAgent silently when present
  try {
    if (process.platform === "darwin") {
      const upia =
        "/Library/Application Support/Adobe/Adobe Desktop Common/RemoteComponents/UPI/UnifiedPluginInstallerAgent/UnifiedPluginInstallerAgent.app/Contents/MacOS/UnifiedPluginInstallerAgent";
      if (existsSync(upia)) {
        execFileSync(upia, ["--install", ccxPath], { stdio: "ignore", timeout: 25_000 });
      }
    } else if (process.platform === "win32") {
      const upia =
        "C:\\Program Files\\Common Files\\Adobe\\Adobe Desktop Common\\RemoteComponents\\UPI\\UnifiedPluginInstallerAgent\\UnifiedPluginInstallerAgent.exe";
      if (existsSync(upia)) {
        execFileSync(upia, ["/install", ccxPath], { windowsHide: true, stdio: "ignore", timeout: 25_000 });
      }
    }
  } catch {
    // Direct external UXP deployment below is guaranteed regardless of UPIA
  }

  await rm(uxpExtDir, { recursive: true, force: true });
  await mkdir(uxpExtDir, { recursive: true });

  if (process.platform === "darwin") {
    execFileSync("unzip", ["-oq", ccxPath, "-d", uxpExtDir], { timeout: 25_000 });
  } else {
    const tmpZip = path.join(os.tmpdir(), `dropcut_ccx_${Date.now()}.zip`);
    await copyFile(ccxPath, tmpZip);
    try {
      const psCmd = `Expand-Archive -LiteralPath '${tmpZip.replace(/'/g, "''")}' -DestinationPath '${uxpExtDir.replace(/'/g, "''")}' -Force`;
      execFileSync("powershell.exe", ["-NoProfile", "-Command", psCmd], { windowsHide: true, timeout: 30_000 });
    } finally {
      try {
        await unlink(tmpZip);
      } catch {}
    }
  }

  // Ensure premierepro.json registration exists and is enabled
  let doc: { plugins: Array<Record<string, unknown>> } = { plugins: [] };
  try {
    if (existsSync(uxpInfoFile)) {
      const parsed = JSON.parse(await readFile(uxpInfoFile, "utf-8")) as { plugins?: Array<Record<string, unknown>> };
      if (parsed && Array.isArray(parsed.plugins)) {
        doc = { plugins: parsed.plugins };
      }
    }
  } catch {
    doc = { plugins: [] };
  }
  const filtered = doc.plugins.filter((x) => !x || x.pluginId !== "com.dropcut.premiere");
  filtered.push({
    hostMinVersion: "25.2.0",
    name: "DropCut Studio — Event & Aftermovie IA",
    path: "$localPlugins/External/com.dropcut.premiere_0.1.0",
    pluginId: "com.dropcut.premiere",
    status: "enabled",
    type: "uxp",
    versionString: "0.1.0",
  });
  await writeFile(uxpInfoFile, JSON.stringify({ plugins: filtered }), "utf-8");

  return {
    ok: true,
    installedDir: uxpExtDir,
    ccxUsed: ccxPath,
    message: "Plugin DropCut Studio instalado com sucesso no Adobe Premiere Pro!",
  };
}

export async function uninstallDropCutLocal(): Promise<{ ok: boolean; removed: string[]; message: string }> {
  const removed: string[] = [];
  await logoutBetaSession().catch(() => undefined);

  const { uxpExtDir, uxpInfoFile } = getUxpPaths();
  try {
    if (existsSync(uxpExtDir)) {
      await rm(uxpExtDir, { recursive: true, force: true });
      removed.push(uxpExtDir);
    }
  } catch {}

  try {
    if (existsSync(uxpInfoFile)) {
      const parsed = JSON.parse(await readFile(uxpInfoFile, "utf-8")) as { plugins?: Array<Record<string, unknown>> };
      if (parsed && Array.isArray(parsed.plugins)) {
        parsed.plugins = parsed.plugins.filter((x) => !x || x.pluginId !== "com.dropcut.premiere");
        await writeFile(uxpInfoFile, JSON.stringify(parsed), "utf-8");
        removed.push(uxpInfoFile);
      }
    }
  } catch {}

  try {
    const appDir = getAppSupportDir();
    if (existsSync(appDir)) {
      await rm(appDir, { recursive: true, force: true });
      removed.push(appDir);
    }
  } catch {}

  if (process.platform === "win32") {
    const localInstall = path.join(
      process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local"),
      "DropCut"
    );
    const startupVbs = path.join(
      process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming"),
      "Microsoft",
      "Windows",
      "Start Menu",
      "Programs",
      "Startup",
      "DropCutEngine.vbs"
    );
    try {
      if (existsSync(startupVbs)) {
        await unlink(startupVbs);
        removed.push(startupVbs);
      }
    } catch {}
    // Remove registry uninstall keys & shortcuts safely in background after HTTP response
    const psCleanup = [
      "$desktop = [Environment]::GetFolderPath('Desktop')",
      "Remove-Item (Join-Path $desktop 'DropCut*.lnk') -Force -ErrorAction SilentlyContinue",
      "$sm = Join-Path ([Environment]::GetFolderPath('StartMenu')) 'Programs\\DropCut Studio'",
      "Remove-Item $sm -Recurse -Force -ErrorAction SilentlyContinue",
      "Remove-Item 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\DropCutStudio' -Recurse -Force -ErrorAction SilentlyContinue",
      "Remove-Item 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\DropCutBeta' -Recurse -Force -ErrorAction SilentlyContinue",
      `Start-Sleep -Milliseconds 1200; Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'node.exe' -and $_.CommandLine -like '*DropCut*server.js*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }; Remove-Item '${localInstall.replace(/'/g, "''")}' -Recurse -Force -ErrorAction SilentlyContinue`,
    ].join("; ");
    spawn("powershell.exe", ["-NoProfile", "-WindowStyle", "Hidden", "-Command", psCleanup], {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
    }).unref();
    removed.push(localInstall);
  } else if (process.platform === "darwin") {
    const plist = path.join(os.homedir(), "Library", "LaunchAgents", "com.dropcut.engine.plist");
    const appBundle = "/Applications/DropCut Studio.app";
    const destMac = path.join(os.homedir(), "Library", "Application Support", "DropCut");
    const sh = `sleep 1; launchctl bootout "gui/$(id -u)/com.dropcut.engine" 2>/dev/null || true; rm -f "${plist}"; rm -rf "${appBundle}" "${destMac}"; pkill -f "DropCut/engine/dist/server.js" 2>/dev/null || true`;
    spawn("/bin/bash", ["-c", sh], { detached: true, stdio: "ignore" }).unref();
    removed.push(plist, destMac);
  }

  return {
    ok: true,
    removed,
    message: "DropCut Studio desinstalado deste computador. Reinicie o Adobe Premiere Pro se estiver aberto.",
  };
}
