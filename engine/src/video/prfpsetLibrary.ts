import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ENGINE_ROOT = path.resolve(__dirname, "..", "..");
const CURATED_PRESETS_PATH = path.join(ENGINE_ROOT, "assets", "presets", "curated_presets.json");

const TICKS_PER_SECOND = 254_016_000_000;

export interface ParsedPresetKeyframe {
  offsetSeconds: number;
  value: number | [number, number];
}

export interface ParsedPresetParam {
  index: number;
  name: string;
  kind: "number" | "boolean" | "point";
  isTimeVarying: boolean;
  startValue: number | boolean | [number, number];
  keyframes: ParsedPresetKeyframe[];
}

export interface ParsedPresetComponent {
  matchName: string;
  displayName: string;
  params: ParsedPresetParam[];
}

export interface PrfpsetSummary {
  id: string;
  name: string;
  category: string;
  packName: string;
  folderPath: string;
  filePath: string;
  durationSeconds: number;
  effectsSummary: string;
  componentCount: number;
  isNativeOnly: boolean;
  isBuiltin: boolean;
}

export interface PrfpsetDetail extends PrfpsetSummary {
  components: ParsedPresetComponent[];
}

const xmlCache = new Map<string, PrfpsetDetail[]>();
let curatedCache: PrfpsetDetail[] | null = null;

function decodeXmlEntities(str: string): string {
  return str
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .trim();
}

export function isNativePremiereMatchName(matchName: string): boolean {
  return (
    matchName.startsWith("AE.ADBE") ||
    matchName.startsWith("PR.ADBE") ||
    matchName.startsWith("AE.Mettle")
  );
}

function classifyPresetCategory(name: string, folder: string, fileName: string, matchNames: string[]): string {
  const hay = `${name} ${folder} ${fileName}`.toLowerCase();
  if (/shake|bump|quake|handheld|wiggle|beat/.test(hay)) {
    return "Shake & Bass";
  }
  if (/glitch|vhs|retro|rgb|split|chromatic|datamosh|twitch|scan/.test(hay)) {
    return "Glitch & RGB";
  }
  if (/transition|wipe|spin|zoom|push|roll|slide|leak|flash|optic|scatter|rainb|infin/.test(hay)) {
    return "Transições";
  }
  if (/blur in|crop open|motion|scale|tilt|smooth|pan/.test(hay)) {
    return "Zoom & Movimento";
  }
  if (/lut|color|grade|grading|tint|cinema|film|bars|aspect|look|bw|contrast/.test(hay)) {
    return "Looks & Cinema";
  }
  if (matchNames.some((m) => /Lumetri|Tint|RGB Curves|Levels|Brightness/i.test(m))) {
    return "Looks & Cinema";
  }
  return "Efeitos FX";
}

function parseStartValue(
  raw: string,
  tag: string,
  controlType: number
): { kind: "number" | "boolean" | "point"; value: number | boolean | [number, number] } | null {
  const parts = raw.split(",");
  if (parts.length < 2) return null;
  const valStr = parts[1].trim();

  if (tag === "PointComponentParam" || valStr.includes(":")) {
    const xy = valStr.split(":");
    if (xy.length >= 2) {
      const x = Number(xy[0]);
      const y = Number(xy[1]);
      if (Number.isFinite(x) && Number.isFinite(y)) {
        return { kind: "point", value: [x, y] };
      }
    }
    return null;
  }

  if (valStr === "true" || valStr === "false" || controlType === 4) {
    return {
      kind: "boolean",
      value: valStr === "true" || valStr === "1" || Number(valStr) > 0.5,
    };
  }

  const num = Number(valStr);
  if (Number.isFinite(num)) {
    return { kind: "number", value: num };
  }
  return null;
}

function parseKeyframesString(
  raw: string,
  anchorInTicks: number,
  kind: "number" | "boolean" | "point"
): ParsedPresetKeyframe[] {
  if (!raw || kind === "boolean") return [];
  const entries = raw.split(";").map((s) => s.trim()).filter(Boolean);
  const out: ParsedPresetKeyframe[] = [];

  for (const ent of entries) {
    const parts = ent.split(",");
    if (parts.length < 2) continue;
    const tick = Number(parts[0]);
    if (!Number.isFinite(tick)) continue;
    const offsetSeconds = Math.max(0, Number(((tick - anchorInTicks) / TICKS_PER_SECOND).toFixed(4)));
    const valStr = parts[1].trim();
    if (kind === "point") {
      const xy = valStr.split(":");
      const x = Number(xy[0]);
      const y = Number(xy[1]);
      if (Number.isFinite(x) && Number.isFinite(y)) {
        out.push({ offsetSeconds, value: [x, y] });
      }
    } else {
      const n = Number(valStr);
      if (Number.isFinite(n)) {
        out.push({ offsetSeconds, value: n });
      }
    }
  }
  return out;
}

export async function parsePrfpsetFile(
  filePath: string,
  packName: string
): Promise<PrfpsetDetail[]> {
  const cached = xmlCache.get(filePath);
  if (cached) return cached;

  const rawBuf = await fs.readFile(filePath);
  const xml =
    rawBuf[0] === 0x1f && rawBuf[1] === 0x8b
      ? zlib.gunzipSync(rawBuf).toString("utf8")
      : rawBuf.toString("utf8");

  const objRe = /^\t<([A-Za-z0-9_]+)\s+ObjectID="(\d+)"[^>]*>([\s\S]*?)^\t<\/\1>/gm;
  const objs = new Map<string, { tag: string; id: string; body: string }>();
  let m: RegExpExecArray | null;
  while ((m = objRe.exec(xml)) !== null) {
    objs.set(m[2], { tag: m[1], id: m[2], body: m[3] });
  }

  const baseFile = path.basename(filePath, path.extname(filePath));
  const out: PrfpsetDetail[] = [];

  function walkTree(id: string, trail: string[]): void {
    const obj = objs.get(id);
    if (!obj) return;
    const nameRaw = obj.body.match(/<Name>([^<]*)<\/Name>/)?.[1] ?? "";
    const name = decodeXmlEntities(nameRaw);

    if (obj.tag === "BinTreeItem") {
      const skip =
        !name ||
        name === "Root" ||
        name === "Presets" ||
        name === "Шаблоны настроек";
      const nextTrail = skip ? trail : [...trail, name];
      for (const cm of obj.body.matchAll(/<Item Index="\d+" ObjectRef="(\d+)"\/>/g)) {
        walkTree(cm[1], nextTrail);
      }
      return;
    }

    if (obj.tag !== "TreeItem") return;
    const dataId = obj.body.match(/<Data ObjectRef="(\d+)"\/>/)?.[1];
    if (!dataId) return;
    const fpi = objs.get(dataId);
    if (!fpi) return;

    const fpIds = [...fpi.body.matchAll(/<FilterPreset Index="\d+" ObjectRef="(\d+)"\/>/g)].map(
      (x) => x[1]
    );
    const components: ParsedPresetComponent[] = [];
    let anchorIn = 0;
    let anchorOut = 0;

    for (const fpId of fpIds) {
      const fp = objs.get(fpId);
      if (!fp) continue;
      const matchName = decodeXmlEntities(
        fp.body.match(/<FilterMatchName>([^<]+)<\/FilterMatchName>/)?.[1] || ""
      );
      if (!matchName) continue;

      const aIn = Number(fp.body.match(/<AnchorInPoint>([^<]+)<\/AnchorInPoint>/)?.[1] || 0);
      const aOut = Number(fp.body.match(/<AnchorOutPoint>([^<]+)<\/AnchorOutPoint>/)?.[1] || 0);
      if (aOut > anchorOut) anchorOut = aOut;
      if (aIn > 0 && (anchorIn === 0 || aIn < anchorIn)) anchorIn = aIn;

      const compId = fp.body.match(/<Component ObjectRef="(\d+)"\/>/)?.[1];
      const comp = compId ? objs.get(compId) : null;
      if (!comp) continue;

      const dispName = decodeXmlEntities(
        comp.body.match(/<DisplayName>([^<]+)<\/DisplayName>/)?.[1] || matchName
      );
      const params: ParsedPresetParam[] = [];
      for (const pm of comp.body.matchAll(/<Param Index="(\d+)" ObjectRef="(\d+)"\/>/g)) {
        const idx = Number(pm[1]);
        const pObj = objs.get(pm[2]);
        if (!pObj || pObj.tag === "ArbVideoComponentParam") continue;

        const ctrlType = Number(
          pObj.body.match(/<ParameterControlType>(\d+)<\/ParameterControlType>/)?.[1] || 0
        );
        const pName = decodeXmlEntities(pObj.body.match(/<Name>([^<]*)<\/Name>/)?.[1] || "");
        const startRaw = pObj.body.match(/<StartKeyframe>([^<]*)<\/StartKeyframe>/)?.[1] || "";
        const parsedStart = parseStartValue(startRaw, pObj.tag, ctrlType);
        if (!parsedStart) continue;

        const isTimeVarying = /<IsTimeVarying>true<\/IsTimeVarying>/.test(pObj.body);
        const kfRaw = pObj.body.match(/<Keyframes>([^<]*)<\/Keyframes>/)?.[1] || "";
        const keyframes = isTimeVarying
          ? parseKeyframesString(kfRaw, aIn, parsedStart.kind)
          : [];

        params.push({
          index: idx,
          name: pName,
          kind: parsedStart.kind,
          isTimeVarying: isTimeVarying && keyframes.length > 0,
          startValue: parsedStart.value,
          keyframes,
        });
      }

      components.push({
        matchName,
        displayName: dispName,
        params,
      });
    }

    if (components.length === 0) return;

    const matchNames = components.map((c) => c.matchName);
    const isNativeOnly = matchNames.every(isNativePremiereMatchName);
    const folderStr = trail.join(" / ") || baseFile;
    const presetName = name || baseFile;
    const durationSeconds =
      anchorOut > anchorIn
        ? Number(((anchorOut - anchorIn) / TICKS_PER_SECOND).toFixed(2))
        : 0;
    const idHash = crypto
      .createHash("sha1")
      .update(`${filePath}::${folderStr}::${presetName}::${out.length}`)
      .digest("hex")
      .slice(0, 12);

    out.push({
      id: `pset-${idHash}`,
      name: presetName,
      category: classifyPresetCategory(presetName, folderStr, baseFile, matchNames),
      packName,
      folderPath: folderStr,
      filePath,
      durationSeconds,
      effectsSummary: [...new Set(components.map((c) => c.displayName))].slice(0, 3).join(" + "),
      componentCount: components.length,
      isNativeOnly,
      isBuiltin: false,
      components,
    });
  }

  // Root BinTreeItem is usually ObjectID 2, or first BinTreeItem
  if (objs.has("2") && objs.get("2")?.tag === "BinTreeItem") {
    walkTree("2", []);
  } else {
    for (const o of objs.values()) {
      if (o.tag === "BinTreeItem") {
        walkTree(o.id, []);
        break;
      }
    }
  }

  xmlCache.set(filePath, out);
  return out;
}

async function loadCuratedPresets(): Promise<PrfpsetDetail[]> {
  if (curatedCache) return curatedCache;
  try {
    const raw = await fs.readFile(CURATED_PRESETS_PATH, "utf8");
    const arr = JSON.parse(raw) as PrfpsetDetail[];
    curatedCache = arr.map((item) => ({ ...item, isBuiltin: true }));
  } catch {
    curatedCache = [];
  }
  return curatedCache;
}

async function walkPrfpsetFiles(dir: string, depth = 0): Promise<string[]> {
  if (depth > 4) return [];
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
  const files: string[] = [];
  for (const ent of entries) {
    const fp = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      files.push(...(await walkPrfpsetFiles(fp, depth + 1)));
    } else if (ent.isFile() && ent.name.toLowerCase().endsWith(".prfpset")) {
      files.push(fp);
    }
  }
  return files;
}

export async function listPresetsLibrary(customDir?: string): Promise<{
  builtin: PrfpsetSummary[];
  custom: PrfpsetSummary[];
  packs: string[];
}> {
  const builtinFull = await loadCuratedPresets();
  const toSummary = (p: PrfpsetDetail): PrfpsetSummary => ({
    id: p.id,
    name: p.name,
    category: p.category,
    packName: p.packName,
    folderPath: p.folderPath,
    filePath: p.filePath,
    durationSeconds: p.durationSeconds,
    effectsSummary: p.effectsSummary,
    componentCount: p.componentCount,
    isNativeOnly: p.isNativeOnly,
    isBuiltin: p.isBuiltin,
  });

  const builtin = builtinFull.map(toSummary);
  if (!customDir) {
    return { builtin, custom: [], packs: [] };
  }

  const prfpsets = await walkPrfpsetFiles(customDir);
  const custom: PrfpsetSummary[] = [];
  const packSet = new Set<string>();

  for (const fp of prfpsets) {
    const rel = path.relative(customDir, fp);
    const parts = rel.split(path.sep);
    const packName =
      parts.length > 1 ? parts[0] : path.basename(fp, path.extname(fp));
    packSet.add(packName);
    try {
      const parsed = await parsePrfpsetFile(fp, packName);
      for (const p of parsed) {
        if (p.isNativeOnly) {
          custom.push(toSummary(p));
        }
      }
    } catch {
      // Skip malformed external preset file
    }
  }

  return {
    builtin,
    custom,
    packs: [...packSet].sort((a, b) => a.localeCompare(b)),
  };
}

export async function getPresetDetailById(
  id: string,
  customDir?: string
): Promise<PrfpsetDetail | null> {
  const builtin = await loadCuratedPresets();
  const foundBuiltin = builtin.find((p) => p.id === id);
  if (foundBuiltin) return foundBuiltin;

  if (!customDir) return null;
  const prfpsets = await walkPrfpsetFiles(customDir);
  for (const fp of prfpsets) {
    const rel = path.relative(customDir, fp);
    const parts = rel.split(path.sep);
    const packName = parts.length > 1 ? parts[0] : path.basename(fp, path.extname(fp));
    try {
      const parsed = await parsePrfpsetFile(fp, packName);
      const hit = parsed.find((p) => p.id === id);
      if (hit) return hit;
    } catch {
      // Ignore
    }
  }
  return null;
}
