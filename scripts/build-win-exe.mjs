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
const OUT_EXE = path.join(RELEASES_DIR, "DropCut-Setup-Win64.exe");
const CSC = "C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe";
const WPF_DIR = "C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\WPF";

const ICO_PATH = path.join(ASSETS_DIR, "dropcut.ico");
const ICON_PNG = path.join(ASSETS_DIR, "dropcut-icon-256.png");
const PREVIEW_PNG = path.join(ASSETS_DIR, "panel-preview.png");
const HERO_JPG = path.join(ASSETS_DIR, "creator-hero.jpg");

if (!fs.existsSync(ICO_PATH) || !fs.existsSync(ICON_PNG) || !fs.existsSync(PREVIEW_PNG) || !fs.existsSync(HERO_JPG)) {
  throw new Error("Assets de marca nao encontrados em scripts/assets (dropcut.ico, dropcut-icon-256.png, panel-preview.png, creator-hero.jpg).");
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
      System.IO.Path.Combine(desktop, "DropCut Studio.lnk"),
      System.IO.Path.Combine(desktop, "DropCut Beta.lnk"),
      System.IO.Path.Combine(programs, "DropCut Studio.lnk"),
      System.IO.Path.Combine(programs, "DropCut Beta.lnk")
    };
    foreach (string f in singleFiles) {
      try { if (File.Exists(f)) File.Delete(f); } catch {}
    }

    try {
      Registry.CurrentUser.DeleteSubKeyTree(@"Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\DropCutStudio", false);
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
    g.StartPoint = new Point(0, 0);
    g.EndPoint = new Point(0, 1);
    g.GradientStops.Add(new GradientStop(Hex("#FBBF24"), 0.0));
    g.GradientStops.Add(new GradientStop(Hex("#F59E0B"), 1.0));
    return g;
  }

  public static LinearGradientBrush AmberGrad() {
    var g = new LinearGradientBrush();
    g.StartPoint = new Point(0, 0);
    g.EndPoint = new Point(1, 0);
    g.GradientStops.Add(new GradientStop(Hex("#F59E0B"), 0.0));
    g.GradientStops.Add(new GradientStop(Hex("#FBBF24"), 1.0));
    return g;
  }

  public static Button MakeGradientButton(string text, double height) {
    var btn = new Button {
      Content = text,
      Height = height,
      FontSize = 13,
      FontWeight = FontWeights.ExtraBold,
      Foreground = Brush("#111215"),
      Cursor = Cursors.Hand,
      BorderBrush = Brush("#FBBF24"),
      BorderThickness = new Thickness(1),
      Background = NeonGrad("#FBBF24", "#F59E0B", "#D97706")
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

  public static Button MakeDarkButton(string text, double height, string borderHex) {
    var btn = new Button {
      Content = text,
      Height = height,
      FontSize = 11.5,
      FontWeight = FontWeights.SemiBold,
      Foreground = Brush("#E5E7EB"),
      Cursor = Cursors.Hand,
      Background = Brush("#232730"),
      BorderBrush = Brush(borderHex),
      BorderThickness = new Thickness(1)
    };
    var tpl = new ControlTemplate(typeof(Button));
    var borderFactory = new FrameworkElementFactory(typeof(Border));
    borderFactory.SetValue(Border.CornerRadiusProperty, new CornerRadius(7));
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
      FontSize = 12,
      Foreground = Brush("#F3F4F6"),
      CaretBrush = Brush("#F59E0B"),
      Background = Brush("#131519"),
      BorderBrush = Brush("#333846"),
      BorderThickness = new Thickness(1),
      VerticalContentAlignment = VerticalAlignment.Center,
      ToolTip = placeholderHint
    };
    return tb;
  }

  public static PasswordBox MakeDarkPasswordBox(string hint) {
    var pb = new PasswordBox {
      Height = 34,
      Padding = new Thickness(10, 6, 10, 6),
      FontSize = 12,
      Foreground = Brush("#F3F4F6"),
      CaretBrush = Brush("#F59E0B"),
      Background = Brush("#131519"),
      BorderBrush = Brush("#333846"),
      BorderThickness = new Thickness(1),
      VerticalContentAlignment = VerticalAlignment.Center,
      ToolTip = hint
    };
    return pb;
  }
}

public class DropCutStudioWindow : Window {
  private bool isInstallerMode;
  private Grid rootGrid;
  private Border viewIntro;
  private Border viewLogin;
  private Border viewPost;
  private Border modalOverlay;
  private TextBlock modalTitle;
  private TextBlock modalBody;
  private Button btnModalClose;
  private Button btnModalOpenPremiere;
  private TextBlock txtProgressLabel;
  private Border progressTrack;
  private Border progressFill;
  private Button btnInstall;

  // Step 2: Email + Password Login + 1st Access Reset controls
  private Button tabLoginBtn;
  private Button tabResetBtn;
  private StackPanel panelLoginTab;
  private StackPanel panelResetTab;
  private TextBox txtLoginEmail;
  private PasswordBox pwdLoginPass;
  private Button btnLoginSubmit;
  private TextBox txtResetEmail;
  private Button btnSendCode;
  private TextBox txtResetCode;
  private PasswordBox pwdResetNew;
  private Button btnResetSubmit;
  private TextBlock txtLoginStatus;

  // Step 3: Welcome + Visual Preview + Packs + Install in Premiere
  private CheckBox chkSfxOffline;
  private CheckBox chkOvOffline;
  private TextBox txtCustomSfxDir;
  private TextBox txtCustomOvDir;
  private TextBlock txtActiveSummary;
  private TextBlock txtPostStatus;
  private Button btnApplyAndInstallPremiere;
  private Button btnLogoutPost;
  private TextBox txtFeedbackMsg;
  private Button btnSendFeedback;

  public DropCutStudioWindow(bool installerMode) {
    this.isInstallerMode = installerMode;
    this.Title = "DropCut Studio v1.3 by @rogerhenriqueofficial";
    this.Width = 960;
    this.Height = 650;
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
      CornerRadius = new CornerRadius(14),
      BorderThickness = new Thickness(1.2),
      BorderBrush = DropCutApi.Brush("#333846"),
      Background = DropCutApi.Brush("#111215"),
      Margin = new Thickness(10)
    };
    outer.Effect = new DropShadowEffect { Color = Colors.Black, BlurRadius = 24, ShadowDepth = 4, Opacity = 0.78 };

    rootGrid = new Grid();
    rootGrid.RowDefinitions.Add(new RowDefinition { Height = new GridLength(46) });
    rootGrid.RowDefinitions.Add(new RowDefinition { Height = new GridLength(1, GridUnitType.Star) });

    // 1. Stitch Obsidian Titlebar
    var header = new Border {
      Background = DropCutApi.Brush("#16181D"),
      CornerRadius = new CornerRadius(13, 13, 0, 0),
      BorderBrush = DropCutApi.Brush("#272B35"),
      BorderThickness = new Thickness(0, 0, 0, 1),
      Padding = new Thickness(16, 0, 12, 0)
    };
    header.MouseLeftButtonDown += delegate(object s, MouseButtonEventArgs e) {
      if (e.ButtonState == MouseButtonState.Pressed) this.DragMove();
    };

    var headerDock = new DockPanel { LastChildFill = true };
    var leftHdr = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };
    if (icoBmp != null) {
      leftHdr.Children.Add(new Image { Source = icoBmp, Width = 22, Height = 22, Margin = new Thickness(0, 0, 10, 0) });
    }
    leftHdr.Children.Add(new TextBlock {
      Text = "DropCut_Studio_v1.3_Setup",
      FontSize = 12.5,
      FontWeight = FontWeights.SemiBold,
      Foreground = DropCutApi.Brush("#9CA3AF"),
      VerticalAlignment = VerticalAlignment.Center
    });
    var verBadge = new Border {
      Background = DropCutApi.Brush("#1C1F26"),
      BorderBrush = DropCutApi.Brush("#333846"),
      BorderThickness = new Thickness(1),
      CornerRadius = new CornerRadius(6),
      Padding = new Thickness(9, 2, 9, 2),
      Margin = new Thickness(10, 0, 0, 0),
      VerticalAlignment = VerticalAlignment.Center
    };
    verBadge.Child = new TextBlock { Text = "Adobe Premiere Pro 2024–2026 • Win64", FontSize = 10, FontWeight = FontWeights.SemiBold, Foreground = DropCutApi.Brush("#FBBF24") };
    leftHdr.Children.Add(verBadge);

    var winBtns = new StackPanel { Orientation = Orientation.Horizontal, HorizontalAlignment = HorizontalAlignment.Right, VerticalAlignment = VerticalAlignment.Center };
    var btnMin = DropCutApi.MakeDarkButton("—", 26, "#333846");
    btnMin.Width = 30;
    btnMin.Margin = new Thickness(0, 0, 6, 0);
    btnMin.Click += delegate { this.WindowState = WindowState.Minimized; };
    var btnX = DropCutApi.MakeDarkButton("✕", 26, "#4B2228");
    btnX.Width = 30;
    btnX.Click += delegate { this.Close(); };
    winBtns.Children.Add(btnMin);
    winBtns.Children.Add(btnX);
    DockPanel.SetDock(winBtns, Dock.Right);
    headerDock.Children.Add(winBtns);
    headerDock.Children.Add(leftHdr);
    header.Child = headerDock;
    Grid.SetRow(header, 0);
    rootGrid.Children.Add(header);

    // 2. Main 2-Column Workspace (Left: Flush Continuous-Gradient Creator Hero 340px, Right: Wizard / Onboarding)
    var bodyGrid = new Grid { Margin = new Thickness(0) };
    bodyGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(340) });
    bodyGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });

    var leftPanel = BuildLeftPreviewColumn();
    Grid.SetColumn(leftPanel, 0);
    bodyGrid.Children.Add(leftPanel);

    var rightWrap = new Border {
      Background = DropCutApi.Brush("#111215"),
      CornerRadius = new CornerRadius(0, 0, 12, 0),
      Padding = new Thickness(20, 16, 20, 16)
    };
    var rightHost = new Grid();
    rightWrap.Child = rightHost;
    Grid.SetColumn(rightWrap, 1);

    viewIntro = BuildIntroInstallView(icoBmp);
    viewLogin = BuildLoginView();
    viewPost = BuildPostInstallOnboardingView();
    if (isInstallerMode) {
      viewIntro.Visibility = Visibility.Visible;
      viewLogin.Visibility = Visibility.Collapsed;
      viewPost.Visibility = Visibility.Collapsed;
    } else {
      viewIntro.Visibility = Visibility.Collapsed;
      viewLogin.Visibility = Visibility.Visible;
      viewPost.Visibility = Visibility.Collapsed;
    }

    rightHost.Children.Add(viewIntro);
    rightHost.Children.Add(viewLogin);
    rightHost.Children.Add(viewPost);
    bodyGrid.Children.Add(rightWrap);

    Grid.SetRow(bodyGrid, 1);
    rootGrid.Children.Add(bodyGrid);

    modalOverlay = BuildResultPopupOverlay();
    Grid.SetRowSpan(modalOverlay, 2);
    rootGrid.Children.Add(modalOverlay);

    outer.Child = rootGrid;
    this.Content = outer;
  }

  private Border BuildLeftPreviewColumn() {
    var clipHost = new Border {
      Background = DropCutApi.Brush("#111215"),
      BorderThickness = new Thickness(0),
      CornerRadius = new CornerRadius(0, 0, 0, 12),
      ClipToBounds = true
    };

    var layers = new Grid();

    // Layer 1: Full-height creator photo flush against top/left/bottom edges (no card/frame)
    var heroBmp = DropCutApi.LoadResourceBitmap("DropCutCreatorHero.jpg");
    if (heroBmp == null) heroBmp = DropCutApi.LoadResourceBitmap("DropCutPreview.png");
    if (heroBmp != null) {
      layers.Children.Add(new Image {
        Source = heroBmp,
        Stretch = Stretch.UniformToFill,
        VerticalAlignment = VerticalAlignment.Top
      });
    }

    // Layer 2: Subtle amber top glow
    var topGlow = new LinearGradientBrush();
    topGlow.StartPoint = new Point(0.5, 0.0);
    topGlow.EndPoint = new Point(0.5, 0.38);
    topGlow.GradientStops.Add(new GradientStop(Color.FromArgb(44, 245, 158, 11), 0.0));
    topGlow.GradientStops.Add(new GradientStop(Color.FromArgb(0, 245, 158, 11), 1.0));
    layers.Children.Add(new Border { Background = topGlow, IsHitTestVisible = false });

    // Layer 3: Soft horizontal fade (left transparent -> dark graphite #111215 on the right)
    var hFade = new LinearGradientBrush();
    hFade.StartPoint = new Point(0.0, 0.5);
    hFade.EndPoint = new Point(1.0, 0.5);
    hFade.GradientStops.Add(new GradientStop(Color.FromArgb(0, 17, 18, 21), 0.0));
    hFade.GradientStops.Add(new GradientStop(Color.FromArgb(62, 17, 18, 21), 0.56));
    hFade.GradientStops.Add(new GradientStop(Color.FromArgb(240, 17, 18, 21), 0.93));
    hFade.GradientStops.Add(new GradientStop(Color.FromArgb(255, 17, 18, 21), 1.0));
    layers.Children.Add(new Border { Background = hFade, IsHitTestVisible = false });

    // Layer 4: Vertical fade darkening the base smoothly for crisp left-aligned text
    var vFade = new LinearGradientBrush();
    vFade.StartPoint = new Point(0.5, 0.34);
    vFade.EndPoint = new Point(0.5, 0.95);
    vFade.GradientStops.Add(new GradientStop(Color.FromArgb(0, 17, 18, 21), 0.0));
    vFade.GradientStops.Add(new GradientStop(Color.FromArgb(198, 17, 18, 21), 0.52));
    vFade.GradientStops.Add(new GradientStop(Color.FromArgb(252, 17, 18, 21), 0.88));
    vFade.GradientStops.Add(new GradientStop(Color.FromArgb(255, 17, 18, 21), 1.0));
    layers.Children.Add(new Border { Background = vFade, IsHitTestVisible = false });

    // Layer 5: Left-aligned editorial copy over the dark gradient base
    var textStack = new StackPanel {
      VerticalAlignment = VerticalAlignment.Bottom,
      HorizontalAlignment = HorizontalAlignment.Left,
      Margin = new Thickness(20, 0, 18, 20)
    };

    var creditRow = new StackPanel {
      Orientation = Orientation.Horizontal,
      VerticalAlignment = VerticalAlignment.Center,
      Margin = new Thickness(0, 0, 0, 6)
    };
    creditRow.Children.Add(new Border {
      Width = 18,
      Height = 2.5,
      Background = DropCutApi.Brush("#F59E0B"),
      CornerRadius = new CornerRadius(1.5),
      VerticalAlignment = VerticalAlignment.Center,
      Margin = new Thickness(0, 0, 7, 0)
    });
    creditRow.Children.Add(new TextBlock {
      Text = "CRIADO POR @ROGERHENRIQUEOFFICIAL",
      FontSize = 9.5,
      FontWeight = FontWeights.ExtraBold,
      Foreground = DropCutApi.Brush("#FBBF24"),
      VerticalAlignment = VerticalAlignment.Center
    });
    textStack.Children.Add(creditRow);

    textStack.Children.Add(new TextBlock {
      Text = "Bem-vindo ao DropCut!",
      FontSize = 19,
      FontWeight = FontWeights.ExtraBold,
      Foreground = DropCutApi.Brush("#FFFFFF"),
      Margin = new Thickness(0, 0, 0, 5)
    });

    textStack.Children.Add(new TextBlock {
      Text = "Menos tempo decupando e sincronizando. Mais tempo entregando shows, DVDs e aftermovies épicos.",
      FontSize = 11.2,
      Foreground = DropCutApi.Brush("#D1D5DB"),
      TextWrapping = TextWrapping.Wrap,
      LineHeight = 16,
      Margin = new Thickness(0, 0, 0, 10)
    });

    var capTag = new Border {
      Background = new SolidColorBrush(Color.FromArgb(228, 22, 24, 29)),
      BorderBrush = DropCutApi.Brush("#333846"),
      BorderThickness = new Thickness(1),
      CornerRadius = new CornerRadius(6),
      Padding = new Thickness(9, 5, 9, 5),
      HorizontalAlignment = HorizontalAlignment.Left
    };
    capTag.Child = new TextBlock {
      Text = "Compatível com Premiere Pro • Windows & Mac",
      FontSize = 10,
      FontWeight = FontWeights.SemiBold,
      Foreground = DropCutApi.Brush("#D1D5DB")
    };
    textStack.Children.Add(capTag);

    layers.Children.Add(textStack);
    clipHost.Child = layers;
    return clipHost;
  }

  private Border MakeFeatureTile(string title, string desc, string iconHex, string glyph) {
    var b = new Border {
      Background = DropCutApi.Brush("#16181D"),
      BorderBrush = DropCutApi.Brush("#272B35"),
      BorderThickness = new Thickness(1),
      CornerRadius = new CornerRadius(7),
      Padding = new Thickness(10, 8, 10, 8),
      Margin = new Thickness(0, 0, 8, 8)
    };
    var row = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };
    var c = DropCutApi.Hex(iconHex);
    var icoBox = new Border {
      Width = 28,
      Height = 28,
      CornerRadius = new CornerRadius(6),
      Background = new SolidColorBrush(Color.FromArgb(30, c.R, c.G, c.B)),
      BorderBrush = new SolidColorBrush(Color.FromArgb(95, c.R, c.G, c.B)),
      BorderThickness = new Thickness(1),
      Margin = new Thickness(0, 0, 9, 0),
      VerticalAlignment = VerticalAlignment.Center
    };
    icoBox.Child = new TextBlock {
      Text = glyph,
      FontSize = 13,
      FontWeight = FontWeights.Bold,
      Foreground = new SolidColorBrush(c),
      HorizontalAlignment = HorizontalAlignment.Center,
      VerticalAlignment = VerticalAlignment.Center
    };
    row.Children.Add(icoBox);

    var txtCol = new StackPanel { VerticalAlignment = VerticalAlignment.Center };
    txtCol.Children.Add(new TextBlock {
      Text = title,
      FontSize = 11.5,
      FontWeight = FontWeights.Bold,
      Foreground = DropCutApi.Brush("#F3F4F6")
    });
    txtCol.Children.Add(new TextBlock {
      Text = desc,
      FontSize = 9.5,
      Foreground = DropCutApi.Brush("#9CA3AF"),
      Margin = new Thickness(0, 1, 0, 0)
    });
    row.Children.Add(txtCol);
    b.Child = row;
    return b;
  }

  private Border BuildIntroInstallView(BitmapImage icoBmp) {
    var panel = new Border {
      Background = DropCutApi.Brush("#111215"),
      BorderThickness = new Thickness(0),
      Padding = new Thickness(0)
    };

    var root = new DockPanel { LastChildFill = true };

    var top = new StackPanel();
    DockPanel.SetDock(top, Dock.Top);

    var hdrRow = new DockPanel { Margin = new Thickness(0, 0, 0, 6) };
    var toolsTag = new Border {
      Background = new SolidColorBrush(Color.FromArgb(30, 245, 158, 11)),
      BorderBrush = new SolidColorBrush(Color.FromArgb(100, 245, 158, 11)),
      BorderThickness = new Thickness(1),
      CornerRadius = new CornerRadius(6),
      Padding = new Thickness(10, 4, 10, 4),
      VerticalAlignment = VerticalAlignment.Center
    };
    toolsTag.Child = new TextBlock { Text = "13 Ferramentas IA", FontSize = 10.5, FontWeight = FontWeights.Bold, Foreground = DropCutApi.Brush("#FBBF24") };
    DockPanel.SetDock(toolsTag, Dock.Right);
    hdrRow.Children.Add(toolsTag);

    var brandRow = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };
    if (icoBmp != null) {
      var logoBox = new Border {
        Width = 34,
        Height = 34,
        CornerRadius = new CornerRadius(7),
        Background = DropCutApi.Brush("#1C1F26"),
        BorderBrush = DropCutApi.Brush("#333846"),
        BorderThickness = new Thickness(1),
        Padding = new Thickness(5),
        Margin = new Thickness(0, 0, 10, 0),
        VerticalAlignment = VerticalAlignment.Center
      };
      logoBox.Child = new Image { Source = icoBmp, Stretch = Stretch.Uniform };
      brandRow.Children.Add(logoBox);
    }
    var brandStack = new StackPanel { VerticalAlignment = VerticalAlignment.Center };
    brandStack.Children.Add(new TextBlock {
      Text = "DropCut Studio v1.3",
      FontSize = 19,
      FontWeight = FontWeights.ExtraBold,
      Foreground = DropCutApi.Brush("#F3F4F6")
    });
    brandStack.Children.Add(new TextBlock {
      Text = "Instalação guiada em 3 etapas • Windows 64-bit",
      FontSize = 11,
      Foreground = DropCutApi.Brush("#9CA3AF")
    });
    brandRow.Children.Add(brandStack);
    hdrRow.Children.Add(brandRow);
    top.Children.Add(hdrRow);

    top.Children.Add(new TextBlock {
      Text = "SUÍTE COMPLETA INCLUÍDA NA INSTALAÇÃO",
      FontSize = 10,
      FontWeight = FontWeights.ExtraBold,
      Foreground = DropCutApi.Brush("#9CA3AF"),
      Margin = new Thickness(0, 10, 0, 8)
    });

    // Feature grid (4 rows x 2 columns) with colored icon, title and short description
    var featGrid = new Grid { Margin = new Thickness(0, 0, -8, 4) };
    featGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
    featGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
    for (int r = 0; r < 4; r++) featGrid.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });

    var tiles = new[] {
      MakeFeatureTile("Auto Edit IA (4fps)", "Decupagem e cortes no ritmo", "#F59E0B", "⚡"),
      MakeFeatureTile("Stems IA & EQ", "Separação Vocal, Drum e Bass", "#10B981", "ılı"),
      MakeFeatureTile("BPM & Grid", "Batidas e marcadores na agulha", "#FB7185", "♩"),
      MakeFeatureTile("SFX & FX Vídeo", "Impactos, risers e flash/shake", "#38BDF8", "✦"),
      MakeFeatureTile("Overlays & Transições", "Fumaça, flares e transições", "#FBBF24", "❖"),
      MakeFeatureTile("LUTs & Presets", "Perfis Log, S-Log3 e Rec.709", "#C084FC", "◐"),
      MakeFeatureTile("Multicam Preciso", "Sync HQ até 50 câmeras", "#60A5FA", "⊞"),
      MakeFeatureTile("Speed Studio + Social", "Curvas speed e YT/IG/TT", "#F97316", "▶")
    };
    for (int i = 0; i < tiles.Length; i++) {
      Grid.SetRow(tiles[i], i / 2);
      Grid.SetColumn(tiles[i], i % 2);
      featGrid.Children.Add(tiles[i]);
    }
    top.Children.Add(featGrid);
    root.Children.Add(top);

    // Bottom progress + Amber Install CTA + Uninstall link
    var bottom = new StackPanel { VerticalAlignment = VerticalAlignment.Bottom };
    DockPanel.SetDock(bottom, Dock.Bottom);

    txtProgressLabel = new TextBlock {
      Text = "Etapa 1 de 3 — Instalar motor local e preparar arquivos...",
      FontSize = 11,
      FontWeight = FontWeights.SemiBold,
      Foreground = DropCutApi.Brush("#9CA3AF"),
      Margin = new Thickness(0, 6, 0, 6)
    };
    bottom.Children.Add(txtProgressLabel);

    progressTrack = new Border {
      Height = 7,
      CornerRadius = new CornerRadius(4),
      Background = DropCutApi.Brush("#1C1F26"),
      BorderBrush = DropCutApi.Brush("#272B35"),
      BorderThickness = new Thickness(1),
      Margin = new Thickness(0, 0, 0, 10),
      ClipToBounds = true
    };
    progressFill = new Border {
      Width = 0,
      Height = 7,
      CornerRadius = new CornerRadius(4),
      HorizontalAlignment = HorizontalAlignment.Left,
      Background = DropCutApi.AmberGrad()
    };
    progressTrack.Child = progressFill;
    bottom.Children.Add(progressTrack);

    btnInstall = DropCutApi.MakeGradientButton("INSTALAR MOTOR & AVANÇAR PARA LOGIN →", 44);
    btnInstall.Click += OnInstallClick;
    bottom.Children.Add(btnInstall);

    var btnUninstallIntro = new Button {
      Content = "Desinstalar DropCut deste computador",
      Height = 26,
      Margin = new Thickness(0, 7, 0, 0),
      FontSize = 11,
      FontWeight = FontWeights.SemiBold,
      Foreground = DropCutApi.Brush("#9CA3AF"),
      Background = Brushes.Transparent,
      BorderThickness = new Thickness(0),
      Cursor = Cursors.Hand,
      HorizontalAlignment = HorizontalAlignment.Center
    };
    btnUninstallIntro.Click += delegate {
      if (System.Windows.MessageBox.Show("Deseja desinstalar completamente o DropCut Studio (motor, atalhos e plugin do Premiere)?", "Desinstalar DropCut", MessageBoxButton.YesNo, MessageBoxImage.Question) == MessageBoxResult.Yes) {
        DropCutApi.RunFullUninstall();
        txtProgressLabel.Foreground = DropCutApi.Brush("#10B981");
        txtProgressLabel.Text = "✔ DropCut desinstalado completamente deste computador.";
        System.Windows.MessageBox.Show("DropCut desinstalado com sucesso do Windows e do Adobe Premiere Pro!", "DropCut - Desinstalado", MessageBoxButton.OK, MessageBoxImage.Information);
      }
    };
    bottom.Children.Add(btnUninstallIntro);

    root.Children.Add(bottom);
    panel.Child = root;
    return panel;
  }

  private void ShowLoginTab(bool resetMode) {
    if (resetMode) {
      panelLoginTab.Visibility = Visibility.Collapsed;
      panelResetTab.Visibility = Visibility.Visible;
      tabLoginBtn.BorderBrush = DropCutApi.Brush("#272B35");
      tabLoginBtn.Foreground = DropCutApi.Brush("#9CA3AF");
      tabResetBtn.BorderBrush = DropCutApi.Brush("#F59E0B");
      tabResetBtn.Foreground = DropCutApi.Brush("#FBBF24");
    } else {
      panelLoginTab.Visibility = Visibility.Visible;
      panelResetTab.Visibility = Visibility.Collapsed;
      tabLoginBtn.BorderBrush = DropCutApi.Brush("#F59E0B");
      tabLoginBtn.Foreground = DropCutApi.Brush("#FBBF24");
      tabResetBtn.BorderBrush = DropCutApi.Brush("#272B35");
      tabResetBtn.Foreground = DropCutApi.Brush("#9CA3AF");
    }
    txtLoginStatus.Text = "";
  }

  private Border BuildLoginView() {
    var panel = new Border {
      Background = DropCutApi.Brush("#111215"),
      BorderThickness = new Thickness(0),
      Padding = new Thickness(0)
    };

    var sp = new StackPanel { VerticalAlignment = VerticalAlignment.Center };

    var topCard = new Border {
      CornerRadius = new CornerRadius(8),
      Padding = new Thickness(12, 10, 12, 10),
      BorderThickness = new Thickness(1),
      BorderBrush = new SolidColorBrush(Color.FromArgb(95, 245, 158, 11)),
      Background = DropCutApi.Brush("#16181D"),
      Margin = new Thickness(0, 0, 0, 12)
    };
    var tDock = new DockPanel();
    var pill = new Border {
      Background = new SolidColorBrush(Color.FromArgb(30, 245, 158, 11)),
      BorderBrush = new SolidColorBrush(Color.FromArgb(90, 245, 158, 11)),
      BorderThickness = new Thickness(1),
      CornerRadius = new CornerRadius(6),
      Padding = new Thickness(9, 3, 9, 3),
      VerticalAlignment = VerticalAlignment.Center
    };
    pill.Child = new TextBlock { Text = "Etapa 2 de 3", FontSize = 10, FontWeight = FontWeights.Bold, Foreground = DropCutApi.Brush("#FBBF24") };
    DockPanel.SetDock(pill, Dock.Right);
    tDock.Children.Add(pill);

    var tStack = new StackPanel();
    tStack.Children.Add(new TextBlock {
      Text = "Entre com sua conta DropCut Studio",
      FontSize = 15,
      FontWeight = FontWeights.Bold,
      Foreground = DropCutApi.Brush("#F3F4F6")
    });
    tStack.Children.Add(new TextBlock {
      Text = "Use o mesmo e-mail da compra e sua senha (ou crie sua senha no 1º acesso).",
      FontSize = 11,
      Foreground = DropCutApi.Brush("#9CA3AF"),
      TextWrapping = TextWrapping.Wrap,
      Margin = new Thickness(0, 2, 0, 0)
    });
    tDock.Children.Add(tStack);
    topCard.Child = tDock;
    sp.Children.Add(topCard);

    var formBox = new Border {
      Background = DropCutApi.Brush("#16181D"),
      BorderBrush = DropCutApi.Brush("#272B35"),
      BorderThickness = new Thickness(1),
      CornerRadius = new CornerRadius(8),
      Padding = new Thickness(16),
      Margin = new Thickness(0, 0, 0, 10)
    };
    var fStack = new StackPanel();

    var tabGrid = new Grid { Margin = new Thickness(0, 0, 0, 12) };
    tabGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
    tabGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(8) });
    tabGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
    tabLoginBtn = DropCutApi.MakeDarkButton("Entrar com E-mail e Senha", 34, "#F59E0B");
    tabLoginBtn.Foreground = DropCutApi.Brush("#FBBF24");
    tabLoginBtn.Click += delegate { ShowLoginTab(false); };
    Grid.SetColumn(tabLoginBtn, 0);
    tabResetBtn = DropCutApi.MakeDarkButton("1º Acesso / Criar ou Trocar Senha", 34, "#272B35");
    tabResetBtn.Foreground = DropCutApi.Brush("#9CA3AF");
    tabResetBtn.Click += delegate { ShowLoginTab(true); };
    Grid.SetColumn(tabResetBtn, 2);
    tabGrid.Children.Add(tabLoginBtn);
    tabGrid.Children.Add(tabResetBtn);
    fStack.Children.Add(tabGrid);

    // Tab 1: Email + Password Login
    panelLoginTab = new StackPanel();
    panelLoginTab.Children.Add(new TextBlock { Text = "E-mail usado na compra:", FontSize = 11, FontWeight = FontWeights.SemiBold, Foreground = DropCutApi.Brush("#9CA3AF"), Margin = new Thickness(0, 0, 0, 4) });
    txtLoginEmail = DropCutApi.MakeDarkInput("Ex: cliente@gmail.com");
    txtLoginEmail.Margin = new Thickness(0, 0, 0, 10);
    panelLoginTab.Children.Add(txtLoginEmail);

    panelLoginTab.Children.Add(new TextBlock { Text = "Sua Senha:", FontSize = 11, FontWeight = FontWeights.SemiBold, Foreground = DropCutApi.Brush("#9CA3AF"), Margin = new Thickness(0, 0, 0, 4) });
    pwdLoginPass = DropCutApi.MakeDarkPasswordBox("Digite sua senha");
    pwdLoginPass.Margin = new Thickness(0, 0, 0, 12);
    panelLoginTab.Children.Add(pwdLoginPass);

    btnLoginSubmit = DropCutApi.MakeGradientButton("ENTRAR E AVANÇAR PARA BOAS-VINDAS →", 40);
    btnLoginSubmit.Click += OnLoginSubmitClick;
    panelLoginTab.Children.Add(btnLoginSubmit);
    fStack.Children.Add(panelLoginTab);

    // Tab 2: 1st Access / Password Reset via Email Code
    panelResetTab = new StackPanel { Visibility = Visibility.Collapsed };
    panelResetTab.Children.Add(new TextBlock { Text = "E-mail cadastrado na compra:", FontSize = 11, FontWeight = FontWeights.SemiBold, Foreground = DropCutApi.Brush("#9CA3AF"), Margin = new Thickness(0, 0, 0, 4) });
    var sendRow = new Grid { Margin = new Thickness(0, 0, 0, 10) };
    sendRow.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
    sendRow.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(8) });
    sendRow.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(125) });
    txtResetEmail = DropCutApi.MakeDarkInput("Ex: cliente@gmail.com");
    Grid.SetColumn(txtResetEmail, 0);
    btnSendCode = DropCutApi.MakeDarkButton("Enviar Código", 34, "#F59E0B");
    btnSendCode.Foreground = DropCutApi.Brush("#FBBF24");
    btnSendCode.Click += OnSendCodeClick;
    Grid.SetColumn(btnSendCode, 2);
    sendRow.Children.Add(txtResetEmail);
    sendRow.Children.Add(btnSendCode);
    panelResetTab.Children.Add(sendRow);

    var codePassGrid = new Grid { Margin = new Thickness(0, 0, 0, 12) };
    codePassGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
    codePassGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(8) });
    codePassGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
    var c1 = new StackPanel();
    c1.Children.Add(new TextBlock { Text = "Código de 6 dígitos:", FontSize = 11, FontWeight = FontWeights.SemiBold, Foreground = DropCutApi.Brush("#9CA3AF"), Margin = new Thickness(0, 0, 0, 4) });
    txtResetCode = DropCutApi.MakeDarkInput("Ex: 482910");
    c1.Children.Add(txtResetCode);
    Grid.SetColumn(c1, 0);
    var c2 = new StackPanel();
    c2.Children.Add(new TextBlock { Text = "Nova Senha (mín. 6):", FontSize = 11, FontWeight = FontWeights.SemiBold, Foreground = DropCutApi.Brush("#9CA3AF"), Margin = new Thickness(0, 0, 0, 4) });
    pwdResetNew = DropCutApi.MakeDarkPasswordBox("Crie sua senha");
    c2.Children.Add(pwdResetNew);
    Grid.SetColumn(c2, 2);
    codePassGrid.Children.Add(c1);
    codePassGrid.Children.Add(c2);
    panelResetTab.Children.Add(codePassGrid);

    btnResetSubmit = DropCutApi.MakeGradientButton("DEFINIR SENHA E ENTRAR →", 40);
    btnResetSubmit.Click += OnResetPasswordSubmitClick;
    panelResetTab.Children.Add(btnResetSubmit);
    fStack.Children.Add(panelResetTab);

    formBox.Child = fStack;
    sp.Children.Add(formBox);

    var secBanner = new Border {
      Background = new SolidColorBrush(Color.FromArgb(20, 245, 158, 11)),
      BorderBrush = new SolidColorBrush(Color.FromArgb(75, 245, 158, 11)),
      BorderThickness = new Thickness(1),
      CornerRadius = new CornerRadius(7),
      Padding = new Thickness(10),
      Margin = new Thickness(0, 0, 0, 8)
    };
    secBanner.Child = new TextBlock {
      Text = "Segurança de licença única (1 computador ativo): se sua conta for ativada em outro computador, este computador será desconectado automaticamente.",
      FontSize = 10.5,
      Foreground = DropCutApi.Brush("#FDE68A"),
      TextWrapping = TextWrapping.Wrap
    };
    sp.Children.Add(secBanner);

    txtLoginStatus = new TextBlock {
      Text = "",
      FontSize = 11.5,
      FontWeight = FontWeights.SemiBold,
      Foreground = DropCutApi.Brush("#9CA3AF"),
      TextWrapping = TextWrapping.Wrap,
      MinHeight = 20
    };
    sp.Children.Add(txtLoginStatus);

    panel.Child = sp;
    return panel;
  }

  private Border BuildPostInstallOnboardingView() {
    var panel = new Border {
      Background = DropCutApi.Brush("#111215"),
      BorderThickness = new Thickness(0),
      Padding = new Thickness(0)
    };

    var scroll = new ScrollViewer { VerticalScrollBarVisibility = ScrollBarVisibility.Auto };
    var sp = new StackPanel();

    // Active Account + Step 3 Banner
    var welcomeCard = new Border {
      CornerRadius = new CornerRadius(8),
      Padding = new Thickness(11, 9, 11, 9),
      BorderThickness = new Thickness(1),
      BorderBrush = new SolidColorBrush(Color.FromArgb(95, 16, 185, 129)),
      Background = new SolidColorBrush(Color.FromArgb(22, 16, 185, 129)),
      Margin = new Thickness(0, 0, 0, 9)
    };
    var wDock = new DockPanel();
    btnLogoutPost = DropCutApi.MakeDarkButton("Deslogar / Trocar Conta", 28, "#333846");
    btnLogoutPost.Width = 148;
    btnLogoutPost.Click += OnLogoutClick;
    DockPanel.SetDock(btnLogoutPost, Dock.Right);
    wDock.Children.Add(btnLogoutPost);

    var wStack = new StackPanel { Margin = new Thickness(0, 0, 10, 0) };
    wStack.Children.Add(new TextBlock {
      Text = "Etapa 3 de 3 • Boas-vindas & Instalar no Premiere",
      FontSize = 13.5,
      FontWeight = FontWeights.Bold,
      Foreground = DropCutApi.Brush("#34D399")
    });
    txtActiveSummary = new TextBlock {
      Text = "Conta conectada automaticamente.",
      FontSize = 10.5,
      Foreground = DropCutApi.Brush("#D1D5DB"),
      TextWrapping = TextWrapping.Wrap,
      Margin = new Thickness(0, 2, 0, 0)
    };
    wStack.Children.Add(txtActiveSummary);
    wDock.Children.Add(wStack);
    welcomeCard.Child = wDock;
    sp.Children.Add(welcomeCard);

    // Visual Guide Card with Real Panel Preview Image
    var guideCard = new Border {
      Background = DropCutApi.Brush("#16181D"),
      BorderBrush = DropCutApi.Brush("#272B35"),
      BorderThickness = new Thickness(1),
      CornerRadius = new CornerRadius(8),
      Padding = new Thickness(10),
      Margin = new Thickness(0, 0, 0, 9)
    };
    var gGrid = new Grid();
    gGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(195) });
    gGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(12) });
    gGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });

    var prevFrame = new Border {
      CornerRadius = new CornerRadius(6),
      BorderBrush = DropCutApi.Brush("#333846"),
      BorderThickness = new Thickness(1),
      Background = DropCutApi.Brush("#0D0E12"),
      ClipToBounds = true,
      Height = 128
    };
    var prevBmp = DropCutApi.LoadResourceBitmap("DropCutPreview.png");
    if (prevBmp != null) {
      prevFrame.Child = new Image { Source = prevBmp, Stretch = Stretch.UniformToFill };
    }
    Grid.SetColumn(prevFrame, 0);
    gGrid.Children.Add(prevFrame);

    var gSteps = new StackPanel { VerticalAlignment = VerticalAlignment.Center };
    gSteps.Children.Add(new TextBlock { Text = "Como usar o DropCut no Premiere:", FontSize = 11.5, FontWeight = FontWeights.Bold, Foreground = DropCutApi.Brush("#FBBF24"), Margin = new Thickness(0, 0, 0, 5) });
    gSteps.Children.Add(new TextBlock { Text = "1. Auto Edit IA: selecione takes na timeline; a IA corta tremidas e alinha no BPM.", FontSize = 10.5, Foreground = DropCutApi.Brush("#D1D5DB"), TextWrapping = TextWrapping.Wrap, Margin = new Thickness(0, 0, 0, 4) });
    gSteps.Children.Add(new TextBlock { Text = "2. Multicam (até 50 câmeras): sincroniza áudio da mesa e câmeras sem erro.", FontSize = 10.5, Foreground = DropCutApi.Brush("#D1D5DB"), TextWrapping = TextWrapping.Wrap, Margin = new Thickness(0, 0, 0, 4) });
    gSteps.Children.Add(new TextBlock { Text = "3. Stems IA, Overlays & LUTs: efeitos offline em 1 clique.", FontSize = 10.5, Foreground = DropCutApi.Brush("#D1D5DB"), TextWrapping = TextWrapping.Wrap, Margin = new Thickness(0, 0, 0, 4) });
    gSteps.Children.Add(new TextBlock { Text = "4. Login já salvo: clicando abaixo, o Premiere já abre logado!", FontSize = 10.5, Foreground = DropCutApi.Brush("#A7F3D0"), TextWrapping = TextWrapping.Wrap });
    Grid.SetColumn(gSteps, 2);
    gGrid.Children.Add(gSteps);
    guideCard.Child = gGrid;
    sp.Children.Add(guideCard);

    // Optional Offline Packs Card
    var block1 = new Border {
      Background = DropCutApi.Brush("#16181D"),
      BorderBrush = DropCutApi.Brush("#272B35"),
      BorderThickness = new Thickness(1),
      CornerRadius = new CornerRadius(8),
      Padding = new Thickness(10),
      Margin = new Thickness(0, 0, 0, 9)
    };
    var b1Stack = new StackPanel();
    b1Stack.Children.Add(new TextBlock {
      Text = "PACKS OFFLINE & PASTAS (OPCIONAL — PODE CONFIGURAR DEPOIS)",
      FontSize = 10,
      FontWeight = FontWeights.Bold,
      Foreground = DropCutApi.Brush("#9CA3AF"),
      Margin = new Thickness(0, 0, 0, 5)
    });

    chkSfxOffline = new CheckBox {
      IsChecked = true,
      Foreground = DropCutApi.Brush("#F3F4F6"),
      FontSize = 11,
      Margin = new Thickness(0, 1, 0, 4),
      Content = "Instalar Pack de SFX Offline (Impactos, Risers, Fogos, CO2)"
    };
    chkOvOffline = new CheckBox {
      IsChecked = false,
      Foreground = DropCutApi.Brush("#F3F4F6"),
      FontSize = 11,
      Margin = new Thickness(0, 0, 0, 6),
      Content = "Gerar Overlays 1080p Offline locais (8 efeitos, ~15s)"
    };
    b1Stack.Children.Add(chkSfxOffline);
    b1Stack.Children.Add(chkOvOffline);

    var pGrid = new Grid();
    pGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
    pGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(8) });
    pGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
    var pc1 = new StackPanel();
    pc1.Children.Add(new TextBlock { Text = "Pasta SFX (opcional):", FontSize = 10, Foreground = DropCutApi.Brush("#9CA3AF"), Margin = new Thickness(0, 0, 0, 2) });
    txtCustomSfxDir = DropCutApi.MakeDarkInput("Ex: C:\\\\Meus_Efeitos\\\\SFX");
    pc1.Children.Add(BuildFolderPickerRow(txtCustomSfxDir));
    Grid.SetColumn(pc1, 0);
    var pc2 = new StackPanel();
    pc2.Children.Add(new TextBlock { Text = "Pasta Overlays (opcional):", FontSize = 10, Foreground = DropCutApi.Brush("#9CA3AF"), Margin = new Thickness(0, 0, 0, 2) });
    txtCustomOvDir = DropCutApi.MakeDarkInput("Ex: C:\\\\Meus_Efeitos\\\\Overlays");
    pc2.Children.Add(BuildFolderPickerRow(txtCustomOvDir));
    Grid.SetColumn(pc2, 2);
    pGrid.Children.Add(pc1);
    pGrid.Children.Add(pc2);
    b1Stack.Children.Add(pGrid);
    block1.Child = b1Stack;
    sp.Children.Add(block1);

    txtPostStatus = new TextBlock {
      Text = "Clique abaixo para instalar o DropCut oficialmente no Adobe Premiere Pro.",
      FontSize = 11,
      Foreground = DropCutApi.Brush("#FBBF24"),
      TextWrapping = TextWrapping.Wrap,
      Margin = new Thickness(0, 0, 0, 6)
    };
    sp.Children.Add(txtPostStatus);

    btnApplyAndInstallPremiere = DropCutApi.MakeGradientButton("INSTALAR DROPCUT NO PREMIERE PRO →", 42);
    btnApplyAndInstallPremiere.Click += OnInstallPremiereClick;
    sp.Children.Add(btnApplyAndInstallPremiere);

    var rowBtns = new Grid { Margin = new Thickness(0, 7, 0, 0) };
    rowBtns.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
    rowBtns.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(8) });
    rowBtns.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(105) });

    var btnUninstPost = DropCutApi.MakeDarkButton("Desinstalar DropCut deste computador", 31, "#4B2228");
    btnUninstPost.Foreground = DropCutApi.Brush("#FCA5A5");
    btnUninstPost.Click += delegate {
      if (System.Windows.MessageBox.Show("Deseja desinstalar completamente o DropCut Studio?", "Desinstalar DropCut", MessageBoxButton.YesNo, MessageBoxImage.Question) == MessageBoxResult.Yes) {
        DropCutApi.RunFullUninstall();
        System.Windows.MessageBox.Show("DropCut desinstalado com sucesso!", "DropCut - Desinstalado", MessageBoxButton.OK, MessageBoxImage.Information);
        this.Close();
      }
    };
    Grid.SetColumn(btnUninstPost, 0);

    var btnCloseFinal = DropCutApi.MakeDarkButton("Fechar", 31, "#333846");
    btnCloseFinal.Click += delegate { this.Close(); };
    Grid.SetColumn(btnCloseFinal, 2);

    rowBtns.Children.Add(btnUninstPost);
    rowBtns.Children.Add(btnCloseFinal);
    sp.Children.Add(rowBtns);

    // Hidden compatibility placeholder for legacy feedback field
    txtFeedbackMsg = new TextBox { Visibility = Visibility.Collapsed };
    btnSendFeedback = new Button { Visibility = Visibility.Collapsed };

    scroll.Content = sp;
    panel.Child = scroll;
    return panel;
  }

  private Grid BuildFolderPickerRow(TextBox targetBox) {
    var g = new Grid();
    g.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
    g.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(4) });
    g.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(68) });
    Grid.SetColumn(targetBox, 0);
    var btnBrowse = DropCutApi.MakeDarkButton("Pasta...", 34, "#333846");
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
      Background = new SolidColorBrush(Color.FromArgb(220, 11, 12, 14)),
      CornerRadius = new CornerRadius(13)
    };
    var card = new Border {
      Width = 460,
      VerticalAlignment = VerticalAlignment.Center,
      HorizontalAlignment = HorizontalAlignment.Center,
      Background = DropCutApi.Brush("#16181D"),
      BorderBrush = DropCutApi.Brush("#10B981"),
      BorderThickness = new Thickness(1.2),
      CornerRadius = new CornerRadius(10),
      Padding = new Thickness(22)
    };
    var sp = new StackPanel();
    modalTitle = new TextBlock { FontSize = 16, FontWeight = FontWeights.Bold, Foreground = DropCutApi.Brush("#34D399"), Margin = new Thickness(0, 0, 0, 8) };
    modalBody = new TextBlock { FontSize = 12, Foreground = DropCutApi.Brush("#D1D5DB"), TextWrapping = TextWrapping.Wrap, Margin = new Thickness(0, 0, 0, 16) };

    btnModalOpenPremiere = DropCutApi.MakeGradientButton("Abrir Adobe Premiere Pro →", 38);
    btnModalOpenPremiere.Click += delegate {
      try { DropCutApi.PostJson("/api/v1/beta/open-premiere", "{}", 4000); } catch {}
      backdrop.Visibility = Visibility.Collapsed;
      this.Close();
    };
    sp.Children.Add(modalTitle);
    sp.Children.Add(modalBody);
    sp.Children.Add(btnModalOpenPremiere);

    btnModalClose = DropCutApi.MakeDarkButton("Fechar", 34, "#333846");
    btnModalClose.Margin = new Thickness(0, 8, 0, 0);
    btnModalClose.Click += delegate {
      backdrop.Visibility = Visibility.Collapsed;
    };
    sp.Children.Add(btnModalClose);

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

  public static void InstallEngineCoreOnly(Action<double, string> reportProgress) {
    string dest = System.IO.Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "DropCut");
    string startup = Environment.GetFolderPath(Environment.SpecialFolder.Startup);
    string tempZip = System.IO.Path.Combine(System.IO.Path.GetTempPath(), "dropcut_beta_payload_" + Guid.NewGuid().ToString("N") + ".zip");

    try {
      if (reportProgress != null) reportProgress(12, "Preparando instalacao em %LOCALAPPDATA%\\\\DropCut...");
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

      if (reportProgress != null) reportProgress(40, "Extraindo DropCut Engine AI, FFmpeg e modelos neurais...");
      using (ZipArchive archive = ZipFile.OpenRead(tempZip)) {
        foreach (ZipArchiveEntry entry in archive.Entries) {
          if (string.IsNullOrEmpty(entry.Name)) continue;
          string outPath = System.IO.Path.GetFullPath(System.IO.Path.Combine(dest, entry.FullName));
          if (!outPath.StartsWith(System.IO.Path.GetFullPath(dest), StringComparison.OrdinalIgnoreCase)) continue;
          Directory.CreateDirectory(System.IO.Path.GetDirectoryName(outPath));
          entry.ExtractToFile(outPath, true);
        }
      }

      string ffmpegCheck = System.IO.Path.Combine(dest, "engine", "node_modules", "ffmpeg-static", "ffmpeg.exe");
      if (!File.Exists(ffmpegCheck) || new FileInfo(ffmpegCheck).Length < 1000000) {
        throw new Exception("O arquivo ffmpeg.exe nao foi extraido ou foi removido pelo antivirus/Windows Defender. Libere a pasta %LOCALAPPDATA%\\\\DropCut e instale novamente.");
      }

      if (reportProgress != null) reportProgress(72, "Criando atalho DropCut Studio e registro do Windows...");
      string vbsSrc = System.IO.Path.Combine(dest, "DropCut-Engine-Silent.vbs");
      string vbsStartup = System.IO.Path.Combine(startup, "DropCutEngine.vbs");
      if (File.Exists(vbsSrc)) {
        File.Copy(vbsSrc, vbsStartup, true);
      }
      string loginExe = System.IO.Path.Combine(dest, "DropCut-Login.exe");
      CreateShortcuts(loginExe);
      try {
        try { Registry.CurrentUser.DeleteSubKeyTree(@"Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\DropCutBeta", false); } catch {}
        using (var uk = Registry.CurrentUser.CreateSubKey(@"Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\DropCutStudio")) {
          if (uk != null) {
            uk.SetValue("DisplayName", "DropCut Studio v1.3 by @rogerhenriqueofficial");
            uk.SetValue("DisplayVersion", "1.3.0");
            uk.SetValue("Publisher", "@rogerhenriqueofficial");
            uk.SetValue("DisplayIcon", loginExe + ",0");
            uk.SetValue("UninstallString", "\\"" + loginExe + "\\" --uninstall");
            uk.SetValue("NoModify", 1, RegistryValueKind.DWord);
            uk.SetValue("NoRepair", 1, RegistryValueKind.DWord);
          }
        }
      } catch {}

      if (reportProgress != null) reportProgress(90, "Iniciando DropCut Engine (127.0.0.1:48720)...");
      DropCutApi.EnsureEngineRunning();
      bool engineOk = DropCutApi.WaitForEngine(6000);
      if (!engineOk) {
        throw new Exception("O motor local demorou para responder. Verifique se algo bloqueou o node.exe.");
      }
    } finally {
      try { if (File.Exists(tempZip)) File.Delete(tempZip); } catch {}
    }
  }

  public static void InstallPayloadCore(Action<double, string> reportProgress) {
    InstallEngineCoreOnly(reportProgress);
    string dest = System.IO.Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "DropCut");
    string ccxPath = System.IO.Path.Combine(dest, "DropCut-Premiere.ccx");
    string pluginErr = InstallPremierePluginSilently(ccxPath);
    if (!string.IsNullOrEmpty(pluginErr)) {
      throw new Exception("Falha ao registrar plugin no Premiere: " + pluginErr);
    }
  }

  private void RunInstallation() {
    try {
      InstallEngineCoreOnly(SetProgress);
      SetProgress(100, "Motor preparado! Avancando para Login...");
      string stJson = "";
      try { stJson = DropCutApi.Get("/api/v1/beta/status"); } catch {}
      bool alreadyAuth = DropCutApi.ReadBool(stJson, "authenticated") && !DropCutApi.ReadBool(stJson, "expired") && !DropCutApi.ReadBool(stJson, "kicked");

      this.Dispatcher.BeginInvoke((Action)delegate {
        viewIntro.Visibility = Visibility.Collapsed;
        if (alreadyAuth) {
          viewLogin.Visibility = Visibility.Collapsed;
          viewPost.Visibility = Visibility.Visible;
          RefreshPostInstallState();
        } else {
          viewLogin.Visibility = Visibility.Visible;
          viewPost.Visibility = Visibility.Collapsed;
        }
      });
    } catch (Exception ex) {
      this.Dispatcher.BeginInvoke((Action)delegate {
        btnInstall.IsEnabled = true;
        txtProgressLabel.Foreground = DropCutApi.Brush("#F87171");
        txtProgressLabel.Text = "Erro na instalacao: " + ex.Message;
        modalTitle.Foreground = DropCutApi.Brush("#F87171");
        modalTitle.Text = "❌ Erro durante a instalacao";
        modalBody.Text = "Detalhes do erro:\\n" + ex.Message + "\\n\\nTente fechar o Adobe Premiere Pro e executar novamente.";
        btnModalOpenPremiere.Visibility = Visibility.Collapsed;
        modalOverlay.Visibility = Visibility.Visible;
      });
    }
  }

  private static string InstallPremierePluginSilently(string ccxPath) {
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

  private static void CreateShortcuts(string targetExe) {
    if (!File.Exists(targetExe)) return;
    try {
      string desktopDir = Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory);
      string programsDir = Environment.GetFolderPath(Environment.SpecialFolder.Programs);
      try { File.Delete(System.IO.Path.Combine(desktopDir, "DropCut Beta.lnk")); } catch {}
      try { File.Delete(System.IO.Path.Combine(programsDir, "DropCut Beta.lnk")); } catch {}
      string desktopLnk = System.IO.Path.Combine(desktopDir, "DropCut Studio.lnk");
      string startLnk = System.IO.Path.Combine(programsDir, "DropCut Studio.lnk");
      string scVbs = System.IO.Path.Combine(System.IO.Path.GetTempPath(), "dropcut_sc_" + Guid.NewGuid().ToString("N") + ".vbs");
      string script =
        "Set sh = CreateObject(\\"WScript.Shell\\")\\r\\n" +
        "Sub MakeLnk(p)\\r\\n" +
        "  Set s = sh.CreateShortcut(p)\\r\\n" +
        "  s.TargetPath = \\"" + targetExe + "\\"\\r\\n" +
        "  s.WorkingDirectory = \\"" + System.IO.Path.GetDirectoryName(targetExe) + "\\"\\r\\n" +
        "  s.IconLocation = \\"" + targetExe + ",0\\"\\r\\n" +
        "  s.Description = \\"DropCut Studio v1.2 by @rogerhenriqueofficial\\"\\r\\n" +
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
      viewLogin.Visibility = Visibility.Visible;
      viewPost.Visibility = Visibility.Collapsed;
      txtLoginStatus.Foreground = DropCutApi.Brush("#F87171");
      txtLoginStatus.Text = "Motor local iniciando... Tente clicar em Entrar novamente.";
      return;
    }

    bool auth = DropCutApi.ReadBool(stJson, "authenticated");
    bool expired = DropCutApi.ReadBool(stJson, "expired");
    bool kicked = DropCutApi.ReadBool(stJson, "kicked");
    bool owner = DropCutApi.ReadBool(stJson, "owner");
    string email = DropCutApi.ReadString(stJson, "email");
    string label = DropCutApi.ReadString(stJson, "testerLabel");
    if (string.IsNullOrEmpty(label)) label = DropCutApi.ReadString(stJson, "testerName");
    double lifetimeNum = DropCutApi.ReadDouble(stJson, "lifetimeNumber");
    string device = DropCutApi.ReadString(stJson, "deviceName");
    string err = DropCutApi.ReadString(stJson, "error");

    if (auth && !expired && !kicked) {
      viewIntro.Visibility = Visibility.Collapsed;
      viewLogin.Visibility = Visibility.Collapsed;
      viewPost.Visibility = Visibility.Visible;
      string planTag = owner
        ? "Criador"
        : (lifetimeNum > 0 ? "Vitalício #" + ((int)lifetimeNum).ToString("000") + "/300" : "Conta Ativa");
      txtActiveSummary.Text =
        "E-mail: " + (string.IsNullOrEmpty(email) ? label : email) +
        "  •  Plano: " + planTag +
        (string.IsNullOrEmpty(device) ? "" : "  •  PC: " + device);
      txtPostStatus.Foreground = DropCutApi.Brush("#34D399");
      txtPostStatus.Text = "Login confirmado! Agora clique abaixo para instalar o DropCut no Adobe Premiere Pro.";
    } else {
      viewIntro.Visibility = Visibility.Collapsed;
      viewLogin.Visibility = Visibility.Visible;
      viewPost.Visibility = Visibility.Collapsed;
      if ((kicked || expired) && !string.IsNullOrEmpty(err)) {
        txtLoginStatus.Foreground = DropCutApi.Brush("#F87171");
        txtLoginStatus.Text = err;
      } else {
        txtLoginStatus.Foreground = DropCutApi.Brush("#9CA3AF");
        txtLoginStatus.Text = "Entre com o e-mail da compra e senha para liberar a instalação.";
      }
    }
  }

  private void OnLoginSubmitClick(object sender, RoutedEventArgs e) {
    string email = txtLoginEmail.Text.Trim();
    string pass = pwdLoginPass.Password;
    if (string.IsNullOrEmpty(email)) {
      txtLoginStatus.Foreground = DropCutApi.Brush("#F87171");
      txtLoginStatus.Text = "Digite o e-mail usado na compra.";
      return;
    }
    if (string.IsNullOrEmpty(pass) && email.Contains("@")) {
      txtLoginStatus.Foreground = DropCutApi.Brush("#F87171");
      txtLoginStatus.Text = "Digite sua senha (ou use a aba 1º Acesso / Criar Senha).";
      return;
    }

    btnLoginSubmit.IsEnabled = false;
    txtLoginStatus.Foreground = DropCutApi.Brush("#7DD3FC");
    txtLoginStatus.Text = "Autenticando conta e vinculando este computador...";

    var t = new Thread(delegate() {
      string stResp = "";
      string errMsg = "";
      try {
        DropCutApi.EnsureEngineRunning();
        string body = "{\\"email\\":\\"" + DropCutApi.EscapeJson(email) + "\\",\\"password\\":\\"" + DropCutApi.EscapeJson(pass) + "\\"}";
        stResp = DropCutApi.PostJson("/api/v1/beta/activate", body, 20000);
      } catch (Exception ex) {
        errMsg = ex.Message;
      }

      this.Dispatcher.BeginInvoke((Action)delegate {
        btnLoginSubmit.IsEnabled = true;
        if (!string.IsNullOrEmpty(errMsg)) {
          txtLoginStatus.Foreground = DropCutApi.Brush("#F87171");
          txtLoginStatus.Text = "Erro de conexão: " + errMsg;
          return;
        }
        if (!DropCutApi.ReadBool(stResp, "authenticated")) {
          txtLoginStatus.Foreground = DropCutApi.Brush("#F87171");
          string apiErr = DropCutApi.ReadString(stResp, "error");
          txtLoginStatus.Text = string.IsNullOrEmpty(apiErr) ? "E-mail ou senha incorretos." : apiErr;
          return;
        }
        ApplyState(stResp, "");
      });
    });
    t.IsBackground = true;
    t.Start();
  }

  private void OnSendCodeClick(object sender, RoutedEventArgs e) {
    string email = txtResetEmail.Text.Trim();
    if (string.IsNullOrEmpty(email) || !email.Contains("@")) {
      txtLoginStatus.Foreground = DropCutApi.Brush("#F87171");
      txtLoginStatus.Text = "Digite um e-mail válido para enviar o código.";
      return;
    }
    btnSendCode.IsEnabled = false;
    txtLoginStatus.Foreground = DropCutApi.Brush("#7DD3FC");
    txtLoginStatus.Text = "Enviando código de 6 dígitos para " + email + "...";
    var t = new Thread(delegate() {
      string resp = "";
      string err = "";
      try {
        DropCutApi.EnsureEngineRunning();
        resp = DropCutApi.PostJson("/api/v1/beta/request-code", "{\\"email\\":\\"" + DropCutApi.EscapeJson(email) + "\\"}", 20000);
      } catch (Exception ex) { err = ex.Message; }
      this.Dispatcher.BeginInvoke((Action)delegate {
        btnSendCode.IsEnabled = true;
        if (!string.IsNullOrEmpty(err) || !DropCutApi.ReadBool(resp, "ok")) {
          txtLoginStatus.Foreground = DropCutApi.Brush("#F87171");
          string apiErr = DropCutApi.ReadString(resp, "error");
          txtLoginStatus.Text = !string.IsNullOrEmpty(apiErr) ? apiErr : (!string.IsNullOrEmpty(err) ? err : "E-mail não encontrado.");
        } else {
          txtLoginStatus.Foreground = DropCutApi.Brush("#34D399");
          string msg = DropCutApi.ReadString(resp, "message");
          txtLoginStatus.Text = string.IsNullOrEmpty(msg) ? "Código enviado! Verifique seu e-mail." : msg;
        }
      });
    });
    t.IsBackground = true;
    t.Start();
  }

  private void OnResetPasswordSubmitClick(object sender, RoutedEventArgs e) {
    string email = txtResetEmail.Text.Trim();
    string code = txtResetCode.Text.Trim();
    string newPass = pwdResetNew.Password;
    if (string.IsNullOrEmpty(email) || string.IsNullOrEmpty(code) || newPass.Length < 6) {
      txtLoginStatus.Foreground = DropCutApi.Brush("#F87171");
      txtLoginStatus.Text = "Preencha e-mail, código de 6 dígitos e nova senha (mínimo 6 caracteres).";
      return;
    }
    btnResetSubmit.IsEnabled = false;
    txtLoginStatus.Foreground = DropCutApi.Brush("#7DD3FC");
    txtLoginStatus.Text = "Salvando senha e conectando este computador...";
    var t = new Thread(delegate() {
      string stResp = "";
      string err = "";
      try {
        DropCutApi.EnsureEngineRunning();
        string rBody = "{\\"email\\":\\"" + DropCutApi.EscapeJson(email) + "\\",\\"code\\":\\"" + DropCutApi.EscapeJson(code) + "\\",\\"newPassword\\":\\"" + DropCutApi.EscapeJson(newPass) + "\\"}";
        string r1 = DropCutApi.PostJson("/api/v1/beta/reset-password", rBody, 20000);
        if (!DropCutApi.ReadBool(r1, "ok")) {
          err = DropCutApi.ReadString(r1, "error");
          if (string.IsNullOrEmpty(err)) err = "Código inválido ou expirado.";
        } else {
          string aBody = "{\\"email\\":\\"" + DropCutApi.EscapeJson(email) + "\\",\\"password\\":\\"" + DropCutApi.EscapeJson(newPass) + "\\"}";
          stResp = DropCutApi.PostJson("/api/v1/beta/activate", aBody, 20000);
        }
      } catch (Exception ex) { err = ex.Message; }
      this.Dispatcher.BeginInvoke((Action)delegate {
        btnResetSubmit.IsEnabled = true;
        if (!string.IsNullOrEmpty(err)) {
          txtLoginStatus.Foreground = DropCutApi.Brush("#F87171");
          txtLoginStatus.Text = err;
          return;
        }
        if (DropCutApi.ReadBool(stResp, "authenticated")) {
          ApplyState(stResp, "");
        } else {
          txtLoginStatus.Foreground = DropCutApi.Brush("#34D399");
          txtLoginStatus.Text = "Senha salva! Agora clique na aba Entrar.";
          ShowLoginTab(false);
          txtLoginEmail.Text = email;
        }
      });
    });
    t.IsBackground = true;
    t.Start();
  }

  private void OnLogoutClick(object sender, RoutedEventArgs e) {
    btnLogoutPost.IsEnabled = false;
    var t = new Thread(delegate() {
      try { DropCutApi.PostJson("/api/v1/beta/logout", "{}", 10000); } catch {}
      this.Dispatcher.BeginInvoke((Action)delegate {
        btnLogoutPost.IsEnabled = true;
        viewPost.Visibility = Visibility.Collapsed;
        viewLogin.Visibility = Visibility.Visible;
        txtLoginStatus.Foreground = DropCutApi.Brush("#34D399");
        txtLoginStatus.Text = "Você saiu da conta neste computador.";
      });
    });
    t.IsBackground = true;
    t.Start();
  }

  private void OnInstallPremiereClick(object sender, RoutedEventArgs e) {
    bool doSfx = chkSfxOffline.IsChecked == true;
    bool doOv = chkOvOffline.IsChecked == true;
    string sfxDir = txtCustomSfxDir.Text.Trim();
    string ovDir = txtCustomOvDir.Text.Trim();

    btnApplyAndInstallPremiere.IsEnabled = false;
    txtPostStatus.Foreground = DropCutApi.Brush("#7DD3FC");
    txtPostStatus.Text = doOv
      ? "Preparando SFX + Overlays 1080p e instalando DropCut no Adobe Premiere Pro..."
      : "Instalando extensão UXP oficial do DropCut no Adobe Premiere Pro...";

    var t = new Thread(delegate() {
      string errMsg = "";
      try {
        DropCutApi.EnsureEngineRunning();
        string prefBody = "{\\"customSfxDir\\":\\"" + DropCutApi.EscapeJson(sfxDir) + "\\",\\"customOverlayDir\\":\\"" + DropCutApi.EscapeJson(ovDir) + "\\"}";
        DropCutApi.PostJson("/api/v1/beta/library-prefs", prefBody, 15000);

        if (doSfx || doOv) {
          string packBody = "{\\"prepareSfx\\":" + (doSfx ? "true" : "false") + ",\\"prepareOverlays\\":" + (doOv ? "true" : "false") + "}";
          DropCutApi.PostJson("/api/v1/beta/prepare-packs", packBody, 120000);
        }

        string dest = System.IO.Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "DropCut");
        string ccxPath = System.IO.Path.Combine(dest, "DropCut-Premiere.ccx");
        string pluginErr = InstallPremierePluginSilently(ccxPath);
        if (!string.IsNullOrEmpty(pluginErr)) {
          errMsg = pluginErr;
        }
      } catch (Exception ex) {
        errMsg = ex.Message;
      }

      this.Dispatcher.BeginInvoke((Action)delegate {
        btnApplyAndInstallPremiere.IsEnabled = true;
        if (!string.IsNullOrEmpty(errMsg)) {
          txtPostStatus.Foreground = DropCutApi.Brush("#F87171");
          txtPostStatus.Text = "Erro ao instalar no Premiere: " + errMsg;
          modalTitle.Foreground = DropCutApi.Brush("#F87171");
          modalTitle.Text = "❌ Erro ao instalar no Premiere";
          modalBody.Text = errMsg + "\\n\\nFeche o Adobe Premiere Pro se estiver aberto e tente novamente.";
          btnModalOpenPremiere.Visibility = Visibility.Collapsed;
          modalOverlay.Visibility = Visibility.Visible;
          return;
        }
        txtPostStatus.Foreground = DropCutApi.Brush("#34D399");
        txtPostStatus.Text = "✅ Plugin instalado com sucesso! Abra o Adobe Premiere Pro.";
        modalTitle.Foreground = DropCutApi.Brush("#34D399");
        modalTitle.Text = "✅ Plugin instalado com sucesso!";
        modalBody.Text =
          "O DropCut Studio v1.3 foi instalado no Adobe Premiere Pro e sua conta já está logada automaticamente!\\n\\n" +
          "Para usar: feche esta janela e abra no Premiere em Janela > Extensões > DropCut.";
        btnModalOpenPremiere.Visibility = Visibility.Visible;
        modalOverlay.Visibility = Visibility.Visible;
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
      if (System.Windows.MessageBox.Show("Deseja desinstalar completamente o DropCut Studio (motor, atalhos e plugin do Adobe Premiere Pro)?", "Desinstalar DropCut Studio", MessageBoxButton.YesNo, MessageBoxImage.Question) == MessageBoxResult.Yes) {
        DropCutApi.RunFullUninstall();
        System.Windows.MessageBox.Show("DropCut Studio desinstalado com sucesso!", "DropCut - Desinstalado", MessageBoxButton.OK, MessageBoxImage.Information);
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
    `/resource:${HERO_JPG},DropCutCreatorHero.jpg`,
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

console.log("[4/5] Compilando DropCut-Setup-Win64.exe (WPF Moderno + Icone + Previa + Tela 2)...");
const INSTALLER_CS = path.join(STAGING, "Installer.cs");
fs.writeFileSync(
  INSTALLER_CS,
  SHARED_WPF_CS + `
class DropCutInstallerProgram {
  [STAThread]
  static void Main(string[] args) {
    if (args != null && args.Length > 0 && (args[0].Equals("--silent-update", StringComparison.OrdinalIgnoreCase) || args[0].Equals("--silent-quiet", StringComparison.OrdinalIgnoreCase))) {
      bool quiet = args[0].Equals("--silent-quiet", StringComparison.OrdinalIgnoreCase);
      try {
        System.Threading.Thread.Sleep(900);
        DropCutStudioWindow.InstallPayloadCore(delegate {});
        if (!quiet) {
          System.Windows.MessageBox.Show(
            "DropCut Studio v1.3 atualizado com sucesso (sem precisar desinstalar)!\\n\\nSua conta e pastas foram preservadas. Feche/reabra o painel DropCut no Adobe Premiere Pro para usar a nova versão.",
            "DropCut Studio v1.3 — Atualização Concluída",
            System.Windows.MessageBoxButton.OK,
            System.Windows.MessageBoxImage.Information
          );
        }
      } catch (Exception ex) {
        if (!quiet) {
          System.Windows.MessageBox.Show(
            "Erro ao aplicar atualização automática: " + ex.Message + "\\n\\nFeche o Premiere e execute o instalador normalmente.",
            "DropCut Studio v1.3 — Atualização",
            System.Windows.MessageBoxButton.OK,
            System.Windows.MessageBoxImage.Warning
          );
        }
      }
      return;
    }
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
    `/resource:${HERO_JPG},DropCutCreatorHero.jpg`,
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
