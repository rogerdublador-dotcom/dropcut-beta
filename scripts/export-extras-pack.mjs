import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { collectFilesRecursive, writeZipFile } from "./zipHelper.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const RELEASES_DIR = path.join(ROOT, "releases");
const OUT_ZIP = path.join(RELEASES_DIR, "DropCut-Extras-Overlays-Pack.zip");

const entries = [
  ...collectFilesRecursive(path.join(ROOT, "engine", "assets", "overlays"), "Overlays"),
  ...collectFilesRecursive(path.join(ROOT, "engine", "assets", "luts"), "LUTs"),
  ...collectFilesRecursive(path.join(ROOT, "engine", "assets", "presets"), "Presets"),
];

writeZipFile(OUT_ZIP, entries);
console.log(
  `Extras ZIP created (${entries.length} arquivos):`,
  OUT_ZIP,
  `${(fs.statSync(OUT_ZIP).size / 1048576).toFixed(1)} MB`
);
