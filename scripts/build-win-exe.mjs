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
    this.Title = "DropCut Studio v1.2 by @rogerhenriqueofficial";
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
      Text = "DropCut_Studio_v1.2_Setup",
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
      Text = "DropCut Studio v1.2",
      FontSize = 19,
      FontWeight = FontWeights.ExtraBold,
      Foreground = DropCutApi.Brush("#F3F4F6")
    });
    brandStack.Children.Add(new TextBlock {
      Text = "Instalação automática direta no Adobe Premiere Pro",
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
      Text = "Preparando extensão UXP & motor local (1 clique)...",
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

    btnInstall = DropCutApi.MakeGradientButton("INSTALAR DROPCUT v1.2 AGORA →", 44);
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

  private Border BuildPostInstallOnboardingView() {
    var panel = new Border {
      Background = DropCutApi.Brush("#111215"),
      BorderThickness = new Thickness(0),
      Padding = new Thickness(0)
    };

    var scroll = new ScrollViewer { VerticalScrollBarVisibility = ScrollBarVisibility.Auto };
    var sp = new StackPanel();

    // Welcome Banner matching Screen 2
    var welcomeCard = new Border {
      CornerRadius = new CornerRadius(8),
      Padding = new Thickness(12, 10, 12, 10),
      BorderThickness = new Thickness(1),
      BorderBrush = new SolidColorBrush(Color.FromArgb(95, 245, 158, 11)),
      Background = DropCutApi.Brush("#16181D"),
      Margin = new Thickness(0, 0, 0, 10)
    };
    var wDock = new DockPanel();
    var stepPill = new Border {
      Background = new SolidColorBrush(Color.FromArgb(30, 245, 158, 11)),
      BorderBrush = new SolidColorBrush(Color.FromArgb(90, 245, 158, 11)),
      BorderThickness = new Thickness(1),
      CornerRadius = new CornerRadius(6),
      Padding = new Thickness(9, 3, 9, 3),
      VerticalAlignment = VerticalAlignment.Center
    };
    stepPill.Child = new TextBlock { Text = "Etapa 2 de 2", FontSize = 10, FontWeight = FontWeights.Bold, Foreground = DropCutApi.Brush("#FBBF24") };
    DockPanel.SetDock(stepPill, Dock.Right);
    wDock.Children.Add(stepPill);

    var wStack = new StackPanel();
    wStack.Children.Add(new TextBlock {
      Text = "Bem-vindo ao DropCut Studio v1.2!",
      FontSize = 14,
      FontWeight = FontWeights.Bold,
      Foreground = DropCutApi.Brush("#F3F4F6")
    });
    wStack.Children.Add(new TextBlock {
      Text = "Configure sua biblioteca offline e ative seu acesso (ou pule para configurar dentro do Premiere).",
      FontSize = 10.5,
      Foreground = DropCutApi.Brush("#9CA3AF"),
      TextWrapping = TextWrapping.Wrap,
      Margin = new Thickness(0, 2, 0, 0)
    });
    wDock.Children.Add(wStack);
    welcomeCard.Child = wDock;
    sp.Children.Add(welcomeCard);

    // Block 1 Card: Offline Packs & Custom Folders
    var block1 = new Border {
      Background = DropCutApi.Brush("#16181D"),
      BorderBrush = DropCutApi.Brush("#272B35"),
      BorderThickness = new Thickness(1),
      CornerRadius = new CornerRadius(9),
      Padding = new Thickness(12),
      Margin = new Thickness(0, 0, 0, 10)
    };
    var b1Stack = new StackPanel();
    b1Stack.Children.Add(new TextBlock {
      Text = "BLOCO 1 — BIBLIOTECA & PACKS OFFLINE (OPCIONAL)",
      FontSize = 10.5,
      FontWeight = FontWeights.Bold,
      Foreground = DropCutApi.Brush("#F3F4F6"),
      Margin = new Thickness(0, 0, 0, 7)
    });

    chkSfxOffline = new CheckBox {
      IsChecked = true,
      Foreground = DropCutApi.Brush("#F3F4F6"),
      FontSize = 11.5,
      Margin = new Thickness(0, 2, 0, 6),
      Content = "Instalar Pack de SFX Offline (Impactos, Risers, Fogos, CO2)"
    };
    chkOvOffline = new CheckBox {
      IsChecked = false,
      Foreground = DropCutApi.Brush("#F3F4F6"),
      FontSize = 11.5,
      Margin = new Thickness(0, 0, 0, 8),
      Content = "Gerar Overlays 1080p Offline locais (8 efeitos)"
    };
    b1Stack.Children.Add(chkSfxOffline);
    b1Stack.Children.Add(chkOvOffline);

    b1Stack.Children.Add(new TextBlock { Text = "Minha Pasta de SFX (opcional):", FontSize = 10.5, FontWeight = FontWeights.SemiBold, Foreground = DropCutApi.Brush("#9CA3AF"), Margin = new Thickness(0, 2, 0, 3) });
    txtCustomSfxDir = DropCutApi.MakeDarkInput("Ex: C:\\\\Meus_Efeitos\\\\SFX (ou deixe em branco)");
    b1Stack.Children.Add(BuildFolderPickerRow(txtCustomSfxDir));

    b1Stack.Children.Add(new TextBlock { Text = "Minha Pasta de Overlays (opcional):", FontSize = 10.5, FontWeight = FontWeights.SemiBold, Foreground = DropCutApi.Brush("#9CA3AF"), Margin = new Thickness(0, 7, 0, 3) });
    txtCustomOvDir = DropCutApi.MakeDarkInput("Ex: C:\\\\Meus_Efeitos\\\\Overlays (ou deixe em branco)");
    b1Stack.Children.Add(BuildFolderPickerRow(txtCustomOvDir));
    block1.Child = b1Stack;
    sp.Children.Add(block1);

    // Block 2 Card: Activation
    var block2 = new Border {
      Background = DropCutApi.Brush("#16181D"),
      BorderBrush = DropCutApi.Brush("#272B35"),
      BorderThickness = new Thickness(1),
      CornerRadius = new CornerRadius(9),
      Padding = new Thickness(12),
      Margin = new Thickness(0, 0, 0, 8)
    };
    var b2Stack = new StackPanel();
    b2Stack.Children.Add(new TextBlock {
      Text = "BLOCO 2 — ATIVAÇÃO DE LICENÇA PRO (1 COMPUTADOR)",
      FontSize = 10.5,
      FontWeight = FontWeights.Bold,
      Foreground = DropCutApi.Brush("#F3F4F6"),
      Margin = new Thickness(0, 0, 0, 7)
    });

    boxLoginInputs = new Border {
      Background = DropCutApi.Brush("#131519"),
      BorderBrush = DropCutApi.Brush("#272B35"),
      BorderThickness = new Thickness(1),
      CornerRadius = new CornerRadius(7),
      Padding = new Thickness(9)
    };
    var lGrid = new Grid();
    lGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
    lGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(8) });
    lGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });

    var colName = new StackPanel();
    colName.Children.Add(new TextBlock { Text = "Seu Nome / @:", FontSize = 10.5, Foreground = DropCutApi.Brush("#9CA3AF"), Margin = new Thickness(0, 0, 0, 3) });
    txtUserName = DropCutApi.MakeDarkInput("@rogerhenriqueofficial");
    colName.Children.Add(txtUserName);
    Grid.SetColumn(colName, 0);

    var colCode = new StackPanel();
    colCode.Children.Add(new TextBlock { Text = "Chave de Licença:", FontSize = 10.5, Foreground = DropCutApi.Brush("#9CA3AF"), Margin = new Thickness(0, 0, 0, 3) });
    txtBetaCode = DropCutApi.MakeDarkInput("Ex: DC-XXXXXX");
    txtBetaCode.CharacterCasing = CharacterCasing.Upper;
    txtBetaCode.Foreground = DropCutApi.Brush("#FBBF24");
    txtBetaCode.FontWeight = FontWeights.Bold;
    colCode.Children.Add(txtBetaCode);
    Grid.SetColumn(colCode, 2);

    lGrid.Children.Add(colName);
    lGrid.Children.Add(colCode);
    boxLoginInputs.Child = lGrid;
    b2Stack.Children.Add(boxLoginInputs);

    boxActiveBanner = new Border {
      Visibility = Visibility.Collapsed,
      Background = new SolidColorBrush(Color.FromArgb(28, 16, 185, 129)),
      BorderBrush = new SolidColorBrush(Color.FromArgb(100, 16, 185, 129)),
      BorderThickness = new Thickness(1),
      CornerRadius = new CornerRadius(8),
      Padding = new Thickness(10)
    };
    txtActiveSummary = new TextBlock {
      Foreground = DropCutApi.Brush("#A7F3D0"),
      FontSize = 11.5,
      TextWrapping = TextWrapping.Wrap
    };
    boxActiveBanner.Child = txtActiveSummary;
    b2Stack.Children.Add(boxActiveBanner);

    boxFeedback = new Border {
      Visibility = Visibility.Collapsed,
      Margin = new Thickness(0, 8, 0, 0)
    };
    var fbStack = new StackPanel();
    fbStack.Children.Add(new TextBlock { Text = "Feedback rápido para @rogerhenriqueofficial:", FontSize = 10.5, Foreground = DropCutApi.Brush("#9CA3AF"), Margin = new Thickness(0, 0, 0, 3) });
    var fbGrid = new Grid();
    fbGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
    fbGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(8) });
    fbGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(110) });
    txtFeedbackMsg = DropCutApi.MakeDarkInput("Escreva seu feedback...");
    Grid.SetColumn(txtFeedbackMsg, 0);
    btnSendFeedback = DropCutApi.MakeDarkButton("Enviar", 34, "#F59E0B");
    btnSendFeedback.Foreground = DropCutApi.Brush("#FBBF24");
    btnSendFeedback.Click += OnSendFeedbackClick;
    Grid.SetColumn(btnSendFeedback, 2);
    fbGrid.Children.Add(txtFeedbackMsg);
    fbGrid.Children.Add(btnSendFeedback);
    fbStack.Children.Add(fbGrid);
    boxFeedback.Child = fbStack;
    b2Stack.Children.Add(boxFeedback);

    block2.Child = b2Stack;
    sp.Children.Add(block2);

    txtPostStatus = new TextBlock {
      Text = "",
      FontSize = 11,
      Foreground = DropCutApi.Brush("#FBBF24"),
      TextWrapping = TextWrapping.Wrap,
      Margin = new Thickness(0, 2, 0, 7)
    };
    sp.Children.Add(txtPostStatus);

    btnApplyAndLogin = DropCutApi.MakeGradientButton("SALVAR PACKS & ATIVAR DROPCUT v1.2  →", 40);
    btnApplyAndLogin.Click += OnApplyAndActivateClick;
    sp.Children.Add(btnApplyAndLogin);

    var btnOpenPremierePost = DropCutApi.MakeDarkButton("ABRIR ADOBE PREMIERE PRO →", 36, "#F59E0B");
    btnOpenPremierePost.Foreground = DropCutApi.Brush("#FBBF24");
    btnOpenPremierePost.Margin = new Thickness(0, 7, 0, 0);
    btnOpenPremierePost.Click += delegate {
      try {
        DropCutApi.PostJson("/api/v1/beta/open-premiere", "{}", 4000);
        txtPostStatus.Foreground = DropCutApi.Brush("#34D399");
        txtPostStatus.Text = "Abrindo Adobe Premiere Pro... Acesse Janela > Extensoes > DropCut.";
      } catch {
        txtPostStatus.Foreground = DropCutApi.Brush("#FBBF24");
        txtPostStatus.Text = "Abra o Adobe Premiere Pro e acesse Janela > Extensoes > DropCut.";
      }
    };
    sp.Children.Add(btnOpenPremierePost);

    var rowBtns = new Grid { Margin = new Thickness(0, 7, 0, 0) };
    rowBtns.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
    rowBtns.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(6) });
    rowBtns.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(100) });
    rowBtns.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(6) });
    rowBtns.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(95) });

    btnSkipPacks = DropCutApi.MakeDarkButton("Configurar depois no Premiere", 31, "#333846");
    btnSkipPacks.Click += delegate {
      txtPostStatus.Foreground = DropCutApi.Brush("#10B981");
      txtPostStatus.Text = "Tudo certo! Voce pode abrir o Premiere Pro > Janela > Extensoes > DropCut e configurar suas pastas la dentro.";
    };
    Grid.SetColumn(btnSkipPacks, 0);

    var btnUninstPost = DropCutApi.MakeDarkButton("Desinstalar", 31, "#4B2228");
    btnUninstPost.Foreground = DropCutApi.Brush("#FCA5A5");
    btnUninstPost.Click += delegate {
      if (System.Windows.MessageBox.Show("Deseja desinstalar completamente o DropCut Studio?", "Desinstalar DropCut", MessageBoxButton.YesNo, MessageBoxImage.Question) == MessageBoxResult.Yes) {
        DropCutApi.RunFullUninstall();
        System.Windows.MessageBox.Show("DropCut desinstalado com sucesso!", "DropCut - Desinstalado", MessageBoxButton.OK, MessageBoxImage.Information);
        this.Close();
      }
    };
    Grid.SetColumn(btnUninstPost, 2);

    btnCloseFinal = DropCutApi.MakeDarkButton("Concluir", 31, "#333846");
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
    g.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(110) });
    Grid.SetColumn(targetBox, 0);
    var btnBrowse = DropCutApi.MakeDarkButton("Escolher Pasta...", 34, "#333846");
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
      Background = new SolidColorBrush(Color.FromArgb(215, 11, 12, 14)),
      CornerRadius = new CornerRadius(13)
    };
    var card = new Border {
      Width = 460,
      VerticalAlignment = VerticalAlignment.Center,
      HorizontalAlignment = HorizontalAlignment.Center,
      Background = DropCutApi.Brush("#16181D"),
      BorderBrush = DropCutApi.Brush("#F59E0B"),
      BorderThickness = new Thickness(1.2),
      CornerRadius = new CornerRadius(12),
      Padding = new Thickness(22)
    };
    var sp = new StackPanel();
    modalTitle = new TextBlock { FontSize = 16, FontWeight = FontWeights.Bold, Foreground = DropCutApi.Brush("#F3F4F6"), Margin = new Thickness(0, 0, 0, 8) };
    modalBody = new TextBlock { FontSize = 12, Foreground = DropCutApi.Brush("#9CA3AF"), TextWrapping = TextWrapping.Wrap, Margin = new Thickness(0, 0, 0, 16) };
    var btnOk = DropCutApi.MakeGradientButton("Abrir Tela de Boas-vindas & Configuração  →", 38);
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

  public static void InstallPayloadCore(Action<double, string> reportProgress) {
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

      if (reportProgress != null) reportProgress(38, "Extraindo DropCut Engine AI, FFmpeg e modelos neurais...");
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

      if (reportProgress != null) reportProgress(66, "Instalando plugin silenciosamente no Adobe Premiere Pro...");
      string ccxPath = System.IO.Path.Combine(dest, "DropCut-Premiere.ccx");
      string pluginErr = InstallPremierePluginSilently(ccxPath);
      if (!string.IsNullOrEmpty(pluginErr)) {
        throw new Exception("Falha ao registrar plugin no Premiere: " + pluginErr);
      }

      if (reportProgress != null) reportProgress(82, "Criando atalho DropCut Studio e desinstalador no Windows...");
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
            uk.SetValue("DisplayName", "DropCut Studio v1.2 by @rogerhenriqueofficial");
            uk.SetValue("DisplayVersion", "1.2.0");
            uk.SetValue("Publisher", "@rogerhenriqueofficial");
            uk.SetValue("DisplayIcon", loginExe + ",0");
            uk.SetValue("UninstallString", "\\"" + loginExe + "\\" --uninstall");
            uk.SetValue("NoModify", 1, RegistryValueKind.DWord);
            uk.SetValue("NoRepair", 1, RegistryValueKind.DWord);
          }
        }
      } catch {}

      if (reportProgress != null) reportProgress(94, "Conectando ao DropCut Engine (127.0.0.1:48720)...");
      DropCutApi.EnsureEngineRunning();
      bool engineOk = DropCutApi.WaitForEngine(5000);
      if (!engineOk) {
        throw new Exception("O motor local demorou para responder. Verifique se algo bloqueou o node.exe.");
      }
    } finally {
      try { if (File.Exists(tempZip)) File.Delete(tempZip); } catch {}
    }
  }

  private void RunInstallation() {
    try {
      InstallPayloadCore(SetProgress);

      SetProgress(100, "DropCut Studio v1.2 instalado com sucesso!");
      this.Dispatcher.BeginInvoke((Action)delegate {
        viewIntro.Visibility = Visibility.Collapsed;
        viewPost.Visibility = Visibility.Visible;
        modalTitle.Foreground = DropCutApi.Brush("#34D399");
        modalTitle.Text = "✅ DropCut Studio v1.2 instalado com sucesso!";
        modalBody.Text =
          "O motor DropCut AI e o plugin do Adobe Premiere Pro foram instalados sem erros.\\n\\n" +
          "Voce tambem pode abrir depois manualmente pelo icone 'DropCut Studio' na Area de Trabalho ou direto no Premiere Pro em Janela > Extensoes > DropCut.";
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
      double hrsRem = remMs / 3600000.0;
      string timeText = owner
        ? "Vitalicio (Criador)"
        : hrsRem >= 24.0 * 365.0 * 5.0
          ? "Vitalicio (PRO)"
          : hrsRem >= 48.0
            ? Math.Round(hrsRem / 24.0).ToString("0") + " dias restantes"
            : hrsRem.ToString("0.0") + "h restantes";
      txtActiveSummary.Text = "✅ DropCut Studio liberado neste computador!\\nTitular: " +
        (string.IsNullOrEmpty(label) ? "Cliente PRO" : label) + "  |  Licenca: " + timeText +
        "\\nAbra o Adobe Premiere Pro -> Janela -> Extensoes -> DropCut.";
      btnApplyAndLogin.Content = "Salvar Preferencias Offline  ✓";
      txtPostStatus.Foreground = DropCutApi.Brush("#34D399");
      txtPostStatus.Text = "Licenca validada! Configure seus packs acima se desejar e abra o Premiere Pro.";
    } else {
      boxLoginInputs.Visibility = Visibility.Visible;
      boxActiveBanner.Visibility = Visibility.Collapsed;
      boxFeedback.Visibility = Visibility.Collapsed;
      if (expired && !string.IsNullOrEmpty(err)) {
        txtPostStatus.Foreground = DropCutApi.Brush("#F87171");
        txtPostStatus.Text = err;
      } else {
        txtPostStatus.Foreground = DropCutApi.Brush("#94A3B8");
        txtPostStatus.Text = "Digite seu nome + chave de licenca e clique abaixo para salvar e ativar.";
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
      txtPostStatus.Text = "Digite sua Chave de Licenca para ativar (ou clique em 'Configurar depois dentro do plugin').";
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
    if (args != null && args.Length > 0 && args[0].Equals("--silent-update", StringComparison.OrdinalIgnoreCase)) {
      try {
        System.Threading.Thread.Sleep(900);
        DropCutStudioWindow.InstallPayloadCore(delegate {});
        System.Windows.MessageBox.Show(
          "DropCut Studio v1.2 atualizado com sucesso (sem precisar desinstalar)!\\n\\nSua licença e pastas foram preservadas. Feche/reabra o painel DropCut no Adobe Premiere Pro para usar a nova versão.",
          "DropCut Studio v1.2 — Atualização Concluída",
          System.Windows.MessageBoxButton.OK,
          System.Windows.MessageBoxImage.Information
        );
      } catch (Exception ex) {
        System.Windows.MessageBox.Show(
          "Erro ao aplicar atualização automática: " + ex.Message + "\\n\\nFeche o Premiere e execute o instalador normalmente.",
          "DropCut Studio v1.2 — Atualização",
          System.Windows.MessageBoxButton.OK,
          System.Windows.MessageBoxImage.Warning
        );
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
