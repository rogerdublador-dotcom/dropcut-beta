/**
 * DropCut Studio Gate, Licensing & Device Security Worker (Cloudflare Workers + KV)
 * - E-mail + Password account authentication (with Owner Key bypass for creator)
 * - Strict 1 Active Computer per Account (logging in on PC B automatically disconnects PC A)
 * - Full Device Mapping & History per account (tracks every machine ever activated)
 * - First 300 Buyers Auto-Lifetime Tracker (100% Permanent Vitalício)
 * - Optional Resend / Webhook automatic E-mail OTP + Sale Webhook (/api/webhook/sale)
 * - Commercial Admin Dashboard at GET /api/beta/admin?token=<ADMIN_TOKEN>
 */

const DEFAULT_TRIAL_HOURS = 48;
const LIFETIME_HOURS = 24 * 365 * 100; // 100 years sentinel
const MAX_FOUNDER_LIFETIME = 300;
const MAX_DEVICE_HISTORY = 25;

const KV_CATALOG_KEY = "cfg:keys";
const KV_ACCOUNTS_INDEX_KEY = "cfg:accounts";
const KV_RELEASE_KEY = "cfg:release";

const DEFAULT_RELEASE = {
  version: "1.3.0",
  notes:
    "DropCut Studio v1.3.0: Ativacao por E-mail e Senha, Trava Inteligente 1 Computador por Conta (desconecta outro PC automaticamente), Mapa de Dispositivos e Logoff dentro do Premiere.",
  winUrl:
    "https://github.com/rogerdublador-dotcom/dropcut-beta/releases/download/v1.3.0/DropCut-Setup-Win64.exe",
  macUrl:
    "https://github.com/rogerdublador-dotcom/dropcut-beta/releases/download/v1.3.0/DropCut-Mac.dmg",
};

const DEFAULT_KEYS = {
  "DCW1-8F3K9A": { label: "Legado 1", expectedOs: "any", hours: 48 },
};

function corsHeaders() {
  return {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, x-admin-token",
    "Cache-Control": "no-store",
  };
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...corsHeaders() },
  });
}

function escHtml(s) {
  return String(s || "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function normalizeEmail(raw) {
  return String(raw || "").trim().toLowerCase();
}

function isValidEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function normalizeOs(raw) {
  const v = String(raw || "any").trim().toLowerCase();
  if (v === "win32" || v === "windows" || v === "win") return "win32";
  if (v === "darwin" || v === "mac" || v === "macos") return "darwin";
  return "any";
}

function platformDisplayName(p) {
  const v = String(p || "").toLowerCase();
  if (v === "win32" || v === "windows") return "Windows";
  if (v === "darwin" || v === "mac" || v === "macos") return "macOS";
  return p || "Desconhecido";
}

function osLabel(osCode) {
  if (osCode === "win32") return "Windows";
  if (osCode === "darwin") return "Mac";
  return "Win / Mac";
}

function toHex(bytes) {
  return Array.from(new Uint8Array(bytes))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function randomHex(byteLen = 16) {
  const b = new Uint8Array(byteLen);
  crypto.getRandomValues(b);
  return toHex(b);
}

function generateReadablePassword() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789";
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  let out = "DC-";
  for (let i = 0; i < bytes.length; i++) {
    out += chars[bytes[i] % chars.length];
  }
  return out;
}

function generateOtp6() {
  const bytes = new Uint8Array(4);
  crypto.getRandomValues(bytes);
  const num = ((bytes[0] << 24) | (bytes[1] << 16) | (bytes[2] << 8) | bytes[3]) >>> 0;
  return String(num % 1000000).padStart(6, "0");
}

function generateLegacyCode() {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  let out = "DC-";
  for (let i = 0; i < bytes.length; i++) {
    out += alphabet[bytes[i] % alphabet.length];
  }
  return out;
}

async function hashSecret(secret, saltHex) {
  const salt = saltHex || randomHex(16);
  const enc = new TextEncoder();
  const keyMat = await crypto.subtle.importKey(
    "raw",
    enc.encode(String(secret || "")),
    { name: "PBKDF2" },
    false,
    ["deriveBits"]
  );
  const bits = await crypto.subtle.deriveBits(
    {
      name: "PBKDF2",
      salt: enc.encode(salt),
      iterations: 10000,
      hash: "SHA-256",
    },
    keyMat,
    256
  );
  return `${salt}:${toHex(bits)}`;
}

async function verifySecret(secret, storedHash) {
  if (!storedHash || !String(storedHash).includes(":")) return false;
  const [salt] = String(storedHash).split(":");
  const expected = await hashSecret(secret, salt);
  if (expected.length !== storedHash.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) {
    diff |= expected.charCodeAt(i) ^ storedHash.charCodeAt(i);
  }
  return diff === 0;
}

async function getAccountsIndex(kv) {
  const idx = await kv.get(KV_ACCOUNTS_INDEX_KEY, "json");
  if (Array.isArray(idx)) return idx;
  return [];
}

async function saveAccountsIndex(kv, emails) {
  const unique = Array.from(new Set(emails.map(normalizeEmail).filter(Boolean)));
  await kv.put(KV_ACCOUNTS_INDEX_KEY, JSON.stringify(unique));
  return unique;
}

async function getAccount(kv, email) {
  const clean = normalizeEmail(email);
  if (!clean) return null;
  return await kv.get(`acct:${clean}`, "json");
}

async function putAccount(kv, acct) {
  const clean = normalizeEmail(acct.email);
  acct.email = clean;
  await kv.put(`acct:${clean}`, JSON.stringify(acct));
  const idx = await getAccountsIndex(kv);
  if (!idx.includes(clean)) {
    idx.push(clean);
    await saveAccountsIndex(kv, idx);
  }
}

async function getKeysCatalog(env, kv) {
  const stored = await kv.get(KV_CATALOG_KEY, "json");
  if (stored && typeof stored === "object" && !Array.isArray(stored)) {
    return stored;
  }
  let initial = DEFAULT_KEYS;
  if (env.BETA_KEYS_JSON) {
    try {
      const parsed = JSON.parse(env.BETA_KEYS_JSON);
      if (parsed && typeof parsed === "object") initial = parsed;
    } catch {
      // fallback
    }
  }
  const cloned = JSON.parse(JSON.stringify(initial));
  await kv.put(KV_CATALOG_KEY, JSON.stringify(cloned));
  return cloned;
}

async function sendTransactionalEmail(env, { to, subject, html, text }) {
  if (env.RESEND_API_KEY) {
    try {
      const from = env.RESEND_FROM || "DropCut Studio <onboarding@resend.dev>";
      const r = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${env.RESEND_API_KEY}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ from, to: [to], subject, html, text }),
      });
      if (r.ok) return { sent: true, provider: "resend" };
    } catch {
      // fall through
    }
  }
  if (env.EMAIL_WEBHOOK_URL) {
    try {
      const r = await fetch(env.EMAIL_WEBHOOK_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ to, subject, html, text }),
      });
      if (r.ok) return { sent: true, provider: "webhook" };
    } catch {
      // fall through
    }
  }
  return { sent: false, provider: "none" };
}

function resolvePlanSpec(planInput, customHours, lifetimeUsedCount) {
  const p = String(planInput || "lifetime").trim().toLowerCase();
  if (p === "lifetime" || p === "vitalicio") {
    const nextNum = lifetimeUsedCount + 1;
    return {
      plan: "lifetime",
      hours: LIFETIME_HOURS,
      lifetimeNumber: nextNum <= MAX_FOUNDER_LIFETIME ? nextNum : undefined,
    };
  }
  if (p === "annual" || p === "anual") {
    return { plan: "annual", hours: 24 * 365, lifetimeNumber: undefined };
  }
  if (p === "monthly" || p === "mensal") {
    return { plan: "monthly", hours: 24 * 30, lifetimeNumber: undefined };
  }
  const h = Math.max(1, Math.min(LIFETIME_HOURS, Math.round(Number(customHours || 48))));
  return { plan: "trial", hours: h, lifetimeNumber: undefined };
}

function planLabelText(acct) {
  if (!acct) return "PRO";
  if (acct.plan === "lifetime") {
    return acct.lifetimeNumber
      ? `Vitalício #${String(acct.lifetimeNumber).padStart(3, "0")}/300`
      : "Vitalício 100%";
  }
  if (acct.plan === "annual") return "Anual (365d)";
  if (acct.plan === "monthly") return "Mensal (30d)";
  return "Trial";
}

function applySingleDeviceTakeover(acct, { machineId, deviceName, platform, osArch, now }) {
  const cleanMachine = String(machineId || "").trim();
  const cleanName = String(deviceName || platformDisplayName(platform)).trim().slice(0, 80);
  const cleanPlatform = String(platform || "").trim().slice(0, 32);
  const cleanArch = String(osArch || "").trim().slice(0, 24);

  const devices = Array.isArray(acct.devices) ? acct.devices : [];
  let kickedPrevious = false;

  if (acct.activeMachineId && acct.activeMachineId !== cleanMachine) {
    kickedPrevious = true;
    acct.deviceSwitches = Number(acct.deviceSwitches || 0) + 1;
  }

  for (const d of devices) {
    if (d.machineId === cleanMachine) {
      d.status = "active";
      d.deviceName = cleanName || d.deviceName;
      d.platform = cleanPlatform || d.platform;
      d.osArch = cleanArch || d.osArch;
      d.lastSeenAt = now;
      d.activationsCount = Number(d.activationsCount || 1) + 1;
    } else if (d.status === "active") {
      d.status = "kicked";
      d.kickedAt = now;
    }
  }

  if (!devices.some((d) => d.machineId === cleanMachine)) {
    devices.unshift({
      machineId: cleanMachine,
      deviceName: cleanName || "Computador",
      platform: cleanPlatform || "unknown",
      osArch: cleanArch || "",
      firstActivatedAt: now,
      lastSeenAt: now,
      activationsCount: 1,
      status: "active",
    });
  }

  if (devices.length > MAX_DEVICE_HISTORY) {
    devices.length = MAX_DEVICE_HISTORY;
  }

  const sessionToken = randomHex(24);
  acct.devices = devices;
  acct.activeMachineId = cleanMachine;
  acct.activeSessionToken = sessionToken;
  acct.activeDeviceName = cleanName || "Computador";
  acct.activePlatform = cleanPlatform;
  acct.lastSeenAt = now;
  if (!acct.activatedAt) acct.activatedAt = now;
  if (acct.plan === "lifetime") {
    acct.expiresAt = now + LIFETIME_HOURS * 3600 * 1000;
  } else if (!acct.expiresAt) {
    const hrs = Math.max(1, Number(acct.hours || DEFAULT_TRIAL_HOURS));
    acct.expiresAt = now + hrs * 3600 * 1000;
  }

  return { sessionToken, kickedPrevious };
}

export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders() });
    }

    const url = new URL(request.url);
    const pathname = url.pathname;
    const kv = env.BETA_KV;
    if (!kv) {
      return json({ ok: false, error: "KV binding BETA_KV não configurado no Worker." }, 500);
    }

    const now = Date.now();

    // 1. E-MAIL + PASSWORD LOGIN (Also accepts OWNER_KEY or legacy beta code cleanly)
    if (request.method === "POST" && (pathname === "/api/auth/login" || pathname === "/api/beta/activate")) {
      const body = await request.json().catch(() => ({}));
      const rawEmail = normalizeEmail(body.email || "");
      const password = String(body.password || "");
      const rawCode = String(body.code || "").trim().toUpperCase();
      const machineId = String(body.machineId || "").trim();
      const deviceName = String(body.deviceName || "").trim();
      const platform = String(body.platform || "").trim();
      const osArch = String(body.osArch || "").trim();
      const testerName = String(body.testerName || "").trim().slice(0, 60);

      if (!machineId) {
        return json({ ok: false, valid: false, error: "Identificador de hardware ausente." }, 400);
      }

      // Owner shortcut (works in either email/code or password field)
      const ownerSecret = env.OWNER_KEY ? String(env.OWNER_KEY).trim().toUpperCase() : "";
      if (
        ownerSecret &&
        (rawCode === ownerSecret ||
          password.trim().toUpperCase() === ownerSecret ||
          rawEmail.toUpperCase() === ownerSecret)
      ) {
        return json({
          ok: true,
          valid: true,
          expired: false,
          owner: true,
          email: "roger@dropcut.pro",
          name: testerName || "Roger Henrique (Criador)",
          testerLabel: testerName || "Roger Henrique (Criador)",
          plan: "lifetime",
          sessionToken: `owner:${randomHex(12)}`,
          activatedAt: now,
          expiresAt: now + LIFETIME_HOURS * 3600 * 1000,
          remainingMs: LIFETIME_HOURS * 3600 * 1000,
        });
      }

      // Primary Commercial Flow: E-mail + Password
      if (rawEmail) {
        if (!isValidEmail(rawEmail)) {
          return json({ ok: false, valid: false, error: "Informe um e-mail válido." }, 400);
        }
        if (!password) {
          return json({ ok: false, valid: false, error: "Digite sua senha de acesso." }, 400);
        }

        const acct = await getAccount(kv, rawEmail);
        if (!acct) {
          return json(
            {
              ok: false,
              valid: false,
              error: "Nenhuma licença encontrada para este e-mail. Confira o e-mail usado na compra.",
            },
            403
          );
        }
        if (acct.revoked) {
          return json(
            { ok: false, valid: false, expired: true, error: "Esta licença foi desativada pelo suporte." },
            403
          );
        }

        const expectedOs = normalizeOs(acct.expectedOs);
        if (expectedOs !== "any" && platform && expectedOs !== platform) {
          const osName = expectedOs === "darwin" ? "Mac (macOS)" : "Windows";
          return json(
            {
              ok: false,
              valid: false,
              error: `Esta licença está configurada somente para ${osName}.`,
            },
            403
          );
        }

        let passOk = await verifySecret(password, acct.passwordHash);
        // Also allow 1-time Email OTP entered in password field if active
        if (!passOk && acct.emailOtp && acct.emailOtp.expiresAt > now) {
          passOk = await verifySecret(password.trim(), acct.emailOtp.codeHash);
          if (passOk) {
            delete acct.emailOtp;
          }
        }
        if (!passOk) {
          return json(
            { ok: false, valid: false, error: "E-mail ou senha incorretos." },
            403
          );
        }

        const { sessionToken, kickedPrevious } = applySingleDeviceTakeover(acct, {
          machineId,
          deviceName: deviceName || acct.name || platformDisplayName(platform),
          platform,
          osArch,
          now,
        });

        const remainingMs =
          acct.plan === "lifetime"
            ? LIFETIME_HOURS * 3600 * 1000
            : Math.max(0, Number(acct.expiresAt) - now);

        if (remainingMs <= 0) {
          return json(
            {
              ok: false,
              valid: false,
              expired: true,
              email: acct.email,
              error: "Sua assinatura do DropCut Studio expirou. Renove ou contate o suporte.",
            },
            403
          );
        }

        await putAccount(kv, acct);

        return json({
          ok: true,
          valid: true,
          expired: false,
          email: acct.email,
          name: testerName || acct.name || acct.email,
          testerLabel: `${acct.name || acct.email} • ${planLabelText(acct)}`,
          plan: acct.plan || "lifetime",
          lifetimeNumber: acct.lifetimeNumber,
          sessionToken,
          activeMachineId: machineId,
          kickedPreviousDevice: kickedPrevious,
          activatedAt: acct.activatedAt,
          expiresAt: acct.expiresAt,
          remainingMs,
        });
      }

      // Legacy Code Fallback (if an older code/tester activates)
      const catalog = await getKeysCatalog(env, kv);
      const spec = catalog[rawCode];
      if (!spec) {
        return json(
          { ok: false, valid: false, error: "Informe seu e-mail e senha da compra (ou chave válida)." },
          403
        );
      }

      const storageKey = `lic:${rawCode}`;
      let rec = await kv.get(storageKey, "json");
      const hours = Math.max(1, Number(spec.hours || DEFAULT_TRIAL_HOURS));
      if (!rec) {
        rec = {
          code: rawCode,
          label: spec.label || rawCode,
          testerName: testerName || spec.label || rawCode,
          platform,
          machineId,
          activeDeviceName: deviceName || platformDisplayName(platform),
          sessionToken: randomHex(18),
          activatedAt: now,
          expiresAt: now + hours * 3600 * 1000,
          revoked: false,
        };
      } else {
        if (rec.revoked) {
          return json({ ok: false, valid: false, expired: true, error: "Acesso desativado pelo suporte." }, 403);
        }
        // Single-device takeover on legacy keys too!
        rec.machineId = machineId;
        rec.platform = platform || rec.platform;
        rec.activeDeviceName = deviceName || rec.activeDeviceName;
        rec.sessionToken = randomHex(18);
        if (testerName) rec.testerName = testerName;
      }
      await kv.put(storageKey, JSON.stringify(rec));

      const remainingMs = Math.max(0, Number(rec.expiresAt) - now);
      if (remainingMs <= 0) {
        return json({ ok: false, valid: false, expired: true, error: "Licença expirada." }, 403);
      }

      return json({
        ok: true,
        valid: true,
        expired: false,
        code: rawCode,
        testerLabel: rec.testerName || rec.label,
        sessionToken: rec.sessionToken,
        activatedAt: rec.activatedAt,
        expiresAt: rec.expiresAt,
        remainingMs,
      });
    }

    // 2. SESSION VERIFY (Enforces Single Active Computer in near real-time!)
    if (request.method === "POST" && (pathname === "/api/auth/verify" || pathname === "/api/beta/verify")) {
      const body = await request.json().catch(() => ({}));
      const email = normalizeEmail(body.email || "");
      const code = String(body.code || "").trim().toUpperCase();
      const machineId = String(body.machineId || "").trim();
      const sessionToken = String(body.sessionToken || "").trim();

      if (env.OWNER_KEY && code === String(env.OWNER_KEY).trim().toUpperCase()) {
        return json({
          ok: true,
          valid: true,
          expired: false,
          owner: true,
          email: email || "roger@dropcut.pro",
          plan: "lifetime",
          remainingMs: LIFETIME_HOURS * 3600 * 1000,
          expiresAt: now + LIFETIME_HOURS * 3600 * 1000,
        });
      }

      if (email) {
        const acct = await getAccount(kv, email);
        if (!acct) {
          return json({
            ok: true,
            valid: false,
            expired: true,
            kicked: true,
            error: "Conta não encontrada ou removida.",
          });
        }
        if (acct.revoked) {
          return json({
            ok: true,
            valid: false,
            expired: true,
            kicked: true,
            error: "Sua licença foi desativada pelo administrador.",
          });
        }
        if (!acct.activeMachineId || acct.activeMachineId !== machineId || (acct.activeSessionToken && sessionToken !== acct.activeSessionToken)) {
          return json({
            ok: true,
            valid: false,
            expired: false,
            kicked: true,
            error: acct.activeMachineId && acct.activeMachineId !== machineId
              ? `Sua conta entrou em outro computador (${acct.activeDeviceName || "outro PC"}). Apenas 1 computador ativo por vez.`
              : "Sessão encerrada. Faça login novamente com seu e-mail e senha.",
          });
        }

        const remainingMs =
          acct.plan === "lifetime"
            ? LIFETIME_HOURS * 3600 * 1000
            : Math.max(0, Number(acct.expiresAt) - now);

        if (remainingMs <= 0) {
          return json({
            ok: true,
            valid: false,
            expired: true,
            error: "Sua licença expirou.",
          });
        }

        // Throttle KV heartbeat update to once every 5 minutes per active session
        if (!acct.lastSeenAt || now - Number(acct.lastSeenAt) > 5 * 60 * 1000) {
          acct.lastSeenAt = now;
          const activeDev = Array.isArray(acct.devices)
            ? acct.devices.find((d) => d.machineId === machineId)
            : null;
          if (activeDev) activeDev.lastSeenAt = now;
          await putAccount(kv, acct);
        }

        return json({
          ok: true,
          valid: true,
          expired: false,
          email: acct.email,
          name: acct.name,
          testerLabel: `${acct.name || acct.email} • ${planLabelText(acct)}`,
          plan: acct.plan || "lifetime",
          lifetimeNumber: acct.lifetimeNumber,
          activatedAt: acct.activatedAt,
          expiresAt: acct.expiresAt,
          remainingMs,
        });
      }

      // Legacy code verify
      const catalog = await getKeysCatalog(env, kv);
      if (!code || !catalog[code]) {
        return json({ ok: true, valid: false, expired: true, error: "Licença removida ou inválida." });
      }
      const rec = await kv.get(`lic:${code}`, "json");
      if (!rec || rec.revoked || (rec.machineId && machineId && rec.machineId !== machineId) || (rec.sessionToken && sessionToken && rec.sessionToken !== sessionToken)) {
        return json({
          ok: true,
          valid: false,
          expired: Boolean(rec?.revoked),
          kicked: true,
          error: "Sessão encerrada ou conectada em outro computador.",
        });
      }
      const remainingMs = Math.max(0, Number(rec.expiresAt) - now);
      return json({
        ok: true,
        valid: remainingMs > 0,
        expired: remainingMs <= 0,
        code,
        testerLabel: rec.testerName || rec.label,
        activatedAt: rec.activatedAt,
        expiresAt: rec.expiresAt,
        remainingMs,
      });
    }

    // 3. EXPLICIT LOGOFF (frees active slot & marks device logged_out)
    if (request.method === "POST" && pathname === "/api/auth/logout") {
      const body = await request.json().catch(() => ({}));
      const email = normalizeEmail(body.email || "");
      const machineId = String(body.machineId || "").trim();
      const sessionToken = String(body.sessionToken || "").trim();

      if (email) {
        const acct = await getAccount(kv, email);
        if (
          acct &&
          (!acct.activeMachineId || acct.activeMachineId === machineId) &&
          (!acct.activeSessionToken || !sessionToken || acct.activeSessionToken === sessionToken)
        ) {
          acct.activeMachineId = "";
          acct.activeSessionToken = "";
          if (Array.isArray(acct.devices)) {
            for (const d of acct.devices) {
              if (d.machineId === machineId && d.status === "active") {
                d.status = "logged_out";
                d.lastSeenAt = now;
              }
            }
          }
          await putAccount(kv, acct);
        }
      }
      return json({ ok: true });
    }

    // 4. REQUEST EMAIL CODE / FIRST ACCESS / RESET PASSWORD
    if (request.method === "POST" && pathname === "/api/auth/request-code") {
      const body = await request.json().catch(() => ({}));
      const email = normalizeEmail(body.email || "");
      if (!isValidEmail(email)) {
        return json({ ok: false, error: "Informe um e-mail válido." }, 400);
      }
      const acct = await getAccount(kv, email);
      if (!acct) {
        return json(
          { ok: false, error: "Este e-mail ainda não possui licença ativa no DropCut Studio." },
          404
        );
      }
      const otp = generateOtp6();
      acct.emailOtp = {
        codeHash: await hashSecret(otp),
        expiresAt: now + 30 * 60 * 1000,
      };
      await putAccount(kv, acct);

      const mailRes = await sendTransactionalEmail(env, {
        to: acct.email,
        subject: "Seu código de acesso — DropCut Studio",
        text: `Olá ${acct.name || ""}! Seu código temporário para entrar ou redefinir sua senha no DropCut Studio é: ${otp} (válido por 30 minutos).`,
        html: `<div style="font-family:Arial,sans-serif;background:#111215;color:#F3F4F6;padding:24px;border-radius:10px;">
          <h2 style="color:#F59E0B;margin-top:0;">DropCut Studio — Código de Acesso</h2>
          <p>Olá <b>${escHtml(acct.name || acct.email)}</b>, use o código abaixo para definir ou alterar sua senha (ou entrar no aplicativo):</p>
          <div style="font-size:28px;font-weight:800;letter-spacing:6px;color:#FBBF24;background:#1C1F26;padding:14px 20px;border-radius:8px;display:inline-block;">${otp}</div>
          <p style="color:#9CA3AF;font-size:12px;margin-top:16px;">Válido por 30 minutos. Apenas 1 computador ativo por vez.</p>
        </div>`,
      });

      return json({
        ok: true,
        emailSent: mailRes.sent,
        message: mailRes.sent
          ? `Código de 6 dígitos enviado para ${acct.email}! Verifique sua caixa de entrada/spam.`
          : "Código gerado no servidor. Caso o envio automático de e-mail ainda não esteja configurado, solicite sua senha provisória ao suporte @rogerhenriqueofficial.",
      });
    }

    if (request.method === "POST" && pathname === "/api/auth/reset-password") {
      const body = await request.json().catch(() => ({}));
      const email = normalizeEmail(body.email || "");
      const codeOrCurrentPass = String(body.code || body.currentPassword || "").trim();
      const newPassword = String(body.newPassword || "").trim();

      if (!isValidEmail(email)) {
        return json({ ok: false, error: "E-mail inválido." }, 400);
      }
      if (newPassword.length < 4) {
        return json({ ok: false, error: "A nova senha deve ter pelo menos 4 caracteres." }, 400);
      }

      const acct = await getAccount(kv, email);
      if (!acct) {
        return json({ ok: false, error: "Conta não encontrada." }, 404);
      }

      let authorized = await verifySecret(codeOrCurrentPass, acct.passwordHash);
      if (!authorized && acct.emailOtp && acct.emailOtp.expiresAt > now) {
        authorized = await verifySecret(codeOrCurrentPass, acct.emailOtp.codeHash);
      }
      if (!authorized) {
        return json({ ok: false, error: "Código por e-mail ou senha atual inválidos/expirados." }, 403);
      }

      acct.passwordHash = await hashSecret(newPassword);
      delete acct.emailOtp;
      await putAccount(kv, acct);
      return json({ ok: true, message: "Senha atualizada com sucesso! Agora faça login com a nova senha." });
    }

    // 5. FEEDBACK / SUPORTE
    if (request.method === "POST" && pathname === "/api/beta/feedback") {
      const body = await request.json().catch(() => ({}));
      const code = String(body.code || "PRO").trim();
      const testerName = String(body.testerName || code).trim().slice(0, 60);
      const platform = String(body.platform || "unknown").slice(0, 32);
      const category = String(body.category || "Geral").slice(0, 48);
      const rating = Math.max(1, Math.min(5, Number(body.rating || 5)));
      const message = String(body.message || "").trim().slice(0, 3000);
      const premiereVersion = String(body.premiereVersion || "").slice(0, 40);

      if (!message) {
        return json({ ok: false, error: "Escreva sua mensagem antes de enviar." }, 400);
      }

      const fbId = `fb:${now}:${Math.random().toString(36).slice(2, 8)}`;
      const entry = {
        id: fbId,
        code,
        testerName,
        platform,
        premiereVersion,
        category,
        rating,
        message,
        createdAt: now,
        createdIso: new Date(now).toISOString(),
      };
      await kv.put(fbId, JSON.stringify(entry));

      if (env.FEEDBACK_WEBHOOK_URL) {
        try {
          await fetch(env.FEEDBACK_WEBHOOK_URL, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              content: `**DropCut Suporte** (${rating}★)\n**Cliente:** ${testerName} (\`${code}\`)\n**SO:** ${platform} | **Área:** ${category}\n**Mensagem:**\n${message}`,
            }),
          });
        } catch {
          // ignore
        }
      }

      return json({ ok: true, id: fbId, savedAt: entry.createdIso });
    }

    // 6. VERSION & PUBLIC FOUNDERS COUNTER
    if (request.method === "GET" && pathname === "/api/beta/version") {
      const storedRel = await kv.get(KV_RELEASE_KEY, "json");
      const rel = storedRel && typeof storedRel === "object" ? { ...DEFAULT_RELEASE, ...storedRel } : DEFAULT_RELEASE;
      return json({ ok: true, ...rel });
    }

    if (request.method === "GET" && pathname === "/api/public/founders") {
      const idx = await getAccountsIndex(kv);
      let lifetimeUsed = 0;
      for (const em of idx) {
        const a = await getAccount(kv, em);
        if (a && !a.revoked && a.plan === "lifetime") lifetimeUsed++;
      }
      return json({
        ok: true,
        lifetimeUsed,
        lifetimeLimit: MAX_FOUNDER_LIFETIME,
        remaining: Math.max(0, MAX_FOUNDER_LIFETIME - lifetimeUsed),
      });
    }

    // 7. AUTOMATIC CHECKOUT SALE WEBHOOK (Kiwify / Hotmart / Stripe / Mercado Pago / Make)
    if (request.method === "POST" && pathname === "/api/webhook/sale") {
      const token = url.searchParams.get("token") || request.headers.get("x-webhook-token") || "";
      const validSecret = env.WEBHOOK_SECRET || env.ADMIN_TOKEN;
      if (!validSecret || token !== validSecret) {
        return json({ ok: false, error: "Webhook token inválido." }, 401);
      }

      const raw = await request.json().catch(() => ({}));
      const customerEmail = normalizeEmail(
        raw.email ||
          raw.Customer?.email ||
          raw.buyer?.email ||
          raw.data?.buyer?.email ||
          raw.customer?.email ||
          ""
      );
      if (!isValidEmail(customerEmail)) {
        return json({ ok: false, error: "E-mail do comprador ausente no payload." }, 400);
      }

      const orderStatus = String(
        raw.order_status || raw.webhook_event_type || raw.status || raw.event || "paid"
      ).toLowerCase();
      if (orderStatus.includes("refund") || orderStatus.includes("charg") || orderStatus.includes("cancel")) {
        const existing = await getAccount(kv, customerEmail);
        if (existing) {
          existing.revoked = true;
          existing.activeMachineId = "";
          existing.activeSessionToken = "";
          await putAccount(kv, existing);
        }
        return json({ ok: true, action: "revoked", email: customerEmail });
      }
      if (
        orderStatus.includes("waiting") ||
        orderStatus.includes("pending") ||
        orderStatus.includes("billet") ||
        orderStatus.includes("pix_created") ||
        orderStatus.includes("refused") ||
        orderStatus.includes("abandon")
      ) {
        return json({ ok: true, action: "ignored_unpaid", status: orderStatus, email: customerEmail });
      }

      const customerName = String(
        raw.name ||
          raw.Customer?.full_name ||
          raw.buyer?.name ||
          raw.data?.buyer?.name ||
          customerEmail.split("@")[0]
      )
        .trim()
        .slice(0, 60);

      const allEmails = await getAccountsIndex(kv);
      let lifetimeUsed = 0;
      for (const em of allEmails) {
        const a = await getAccount(kv, em);
        if (a && a.plan === "lifetime") lifetimeUsed++;
      }

      const existing = await getAccount(kv, customerEmail);
      if (existing) {
        existing.revoked = false;
        await putAccount(kv, existing);
        return json({ ok: true, action: "reactivated", email: customerEmail });
      }

      const initialPass = generateReadablePassword();
      const spec = resolvePlanSpec(raw.plan || "lifetime", raw.hours, lifetimeUsed);
      const acct = {
        email: customerEmail,
        name: customerName,
        passwordHash: await hashSecret(initialPass),
        plan: spec.plan,
        hours: spec.hours,
        lifetimeNumber: spec.lifetimeNumber,
        expectedOs: "any",
        createdAt: now,
        activatedAt: 0,
        expiresAt: spec.plan === "lifetime" ? now + LIFETIME_HOURS * 3600 * 1000 : 0,
        revoked: false,
        activeMachineId: "",
        activeSessionToken: "",
        activeDeviceName: "",
        activePlatform: "",
        deviceSwitches: 0,
        devices: [],
      };
      await putAccount(kv, acct);

      const mailRes = await sendTransactionalEmail(env, {
        to: customerEmail,
        subject: "Seu acesso ao DropCut Studio foi liberado! 🎬",
        text: `Olá ${customerName}! Seu acesso (${planLabelText(acct)}) ao DropCut Studio já está ativo.\nE-mail: ${customerEmail}\nSenha inicial: ${initialPass}\nDownload Windows: ${DEFAULT_RELEASE.winUrl}\nDownload Mac: ${DEFAULT_RELEASE.macUrl}`,
        html: `<div style="font-family:Arial,sans-serif;background:#111215;color:#F3F4F6;padding:24px;border-radius:10px;">
          <h2 style="color:#F59E0B;margin-top:0;">Bem-vindo ao DropCut Studio!</h2>
          <p>Olá <b>${escHtml(customerName)}</b>, sua licença <b>${escHtml(planLabelText(acct))}</b> foi liberada.</p>
          <p><b>E-mail:</b> ${escHtml(customerEmail)}<br><b>Senha inicial:</b> <code style="color:#FBBF24;font-size:16px;">${escHtml(initialPass)}</code></p>
          <p>Baixe o instalador oficial (faça login com seu e-mail e senha durante a instalação):</p>
          <p><a href="${DEFAULT_RELEASE.winUrl}" style="color:#F59E0B;">Download Windows (.exe)</a> &bull; <a href="${DEFAULT_RELEASE.macUrl}" style="color:#F59E0B;">Download Mac (.dmg)</a></p>
        </div>`,
      });

      return json({
        ok: true,
        action: "created",
        email: customerEmail,
        plan: acct.plan,
        lifetimeNumber: acct.lifetimeNumber,
        emailSent: mailRes.sent,
      });
    }

    // 8. ADMIN ACTIONS (Accounts + Legacy Codes + Release + Feedback)
    if (request.method === "POST" && pathname === "/api/beta/admin/action") {
      const token = url.searchParams.get("token") || request.headers.get("x-admin-token") || "";
      if (!env.ADMIN_TOKEN || token !== env.ADMIN_TOKEN) {
        return json({ ok: false, error: "Token de admin inválido." }, 401);
      }

      const body = await request.json().catch(() => ({}));
      const action = String(body.action || "").trim();

      if (action === "create_account") {
        const email = normalizeEmail(body.email || "");
        if (!isValidEmail(email)) {
          return json({ ok: false, error: "Informe um e-mail válido para o cliente." }, 400);
        }
        const existing = await getAccount(kv, email);
        if (existing) {
          return json({ ok: false, error: "Já existe uma conta cadastrada com este e-mail." }, 400);
        }

        const name = String(body.name || email.split("@")[0]).trim().slice(0, 60);
        const password = String(body.password || "").trim() || generateReadablePassword();
        const expectedOs = normalizeOs(body.expectedOs || "any");

        const idx = await getAccountsIndex(kv);
        let lifetimeCount = 0;
        for (const em of idx) {
          const a = await getAccount(kv, em);
          if (a && a.plan === "lifetime") lifetimeCount++;
        }

        const spec = resolvePlanSpec(body.plan || "lifetime", body.hours, lifetimeCount);
        const acct = {
          email,
          name,
          passwordHash: await hashSecret(password),
          plan: spec.plan,
          hours: spec.hours,
          lifetimeNumber: spec.lifetimeNumber,
          expectedOs,
          createdAt: now,
          activatedAt: 0,
          expiresAt: spec.plan === "lifetime" ? now + LIFETIME_HOURS * 3600 * 1000 : 0,
          revoked: false,
          activeMachineId: "",
          activeSessionToken: "",
          activeDeviceName: "",
          activePlatform: "",
          deviceSwitches: 0,
          devices: [],
        };
        await putAccount(kv, acct);

        let emailSent = false;
        if (body.sendEmail) {
          const mailRes = await sendTransactionalEmail(env, {
            to: email,
            subject: "Seu acesso ao DropCut Studio foi liberado! 🎬",
            text: `Olá ${name}! Seu acesso (${planLabelText(acct)}) ao DropCut Studio está pronto.\nE-mail: ${email}\nSenha: ${password}\nWindows: ${DEFAULT_RELEASE.winUrl}\nMac: ${DEFAULT_RELEASE.macUrl}`,
            html: `<div style="font-family:Arial,sans-serif;background:#111215;color:#F3F4F6;padding:24px;border-radius:10px;">
              <h2 style="color:#F59E0B;margin-top:0;">DropCut Studio — Acesso Liberado</h2>
              <p>Olá <b>${escHtml(name)}</b>, sua licença <b>${escHtml(planLabelText(acct))}</b> está ativa.</p>
              <p><b>E-mail:</b> ${escHtml(email)}<br><b>Senha:</b> <code style="color:#FBBF24;font-size:16px;">${escHtml(password)}</code></p>
              <p><a href="${DEFAULT_RELEASE.winUrl}" style="color:#F59E0B;">Download Windows</a> &bull; <a href="${DEFAULT_RELEASE.macUrl}" style="color:#F59E0B;">Download Mac</a></p>
            </div>`,
          });
          emailSent = mailRes.sent;
        }

        return json({
          ok: true,
          email,
          password,
          planLabel: planLabelText(acct),
          emailSent,
        });
      }

      if (action === "set_account_password") {
        const email = normalizeEmail(body.email || "");
        const newPass = String(body.newPassword || "").trim();
        if (!email || newPass.length < 4) {
          return json({ ok: false, error: "Informe o e-mail e uma senha de pelo menos 4 caracteres." }, 400);
        }
        const acct = await getAccount(kv, email);
        if (!acct) return json({ ok: false, error: "Conta não encontrada." }, 404);
        acct.passwordHash = await hashSecret(newPass);
        await putAccount(kv, acct);
        return json({ ok: true, email, newPassword: newPass });
      }

      if (action === "send_account_otp") {
        const email = normalizeEmail(body.email || "");
        const acct = await getAccount(kv, email);
        if (!acct) return json({ ok: false, error: "Conta não encontrada." }, 404);
        const otp = generateOtp6();
        acct.emailOtp = { codeHash: await hashSecret(otp), expiresAt: now + 60 * 60 * 1000 };
        await putAccount(kv, acct);
        const mailRes = await sendTransactionalEmail(env, {
          to: acct.email,
          subject: "Código de acesso DropCut Studio",
          text: `Seu código temporário DropCut Studio (válido por 1 hora): ${otp}`,
          html: `<p>Seu código temporário DropCut Studio: <b>${otp}</b> (válido por 1 hora).</p>`,
        });
        return json({ ok: true, otp, emailSent: mailRes.sent });
      }

      if (action === "kick_account_device") {
        const email = normalizeEmail(body.email || "");
        const acct = await getAccount(kv, email);
        if (!acct) return json({ ok: false, error: "Conta não encontrada." }, 404);
        acct.activeMachineId = "";
        acct.activeSessionToken = "";
        if (Array.isArray(acct.devices)) {
          for (const d of acct.devices) {
            if (d.status === "active") {
              d.status = "logged_out";
              d.kickedAt = now;
            }
          }
        }
        await putAccount(kv, acct);
        return json({ ok: true });
      }

      if (action === "revoke_account" || action === "restore_account") {
        const email = normalizeEmail(body.email || "");
        const acct = await getAccount(kv, email);
        if (!acct) return json({ ok: false, error: "Conta não encontrada." }, 404);
        acct.revoked = action === "revoke_account";
        if (acct.revoked) {
          acct.activeMachineId = "";
          acct.activeSessionToken = "";
        }
        await putAccount(kv, acct);
        return json({ ok: true });
      }

      if (action === "delete_account") {
        const email = normalizeEmail(body.email || "");
        await kv.delete(`acct:${email}`);
        const idx = await getAccountsIndex(kv);
        await saveAccountsIndex(
          kv,
          idx.filter((x) => x !== email)
        );
        return json({ ok: true });
      }

      if (action === "delete_feedback") {
        const fbId = String(body.id || "").trim();
        if (!fbId.startsWith("fb:")) return json({ ok: false, error: "ID inválido." }, 400);
        await kv.delete(fbId);
        return json({ ok: true });
      }

      if (action === "set_release") {
        const version = String(body.version || "1.3.0").trim().slice(0, 32) || "1.3.0";
        const notes = String(body.notes || "").trim().slice(0, 600);
        const winUrl = String(body.winUrl || "").trim().slice(0, 600);
        const macUrl = String(body.macUrl || "").trim().slice(0, 600);
        const nextRel = { version, notes, winUrl, macUrl, updatedAt: now };
        await kv.put(KV_RELEASE_KEY, JSON.stringify(nextRel));
        return json({ ok: true, release: nextRel });
      }

      // Legacy key management compatibility
      const catalog = await getKeysCatalog(env, kv);
      if (action === "generate") {
        const label = String(body.label || "Cliente PRO").trim().slice(0, 60) || "Cliente PRO";
        const expectedOs = normalizeOs(body.expectedOs || "any");
        const hours = Math.max(1, Math.min(LIFETIME_HOURS, Math.round(Number(body.hours || LIFETIME_HOURS))));
        let newCode = generateLegacyCode();
        while (catalog[newCode]) newCode = generateLegacyCode();
        catalog[newCode] = { label, expectedOs, hours, createdAt: now };
        await kv.put(KV_CATALOG_KEY, JSON.stringify(catalog));
        return json({ ok: true, code: newCode, spec: catalog[newCode] });
      }

      const code = String(body.code || "").trim().toUpperCase();
      if (code && catalog[code]) {
        if (action === "delete") {
          delete catalog[code];
          await kv.put(KV_CATALOG_KEY, JSON.stringify(catalog));
          await kv.delete(`lic:${code}`);
          return json({ ok: true });
        }
        if (action === "reset_machine") {
          const rec = await kv.get(`lic:${code}`, "json");
          if (rec) {
            rec.machineId = "";
            rec.sessionToken = "";
            await kv.put(`lic:${code}`, JSON.stringify(rec));
          }
          return json({ ok: true });
        }
        if (action === "revoke" || action === "restore") {
          const rec = await kv.get(`lic:${code}`, "json");
          if (rec) {
            rec.revoked = action === "revoke";
            await kv.put(`lic:${code}`, JSON.stringify(rec));
          }
          return json({ ok: true });
        }
      }

      return json({ ok: false, error: "Ação desconhecida." }, 400);
    }

    // 9. ADMIN DASHBOARD UI (Accounts + Complete Computer Map + Password Manager + 300 Lifetime Counter)
    if (request.method === "GET" && pathname === "/api/beta/admin") {
      const token = url.searchParams.get("token") || "";
      if (!env.ADMIN_TOKEN || token !== env.ADMIN_TOKEN) {
        return json({ error: "Token de admin inválido." }, 401);
      }

      const emailIdx = await getAccountsIndex(kv);
      const accounts = [];
      let lifetimeCount = 0;
      let activeNowCount = 0;
      let totalSwitches = 0;
      let totalMappedDevices = 0;

      for (const em of emailIdx) {
        const acct = await getAccount(kv, em);
        if (!acct) continue;
        if (acct.plan === "lifetime") lifetimeCount++;
        const isOnlinePc = Boolean(acct.activeMachineId && acct.activeSessionToken && !acct.revoked);
        if (isOnlinePc) activeNowCount++;
        totalSwitches += Number(acct.deviceSwitches || 0);
        const devs = Array.isArray(acct.devices) ? acct.devices : [];
        totalMappedDevices += devs.length;
        accounts.push(acct);
      }
      accounts.sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0));

      const storedRel = await kv.get(KV_RELEASE_KEY, "json");
      const curRelease =
        storedRel && typeof storedRel === "object" ? { ...DEFAULT_RELEASE, ...storedRel } : DEFAULT_RELEASE;

      const fbList = await kv.list({ prefix: "fb:", limit: 150 });
      const feedbacks = [];
      for (const k of fbList.keys) {
        const item = await kv.get(k.name, "json");
        if (item) feedbacks.push(item);
      }
      feedbacks.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));

      if (url.searchParams.get("format") === "json") {
        return json({
          ok: true,
          accounts: accounts.map((a) => ({ ...a, passwordHash: undefined, emailOtp: undefined })),
          feedbacks,
          release: curRelease,
          stats: {
            totalAccounts: accounts.length,
            lifetimeCount,
            lifetimeLimit: MAX_FOUNDER_LIFETIME,
            activeNowCount,
            totalSwitches,
            totalMappedDevices,
          },
        });
      }

      const emailConfigured = Boolean(env.RESEND_API_KEY || env.EMAIL_WEBHOOK_URL);

      const accountsRowsHtml = accounts
        .map((a, idx) => {
          const devs = Array.isArray(a.devices) ? a.devices : [];
          const hasActive = Boolean(a.activeMachineId && a.activeSessionToken && !a.revoked);
          const badgeClass = a.revoked ? "badge-bad" : hasActive ? "badge-ok" : "badge-wait";
          const statusLabel = a.revoked
            ? "Revogada"
            : hasActive
              ? `Ativo: ${a.activeDeviceName || "PC"} (${platformDisplayName(a.activePlatform)})`
              : "Sem PC conectado agora";

          const switches = Number(a.deviceSwitches || 0);
          const switchBadge =
            switches >= 3
              ? `<span class="badge badge-bad" title="Muitas trocas de computador">${switches} trocas ⚠️</span>`
              : switches > 0
                ? `<span class="pill">${switches} troca(s)</span>`
                : `<span class="sub">0 trocas</span>`;

          const deviceMapRows = devs
            .map((d) => {
              const stTxt =
                d.status === "active"
                  ? `<span style="color:#34D399;font-weight:700;">● ATIVO AGORA</span>`
                  : d.status === "kicked"
                    ? `<span style="color:#F87171;font-weight:700;">✕ Desativado por outro PC</span>`
                    : `<span style="color:#94A3B8;">Logoff manual</span>`;
              return `<div class="dev-item">
                <div>
                  <b>${escHtml(d.deviceName || "Computador")}</b>
                  <span class="pill" style="margin-left:6px;">${escHtml(platformDisplayName(d.platform))} ${escHtml(d.osArch || "")}</span>
                  <span class="sub" style="margin-left:6px;font-family:monospace;">ID: ${escHtml(String(d.machineId || "").slice(0, 12))}…</span>
                </div>
                <div style="text-align:right;">
                  <div>${stTxt}</div>
                  <div class="sub">1º uso: ${escHtml(new Date(d.firstActivatedAt || now).toLocaleString("pt-BR"))} • Último: ${escHtml(new Date(d.lastSeenAt || now).toLocaleString("pt-BR"))} (${Number(d.activationsCount || 1)}×)</div>
                </div>
              </div>`;
            })
            .join("") || `<div class="sub">Nenhum computador ativou esta conta ainda.</div>`;

          return `<tr>
            <td>
              <b>${escHtml(a.email)}</b>
              <div class="sub">${escHtml(a.name || "Cliente")} • Criado em ${escHtml(new Date(a.createdAt || now).toLocaleDateString("pt-BR"))}</div>
            </td>
            <td>
              <span class="pill" style="background:#261F12;border:1px solid #D97706;color:#FBBF24;">${escHtml(planLabelText(a))}</span>
              <div class="sub">${escHtml(osLabel(normalizeOs(a.expectedOs)))}</div>
            </td>
            <td>
              <span class="badge ${badgeClass}">${escHtml(statusLabel)}</span>
              <div style="margin-top:4px;">${switchBadge}</div>
            </td>
            <td>
              <div class="actions">
                <button class="btn-mini btn-accent js-toggle-map" data-target="map-${idx}">Mapa PCs (${devs.length})</button>
                <button class="btn-mini js-pass" data-email="${escHtml(a.email)}">Trocar Senha</button>
                <button class="btn-mini js-otp" data-email="${escHtml(a.email)}">Gerar Código E-mail</button>
                ${hasActive ? `<button class="btn-mini btn-warn js-acct" data-action="kick_account_device" data-email="${escHtml(a.email)}">Deslogar PC</button>` : ""}
                <button class="btn-mini btn-warn js-acct" data-action="${a.revoked ? "restore_account" : "revoke_account"}" data-email="${escHtml(a.email)}">${a.revoked ? "Reativar" : "Revogar"}</button>
                <button class="btn-mini btn-danger js-acct" data-action="delete_account" data-email="${escHtml(a.email)}">Excluir</button>
              </div>
            </td>
          </tr>
          <tr id="map-${idx}" class="map-row" style="display:none;">
            <td colspan="4" style="background:#0B0C10;padding:12px 16px;">
              <div style="font-size:11px;font-weight:700;color:#FBBF24;margin-bottom:8px;">MAPEAMENTO DE COMPUTADORES DE ${escHtml(a.email)}</div>
              ${deviceMapRows}
            </td>
          </tr>`;
        })
        .join("");

      const feedbacksHtml =
        feedbacks
          .map(
            (f) => `<div class="card">
              <div class="fb-head">
                <div><b>${escHtml(f.testerName)}</b> <span class="sub">(${escHtml(f.code)} • ${escHtml(f.platform)})</span> — <b>${escHtml(f.category)}</b> • ${Number(f.rating || 5)}★</div>
                <div class="actions">
                  <small class="sub">${escHtml(new Date(f.createdAt || now).toLocaleString("pt-BR"))}</small>
                  <button class="btn-mini btn-danger js-del-fb" data-id="${escHtml(f.id)}">Apagar</button>
                </div>
              </div>
              <p style="margin:8px 0 0;white-space:pre-wrap">${escHtml(f.message)}</p>
            </div>`
          )
          .join("") || `<p class="sub">Nenhuma mensagem de suporte enviada ainda.</p>`;

      const html = `<!doctype html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>DropCut Studio — Gestão de Licenças & Dispositivos</title>
<style>
  *{box-sizing:border-box}
  body{font-family:Segoe UI,system-ui,sans-serif;background:#111215;color:#F3F4F6;padding:22px;max-width:1180px;margin:auto;line-height:1.45}
  h1{margin:0 0 6px;font-size:22px;color:#FFFFFF}
  h2{margin:24px 0 12px;font-size:17px}
  .sub{color:#9CA3AF;font-size:12px}
  .stats{display:flex;flex-wrap:wrap;gap:12px;margin:16px 0}
  .stat{flex:1 1 180px;background:#16181D;border:1px solid #272B35;border-radius:8px;padding:12px 14px}
  .stat .num{font-size:22px;font-weight:800;color:#FBBF24}
  .panel{background:#16181D;border:1px solid #272B35;border-radius:10px;padding:16px;margin-bottom:20px}
  .form-row{display:flex;flex-wrap:wrap;gap:10px;align-items:flex-end}
  .field{display:flex;flex-direction:column;gap:4px;flex:1;min-width:160px}
  .field label{font-size:12px;color:#D1D5DB;font-weight:600}
  input,select{background:#111215;color:#FFFFFF;border:1px solid #333846;border-radius:7px;padding:9px 10px;font-size:13px}
  .btn{background:#F59E0B;color:#111215;border:none;border-radius:7px;padding:10px 18px;font-weight:800;cursor:pointer;font-size:13px}
  .btn:hover{background:#FBBF24}
  .table-wrap{overflow-x:auto;border:1px solid #272B35;border-radius:10px;background:#16181D}
  table{width:100%;border-collapse:collapse;min-width:780px}
  th,td{border-bottom:1px solid #272B35;padding:11px 13px;text-align:left;font-size:13px;vertical-align:middle}
  th{background:#131519;color:#FBBF24;font-size:11.5px;text-transform:uppercase;letter-spacing:.04em}
  code{background:#111215;border:1px solid #333846;padding:3px 7px;border-radius:6px;font-size:12.5px;color:#FBBF24;font-weight:700}
  .pill{display:inline-block;background:#232730;color:#E5E7EB;padding:3px 8px;border-radius:6px;font-size:11px;font-weight:700}
  .badge{display:inline-block;padding:4px 8px;border-radius:6px;font-size:11px;font-weight:700}
  .badge-ok{background:#064e3b;color:#6ee7b7}
  .badge-wait{background:#1e293b;color:#cbd5e1}
  .badge-bad{background:#7f1d1d;color:#fecaca}
  .actions{display:flex;flex-wrap:wrap;gap:5px;align-items:center}
  .btn-mini{background:#232730;color:#E5E7EB;border:1px solid #333846;border-radius:6px;padding:5px 9px;font-size:11px;cursor:pointer;font-weight:700}
  .btn-mini:hover{border-color:#F59E0B}
  .btn-accent{background:#261F12;border-color:#D97706;color:#FBBF24}
  .btn-warn{background:#451a03;border-color:#b45309;color:#fde68a}
  .btn-danger{background:#450a0a;border-color:#b91c1c;color:#fecaca}
  .dev-item{display:flex;justify-content:space-between;align-items:center;padding:8px 10px;border:1px solid #272B35;background:#16181D;border-radius:7px;margin-bottom:6px;gap:12px}
  .card{background:#16181D;border:1px solid #272B35;border-radius:8px;padding:14px;margin-bottom:10px}
  .fb-head{display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap}
  .msg{margin-top:10px;font-size:13px;color:#34D399;min-height:18px;white-space:pre-wrap}
</style>
</head>
<body>
  <h1>DropCut Studio — Licenças por E-mail &amp; Mapeamento de Computadores</h1>
  <p class="sub">Regra ativa: <b>1 computador conectado por vez</b>. Se um cliente tentar passar a conta para outra pessoa, o novo login derruba o computador anterior na hora. E-mail automático: <b>${emailConfigured ? "Ativo ✅" : "Manual (adicione RESEND_API_KEY para enviar e-mail automático)"}</b></p>

  <div class="stats">
    <div class="stat"><div class="num">${lifetimeCount} / 300</div><div class="sub">Vitalícios Fundadores</div></div>
    <div class="stat"><div class="num">${accounts.length}</div><div class="sub">Contas cadastradas</div></div>
    <div class="stat"><div class="num">${activeNowCount}</div><div class="sub">PCs ativos agora</div></div>
    <div class="stat"><div class="num">${totalMappedDevices}</div><div class="sub">PCs mapeados no histórico</div></div>
    <div class="stat"><div class="num">${totalSwitches}</div><div class="sub">Trocas de PC registradas</div></div>
  </div>

  <div class="panel">
    <div style="font-weight:800;margin-bottom:10px;color:#FBBF24;">Liberar Novo Cliente por E-mail</div>
    <div class="form-row">
      <div class="field">
        <label>E-mail do comprador *</label>
        <input id="new-email" type="email" placeholder="cliente@gmail.com">
      </div>
      <div class="field">
        <label>Nome do comprador</label>
        <input id="new-name" type="text" placeholder="Ex: João Silva">
      </div>
      <div class="field">
        <label>Senha inicial (vazio = gera automática)</label>
        <input id="new-pass" type="text" placeholder="Ex: Drop2026 ou automático">
      </div>
      <div class="field" style="max-width:200px">
        <label>Plano</label>
        <select id="new-plan">
          <option value="lifetime" ${lifetimeCount < MAX_FOUNDER_LIFETIME ? "selected" : ""}>Vitalício 100% (Primeiros 300)</option>
          <option value="annual" ${lifetimeCount >= MAX_FOUNDER_LIFETIME ? "selected" : ""}>Anual (365 dias)</option>
          <option value="monthly">Mensal (30 dias)</option>
          <option value="trial">Trial (48 horas)</option>
        </select>
      </div>
      <div class="field" style="max-width:170px">
        <label>Sistema</label>
        <select id="new-os">
          <option value="any" selected>Windows e Mac</option>
          <option value="win32">Somente Windows</option>
          <option value="darwin">Somente Mac</option>
        </select>
      </div>
      <button id="btn-create-acct" class="btn">Cadastrar &amp; Liberar</button>
    </div>
    <div id="status-msg" class="msg"></div>
  </div>

  <div class="table-wrap">
    <table>
      <thead>
        <tr><th>E-mail / Cliente</th><th>Plano</th><th>PC Ativo &amp; Trocas</th><th>Mapa de PCs &amp; Controles</th></tr>
      </thead>
      <tbody>
        ${accountsRowsHtml || '<tr><td colspan="4" class="sub">Nenhuma conta cadastrada ainda. Cadastre o 1º cliente acima!</td></tr>'}
      </tbody>
    </table>
  </div>

  <div class="panel" style="margin-top:20px">
    <div style="font-weight:800;margin-bottom:6px;color:#FBBF24;">Webhook Automático de Vendas (Kiwify / Hotmart / Make / Stripe)</div>
    <p class="sub" style="margin:0 0 8px;">Aponte o webhook de compra aprovada da sua plataforma para: <code>${escHtml(url.origin)}/api/webhook/sale?token=${escHtml(token)}</code> enviando JSON com <code>email</code> e <code>name</code> (ou payload padrão Kiwify/Hotmart).</p>
  </div>

  <div class="panel" style="margin-top:20px">
    <div style="font-weight:800;margin-bottom:6px">Publicar Atualização do Plugin</div>
    <div class="form-row">
      <div class="field" style="max-width:160px">
        <label>Versão</label>
        <input id="rel-ver" type="text" value="${escHtml(curRelease.version)}">
      </div>
      <div class="field">
        <label>Novidades desta atualização</label>
        <input id="rel-notes" type="text" value="${escHtml(curRelease.notes)}">
      </div>
    </div>
    <div class="form-row" style="margin-top:8px">
      <div class="field">
        <label>Link direto Windows (.exe)</label>
        <input id="rel-win" type="text" value="${escHtml(curRelease.winUrl)}">
      </div>
      <div class="field">
        <label>Link direto Mac (.dmg)</label>
        <input id="rel-mac" type="text" value="${escHtml(curRelease.macUrl)}">
      </div>
      <button id="btn-save-rel" class="btn">Publicar Atualização</button>
    </div>
  </div>

  <h2>Mensagens / Suporte (${feedbacks.length})</h2>
  ${feedbacksHtml}

<script>
(function() {
  var token = new URLSearchParams(window.location.search).get("token") || "";
  var msgEl = document.getElementById("status-msg");

  async function callAction(payload, reloadAfter) {
    msgEl.style.color = "#FBBF24";
    msgEl.textContent = "Processando...";
    try {
      var res = await fetch("/api/beta/admin/action?token=" + encodeURIComponent(token), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      });
      var data = await res.json();
      if (!res.ok || !data.ok) {
        msgEl.style.color = "#F87171";
        msgEl.textContent = data.error || "Erro ao executar ação.";
        return null;
      }
      if (reloadAfter) window.location.reload();
      return data;
    } catch (e) {
      msgEl.style.color = "#F87171";
      msgEl.textContent = "Falha de conexão com o servidor.";
      return null;
    }
  }

  document.getElementById("btn-create-acct").addEventListener("click", async function() {
    var email = document.getElementById("new-email").value.trim();
    var name = document.getElementById("new-name").value.trim();
    var password = document.getElementById("new-pass").value.trim();
    var plan = document.getElementById("new-plan").value;
    var expectedOs = document.getElementById("new-os").value;
    var res = await callAction({
      action: "create_account",
      email: email,
      name: name,
      password: password,
      plan: plan,
      expectedOs: expectedOs,
      sendEmail: true
    }, false);
    if (res) {
      msgEl.style.color = "#34D399";
      msgEl.textContent = "✅ Conta liberada (" + res.planLabel + ")! E-mail: " + res.email + " | Senha: " + res.password + (res.emailSent ? " (E-mail enviado!)" : " (Copie e envie para o cliente!)");
      setTimeout(function() { if (confirm("Conta criada!\\nE-mail: " + res.email + "\\nSenha: " + res.password + "\\n\\nRecarregar tabela?")) window.location.reload(); }, 100);
    }
  });

  document.querySelectorAll(".js-toggle-map").forEach(function(btn) {
    btn.addEventListener("click", function() {
      var id = btn.getAttribute("data-target");
      var row = document.getElementById(id);
      if (row) row.style.display = row.style.display === "none" ? "table-row" : "none";
    });
  });

  document.querySelectorAll(".js-pass").forEach(function(btn) {
    btn.addEventListener("click", function() {
      var email = btn.getAttribute("data-email");
      var np = prompt("Digite a NOVA SENHA para " + email + " (mínimo 4 caracteres):");
      if (!np || np.trim().length < 4) return;
      callAction({ action: "set_account_password", email: email, newPassword: np.trim() }, true);
    });
  });

  document.querySelectorAll(".js-otp").forEach(function(btn) {
    btn.addEventListener("click", async function() {
      var email = btn.getAttribute("data-email");
      var r = await callAction({ action: "send_account_otp", email: email }, false);
      if (r) {
        alert("Código de 6 dígitos para " + email + ": " + r.otp + (r.emailSent ? "\\n(Enviado também por e-mail!)" : "\\n(Envie ao cliente caso o e-mail automático esteja desligado)"));
      }
    });
  });

  document.querySelectorAll(".js-acct").forEach(function(btn) {
    btn.addEventListener("click", function() {
      var action = btn.getAttribute("data-action");
      var email = btn.getAttribute("data-email");
      if (action === "delete_account" && !confirm("Excluir permanentemente a conta " + email + "?")) return;
      if (action === "kick_account_device" && !confirm("Deslogar o computador ativo atual de " + email + "?")) return;
      callAction({ action: action, email: email }, true);
    });
  });

  document.getElementById("btn-save-rel").addEventListener("click", function() {
    callAction({
      action: "set_release",
      version: document.getElementById("rel-ver").value.trim() || "1.3.0",
      notes: document.getElementById("rel-notes").value.trim(),
      winUrl: document.getElementById("rel-win").value.trim(),
      macUrl: document.getElementById("rel-mac").value.trim()
    }, true);
  });

  document.querySelectorAll(".js-del-fb").forEach(function(btn) {
    btn.addEventListener("click", function() {
      var id = btn.getAttribute("data-id");
      if (!confirm("Apagar esta mensagem?")) return;
      callAction({ action: "delete_feedback", id: id }, true);
    });
  });
})();
</script>
</body>
</html>`;

      return new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
    }

    return json({ error: "Not found" }, 404);
  },
};
