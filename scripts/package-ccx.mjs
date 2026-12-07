import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { collectFilesRecursive, writeZipFile } from "./zipHelper.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const PANEL_DIST = path.join(ROOT, "panel", "dist");
const RELEASES_DIR = path.join(ROOT, "releases");
const OUT_CCX = path.join(RELEASES_DIR, "DropCut-Premiere.ccx");

if (!fs.existsSync(path.join(PANEL_DIST, "manifest.json"))) {
  throw new Error("panel/dist/manifest.json não encontrado. Rode npm run build em panel/ antes.");
}

const files = collectFilesRecursive(PANEL_DIST, "", (_full, rel) => !rel.endsWith(".map"));
writeZipFile(OUT_CCX, files);
console.log("CCX created:", OUT_CCX, `${(fs.statSync(OUT_CCX).size / 1024).toFixed(1)} KB (${files.length} arquivos)`);
