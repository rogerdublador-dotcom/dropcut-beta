import fs from "node:fs/promises";
import zlib from "node:zlib";

const TICKS_PER_SECOND = 254016000000;

export interface PrprojCutQuery {
  index: number;
  startSeconds: number;
  endSeconds: number;
  inSeconds: number;
  outSeconds: number;
  trackIndex: number;
  clipName: string;
}

export interface PrprojResolvedCutAngle {
  index: number;
  matched: boolean;
  nestedSeqUid?: string;
  nestedSeqName?: string;
  angleTrackIndex?: number; // 0-based inner video track index
  innerTrackCount?: number;
  angleSourceMethod?: string;
}

export interface ResolvePrprojMulticamRequest {
  prprojPath: string;
  sequenceName?: string;
  sequenceGuid?: string;
  cuts: PrprojCutQuery[];
}

export interface ResolvePrprojMulticamResponse {
  resolved: boolean;
  totalQueried: number;
  matchedInPrproj: number;
  resolvedAngleCount: number;
  distinctAnglesFound: number;
  sequenceMatchedName?: string;
  angles: PrprojResolvedCutAngle[];
  diagnostic: string;
}

interface PrprojBlock {
  tag: string;
  id?: string;
  uid?: string;
  xml: string;
}

function unescapeXml(str: string): string {
  return str
    .replaceAll("&amp;", "&")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'");
}

function getAttr(header: string, name: string): string | undefined {
  const re = new RegExp(`\\b${name}="([^"]*)"`, "i");
  const m = header.match(re);
  return m ? m[1] : undefined;
}

function getSimpleTagValue(xml: string, tagName: string): string | undefined {
  const openToken = `<${tagName}>`;
  const closeToken = `</${tagName}>`;
  const s = xml.indexOf(openToken);
  if (s === -1) return undefined;
  const e = xml.indexOf(closeToken, s + openToken.length);
  if (e === -1) return undefined;
  return unescapeXml(xml.slice(s + openToken.length, e).trim());
}

/**
 * Linear top-level child scanner inside <PremiereData> with zero backtracking.
 * Extracts every ObjectID / ObjectUID block cleanly in ~25ms for typical .prproj XML.
 */
function indexPremiereDataBlocks(xml: string): {
  byId: Map<string, PrprojBlock>;
  byUid: Map<string, PrprojBlock>;
  sequences: PrprojBlock[];
} {
  const byId = new Map<string, PrprojBlock>();
  const byUid = new Map<string, PrprojBlock>();
  const sequences: PrprojBlock[] = [];

  const rootIdx = xml.indexOf("<PremiereData");
  if (rootIdx === -1) return { byId, byUid, sequences };
  const rootEnd = xml.indexOf(">", rootIdx);
  if (rootEnd === -1) return { byId, byUid, sequences };

  let pos = rootEnd + 1;
  const len = xml.length;

  while (pos < len) {
    const lt = xml.indexOf("<", pos);
    if (lt === -1) break;
    if (xml.startsWith("</PremiereData", lt)) break;

    // Skip comments / declarations / closing stray tags
    if (xml[lt + 1] === "!" || xml[lt + 1] === "?" || xml[lt + 1] === "/") {
      const gt = xml.indexOf(">", lt + 1);
      if (gt === -1) break;
      pos = gt + 1;
      continue;
    }

    const gt = xml.indexOf(">", lt + 1);
    if (gt === -1) break;
    const header = xml.slice(lt + 1, gt);
    const spaceIdx = header.search(/[\s/>]/);
    const tag = spaceIdx === -1 ? header : header.slice(0, spaceIdx);
    const isSelfClosing = header.endsWith("/");

    let blockEnd = gt + 1;
    if (!isSelfClosing) {
      const openPrefix = `<${tag}`;
      const closeStr = `</${tag}>`;
      let depth = 1;
      let cursor = gt + 1;

      while (depth > 0 && cursor < len) {
        const nextOpen = xml.indexOf(openPrefix, cursor);
        const nextClose = xml.indexOf(closeStr, cursor);
        if (nextClose === -1) {
          cursor = len;
          break;
        }
        if (nextOpen !== -1 && nextOpen < nextClose) {
          const ch = xml[nextOpen + openPrefix.length];
          if (ch === ">" || ch === " " || ch === "\t" || ch === "\r" || ch === "\n" || ch === "/") {
            const subGt = xml.indexOf(">", nextOpen);
            if (subGt === -1) break;
            if (xml[subGt - 1] !== "/") {
              depth += 1;
            }
            cursor = subGt + 1;
          } else {
            cursor = nextOpen + openPrefix.length;
          }
        } else {
          depth -= 1;
          cursor = nextClose + closeStr.length;
        }
      }
      blockEnd = cursor;
    }

    const id = getAttr(header, "ObjectID");
    const uid = getAttr(header, "ObjectUID");
    const blockXml = xml.slice(lt, blockEnd);
    const block: PrprojBlock = { tag, id, uid: uid?.toLowerCase(), xml: blockXml };

    if (id) byId.set(id, block);
    if (uid) byUid.set(uid.toLowerCase(), block);
    if (tag === "Sequence") sequences.push(block);

    pos = blockEnd;
  }

  return { byId, byUid, sequences };
}

function collectObjectRefs(xml: string): Array<{ tag: string; kind: "id" | "uid"; ref: string }> {
  const out: Array<{ tag: string; kind: "id" | "uid"; ref: string }> = [];
  const re = /<([A-Za-z0-9_.:-]+)[^>]*?\bObject(U)?Ref="([^"]+)"/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml)) !== null) {
    out.push({
      tag: m[1],
      kind: m[2] ? "uid" : "id",
      ref: m[2] ? m[3].toLowerCase() : m[3],
    });
  }
  return out;
}

function resolveRef(
  ref: { kind: "id" | "uid"; ref: string },
  byId: Map<string, PrprojBlock>,
  byUid: Map<string, PrprojBlock>
): PrprojBlock | undefined {
  return ref.kind === "id" ? byId.get(ref.ref) : byUid.get(ref.ref);
}

function extractVideoTracksFromSequence(
  seqBlock: PrprojBlock,
  byId: Map<string, PrprojBlock>,
  byUid: Map<string, PrprojBlock>
): PrprojBlock[] {
  const tracks: PrprojBlock[] = [];
  const seenTrackKeys = new Set<string>();

  // Step 1: Resolve <VideoTrackGroup> from <Sequence> (<TrackGroups>/<TrackGroup>/<Second ObjectRef="..."/>)
  const videoTrackGroups: PrprojBlock[] = [];
  const seqRefs = collectObjectRefs(seqBlock.xml);
  for (const r of seqRefs) {
    const target = resolveRef(r, byId, byUid);
    if (!target) continue;
    if (target.tag === "VideoTrackGroup") {
      videoTrackGroups.push(target);
    } else if (target.tag === "VideoClipTrack") {
      const k = target.id ? `id:${target.id}` : `uid:${target.uid}`;
      if (!seenTrackKeys.has(k)) {
        seenTrackKeys.add(k);
        tracks.push(target);
      }
    }
  }

  // Step 2: Inside each <VideoTrackGroup>, collect <Track ObjectURef/ObjectRef="..."/> -> <VideoClipTrack>
  for (const vtg of videoTrackGroups) {
    const vtgRefs = collectObjectRefs(vtg.xml);
    for (const r of vtgRefs) {
      const target = resolveRef(r, byId, byUid);
      if (!target || target.tag !== "VideoClipTrack") continue;
      const k = target.id ? `id:${target.id}` : `uid:${target.uid}`;
      if (!seenTrackKeys.has(k)) {
        seenTrackKeys.add(k);
        tracks.push(target);
      }
    }
  }

  return tracks;
}

function extractVideoTrackItems(
  trackBlock: PrprojBlock,
  byId: Map<string, PrprojBlock>,
  byUid: Map<string, PrprojBlock>
): Array<{
  block: PrprojBlock;
  startSec: number;
  endSec: number;
  inSec: number;
  outSec: number;
}> {
  const items: Array<{
    block: PrprojBlock;
    startSec: number;
    endSec: number;
    inSec: number;
    outSec: number;
  }> = [];

  const refs = collectObjectRefs(trackBlock.xml);
  for (const r of refs) {
    const b = resolveRef(r, byId, byUid);
    if (!b || b.tag !== "VideoClipTrackItem") continue;
    const startRaw = Number(getSimpleTagValue(b.xml, "Start") || NaN);
    const endRaw = Number(getSimpleTagValue(b.xml, "End") || NaN);
    if (!Number.isFinite(startRaw) || !Number.isFinite(endRaw)) continue;
    const inRaw = Number(getSimpleTagValue(b.xml, "InPoint") || 0);
    const outRaw = Number(getSimpleTagValue(b.xml, "OutPoint") || 0);
    items.push({
      block: b,
      startSec: startRaw / TICKS_PER_SECOND,
      endSec: endRaw / TICKS_PER_SECOND,
      inSec: Number.isFinite(inRaw) ? inRaw / TICKS_PER_SECOND : 0,
      outSec: Number.isFinite(outRaw) ? outRaw / TICKS_PER_SECOND : 0,
    });
  }

  return items;
}

const SKIP_DIFF_TAGS = new Set([
  "Start",
  "End",
  "InPoint",
  "OutPoint",
  "ClipID",
  "FrameRate",
  "OriginalDuration",
  "ModificationState",
  "NextID",
  "CheckSum",
  "SubClipID",
  "TrackItem",
]);

function extractLeafScalars(xml: string, prefix: string): Map<string, string> {
  const out = new Map<string, string>();
  const re = /<([A-Za-z0-9_.:-]+)>([^<]{1,80})<\/\1>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml)) !== null) {
    const tag = m[1];
    if (SKIP_DIFF_TAGS.has(tag)) continue;
    const val = m[2].trim();
    if (!val) continue;
    const k = `${prefix}:${tag}`;
    if (!out.has(k)) out.set(k, val);
  }
  return out;
}

/**
 * Walks up to depth 5 from a VideoClipTrackItem to inspect nested SequenceSource,
 * inner Sequence, inner VideoClipTracks, and candidate camera-angle scalars/refs.
 */
function inspectCutSubgraph(
  itemBlock: PrprojBlock,
  byId: Map<string, PrprojBlock>,
  byUid: Map<string, PrprojBlock>
): {
  nestedSeq?: PrprojBlock;
  nestedSeqName?: string;
  innerTrackRefs: string[];
  scalars: Map<string, string>;
  visitedRefs: Array<{ tag: string; targetTag: string; id?: string; uid?: string }>;
} {
  const scalars = new Map<string, string>();
  const visitedRefs: Array<{ tag: string; targetTag: string; id?: string; uid?: string }> = [];
  const innerTrackRefs: string[] = [];
  let nestedSeq: PrprojBlock | undefined;

  const seen = new Set<string>();
  const queue: Array<{ block: PrprojBlock; depth: number; pathTag: string }> = [
    { block: itemBlock, depth: 0, pathTag: "VCTI" },
  ];

  while (queue.length > 0) {
    const { block, depth, pathTag } = queue.shift()!;
    const key = block.id ? `id:${block.id}` : `uid:${block.uid || pathTag}`;
    if (seen.has(key)) continue;
    seen.add(key);

    if (
      block.tag === "VideoClipTrackItem" ||
      block.tag === "SubClip" ||
      block.tag === "VideoClip" ||
      block.tag === "SequenceSource" ||
      block.tag === "VideoSequenceSource" ||
      block.tag === "MultiCamClip" ||
      /MultiCam|Angle|Track|Component|Source|SubClip|Clip/i.test(block.tag)
    ) {
      const localScalars = extractLeafScalars(block.xml, block.tag);
      for (const [k, v] of localScalars.entries()) {
        if (!scalars.has(k)) scalars.set(k, v);
      }
    }

    if (depth >= 5) continue;

    const refs = collectObjectRefs(block.xml);
    for (const r of refs) {
      const target = resolveRef(r, byId, byUid);
      if (!target) continue;
      visitedRefs.push({ tag: r.tag, targetTag: target.tag, id: target.id, uid: target.uid });

      if (target.tag === "Sequence" && !nestedSeq) {
        nestedSeq = target;
        continue; // Do not walk all inner tracks via generic BFS; extract tracks directly!
      }
      if (target.tag === "VideoClipTrack") {
        if (target.id) innerTrackRefs.push(`id:${target.id}`);
        if (target.uid) innerTrackRefs.push(`uid:${target.uid}`);
        continue;
      }

      if (!/MasterClip|Media|Audio|Sequence/i.test(target.tag)) {
        queue.push({ block: target, depth: depth + 1, pathTag: `${pathTag}.${target.tag}` });
      }
    }
  }

  // Record MasterClip / ClipSource ref IDs on SubClip / VideoClip in scalars too in case Premiere switches Source per angle
  const subClipRef = itemBlock.xml.match(/<SubClip[^>]*\bObjectRef="([^"]+)"/i)?.[1];
  const subClipBlock = subClipRef ? byId.get(subClipRef) : undefined;
  const masterUid = subClipBlock?.xml.match(/<MasterClip[^>]*\bObjectURef="([^"]+)"/i)?.[1];
  if (masterUid) scalars.set("SubClip:MasterClipURef", masterUid.toLowerCase());
  const videoClipRef = subClipBlock?.xml.match(/<Clip[^>]*\bObjectRef="([^"]+)"/i)?.[1];
  const videoClipBlock = videoClipRef ? byId.get(videoClipRef) : undefined;
  const srcRef = videoClipBlock?.xml.match(/<Source[^>]*\bObjectRef="([^"]+)"/i)?.[1];
  if (srcRef) scalars.set("VideoClip:SourceRef", srcRef);

  const nestedSeqName = nestedSeq ? getSimpleTagValue(nestedSeq.xml, "Name") : undefined;
  return { nestedSeq, nestedSeqName, innerTrackRefs, scalars, visitedRefs };
}

export async function resolvePrprojMulticamAngles(
  req: ResolvePrprojMulticamRequest
): Promise<ResolvePrprojMulticamResponse> {
  if (!req.prprojPath) {
    return {
      resolved: false,
      totalQueried: req.cuts.length,
      matchedInPrproj: 0,
      resolvedAngleCount: 0,
      distinctAnglesFound: 0,
      angles: [],
      diagnostic: "Caminho do arquivo .prproj não disponível no Premiere.",
    };
  }

  const rawBuf = await fs.readFile(req.prprojPath);
  const xml =
    rawBuf.length >= 2 && rawBuf[0] === 0x1f && rawBuf[1] === 0x8b
      ? zlib.gunzipSync(rawBuf).toString("utf8")
      : rawBuf.toString("utf8");

  const { byId, byUid, sequences } = indexPremiereDataBlocks(xml);

  const normGuid = (req.sequenceGuid || "").trim().toLowerCase();
  const normName = (req.sequenceName || "").trim().toLowerCase();

  let targetSeq: PrprojBlock | undefined;
  if (normGuid) {
    targetSeq = byUid.get(normGuid);
  }
  if (!targetSeq && normName) {
    targetSeq = sequences.find((s) => (getSimpleTagValue(s.xml, "Name") || "").trim().toLowerCase() === normName);
  }
  if (!targetSeq && normName) {
    targetSeq = sequences.find((s) => (getSimpleTagValue(s.xml, "Name") || "").toLowerCase().includes(normName));
  }

  if (!targetSeq) {
    return {
      resolved: false,
      totalQueried: req.cuts.length,
      matchedInPrproj: 0,
      resolvedAngleCount: 0,
      distinctAnglesFound: 0,
      angles: [],
      diagnostic: `Sequência "${req.sequenceName || req.sequenceGuid || ""}" não encontrada no .prproj salvo.`,
    };
  }

  const sequenceMatchedName = getSimpleTagValue(targetSeq.xml, "Name") || req.sequenceName || "";
  const videoTracks = extractVideoTracksFromSequence(targetSeq, byId, byUid);
  const prprojTrackItemsByTrack = videoTracks.map((vt) => extractVideoTrackItems(vt, byId, byUid));

  const nestedTrackCache = new Map<string, PrprojBlock[]>();
  const cutInspections: Array<{
    query: PrprojCutQuery;
    prprojItem?: { block: PrprojBlock; startSec: number; endSec: number; inSec: number; outSec: number };
    inspection?: ReturnType<typeof inspectCutSubgraph>;
    innerTracks: PrprojBlock[];
  }> = [];

  let matchedInPrproj = 0;

  for (const cut of req.cuts) {
    const trackCandidates =
      cut.trackIndex >= 0 && cut.trackIndex < prprojTrackItemsByTrack.length
        ? prprojTrackItemsByTrack[cut.trackIndex]
        : prprojTrackItemsByTrack.flat();

    let bestItem: (typeof trackCandidates)[number] | undefined;
    let bestErr = 0.08;
    for (const candidate of trackCandidates) {
      const err = Math.abs(candidate.startSec - cut.startSeconds) + Math.abs(candidate.endSec - cut.endSeconds);
      if (err < bestErr) {
        bestErr = err;
        bestItem = candidate;
      }
    }

    if (!bestItem) {
      cutInspections.push({ query: cut, innerTracks: [] });
      continue;
    }

    matchedInPrproj += 1;
    const inspection = inspectCutSubgraph(bestItem.block, byId, byUid);
    let innerTracks: PrprojBlock[] = [];
    if (inspection.nestedSeq) {
      const nKey = inspection.nestedSeq.uid || inspection.nestedSeq.id || "";
      if (nestedTrackCache.has(nKey)) {
        innerTracks = nestedTrackCache.get(nKey)!;
      } else {
        innerTracks = extractVideoTracksFromSequence(inspection.nestedSeq, byId, byUid);
        nestedTrackCache.set(nKey, innerTracks);
      }
    }
    cutInspections.push({ query: cut, prprojItem: bestItem, inspection, innerTracks });
  }

  // Try Strategy 1 (Direct inner track ObjectRef/ObjectURef match) per cut
  const angles: PrprojResolvedCutAngle[] = [];
  const candidateTagBuckets = new Map<string, Set<string>>();

  for (const ci of cutInspections) {
    if (ci.inspection) {
      for (const [k, v] of ci.inspection.scalars.entries()) {
        let bucket = candidateTagBuckets.get(k);
        if (!bucket) {
          bucket = new Set<string>();
          candidateTagBuckets.set(k, bucket);
        }
        bucket.add(v);
      }
    }
  }

  // Identify explicit angle/track selector scalar key across inspected cuts (Strategy 2)
  const explicitKeyPriority = Array.from(candidateTagBuckets.entries())
    .filter(([key, vals]) => {
      if (vals.size < 2 || vals.size > 20) return false;
      if (!/(multicam|selected.*track|active.*track|source.*track|video.*track|trackindex|angle|camera|channel|origchgrp|currentvalue)/i.test(key)) {
        return false;
      }
      // Must look like small non-negative integers (camera/track indices)
      for (const v of vals) {
        const n = Number(v);
        if (!Number.isInteger(n) || n < 0 || n > 32) return false;
      }
      return true;
    })
    .sort((a, b) => {
      const score = (k: string) =>
        /multicam|selected|angle|camera/i.test(k) ? 3 : /track/i.test(k) ? 2 : 1;
      return score(b[0]) - score(a[0]);
    });

  const bestScalarKey = explicitKeyPriority.length > 0 ? explicitKeyPriority[0][0] : undefined;

  // Check if scalar is 0-based or 1-based by checking min across cuts
  let scalarBaseOffset = 0;
  if (bestScalarKey) {
    const nums = Array.from(candidateTagBuckets.get(bestScalarKey) || []).map(Number);
    const maxTracks = cutInspections.reduce((m, c) => Math.max(m, c.innerTracks.length), 0);
    if (nums.length > 0 && Math.min(...nums) >= 1 && maxTracks > 0 && Math.max(...nums) <= maxTracks) {
      scalarBaseOffset = -1;
    }
  }

  let resolvedAngleCount = 0;
  const distinctAngles = new Set<string>();

  for (const ci of cutInspections) {
    if (!ci.prprojItem || !ci.inspection) {
      angles.push({ index: ci.query.index, matched: false });
      continue;
    }

    const nestedUid = ci.inspection.nestedSeq?.uid || ci.inspection.nestedSeq?.id;
    const nestedName = ci.inspection.nestedSeqName;
    const innerTracks = ci.innerTracks;

    let angleIdx: number | undefined;
    let method: string | undefined;

    // Strategy 1: direct inner VideoClipTrack ref inside subgraph
    if (innerTracks.length > 0 && ci.inspection.innerTrackRefs.length > 0) {
      for (let t = 0; t < innerTracks.length; t++) {
        const it = innerTracks[t];
        if (
          (it.id && ci.inspection.innerTrackRefs.includes(`id:${it.id}`)) ||
          (it.uid && ci.inspection.innerTrackRefs.includes(`uid:${it.uid}`))
        ) {
          angleIdx = t;
          method = "direct-track-ref";
          break;
        }
      }
    }

    // Strategy 2: verified explicit multicam/track scalar index
    if (angleIdx === undefined && bestScalarKey) {
      const rawVal = ci.inspection.scalars.get(bestScalarKey);
      if (rawVal !== undefined) {
        const parsed = Number(rawVal) + scalarBaseOffset;
        if (Number.isInteger(parsed) && parsed >= 0 && (innerTracks.length === 0 || parsed < innerTracks.length)) {
          angleIdx = parsed;
          method = `scalar:${bestScalarKey}`;
        }
      }
    }

    if (angleIdx !== undefined) {
      resolvedAngleCount += 1;
      distinctAngles.add(`${nestedUid || ""}:${angleIdx}`);
    }

    angles.push({
      index: ci.query.index,
      matched: true,
      nestedSeqUid: nestedUid,
      nestedSeqName: nestedName,
      angleTrackIndex: angleIdx,
      innerTrackCount: innerTracks.length,
      angleSourceMethod: method,
    });
  }

  const diffKeysPreview = Array.from(candidateTagBuckets.entries())
    .filter(([, vals]) => vals.size >= 2 && vals.size <= 16)
    .slice(0, 6)
    .map(([k, vals]) => `${k}=[${Array.from(vals).slice(0, 5).join(",")}]`)
    .join("; ");

  const resolved =
    matchedInPrproj > 0 &&
    resolvedAngleCount >= Math.max(2, Math.floor(matchedInPrproj * 0.5)) &&
    distinctAngles.size >= 2;

  return {
    resolved,
    totalQueried: req.cuts.length,
    matchedInPrproj,
    resolvedAngleCount,
    distinctAnglesFound: distinctAngles.size,
    sequenceMatchedName,
    angles,
    diagnostic: resolved
      ? `Resolvido via .prproj (${angles.find((a) => a.angleSourceMethod)?.angleSourceMethod || "ref"}) • ${distinctAngles.size} câmeras em ${resolvedAngleCount}/${matchedInPrproj} cortes`
      : `.prproj lido (${matchedInPrproj}/${req.cuts.length} cortes casados na seq "${sequenceMatchedName}" [tracks=${videoTracks.length} itens=${prprojTrackItemsByTrack.map((x) => x.length).join(",") || "0"}], ${distinctAngles.size} ângulo(s), diff=[${diffKeysPreview || "nenhum"}])`,
  };
}
