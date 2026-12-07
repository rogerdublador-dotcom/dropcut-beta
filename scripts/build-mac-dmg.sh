#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
RELEASES_DIR="$ROOT/releases"
STAGING="$RELEASES_DIR/staging-mac"
DMG_SRC="$STAGING/dmg-root"
APP_DIR="$DMG_SRC/Install DropCut Beta.app"
OUT_DMG="$RELEASES_DIR/DropCut-Beta-Mac.dmg"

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

cp -R "$ROOT/engine/dist" "$APP_DIR/Contents/Resources/payload/engine/dist"
cp "$ROOT/engine/package.json" "$APP_DIR/Contents/Resources/payload/engine/package.json"
[ -f "$ROOT/engine/beta-config.json" ] && cp "$ROOT/engine/beta-config.json" "$APP_DIR/Contents/Resources/payload/engine/beta-config.json"

for pkg in demucs ffmpeg-static onnxruntime-node; do
  if [ -d "$ROOT/engine/node_modules/$pkg" ]; then
    cp -R "$ROOT/engine/node_modules/$pkg" "$APP_DIR/Contents/Resources/payload/engine/node_modules/$pkg"
  fi
done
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

echo "[4/5] Montando Install DropCut Beta.app (instalacao silenciosa + tela de login)..."
cat > "$APP_DIR/Contents/Info.plist" << 'EOF'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleExecutable</key>
  <string>install</string>
  <key>CFBundleIdentifier</key>
  <string>com.rhfilmes.dropcut.installer</string>
  <key>CFBundleName</key>
  <string>Install DropCut Beta</string>
  <key>CFBundleVersion</key>
  <string>0.3.0</string>
  <key>LSMinimumSystemVersion</key>
  <string>12.0</string>
</dict>
</plist>
EOF

cat > "$APP_DIR/Contents/MacOS/install" << 'EOF'
#!/usr/bin/env bash
set -euo pipefail
RES_DIR="$(cd "$(dirname "$0")/../Resources/payload" && pwd)"
DEST="$HOME/Library/Application Support/DropCut"
LAUNCH_PLIST="$HOME/Library/LaunchAgents/com.dropcut.engine.plist"

osascript -e 'display notification "Instalando DropCut Engine e plugin Premiere Pro..." with title "DropCut Beta by RH Filmes"' || true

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

# 1) Silent Premiere UXP install via Adobe UnifiedPluginInstallerAgent
UPIA="/Library/Application Support/Adobe/Adobe Desktop Common/RemoteComponents/UPI/UnifiedPluginInstallerAgent/UnifiedPluginInstallerAgent.app/Contents/MacOS/UnifiedPluginInstallerAgent"
if [ -x "$UPIA" ]; then
  "$UPIA" --install "$DEST/DropCut-Premiere.ccx" >/dev/null 2>&1 || true
fi

# 2) Guaranteed direct UXP deployment + premierepro.json registration (zero extra clicks)
UXP_EXT="$HOME/Library/Application Support/Adobe/UXP/Plugins/External/com.dropcut.premiere_0.1.0"
UXP_INFO_DIR="$HOME/Library/Application Support/Adobe/UXP/PluginsInfo/v1"
UXP_INFO_FILE="$UXP_INFO_DIR/premierepro.json"
mkdir -p "$UXP_EXT" "$UXP_INFO_DIR"
unzip -oq "$DEST/DropCut-Premiere.ccx" -d "$UXP_EXT" || true
"$DEST/bin/node" -e '
const fs = require("fs");
const p = process.argv[1];
const entry = {
  hostMinVersion: "25.2.0",
  name: "DropCut — Event & Aftermovie Studio",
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
' "$UXP_INFO_FILE" || true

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

# Create /Applications/DropCut Beta.app so user can open Login/Status anytime
LAUNCHER_APP="/Applications/DropCut Beta.app"
mkdir -p "$LAUNCHER_APP/Contents/MacOS" 2>/dev/null || LAUNCHER_APP="$HOME/Applications/DropCut Beta.app"
mkdir -p "$LAUNCHER_APP/Contents/MacOS"
cat > "$LAUNCHER_APP/Contents/Info.plist" << 'LPLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleExecutable</key>
  <string>open-dropcut</string>
  <key>CFBundleIdentifier</key>
  <string>com.rhfilmes.dropcut.launcher</string>
  <key>CFBundleName</key>
  <string>DropCut Beta</string>
  <key>CFBundleVersion</key>
  <string>0.3.0</string>
</dict>
</plist>
LPLIST
cat > "$LAUNCHER_APP/Contents/MacOS/open-dropcut" << LSH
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
chmod +x "$LAUNCHER_APP/Contents/MacOS/open-dropcut"

launchctl bootstrap "gui/$(id -u)" "$LAUNCH_PLIST" 2>/dev/null || launchctl load "$LAUNCH_PLIST" 2>/dev/null || ("$DEST/bin/node" "$DEST/engine/dist/server.js" &)
for _ in $(seq 1 20); do
  curl -fsS http://127.0.0.1:48720/health >/dev/null 2>&1 && break
  sleep 0.4
done

# Open Login / Activation screen immediately after install
open "http://127.0.0.1:48720/activate"

osascript -e 'display dialog "DropCut Beta instalado com sucesso!\n\nFaça seu login na janela que acabou de abrir (ou direto no Adobe Premiere Pro > Janela > Extensões > DropCut)." buttons {"OK"} default button "OK" with title "DropCut Beta by RH Filmes"' || true
EOF
chmod +x "$APP_DIR/Contents/MacOS/install"

echo "[5/5] Gerando imagem $OUT_DMG..."
rm -f "$OUT_DMG"
hdiutil create -volname "DropCut Beta (RH Filmes)" -srcfolder "$DMG_SRC" -ov -format UDZO "$OUT_DMG"
rm -rf "$STAGING"
echo "SUCESSO! DMG gerado em: $OUT_DMG"
