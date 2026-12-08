/**
 * Built-in local activation, offline packs setup & welcome portal served at
 * http://127.0.0.1:48720/activate (used by macOS installer & desktop launcher).
 */
export function renderLocalActivatePage(): string {
  return `<!doctype html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>DropCut Beta v1.0 by @rogerhenriqueofficial</title>
<style>
  *{box-sizing:border-box}
  @keyframes glowPulse{0%,100%{box-shadow:0 24px 60px rgba(0,0,0,.6),0 0 28px rgba(34,211,238,.14)}50%{box-shadow:0 24px 60px rgba(0,0,0,.65),0 0 42px rgba(124,58,237,.24)}}
  body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:24px;
    background:radial-gradient(circle at top,#101d36 0%,#060911 72%);color:#f8fafc;
    font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif}
  .card{width:100%;max-width:560px;background:#0b1120;border:1px solid #24324d;border-radius:18px;
    padding:26px;animation:glowPulse 4s ease-in-out infinite}
  .badge{display:inline-block;padding:4px 11px;border-radius:999px;font-size:11px;font-weight:800;
    background:linear-gradient(90deg,#0c4a6e,#3b0764);color:#7dd3fc;letter-spacing:.05em;margin-bottom:10px}
  h1{margin:0 0 6px;font-size:23px}
  p.sub{margin:0 0 16px;color:#94a3b8;font-size:13px;line-height:1.5}
  label{display:block;font-size:12px;color:#cbd5e1;margin:11px 0 5px;font-weight:600}
  input,select,textarea{width:100%;background:#060a14;color:#f8fafc;border:1px solid #334155;
    border-radius:9px;padding:10px 12px;font-size:13.5px;outline:none}
  input:focus,select:focus,textarea:focus{border-color:#22d3ee}
  .btn{width:100%;margin-top:14px;background:linear-gradient(135deg,#0ea5e9,#7c3aed);color:#fff;
    border:none;border-radius:10px;padding:12px;font-size:14px;font-weight:700;cursor:pointer}
  .btn:disabled{opacity:.6;cursor:wait}
  .btn-sec{background:#1e293b;margin-top:10px}
  .box{margin-top:12px;padding:12px 14px;border-radius:10px;font-size:13px;line-height:1.5}
  .ok{background:#052e23;border:1px solid #10b981;color:#a7f3d0}
  .err{background:#3f0d12;border:1px solid #ef4444;color:#fecaca}
  .info{background:#0f172a;border:1px solid #334155;color:#cbd5e1}
  .feat-grid{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin:12px 0 16px}
  .feat-pill{background:#070c17;border:1px solid #1e293b;border-radius:9px;padding:8px 10px;font-size:12px;color:#cbd5e1}
  .feat-pill b{color:#38bdf8;display:block;font-size:12.5px}
  .chk-row{display:flex;align-items:flex-start;gap:9px;background:#070c17;border:1px solid #1e293b;border-radius:10px;padding:10px;margin-top:8px;font-size:12.5px;cursor:pointer}
  .chk-row input{width:auto;margin-top:2px}
  .hide{display:none}
</style>
</head>
<body>
  <div class="card">
    <span class="badge">DROPCUT BETA v1.0 &bull; BY @ROGERHENRIQUEOFFICIAL</span>
    <h1>Bem-vindo ao DropCut Studio!</h1>
    <p class="sub">Tudo pronto para turbinar suas edições no <b>Adobe Premiere Pro</b>. Ative abaixo ou configure sua biblioteca offline em 1 clique.</p>

    <div class="feat-grid">
      <div class="feat-pill"><b>Auto Edit IA</b>Decupagem, melhores takes e cortes no ritmo</div>
      <div class="feat-pill"><b>Stems IA &amp; BPM</b>Separa voz/bateria/baixo + grade musical</div>
      <div class="feat-pill"><b>SFX, FX &amp; Overlays</b>Biblioteca offline/online + sua própria pasta</div>
      <div class="feat-pill"><b>Speed Studio &amp; LUTs</b>Rampas de velocidade, Multicam e Rotação IA</div>
    </div>

    <div id="view-login">
      <label for="inp-name">Seu Nome</label>
      <input id="inp-name" type="text" placeholder="Ex: João Silva">
      <label for="inp-code">Código de Acesso Beta</label>
      <input id="inp-code" type="text" placeholder="Ex: DCW1-8F3K9A ou DC-XXXXXX" style="text-transform:uppercase;font-weight:700;letter-spacing:.05em">
      <button id="btn-activate" class="btn">Ativar Acesso v1.0 &amp; Liberar Premiere</button>
    </div>

    <div id="view-active" class="hide">
      <div class="box ok" id="active-summary"></div>

      <div style="margin-top:14px;font-weight:700;font-size:14px">2ª Etapa — Packs Offline &amp; Pastas (opcional)</div>
      <p class="sub" style="margin:3px 0 8px">Se não quiser configurar agora, basta abrir o plugin e escolher sua pasta lá dentro.</p>

      <label class="chk-row">
        <input id="chk-sfx" type="checkbox" checked>
        <span><b>Pack de SFX Offline</b> — garantir biblioteca de impactos, risers, fogos, CO2 e drops pronta sem internet</span>
      </label>
      <label class="chk-row">
        <input id="chk-ov" type="checkbox">
        <span><b>Overlays 1080p Offline</b> — preparar todos os 8 overlays cinematográficos localmente</span>
      </label>

      <label for="dir-sfx">Pasta própria de SFX (opcional)</label>
      <input id="dir-sfx" type="text" placeholder="Ex: /Users/voce/Meus_SFX (ou deixe em branco)">
      <label for="dir-ov">Pasta própria de Overlays (opcional)</label>
      <input id="dir-ov" type="text" placeholder="Ex: /Users/voce/Meus_Overlays (ou deixe em branco)">

      <button id="btn-save-packs" class="btn">Salvar Preferências &amp; Preparar Biblioteca</button>

      <div class="box info" style="margin-top:12px">
        <b>Abrir manualmente no Adobe Premiere Pro:</b><br>
        Acesse <code>Janela → Extensões (ou Plugins) → DropCut</code>
      </div>

      <hr style="border:none;border-top:1px solid #1e293b;margin:16px 0">
      <div style="font-weight:700;font-size:13.5px;margin-bottom:4px">Enviar Feedback rápido para @rogerhenriqueofficial</div>
      <select id="fb-cat" style="margin-bottom:6px">
        <option value="Geral">Opinião Geral</option>
        <option value="Bug">Reportar Bug / Erro</option>
        <option value="Sugestao">Sugestão de Melhoria</option>
        <option value="Performance">Velocidade / Desempenho</option>
      </select>
      <textarea id="fb-msg" rows="2" placeholder="Conte o que achou ou sugestões..."></textarea>
      <button id="btn-fb" class="btn btn-sec">Enviar Feedback</button>
    </div>

    <div id="msg-box" class="box hide"></div>
  </div>

<script>
(function(){
  var msgBox = document.getElementById("msg-box");
  var viewLogin = document.getElementById("view-login");
  var viewActive = document.getElementById("view-active");
  var activeSummary = document.getElementById("active-summary");

  function showMsg(text, kind) {
    msgBox.textContent = text;
    msgBox.className = "box " + (kind === "ok" ? "ok" : kind === "err" ? "err" : "info");
  }

  function renderStatus(st) {
    if (st && st.authenticated && !st.expired) {
      viewLogin.classList.add("hide");
      viewActive.classList.remove("hide");
      var hrs = st.owner ? "Ilimitado (Dono)" : (Math.max(0, st.remainingMs || 0) / 3600000).toFixed(1) + "h restantes";
      activeSummary.innerHTML = "✅ <b>DropCut v1.0 liberado neste computador!</b><br>Testador: <b>" +
        (st.testerLabel || st.testerName || st.code || "Beta") + "</b> &bull; Tempo restante: <b>" + hrs + "</b>";
    } else {
      viewLogin.classList.remove("hide");
      viewActive.classList.add("hide");
      if (st && st.expired) {
        showMsg(st.error || "Seu período de teste expirou. Peça um novo código para @rogerhenriqueofficial.", "err");
      }
    }
  }

  async function refresh() {
    try {
      var res = await fetch("/api/v1/beta/status");
      var st = await res.json();
      renderStatus(st);
      var pr = await fetch("/api/v1/beta/library-prefs").then(function(r){ return r.json(); }).catch(function(){ return null; });
      if (pr && pr.prefs) {
        if (pr.prefs.customSfxDir) document.getElementById("dir-sfx").value = pr.prefs.customSfxDir;
        if (pr.prefs.customOverlayDir) document.getElementById("dir-ov").value = pr.prefs.customOverlayDir;
        if (pr.prefs.offlineOverlaysReady) document.getElementById("chk-ov").checked = true;
      }
    } catch (e) {
      showMsg("Aguardando DropCut Engine iniciar...", "info");
    }
  }

  document.getElementById("btn-activate").addEventListener("click", async function() {
    var btn = this;
    var name = document.getElementById("inp-name").value.trim();
    var code = document.getElementById("inp-code").value.trim().toUpperCase();
    if (!code) { showMsg("Digite o código de acesso Beta antes de continuar.", "err"); return; }
    btn.disabled = true;
    msgBox.className = "box hide";
    try {
      var res = await fetch("/api/v1/beta/activate", {
        method: "POST",
        headers: {"Content-Type": "application/json"},
        body: JSON.stringify({ code: code, testerName: name })
      });
      var st = await res.json();
      if (!res.ok || !st.authenticated) {
        showMsg(st.error || "Código inválido ou expirado.", "err");
      } else {
        showMsg("Ativado com sucesso! Configure seus packs abaixo ou abra o Premiere Pro.", "ok");
        renderStatus(st);
      }
    } catch (e) {
      showMsg("Erro ao conectar ao servidor de ativação.", "err");
    } finally {
      btn.disabled = false;
    }
  });

  document.getElementById("btn-save-packs").addEventListener("click", async function() {
    var btn = this;
    btn.disabled = true;
    showMsg("Preparando biblioteca offline selecionada...", "info");
    try {
      await fetch("/api/v1/beta/library-prefs", {
        method: "POST",
        headers: {"Content-Type": "application/json"},
        body: JSON.stringify({
          customSfxDir: document.getElementById("dir-sfx").value.trim(),
          customOverlayDir: document.getElementById("dir-ov").value.trim()
        })
      });
      var res = await fetch("/api/v1/beta/prepare-packs", {
        method: "POST",
        headers: {"Content-Type": "application/json"},
        body: JSON.stringify({
          prepareSfx: document.getElementById("chk-sfx").checked,
          prepareOverlays: document.getElementById("chk-ov").checked
        })
      });
      var out = await res.json();
      if (!res.ok || !out.ok) throw new Error(out.error || "Falha ao preparar packs.");
      showMsg("✅ Biblioteca offline pronta! Agora basta abrir o Premiere Pro → Janela → Extensões → DropCut.", "ok");
    } catch (e) {
      showMsg("Erro ao preparar packs: " + (e.message || e), "err");
    } finally {
      btn.disabled = false;
    }
  });

  document.getElementById("btn-fb").addEventListener("click", async function() {
    var btn = this;
    var cat = document.getElementById("fb-cat").value;
    var message = document.getElementById("fb-msg").value.trim();
    if (!message) { showMsg("Escreva uma mensagem antes de enviar.", "err"); return; }
    btn.disabled = true;
    try {
      var res = await fetch("/api/v1/beta/feedback", {
        method: "POST",
        headers: {"Content-Type": "application/json"},
        body: JSON.stringify({ category: cat, rating: 5, message: message })
      });
      var out = await res.json();
      if (!res.ok || !out.ok) {
        showMsg(out.error || "Não foi possível enviar feedback.", "err");
      } else {
        document.getElementById("fb-msg").value = "";
        showMsg("Feedback enviado para @rogerhenriqueofficial! Obrigado.", "ok");
      }
    } catch (e) {
      showMsg("Falha ao enviar feedback.", "err");
    } finally {
      btn.disabled = false;
    }
  });

  refresh();
})();
</script>
</body>
</html>`;
}
