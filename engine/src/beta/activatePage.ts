/**
 * Built-in local activation, offline packs setup & welcome portal served at
 * http://127.0.0.1:48720/activate (used by macOS installer & desktop launcher).
 * Styled after DropCut Studio v1.0 Official Installer (Obsidian Graphite + Amber).
 */
export function renderLocalActivatePage(): string {
  return `<!doctype html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>DropCut Studio v1.0 — Configuração Inicial</title>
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
    --accent-amber-soft: rgba(245, 158, 11, 0.12);
    --accent-amber-border: rgba(245, 158, 11, 0.35);
    --status-online: #10B981;
    --status-online-soft: rgba(16, 185, 129, 0.12);
    --status-online-border: rgba(16, 185, 129, 0.35);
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
    padding: 20px;
  }
  .installer-window {
    display: flex;
    flex-direction: column;
    width: 940px;
    max-width: 100%;
    background-color: var(--bg-root);
    border: 1px solid var(--border-medium);
    border-radius: 12px;
    box-shadow: 0 24px 60px rgba(0, 0, 0, 0.65);
    overflow: hidden;
  }
  .win-titlebar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 10px 16px;
    background-color: var(--bg-panel);
    border-bottom: 1px solid var(--border-hairline);
  }
  .win-dots { display: flex; align-items: center; gap: 7px; }
  .win-dot { width: 10px; height: 10px; border-radius: 50%; }
  .win-dot.close { background-color: #EF4444; border: 1px solid #DC2626; }
  .win-dot.min { background-color: #F59E0B; border: 1px solid #D97706; }
  .win-dot.max { background-color: #10B981; border: 1px solid #059669; }
  .win-title { font-size: 11px; font-weight: 600; color: var(--text-secondary); font-family: var(--font-mono); }
  .win-step-pill {
    font-size: 10px; font-weight: 700; padding: 3px 9px; border-radius: 999px;
    background-color: var(--status-online-soft); border: 1px solid var(--status-online-border); color: var(--status-online);
  }
  .installer-content { display: flex; flex-wrap: wrap; gap: 20px; padding: 20px; }
  .col-preview {
    display: flex; flex-direction: column; justify-content: space-between; gap: 12px;
    flex: 0 0 330px; padding: 14px; border-radius: 10px;
    background-color: var(--bg-panel); border: 1px solid var(--border-hairline);
  }
  .creator-photo-wrap {
    width: 100%; height: 290px; border-radius: 8px; overflow: hidden;
    border: 1px solid var(--border-medium); background-color: var(--bg-input); flex-shrink: 0;
  }
  .creator-photo { width: 100%; height: 100%; object-fit: cover; object-position: center 20%; display: block; }
  .creator-copy { display: flex; flex-direction: column; gap: 7px; }
  .creator-title { font-size: 16px; font-weight: 800; letter-spacing: -0.02em; color: var(--text-primary); }
  .creator-badge {
    display: inline-flex; align-self: flex-start; padding: 3px 9px; border-radius: 999px;
    background-color: var(--accent-amber-soft); border: 1px solid var(--accent-amber-border);
    color: var(--accent-amber-hover); font-size: 10px; font-weight: 700;
  }
  .creator-slogan { font-size: 11.5px; color: var(--text-secondary); line-height: 1.45; }
  .preview-caption {
    display: flex; align-items: center; justify-content: center; padding: 7px 10px;
    border-radius: 6px; background-color: var(--bg-input); border: 1px solid var(--border-hairline);
    font-size: 10.5px; font-weight: 600; color: var(--text-secondary);
  }
  .preview-caption strong { color: var(--text-primary); margin-left: 4px; }
  .col-main { display: flex; flex-direction: column; justify-content: space-between; gap: 12px; flex: 1 1 380px; min-width: 0; }
  .welcome-banner {
    display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 11px 14px;
    border-radius: 10px; background-color: var(--bg-panel); border: 1px solid var(--accent-amber-border);
  }
  .welcome-left { display: flex; align-items: center; gap: 10px; }
  .brand-logo {
    display: flex; align-items: center; justify-content: center; width: 32px; height: 32px; border-radius: 8px;
    background: linear-gradient(135deg, #272B36 0%, #1A1D24 100%); border: 1px solid var(--border-medium); flex-shrink: 0;
  }
  .welcome-title { font-size: 13.5px; font-weight: 700; color: var(--text-primary); }
  .welcome-sub { font-size: 11px; color: var(--text-secondary); }
  .welcome-badge {
    padding: 4px 10px; border-radius: 999px; background-color: var(--accent-amber-soft);
    border: 1px solid var(--accent-amber-border); color: var(--accent-amber-hover); font-size: 10px; font-weight: 700;
  }
  .block-card {
    display: flex; flex-direction: column; gap: 9px; padding: 12px 14px; border-radius: 10px;
    background-color: var(--bg-panel); border: 1px solid var(--border-hairline);
  }
  .block-header { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
  .block-title { font-size: 11.5px; font-weight: 700; letter-spacing: 0.04em; text-transform: uppercase; color: var(--text-primary); }
  .block-tag {
    font-size: 9.5px; font-weight: 600; padding: 2px 7px; border-radius: 4px;
    background-color: var(--bg-card); border: 1px solid var(--border-medium); color: var(--text-secondary);
  }
  .chk-row {
    display: flex; align-items: center; gap: 10px; padding: 9px 11px; border-radius: 8px;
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
    display: flex; align-items: center; justify-content: center; gap: 8px; width: 100%; padding: 12px 16px;
    border-radius: 8px; background: linear-gradient(180deg, #FBBF24 0%, #F59E0B 100%);
    color: #111215; font-size: 12.5px; font-weight: 800; letter-spacing: 0.03em;
  }
  .btn-cta-amber:disabled { opacity: 0.55; cursor: wait; }
  .btn-activate {
    display: flex; align-items: center; justify-content: center; width: 100%; padding: 10px 14px;
    border-radius: 7px; background-color: var(--accent-amber-soft); border: 1px solid var(--accent-amber);
    color: var(--accent-amber-hover); font-size: 11.5px; font-weight: 700;
  }
  .btn-activate:hover { background-color: rgba(245, 158, 11, 0.2); }
  .box { padding: 10px 12px; border-radius: 8px; font-size: 11.5px; line-height: 1.45; }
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
        <span class="win-title">DropCut_Studio_v1.0_Setup — Configuração Inicial</span>
        <span class="win-step-pill">✓ Plugin Instalado</span>
      </div>

      <div class="installer-content">
        <!-- Coluna Esquerda: Card Hero do Criador -->
        <div class="col-preview">
          <div class="creator-photo-wrap">
            <img class="creator-photo" src="/assets/creator-hero.jpg" alt="@rogerhenriqueofficial segurando notebook com Adobe Premiere Pro e DropCut">
          </div>
          <div class="creator-copy">
            <h2 class="creator-title">Bem-vindo ao DropCut!</h2>
            <span class="creator-badge">Criado por @rogerhenriqueofficial</span>
            <p class="creator-slogan">Menos tempo decupando e sincronizando. Mais tempo entregando shows, DVDs e aftermovies épicos.</p>
          </div>
          <div class="preview-caption">
            <span>Compatível com <strong>Premiere Pro • Windows &amp; Mac</strong></span>
          </div>
        </div>

        <!-- Coluna Direita: Packs & Ativação -->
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
                <h1 class="welcome-title">Bem-vindo ao DropCut Studio v1.0!</h1>
                <p class="welcome-sub">Configure sua biblioteca offline e ative seu acesso no Premiere Pro.</p>
              </div>
            </div>
            <span class="welcome-badge">Etapa 2 de 2</span>
          </div>

          <div id="view-login" class="block-card">
            <div class="block-header">
              <span class="block-title">Ativação de Acesso</span>
              <span class="block-tag">Beta 48h / Licença</span>
            </div>
            <div class="side-inputs">
              <div class="field-group">
                <label class="field-label" for="inp-name">Seu Nome / @</label>
                <input id="inp-name" class="text-input" type="text" placeholder="@rogerhenriqueofficial">
              </div>
              <div class="field-group">
                <label class="field-label" for="inp-code">Código / Chave de Acesso</label>
                <input id="inp-code" class="text-input" type="text" placeholder="DCW1-8F3K9A" style="text-transform:uppercase;font-weight:700;font-family:var(--font-mono);color:var(--accent-amber-hover);">
              </div>
            </div>
            <button id="btn-activate" class="btn-cta-amber" type="button">ATIVAR ACESSO DROPCUT v1.0 →</button>
          </div>

          <div id="view-active" class="hide" style="display:none;flex-direction:column;gap:10px;">
            <div class="box ok" id="active-summary"></div>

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
              <div class="field-group">
                <label class="field-label" for="dir-sfx">Minha Pasta de SFX (opcional)</label>
                <input id="dir-sfx" class="text-input" type="text" placeholder="Ex: /Users/voce/DropCut/SFX (ou deixe em branco)">
              </div>
              <div class="field-group">
                <label class="field-label" for="dir-ov">Minha Pasta de Overlays (opcional)</label>
                <input id="dir-ov" class="text-input" type="text" placeholder="Ex: /Users/voce/DropCut/Overlays (ou deixe em branco)">
              </div>
              <button id="btn-save-packs" class="btn-cta-amber" type="button">SALVAR PREFERÊNCIAS &amp; PREPARAR BIBLIOTECA →</button>
            </div>

            <div class="block-card">
              <div class="block-header">
                <span class="block-title">Feedback Rápido Beta</span>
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

            <div class="box info">
              Abra o <b>Adobe Premiere Pro</b> e acesse <code>Janela → Extensões → DropCut</code>.
            </div>
          </div>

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
      var hrs = st.owner ? "Ilimitado (Dono)" : (Math.max(0, st.remainingMs || 0) / 3600000).toFixed(1) + "h restantes";
      activeSummary.innerHTML = "✅ <b>DropCut v1.0 liberado neste computador!</b><br>Testador: <b>" +
        (st.testerLabel || st.testerName || st.code || "Beta") + "</b> &bull; Tempo restante: <b>" + hrs + "</b>";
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
