import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { collectFilesRecursive, writeZipFile } from "./zipHelper.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const RELEASES_DIR = path.join(ROOT, "releases");
const STAGING = path.join(RELEASES_DIR, "staging-win");
const OUT_EXE = path.join(RELEASES_DIR, "DropCut-Beta-Setup-Win64.exe");
const CSC = "C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe";

function copyFiltered(src, dst, filterFn = () => true) {
  if (!fs.existsSync(src)) return;
  const st = fs.statSync(src);
  if (!filterFn(src, st.isDirectory())) return;
  if (st.isDirectory()) {
    fs.mkdirSync(dst, { recursive: true });
    for (const entry of fs.readdirSync(src)) {
      copyFiltered(path.join(src, entry), path.join(dst, entry), filterFn);
    }
  } else {
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(src, dst);
  }
}

// Shared C# 5 dark WinForms Login / Status / Feedback UI used both inside Setup Wizard and standalone DropCut-Login.exe
const SHARED_LOGIN_CS = `
using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;

public static class DropCutApi {
  public const string BaseUrl = "http://127.0.0.1:48720";

  public static string EscapeJson(string s) {
    if (string.IsNullOrEmpty(s)) return "";
    var sb = new StringBuilder();
    foreach (char c in s) {
      if (c == '\\\\') sb.Append("\\\\\\\\");
      else if (c == '"') sb.Append("\\\\\\"");
      else if (c == '\\n') sb.Append("\\\\n");
      else if (c == '\\r') sb.Append("\\\\r");
      else if (c == '\\t') sb.Append("\\\\t");
      else sb.Append(c);
    }
    return sb.ToString();
  }

  public static bool ReadBool(string json, string key) {
    var m = Regex.Match(json ?? "", "\\"" + Regex.Escape(key) + "\\"\\\\s*:\\\\s*(true|false)", RegexOptions.IgnoreCase);
    return m.Success && m.Groups[1].Value.Equals("true", StringComparison.OrdinalIgnoreCase);
  }

  public static double ReadDouble(string json, string key) {
    var m = Regex.Match(json ?? "", "\\"" + Regex.Escape(key) + "\\"\\\\s*:\\\\s*(-?[0-9]+(\\\\.[0-9]+)?)", RegexOptions.IgnoreCase);
    double v;
    if (m.Success && double.TryParse(m.Groups[1].Value, System.Globalization.NumberStyles.Any, System.Globalization.CultureInfo.InvariantCulture, out v)) return v;
    return 0;
  }

  public static string ReadString(string json, string key) {
    var m = Regex.Match(json ?? "", "\\"" + Regex.Escape(key) + "\\"\\\\s*:\\\\s*\\"((?:[^\\\\\\"]|\\\\.)*)\\"", RegexOptions.IgnoreCase);
    if (!m.Success) return "";
    return Regex.Unescape(m.Groups[1].Value);
  }

  public static string Get(string path) {
    using (var wc = new WebClient()) {
      wc.Encoding = Encoding.UTF8;
      return wc.DownloadString(BaseUrl + path);
    }
  }

  public static string PostJson(string path, string jsonBody) {
    var req = (HttpWebRequest)WebRequest.Create(BaseUrl + path);
    req.Method = "POST";
    req.ContentType = "application/json; charset=utf-8";
    req.Timeout = 15000;
    byte[] data = Encoding.UTF8.GetBytes(jsonBody);
    req.ContentLength = data.Length;
    using (var stream = req.GetRequestStream()) {
      stream.Write(data, 0, data.Length);
    }
    try {
      using (var resp = (HttpWebResponse)req.GetResponse())
      using (var sr = new StreamReader(resp.GetResponseStream(), Encoding.UTF8)) {
        return sr.ReadToEnd();
      }
    } catch (WebException wex) {
      if (wex.Response != null) {
        using (var sr = new StreamReader(wex.Response.GetResponseStream(), Encoding.UTF8)) {
          return sr.ReadToEnd();
        }
      }
      throw;
    }
  }

  public static bool WaitForEngine(int maxWaitMs) {
    int waited = 0;
    while (waited < maxWaitMs) {
      try {
        string h = Get("/health");
        if (ReadBool(h, "ok")) return true;
      } catch {}
      Thread.Sleep(350);
      waited += 350;
    }
    return false;
  }

  public static void EnsureEngineRunning() {
    if (WaitForEngine(700)) return;
    string dest = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "DropCut");
    string vbs = Path.Combine(dest, "DropCut-Engine-Silent.vbs");
    if (File.Exists(vbs)) {
      try {
        Process.Start(new ProcessStartInfo("wscript.exe", "\\"" + vbs + "\\"") { UseShellExecute = true });
      } catch {}
      WaitForEngine(9000);
    }
  }
}

public class DropCutLoginPanel : Panel {
  private Label lblHeader;
  private Label lblSub;
  private Panel pnlForm;
  private TextBox txtName;
  private TextBox txtCode;
  private Button btnActivate;
  private Panel pnlActive;
  private Label lblActiveInfo;
  private TextBox txtFeedback;
  private Button btnSendFeedback;
  private Label lblStatus;
  private Button btnClose;
  private Action onClose;

  public DropCutLoginPanel(Action onCloseAction) {
    this.onClose = onCloseAction;
    this.Dock = DockStyle.Fill;
    this.BackColor = Color.FromArgb(10, 15, 28);
    this.Padding = new Padding(26);
    BuildUi();
  }

  private void BuildUi() {
    var badge = new Label {
      Text = "DROPCUT BETA • RH FILMES",
      ForeColor = Color.FromArgb(125, 211, 252),
      BackColor = Color.FromArgb(12, 74, 110),
      Font = new Font("Segoe UI", 8.5f, FontStyle.Bold),
      AutoSize = true,
      Padding = new Padding(8, 3, 8, 3),
      Location = new Point(26, 20)
    };
    this.Controls.Add(badge);

    lblHeader = new Label {
      Text = "Ativar DropCut no Premiere",
      ForeColor = Color.White,
      Font = new Font("Segoe UI", 16f, FontStyle.Bold),
      AutoSize = true,
      Location = new Point(26, 50)
    };
    this.Controls.Add(lblHeader);

    lblSub = new Label {
      Text = "Faça login aqui uma única vez. Quando abrir o Adobe Premiere Pro, o plugin já estará instalado e desbloqueado!",
      ForeColor = Color.FromArgb(148, 163, 184),
      Font = new Font("Segoe UI", 9.5f),
      Size = new Size(440, 38),
      Location = new Point(26, 84)
    };
    this.Controls.Add(lblSub);

    // Login Form Panel
    pnlForm = new Panel {
      Location = new Point(26, 130),
      Size = new Size(440, 190),
      BackColor = Color.FromArgb(15, 23, 42),
      Padding = new Padding(16)
    };

    var lName = new Label { Text = "Seu Nome", ForeColor = Color.FromArgb(203, 213, 225), Font = new Font("Segoe UI", 9f, FontStyle.Bold), Location = new Point(16, 14), AutoSize = true };
    txtName = new TextBox {
      Location = new Point(16, 36),
      Size = new Size(406, 28),
      BackColor = Color.FromArgb(6, 10, 20),
      ForeColor = Color.White,
      BorderStyle = BorderStyle.FixedSingle,
      Font = new Font("Segoe UI", 10.5f)
    };

    var lCode = new Label { Text = "Código de Acesso Beta (enviado pelo Roger)", ForeColor = Color.FromArgb(203, 213, 225), Font = new Font("Segoe UI", 9f, FontStyle.Bold), Location = new Point(16, 74), AutoSize = true };
    txtCode = new TextBox {
      Location = new Point(16, 96),
      Size = new Size(406, 28),
      BackColor = Color.FromArgb(6, 10, 20),
      ForeColor = Color.FromArgb(250, 204, 21),
      BorderStyle = BorderStyle.FixedSingle,
      Font = new Font("Consolas", 11.5f, FontStyle.Bold),
      CharacterCasing = CharacterCasing.Upper
    };

    btnActivate = new Button {
      Text = "Ativar Acesso Beta",
      Location = new Point(16, 138),
      Size = new Size(406, 38),
      FlatStyle = FlatStyle.Flat,
      BackColor = Color.FromArgb(2, 132, 199),
      ForeColor = Color.White,
      Font = new Font("Segoe UI", 10.5f, FontStyle.Bold),
      Cursor = Cursors.Hand
    };
    btnActivate.FlatAppearance.BorderSize = 0;
    btnActivate.Click += OnActivateClick;

    pnlForm.Controls.AddRange(new Control[] { lName, txtName, lCode, txtCode, btnActivate });
    this.Controls.Add(pnlForm);

    // Active Status + Feedback Panel
    pnlActive = new Panel {
      Location = new Point(26, 130),
      Size = new Size(440, 235),
      BackColor = Color.FromArgb(15, 23, 42),
      Visible = false
    };

    lblActiveInfo = new Label {
      Location = new Point(16, 14),
      Size = new Size(408, 86),
      BackColor = Color.FromArgb(5, 46, 35),
      ForeColor = Color.FromArgb(167, 243, 208),
      Font = new Font("Segoe UI", 9.5f),
      Padding = new Padding(10)
    };

    var lFb = new Label { Text = "Enviar Feedback rápido para o Roger (opcional)", ForeColor = Color.FromArgb(203, 213, 225), Font = new Font("Segoe UI", 9f, FontStyle.Bold), Location = new Point(16, 110), AutoSize = true };
    txtFeedback = new TextBox {
      Location = new Point(16, 132),
      Size = new Size(408, 54),
      Multiline = true,
      BackColor = Color.FromArgb(6, 10, 20),
      ForeColor = Color.White,
      BorderStyle = BorderStyle.FixedSingle,
      Font = new Font("Segoe UI", 9.5f)
    };
    btnSendFeedback = new Button {
      Text = "Enviar Feedback",
      Location = new Point(16, 193),
      Size = new Size(165, 32),
      FlatStyle = FlatStyle.Flat,
      BackColor = Color.FromArgb(30, 41, 59),
      ForeColor = Color.White,
      Font = new Font("Segoe UI", 9f, FontStyle.Bold),
      Cursor = Cursors.Hand
    };
    btnSendFeedback.FlatAppearance.BorderSize = 0;
    btnSendFeedback.Click += OnSendFeedbackClick;

    pnlActive.Controls.AddRange(new Control[] { lblActiveInfo, lFb, txtFeedback, btnSendFeedback });
    this.Controls.Add(pnlActive);

    lblStatus = new Label {
      Location = new Point(26, 372),
      Size = new Size(440, 42),
      ForeColor = Color.FromArgb(56, 189, 248),
      Font = new Font("Segoe UI", 9.2f)
    };
    this.Controls.Add(lblStatus);

    btnClose = new Button {
      Text = "Fechar",
      Location = new Point(356, 422),
      Size = new Size(110, 34),
      FlatStyle = FlatStyle.Flat,
      BackColor = Color.FromArgb(30, 41, 59),
      ForeColor = Color.White,
      Font = new Font("Segoe UI", 9.5f, FontStyle.Bold),
      Cursor = Cursors.Hand
    };
    btnClose.FlatAppearance.BorderSize = 0;
    btnClose.Click += delegate { if (onClose != null) onClose(); };
    this.Controls.Add(btnClose);
  }

  public void RefreshBetaState() {
    lblStatus.ForeColor = Color.FromArgb(56, 189, 248);
    lblStatus.Text = "Verificando conexão com DropCut Engine...";
    var t = new Thread(delegate() {
      DropCutApi.EnsureEngineRunning();
      string stJson = "";
      try { stJson = DropCutApi.Get("/api/v1/beta/status"); } catch {}
      if (!this.IsHandleCreated) return;
      this.BeginInvoke((Action)delegate {
        ApplyStatusJson(stJson);
      });
    });
    t.IsBackground = true;
    t.Start();
  }

  private void ApplyStatusJson(string json) {
    if (string.IsNullOrEmpty(json)) {
      lblStatus.ForeColor = Color.FromArgb(248, 113, 113);
      lblStatus.Text = "Engine iniciando em segundo plano. Você também pode ativar direto dentro do Premiere.";
      return;
    }
    bool auth = DropCutApi.ReadBool(json, "authenticated");
    bool expired = DropCutApi.ReadBool(json, "expired");
    bool owner = DropCutApi.ReadBool(json, "owner");
    string label = DropCutApi.ReadString(json, "testerLabel");
    if (string.IsNullOrEmpty(label)) label = DropCutApi.ReadString(json, "testerName");
    double remMs = DropCutApi.ReadDouble(json, "remainingMs");
    string err = DropCutApi.ReadString(json, "error");

    if (auth && !expired) {
      pnlForm.Visible = false;
      pnlActive.Visible = true;
      string timeText = owner ? "Ilimitado (Dono)" : (remMs / 3600000.0).ToString("0.0") + " horas restantes";
      lblActiveInfo.Text = "✅ DropCut ATIVO neste computador!\\n" +
        "Testador: " + (string.IsNullOrEmpty(label) ? "Beta" : label) + "  |  Validade: " + timeText + "\\n\\n" +
        "Agora abra o Adobe Premiere Pro -> Janela -> Extensões (ou Plugins) -> DropCut.";
      lblHeader.Text = "Tudo Pronto para Usar!";
      lblSub.Text = "O plugin já está instalado e liberado no seu Adobe Premiere Pro.";
      lblStatus.ForeColor = Color.FromArgb(52, 211, 153);
      lblStatus.Text = "Licença validada com sucesso neste computador.";
      btnClose.Text = "Concluir";
    } else {
      pnlForm.Visible = true;
      pnlActive.Visible = false;
      if (expired && !string.IsNullOrEmpty(err)) {
        lblStatus.ForeColor = Color.FromArgb(248, 113, 113);
        lblStatus.Text = err;
      } else {
        lblStatus.ForeColor = Color.FromArgb(148, 163, 184);
        lblStatus.Text = "Digite seu nome e o código enviado pelo Roger para liberar o plugin.";
      }
    }
  }

  private void OnActivateClick(object sender, EventArgs e) {
    string name = txtName.Text.Trim();
    string code = txtCode.Text.Trim().ToUpperInvariant();
    if (string.IsNullOrEmpty(code)) {
      lblStatus.ForeColor = Color.FromArgb(248, 113, 113);
      lblStatus.Text = "Digite o código de acesso Beta antes de continuar.";
      return;
    }
    btnActivate.Enabled = false;
    lblStatus.ForeColor = Color.FromArgb(56, 189, 248);
    lblStatus.Text = "Validando código no servidor DropCut...";

    var t = new Thread(delegate() {
      string resp = "";
      string exMsg = "";
      try {
        DropCutApi.EnsureEngineRunning();
        string body = "{\\"code\\":\\"" + DropCutApi.EscapeJson(code) + "\\",\\"testerName\\":\\"" + DropCutApi.EscapeJson(name) + "\\"}";
        resp = DropCutApi.PostJson("/api/v1/beta/activate", body);
      } catch (Exception ex) {
        exMsg = ex.Message;
      }
      if (!this.IsHandleCreated) return;
      this.BeginInvoke((Action)delegate {
        btnActivate.Enabled = true;
        if (!string.IsNullOrEmpty(exMsg)) {
          lblStatus.ForeColor = Color.FromArgb(248, 113, 113);
          lblStatus.Text = "Erro de conexão: " + exMsg;
          return;
        }
        bool ok = DropCutApi.ReadBool(resp, "authenticated");
        if (!ok) {
          lblStatus.ForeColor = Color.FromArgb(248, 113, 113);
          string err = DropCutApi.ReadString(resp, "error");
          lblStatus.Text = string.IsNullOrEmpty(err) ? "Código inválido ou bloqueado." : err;
          return;
        }
        ApplyStatusJson(resp);
      });
    });
    t.IsBackground = true;
    t.Start();
  }

  private void OnSendFeedbackClick(object sender, EventArgs e) {
    string msg = txtFeedback.Text.Trim();
    if (string.IsNullOrEmpty(msg)) {
      lblStatus.ForeColor = Color.FromArgb(248, 113, 113);
      lblStatus.Text = "Escreva seu feedback antes de enviar.";
      return;
    }
    btnSendFeedback.Enabled = false;
    var t = new Thread(delegate() {
      string resp = "";
      try {
        string body = "{\\"category\\":\\"Geral\\",\\"rating\\":5,\\"message\\":\\"" + DropCutApi.EscapeJson(msg) + "\\"}";
        resp = DropCutApi.PostJson("/api/v1/beta/feedback", body);
      } catch {}
      if (!this.IsHandleCreated) return;
      this.BeginInvoke((Action)delegate {
        btnSendFeedback.Enabled = true;
        if (DropCutApi.ReadBool(resp, "ok")) {
          txtFeedback.Text = "";
          lblStatus.ForeColor = Color.FromArgb(52, 211, 153);
          lblStatus.Text = "Feedback enviado para o Roger! Muito obrigado.";
        } else {
          lblStatus.ForeColor = Color.FromArgb(248, 113, 113);
          lblStatus.Text = "Não foi possível enviar o feedback agora.";
        }
      });
    });
    t.IsBackground = true;
    t.Start();
  }
}
`;

console.log("[1/5] Construindo panel (release minificado) e DropCut-Premiere.ccx...");
execFileSync("cmd.exe", ["/c", "npm", "--prefix", path.join(ROOT, "panel"), "run", "build"], {
  stdio: "inherit",
  env: { ...process.env, DROPCUT_RELEASE: "1" },
});
execFileSync(process.execPath, [path.join(__dirname, "package-ccx.mjs")], { stdio: "inherit" });

console.log("[2/5] Preparando staging Windows limpo...");
fs.rmSync(STAGING, { recursive: true, force: true });
fs.mkdirSync(STAGING, { recursive: true });
const staleDdf = path.join(RELEASES_DIR, "~DropCut-Beta-Setup-Win64.DDF");
if (fs.existsSync(staleDdf)) fs.unlinkSync(staleDdf);

fs.copyFileSync(process.execPath, path.join(STAGING, "node.exe"));
fs.copyFileSync(path.join(RELEASES_DIR, "DropCut-Premiere.ccx"), path.join(STAGING, "DropCut-Premiere.ccx"));

const ENGINE_SRC = path.join(ROOT, "engine");
const ENGINE_DST = path.join(STAGING, "engine");
fs.mkdirSync(ENGINE_DST, { recursive: true });

fs.copyFileSync(path.join(ENGINE_SRC, "package.json"), path.join(ENGINE_DST, "package.json"));
if (fs.existsSync(path.join(ENGINE_SRC, "beta-config.json"))) {
  fs.copyFileSync(path.join(ENGINE_SRC, "beta-config.json"), path.join(ENGINE_DST, "beta-config.json"));
}

copyFiltered(path.join(ENGINE_SRC, "dist"), path.join(ENGINE_DST, "dist"), (fullPath) => {
  const norm = fullPath.replace(/\\/g, "/");
  return !norm.endsWith(".map") && !norm.endsWith(".d.ts");
});

// Assets: skip heavy pre-rendered overlays (exported separately in DropCut-Extras-Overlays-Pack.zip)
copyFiltered(path.join(ENGINE_SRC, "assets"), path.join(ENGINE_DST, "assets"), (fullPath) => {
  const norm = fullPath.replace(/\\/g, "/");
  if (norm.includes("/assets/overlays/")) return false;
  return true;
});
fs.mkdirSync(path.join(ENGINE_DST, "assets", "overlays"), { recursive: true });

// Runtime dependencies only, pruning non-Win64 prebuilds in onnxruntime-node
const RUNTIME_NM = ["demucs", "ffmpeg-static", "onnxruntime-node"];
for (const pkg of RUNTIME_NM) {
  copyFiltered(path.join(ENGINE_SRC, "node_modules", pkg), path.join(ENGINE_DST, "node_modules", pkg), (fullPath) => {
    const norm = fullPath.replace(/\\/g, "/");
    if (norm.includes("/onnxruntime-node/bin/napi-v6/")) {
      const rest = norm.split("/onnxruntime-node/bin/napi-v6/")[1];
      if (rest && !rest.startsWith("win32")) return false;
      if (rest && rest.startsWith("win32/") && rest !== "win32/x64" && !rest.startsWith("win32/x64/")) {
        return false;
      }
    }
    if (norm.endsWith(".d.ts") || norm.endsWith(".map")) return false;
    return true;
  });
}

fs.writeFileSync(
  path.join(STAGING, "DropCut-Engine-Silent.vbs"),
  `Set WshShell = CreateObject("WScript.Shell")\r\nWshShell.CurrentDirectory = CreateObject("Scripting.FileSystemObject").GetParentFolderName(WScript.ScriptFullName)\r\nWshShell.Run """node.exe"" ""engine\\dist\\server.js""", 0, False\r\n`,
  "utf8"
);

fs.writeFileSync(
  path.join(STAGING, "Start-DropCut-Engine.bat"),
  `@echo off\r\ncd /d "%~dp0"\r\ntitle DropCut Engine (127.0.0.1:48720)\r\necho Iniciando DropCut Engine...\r\n"node.exe" "engine\\dist\\server.js"\r\npause\r\n`,
  "utf8"
);

console.log("[3/5] Compilando aplicativo DropCut-Login.exe (~16 KB)...");
const LOGIN_CS = path.join(STAGING, "DropCutLoginApp.cs");
const LOGIN_EXE = path.join(STAGING, "DropCut-Login.exe");
fs.writeFileSync(
  LOGIN_CS,
  SHARED_LOGIN_CS + `
class DropCutLoginProgram {
  [STAThread]
  static void Main() {
    Application.EnableVisualStyles();
    Application.SetCompatibleTextRenderingDefault(false);
    var form = new Form {
      Text = "DropCut Beta by RH Filmes — Login & Status",
      ClientSize = new Size(494, 476),
      FormBorderStyle = FormBorderStyle.FixedDialog,
      MaximizeBox = false,
      StartPosition = FormStartPosition.CenterScreen,
      BackColor = Color.FromArgb(10, 15, 28)
    };
    var panel = new DropCutLoginPanel(delegate { form.Close(); });
    form.Controls.Add(panel);
    form.Shown += delegate { panel.RefreshBetaState(); };
    Application.Run(form);
  }
}
`,
  "utf8"
);
execFileSync(
  CSC,
  [
    "/nologo",
    "/platform:x64",
    "/target:winexe",
    `/out:${LOGIN_EXE}`,
    "/reference:System.Drawing.dll",
    "/reference:System.Windows.Forms.dll",
    LOGIN_CS,
  ],
  { stdio: "inherit" }
);

const PAYLOAD_ZIP = path.join(STAGING, "payload.zip");
const payloadEntries = [
  { diskPath: path.join(STAGING, "node.exe"), zipName: "node.exe" },
  { diskPath: path.join(STAGING, "DropCut-Premiere.ccx"), zipName: "DropCut-Premiere.ccx" },
  { diskPath: path.join(STAGING, "DropCut-Login.exe"), zipName: "DropCut-Login.exe" },
  { diskPath: path.join(STAGING, "DropCut-Engine-Silent.vbs"), zipName: "DropCut-Engine-Silent.vbs" },
  { diskPath: path.join(STAGING, "Start-DropCut-Engine.bat"), zipName: "Start-DropCut-Engine.bat" },
  ...collectFilesRecursive(ENGINE_DST, "engine"),
];
writeZipFile(PAYLOAD_ZIP, payloadEntries);
console.log("Payload ZIP:", PAYLOAD_ZIP, `${(fs.statSync(PAYLOAD_ZIP).size / 1048576).toFixed(1)} MB (${payloadEntries.length} arquivos)`);

console.log("[4/5] Compilando DropCut-Beta-Setup-Win64.exe com Instalacao Silenciosa + Tela de Login...");
const INSTALLER_CS = path.join(STAGING, "Installer.cs");
fs.writeFileSync(
  INSTALLER_CS,
  "using System.IO.Compression;\r\n" +
    SHARED_LOGIN_CS +
    `
class DropCutSetupForm : Form {
  private Panel pnlInstall;
  private Label lblStep;
  private ProgressBar bar;
  private Button btnInstall;
  private DropCutLoginPanel loginPanel;

  public DropCutSetupForm() {
    this.Text = "DropCut Beta by RH Filmes — Instalador";
    this.ClientSize = new Size(494, 476);
    this.FormBorderStyle = FormBorderStyle.FixedDialog;
    this.MaximizeBox = false;
    this.StartPosition = FormStartPosition.CenterScreen;
    this.BackColor = Color.FromArgb(10, 15, 28);

    BuildInstallPanel();
    loginPanel = new DropCutLoginPanel(delegate { this.Close(); });
    loginPanel.Visible = false;
    this.Controls.Add(loginPanel);
  }

  private void BuildInstallPanel() {
    pnlInstall = new Panel { Dock = DockStyle.Fill, BackColor = Color.FromArgb(10, 15, 28) };

    var badge = new Label {
      Text = "INSTALADOR OFICIAL • WINDOWS 64-BIT",
      ForeColor = Color.FromArgb(125, 211, 252),
      BackColor = Color.FromArgb(12, 74, 110),
      Font = new Font("Segoe UI", 8.5f, FontStyle.Bold),
      AutoSize = true,
      Padding = new Padding(8, 4, 8, 4),
      Location = new Point(28, 28)
    };
    var title = new Label {
      Text = "DropCut — Event & Aftermovie Studio",
      ForeColor = Color.White,
      Font = new Font("Segoe UI", 16f, FontStyle.Bold),
      AutoSize = true,
      Location = new Point(28, 64)
    };
    var desc = new Label {
      Text = "Este instalador faz tudo automaticamente para você:\\n\\n" +
        "• Instala o motor DropCut AI em segundo plano\\n" +
        "• Adiciona o plugin direto no Adobe Premiere Pro (Janela > Extensões)\\n" +
        "• Abre a tela de ativação logo em seguida para você liberar seu acesso",
      ForeColor = Color.FromArgb(203, 213, 225),
      Font = new Font("Segoe UI", 10f),
      Size = new Size(438, 130),
      Location = new Point(28, 108)
    };

    lblStep = new Label {
      Text = "Pronto para instalar.",
      ForeColor = Color.FromArgb(56, 189, 248),
      Font = new Font("Segoe UI", 9.5f),
      Size = new Size(438, 26),
      Location = new Point(28, 272)
    };

    bar = new ProgressBar {
      Location = new Point(28, 304),
      Size = new Size(438, 18),
      Minimum = 0,
      Maximum = 100,
      Value = 0
    };

    btnInstall = new Button {
      Text = "Instalar DropCut Beta Agora",
      Location = new Point(28, 354),
      Size = new Size(438, 44),
      FlatStyle = FlatStyle.Flat,
      BackColor = Color.FromArgb(2, 132, 199),
      ForeColor = Color.White,
      Font = new Font("Segoe UI", 11f, FontStyle.Bold),
      Cursor = Cursors.Hand
    };
    btnInstall.FlatAppearance.BorderSize = 0;
    btnInstall.Click += OnInstallClick;

    pnlInstall.Controls.AddRange(new Control[] { badge, title, desc, lblStep, bar, btnInstall });
    this.Controls.Add(pnlInstall);
  }

  private void UpdateProgress(int pct, string text) {
    if (!this.IsHandleCreated) return;
    this.BeginInvoke((Action)delegate {
      bar.Value = Math.Max(0, Math.Min(100, pct));
      lblStep.ForeColor = Color.FromArgb(56, 189, 248);
      lblStep.Text = text;
    });
  }

  private void OnInstallClick(object sender, EventArgs e) {
    btnInstall.Enabled = false;
    var t = new Thread(RunInstallation);
    t.IsBackground = true;
    t.Start();
  }

  private void RunInstallation() {
    string dest = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "DropCut");
    string startup = Environment.GetFolderPath(Environment.SpecialFolder.Startup);
    string tempZip = Path.Combine(Path.GetTempPath(), "dropcut_beta_payload_" + Guid.NewGuid().ToString("N") + ".zip");

    try {
      UpdateProgress(10, "Preparando diretório de instalação...");
      try {
        var killPsi = new ProcessStartInfo("powershell.exe",
          "-NoProfile -Command \\"Get-CimInstance Win32_Process -Filter 'Name=\\\\'node.exe\\\\'' | Where-Object { $_.CommandLine -like '*DropCut*' -and $_.CommandLine -like '*server.js*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }\\"") {
          CreateNoWindow = true,
          UseShellExecute = false
        };
        var kp = Process.Start(killPsi);
        if (kp != null) kp.WaitForExit(5000);
      } catch {}

      using (Stream res = System.Reflection.Assembly.GetExecutingAssembly().GetManifestResourceStream("DropCutPayload.zip")) {
        if (res == null) throw new Exception("Payload interno não encontrado.");
        using (FileStream fs = new FileStream(tempZip, FileMode.Create, FileAccess.Write)) {
          res.CopyTo(fs);
        }
      }

      string engineDir = Path.Combine(dest, "engine");
      if (Directory.Exists(engineDir)) {
        try { Directory.Delete(engineDir, true); } catch {}
      }
      Directory.CreateDirectory(dest);

      UpdateProgress(35, "Extraindo DropCut Engine, FFmpeg e IA...");
      using (var archive = System.IO.Compression.ZipFile.OpenRead(tempZip)) {
        foreach (var entry in archive.Entries) {
          if (string.IsNullOrEmpty(entry.Name)) continue;
          string outPath = Path.GetFullPath(Path.Combine(dest, entry.FullName));
          if (!outPath.StartsWith(Path.GetFullPath(dest), StringComparison.OrdinalIgnoreCase)) continue;
          Directory.CreateDirectory(Path.GetDirectoryName(outPath));
          entry.ExtractToFile(outPath, true);
        }
      }

      UpdateProgress(65, "Instalando plugin silenciosamente no Adobe Premiere Pro...");
      string ccxPath = Path.Combine(dest, "DropCut-Premiere.ccx");
      InstallPremierePluginSilently(ccxPath);

      UpdateProgress(82, "Criando atalho DropCut Beta e autostart...");
      string vbsSrc = Path.Combine(dest, "DropCut-Engine-Silent.vbs");
      string vbsStartup = Path.Combine(startup, "DropCutEngine.vbs");
      if (File.Exists(vbsSrc)) {
        File.Copy(vbsSrc, vbsStartup, true);
        Process.Start(new ProcessStartInfo("wscript.exe", "\\"" + vbsSrc + "\\"") { UseShellExecute = true });
      }
      CreateShortcuts(Path.Combine(dest, "DropCut-Login.exe"));

      UpdateProgress(92, "Iniciando DropCut Engine (127.0.0.1:48720)...");
      DropCutApi.WaitForEngine(9000);

      UpdateProgress(100, "Instalação concluída!");
      this.BeginInvoke((Action)delegate {
        pnlInstall.Visible = false;
        loginPanel.Visible = true;
        loginPanel.RefreshBetaState();
      });
    } catch (Exception ex) {
      this.BeginInvoke((Action)delegate {
        btnInstall.Enabled = true;
        lblStep.ForeColor = Color.FromArgb(248, 113, 113);
        lblStep.Text = "Erro: " + ex.Message;
        MessageBox.Show("Erro na instalação: " + ex.Message, "DropCut Beta - Erro", MessageBoxButtons.OK, MessageBoxIcon.Error);
      });
    } finally {
      try { if (File.Exists(tempZip)) File.Delete(tempZip); } catch {}
    }
  }

  private void InstallPremierePluginSilently(string ccxPath) {
    if (!File.Exists(ccxPath)) return;
    // 1) Try official Adobe UnifiedPluginInstallerAgent silently (/install)
    string upia = @"C:\\Program Files\\Common Files\\Adobe\\Adobe Desktop Common\\RemoteComponents\\UPI\\UnifiedPluginInstallerAgent\\UnifiedPluginInstallerAgent.exe";
    if (File.Exists(upia)) {
      try {
        var psi = new ProcessStartInfo(upia, "/install \\"" + ccxPath + "\\"") {
          CreateNoWindow = true,
          UseShellExecute = false
        };
        var p = Process.Start(psi);
        if (p != null) p.WaitForExit(15000);
      } catch {}
    }

    // 2) Guaranteed direct UXP deployment + premierepro.json registration (works even without Creative Cloud UI)
    try {
      string appData = Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData);
      string pluginExt = Path.Combine(appData, @"Adobe\\UXP\\Plugins\\External\\com.dropcut.premiere_0.1.0");
      Directory.CreateDirectory(pluginExt);
      using (var arc = System.IO.Compression.ZipFile.OpenRead(ccxPath)) {
        foreach (var entry in arc.Entries) {
          if (string.IsNullOrEmpty(entry.Name)) continue;
          string outFile = Path.GetFullPath(Path.Combine(pluginExt, entry.FullName));
          if (!outFile.StartsWith(Path.GetFullPath(pluginExt), StringComparison.OrdinalIgnoreCase)) continue;
          Directory.CreateDirectory(Path.GetDirectoryName(outFile));
          entry.ExtractToFile(outFile, true);
        }
      }

      string infoDir = Path.Combine(appData, @"Adobe\\UXP\\PluginsInfo\\v1");
      Directory.CreateDirectory(infoDir);
      string infoFile = Path.Combine(infoDir, "premierepro.json");
      string pluginObj = "{\\"hostMinVersion\\":\\"25.2.0\\",\\"name\\":\\"DropCut — Event & Aftermovie Studio\\",\\"path\\":\\"$localPlugins\\\\\\\\External\\\\\\\\com.dropcut.premiere_0.1.0\\",\\"pluginId\\":\\"com.dropcut.premiere\\",\\"status\\":\\"enabled\\",\\"type\\":\\"uxp\\",\\"versionString\\":\\"0.1.0\\"}";
      if (!File.Exists(infoFile)) {
        File.WriteAllText(infoFile, "{\\"plugins\\":[" + pluginObj + "]}", new UTF8Encoding(false));
      } else {
        string existing = File.ReadAllText(infoFile, Encoding.UTF8);
        if (!existing.Contains("com.dropcut.premiere")) {
          if (Regex.IsMatch(existing, "\\"plugins\\"\\\\s*:\\\\s*\\\\[\\\\s*\\\\]")) {
            existing = Regex.Replace(existing, "\\"plugins\\"\\\\s*:\\\\s*\\\\[\\\\s*\\\\]", "\\"plugins\\":[" + pluginObj + "]");
          } else {
            existing = Regex.Replace(existing, "\\"plugins\\"\\\\s*:\\\\s*\\\\[", "\\"plugins\\":[" + pluginObj + ",");
          }
          File.WriteAllText(infoFile, existing, new UTF8Encoding(false));
        }
      }
    } catch {}
  }

  private void CreateShortcuts(string targetExe) {
    if (!File.Exists(targetExe)) return;
    try {
      string desktopLnk = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory), "DropCut Beta.lnk");
      string startLnk = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs), "DropCut Beta.lnk");
      string scVbs = Path.Combine(Path.GetTempPath(), "dropcut_sc_" + Guid.NewGuid().ToString("N") + ".vbs");
      string script =
        "Set sh = CreateObject(\\"WScript.Shell\\")\\r\\n" +
        "Sub MakeLnk(p)\\r\\n" +
        "  Set s = sh.CreateShortcut(p)\\r\\n" +
        "  s.TargetPath = \\"" + targetExe + "\\"\\r\\n" +
        "  s.WorkingDirectory = \\"" + Path.GetDirectoryName(targetExe) + "\\"\\r\\n" +
        "  s.Description = \\"DropCut Beta - Ativacao e Status\\"\\r\\n" +
        "  s.Save\\r\\n" +
        "End Sub\\r\\n" +
        "MakeLnk \\"" + desktopLnk + "\\"\\r\\n" +
        "MakeLnk \\"" + startLnk + "\\"\\r\\n";
      File.WriteAllText(scVbs, script, Encoding.Default);
      var p = Process.Start(new ProcessStartInfo("wscript.exe", "//B \\"" + scVbs + "\\"") { CreateNoWindow = true, UseShellExecute = false });
      if (p != null) p.WaitForExit(4000);
      try { File.Delete(scVbs); } catch {}
    } catch {}
  }
}

class DropCutInstallerProgram {
  [STAThread]
  static void Main() {
    Application.EnableVisualStyles();
    Application.SetCompatibleTextRenderingDefault(false);
    Application.Run(new DropCutSetupForm());
  }
}
`,
  "utf8"
);

if (fs.existsSync(OUT_EXE)) fs.unlinkSync(OUT_EXE);
execFileSync(
  CSC,
  [
    "/nologo",
    "/platform:x64",
    "/target:winexe",
    `/out:${OUT_EXE}`,
    `/resource:${PAYLOAD_ZIP},DropCutPayload.zip`,
    "/reference:System.Drawing.dll",
    "/reference:System.IO.Compression.dll",
    "/reference:System.IO.Compression.FileSystem.dll",
    "/reference:System.Windows.Forms.dll",
    INSTALLER_CS,
  ],
  { stdio: "inherit" }
);

console.log("[5/5] Limpando staging temporario...");
fs.rmSync(STAGING, { recursive: true, force: true });
const exeStat = fs.statSync(OUT_EXE);
console.log(`SUCESSO! Instalador Windows gerado: ${OUT_EXE} (${(exeStat.size / 1048576).toFixed(1)} MB)`);
