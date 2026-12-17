/**
 * DropCut Beta Gate & Feedback Worker (Cloudflare Workers + KV)
 * - Flexible keys (Windows or Mac by default, or OS-locked if chosen)
 * - Hardware UUID binding on 1st activation + server-clock trial countdown
 * - Full Web Admin Manager at GET /api/beta/admin?token=<ADMIN_TOKEN>
 * - Collects in-plugin Feedback & forwards optional Webhook
 */

const DEFAULT_TRIAL_HOURS = 48;
const KV_CATALOG_KEY = "cfg:keys";
const KV_RELEASE_KEY = "cfg:release";

const DEFAULT_RELEASE = {
  version: "1.2.0",
  notes: "Versao Oficial de Lancamento DropCut Studio v1.2.0: Auto Edit IA preciso + Decupagem Completa + Apagar brutos, Multicam ate 50 cameras HQ 12kHz, e Update 1-Clique Win/Mac.",
  winUrl: "https://github.com/rogerdublador-dotcom/dropcut-beta/releases/download/v1.2.0/DropCut-Setup-Win64.exe",
  macUrl: "https://github.com/rogerdublador-dotcom/dropcut-beta/releases/download/v1.2.0/DropCut-Mac.dmg",
};

const DEFAULT_KEYS = {
  "DCW1-8F3K9A": { label: "Vaga Beta 1", expectedOs: "any", hours: 48 },
  "DCW2-4P7M2Q": { label: "Vaga Beta 2", expectedOs: "any", hours: 48 },
  "DCM1-9X2R5T": { label: "Vaga Beta 3", expectedOs: "any", hours: 48 },
  "DCM2-6L8V3N": { label: "Vaga Beta 4", expectedOs: "any", hours: 48 },
  "DCM3-7H4Z2W": { label: "Vaga Beta 5", expectedOs: "any", hours: 48 },
};

function corsHeaders() {
  return {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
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

function generateBetaCode() {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  let out = "DC-";
  for (let i = 0; i < bytes.length; i++) {
    out += alphabet[bytes[i] % alphabet.length];
  }
  return out;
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
      // fallback to DEFAULT_KEYS
    }
  }
  const cloned = JSON.parse(JSON.stringify(initial));
  await kv.put(KV_CATALOG_KEY, JSON.stringify(cloned));
  return cloned;
}

function normalizeOs(raw) {
  const v = String(raw || "any").trim().toLowerCase();
  if (v === "win32" || v === "windows" || v === "win") return "win32";
  if (v === "darwin" || v === "mac" || v === "macos") return "darwin";
  return "any";
}

function osLabel(osCode) {
  if (osCode === "win32") return "Windows";
  if (osCode === "darwin") return "Mac";
  return "Win / Mac";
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

    const catalog = await getKeysCatalog(env, kv);
    const now = Date.now();

    if (request.method === "POST" && pathname === "/api/beta/activate") {
      const body = await request.json().catch(() => ({}));
      const code = String(body.code || "").trim().toUpperCase();
      const machineId = String(body.machineId || "").trim();
      const testerName = String(body.testerName || "").trim().slice(0, 60);
      const platform = String(body.platform || "").trim();

      if (!code || !machineId) {
        return json({ ok: false, error: "Informe o código de acesso e identificador da máquina." }, 400);
      }

      if (env.OWNER_KEY && code === String(env.OWNER_KEY).trim().toUpperCase()) {
        return json({
          ok: true,
          valid: true,
          expired: false,
          owner: true,
          code,
          testerLabel: testerName || "Roger Henrique (Owner)",
          activatedAt: now,
          expiresAt: now + 365 * 24 * 3600 * 1000,
          remainingMs: 365 * 24 * 3600 * 1000,
        });
      }

      const spec = catalog[code];
      if (!spec) {
        return json({ ok: false, valid: false, error: "Código Beta inválido. Verifique com Roger Henrique." }, 403);
      }

      const expectedOs = normalizeOs(spec.expectedOs);
      if (expectedOs !== "any" && platform && expectedOs !== platform) {
        const osName = expectedOs === "darwin" ? "Mac (macOS)" : "Windows";
        return json(
          {
            ok: false,
            valid: false,
            error: `Este código é exclusivo para ${osName}. Peça o código correto ao Roger.`,
          },
          403
        );
      }

      const storageKey = `lic:${code}`;
      let rec = await kv.get(storageKey, "json");
      if (!rec) {
        const hours = Math.max(1, Number(spec.hours || DEFAULT_TRIAL_HOURS));
        const durMs = hours * 3600 * 1000;
        rec = {
          code,
          label: spec.label || code,
          testerName: testerName || spec.label || code,
          platform,
          machineId,
          activatedAt: now,
          expiresAt: now + durMs,
          revoked: false,
        };
        await kv.put(storageKey, JSON.stringify(rec));
      } else {
        if (rec.revoked) {
          return json({ ok: false, valid: false, expired: true, error: "Este acesso Beta foi revogado pelo administrador." }, 403);
        }
        if (rec.machineId && rec.machineId !== machineId) {
          return json(
            {
              ok: false,
              valid: false,
              error: "Este código Beta já está vinculado a outro computador.",
            },
            403
          );
        }
        let changed = false;
        if (!rec.machineId && machineId) {
          rec.machineId = machineId;
          rec.platform = platform || rec.platform;
          changed = true;
        }
        if (testerName && testerName !== rec.testerName) {
          rec.testerName = testerName;
          changed = true;
        }
        if (changed) {
          await kv.put(storageKey, JSON.stringify(rec));
        }
      }

      const remainingMs = Math.max(0, Number(rec.expiresAt) - now);
      if (remainingMs <= 0) {
        return json(
          {
            ok: false,
            valid: false,
            expired: true,
            code,
            testerLabel: rec.testerName || rec.label,
            activatedAt: rec.activatedAt,
            expiresAt: rec.expiresAt,
            remainingMs: 0,
            error: "Seu período de teste expirou! Obrigado por testar — envie seu feedback abaixo.",
          },
          403
        );
      }

      return json({
        ok: true,
        valid: true,
        expired: false,
        code,
        testerLabel: rec.testerName || rec.label,
        activatedAt: rec.activatedAt,
        expiresAt: rec.expiresAt,
        remainingMs,
      });
    }

    if (request.method === "POST" && pathname === "/api/beta/verify") {
      const body = await request.json().catch(() => ({}));
      const code = String(body.code || "").trim().toUpperCase();
      const machineId = String(body.machineId || "").trim();

      if (env.OWNER_KEY && code === String(env.OWNER_KEY).trim().toUpperCase()) {
        return json({
          ok: true,
          valid: true,
          expired: false,
          owner: true,
          code,
          remainingMs: 365 * 24 * 3600 * 1000,
          expiresAt: now + 365 * 24 * 3600 * 1000,
        });
      }

      if (!code || !catalog[code]) {
        return json({ ok: true, valid: false, expired: true, error: "Código removido ou inválido." });
      }

      const rec = await kv.get(`lic:${code}`, "json");
      if (!rec) {
        return json({ ok: true, valid: false, expired: false, error: "Aguardando ativação." });
      }
      if (rec.revoked || (rec.machineId && machineId && rec.machineId !== machineId)) {
        return json({
          ok: true,
          valid: false,
          expired: true,
          error: "Acesso revogado ou usado em outro computador.",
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

    if (request.method === "POST" && pathname === "/api/beta/feedback") {
      const body = await request.json().catch(() => ({}));
      const code = String(body.code || "ANON").trim().toUpperCase();
      const testerName = String(body.testerName || code).trim().slice(0, 60);
      const platform = String(body.platform || "unknown").slice(0, 32);
      const category = String(body.category || "Geral").slice(0, 48);
      const rating = Math.max(1, Math.min(5, Number(body.rating || 5)));
      const message = String(body.message || "").trim().slice(0, 3000);
      const premiereVersion = String(body.premiereVersion || "").slice(0, 40);

      if (!message) {
        return json({ ok: false, error: "Escreva sua sugestão ou feedback antes de enviar." }, 400);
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
              content: `**DropCut Beta Feedback** (${rating}★)\n**Testador:** ${testerName} (\`${code}\`)\n**SO:** ${platform} | **Categoria:** ${category}\n**Mensagem:**\n${message}`,
            }),
          });
        } catch {
          // Do not fail user feedback if webhook fails
        }
      }

      return json({ ok: true, id: fbId, savedAt: entry.createdIso });
    }

    if (request.method === "GET" && pathname === "/api/beta/version") {
      const storedRel = await kv.get(KV_RELEASE_KEY, "json");
      const rel = storedRel && typeof storedRel === "object" ? { ...DEFAULT_RELEASE, ...storedRel } : DEFAULT_RELEASE;
      return json({ ok: true, ...rel });
    }

    if (request.method === "POST" && pathname === "/api/beta/admin/action") {
      const token = url.searchParams.get("token") || request.headers.get("x-admin-token") || "";
      if (!env.ADMIN_TOKEN || token !== env.ADMIN_TOKEN) {
        return json({ ok: false, error: "Token de admin inválido." }, 401);
      }

      const body = await request.json().catch(() => ({}));
      const action = String(body.action || "").trim();

      if (action === "generate") {
        const label = String(body.label || "Cliente PRO").trim().slice(0, 60) || "Cliente PRO";
        const expectedOs = normalizeOs(body.expectedOs || "any");
        const hours = Math.max(1, Math.min(24 * 365 * 100, Math.round(Number(body.hours || 24 * 365 * 100))));
        const enforceCap = body.enforceCap === true;

        if (enforceCap && Object.keys(catalog).length >= 5) {
          return json(
            {
              ok: false,
              error: "Limite de 5 vagas atingido! Desmarque a trava de limite para liberar mais licenças.",
            },
            400
          );
        }

        let newCode = generateBetaCode();
        while (catalog[newCode]) {
          newCode = generateBetaCode();
        }
        catalog[newCode] = { label, expectedOs, hours, createdAt: now };
        await kv.put(KV_CATALOG_KEY, JSON.stringify(catalog));
        return json({ ok: true, code: newCode, spec: catalog[newCode] });
      }

      if (action === "delete_feedback") {
        const fbId = String(body.id || "").trim();
        if (!fbId.startsWith("fb:")) {
          return json({ ok: false, error: "ID de feedback inválido." }, 400);
        }
        await kv.delete(fbId);
        return json({ ok: true });
      }

      if (action === "set_release") {
        const version = String(body.version || "1.0.1").trim().slice(0, 32) || "1.0.1";
        const notes = String(body.notes || "").trim().slice(0, 600);
        const winUrl = String(body.winUrl || "").trim().slice(0, 600);
        const macUrl = String(body.macUrl || "").trim().slice(0, 600);
        const nextRel = { version, notes, winUrl, macUrl, updatedAt: now };
        await kv.put(KV_RELEASE_KEY, JSON.stringify(nextRel));
        return json({ ok: true, release: nextRel });
      }

      const code = String(body.code || "").trim().toUpperCase();
      if (!code || !catalog[code]) {
        return json({ ok: false, error: "Código não encontrado no catálogo." }, 404);
      }

      if (action === "extend") {
        const addHours = Math.max(1, Math.min(24 * 365, Math.round(Number(body.hours || 24))));
        const rec = await kv.get(`lic:${code}`, "json");
        if (!rec) {
          catalog[code].hours = Number(catalog[code].hours || 48) + addHours;
          await kv.put(KV_CATALOG_KEY, JSON.stringify(catalog));
          return json({ ok: true, message: `+${addHours}h adicionadas ao código (total: ${catalog[code].hours}h após 1ª ativação).` });
        }
        const baseTime = Math.max(now, Number(rec.expiresAt || now));
        rec.expiresAt = baseTime + addHours * 3600 * 1000;
        rec.revoked = false;
        await kv.put(`lic:${code}`, JSON.stringify(rec));
        return json({ ok: true, expiresAt: rec.expiresAt });
      }

      if (action === "set_os") {
        catalog[code].expectedOs = normalizeOs(body.expectedOs || "any");
        await kv.put(KV_CATALOG_KEY, JSON.stringify(catalog));
        return json({ ok: true, expectedOs: catalog[code].expectedOs });
      }

      if (action === "reset_machine") {
        const rec = await kv.get(`lic:${code}`, "json");
        if (rec) {
          rec.machineId = "";
          rec.platform = "";
          await kv.put(`lic:${code}`, JSON.stringify(rec));
        }
        return json({ ok: true });
      }

      if (action === "revoke" || action === "restore") {
        const isRevoke = action === "revoke";
        let rec = await kv.get(`lic:${code}`, "json");
        if (!rec) {
          const durMs = Math.max(1, Number(catalog[code].hours || 48)) * 3600 * 1000;
          rec = {
            code,
            label: catalog[code].label || code,
            testerName: catalog[code].label || code,
            platform: "",
            machineId: "",
            activatedAt: now,
            expiresAt: now + durMs,
            revoked: isRevoke,
          };
        } else {
          rec.revoked = isRevoke;
        }
        await kv.put(`lic:${code}`, JSON.stringify(rec));
        return json({ ok: true, revoked: isRevoke });
      }

      if (action === "delete") {
        delete catalog[code];
        await kv.put(KV_CATALOG_KEY, JSON.stringify(catalog));
        await kv.delete(`lic:${code}`);
        return json({ ok: true });
      }

      return json({ ok: false, error: "Ação desconhecida." }, 400);
    }

    if (request.method === "GET" && pathname === "/api/beta/admin") {
      const token = url.searchParams.get("token") || "";
      if (!env.ADMIN_TOKEN || token !== env.ADMIN_TOKEN) {
        return json({ error: "Token de admin inválido." }, 401);
      }

      const licenses = [];
      let activeCount = 0;
      let unusedCount = 0;
      let expiredOrRevokedCount = 0;

      for (const code of Object.keys(catalog)) {
        const spec = catalog[code];
        const rec = await kv.get(`lic:${code}`, "json");
        const hours = Number(spec.hours || 24 * 365 * 100);
        const isLifetime = hours >= 24 * 365 * 10;
        let state = "unused";
        let status = isLifetime ? "Não usado (Vitalício)" : `Não usado (${hours >= 48 ? Math.round(hours / 24) + "d" : hours + "h"} ao ativar)`;

        if (rec) {
          if (rec.revoked) {
            state = "revoked";
            status = "Revogado";
            expiredOrRevokedCount++;
          } else if (now >= Number(rec.expiresAt || 0)) {
            state = "expired";
            status = "Expirado";
            expiredOrRevokedCount++;
          } else {
            state = "active";
            const remHrs = (Number(rec.expiresAt) - now) / 3600000;
            status = remHrs >= 24 * 365 * 10
              ? "Ativo (Vitalício)"
              : remHrs >= 48
                ? `Ativo (${Math.round(remHrs / 24)}d restantes)`
                : `Ativo (${remHrs.toFixed(1)}h restantes)`;
            activeCount++;
          }
        } else {
          unusedCount++;
        }

        licenses.push({
          code,
          spec: { ...spec, expectedOs: normalizeOs(spec.expectedOs), hours },
          record: rec,
          state,
          status,
        });
      }

      const storedRel = await kv.get(KV_RELEASE_KEY, "json");
      const curRelease = storedRel && typeof storedRel === "object" ? { ...DEFAULT_RELEASE, ...storedRel } : DEFAULT_RELEASE;

      const fbList = await kv.list({ prefix: "fb:", limit: 200 });
      const feedbacks = [];
      for (const k of fbList.keys) {
        const item = await kv.get(k.name, "json");
        if (item) feedbacks.push(item);
      }
      feedbacks.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));

      if (url.searchParams.get("format") === "json") {
        return json({ ok: true, licenses, feedbacks, release: curRelease, stats: { total: licenses.length, activeCount, unusedCount, expiredOrRevokedCount } });
      }

      const rowsHtml = licenses
        .map((l) => {
          const expectedOs = l.spec.expectedOs;
          const badgeClass =
            l.state === "active"
              ? "badge-ok"
              : l.state === "unused"
                ? "badge-wait"
                : "badge-bad";
          const pcShort = l.record?.machineId ? `${l.record.machineId.slice(0, 8)}…` : "—";
          const actualOs = l.record?.platform ? (l.record.platform === "darwin" ? "Mac" : l.record.platform === "win32" ? "Windows" : l.record.platform) : "—";
          const actStr = l.record?.activatedAt ? new Date(l.record.activatedAt).toLocaleString("pt-BR") : "Aguardando 1º login";
          const toggleAction = l.record?.revoked ? "restore" : "revoke";
          const toggleText = l.record?.revoked ? "Reativar" : "Revogar";

          return `<tr>
            <td>
              <div class="code-box">
                <code>${escHtml(l.code)}</code>
                <button class="btn-mini js-copy" data-code="${escHtml(l.code)}" title="Copiar código">Copiar</button>
              </div>
            </td>
            <td>
              <b>${escHtml(l.record?.testerName || l.spec.label)}</b>
              <div class="sub">${escHtml(l.spec.label)}${l.record?.machineId ? ` • PC: ${escHtml(pcShort)}` : ""}</div>
            </td>
            <td>
              <span class="pill">${escHtml(osLabel(expectedOs))}</span>
              ${l.record?.platform ? `<div class="sub">Usado em: ${escHtml(actualOs)}</div>` : ""}
            </td>
            <td>
              <span class="badge ${badgeClass}">${escHtml(l.status)}</span>
              <div class="sub">${escHtml(actStr)}</div>
            </td>
            <td>
              <div class="actions">
                <button class="btn-mini btn-accent js-act" data-action="extend" data-code="${escHtml(l.code)}" data-hours="24">+24h</button>
                <button class="btn-mini btn-accent js-act" data-action="extend" data-code="${escHtml(l.code)}" data-hours="48">+48h</button>
                <button class="btn-mini js-act" data-action="reset_machine" data-code="${escHtml(l.code)}" title="Liberar para usar em outro PC">Reset PC</button>
                <button class="btn-mini btn-warn js-act" data-action="${toggleAction}" data-code="${escHtml(l.code)}">${toggleText}</button>
                <button class="btn-mini btn-danger js-act" data-action="delete" data-code="${escHtml(l.code)}" title="Apagar vaga">Excluir</button>
              </div>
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
          .join("") || `<p class="sub">Nenhum feedback enviado ainda.</p>`;

      const html = `<!doctype html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>DropCut Studio — Painel Comercial de Licenças</title>
<style>
  *{box-sizing:border-box}
  body{font-family:Segoe UI,system-ui,sans-serif;background:#070b14;color:#f8fafc;padding:20px;max-width:1100px;margin:auto;line-height:1.45}
  h1{margin:0 0 6px;font-size:22px}
  h2{margin:24px 0 12px;font-size:17px}
  .sub{color:#94a3b8;font-size:12px}
  .stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:12px;margin:16px 0}
  .stat{background:#0f172a;border:1px solid #1e293b;border-radius:10px;padding:12px 14px}
  .stat .num{font-size:22px;font-weight:700;color:#38bdf8}
  .panel{background:#0f172a;border:1px solid #1e293b;border-radius:12px;padding:16px;margin-bottom:20px}
  .form-row{display:flex;flex-wrap:wrap;gap:10px;align-items:flex-end}
  .field{display:flex;flex-direction:column;gap:4px;flex:1;min-width:160px}
  .field label{font-size:12px;color:#cbd5e1}
  input,select{background:#020617;color:#f8fafc;border:1px solid #334155;border-radius:8px;padding:8px 10px;font-size:13px}
  .btn{background:#0284c7;color:#fff;border:none;border-radius:8px;padding:9px 16px;font-weight:600;cursor:pointer;font-size:13px}
  .btn:hover{background:#0369a1}
  .table-wrap{overflow-x:auto;border:1px solid #1e293b;border-radius:12px;background:#0f172a}
  table{width:100%;border-collapse:collapse;min-width:740px}
  th,td{border-bottom:1px solid #1e293b;padding:10px 12px;text-align:left;font-size:13px;vertical-align:middle}
  th{background:#0b1324;color:#38bdf8;font-size:12px;text-transform:uppercase;letter-spacing:.03em}
  code{background:#020617;border:1px solid #334155;padding:4px 8px;border-radius:6px;font-size:13px;color:#facc15;font-weight:700}
  .code-box{display:flex;align-items:center;gap:6px}
  .pill{display:inline-block;background:#1e293b;color:#e2e8f0;padding:3px 8px;border-radius:999px;font-size:11px;font-weight:600}
  .badge{display:inline-block;padding:3px 8px;border-radius:6px;font-size:11px;font-weight:700}
  .badge-ok{background:#064e3b;color:#6ee7b7}
  .badge-wait{background:#1e3a8a;color:#93c5fd}
  .badge-bad{background:#7f1d1d;color:#fca5a5}
  .actions{display:flex;flex-wrap:wrap;gap:5px;align-items:center}
  .btn-mini{background:#1e293b;color:#e2e8f0;border:1px solid #334155;border-radius:6px;padding:4px 8px;font-size:11px;cursor:pointer;font-weight:600}
  .btn-mini:hover{background:#334155}
  .btn-accent{background:#0c4a6e;border-color:#0284c7;color:#bae6fd}
  .btn-warn{background:#451a03;border-color:#b45309;color:#fde68a}
  .btn-danger{background:#450a0a;border-color:#b91c1c;color:#fecaca}
  .card{background:#0f172a;border:1px solid #1e293b;border-radius:10px;padding:14px;margin-bottom:10px}
  .fb-head{display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap}
  .msg{margin-top:10px;font-size:13px;color:#38bdf8;min-height:18px}
</style>
</head>
<body>
  <h1>DropCut Studio — Controle de Licenças &amp; Suporte</h1>
  <p class="sub">Cada chave trava automaticamente no 1º computador ativado. Use &quot;Reset PC&quot; caso um cliente troque de máquina.</p>

  <div class="stats">
    <div class="stat"><div class="num">${licenses.length}</div><div class="sub">Licenças emitidas</div></div>
    <div class="stat"><div class="num">${activeCount}</div><div class="sub">Ativas agora</div></div>
    <div class="stat"><div class="num">${unusedCount}</div><div class="sub">Aguardando 1º uso</div></div>
    <div class="stat"><div class="num">${feedbacks.length}</div><div class="sub">Mensagens recebidas</div></div>
  </div>

  <div class="panel">
    <div style="font-weight:700;margin-bottom:10px">Gerar Nova Chave de Licença</div>
    <div class="form-row">
      <div class="field">
        <label>Nome / E-mail do cliente</label>
        <input id="new-label" type="text" placeholder="Ex: João Silva (joao@email.com)">
      </div>
      <div class="field" style="max-width:210px">
        <label>Sistema operacional</label>
        <select id="new-os">
          <option value="any" selected>Qualquer (Windows ou Mac)</option>
          <option value="win32">Somente Windows</option>
          <option value="darwin">Somente Mac</option>
        </select>
      </div>
      <div class="field" style="max-width:210px">
        <label>Plano / Validade</label>
        <select id="new-hours">
          <option value="876000" selected>Vitalício (Permanente)</option>
          <option value="8760">Anual (365 dias)</option>
          <option value="720">Mensal (30 dias)</option>
          <option value="168">7 dias (Trial)</option>
          <option value="48">48 horas (Demonstração)</option>
        </select>
      </div>
      <button id="btn-gen" class="btn">Gerar Licença</button>
    </div>
    <label style="display:none;align-items:center;gap:6px;margin-top:10px;font-size:12px;color:#cbd5e1;cursor:pointer">
      <input id="cap-5" type="checkbox"> Limitar a 5 chaves
    </label>
    <div id="status-msg" class="msg"></div>
  </div>

  <div class="table-wrap">
    <table>
      <thead>
        <tr><th>Chave</th><th>Cliente</th><th>Sistema</th><th>Status</th><th>Controles</th></tr>
      </thead>
      <tbody>
        ${rowsHtml || '<tr><td colspan="5" class="sub">Nenhuma vaga cadastrada. Gere um código acima.</td></tr>'}
      </tbody>
    </table>
  </div>

  <div class="panel" style="margin-top:20px">
    <div style="font-weight:700;margin-bottom:6px">Publicar Atualização (Aparece direto dentro do Plugin!)</div>
    <p class="sub" style="margin:0 0 10px">Quando você lançar uma nova versão (ex: <code>1.0.2</code>), suba o instalador no Drive/Dropbox/GitHub e cole o link abaixo. Todos os plugins avisam e baixam na hora!</p>
    <div class="form-row">
      <div class="field" style="max-width:160px">
        <label>Versão (ex: 1.0.2)</label>
        <input id="rel-ver" type="text" value="${escHtml(curRelease.version)}">
      </div>
      <div class="field">
        <label>Novidades desta atualização</label>
        <input id="rel-notes" type="text" value="${escHtml(curRelease.notes)}" placeholder="Ex: Correções e novos presets">
      </div>
    </div>
    <div class="form-row" style="margin-top:8px">
      <div class="field">
        <label>Link direto do Instalador Windows (.exe)</label>
        <input id="rel-win" type="text" value="${escHtml(curRelease.winUrl)}" placeholder="https://...">
      </div>
      <div class="field">
        <label>Link direto do Instalador Mac (.dmg)</label>
        <input id="rel-mac" type="text" value="${escHtml(curRelease.macUrl)}" placeholder="https://...">
      </div>
      <button id="btn-save-rel" class="btn">Publicar Atualização</button>
    </div>
  </div>

  <h2>Feedbacks Recebidos (${feedbacks.length})</h2>
  ${feedbacksHtml}

<script>
(function() {
  var token = new URLSearchParams(window.location.search).get("token") || "";
  var msgEl = document.getElementById("status-msg");

  async function callAction(payload) {
    msgEl.textContent = "Processando...";
    try {
      var res = await fetch("/api/beta/admin/action?token=" + encodeURIComponent(token), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      });
      var data = await res.json();
      if (!res.ok || !data.ok) {
        msgEl.style.color = "#f87171";
        msgEl.textContent = data.error || "Erro ao executar ação.";
        return;
      }
      window.location.reload();
    } catch (e) {
      msgEl.style.color = "#f87171";
      msgEl.textContent = "Falha de conexão com o servidor.";
    }
  }

  document.getElementById("btn-gen").addEventListener("click", function() {
    var label = document.getElementById("new-label").value.trim() || "Cliente PRO";
    var expectedOs = document.getElementById("new-os").value;
    var hours = Number(document.getElementById("new-hours").value || 876000);
    var enforceCap = false;
    callAction({ action: "generate", label: label, expectedOs: expectedOs, hours: hours, enforceCap: enforceCap });
  });

  document.getElementById("btn-save-rel").addEventListener("click", function() {
    callAction({
      action: "set_release",
      version: document.getElementById("rel-ver").value.trim() || "1.0.1",
      notes: document.getElementById("rel-notes").value.trim(),
      winUrl: document.getElementById("rel-win").value.trim(),
      macUrl: document.getElementById("rel-mac").value.trim()
    });
  });

  document.querySelectorAll(".js-copy").forEach(function(btn) {
    btn.addEventListener("click", async function() {
      var code = btn.getAttribute("data-code");
      try {
        await navigator.clipboard.writeText(code);
        var old = btn.textContent;
        btn.textContent = "Copiado!";
        setTimeout(function() { btn.textContent = old; }, 1400);
      } catch (e) {
        prompt("Copie o código:", code);
      }
    });
  });

  document.querySelectorAll(".js-act").forEach(function(btn) {
    btn.addEventListener("click", function() {
      var action = btn.getAttribute("data-action");
      var code = btn.getAttribute("data-code");
      var hours = Number(btn.getAttribute("data-hours") || 24);
      if (action === "delete" && !confirm("Excluir o código " + code + " e liberar a vaga?")) return;
      if (action === "reset_machine" && !confirm("Liberar " + code + " para ser usado em outro computador?")) return;
      callAction({ action: action, code: code, hours: hours });
    });
  });

  document.querySelectorAll(".js-del-fb").forEach(function(btn) {
    btn.addEventListener("click", function() {
      var id = btn.getAttribute("data-id");
      if (!confirm("Apagar este feedback?")) return;
      callAction({ action: "delete_feedback", id: id });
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
