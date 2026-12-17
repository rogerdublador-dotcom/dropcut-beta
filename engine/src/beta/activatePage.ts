/**
 * Built-in local login, visual welcome guide, offline packs setup & Premiere UXP installer
 * served at http://127.0.0.1:48720/activate (used by macOS installer & desktop launcher).
 * Styled after DropCut Studio v1.3 (Obsidian Graphite + Amber, pure Flexbox, zero grid/blur/999px).
 */
export function renderLocalActivatePage(): string {
  return `<!doctype html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>DropCut Studio v1.3 — Login &amp; Instalação no Premiere</title>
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
    --accent-amber-border: rgba(245, 158, 11, 0.42);
    --status-online: #10B981;
    --status-online-soft: rgba(16, 185, 129, 0.12);
    --status-online-border: rgba(16, 185, 129, 0.38);
    --status-danger: #EF4444;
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
    line-height: 1.45;
    -webkit-font-smoothing: antialiased;
  }
  button { font-family: inherit; cursor: pointer; border: none; background: none; color: inherit; outline: none; }
  input { font-family: inherit; outline: none; }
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
    width: 980px;
    max-width: 100%;
    background-color: var(--bg-root);
    border: 1px solid var(--border-medium);
    border-radius: 8px;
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
    background-color: var(--accent-amber-soft); border: 1px solid var(--accent-amber-border); color: var(--accent-amber-hover);
  }
  .installer-content {
    display: flex;
    flex-wrap: wrap;
    align-items: stretch;
    min-height: 600px;
    background-color: var(--bg-root);
  }
  .col-preview {
    position: relative;
    display: flex;
    flex-direction: column;
    justify-content: flex-end;
    flex: 0 0 335px;
    min-height: 560px;
    background-color: #0D0E12;
    overflow: hidden;
  }
  .creator-photo {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    object-fit: cover;
    object-position: center 15%;
    z-index: 0;
  }
  .creator-fade-horizontal {
    position: absolute;
    inset: 0;
    z-index: 1;
    background: linear-gradient(90deg, rgba(17,18,21,0.06) 0%, rgba(17,18,21,0.38) 58%, #111215 100%);
  }
  .creator-fade-vertical {
    position: absolute;
    inset: 0;
    z-index: 1;
    background: linear-gradient(180deg, rgba(245,158,11,0.12) 0%, rgba(17,18,21,0.08) 28%, rgba(17,18,21,0.82) 72%, #111215 100%);
  }
  .creator-overlay {
    position: relative;
    z-index: 2;
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    padding: 24px 22px;
  }
  .creator-credit {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 10px;
    font-weight: 800;
    letter-spacing: 0.7px;
    color: var(--accent-amber-hover);
    margin-bottom: 8px;
  }
  .creator-bar {
    width: 3px;
    height: 13px;
    background-color: var(--accent-amber);
    border-radius: 2px;
    flex-shrink: 0;
  }
  .hero-title {
    font-size: 22px;
    font-weight: 800;
    color: #FFFFFF;
    margin-bottom: 8px;
    letter-spacing: -0.3px;
  }
  .hero-slogan {
    font-size: 12px;
    color: #D1D5DB;
    line-height: 1.5;
    margin-bottom: 14px;
  }
  .hero-badge {
    font-size: 10px;
    font-weight: 600;
    color: var(--text-secondary);
    padding: 5px 10px;
    border-radius: 6px;
    background-color: rgba(22, 24, 29, 0.9);
    border: 1px solid var(--border-medium);
  }
  .col-main {
    flex: 1 1 540px;
    display: flex;
    flex-direction: column;
    padding: 22px 26px;
    background-color: var(--bg-root);
    gap: 14px;
  }
  .header-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
  }
  .brand-left { display: flex; align-items: center; gap: 11px; }
  .brand-logo {
    width: 34px;
    height: 34px;
    border-radius: 7px;
    background: linear-gradient(135deg, #F59E0B, #B45309);
    display: flex;
    align-items: center;
    justify-content: center;
    font-weight: 900;
    font-size: 15px;
    color: #111215;
    flex-shrink: 0;
  }
  .brand-title { font-size: 16px; font-weight: 800; color: var(--text-primary); }
  .brand-sub { font-size: 11px; color: var(--text-secondary); }
  .status-chip {
    font-size: 10px;
    font-weight: 700;
    padding: 5px 10px;
    border-radius: 6px;
    background-color: var(--bg-card);
    border: 1px solid var(--border-medium);
    color: var(--text-secondary);
  }
  .status-chip.ok {
    background-color: var(--status-online-soft);
    border-color: var(--status-online-border);
    color: var(--status-online);
  }
  .card {
    background-color: var(--bg-panel);
    border: 1px solid var(--border-hairline);
    border-radius: 8px;
    padding: 15px 16px;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .tabs-row {
    display: flex;
    gap: 8px;
  }
  .tab-btn {
    flex: 1;
    padding: 9px 12px;
    border-radius: 6px;
    font-size: 11.5px;
    font-weight: 700;
    background-color: var(--bg-card);
    border: 1px solid var(--border-hairline);
    color: var(--text-secondary);
    text-align: center;
  }
  .tab-btn.active {
    background-color: var(--accent-amber-soft);
    border-color: var(--accent-amber-border);
    color: var(--accent-amber-hover);
  }
  .field-group { display: flex; flex-direction: column; gap: 5px; }
  .field-label { font-size: 11px; font-weight: 700; color: var(--text-secondary); }
  .field-input {
    width: 100%;
    padding: 10px 12px;
    border-radius: 6px;
    background-color: var(--bg-input);
    border: 1px solid var(--border-medium);
    color: var(--text-primary);
    font-size: 12.5px;
  }
  .field-input:focus { border-color: var(--accent-amber); }
  .btn-primary {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 100%;
    padding: 12px 16px;
    border-radius: 7px;
    background-color: var(--accent-amber);
    color: #111215;
    font-size: 12.5px;
    font-weight: 800;
    letter-spacing: 0.3px;
  }
  .btn-primary:hover { background-color: var(--accent-amber-hover); }
  .btn-primary:disabled { opacity: 0.55; cursor: wait; }
  .btn-secondary {
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 9px 14px;
    border-radius: 6px;
    background-color: var(--bg-card);
    border: 1px solid var(--border-medium);
    color: var(--text-primary);
    font-size: 11.5px;
    font-weight: 700;
  }
  .btn-secondary:hover { background-color: var(--bg-elevated); }
  .security-note {
    padding: 10px 12px;
    border-radius: 6px;
    background-color: rgba(245, 158, 11, 0.08);
    border: 1px solid rgba(245, 158, 11, 0.28);
    font-size: 11px;
    color: #FDE68A;
  }
  .status-msg {
    font-size: 11.5px;
    font-weight: 600;
    min-height: 18px;
    color: var(--text-secondary);
  }
  .status-msg.err { color: #F87171; }
  .status-msg.ok { color: #34D399; }
  .preview-banner {
    display: flex;
    gap: 14px;
    align-items: center;
    background-color: var(--bg-card);
    border: 1px solid var(--border-medium);
    border-radius: 8px;
    padding: 12px;
  }
  .preview-img {
    width: 195px;
    height: 128px;
    object-fit: cover;
    border-radius: 6px;
    border: 1px solid var(--border-medium);
    flex-shrink: 0;
  }
  .guide-list {
    display: flex;
    flex-direction: column;
    gap: 7px;
    flex: 1;
  }
  .guide-item {
    display: flex;
    align-items: flex-start;
    gap: 8px;
    font-size: 11px;
    color: var(--text-secondary);
  }
  .guide-num {
    width: 18px;
    height: 18px;
    border-radius: 6px;
    background-color: var(--accent-amber-soft);
    border: 1px solid var(--accent-amber-border);
    color: var(--accent-amber-hover);
    font-size: 10px;
    font-weight: 800;
    display: flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
  }
  .pack-row {
    display: flex;
    flex-wrap: wrap;
    gap: 10px;
  }
  .pack-option {
    flex: 1 1 220px;
    display: flex;
    align-items: center;
    gap: 9px;
    padding: 9px 11px;
    border-radius: 6px;
    background-color: var(--bg-card);
    border: 1px solid var(--border-hairline);
    font-size: 11px;
    color: var(--text-primary);
    cursor: pointer;
  }
  .footer-actions {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding-top: 4px;
  }
  .link-muted { font-size: 11px; color: var(--text-muted); text-decoration: underline; }
  .link-muted:hover { color: #F87171; }
  .hidden { display: none !important; }
  /* Pop-up Modal */
  .modal-backdrop {
    position: fixed;
    inset: 0;
    z-index: 50;
    background-color: rgba(8, 9, 12, 0.86);
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 20px;
  }
  .modal-box {
    width: 440px;
    max-width: 100%;
    background-color: var(--bg-panel);
    border: 1px solid var(--status-online-border);
    border-radius: 8px;
    padding: 22px;
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
  .modal-title { font-size: 16px; font-weight: 800; color: #34D399; }
  .modal-body { font-size: 12px; color: var(--text-secondary); line-height: 1.5; }
  .row-gap { display: flex; gap: 8px; align-items: center; }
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
      <div class="win-title">DropCut Studio v1.3 • Portal Oficial</div>
      <div class="win-step-pill" id="win-step-pill">Etapa 2 de 3 • Login</div>
    </div>

    <div class="installer-content">
      <div class="col-preview">
        <img class="creator-photo" src="/assets/creator-hero.jpg" alt="@rogerhenriqueofficial" />
        <div class="creator-fade-horizontal"></div>
        <div class="creator-fade-vertical"></div>
        <div class="creator-overlay">
          <div class="creator-credit"><span class="creator-bar"></span><span>CRIADO POR @ROGERHENRIQUEOFFICIAL</span></div>
          <div class="hero-title">Bem-vindo ao DropCut!</div>
          <div class="hero-slogan">Menos tempo decupando e sincronizando. Mais tempo entregando shows, DVDs e aftermovies épicos.</div>
          <div class="hero-badge">Compatível com Premiere Pro • Windows &amp; Mac</div>
        </div>
      </div>

      <div class="col-main">
        <div class="header-row">
          <div class="brand-left">
            <div class="brand-logo">DC</div>
            <div>
              <div class="brand-title">DropCut Studio v1.3</div>
              <div class="brand-sub" id="header-sub">Entre com o mesmo e-mail usado na compra</div>
            </div>
          </div>
          <div class="status-chip" id="account-chip">Aguardando Login</div>
        </div>

        <!-- VIEW 1: LOGIN BY EMAIL + PASSWORD -->
        <div id="view-login" class="card">
          <div class="tabs-row">
            <button type="button" class="tab-btn active" id="tab-btn-login">Entrar com E-mail e Senha</button>
            <button type="button" class="tab-btn" id="tab-btn-reset">1º Acesso / Criar ou Trocar Senha</button>
          </div>

          <div id="panel-login" style="display:flex;flex-direction:column;gap:11px;margin-top:4px;">
            <div class="field-group">
              <label class="field-label" for="inp-email">E-mail da Compra</label>
              <input class="field-input" id="inp-email" type="email" placeholder="seuemail@gmail.com" autocomplete="email" />
            </div>
            <div class="field-group">
              <label class="field-label" for="inp-password">Sua Senha</label>
              <input class="field-input" id="inp-password" type="password" placeholder="Digite sua senha de acesso" autocomplete="current-password" />
            </div>
            <button type="button" class="btn-primary" id="btn-login-submit">ENTRAR E AVANÇAR PARA INSTALAÇÃO →</button>
          </div>

          <div id="panel-reset" class="hidden" style="display:flex;flex-direction:column;gap:10px;margin-top:4px;">
            <div class="field-group">
              <label class="field-label" for="inp-reset-email">E-mail cadastrado na compra</label>
              <div class="row-gap">
                <input class="field-input" id="inp-reset-email" type="email" placeholder="seuemail@gmail.com" style="flex:1;" />
                <button type="button" class="btn-secondary" id="btn-send-code" style="flex-shrink:0;">Enviar Código</button>
              </div>
            </div>
            <div class="row-gap">
              <div class="field-group" style="flex:1;">
                <label class="field-label" for="inp-reset-code">Código de 6 dígitos (e-mail)</label>
                <input class="field-input" id="inp-reset-code" type="text" placeholder="Ex: 482910" />
              </div>
              <div class="field-group" style="flex:1;">
                <label class="field-label" for="inp-reset-newpass">Nova Senha (mín. 6)</label>
                <input class="field-input" id="inp-reset-newpass" type="password" placeholder="Crie sua senha" />
              </div>
            </div>
            <button type="button" class="btn-primary" id="btn-reset-submit">DEFINIR SENHA E ENTRAR →</button>
          </div>

          <div class="security-note">
            <strong>Licença exclusiva (1 computador ativo):</strong> ao entrar neste PC/Mac, qualquer sessão anterior em outro computador é desativada automaticamente.
          </div>
          <div class="status-msg" id="login-status"></div>
        </div>

        <!-- VIEW 2: WELCOME, VISUAL GUIDE & INSTALL INTO PREMIERE PRO -->
        <div id="view-welcome" class="hidden" style="display:flex;flex-direction:column;gap:12px;">
          <div class="preview-banner">
            <img class="preview-img" src="/assets/panel-preview.png" alt="Prévia DropCut Studio no Premiere Pro" />
            <div class="guide-list">
              <div style="font-size:12.5px;font-weight:800;color:#FBBF24;">Guia Rápido — Como usar no Premiere Pro</div>
              <div class="guide-item"><span class="guide-num">1</span><span><strong>Auto Edit IA:</strong> selecione takes na timeline ou pasta; a IA remove tremidas, corrige rotação e corta no BPM.</span></div>
              <div class="guide-item"><span class="guide-num">2</span><span><strong>Multicam até 50 câmeras:</strong> sincronize shows, DVDs e mesa de áudio com precisão cirúrgica.</span></div>
              <div class="guide-item"><span class="guide-num">3</span><span><strong>Stems IA, Overlays &amp; LUTs:</strong> separe voz/instrumental offline e aplique efeitos em 1 clique.</span></div>
              <div class="guide-item"><span class="guide-num">4</span><span><strong>Login automático pronto:</strong> após instalar abaixo, abra o Premiere e o plugin já estará logado!</span></div>
            </div>
          </div>

          <div class="card">
            <div style="display:flex;align-items:center;justify-content:space-between;">
              <span style="font-size:11.5px;font-weight:700;color:var(--text-primary);">Recursos Offline Opcionais (pode configurar depois)</span>
              <span style="font-size:10px;color:var(--text-secondary);" id="welcome-account-summary"></span>
            </div>
            <div class="pack-row">
              <label class="pack-option">
                <input type="checkbox" id="chk-sfx-offline" checked />
                <span>Pack de SFX Offline (Whooshes &amp; Impacts)</span>
              </label>
              <label class="pack-option">
                <input type="checkbox" id="chk-ov-offline" />
                <span>Renderizar Overlays 1080p Offline (~15s)</span>
              </label>
            </div>
          </div>

          <button type="button" class="btn-primary" id="btn-install-premiere">
            INSTALAR DROPCUT NO PREMIERE PRO →
          </button>
          <div class="status-msg" id="welcome-status"></div>

          <div class="footer-actions">
            <button type="button" class="btn-secondary" id="btn-logout-account">Deslogar / Trocar Conta</button>
            <button type="button" class="link-muted" id="btn-uninstall-local">Desinstalar DropCut deste computador</button>
          </div>
        </div>
      </div>
    </div>
  </div>
</div>

<!-- POPUP PLUGIN INSTALADO COM SUCESSO -->
<div class="modal-backdrop hidden" id="install-success-modal">
  <div class="modal-box">
    <div class="modal-title">✅ Plugin instalado com sucesso!</div>
    <div class="modal-body" id="modal-success-text">
      O DropCut Studio foi instalado no Adobe Premiere Pro e sua conta já está conectada automaticamente.<br /><br />
      No Premiere, acesse: <strong>Janela → Extensões → DropCut</strong>.
    </div>
    <div class="row-gap" style="margin-top:4px;">
      <button type="button" class="btn-primary" id="btn-open-premiere" style="flex:1;">Abrir Adobe Premiere Pro →</button>
      <button type="button" class="btn-secondary" id="btn-close-modal">Fechar</button>
    </div>
  </div>
</div>

<script>
(function () {
  const qs = (id) => document.getElementById(id);
  const viewLogin = qs('view-login');
  const viewWelcome = qs('view-welcome');
  const stepPill = qs('win-step-pill');
  const accountChip = qs('account-chip');
  const headerSub = qs('header-sub');
  const loginStatus = qs('login-status');
  const welcomeStatus = qs('welcome-status');
  const modalSuccess = qs('install-success-modal');

  function setStatus(el, msg, kind) {
    el.className = 'status-msg' + (kind ? ' ' + kind : '');
    el.textContent = msg || '';
  }

  function showTab(mode) {
    const isReset = mode === 'reset';
    qs('tab-btn-login').className = 'tab-btn' + (isReset ? '' : ' active');
    qs('tab-btn-reset').className = 'tab-btn' + (isReset ? ' active' : '');
    qs('panel-login').classList.toggle('hidden', isReset);
    qs('panel-reset').classList.toggle('hidden', !isReset);
    setStatus(loginStatus, '');
  }

  qs('tab-btn-login').onclick = () => showTab('login');
  qs('tab-btn-reset').onclick = () => showTab('reset');

  function applyAuthStatus(st) {
    if (st && st.authenticated && !st.expired && !st.kicked) {
      viewLogin.classList.add('hidden');
      viewWelcome.classList.remove('hidden');
      stepPill.textContent = 'Etapa 3 de 3 • Instalar no Premiere';
      const badge = st.owner
        ? 'Criador'
        : st.lifetimeNumber
          ? 'Vitalício #' + String(st.lifetimeNumber).padStart(3, '0') + '/300'
          : 'Conta Ativa';
      accountChip.textContent = badge;
      accountChip.className = 'status-chip ok';
      headerSub.textContent = 'Conectado como ' + (st.email || st.testerLabel || 'Usuário');
      qs('welcome-account-summary').textContent = (st.email || st.testerLabel || '') + ' • PC: ' + (st.deviceName || 'Este dispositivo');
      qs('modal-success-text').innerHTML =
        'O DropCut Studio foi instalado no Adobe Premiere Pro!<br /><br />' +
        'Conta logada automaticamente: <strong>' + (st.email || st.testerLabel || 'Ativa') + '</strong> (' + badge + ').<br />' +
        'Abra o Premiere em <strong>Janela → Extensões → DropCut</strong>.';
    } else {
      viewWelcome.classList.add('hidden');
      viewLogin.classList.remove('hidden');
      stepPill.textContent = 'Etapa 2 de 3 • Login';
      accountChip.textContent = 'Aguardando Login';
      accountChip.className = 'status-chip';
      headerSub.textContent = 'Entre com o mesmo e-mail usado na compra';
      if (st && st.kicked && st.error) {
        setStatus(loginStatus, st.error, 'err');
      }
    }
  }

  async function refreshStatus() {
    try {
      const resp = await fetch('/api/v1/beta/status');
      const st = await resp.json();
      applyAuthStatus(st);
    } catch {
      setStatus(loginStatus, 'Aguardando motor local DropCut responder...', 'err');
    }
  }

  qs('btn-login-submit').onclick = async () => {
    const email = qs('inp-email').value.trim();
    const password = qs('inp-password').value;
    if (!email) {
      setStatus(loginStatus, 'Digite o e-mail usado na compra.', 'err');
      return;
    }
    if (!password && email.includes('@')) {
      setStatus(loginStatus, 'Digite sua senha (ou use a aba 1º Acesso / Criar Senha).', 'err');
      return;
    }
    const btn = qs('btn-login-submit');
    btn.disabled = true;
    setStatus(loginStatus, 'Validando conta e vinculando este computador...');
    try {
      const resp = await fetch('/api/v1/beta/activate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password }),
      });
      const data = await resp.json();
      if (!resp.ok || !data.authenticated) {
        setStatus(loginStatus, data.error || 'E-mail ou senha inválidos.', 'err');
      } else {
        setStatus(loginStatus, 'Login aprovado! Carregando boas-vindas...', 'ok');
        applyAuthStatus(data);
      }
    } catch (e) {
      setStatus(loginStatus, 'Falha de conexão ao autenticar.', 'err');
    } finally {
      btn.disabled = false;
    }
  };

  qs('btn-send-code').onclick = async () => {
    const email = qs('inp-reset-email').value.trim();
    if (!email || !email.includes('@')) {
      setStatus(loginStatus, 'Digite um e-mail válido primeiro.', 'err');
      return;
    }
    qs('btn-send-code').disabled = true;
    setStatus(loginStatus, 'Enviando código de 6 dígitos...');
    try {
      const resp = await fetch('/api/v1/beta/request-code', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email }),
      });
      const data = await resp.json();
      if (!resp.ok || !data.ok) {
        setStatus(loginStatus, data.error || 'E-mail não encontrado.', 'err');
      } else {
        setStatus(loginStatus, data.message || 'Código enviado! Verifique seu e-mail.', 'ok');
      }
    } catch {
      setStatus(loginStatus, 'Erro ao solicitar código.', 'err');
    } finally {
      qs('btn-send-code').disabled = false;
    }
  };

  qs('btn-reset-submit').onclick = async () => {
    const email = qs('inp-reset-email').value.trim();
    const code = qs('inp-reset-code').value.trim();
    const newPassword = qs('inp-reset-newpass').value;
    if (!email || !code || newPassword.length < 6) {
      setStatus(loginStatus, 'Preencha e-mail, código e nova senha (mínimo 6 caracteres).', 'err');
      return;
    }
    qs('btn-reset-submit').disabled = true;
    setStatus(loginStatus, 'Salvando nova senha e entrando...');
    try {
      const r1 = await fetch('/api/v1/beta/reset-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, code, newPassword }),
      });
      const d1 = await r1.json();
      if (!r1.ok || !d1.ok) {
        setStatus(loginStatus, d1.error || 'Código inválido ou expirado.', 'err');
        return;
      }
      const r2 = await fetch('/api/v1/beta/activate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password: newPassword }),
      });
      const d2 = await r2.json();
      if (d2.authenticated) {
        applyAuthStatus(d2);
      } else {
        showTab('login');
        qs('inp-email').value = email;
        setStatus(loginStatus, 'Senha salva! Agora clique em Entrar.', 'ok');
      }
    } catch {
      setStatus(loginStatus, 'Erro ao redefinir senha.', 'err');
    } finally {
      qs('btn-reset-submit').disabled = false;
    }
  };

  qs('btn-install-premiere').onclick = async () => {
    const btn = qs('btn-install-premiere');
    btn.disabled = true;
    const doSfx = qs('chk-sfx-offline').checked;
    const doOv = qs('chk-ov-offline').checked;
    try {
      if (doSfx || doOv) {
        setStatus(welcomeStatus, doOv ? 'Gerando SFX + Overlays 1080p offline...' : 'Preparando pack de SFX offline...');
        await fetch('/api/v1/beta/prepare-packs', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ prepareSfx: doSfx, prepareOverlays: doOv }),
        });
      }
      setStatus(welcomeStatus, 'Instalando plugin no Adobe Premiere Pro...');
      const resp = await fetch('/api/v1/beta/install-premiere-plugin', { method: 'POST' });
      const data = await resp.json();
      if (!resp.ok || !data.ok) {
        setStatus(welcomeStatus, data.error || 'Falha ao instalar no Premiere.', 'err');
        return;
      }
      setStatus(welcomeStatus, '✅ Plugin instalado com sucesso no Premiere!', 'ok');
      modalSuccess.classList.remove('hidden');
    } catch {
      setStatus(welcomeStatus, 'Erro ao instalar no Adobe Premiere Pro.', 'err');
    } finally {
      btn.disabled = false;
    }
  };

  qs('btn-open-premiere').onclick = async () => {
    await fetch('/api/v1/beta/open-premiere', { method: 'POST' }).catch(() => {});
    modalSuccess.classList.add('hidden');
  };
  qs('btn-close-modal').onclick = () => modalSuccess.classList.add('hidden');

  qs('btn-logout-account').onclick = async () => {
    await fetch('/api/v1/beta/logout', { method: 'POST' }).catch(() => {});
    applyAuthStatus({ authenticated: false });
    setStatus(loginStatus, 'Sessão encerrada neste computador.', 'ok');
  };

  qs('btn-uninstall-local').onclick = async () => {
    if (!confirm('Deseja desinstalar o DropCut Studio deste computador e remover o plugin do Premiere?')) return;
    setStatus(welcomeStatus, 'Desinstalando DropCut Studio...');
    const resp = await fetch('/api/v1/beta/uninstall', { method: 'POST' });
    const data = await resp.json();
    alert(data.message || 'DropCut Studio removido!');
  };

  refreshStatus();
})();
</script>
</body>
</html>`;
}
