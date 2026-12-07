/**
 * Built-in local activation, status & feedback HTML portal served at
 * http://127.0.0.1:48720/activate (used by macOS installer & desktop shortcut).
 */
export function renderLocalActivatePage(): string {
  return `<!doctype html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>DropCut Beta by RH Filmes — Ativação</title>
<style>
  *{box-sizing:border-box}
  body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:24px;
    background:radial-gradient(circle at top,#0f1c34 0%,#060911 70%);color:#f8fafc;
    font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif}
  .card{width:100%;max-width:460px;background:#0c1322;border:1px solid #1e293b;border-radius:16px;
    padding:26px;box-shadow:0 24px 60px rgba(0,0,0,.55)}
  .badge{display:inline-block;padding:4px 10px;border-radius:999px;font-size:11px;font-weight:700;
    background:#0c4a6e;color:#7dd3fc;letter-spacing:.04em;margin-bottom:10px}
  h1{margin:0 0 6px;font-size:22px}
  p.sub{margin:0 0 18px;color:#94a3b8;font-size:13px;line-height:1.5}
  label{display:block;font-size:12px;color:#cbd5e1;margin:12px 0 5px;font-weight:600}
  input,select,textarea{width:100%;background:#060a14;color:#f8fafc;border:1px solid #334155;
    border-radius:9px;padding:10px 12px;font-size:14px;outline:none}
  input:focus,select:focus,textarea:focus{border-color:#38bdf8}
  .btn{width:100%;margin-top:16px;background:linear-gradient(135deg,#0284c7,#2563eb);color:#fff;
    border:none;border-radius:10px;padding:12px;font-size:14px;font-weight:700;cursor:pointer}
  .btn:disabled{opacity:.6;cursor:wait}
  .btn-sec{background:#1e293b;margin-top:10px}
  .box{margin-top:14px;padding:12px 14px;border-radius:10px;font-size:13px;line-height:1.5}
  .ok{background:#052e23;border:1px solid #10b981;color:#a7f3d0}
  .err{background:#3f0d12;border:1px solid #ef4444;color:#fecaca}
  .info{background:#0f172a;border:1px solid #334155;color:#cbd5e1}
  .hide{display:none}
</style>
</head>
<body>
  <div class="card">
    <span class="badge">DROPCUT BETA • RH FILMES</span>
    <h1>Ativação do Plugin</h1>
    <p class="sub">Ative aqui uma única vez neste computador. Depois basta abrir o <b>Adobe Premiere Pro → Janela → Extensões → DropCut</b> que já estará tudo liberado!</p>

    <div id="view-login">
      <label for="inp-name">Seu Nome</label>
      <input id="inp-name" type="text" placeholder="Ex: João Silva">
      <label for="inp-code">Código de Acesso Beta</label>
      <input id="inp-code" type="text" placeholder="Ex: DCW1-8F3K9A ou DC-XXXXXX" style="text-transform:uppercase;font-weight:700;letter-spacing:.05em">
      <button id="btn-activate" class="btn">Ativar Acesso &amp; Liberar Premiere</button>
    </div>

    <div id="view-active" class="hide">
      <div class="box ok" id="active-summary"></div>
      <div class="box info">
        <b>Próximo passo:</b><br>
        Abra o <b>Adobe Premiere Pro</b> e acesse:<br>
        <code>Janela → Extensões (ou Plugins) → DropCut</code>
      </div>
      <hr style="border:none;border-top:1px solid #1e293b;margin:18px 0">
      <div style="font-weight:700;font-size:14px;margin-bottom:6px">Enviar Feedback rápido para o Roger</div>
      <label for="fb-cat">Categoria</label>
      <select id="fb-cat">
        <option value="Geral">Opinião Geral</option>
        <option value="Bug">Reportar Bug / Erro</option>
        <option value="Sugestao">Sugestão de Melhoria</option>
        <option value="Performance">Velocidade / Desempenho</option>
      </select>
      <label for="fb-msg">Mensagem</label>
      <textarea id="fb-msg" rows="3" placeholder="Conte o que achou, bugs ou ideias..."></textarea>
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
      activeSummary.innerHTML = "✅ <b>DropCut liberado neste computador!</b><br>Testador: <b>" +
        (st.testerLabel || st.testerName || st.code || "Beta") + "</b><br>Tempo restante: <b>" + hrs + "</b>";
    } else {
      viewLogin.classList.remove("hide");
      viewActive.classList.add("hide");
      if (st && st.expired) {
        showMsg(st.error || "Seu período de teste expirou. Digite um novo código ou peça mais tempo ao Roger.", "err");
      }
    }
  }

  async function refresh() {
    try {
      var res = await fetch("/api/v1/beta/status");
      var st = await res.json();
      renderStatus(st);
    } catch (e) {
      showMsg("Aguardando DropCut Engine iniciar...", "info");
    }
  }

  document.getElementById("btn-activate").addEventListener("click", async function() {
    var btn = this;
    var name = document.getElementById("inp-name").value.trim();
    var code = document.getElementById("inp-code").value.trim().toUpperCase();
    if (!code) { showMsg("Digite o código de acesso enviado pelo Roger.", "err"); return; }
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
        showMsg("Ativado com sucesso! Pode abrir o Adobe Premiere Pro.", "ok");
        renderStatus(st);
      }
    } catch (e) {
      showMsg("Erro ao conectar ao servidor de ativação.", "err");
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
        showMsg("Feedback enviado para o Roger! Muito obrigado.", "ok");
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
