#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
RELEASES_DIR="$ROOT/releases"
STAGING="$RELEASES_DIR/staging-mac"
DMG_SRC="$STAGING/dmg-root"
APP_DIR="$DMG_SRC/Install DropCut Studio.app"
OUT_DMG="$RELEASES_DIR/DropCut-Mac.dmg"

ARCH="$(uname -m)"
if [ "$ARCH" = "arm64" ]; then
  NODE_ARCH="darwin-arm64"
else
  NODE_ARCH="darwin-x64"
fi
NODE_VERSION="v22.14.0"

echo "[1/5] Construindo panel + DropCut-Premiere.ccx..."
npm --prefix "$ROOT/panel" ci --no-audit --no-fund
DROPCUT_RELEASE=1 npm --prefix "$ROOT/panel" run build
node "$ROOT/scripts/package-ccx.mjs"

echo "[2/5] Compilando engine para macOS ($NODE_ARCH)..."
rm -rf "$STAGING"
mkdir -p "$RELEASES_DIR" "$APP_DIR/Contents/MacOS" "$APP_DIR/Contents/Resources/payload/engine/node_modules"

npm --prefix "$ROOT/engine" ci --no-audit --no-fund
npm --prefix "$ROOT/engine" run build
npm --prefix "$ROOT/engine" prune --omit=dev --no-audit --no-fund

cp -R "$ROOT/engine/dist" "$APP_DIR/Contents/Resources/payload/engine/dist"
cp "$ROOT/engine/package.json" "$APP_DIR/Contents/Resources/payload/engine/package.json"
[ -f "$ROOT/engine/beta-config.json" ] && cp "$ROOT/engine/beta-config.json" "$APP_DIR/Contents/Resources/payload/engine/beta-config.json"

cp -R "$ROOT/engine/node_modules/." "$APP_DIR/Contents/Resources/payload/engine/node_modules/"
rm -rf "$APP_DIR/Contents/Resources/payload/engine/node_modules/onnxruntime-node/bin/napi-v6/win32"
rm -rf "$APP_DIR/Contents/Resources/payload/engine/node_modules/onnxruntime-node/bin/napi-v6/linux"
find "$APP_DIR/Contents/Resources/payload/engine" -type f \( -name "*.map" -o -name "*.d.ts" \) -delete || true

# Assets sem overlays pesados (disponibilizados em pack avulso)
mkdir -p "$APP_DIR/Contents/Resources/payload/engine/assets/overlays"
for sub in bin luts models premiere presets sfx; do
  if [ -d "$ROOT/engine/assets/$sub" ]; then
    cp -R "$ROOT/engine/assets/$sub" "$APP_DIR/Contents/Resources/payload/engine/assets/$sub"
  fi
done
[ -f "$ROOT/engine/assets/creator-hero.jpg" ] && cp "$ROOT/engine/assets/creator-hero.jpg" "$APP_DIR/Contents/Resources/payload/engine/assets/creator-hero.jpg" || true
[ -f "$ROOT/scripts/assets/panel-preview.png" ] && cp "$ROOT/scripts/assets/panel-preview.png" "$APP_DIR/Contents/Resources/payload/engine/assets/panel-preview.png" || true
[ -f "$ROOT/scripts/assets/dropcut-icon-256.png" ] && cp "$ROOT/scripts/assets/dropcut-icon-256.png" "$APP_DIR/Contents/Resources/payload/engine/assets/dropcut-icon-256.png" || true
rm -f "$APP_DIR/Contents/Resources/payload/engine/assets/bin/yt-dlp.exe"

echo "[3/5] Baixando Node.js portátil e yt-dlp universal para macOS..."
mkdir -p "$APP_DIR/Contents/Resources/payload/bin"
curl -fsSL "https://nodejs.org/dist/${NODE_VERSION}/node-${NODE_VERSION}-${NODE_ARCH}.tar.gz" -o "$STAGING/node.tar.gz"
tar -xzf "$STAGING/node.tar.gz" -C "$STAGING"
cp "$STAGING/node-${NODE_VERSION}-${NODE_ARCH}/bin/node" "$APP_DIR/Contents/Resources/payload/bin/node"
chmod +x "$APP_DIR/Contents/Resources/payload/bin/node"

curl -fsSL "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_macos" -o "$APP_DIR/Contents/Resources/payload/engine/assets/bin/yt-dlp"
chmod +x "$APP_DIR/Contents/Resources/payload/engine/assets/bin/yt-dlp"

cp "$RELEASES_DIR/DropCut-Premiere.ccx" "$APP_DIR/Contents/Resources/payload/DropCut-Premiere.ccx"

echo "[4/5] Montando Install DropCut Studio.app (v1.3 • @rogerhenriqueofficial)..."
mkdir -p "$APP_DIR/Contents/Resources"
ICON_PNG="$ROOT/scripts/assets/dropcut-icon-256.png"
if [ -f "$ICON_PNG" ] && command -v iconutil >/dev/null 2>&1; then
  ICONSET="$STAGING/AppIcon.iconset"
  mkdir -p "$ICONSET"
  sips -z 16 16     "$ICON_PNG" --out "$ICONSET/icon_16x16.png" >/dev/null 2>&1 || true
  sips -z 32 32     "$ICON_PNG" --out "$ICONSET/icon_16x16@2x.png" >/dev/null 2>&1 || true
  sips -z 32 32     "$ICON_PNG" --out "$ICONSET/icon_32x32.png" >/dev/null 2>&1 || true
  sips -z 64 64     "$ICON_PNG" --out "$ICONSET/icon_32x32@2x.png" >/dev/null 2>&1 || true
  sips -z 128 128   "$ICON_PNG" --out "$ICONSET/icon_128x128.png" >/dev/null 2>&1 || true
  sips -z 256 256   "$ICON_PNG" --out "$ICONSET/icon_128x128@2x.png" >/dev/null 2>&1 || true
  sips -z 256 256   "$ICON_PNG" --out "$ICONSET/icon_256x256.png" >/dev/null 2>&1 || true
  iconutil -c icns "$ICONSET" -o "$APP_DIR/Contents/Resources/AppIcon.icns" >/dev/null 2>&1 || true
fi

cat > "$APP_DIR/Contents/Info.plist" << 'EOF'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleExecutable</key>
  <string>install</string>
  <key>CFBundleIdentifier</key>
  <string>com.rogerhenriqueofficial.dropcut.installer</string>
  <key>CFBundleName</key>
  <string>Install DropCut Studio</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleSignature</key>
  <string>????</string>
  <key>CFBundleIconFile</key>
  <string>AppIcon</string>
  <key>CFBundleVersion</key>
  <string>1.3.0</string>
  <key>NSHighResolutionCapable</key>
  <true/>
  <key>LSMinimumSystemVersion</key>
  <string>12.0</string>
</dict>
</plist>
EOF

# Build genuine Universal Mach-O binaries (arm64 + x86_64) so macOS Sonoma/Sequoia never shows "app can't be opened"
cat > "$STAGING/launcher_template.c" << 'EOF'
#include <libgen.h>
#include <limits.h>
#include <mach-o/dyld.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

int main(int argc, char *argv[]) {
  char exe_path[PATH_MAX];
  uint32_t size = sizeof(exe_path);
  if (_NSGetExecutablePath(exe_path, &size) != 0) return 1;
  char real_exe[PATH_MAX];
  char *resolved = realpath(exe_path, real_exe);
  char *base = resolved ? resolved : exe_path;
  char *dir = dirname(base);

  char script_path[PATH_MAX];
  snprintf(script_path, sizeof(script_path), "%s/../Resources/%s", dir, SCRIPT_NAME);

  char **new_argv = (char **)calloc((size_t)(argc + 2), sizeof(char *));
  if (!new_argv) return 1;
  new_argv[0] = "/bin/bash";
  new_argv[1] = script_path;
  for (int i = 1; i < argc; i++) {
    new_argv[i + 1] = argv[i];
  }
  new_argv[argc + 1] = NULL;
  execv("/bin/bash", new_argv);
  return 1;
}
EOF

clang -O2 -arch arm64 -arch x86_64 -DSCRIPT_NAME='"install.sh"' "$STAGING/launcher_template.c" -o "$APP_DIR/Contents/MacOS/install"
clang -O2 -arch arm64 -arch x86_64 -DSCRIPT_NAME='"open-dropcut.sh"' "$STAGING/launcher_template.c" -o "$APP_DIR/Contents/Resources/payload/open-dropcut-bin"
chmod +x "$APP_DIR/Contents/MacOS/install" "$APP_DIR/Contents/Resources/payload/open-dropcut-bin"

cat > "$APP_DIR/Contents/Resources/install.sh" << 'EOF'
#!/usr/bin/env bash
set -euo pipefail
SILENT_UPDATE=0
if [ "${1:-}" = "--silent-update" ] || [ "${DROPCUT_SILENT_UPDATE:-0}" = "1" ]; then
  SILENT_UPDATE=1
fi
RES_APP_DIR="$(cd "$(dirname "$0")" && pwd)"
RES_DIR="$RES_APP_DIR/payload"
DEST="$HOME/Library/Application Support/DropCut"
LAUNCH_PLIST="$HOME/Library/LaunchAgents/com.dropcut.engine.plist"

trap 'ERR_LINE=$?; osascript -e "display dialog \"Erro durante a instalacao do DropCut Studio v1.3 (codigo $ERR_LINE). Tente novamente ou contate @rogerhenriqueofficial.\" buttons {\"OK\"} default button \"OK\" with icon stop with title \"DropCut Studio v1.3 — Erro\"" || true' ERR

osascript -e 'display notification "Preparando DropCut Studio v1.3 e abrindo tela de login..." with title "DropCut Studio v1.3 by @rogerhenriqueofficial"' || true

launchctl bootout "gui/$(id -u)/com.dropcut.engine" 2>/dev/null || true
pkill -f "DropCut/engine/dist/server.js" 2>/dev/null || true

rm -rf "$DEST/engine" "$DEST/bin"
mkdir -p "$DEST" "$HOME/Library/LaunchAgents" "$HOME/Library/Logs/DropCut"
cp -R "$RES_DIR/engine" "$DEST/engine"
cp -R "$RES_DIR/bin" "$DEST/bin"
cp "$RES_DIR/DropCut-Premiere.ccx" "$DEST/DropCut-Premiere.ccx"
chmod +x "$DEST/bin/node"
[ -f "$DEST/engine/assets/bin/yt-dlp" ] && chmod +x "$DEST/engine/assets/bin/yt-dlp"

# Remove quarantine attributes on macOS so ffmpeg/onnxruntime run smoothly
xattr -dr com.apple.quarantine "$DEST" 2>/dev/null || true

if [ "$SILENT_UPDATE" = "1" ]; then
  # Silent in-place upgrade preserves account session & updates Premiere UXP directly
  UPIA="/Library/Application Support/Adobe/Adobe Desktop Common/RemoteComponents/UPI/UnifiedPluginInstallerAgent/UnifiedPluginInstallerAgent.app/Contents/MacOS/UnifiedPluginInstallerAgent"
  if [ -x "$UPIA" ]; then
    "$UPIA" --install "$DEST/DropCut-Premiere.ccx" >/dev/null 2>&1 || true
  fi
  UXP_EXT="$HOME/Library/Application Support/Adobe/UXP/Plugins/External/com.dropcut.premiere_0.1.0"
  UXP_INFO_DIR="$HOME/Library/Application Support/Adobe/UXP/PluginsInfo/v1"
  UXP_INFO_FILE="$UXP_INFO_DIR/premierepro.json"
  mkdir -p "$UXP_EXT" "$UXP_INFO_DIR"
  unzip -oq "$DEST/DropCut-Premiere.ccx" -d "$UXP_EXT"
  "$DEST/bin/node" -e '
const fs = require("fs");
const p = process.argv[1];
const entry = {
  hostMinVersion: "25.2.0",
  name: "DropCut Studio — Event & Aftermovie IA",
  path: "$localPlugins/External/com.dropcut.premiere_0.1.0",
  pluginId: "com.dropcut.premiere",
  status: "enabled",
  type: "uxp",
  versionString: "0.1.0",
};
let doc = { plugins: [] };
try {
  if (fs.existsSync(p)) {
    const parsed = JSON.parse(fs.readFileSync(p, "utf8"));
    if (parsed && Array.isArray(parsed.plugins)) doc = parsed;
  }
} catch {}
if (!doc.plugins.some((x) => x && x.pluginId === entry.pluginId)) {
  doc.plugins.push(entry);
  fs.writeFileSync(p, JSON.stringify(doc));
}
' "$UXP_INFO_FILE"
fi

cat > "$LAUNCH_PLIST" << PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>com.dropcut.engine</string>
  <key>ProgramArguments</key>
  <array>
    <string>$DEST/bin/node</string>
    <string>$DEST/engine/dist/server.js</string>
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>$HOME/Library/Logs/DropCut/engine.log</string>
  <key>StandardErrorPath</key>
  <string>$HOME/Library/Logs/DropCut/engine.err.log</string>
</dict>
</plist>
PLIST

# Remove legacy Beta launcher if upgrading
rm -rf "/Applications/DropCut Beta.app" "$HOME/Applications/DropCut Beta.app" 2>/dev/null || true

# Create /Applications/DropCut Studio.app with compiled Mach-O launcher + icon + ad-hoc signature
LAUNCHER_APP="/Applications/DropCut Studio.app"
mkdir -p "$LAUNCHER_APP/Contents/MacOS" "$LAUNCHER_APP/Contents/Resources" 2>/dev/null || LAUNCHER_APP="$HOME/Applications/DropCut Studio.app"
mkdir -p "$LAUNCHER_APP/Contents/MacOS" "$LAUNCHER_APP/Contents/Resources"
[ -f "$RES_APP_DIR/AppIcon.icns" ] && cp "$RES_APP_DIR/AppIcon.icns" "$LAUNCHER_APP/Contents/Resources/AppIcon.icns" || true
cp "$RES_DIR/open-dropcut-bin" "$LAUNCHER_APP/Contents/MacOS/open-dropcut"
chmod +x "$LAUNCHER_APP/Contents/MacOS/open-dropcut"

cat > "$LAUNCHER_APP/Contents/Info.plist" << 'LPLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleExecutable</key>
  <string>open-dropcut</string>
  <key>CFBundleIdentifier</key>
  <string>com.rogerhenriqueofficial.dropcut.launcher</string>
  <key>CFBundleName</key>
  <string>DropCut Studio</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleSignature</key>
  <string>????</string>
  <key>CFBundleIconFile</key>
  <string>AppIcon</string>
  <key>CFBundleVersion</key>
  <string>1.3.0</string>
  <key>NSHighResolutionCapable</key>
  <true/>
</dict>
</plist>
LPLIST
cat > "$LAUNCHER_APP/Contents/Resources/open-dropcut.sh" << LSH
#!/usr/bin/env bash
if ! curl -fsS http://127.0.0.1:48720/health >/dev/null 2>&1; then
  launchctl bootstrap "gui/\$(id -u)" "$LAUNCH_PLIST" 2>/dev/null || launchctl load "$LAUNCH_PLIST" 2>/dev/null || ("$DEST/bin/node" "$DEST/engine/dist/server.js" &)
  for _ in \$(seq 1 20); do
    curl -fsS http://127.0.0.1:48720/health >/dev/null 2>&1 && break
    sleep 0.4
  done
fi
open "http://127.0.0.1:48720/activate"
LSH
chmod +x "$LAUNCHER_APP/Contents/Resources/open-dropcut.sh"
xattr -cr "$LAUNCHER_APP" 2>/dev/null || true
codesign --force --sign - "$LAUNCHER_APP/Contents/MacOS/open-dropcut" 2>/dev/null || true
codesign --force --deep --sign - "$LAUNCHER_APP" 2>/dev/null || true

launchctl bootstrap "gui/$(id -u)" "$LAUNCH_PLIST" 2>/dev/null || launchctl load "$LAUNCH_PLIST" 2>/dev/null || ("$DEST/bin/node" "$DEST/engine/dist/server.js" &)
for _ in $(seq 1 20); do
  curl -fsS http://127.0.0.1:48720/health >/dev/null 2>&1 && break
  sleep 0.4
done

trap - ERR
if [ "$SILENT_UPDATE" = "1" ]; then
  osascript -e 'display dialog "DropCut Studio v1.3 atualizado com sucesso (sem precisar desinstalar)!\n\nSua conta e pastas foram preservadas. Feche e reabra o painel DropCut no Adobe Premiere Pro." buttons {"OK"} default button "OK" with title "DropCut Studio v1.3 by @rogerhenriqueofficial"' || true
else
  open "http://127.0.0.1:48720/activate"
fi
EOF
chmod +x "$APP_DIR/Contents/Resources/install.sh"
xattr -cr "$APP_DIR" 2>/dev/null || true
codesign --force --sign - "$APP_DIR/Contents/MacOS/install" 2>/dev/null || true
codesign --force --deep --sign - "$APP_DIR" 2>/dev/null || true

# Build Uninstall DropCut Studio.app inside DMG
UNINST_DIR="$DMG_SRC/Uninstall DropCut Studio.app"
mkdir -p "$UNINST_DIR/Contents/MacOS" "$UNINST_DIR/Contents/Resources"
[ -f "$APP_DIR/Contents/Resources/AppIcon.icns" ] && cp "$APP_DIR/Contents/Resources/AppIcon.icns" "$UNINST_DIR/Contents/Resources/AppIcon.icns" || true
cat > "$UNINST_DIR/Contents/Info.plist" << 'UEOF'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleExecutable</key>
  <string>uninstall</string>
  <key>CFBundleIdentifier</key>
  <string>com.rogerhenriqueofficial.dropcut.uninstaller</string>
  <key>CFBundleName</key>
  <string>Uninstall DropCut Studio</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleSignature</key>
  <string>????</string>
  <key>CFBundleIconFile</key>
  <string>AppIcon</string>
  <key>CFBundleVersion</key>
  <string>1.2.0</string>
  <key>NSHighResolutionCapable</key>
  <true/>
</dict>
</plist>
UEOF
clang -O2 -arch arm64 -arch x86_64 -DSCRIPT_NAME='"uninstall.sh"' "$STAGING/launcher_template.c" -o "$UNINST_DIR/Contents/MacOS/uninstall"
chmod +x "$UNINST_DIR/Contents/MacOS/uninstall"
cat > "$UNINST_DIR/Contents/Resources/uninstall.sh" << 'USH'
#!/usr/bin/env bash
set -euo pipefail
osascript -e 'display dialog "Deseja desinstalar completamente o DropCut Studio (motor, atalhos e plugin do Adobe Premiere Pro)?" buttons {"Cancelar", "Desinstalar"} default button "Desinstalar" with title "Uninstall DropCut Studio"' >/dev/null || exit 0
DEST="$HOME/Library/Application Support/DropCut"
LAUNCH_PLIST="$HOME/Library/LaunchAgents/com.dropcut.engine.plist"
launchctl bootout "gui/$(id -u)/com.dropcut.engine" 2>/dev/null || true
rm -f "$LAUNCH_PLIST"
pkill -f "DropCut/engine/dist/server.js" 2>/dev/null || true
pkill -f "DropCut/engine" 2>/dev/null || true
rm -rf "$DEST" "$HOME/Library/Logs/DropCut" "/Applications/DropCut Studio.app" "$HOME/Applications/DropCut Studio.app" "/Applications/DropCut Beta.app" "$HOME/Applications/DropCut Beta.app"
UXP_EXT="$HOME/Library/Application Support/Adobe/UXP/Plugins/External/com.dropcut.premiere_0.1.0"
rm -rf "$UXP_EXT"
UXP_INFO_FILE="$HOME/Library/Application Support/Adobe/UXP/PluginsInfo/v1/premierepro.json"
if [ -f "$UXP_INFO_FILE" ]; then
  /usr/bin/python3 -c '
import json, sys
p = sys.argv[1]
try:
  d = json.load(open(p, "r", encoding="utf-8"))
  d["plugins"] = [x for x in d.get("plugins", []) if not (isinstance(x, dict) and x.get("pluginId") == "com.dropcut.premiere")]
  json.dump(d, open(p, "w", encoding="utf-8"))
except Exception:
  pass
' "$UXP_INFO_FILE" || true
fi
osascript -e 'display dialog "DropCut Studio desinstalado completamente do seu Mac!" buttons {"OK"} default button "OK" with title "DropCut Studio by @rogerhenriqueofficial"' || true
USH
chmod +x "$UNINST_DIR/Contents/Resources/uninstall.sh"
xattr -cr "$UNINST_DIR" 2>/dev/null || true
codesign --force --sign - "$UNINST_DIR/Contents/MacOS/uninstall" 2>/dev/null || true
codesign --force --deep --sign - "$UNINST_DIR" 2>/dev/null || true

cat > "$DMG_SRC/LEIA-ME_MAC.txt" << 'TXT'
DropCut Studio v1.2 by @rogerhenriqueofficial
================================================
1. Clique em "Install DropCut Studio.app" para instalar ou atualizar (preserva licença e pastas!).
2. Caso o macOS bloqueie na 1a abertura:
   Abra o Terminal e rode:
   xattr -cr ~/Downloads/DropCut-Mac.dmg && open ~/Downloads/DropCut-Mac.dmg
3. Para desinstalar quando quiser, execute "Uninstall DropCut Studio.app".
TXT

echo "[5/5] Gerando imagem $OUT_DMG..."
rm -f "$OUT_DMG"
hdiutil create -volname "DropCut Studio v1.2" -srcfolder "$DMG_SRC" -ov -format UDZO "$OUT_DMG"
rm -rf "$STAGING"
echo "SUCESSO! DMG gerado em: $OUT_DMG"
