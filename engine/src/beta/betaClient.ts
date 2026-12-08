import { execFileSync } from "node:child_process";
import { createHash, createHmac } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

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
  const raw = `${hwUuid}|${os.platform()}|${os.arch()}|${os.hostname()}|${macs[0] || "nomac"}`;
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
          error: data.error || "Período de teste de 48 horas encerrado ou revogado.",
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
          error: "Conecte-se à internet para validar sua licença Beta de 48h.",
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
    error: !stored.owner && remainingMs <= 0 ? "Seu teste Beta de 2 dias (48h) expirou!" : undefined,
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
    throw new Error("Digite o código de acesso Beta enviado pelo Roger.");
  }

  if (cfg.betaApiUrl || cfg.strictOnlineOnly) {
    if (!cfg.betaApiUrl) {
      throw new Error("Servidor Beta não configurado.");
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
        error: data.error || "Código inválido, expirado ou já vinculado a outro computador.",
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
      error: "Código Beta inválido.",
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
    error: !spec.owner && remainingMs <= 0 ? "Período de teste de 48h expirado!" : undefined,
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
