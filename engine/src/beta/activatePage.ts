/**
 * Built-in local activation, offline packs setup & welcome portal served at
 * http://127.0.0.1:48720/activate (used by macOS installer & desktop launcher).
 * Styled after DropCut Studio v1.0 Official Installer (Obsidian Graphite + Amber, pure Flexbox).
 */
export function renderLocalActivatePage(): string {
  return `<!doctype html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>DropCut Studio — Configuração Inicial</title>
<style>
  :root {
    --bg-root: #111215;
    --bg-panel: #16181D;
    --bg-card: #1C1F26;
    --bg-elevated: #232730;
    --bg-input: #131519;
    --border-hairline: #272B35;
    --border-medium: #333846;
    --text-primary: #F3F4F6;
    --text-secondary: #9CA3AF;
    --text-muted: #6B7280;
    --accent-amber: #F59E0B;
    --accent-amber-hover: #FBBF24;
    --accent-amber-soft: rgba(245, 158, 11, 0.14);
    --accent-amber-border: rgba(245, 158, 11, 0.4);
    --status-online: #10B981;
    --status-online-soft: rgba(16, 185, 129, 0.12);
    --status-online-border: rgba(16, 185, 129, 0.38);
    --font-sans: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
    --font-mono: "SF Mono", "Cascadia Code", Consolas, monospace;
  }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    min-height: 100%;
    background-color: #0B0C0E;
    color: var(--text-primary);
    font-family: var(--font-sans);
    font-size: 12px;
    line-height: 1.4;
    -webkit-font-smoothing: antialiased;
  }
  button { font-family: inherit; cursor: pointer; border: none; background: none; color: inherit; outline: none; }
  .stage {
    display: flex;
    align-items: center;
    justify-content: center;
    min-height: 100vh;
    padding: 18px;
  }
  .installer-window {
    display: flex;
    flex-direction: column;
    width: 960px;
    max-width: 100%;
    background-color: var(--bg-root);
    border: 1px solid var(--border-medium);
    border-radius: 10px;
    box-shadow: 0 24px 60px rgba(0, 0, 0, 0.68);
    overflow: hidden;
  }
  .win-titlebar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 10px 16px;
    background-color: var(--bg-panel);
    border-bottom: 1px solid var(--border-hairline);
    flex-shrink: 0;
  }
  .win-dots { display: flex; align-items: center; gap: 7px; }
  .win-dot { width: 10px; height: 10px; border-radius: 5px; }
  .win-dot.close { background-color: #EF4444; border: 1px solid #DC2626; }
  .win-dot.min { background-color: #F59E0B; border: 1px solid #D97706; }
  .win-dot.max { background-color: #10B981; border: 1px solid #059669; }
  .win-title { font-size: 11px; font-weight: 600; color: var(--text-secondary); font-family: var(--font-mono); }
  .win-step-pill {
    font-size: 10px; font-weight: 700; padding: 4px 10px; border-radius: 6px;
    background-color: var(--status-online-soft); border: 1px solid var(--status-online-border); color: var(--status-online);
  }
  /* Flush 2-column Flexbox body (Left Hero flush top/left/bottom, Right content padded) */
  .installer-content {
    display: flex;
    flex-wrap: wrap;
    align-items: stretch;
    min-height: 575px;
    background-color: var(--bg-root);
  }
  .col-preview {
    position: relative;
    display: flex;
    flex-direction: column;
    justify-content: flex-end;
    flex: 0 0 340px;
    min-height: 540px;
    padding: 0;
    margin: 0;
    border: none;
    border-radius: 0;
    background-color: var(--bg-root);
    overflow: hidden;
  }
  .creator-photo {
    position: absolute;
    top: 0;
    left: 0;
    width: 100%;
    height: 100%;
    object-fit: cover;
    object-position: center 15%;
    display: block;
    z-index: 0;
  }
  .creator-amber-glow {
    position: absolute;
    top: 0;
    left: 0;
    right: 0;
    height: 180px;
    background: linear-gradient(180deg, rgba(245, 158, 11, 0.18) 0%, rgba(245, 158, 11, 0.0) 100%);
    z-index: 1;
    pointer-events: none;
  }
  .creator-grad-h {
    position: absolute;
    top: 0;
    right: 0;
    bottom: 0;
    left: 0;
    background: linear-gradient(90deg, rgba(17, 18, 21, 0.0) 0%, rgba(17, 18, 21, 0.25) 56%, rgba(17, 18, 21, 0.92) 92%, #111215 100%);
    z-index: 1;
    pointer-events: none;
  }
  .creator-grad-v {
    position: absolute;
    top: 0;
    right: 0;
    bottom: 0;
    left: 0;
    background: linear-gradient(180deg, rgba(17, 18, 21, 0.0) 36%, rgba(17, 18, 21, 0.78) 68%, rgba(17, 18, 21, 0.97) 90%, #111215 100%);
    z-index: 1;
    pointer-events: none;
  }
  .creator-copy {
    position: relative;
    z-index: 2;
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 8px;
    padding: 22px 22px 20px 22px;
  }
  .creator-credit-row {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .creator-credit-bar {
    width: 18px;
    height: 2.5px;
    background-color: var(--accent-amber);
    border-radius: 2px;
    flex-shrink: 0;
  }
  .creator-credit-text {
    font-size: 10px;
    font-weight: 800;
    letter-spacing: 0.08em;
    color: var(--accent-amber-hover);
    text-transform: uppercase;
  }
  .creator-title {
    font-size: 20px;
    font-weight: 800;
    letter-spacing: -0.02em;
    color: #FFFFFF;
    line-height: 1.18;
  }
  .creator-slogan {
    font-size: 12px;
    color: #D1D5DB;
    line-height: 1.48;
  }
  .preview-caption {
    display: inline-flex;
    align-items: center;
    margin-top: 4px;
    padding: 6px 10px;
    border-radius: 6px;
    background-color: rgba(22, 24, 29, 0.92);
    border: 1px solid var(--border-medium);
    font-size: 10.5px;
    font-weight: 600;
    color: #D1D5DB;
  }
  .col-main {
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    gap: 11px;
    flex: 1 1 400px;
    min-width: 0;
    padding: 18px 20px;
    background-color: var(--bg-root);
  }
  .welcome-banner {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 11px 14px;
    border-radius: 8px;
    background-color: var(--bg-panel);
    border: 1px solid var(--accent-amber-border);
  }
  .welcome-left { display: flex; align-items: center; gap: 10px; }
  .brand-logo {
    display: flex; align-items: center; justify-content: center; width: 32px; height: 32px; border-radius: 7px;
    background-color: #1F232B; border: 1px solid var(--border-medium); flex-shrink: 0;
  }
  .welcome-title { font-size: 14px; font-weight: 800; color: var(--text-primary); }
  .welcome-sub { font-size: 11px; color: var(--text-secondary); }
  .welcome-badge {
    padding: 4px 10px; border-radius: 6px; background-color: var(--accent-amber-soft);
    border: 1px solid var(--accent-amber-border); color: var(--accent-amber-hover); font-size: 10px; font-weight: 700;
    flex-shrink: 0;
  }
  .block-card {
    display: flex; flex-direction: column; gap: 9px; padding: 12px 14px; border-radius: 8px;
    background-color: var(--bg-panel); border: 1px solid var(--border-hairline);
  }
  .block-header { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
  .block-title { font-size: 11px; font-weight: 800; letter-spacing: 0.04em; text-transform: uppercase; color: var(--text-primary); }
  .block-tag {
    font-size: 9.5px; font-weight: 700; padding: 3px 8px; border-radius: 6px;
    background-color: var(--bg-card); border: 1px solid var(--border-medium); color: var(--text-secondary);
  }
  .chk-row {
    display: flex; align-items: center; gap: 10px; padding: 9px 11px; border-radius: 7px;
    background-color: var(--bg-card); border: 1px solid var(--border-hairline); cursor: pointer; font-size: 11.5px; font-weight: 600;
  }
  .chk-row input { width: 15px; height: 15px; accent-color: #F59E0B; }
  .field-group { display: flex; flex-direction: column; gap: 5px; }
  .field-label { font-size: 10.5px; font-weight: 600; color: var(--text-secondary); }
  .text-input, .select-input, .textarea-input {
    width: 100%; padding: 8px 10px; border-radius: 6px; background-color: var(--bg-input);
    border: 1px solid var(--border-medium); color: var(--text-primary); font-size: 11.5px; outline: none; font-family: inherit;
  }
  .text-input:focus, .select-input:focus, .textarea-input:focus { border-color: var(--accent-amber); }
  .side-inputs { display: flex; gap: 10px; }
  .side-inputs .field-group { flex: 1; }
  .btn-cta-amber {
    display: flex; align-items: center; justify-content: center; gap: 8px; width: 100%; padding: 11px 16px;
    border-radius: 7px; background: linear-gradient(180deg, #FBBF24 0%, #F59E0B 100%);
    color: #111215; font-size: 12.5px; font-weight: 800; letter-spacing: 0.03em;
  }
  .btn-cta-amber:disabled { opacity: 0.55; cursor: wait; }
  .btn-secondary-dark {
    display: flex; align-items: center; justify-content: center; gap: 8px; width: 100%; padding: 10px 14px;
    border-radius: 7px; background-color: var(--bg-card); border: 1px solid var(--border-medium);
    color: var(--text-primary); font-size: 12px; font-weight: 700;
  }
  .btn-secondary-dark:hover { border-color: var(--accent-amber); color: var(--accent-amber-hover); }
  .btn-activate {
    display: flex; align-items: center; justify-content: center; width: 100%; padding: 10px 14px;
    border-radius: 7px; background-color: var(--accent-amber-soft); border: 1px solid var(--accent-amber);
    color: var(--accent-amber-hover); font-size: 11.5px; font-weight: 700;
  }
  .btn-activate:hover { background-color: rgba(245, 158, 11, 0.22); }
  .box { padding: 10px 12px; border-radius: 7px; font-size: 11.5px; line-height: 1.45; }
  .ok { background-color: var(--status-online-soft); border: 1px solid var(--status-online-border); color: #A7F3D0; }
  .err { background-color: rgba(239, 68, 68, 0.12); border: 1px solid rgba(239, 68, 68, 0.45); color: #FECACA; }
  .info { background-color: var(--bg-input); border: 1px solid var(--border-medium); color: var(--text-secondary); }
  .hide { display: none; }
</style>
</head>
<body>
  <div class="stage">
    <div class="installer-window">
      <div class="win-titlebar">
        <div class="win-dots">
          <span class="win-dot close"></span>
          <span class="win-dot min"></span>
          <span class="win-dot max"></span>
        </div>
        <span class="win-title">DropCut_Studio_Setup — Configuração Inicial</span>
        <span class="win-step-pill">✓ Plugin Instalado</span>
      </div>

      <div class="installer-content">
        <!-- Coluna Esquerda: Foto do Criador em Degradê Contínuo (Sem Card / Sem Moldura) -->
        <div class="col-preview">
          <img class="creator-photo" src="/assets/creator-hero.jpg" alt="@rogerhenriqueofficial segurando notebook com Adobe Premiere Pro e DropCut">
          <div class="creator-amber-glow"></div>
          <div class="creator-grad-h"></div>
          <div class="creator-grad-v"></div>
          <div class="creator-copy">
            <div class="creator-credit-row">
              <span class="creator-credit-bar"></span>
              <span class="creator-credit-text">CRIADO POR @ROGERHENRIQUEOFFICIAL</span>
            </div>
            <h2 class="creator-title">Bem-vindo ao DropCut!</h2>
            <p class="creator-slogan">Menos tempo decupando e sincronizando. Mais tempo entregando shows, DVDs e aftermovies épicos.</p>
            <div class="preview-caption">Compatível com Premiere Pro • Windows &amp; Mac</div>
          </div>
        </div>

        <!-- Coluna Direita: Biblioteca & Packs Offline + Ativação + Abrir Premiere -->
        <div class="col-main">
          <div class="welcome-banner">
            <div class="welcome-left">
              <div class="brand-logo">
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none">
                  <path d="M5 4L14 12L5 20V4Z" fill="#F59E0B"></path>
                  <path d="M13 4L20 12L13 20" stroke="#F3F4F6" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"></path>
                </svg>
              </div>
              <div>
                <h1 class="welcome-title">Bem-vindo ao DropCut Studio!</h1>
                <p class="welcome-sub">Configure sua biblioteca offline e ative sua licença oficial no Premiere Pro.</p>
              </div>
            </div>
            <span class="welcome-badge">Etapa 2 de 2</span>
          </div>

          <div class="block-card">
            <div class="block-header">
              <span class="block-title">Bloco 1 — Biblioteca &amp; Packs Offline</span>
              <span class="block-tag">Opcional</span>
            </div>
            <label class="chk-row">
              <input id="chk-sfx" type="checkbox" checked>
              <span>Instalar Pack de SFX Offline (Impactos, Risers, Fogos, CO2)</span>
            </label>
            <label class="chk-row">
              <input id="chk-ov" type="checkbox">
              <span>Gerar Overlays 1080p Offline locais</span>
            </label>
            <div class="side-inputs">
              <div class="field-group">
                <label class="field-label" for="dir-sfx">Minha Pasta de SFX (opcional)</label>
                <input id="dir-sfx" class="text-input" type="text" placeholder="Ex: /Users/voce/DropCut/SFX">
              </div>
              <div class="field-group">
                <label class="field-label" for="dir-ov">Minha Pasta de Overlays (opcional)</label>
                <input id="dir-ov" class="text-input" type="text" placeholder="Ex: /Users/voce/DropCut/Overlays">
              </div>
            </div>
            <button id="btn-save-packs" class="btn-secondary-dark" type="button">Salvar Preferências &amp; Preparar Biblioteca</button>
          </div>

          <div id="view-login" class="block-card">
            <div class="block-header">
              <span class="block-title">Bloco 2 — Ativação de Licença</span>
              <span class="block-tag">Licença Oficial PRO</span>
            </div>
            <div class="side-inputs">
              <div class="field-group">
                <label class="field-label" for="inp-name">Seu Nome / @</label>
                <input id="inp-name" class="text-input" type="text" placeholder="@rogerhenriqueofficial">
              </div>
              <div class="field-group">
                <label class="field-label" for="inp-code">Código / Chave de Acesso</label>
                <input id="inp-code" class="text-input" type="text" placeholder="DC-XXXXXX" style="text-transform:uppercase;font-weight:700;font-family:var(--font-mono);color:var(--accent-amber-hover);">
              </div>
            </div>
            <button id="btn-activate" class="btn-cta-amber" type="button">ATIVAR LICENÇA DROPCUT STUDIO →</button>
          </div>

          <div id="view-active" class="hide" style="display:none;flex-direction:column;gap:10px;">
            <div class="box ok" id="active-summary"></div>

            <div class="block-card">
              <div class="block-header">
                <span class="block-title">Suporte &amp; Sugestões</span>
                <span class="block-tag">@rogerhenriqueofficial</span>
              </div>
              <div class="side-inputs">
                <div class="field-group">
                  <select id="fb-cat" class="select-input">
                    <option value="Geral">Opinião Geral</option>
                    <option value="Bug">Reportar Bug / Erro</option>
                    <option value="Sugestao">Sugestão de Melhoria</option>
                    <option value="Performance">Velocidade / Desempenho</option>
                  </select>
                </div>
                <div class="field-group" style="flex:2;">
                  <input id="fb-msg" class="text-input" type="text" placeholder="Conte sua experiência ou sugestão...">
                </div>
                <button id="btn-fb" class="btn-activate" style="width:auto;padding:0 14px;" type="button">Enviar</button>
              </div>
            </div>
          </div>

          <button id="btn-open-premiere" class="btn-cta-amber" type="button">ABRIR ADOBE PREMIERE PRO →</button>

          <div id="msg-box" class="box hide"></div>
        </div>
      </div>
    </div>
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
      viewActive.style.display = "flex";
      viewActive.classList.remove("hide");
      var hrsCount = Math.max(0, st.remainingMs || 0) / 3600000;
      var hrs = st.owner
        ? "Vitalício (Criador)"
        : hrsCount >= 24 * 365 * 5
          ? "Vitalício (PRO)"
          : hrsCount >= 48
            ? Math.round(hrsCount / 24) + " dias restantes"
            : hrsCount.toFixed(1) + "h restantes";
      activeSummary.innerHTML = "✅ <b>DropCut Studio liberado neste computador!</b><br>Titular: <b>" +
        (st.testerLabel || st.testerName || st.code || "PRO") + "</b> &bull; Licença: <b>" + hrs + "</b>";
    } else {
      viewLogin.classList.remove("hide");
      viewActive.style.display = "none";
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
    if (!code) { showMsg("Digite sua chave de licença antes de continuar.", "err"); return; }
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
        showMsg("Ativado com sucesso! Agora clique em ABRIR ADOBE PREMIERE PRO.", "ok");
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
      showMsg("✅ Biblioteca offline pronta! Agora abra o Adobe Premiere Pro → Janela → Extensões → DropCut.", "ok");
    } catch (e) {
      showMsg("Erro ao preparar packs: " + (e.message || e), "err");
    } finally {
      btn.disabled = false;
    }
  });

  document.getElementById("btn-open-premiere").addEventListener("click", async function() {
    var btn = this;
    btn.disabled = true;
    try {
      await fetch("/api/v1/beta/open-premiere", { method: "POST", headers: {"Content-Type": "application/json"}, body: "{}" });
      showMsg("Abrindo Adobe Premiere Pro... Acesse Janela → Extensões → DropCut.", "ok");
    } catch (e) {
      showMsg("Abra o Adobe Premiere Pro manualmente e acesse Janela → Extensões → DropCut.", "info");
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
