import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { collectFilesRecursive, writeZipFile } from "./zipHelper.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const RELEASES_DIR = path.join(ROOT, "releases");
const ASSETS_DIR = path.join(__dirname, "assets");
const STAGING = path.join(RELEASES_DIR, "staging-win");
const OUT_EXE = path.join(RELEASES_DIR, "DropCut-Beta-Setup-Win64.exe");
const CSC = "C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe";
const WPF_DIR = "C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\WPF";

const ICO_PATH = path.join(ASSETS_DIR, "dropcut.ico");
const ICON_PNG = path.join(ASSETS_DIR, "dropcut-icon-256.png");
const PREVIEW_PNG = path.join(ASSETS_DIR, "panel-preview.png");

if (!fs.existsSync(ICO_PATH) || !fs.existsSync(ICON_PNG) || !fs.existsSync(PREVIEW_PNG)) {
  throw new Error("Assets de marca nao encontrados em scripts/assets (dropcut.ico, dropcut-icon-256.png, panel-preview.png).");
}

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

// Shared C# 5 WPF Dark Studio helpers + Onboarding / Offline Packs / Login UI
// Zero System.Windows.Forms / System.Drawing usings at top to avoid any CS0104 ambiguity.
const SHARED_WPF_CS = `
using System;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Net;
using System.Reflection;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using Microsoft.Win32;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Media.Animation;
using System.Windows.Media.Effects;
using System.Windows.Media.Imaging;
using System.Windows.Shapes;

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

  public static string PostJson(string path, string jsonBody, int timeoutMs) {
    var req = (HttpWebRequest)WebRequest.Create(BaseUrl + path);
    req.Method = "POST";
    req.ContentType = "application/json; charset=utf-8";
    req.Timeout = timeoutMs;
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
    string dest = System.IO.Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "DropCut");
    string nodeExe = System.IO.Path.Combine(dest, "node.exe");
    string serverJs = System.IO.Path.Combine(dest, "engine", "dist", "server.js");
    if (File.Exists(nodeExe) && File.Exists(serverJs)) {
      try {
        var psi = new ProcessStartInfo(nodeExe, "\\"" + serverJs + "\\"") {
          WorkingDirectory = dest,
          CreateNoWindow = true,
          UseShellExecute = false
        };
        Process.Start(psi);
      } catch {}
      if (WaitForEngine(9000)) return;
    }
    string vbs = System.IO.Path.Combine(dest, "DropCut-Engine-Silent.vbs");
    if (File.Exists(vbs)) {
      try {
        Process.Start(new ProcessStartInfo("wscript.exe", "\\"" + vbs + "\\"") { UseShellExecute = true });
      } catch {}
      WaitForEngine(6000);
    }
  }

  public static void StopDropCutProcesses() {
    try {
      var killPsi = new ProcessStartInfo("powershell.exe",
        "-NoProfile -Command \\"Get-CimInstance Win32_Process | Where-Object { ($_.Name -eq 'node.exe' -or $_.Name -eq 'ffmpeg.exe') -and ($_.CommandLine -like '*DropCut*' -or $_.ExecutablePath -like '*DropCut*') } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }\\"") {
        CreateNoWindow = true,
        UseShellExecute = false
      };
      var kp = Process.Start(killPsi);
      if (kp != null) kp.WaitForExit(6000);
    } catch {}
  }

  public static void RunFullUninstall() {
    StopDropCutProcesses();

    string upia = @"C:\\Program Files\\Common Files\\Adobe\\Adobe Desktop Common\\RemoteComponents\\UPI\\UnifiedPluginInstallerAgent\\UnifiedPluginInstallerAgent.exe";
    if (File.Exists(upia)) {
      try {
        var psi = new ProcessStartInfo(upia, "/remove \\"DropCut — Event & Aftermovie Studio\\"") {
          CreateNoWindow = true,
          UseShellExecute = false
        };
        var p = Process.Start(psi);
        if (p != null) p.WaitForExit(8000);
      } catch {}
    }

    string appData = Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData);
    string localData = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
    string startup = Environment.GetFolderPath(Environment.SpecialFolder.Startup);
    string desktop = Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory);
    string programs = Environment.GetFolderPath(Environment.SpecialFolder.Programs);

    try {
      string uxpExt = System.IO.Path.Combine(appData, @"Adobe\\UXP\\Plugins\\External\\com.dropcut.premiere_0.1.0");
      if (Directory.Exists(uxpExt)) Directory.Delete(uxpExt, true);
    } catch {}

    try {
      string infoFile = System.IO.Path.Combine(appData, @"Adobe\\UXP\\PluginsInfo\\v1\\premierepro.json");
      if (File.Exists(infoFile)) {
        string raw = File.ReadAllText(infoFile, Encoding.UTF8);
        string cleaned = Regex.Replace(raw, ",?\\\\s*\\\\{[^\\\\}]*\\"pluginId\\"\\\\s*:\\\\s*\\"com\\\\.dropcut\\\\.premiere\\"[^\\\\}]*\\\\}\\\\s*,?", "");
        cleaned = cleaned.Replace("[,", "[").Replace(",]", "]");
        File.WriteAllText(infoFile, cleaned, new UTF8Encoding(false));
      }
    } catch {}

    string[] singleFiles = new[] {
      System.IO.Path.Combine(startup, "DropCutEngine.vbs"),
      System.IO.Path.Combine(desktop, "DropCut Beta.lnk"),
      System.IO.Path.Combine(programs, "DropCut Beta.lnk")
    };
    foreach (string f in singleFiles) {
      try { if (File.Exists(f)) File.Delete(f); } catch {}
    }

    try {
      Registry.CurrentUser.DeleteSubKeyTree(@"Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\DropCutBeta", false);
    } catch {}

    try {
      string roamingDrop = System.IO.Path.Combine(appData, "DropCut");
      if (Directory.Exists(roamingDrop)) Directory.Delete(roamingDrop, true);
    } catch {}

    string localDrop = System.IO.Path.Combine(localData, "DropCut");
    if (Directory.Exists(localDrop)) {
      try { Directory.Delete(localDrop, true); }
      catch {
        // If called from DropCut-Login.exe inside localDrop, defer deletion 2s after exit
        try {
          Process.Start(new ProcessStartInfo("cmd.exe", "/c ping -n 3 127.0.0.1 >nul & rmdir /s /q \\"" + localDrop + "\\"") {
            CreateNoWindow = true,
            UseShellExecute = false
          });
        } catch {}
      }
    }
  }

  public static BitmapImage LoadResourceBitmap(string resName) {
    try {
      using (Stream s = Assembly.GetExecutingAssembly().GetManifestResourceStream(resName)) {
        if (s == null) return null;
        var bmp = new BitmapImage();
        bmp.BeginInit();
        bmp.CacheOption = BitmapCacheOption.OnLoad;
        bmp.StreamSource = s;
        bmp.EndInit();
        bmp.Freeze();
        return bmp;
      }
    } catch {
      return null;
    }
  }

  public static Color Hex(string hex) {
    return (Color)ColorConverter.ConvertFromString(hex);
  }

  public static SolidColorBrush Brush(string hex) {
    return new SolidColorBrush(Hex(hex));
  }

  public static LinearGradientBrush NeonGrad(string c1, string c2, string c3) {
    var g = new LinearGradientBrush();
    g.StartPoint = new Point(0, 0.5);
    g.EndPoint = new Point(1, 0.5);
    g.GradientStops.Add(new GradientStop(Hex(c1), 0.0));
    g.GradientStops.Add(new GradientStop(Hex(c2), 0.52));
    g.GradientStops.Add(new GradientStop(Hex(c3), 1.0));
    return g;
  }

  public static Button MakeGradientButton(string text, double height) {
    var btn = new Button {
      Content = text,
      Height = height,
      FontSize = 13.5,
      FontWeight = FontWeights.Bold,
      Foreground = Brushes.White,
      Cursor = Cursors.Hand,
      BorderThickness = new Thickness(0),
      Background = NeonGrad("#0EA5E9", "#7C3AED", "#EC4899")
    };
    var tpl = new ControlTemplate(typeof(Button));
    var borderFactory = new FrameworkElementFactory(typeof(Border));
    borderFactory.SetValue(Border.CornerRadiusProperty, new CornerRadius(10));
    borderFactory.SetBinding(Border.BackgroundProperty, new System.Windows.Data.Binding("Background") { RelativeSource = System.Windows.Data.RelativeSource.TemplatedParent });
    var cpFactory = new FrameworkElementFactory(typeof(ContentPresenter));
    cpFactory.SetValue(ContentPresenter.HorizontalAlignmentProperty, HorizontalAlignment.Center);
    cpFactory.SetValue(ContentPresenter.VerticalAlignmentProperty, VerticalAlignment.Center);
    borderFactory.AppendChild(cpFactory);
    tpl.VisualTree = borderFactory;
    btn.Template = tpl;
    return btn;
  }

  public static Button MakeDarkButton(string text, double height, string borderHex) {
    var btn = new Button {
      Content = text,
      Height = height,
      FontSize = 12,
      FontWeight = FontWeights.SemiBold,
      Foreground = Brush("#E2E8F0"),
      Cursor = Cursors.Hand,
      Background = Brush("#151E32"),
      BorderBrush = Brush(borderHex),
      BorderThickness = new Thickness(1)
    };
    var tpl = new ControlTemplate(typeof(Button));
    var borderFactory = new FrameworkElementFactory(typeof(Border));
    borderFactory.SetValue(Border.CornerRadiusProperty, new CornerRadius(8));
    borderFactory.SetBinding(Border.BackgroundProperty, new System.Windows.Data.Binding("Background") { RelativeSource = System.Windows.Data.RelativeSource.TemplatedParent });
    borderFactory.SetBinding(Border.BorderBrushProperty, new System.Windows.Data.Binding("BorderBrush") { RelativeSource = System.Windows.Data.RelativeSource.TemplatedParent });
    borderFactory.SetBinding(Border.BorderThicknessProperty, new System.Windows.Data.Binding("BorderThickness") { RelativeSource = System.Windows.Data.RelativeSource.TemplatedParent });
    var cpFactory = new FrameworkElementFactory(typeof(ContentPresenter));
    cpFactory.SetValue(ContentPresenter.HorizontalAlignmentProperty, HorizontalAlignment.Center);
    cpFactory.SetValue(ContentPresenter.VerticalAlignmentProperty, VerticalAlignment.Center);
    borderFactory.AppendChild(cpFactory);
    tpl.VisualTree = borderFactory;
    btn.Template = tpl;
    return btn;
  }

  public static TextBox MakeDarkInput(string placeholderHint) {
    var tb = new TextBox {
      Height = 34,
      Padding = new Thickness(10, 6, 10, 6),
      FontSize = 12.5,
      Foreground = Brushes.White,
      CaretBrush = Brush("#22D3EE"),
      Background = Brush("#070B14"),
      BorderBrush = Brush("#2D3B5E"),
      BorderThickness = new Thickness(1),
      VerticalContentAlignment = VerticalAlignment.Center,
      ToolTip = placeholderHint
    };
    return tb;
  }
}

public class DropCutStudioWindow : Window {
  private bool isInstallerMode;
  private Grid rootGrid;
  private Border viewIntro;
  private Border viewPost;
  private Border modalOverlay;
  private TextBlock modalTitle;
  private TextBlock modalBody;
  private TextBlock txtProgressLabel;
  private Border progressTrack;
  private Border progressFill;
  private Button btnInstall;

  // Post-install / Onboarding + Packs + Login controls
  private CheckBox chkSfxOffline;
  private CheckBox chkOvOffline;
  private TextBox txtCustomSfxDir;
  private TextBox txtCustomOvDir;
  private Border boxLoginInputs;
  private Border boxActiveBanner;
  private TextBlock txtActiveSummary;
  private TextBox txtUserName;
  private TextBox txtBetaCode;
  private TextBlock txtPostStatus;
  private Button btnApplyAndLogin;
  private Button btnSkipPacks;
  private Button btnCloseFinal;
  private TextBox txtFeedbackMsg;
  private Button btnSendFeedback;
  private Border boxFeedback;

  public DropCutStudioWindow(bool installerMode) {
    this.isInstallerMode = installerMode;
    this.Title = "DropCut Beta v1.0 by @rogerhenriqueofficial";
    this.Width = 960;
    this.Height = 640;
    this.WindowStartupLocation = WindowStartupLocation.CenterScreen;
    this.WindowStyle = WindowStyle.None;
    this.AllowsTransparency = true;
    this.Background = Brushes.Transparent;
    this.ResizeMode = ResizeMode.NoResize;

    var icoBmp = DropCutApi.LoadResourceBitmap("DropCutIcon.png");
    if (icoBmp != null) this.Icon = icoBmp;

    BuildWindowLayout(icoBmp);
  }

  private void BuildWindowLayout(BitmapImage icoBmp) {
    var outer = new Border {
      CornerRadius = new CornerRadius(18),
      BorderThickness = new Thickness(1.5),
      BorderBrush = DropCutApi.NeonGrad("#22D3EE", "#7C3AED", "#F43F5E"),
      Background = DropCutApi.Brush("#080C18"),
      Margin = new Thickness(10)
    };
    outer.Effect = new DropShadowEffect { Color = Colors.Black, BlurRadius = 22, ShadowDepth = 4, Opacity = 0.75 };

    rootGrid = new Grid();
    rootGrid.RowDefinitions.Add(new RowDefinition { Height = new GridLength(48) });
    rootGrid.RowDefinitions.Add(new RowDefinition { Height = new GridLength(1, GridUnitType.Star) });

    // 1. Custom Dark Header Bar
    var header = new Border {
      Background = DropCutApi.Brush("#0B1122"),
      CornerRadius = new CornerRadius(17, 17, 0, 0),
      BorderBrush = DropCutApi.Brush("#1E293B"),
      BorderThickness = new Thickness(0, 0, 0, 1),
      Padding = new Thickness(18, 0, 14, 0)
    };
    header.MouseLeftButtonDown += delegate(object s, MouseButtonEventArgs e) {
      if (e.ButtonState == MouseButtonState.Pressed) this.DragMove();
    };

    var headerDock = new DockPanel { LastChildFill = true };
    var leftHdr = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };
    if (icoBmp != null) {
      leftHdr.Children.Add(new Image { Source = icoBmp, Width = 26, Height = 26, Margin = new Thickness(0, 0, 10, 0) });
    }
    leftHdr.Children.Add(new TextBlock {
      Text = "DropCut Beta v1.0.1",
      FontSize = 14.5,
      FontWeight = FontWeights.Bold,
      Foreground = Brushes.White,
      VerticalAlignment = VerticalAlignment.Center
    });
    leftHdr.Children.Add(new TextBlock {
      Text = " by @rogerhenriqueofficial",
      FontSize = 13,
      FontWeight = FontWeights.SemiBold,
      Foreground = DropCutApi.Brush("#22D3EE"),
      VerticalAlignment = VerticalAlignment.Center,
      Margin = new Thickness(4, 1, 10, 0)
    });
    var verBadge = new Border {
      Background = DropCutApi.Brush("#0E293B"),
      BorderBrush = DropCutApi.Brush("#22D3EE"),
      BorderThickness = new Thickness(1),
      CornerRadius = new CornerRadius(6),
      Padding = new Thickness(7, 2, 7, 2),
      VerticalAlignment = VerticalAlignment.Center
    };
    verBadge.Child = new TextBlock { Text = "VERSAO 1.0.1 • WIN 64-BIT", FontSize = 10, FontWeight = FontWeights.Bold, Foreground = DropCutApi.Brush("#A5F3FC") };
    leftHdr.Children.Add(verBadge);

    var winBtns = new StackPanel { Orientation = Orientation.Horizontal, HorizontalAlignment = HorizontalAlignment.Right, VerticalAlignment = VerticalAlignment.Center };
    var btnMin = DropCutApi.MakeDarkButton("—", 28, "#25324D");
    btnMin.Width = 32;
    btnMin.Margin = new Thickness(0, 0, 6, 0);
    btnMin.Click += delegate { this.WindowState = WindowState.Minimized; };
    var btnX = DropCutApi.MakeDarkButton("✕", 28, "#4C1D2F");
    btnX.Width = 32;
    btnX.Click += delegate { this.Close(); };
    winBtns.Children.Add(btnMin);
    winBtns.Children.Add(btnX);
    DockPanel.SetDock(winBtns, Dock.Right);
    headerDock.Children.Add(winBtns);
    headerDock.Children.Add(leftHdr);
    header.Child = headerDock;
    Grid.SetRow(header, 0);
    rootGrid.Children.Add(header);

    // 2. Main 2-Column Workspace (Left: Real Plugin Preview, Right: Wizard / Onboarding)
    var bodyGrid = new Grid { Margin = new Thickness(20, 16, 20, 18) };
    bodyGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(415) });
    bodyGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(20) });
    bodyGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });

    // LEFT: Real Plugin Showcase Card
    var leftPanel = BuildLeftPreviewColumn();
    Grid.SetColumn(leftPanel, 0);
    bodyGrid.Children.Add(leftPanel);

    // RIGHT: Interactive Flow
    var rightHost = new Grid();
    Grid.SetColumn(rightHost, 2);

    viewIntro = BuildIntroInstallView();
    viewPost = BuildPostInstallOnboardingView();
    if (isInstallerMode) {
      viewIntro.Visibility = Visibility.Visible;
      viewPost.Visibility = Visibility.Collapsed;
    } else {
      viewIntro.Visibility = Visibility.Collapsed;
      viewPost.Visibility = Visibility.Visible;
    }

    rightHost.Children.Add(viewIntro);
    rightHost.Children.Add(viewPost);
    bodyGrid.Children.Add(rightHost);

    Grid.SetRow(bodyGrid, 1);
    rootGrid.Children.Add(bodyGrid);

    // 3. Result Pop-up Overlay (Success or Detailed Error after installation)
    modalOverlay = BuildResultPopupOverlay();
    Grid.SetRowSpan(modalOverlay, 2);
    rootGrid.Children.Add(modalOverlay);

    outer.Child = rootGrid;
    this.Content = outer;
  }

  private Border BuildLeftPreviewColumn() {
    var card = new Border {
      Background = DropCutApi.Brush("#0D1324"),
      BorderBrush = DropCutApi.Brush("#1F2B47"),
      BorderThickness = new Thickness(1),
      CornerRadius = new CornerRadius(14),
      Padding = new Thickness(14)
    };

    var stack = new StackPanel();
    var pill = new Border {
      Background = DropCutApi.Brush("#131D38"),
      BorderBrush = DropCutApi.Brush("#7C3AED"),
      BorderThickness = new Thickness(1),
      CornerRadius = new CornerRadius(7),
      Padding = new Thickness(10, 4, 10, 4),
      HorizontalAlignment = HorizontalAlignment.Center,
      Margin = new Thickness(0, 0, 0, 10)
    };
    pill.Child = new TextBlock {
      Text = "PREVIA REAL DO PLUGIN NO PREMIERE PRO",
      FontSize = 10,
      FontWeight = FontWeights.Bold,
      Foreground = DropCutApi.Brush("#DDD6FE")
    };
    stack.Children.Add(pill);

    var frame = new Border {
      CornerRadius = new CornerRadius(11),
      Padding = new Thickness(2.5),
      Background = DropCutApi.NeonGrad("#22D3EE", "#7C3AED", "#F43F5E")
    };
    var imgWrap = new Border {
      CornerRadius = new CornerRadius(9),
      Background = DropCutApi.Brush("#0A0E19"),
      ClipToBounds = true
    };
    var previewBmp = DropCutApi.LoadResourceBitmap("DropCutPreview.png");
    if (previewBmp != null) {
      imgWrap.Child = new Image {
        Source = previewBmp,
        Width = 378,
        Stretch = Stretch.Uniform
      };
    }
    frame.Child = imgWrap;
    stack.Children.Add(frame);

    var capStack = new StackPanel { Margin = new Thickness(0, 12, 0, 0) };
    capStack.Children.Add(new TextBlock {
      Text = "Tudo dentro de Janela > Extensoes > DropCut",
      FontSize = 12,
      FontWeight = FontWeights.Bold,
      Foreground = DropCutApi.Brush("#E2E8F0"),
      HorizontalAlignment = HorizontalAlignment.Center
    });
    capStack.Children.Add(new TextBlock {
      Text = "Auto Edit IA • Stems • BPM • SFX • Overlays • LUTs • Multicam • Speed Studio",
      FontSize = 10.5,
      Foreground = DropCutApi.Brush("#94A3B8"),
      HorizontalAlignment = HorizontalAlignment.Center,
      TextWrapping = TextWrapping.Wrap,
      TextAlignment = TextAlignment.Center,
      Margin = new Thickness(0, 4, 0, 0)
    });
    stack.Children.Add(capStack);

    card.Child = stack;
    return card;
  }

  private Border MakeFeatureTile(string title, string desc, string dotHex) {
    var b = new Border {
      Background = DropCutApi.Brush("#0D1426"),
      BorderBrush = DropCutApi.Brush("#1F2B47"),
      BorderThickness = new Thickness(1),
      CornerRadius = new CornerRadius(9),
      Padding = new Thickness(10, 7, 10, 7),
      Margin = new Thickness(0, 0, 8, 8)
    };
    var sp = new StackPanel();
    var topRow = new StackPanel { Orientation = Orientation.Horizontal };
    topRow.Children.Add(new Ellipse { Width = 7, Height = 7, Fill = DropCutApi.Brush(dotHex), Margin = new Thickness(0, 0, 6, 0), VerticalAlignment = VerticalAlignment.Center });
    topRow.Children.Add(new TextBlock { Text = title, FontSize = 12, FontWeight = FontWeights.Bold, Foreground = Brushes.White });
    sp.Children.Add(topRow);
    sp.Children.Add(new TextBlock { Text = desc, FontSize = 10.5, Foreground = DropCutApi.Brush("#94A3B8"), TextTrimming = TextTrimming.CharacterEllipsis, Margin = new Thickness(0, 2, 0, 0) });
    b.Child = sp;
    return b;
  }

  private Border BuildIntroInstallView() {
    var panel = new Border {
      Background = DropCutApi.Brush("#0B1020"),
      BorderBrush = DropCutApi.Brush("#1F2B47"),
      BorderThickness = new Thickness(1),
      CornerRadius = new CornerRadius(14),
      Padding = new Thickness(20)
    };

    var root = new DockPanel { LastChildFill = true };

    var top = new StackPanel();
    DockPanel.SetDock(top, Dock.Top);

    top.Children.Add(new TextBlock {
      Text = "DropCut Studio v1.0",
      FontSize = 24,
      FontWeight = FontWeights.ExtraBold,
      Foreground = Brushes.White
    });
    top.Children.Add(new TextBlock {
      Text = "Event, Live Show & Aftermovie Studio • by @rogerhenriqueofficial",
      FontSize = 12.5,
      FontWeight = FontWeights.SemiBold,
      Foreground = DropCutApi.Brush("#38BDF8"),
      Margin = new Thickness(0, 2, 0, 10)
    });
    top.Children.Add(new TextBlock {
      Text = "Instalacao completa e automatica: adiciona o plugin silenciosamente no Adobe Premiere Pro e prepara a biblioteca local para voce comecar a editar em segundos.",
      FontSize = 12,
      Foreground = DropCutApi.Brush("#CBD5E1"),
      TextWrapping = TextWrapping.Wrap,
      Margin = new Thickness(0, 0, 0, 14)
    });

    // Feature grid (2 columns x 4 rows)
    var featGrid = new Grid { Margin = new Thickness(0, 0, -8, 6) };
    featGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
    featGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
    for (int r = 0; r < 4; r++) featGrid.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });

    var tiles = new[] {
      MakeFeatureTile("Auto Edit IA", "Decupagem & cortes no ritmo", "#22D3EE"),
      MakeFeatureTile("Stems IA & EQ", "Separa voz, bateria e baixo", "#A855F7"),
      MakeFeatureTile("BPM & Grid", "Melhor parte e batidas", "#10B981"),
      MakeFeatureTile("SFX & FX Video", "Impactos, shakes e flashes", "#F59E0B"),
      MakeFeatureTile("Overlays & Transicoes", "Luzes 1080p e transicoes", "#F43F5E"),
      MakeFeatureTile("LUTs & Presets", "Cor IA e .prfpset prontos", "#22D3EE"),
      MakeFeatureTile("Multicam & Rotacao", "Sync por audio + vertical IA", "#A855F7"),
      MakeFeatureTile("Speed Studio + DL", "Rampas de velocidade + YT/IG", "#10B981")
    };
    for (int i = 0; i < tiles.Length; i++) {
      Grid.SetRow(tiles[i], i / 2);
      Grid.SetColumn(tiles[i], i % 2);
      featGrid.Children.Add(tiles[i]);
    }
    top.Children.Add(featGrid);
    root.Children.Add(top);

    // Bottom progress + Install CTA
    var bottom = new StackPanel { VerticalAlignment = VerticalAlignment.Bottom };
    DockPanel.SetDock(bottom, Dock.Bottom);

    txtProgressLabel = new TextBlock {
      Text = "✔ Pronto para instalar no Adobe Premiere Pro 2025+ (1 clique)",
      FontSize = 11.5,
      FontWeight = FontWeights.SemiBold,
      Foreground = DropCutApi.Brush("#7DD3FC"),
      Margin = new Thickness(0, 8, 0, 8)
    };
    bottom.Children.Add(txtProgressLabel);

    progressTrack = new Border {
      Height = 10,
      CornerRadius = new CornerRadius(5),
      Background = DropCutApi.Brush("#131C33"),
      Margin = new Thickness(0, 0, 0, 14),
      ClipToBounds = true
    };
    progressFill = new Border {
      Width = 0,
      Height = 10,
      CornerRadius = new CornerRadius(5),
      HorizontalAlignment = HorizontalAlignment.Left,
      Background = DropCutApi.NeonGrad("#22D3EE", "#7C3AED", "#F43F5E")
    };
    progressTrack.Child = progressFill;
    bottom.Children.Add(progressTrack);

    btnInstall = DropCutApi.MakeGradientButton("Instalar DropCut Beta v1.0.1 Agora  →", 42);
    btnInstall.Click += OnInstallClick;
    bottom.Children.Add(btnInstall);

    var btnUninstallIntro = DropCutApi.MakeDarkButton("Desinstalar DropCut deste computador", 28, "#4C1D2F");
    btnUninstallIntro.Margin = new Thickness(0, 7, 0, 0);
    btnUninstallIntro.Foreground = DropCutApi.Brush("#FDA4AF");
    btnUninstallIntro.Click += delegate {
      if (System.Windows.MessageBox.Show("Deseja desinstalar completamente o DropCut Beta (motor, atalhos e plugin do Premiere)?", "Desinstalar DropCut", MessageBoxButton.YesNo, MessageBoxImage.Question) == MessageBoxResult.Yes) {
        DropCutApi.RunFullUninstall();
        txtProgressLabel.Foreground = DropCutApi.Brush("#34D399");
        txtProgressLabel.Text = "✔ DropCut desinstalado completamente deste computador.";
        System.Windows.MessageBox.Show("DropCut desinstalado com sucesso do Windows e do Adobe Premiere Pro!", "DropCut - Desinstalado", MessageBoxButton.OK, MessageBoxImage.Information);
      }
    };
    bottom.Children.Add(btnUninstallIntro);

    root.Children.Add(bottom);
    panel.Child = root;
    return panel;
  }

  private Border BuildPostInstallOnboardingView() {
    var panel = new Border {
      Background = DropCutApi.Brush("#0B1020"),
      BorderBrush = DropCutApi.Brush("#1F2B47"),
      BorderThickness = new Thickness(1),
      CornerRadius = new CornerRadius(14),
      Padding = new Thickness(18)
    };

    var scroll = new ScrollViewer { VerticalScrollBarVisibility = ScrollBarVisibility.Auto };
    var sp = new StackPanel();

    // Animated Welcome Header
    var welcomeCard = new Border {
      CornerRadius = new CornerRadius(11),
      Padding = new Thickness(12, 10, 12, 10),
      BorderThickness = new Thickness(1.5),
      BorderBrush = DropCutApi.Brush("#22D3EE"),
      Background = DropCutApi.Brush("#0C1C32"),
      Margin = new Thickness(0, 0, 0, 12)
    };
    var pulseAnim = new DoubleAnimation(0.78, 1.0, TimeSpan.FromSeconds(1.6)) {
      AutoReverse = true,
      RepeatBehavior = RepeatBehavior.Forever
    };
    welcomeCard.BeginAnimation(UIElement.OpacityProperty, pulseAnim);

    var wStack = new StackPanel();
    wStack.Children.Add(new TextBlock {
      Text = "🎉 Bem-vindo ao DropCut Beta v1.0!",
      FontSize = 16,
      FontWeight = FontWeights.Bold,
      Foreground = Brushes.White
    });
    wStack.Children.Add(new TextBlock {
      Text = "Configure seus packs offline agora (apenas na instalacao) ou pule para configurar depois dentro do plugin no Premiere.",
      FontSize = 11.2,
      Foreground = DropCutApi.Brush("#BAE6FD"),
      TextWrapping = TextWrapping.Wrap,
      Margin = new Thickness(0, 3, 0, 0)
    });
    welcomeCard.Child = wStack;
    sp.Children.Add(welcomeCard);

    // Section 1: Offline Packs & Custom Folders
    sp.Children.Add(new TextBlock {
      Text = "1. PACKS OFFLINE & PASTA PROPRIA (OPCIONAL)",
      FontSize = 10.5,
      FontWeight = FontWeights.Bold,
      Foreground = DropCutApi.Brush("#38BDF8"),
      Margin = new Thickness(0, 0, 0, 6)
    });

    chkSfxOffline = new CheckBox {
      IsChecked = true,
      Foreground = Brushes.White,
      FontSize = 12,
      Margin = new Thickness(0, 2, 0, 6),
      Content = "Instalar Pack de SFX Offline (impactos, risers, fogos, CO2, drops)"
    };
    chkOvOffline = new CheckBox {
      IsChecked = false,
      Foreground = Brushes.White,
      FontSize = 12,
      Margin = new Thickness(0, 0, 0, 8),
      Content = "Gerar Overlays 1080p Offline locais (8 efeitos cinematograficos)"
    };
    sp.Children.Add(chkSfxOffline);
    sp.Children.Add(chkOvOffline);

    // Custom SFX Folder picker
    sp.Children.Add(new TextBlock { Text = "Minha Pasta de SFX / Efeitos (opcional):", FontSize = 11, Foreground = DropCutApi.Brush("#94A3B8"), Margin = new Thickness(0, 2, 0, 3) });
    txtCustomSfxDir = DropCutApi.MakeDarkInput("Ex: C:\\\\Meus_Efeitos\\\\SFX (ou deixe em branco)");
    sp.Children.Add(BuildFolderPickerRow(txtCustomSfxDir));

    // Custom Overlays Folder picker
    sp.Children.Add(new TextBlock { Text = "Minha Pasta de Overlays (opcional):", FontSize = 11, Foreground = DropCutApi.Brush("#94A3B8"), Margin = new Thickness(0, 6, 0, 3) });
    txtCustomOvDir = DropCutApi.MakeDarkInput("Ex: C:\\\\Meus_Efeitos\\\\Overlays (ou deixe em branco)");
    sp.Children.Add(BuildFolderPickerRow(txtCustomOvDir));

    // Section 2: Beta Login / Active Status
    sp.Children.Add(new TextBlock {
      Text = "2. ATIVACAO BETA (48H • 1 COMPUTADOR)",
      FontSize = 10.5,
      FontWeight = FontWeights.Bold,
      Foreground = DropCutApi.Brush("#38BDF8"),
      Margin = new Thickness(0, 12, 0, 6)
    });

    boxLoginInputs = new Border {
      Background = DropCutApi.Brush("#0D1529"),
      BorderBrush = DropCutApi.Brush("#1E293B"),
      BorderThickness = new Thickness(1),
      CornerRadius = new CornerRadius(10),
      Padding = new Thickness(10, 8, 10, 9)
    };
    var lGrid = new Grid();
    lGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
    lGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(8) });
    lGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });

    var colName = new StackPanel();
    colName.Children.Add(new TextBlock { Text = "Seu Nome:", FontSize = 11, Foreground = DropCutApi.Brush("#CBD5E1"), Margin = new Thickness(0, 0, 0, 3) });
    txtUserName = DropCutApi.MakeDarkInput("Seu nome ou @");
    colName.Children.Add(txtUserName);
    Grid.SetColumn(colName, 0);

    var colCode = new StackPanel();
    colCode.Children.Add(new TextBlock { Text = "Codigo Beta (@rogerhenriqueofficial):", FontSize = 11, Foreground = DropCutApi.Brush("#CBD5E1"), Margin = new Thickness(0, 0, 0, 3) });
    txtBetaCode = DropCutApi.MakeDarkInput("Ex: DCW1-8F3K9A");
    txtBetaCode.CharacterCasing = CharacterCasing.Upper;
    txtBetaCode.Foreground = DropCutApi.Brush("#FACC15");
    txtBetaCode.FontWeight = FontWeights.Bold;
    colCode.Children.Add(txtBetaCode);
    Grid.SetColumn(colCode, 2);

    lGrid.Children.Add(colName);
    lGrid.Children.Add(colCode);
    boxLoginInputs.Child = lGrid;
    sp.Children.Add(boxLoginInputs);

    boxActiveBanner = new Border {
      Visibility = Visibility.Collapsed,
      Background = DropCutApi.Brush("#062A20"),
      BorderBrush = DropCutApi.Brush("#10B981"),
      BorderThickness = new Thickness(1.5),
      CornerRadius = new CornerRadius(10),
      Padding = new Thickness(11)
    };
    txtActiveSummary = new TextBlock {
      Foreground = DropCutApi.Brush("#A7F3D0"),
      FontSize = 12,
      TextWrapping = TextWrapping.Wrap
    };
    boxActiveBanner.Child = txtActiveSummary;
    sp.Children.Add(boxActiveBanner);

    boxFeedback = new Border {
      Visibility = Visibility.Collapsed,
      Margin = new Thickness(0, 8, 0, 0)
    };
    var fbStack = new StackPanel();
    fbStack.Children.Add(new TextBlock { Text = "Feedback rapido para @rogerhenriqueofficial:", FontSize = 11, Foreground = DropCutApi.Brush("#94A3B8"), Margin = new Thickness(0, 0, 0, 3) });
    var fbGrid = new Grid();
    fbGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
    fbGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(8) });
    fbGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(120) });
    txtFeedbackMsg = DropCutApi.MakeDarkInput("Escreva seu feedback...");
    Grid.SetColumn(txtFeedbackMsg, 0);
    btnSendFeedback = DropCutApi.MakeDarkButton("Enviar", 34, "#D97706");
    btnSendFeedback.Click += OnSendFeedbackClick;
    Grid.SetColumn(btnSendFeedback, 2);
    fbGrid.Children.Add(txtFeedbackMsg);
    fbGrid.Children.Add(btnSendFeedback);
    fbStack.Children.Add(fbGrid);
    boxFeedback.Child = fbStack;
    sp.Children.Add(boxFeedback);

    txtPostStatus = new TextBlock {
      Text = "",
      FontSize = 11.5,
      Foreground = DropCutApi.Brush("#38BDF8"),
      TextWrapping = TextWrapping.Wrap,
      Margin = new Thickness(0, 8, 0, 8)
    };
    sp.Children.Add(txtPostStatus);

    btnApplyAndLogin = DropCutApi.MakeGradientButton("Salvar Packs & Ativar DropCut v1.0", 38);
    btnApplyAndLogin.Click += OnApplyAndActivateClick;
    sp.Children.Add(btnApplyAndLogin);

    var rowBtns = new Grid { Margin = new Thickness(0, 8, 0, 0) };
    rowBtns.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
    rowBtns.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(6) });
    rowBtns.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(105) });
    rowBtns.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(6) });
    rowBtns.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(95) });

    btnSkipPacks = DropCutApi.MakeDarkButton("Configurar depois no plugin", 32, "#2A3655");
    btnSkipPacks.Click += delegate {
      txtPostStatus.Foreground = DropCutApi.Brush("#34D399");
      txtPostStatus.Text = "Tudo certo! Voce pode abrir o Premiere Pro > Janela > Extensoes > DropCut e configurar suas pastas la dentro.";
    };
    Grid.SetColumn(btnSkipPacks, 0);

    var btnUninstPost = DropCutApi.MakeDarkButton("Desinstalar", 32, "#4C1D2F");
    btnUninstPost.Foreground = DropCutApi.Brush("#FDA4AF");
    btnUninstPost.Click += delegate {
      if (System.Windows.MessageBox.Show("Deseja desinstalar completamente o DropCut Beta?", "Desinstalar DropCut", MessageBoxButton.YesNo, MessageBoxImage.Question) == MessageBoxResult.Yes) {
        DropCutApi.RunFullUninstall();
        System.Windows.MessageBox.Show("DropCut desinstalado com sucesso!", "DropCut - Desinstalado", MessageBoxButton.OK, MessageBoxImage.Information);
        this.Close();
      }
    };
    Grid.SetColumn(btnUninstPost, 2);

    btnCloseFinal = DropCutApi.MakeDarkButton("Concluir", 32, "#0284C7");
    btnCloseFinal.Click += delegate { this.Close(); };
    Grid.SetColumn(btnCloseFinal, 4);

    rowBtns.Children.Add(btnSkipPacks);
    rowBtns.Children.Add(btnUninstPost);
    rowBtns.Children.Add(btnCloseFinal);
    sp.Children.Add(rowBtns);

    scroll.Content = sp;
    panel.Child = scroll;
    return panel;
  }

  private Grid BuildFolderPickerRow(TextBox targetBox) {
    var g = new Grid();
    g.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
    g.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(6) });
    g.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(88) });
    Grid.SetColumn(targetBox, 0);
    var btnBrowse = DropCutApi.MakeDarkButton("Pasta...", 34, "#2D3B5E");
    btnBrowse.Click += delegate {
      using (var dlg = new System.Windows.Forms.FolderBrowserDialog()) {
        dlg.Description = "Escolha sua pasta de efeitos";
        if (dlg.ShowDialog() == System.Windows.Forms.DialogResult.OK) {
          targetBox.Text = dlg.SelectedPath;
        }
      }
    };
    Grid.SetColumn(btnBrowse, 2);
    g.Children.Add(targetBox);
    g.Children.Add(btnBrowse);
    return g;
  }

  private Border BuildResultPopupOverlay() {
    var backdrop = new Border {
      Visibility = Visibility.Collapsed,
      Background = new SolidColorBrush(Color.FromArgb(205, 4, 7, 15)),
      CornerRadius = new CornerRadius(17)
    };
    var card = new Border {
      Width = 460,
      VerticalAlignment = VerticalAlignment.Center,
      HorizontalAlignment = HorizontalAlignment.Center,
      Background = DropCutApi.Brush("#0D1528"),
      BorderBrush = DropCutApi.Brush("#22D3EE"),
      BorderThickness = new Thickness(1.5),
      CornerRadius = new CornerRadius(14),
      Padding = new Thickness(22)
    };
    var sp = new StackPanel();
    modalTitle = new TextBlock { FontSize = 16.5, FontWeight = FontWeights.Bold, Foreground = Brushes.White, Margin = new Thickness(0, 0, 0, 8) };
    modalBody = new TextBlock { FontSize = 12.5, Foreground = DropCutApi.Brush("#CBD5E1"), TextWrapping = TextWrapping.Wrap, Margin = new Thickness(0, 0, 0, 16) };
    var btnOk = DropCutApi.MakeGradientButton("Abrir Tela de Boas-vindas & Configuracao  →", 38);
    btnOk.Click += delegate {
      backdrop.Visibility = Visibility.Collapsed;
    };
    sp.Children.Add(modalTitle);
    sp.Children.Add(modalBody);
    sp.Children.Add(btnOk);
    card.Child = sp;
    backdrop.Child = card;
    return backdrop;
  }

  private void SetProgress(double pct, string msg) {
    this.Dispatcher.BeginInvoke((Action)delegate {
      double trackW = progressTrack.ActualWidth > 0 ? progressTrack.ActualWidth : 440;
      progressFill.Width = Math.Max(0, Math.Min(trackW, trackW * (pct / 100.0)));
      txtProgressLabel.Foreground = DropCutApi.Brush("#7DD3FC");
      txtProgressLabel.Text = msg;
    });
  }

  private void OnInstallClick(object sender, RoutedEventArgs e) {
    btnInstall.IsEnabled = false;
    var t = new Thread(RunInstallation);
    t.IsBackground = true;
    t.Start();
  }

  private void RunInstallation() {
    string dest = System.IO.Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "DropCut");
    string startup = Environment.GetFolderPath(Environment.SpecialFolder.Startup);
    string tempZip = System.IO.Path.Combine(System.IO.Path.GetTempPath(), "dropcut_beta_payload_" + Guid.NewGuid().ToString("N") + ".zip");

    try {
      SetProgress(12, "Preparando instalacao em %LOCALAPPDATA%\\\\DropCut...");
      DropCutApi.StopDropCutProcesses();

      using (Stream res = Assembly.GetExecutingAssembly().GetManifestResourceStream("DropCutPayload.zip")) {
        if (res == null) throw new Exception("Payload interno nao encontrado no executavel.");
        using (FileStream fs = new FileStream(tempZip, FileMode.Create, FileAccess.Write)) {
          res.CopyTo(fs);
        }
      }

      string engineDir = System.IO.Path.Combine(dest, "engine");
      if (Directory.Exists(engineDir)) {
        try { Directory.Delete(engineDir, true); } catch {}
      }
      Directory.CreateDirectory(dest);

      SetProgress(38, "Extraindo DropCut Engine AI, FFmpeg e modelos neurais...");
      using (ZipArchive archive = ZipFile.OpenRead(tempZip)) {
        foreach (ZipArchiveEntry entry in archive.Entries) {
          if (string.IsNullOrEmpty(entry.Name)) continue;
          string outPath = System.IO.Path.GetFullPath(System.IO.Path.Combine(dest, entry.FullName));
          if (!outPath.StartsWith(System.IO.Path.GetFullPath(dest), StringComparison.OrdinalIgnoreCase)) continue;
          Directory.CreateDirectory(System.IO.Path.GetDirectoryName(outPath));
          entry.ExtractToFile(outPath, true);
        }
      }

      // Verify FFmpeg was extracted intact (guards against Windows Defender / AV partial block)
      string ffmpegCheck = System.IO.Path.Combine(dest, "engine", "node_modules", "ffmpeg-static", "ffmpeg.exe");
      if (!File.Exists(ffmpegCheck) || new FileInfo(ffmpegCheck).Length < 1000000) {
        throw new Exception("O arquivo ffmpeg.exe nao foi extraido ou foi removido pelo antivirus/Windows Defender. Libere a pasta %LOCALAPPDATA%\\\\DropCut e instale novamente.");
      }

      SetProgress(66, "Instalando plugin silenciosamente no Adobe Premiere Pro...");
      string ccxPath = System.IO.Path.Combine(dest, "DropCut-Premiere.ccx");
      string pluginErr = InstallPremierePluginSilently(ccxPath);
      if (!string.IsNullOrEmpty(pluginErr)) {
        throw new Exception("Falha ao registrar plugin no Premiere: " + pluginErr);
      }

      SetProgress(82, "Criando atalho DropCut Beta e desinstalador no Windows...");
      string vbsSrc = System.IO.Path.Combine(dest, "DropCut-Engine-Silent.vbs");
      string vbsStartup = System.IO.Path.Combine(startup, "DropCutEngine.vbs");
      if (File.Exists(vbsSrc)) {
        File.Copy(vbsSrc, vbsStartup, true);
      }
      string loginExe = System.IO.Path.Combine(dest, "DropCut-Login.exe");
      CreateShortcuts(loginExe);
      try {
        using (var uk = Registry.CurrentUser.CreateSubKey(@"Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\DropCutBeta")) {
          if (uk != null) {
            uk.SetValue("DisplayName", "DropCut Beta v1.0.1 by @rogerhenriqueofficial");
            uk.SetValue("DisplayVersion", "1.0.1");
            uk.SetValue("Publisher", "@rogerhenriqueofficial");
            uk.SetValue("DisplayIcon", loginExe + ",0");
            uk.SetValue("UninstallString", "\\"" + loginExe + "\\" --uninstall");
            uk.SetValue("NoModify", 1, RegistryValueKind.DWord);
            uk.SetValue("NoRepair", 1, RegistryValueKind.DWord);
          }
        }
      } catch {}

      SetProgress(94, "Conectando ao DropCut Engine (127.0.0.1:48720)...");
      DropCutApi.EnsureEngineRunning();
      bool engineOk = DropCutApi.WaitForEngine(5000);
      if (!engineOk) {
        throw new Exception("O motor local demorou para responder. Verifique se algo bloqueou o node.exe.");
      }

      SetProgress(100, "DropCut Beta v1.0 instalado com sucesso!");
      this.Dispatcher.BeginInvoke((Action)delegate {
        viewIntro.Visibility = Visibility.Collapsed;
        viewPost.Visibility = Visibility.Visible;
        modalTitle.Foreground = DropCutApi.Brush("#34D399");
        modalTitle.Text = "✅ DropCut Beta v1.0 instalado com sucesso!";
        modalBody.Text =
          "O motor DropCut AI e o plugin do Adobe Premiere Pro foram instalados sem erros.\\n\\n" +
          "Voce tambem pode abrir depois manualmente pelo icone 'DropCut Beta' na Area de Trabalho ou direto no Premiere Pro em Janela > Extensoes > DropCut.";
        modalOverlay.Visibility = Visibility.Visible;
        RefreshPostInstallState();
      });
    } catch (Exception ex) {
      this.Dispatcher.BeginInvoke((Action)delegate {
        btnInstall.IsEnabled = true;
        txtProgressLabel.Foreground = DropCutApi.Brush("#F87171");
        txtProgressLabel.Text = "Erro na instalacao: " + ex.Message;
        modalTitle.Foreground = DropCutApi.Brush("#F87171");
        modalTitle.Text = "❌ Erro durante a instalacao";
        modalBody.Text = "Detalhes do erro:\\n" + ex.Message + "\\n\\nTente fechar o Adobe Premiere Pro e executar novamente.";
        modalOverlay.Visibility = Visibility.Visible;
      });
    } finally {
      try { if (File.Exists(tempZip)) File.Delete(tempZip); } catch {}
    }
  }

  private string InstallPremierePluginSilently(string ccxPath) {
    if (!File.Exists(ccxPath)) return "DropCut-Premiere.ccx nao encontrado.";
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

    try {
      string appData = Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData);
      string pluginExt = System.IO.Path.Combine(appData, @"Adobe\\UXP\\Plugins\\External\\com.dropcut.premiere_0.1.0");
      Directory.CreateDirectory(pluginExt);
      using (ZipArchive arc = ZipFile.OpenRead(ccxPath)) {
        foreach (ZipArchiveEntry entry in arc.Entries) {
          if (string.IsNullOrEmpty(entry.Name)) continue;
          string outFile = System.IO.Path.GetFullPath(System.IO.Path.Combine(pluginExt, entry.FullName));
          if (!outFile.StartsWith(System.IO.Path.GetFullPath(pluginExt), StringComparison.OrdinalIgnoreCase)) continue;
          Directory.CreateDirectory(System.IO.Path.GetDirectoryName(outFile));
          entry.ExtractToFile(outFile, true);
        }
      }

      string infoDir = System.IO.Path.Combine(appData, @"Adobe\\UXP\\PluginsInfo\\v1");
      Directory.CreateDirectory(infoDir);
      string infoFile = System.IO.Path.Combine(infoDir, "premierepro.json");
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
      return "";
    } catch (Exception ex) {
      return ex.Message;
    }
  }

  private void CreateShortcuts(string targetExe) {
    if (!File.Exists(targetExe)) return;
    try {
      string desktopLnk = System.IO.Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory), "DropCut Beta.lnk");
      string startLnk = System.IO.Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs), "DropCut Beta.lnk");
      string scVbs = System.IO.Path.Combine(System.IO.Path.GetTempPath(), "dropcut_sc_" + Guid.NewGuid().ToString("N") + ".vbs");
      string script =
        "Set sh = CreateObject(\\"WScript.Shell\\")\\r\\n" +
        "Sub MakeLnk(p)\\r\\n" +
        "  Set s = sh.CreateShortcut(p)\\r\\n" +
        "  s.TargetPath = \\"" + targetExe + "\\"\\r\\n" +
        "  s.WorkingDirectory = \\"" + System.IO.Path.GetDirectoryName(targetExe) + "\\"\\r\\n" +
        "  s.IconLocation = \\"" + targetExe + ",0\\"\\r\\n" +
        "  s.Description = \\"DropCut Beta v1.0 by @rogerhenriqueofficial\\"\\r\\n" +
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

  public void RefreshPostInstallState() {
    txtPostStatus.Foreground = DropCutApi.Brush("#7DD3FC");
    txtPostStatus.Text = "Verificando status da licenca e preferencias...";
    var t = new Thread(delegate() {
      DropCutApi.EnsureEngineRunning();
      string stJson = "";
      string prefJson = "";
      try { stJson = DropCutApi.Get("/api/v1/beta/status"); } catch {}
      try { prefJson = DropCutApi.Get("/api/v1/beta/library-prefs"); } catch {}
      this.Dispatcher.BeginInvoke((Action)delegate {
        ApplyState(stJson, prefJson);
      });
    });
    t.IsBackground = true;
    t.Start();
  }

  private void ApplyState(string stJson, string prefJson) {
    if (!string.IsNullOrEmpty(prefJson)) {
      string sfxDir = DropCutApi.ReadString(prefJson, "customSfxDir");
      string ovDir = DropCutApi.ReadString(prefJson, "customOverlayDir");
      if (!string.IsNullOrEmpty(sfxDir) && string.IsNullOrEmpty(txtCustomSfxDir.Text)) txtCustomSfxDir.Text = sfxDir;
      if (!string.IsNullOrEmpty(ovDir) && string.IsNullOrEmpty(txtCustomOvDir.Text)) txtCustomOvDir.Text = ovDir;
    }

    if (string.IsNullOrEmpty(stJson)) {
      txtPostStatus.Foreground = DropCutApi.Brush("#F87171");
      txtPostStatus.Text = "Engine iniciando... Voce tambem pode ativar direto dentro do Premiere.";
      return;
    }

    bool auth = DropCutApi.ReadBool(stJson, "authenticated");
    bool expired = DropCutApi.ReadBool(stJson, "expired");
    bool owner = DropCutApi.ReadBool(stJson, "owner");
    string label = DropCutApi.ReadString(stJson, "testerLabel");
    if (string.IsNullOrEmpty(label)) label = DropCutApi.ReadString(stJson, "testerName");
    double remMs = DropCutApi.ReadDouble(stJson, "remainingMs");
    string err = DropCutApi.ReadString(stJson, "error");

    if (auth && !expired) {
      boxLoginInputs.Visibility = Visibility.Collapsed;
      boxActiveBanner.Visibility = Visibility.Visible;
      boxFeedback.Visibility = Visibility.Visible;
      string timeText = owner ? "Ilimitado (Dono)" : (remMs / 3600000.0).ToString("0.0") + "h restantes";
      txtActiveSummary.Text = "✅ DropCut v1.0 liberado neste computador!\\nTestador: " +
        (string.IsNullOrEmpty(label) ? "Beta" : label) + "  |  Validade: " + timeText +
        "\\nAbra o Adobe Premiere Pro -> Janela -> Extensoes -> DropCut.";
      btnApplyAndLogin.Content = "Salvar Preferencias Offline  ✓";
      txtPostStatus.Foreground = DropCutApi.Brush("#34D399");
      txtPostStatus.Text = "Acesso validado! Configure seus packs acima se desejar e abra o Premiere Pro.";
    } else {
      boxLoginInputs.Visibility = Visibility.Visible;
      boxActiveBanner.Visibility = Visibility.Collapsed;
      boxFeedback.Visibility = Visibility.Collapsed;
      if (expired && !string.IsNullOrEmpty(err)) {
        txtPostStatus.Foreground = DropCutApi.Brush("#F87171");
        txtPostStatus.Text = err;
      } else {
        txtPostStatus.Foreground = DropCutApi.Brush("#94A3B8");
        txtPostStatus.Text = "Digite seu nome + codigo Beta e clique abaixo para salvar e ativar.";
      }
    }
  }

  private void OnApplyAndActivateClick(object sender, RoutedEventArgs e) {
    bool doSfx = chkSfxOffline.IsChecked == true;
    bool doOv = chkOvOffline.IsChecked == true;
    string sfxDir = txtCustomSfxDir.Text.Trim();
    string ovDir = txtCustomOvDir.Text.Trim();
    string name = txtUserName.Text.Trim();
    string code = txtBetaCode.Text.Trim().ToUpperInvariant();
    bool needLogin = boxLoginInputs.Visibility == Visibility.Visible;

    if (needLogin && string.IsNullOrEmpty(code)) {
      txtPostStatus.Foreground = DropCutApi.Brush("#F87171");
      txtPostStatus.Text = "Digite seu Codigo de Acesso Beta para ativar (ou clique em 'Configurar depois dentro do plugin').";
      return;
    }

    btnApplyAndLogin.IsEnabled = false;
    txtPostStatus.Foreground = DropCutApi.Brush("#7DD3FC");
    txtPostStatus.Text = doOv
      ? "Preparando packs offline (incluindo render de Overlays 1080p) e validando acesso..."
      : "Salvando pastas e validando acesso no servidor...";

    var t = new Thread(delegate() {
      string stResp = "";
      string errMsg = "";
      try {
        DropCutApi.EnsureEngineRunning();
        string prefBody = "{\\"customSfxDir\\":\\"" + DropCutApi.EscapeJson(sfxDir) + "\\",\\"customOverlayDir\\":\\"" + DropCutApi.EscapeJson(ovDir) + "\\"}";
        DropCutApi.PostJson("/api/v1/beta/library-prefs", prefBody, 15000);

        string packBody = "{\\"prepareSfx\\":" + (doSfx ? "true" : "false") + ",\\"prepareOverlays\\":" + (doOv ? "true" : "false") + "}";
        DropCutApi.PostJson("/api/v1/beta/prepare-packs", packBody, 120000);

        if (needLogin) {
          string actBody = "{\\"code\\":\\"" + DropCutApi.EscapeJson(code) + "\\",\\"testerName\\":\\"" + DropCutApi.EscapeJson(name) + "\\"}";
          stResp = DropCutApi.PostJson("/api/v1/beta/activate", actBody, 20000);
        } else {
          stResp = DropCutApi.Get("/api/v1/beta/status");
        }
      } catch (Exception ex) {
        errMsg = ex.Message;
      }

      this.Dispatcher.BeginInvoke((Action)delegate {
        btnApplyAndLogin.IsEnabled = true;
        if (!string.IsNullOrEmpty(errMsg)) {
          txtPostStatus.Foreground = DropCutApi.Brush("#F87171");
          txtPostStatus.Text = "Erro: " + errMsg;
          return;
        }
        if (needLogin && !DropCutApi.ReadBool(stResp, "authenticated")) {
          txtPostStatus.Foreground = DropCutApi.Brush("#F87171");
          string apiErr = DropCutApi.ReadString(stResp, "error");
          txtPostStatus.Text = string.IsNullOrEmpty(apiErr) ? "Codigo invalido ou bloqueado." : apiErr;
          return;
        }
        ApplyState(stResp, "");
        txtPostStatus.Foreground = DropCutApi.Brush("#34D399");
        txtPostStatus.Text = "✅ Tudo salvo e liberado! Agora abra o Adobe Premiere Pro -> Janela -> Extensoes -> DropCut.";
      });
    });
    t.IsBackground = true;
    t.Start();
  }

  private void OnSendFeedbackClick(object sender, RoutedEventArgs e) {
    string msg = txtFeedbackMsg.Text.Trim();
    if (string.IsNullOrEmpty(msg)) {
      txtPostStatus.Foreground = DropCutApi.Brush("#F87171");
      txtPostStatus.Text = "Escreva seu feedback antes de enviar.";
      return;
    }
    btnSendFeedback.IsEnabled = false;
    var t = new Thread(delegate() {
      string resp = "";
      try {
        resp = DropCutApi.PostJson("/api/v1/beta/feedback", "{\\"category\\":\\"Geral\\",\\"rating\\":5,\\"message\\":\\"" + DropCutApi.EscapeJson(msg) + "\\"}", 15000);
      } catch {}
      this.Dispatcher.BeginInvoke((Action)delegate {
        btnSendFeedback.IsEnabled = true;
        if (DropCutApi.ReadBool(resp, "ok")) {
          txtFeedbackMsg.Text = "";
          txtPostStatus.Foreground = DropCutApi.Brush("#34D399");
          txtPostStatus.Text = "Feedback enviado para @rogerhenriqueofficial! Obrigado!";
        } else {
          txtPostStatus.Foreground = DropCutApi.Brush("#F87171");
          txtPostStatus.Text = "Nao foi possivel enviar o feedback agora.";
        }
      });
    });
    t.IsBackground = true;
    t.Start();
  }
}
`;

const WPF_REFS = [
  `/reference:${path.join(WPF_DIR, "PresentationFramework.dll")}`,
  `/reference:${path.join(WPF_DIR, "PresentationCore.dll")}`,
  `/reference:${path.join(WPF_DIR, "WindowsBase.dll")}`,
  `/reference:${path.join(WPF_DIR, "..", "System.Xaml.dll")}`,
  "/reference:System.IO.Compression.dll",
  "/reference:System.IO.Compression.FileSystem.dll",
  "/reference:System.Windows.Forms.dll",
];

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

// Assets: skip heavy pre-rendered overlays (can be pre-generated on Step 2 or loaded from DropCut-Extras-Overlays-Pack.zip)
copyFiltered(path.join(ENGINE_SRC, "assets"), path.join(ENGINE_DST, "assets"), (fullPath) => {
  const norm = fullPath.replace(/\\/g, "/");
  if (norm.includes("/assets/overlays/")) return false;
  return true;
});
fs.mkdirSync(path.join(ENGINE_DST, "assets", "overlays"), { recursive: true });

// Copy ALL production + transitive runtime dependencies resolved by npm ls --omit=dev
const prodListRaw = execFileSync("cmd.exe", ["/c", "npm", "--prefix", ENGINE_SRC, "ls", "--omit=dev", "--all", "--parseable"], {
  encoding: "utf8",
});
const engineNmRoot = path.join(ENGINE_SRC, "node_modules");
const prodRelDirs = new Set();
for (const line of prodListRaw.split(/\r?\n/)) {
  const clean = line.trim();
  if (!clean) continue;
  const rel = path.relative(engineNmRoot, clean);
  if (rel && !rel.startsWith("..") && !path.isAbsolute(rel) && !rel.includes("node_modules")) {
    prodRelDirs.add(rel);
  }
}
console.log(`Copiando ${prodRelDirs.size} pacotes de runtime para node_modules...`);
for (const relPkg of prodRelDirs) {
  copyFiltered(path.join(engineNmRoot, relPkg), path.join(ENGINE_DST, "node_modules", relPkg), (fullPath) => {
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
  `Set WshShell = CreateObject("WScript.Shell")\r\nSet fso = CreateObject("Scripting.FileSystemObject")\r\ndropDir = WshShell.ExpandEnvironmentStrings("%LOCALAPPDATA%\\DropCut")\r\nIf Not fso.FileExists(dropDir & "\\node.exe") Then\r\n  dropDir = fso.GetParentFolderName(WScript.ScriptFullName)\r\nEnd If\r\nWshShell.CurrentDirectory = dropDir\r\nWshShell.Run """" & dropDir & "\\node.exe"" """ & dropDir & "\\engine\\dist\\server.js""", 0, False\r\n`,
  "utf8"
);

fs.writeFileSync(
  path.join(STAGING, "Start-DropCut-Engine.bat"),
  `@echo off\r\ncd /d "%~dp0"\r\ntitle DropCut Engine (127.0.0.1:48720)\r\necho Iniciando DropCut Engine...\r\n"node.exe" "engine\\dist\\server.js"\r\npause\r\n`,
  "utf8"
);

console.log("[3/5] Compilando aplicativo WPF DropCut-Login.exe com icone e previa...");
const LOGIN_CS = path.join(STAGING, "DropCutLoginApp.cs");
const LOGIN_EXE = path.join(STAGING, "DropCut-Login.exe");
fs.writeFileSync(
  LOGIN_CS,
  SHARED_WPF_CS + `
class DropCutLoginProgram {
  [STAThread]
  static void Main(string[] args) {
    if (args != null && args.Length > 0 && args[0].Equals("--uninstall", StringComparison.OrdinalIgnoreCase)) {
      if (System.Windows.MessageBox.Show("Deseja desinstalar completamente o DropCut Beta (motor, atalhos e plugin do Adobe Premiere Pro)?", "Desinstalar DropCut Beta", MessageBoxButton.YesNo, MessageBoxImage.Question) == MessageBoxResult.Yes) {
        DropCutApi.RunFullUninstall();
        System.Windows.MessageBox.Show("DropCut Beta desinstalado com sucesso!", "DropCut - Desinstalado", MessageBoxButton.OK, MessageBoxImage.Information);
      }
      return;
    }
    var app = new Application();
    var win = new DropCutStudioWindow(false);
    win.Loaded += delegate { win.RefreshPostInstallState(); };
    app.Run(win);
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
    `/win32icon:${ICO_PATH}`,
    `/resource:${ICON_PNG},DropCutIcon.png`,
    `/resource:${PREVIEW_PNG},DropCutPreview.png`,
    `/out:${LOGIN_EXE}`,
    ...WPF_REFS,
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

console.log("[4/5] Compilando DropCut-Beta-Setup-Win64.exe (WPF Moderno + Icone + Previa + Tela 2)...");
const INSTALLER_CS = path.join(STAGING, "Installer.cs");
fs.writeFileSync(
  INSTALLER_CS,
  SHARED_WPF_CS + `
class DropCutInstallerProgram {
  [STAThread]
  static void Main() {
    var app = new Application();
    var win = new DropCutStudioWindow(true);
    app.Run(win);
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
    `/win32icon:${ICO_PATH}`,
    `/resource:${ICON_PNG},DropCutIcon.png`,
    `/resource:${PREVIEW_PNG},DropCutPreview.png`,
    `/resource:${PAYLOAD_ZIP},DropCutPayload.zip`,
    `/out:${OUT_EXE}`,
    ...WPF_REFS,
    INSTALLER_CS,
  ],
  { stdio: "inherit" }
);

console.log("[5/5] Limpando staging temporario...");
fs.rmSync(STAGING, { recursive: true, force: true });
const exeStat = fs.statSync(OUT_EXE);
console.log(`SUCESSO! Instalador Windows gerado: ${OUT_EXE} (${(exeStat.size / 1048576).toFixed(1)} MB)`);
