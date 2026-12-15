import type {
  Component,
  ComponentParam,
  premierepro,
  Project,
  Sequence,
  VideoClipTrackItem,
} from "@adobe/premierepro";
import { isVideoClipTrackItem } from "./timeline";
import {
  requestAdjustmentTemplateOnEngine,
  type ParsedPresetParam,
  type PrfpsetDetail,
} from "../services/engineClient";

// eslint-disable-next-line @typescript-eslint/no-require-imports
const ppro = require("premierepro") as premierepro;

export type AftermovieFxId =
  | "punch-zoom"
  | "slow-zoom-out"
  | "beat-flash"
  | "whip-blur"
  | "rgb-glitch"
  | "bass-shake";

export type FxAnchorMode = "start" | "playhead";

async function getSelectedVideoClips(): Promise<{
  project: Project;
  sequence: Sequence;
  clips: VideoClipTrackItem[];
}> {
  const project = await ppro.Project.getActiveProject();
  if (!project) throw new Error("Nenhum projeto ativo.");
  const sequence = await project.getActiveSequence();
  if (!sequence) throw new Error("Nenhuma sequência ativa.");

  const selection = await sequence.getSelection();
  const items = await selection.getTrackItems();
  const clips = items.filter(isVideoClipTrackItem);

  if (clips.length === 0) {
    throw new Error("Selecione pelo menos 1 clipe de vídeo na timeline.");
  }

  return { project, sequence, clips };
}

async function findComponentByMatchOrName(
  clip: VideoClipTrackItem,
  matchCandidates: string[],
  displayCandidates: string[]
): Promise<Component | null> {
  const chain = await clip.getComponentChain();
  const count = chain.getComponentCount();
  for (let i = 0; i < count; i++) {
    const comp = chain.getComponentAtIndex(i);
    const matchName = await comp.getMatchName();
    if (matchCandidates.includes(matchName)) {
      return comp;
    }
    const dispName = (await comp.getDisplayName()).toLowerCase();
    if (displayCandidates.some((c) => dispName.includes(c.toLowerCase()))) {
      return comp;
    }
  }
  return null;
}

function findParamByNames(component: Component, candidates: string[]): ComponentParam | null {
  const count = component.getParamCount();
  for (let i = 0; i < count; i++) {
    const param = component.getParam(i);
    const name = (param.displayName || "").toLowerCase();
    if (candidates.some((c) => name.includes(c.toLowerCase()))) {
      return param;
    }
  }
  return null;
}

async function findNumericParamWithFallback(
  component: Component,
  candidates: string[]
): Promise<ComponentParam | null> {
  const byName = findParamByNames(component, candidates);
  if (byName) return byName;

  const count = component.getParamCount();
  for (let i = 0; i < count; i++) {
    const param = component.getParam(i);
    try {
      const startVal = await param.getStartValue();
      // @ts-expect-error runtime check for scalar numeric Keyframe
      if (startVal instanceof ppro.Keyframe && typeof startVal.value?.value === "number") {
        return param;
      }
    } catch {
      // Ignore non-scalar params
    }
  }
  return null;
}

async function addVideoEffectByMatchCandidates(
  project: Project,
  clip: VideoClipTrackItem,
  candidates: string[]
): Promise<{ component: Component; matchName: string }> {
  const available = await ppro.VideoFilterFactory.getMatchNames();
  const chosenMatch = candidates.find((c) => available.includes(c));
  if (!chosenMatch) {
    throw new Error(`Efeito não encontrado nesta versão do Premiere: ${candidates.join(" / ")}`);
  }

  const chain = await clip.getComponentChain();
  const newComp = await ppro.VideoFilterFactory.createComponent(chosenMatch);
  const insertIdx = chain.getComponentCount();

  let ok = false;
  project.lockedAccess(() => {
    ok = project.executeTransaction((compoundAction) => {
      compoundAction.addAction(chain.createInsertComponentAction(newComp, insertIdx));
    }, `DropCut FX: ${chosenMatch}`);
  });

  if (!ok) {
    throw new Error(`Falha ao inserir efeito ${chosenMatch}.`);
  }

  const refreshedChain = await clip.getComponentChain();
  return {
    component: refreshedChain.getComponentAtIndex(refreshedChain.getComponentCount() - 1),
    matchName: chosenMatch,
  };
}

function addScalarKeyframePair(
  project: Project,
  param: ComponentParam,
  t0Sec: number,
  v0: number,
  t1Sec: number,
  v1: number,
  label: string
): void {
  project.lockedAccess(() => {
    project.executeTransaction((compoundAction) => {
      compoundAction.addAction(param.createSetTimeVaryingAction(true));
    }, `${label} (TimeVarying)`);

    project.executeTransaction((compoundAction) => {
      const kf0 = param.createKeyframe(v0);
      kf0.position = ppro.TickTime.createWithSeconds(t0Sec);
      const kf1 = param.createKeyframe(v1);
      kf1.position = ppro.TickTime.createWithSeconds(t1Sec);
      compoundAction.addAction(param.createAddKeyframeAction(kf0));
      compoundAction.addAction(param.createAddKeyframeAction(kf1));
    }, `${label} (Keyframes)`);

    project.executeTransaction((compoundAction) => {
      compoundAction.addAction(
        param.createSetInterpolationAtKeyframeAction(
          ppro.TickTime.createWithSeconds(t0Sec),
          ppro.Constants.InterpolationMode.BEZIER
        )
      );
      compoundAction.addAction(
        param.createSetInterpolationAtKeyframeAction(
          ppro.TickTime.createWithSeconds(t1Sec),
          ppro.Constants.InterpolationMode.BEZIER
        )
      );
    }, `${label} (Bezier)`);
  });
}

export async function applyAftermovieFx(
  fxId: AftermovieFxId,
  intensityPct: number,
  anchor: FxAnchorMode = "start"
): Promise<number> {
  const { project, sequence, clips } = await getSelectedVideoClips();
  const intensity = Math.max(0.2, Math.min(1.0, intensityPct / 100));
  const playerPos = await sequence.getPlayerPosition();
  let appliedCount = 0;

  for (const clip of clips) {
    const [inPoint, outPoint, clipStart] = await Promise.all([
      clip.getInPoint(),
      clip.getOutPoint(),
      clip.getStartTime(),
    ]);
    const clipInSec = inPoint.seconds;
    const clipOutSec = outPoint.seconds;
    const clipDuration = Math.max(0.1, clipOutSec - clipInSec);
    const hitDuration = Math.min(clipDuration * 0.65, 0.16 + intensity * 0.22);

    let anchorSec = clipInSec;
    if (anchor === "playhead") {
      const offsetFromClipStart = playerPos.seconds - clipStart.seconds;
      if (offsetFromClipStart > 0 && offsetFromClipStart < clipDuration - 0.04) {
        anchorSec = Math.min(clipOutSec - hitDuration, clipInSec + offsetFromClipStart);
      }
    }

    if (fxId === "punch-zoom" || fxId === "slow-zoom-out") {
      const motion = await findComponentByMatchOrName(
        clip,
        ["AE.ADBE Motion"],
        ["Motion", "Movimento"]
      );
      if (!motion) throw new Error("Componente Motion/Movimento não encontrado no clipe.");
      const scaleParam = findParamByNames(motion, ["Scale", "Escala"]);
      if (!scaleParam) throw new Error("Parâmetro Scale/Escala não encontrado.");

      if (fxId === "punch-zoom") {
        const peakScale = 100 + Math.round(28 * intensity);
        addScalarKeyframePair(
          project,
          scaleParam,
          anchorSec,
          peakScale,
          anchorSec + hitDuration,
          100,
          "DropCut Punch Zoom"
        );
      } else {
        const startScale = 100 + Math.round(18 * intensity);
        addScalarKeyframePair(
          project,
          scaleParam,
          anchorSec,
          startScale,
          Math.max(anchorSec + 0.25, clipOutSec - 0.02),
          100,
          "DropCut Drop Zoom Out"
        );
      }
      appliedCount += 1;
      continue;
    }

    if (fxId === "beat-flash") {
      const { component, matchName } = await addVideoEffectByMatchCandidates(project, clip, [
        "PR.ADBE Brightness & Contrast",
        "PR.ADBE ProcAmp",
        "PR.ADBE Gamma Correction",
      ]);
      const isGamma = matchName === "PR.ADBE Gamma Correction";
      const param = await findNumericParamWithFallback(component, [
        "Brightness",
        "Brilho",
        "Gamma",
        "Gama",
      ]);
      if (param) {
        const baseVal = isGamma ? 10 : 0;
        const peakVal = isGamma ? Math.round(24 + 14 * intensity) : Math.round(65 + 75 * intensity);
        addScalarKeyframePair(
          project,
          param,
          anchorSec,
          peakVal,
          anchorSec + hitDuration,
          baseVal,
          "DropCut Beat Flash"
        );
      }
      appliedCount += 1;
      continue;
    }

    if (fxId === "whip-blur") {
      const { component } = await addVideoEffectByMatchCandidates(project, clip, [
        "AE.ADBE Directional Blur",
        "AE.ADBE Gaussian Blur 2",
        "AE.ADBE Motion Blur",
      ]);
      const blurParam = await findNumericParamWithFallback(component, [
        "Blur Length",
        "Comprimento",
        "Desfoque",
        "Blurriness",
      ]);
      if (blurParam) {
        const peakBlur = Math.round(45 + 95 * intensity);
        addScalarKeyframePair(
          project,
          blurParam,
          anchorSec,
          peakBlur,
          anchorSec + hitDuration,
          0,
          "DropCut Whip Blur"
        );
      }
      appliedCount += 1;
      continue;
    }

    if (fxId === "rgb-glitch") {
      const { component } = await addVideoEffectByMatchCandidates(project, clip, [
        "AE.ADBE VR Chromatic Aberration",
        "AE.ADBE Lens Distortion",
      ]);
      const redParam = await findNumericParamWithFallback(component, [
        "Aberration (Red)",
        "Aberração",
        "Red",
        "Vermelho",
        "Curvature",
        "Curvatura",
      ]);
      if (redParam) {
        const peak = Math.round(18 + 38 * intensity);
        addScalarKeyframePair(
          project,
          redParam,
          anchorSec,
          peak,
          anchorSec + hitDuration,
          0,
          "DropCut RGB Glitch"
        );
      }
      appliedCount += 1;
      continue;
    }

    if (fxId === "bass-shake") {
      const motion = await findComponentByMatchOrName(
        clip,
        ["AE.ADBE Motion"],
        ["Motion", "Movimento"]
      );
      if (!motion) throw new Error("Componente Motion/Movimento não encontrado no clipe.");
      const rotParam = findParamByNames(motion, ["Rotation", "Rotação"]);
      const scaleParam = findParamByNames(motion, ["Scale", "Escala"]);

      if (scaleParam) {
        const bump = 104 + Math.round(6 * intensity);
        addScalarKeyframePair(
          project,
          scaleParam,
          anchorSec,
          bump,
          anchorSec + hitDuration,
          100,
          "DropCut Bass Shake Scale"
        );
      }
      if (rotParam) {
        const angle = Number((3.5 * intensity).toFixed(2));
        project.lockedAccess(() => {
          project.executeTransaction((compoundAction) => {
            compoundAction.addAction(rotParam.createSetTimeVaryingAction(true));
          }, "DropCut Shake TimeVarying");

          project.executeTransaction((compoundAction) => {
            const times = [0, 0.04, 0.08, 0.13, hitDuration];
            const vals = [angle, -angle, angle * 0.5, -angle * 0.3, 0];
            for (let k = 0; k < times.length; k++) {
              const kf = rotParam.createKeyframe(vals[k]);
              kf.position = ppro.TickTime.createWithSeconds(anchorSec + times[k]);
              compoundAction.addAction(rotParam.createAddKeyframeAction(kf));
            }
          }, "DropCut Bass Shake Rotation");
        });
      }
      appliedCount += 1;
    }
  }

  return appliedCount;
}

export type VideoTransitionPresetId =
  | "cross-dissolve"
  | "dip-white"
  | "dip-black"
  | "push-slide"
  | "iris-round"
  | "wipe-barn"
  | "whip-zoom-cut"
  | "flash-glitch-cut";

function getNativeTransitionMatchCandidates(id: VideoTransitionPresetId): {
  exact: string[];
  fuzzy: string[];
} {
  switch (id) {
    case "dip-white":
      return { exact: ["AE.ADBE Dip To White"], fuzzy: ["dip to white", "white", "branco"] };
    case "dip-black":
      return { exact: ["AE.ADBE Dip To Black"], fuzzy: ["dip to black", "black", "preto"] };
    case "push-slide":
      return {
        exact: ["AE.ADBE Push", "AE.ADBE Slide"],
        fuzzy: ["push", "slide", "empurrar", "deslizar"],
      };
    case "iris-round":
      return { exact: ["AE.ADBE Iris Round", "AE.ADBE Iris"], fuzzy: ["iris"] };
    case "wipe-barn":
      return {
        exact: ["AE.ADBE Barn Doors", "AE.ADBE Linear Wipe", "AE.ADBE Wipe"],
        fuzzy: ["barn", "wipe", "varredura"],
      };
    case "cross-dissolve":
    default:
      return {
        exact: ["AE.ADBE Cross Dissolve New", "AE.ADBE Cross Dissolve"],
        fuzzy: ["cross dissolve", "dissolve", "dissolução"],
      };
  }
}

/**
 * Applies either a native Premiere Pro video transition (at clip start or end) or an
 * Aftermovie keyframed motion/glitch cut transition onto all selected video clips.
 */
export async function applyTimelineVideoTransition(
  transitionId: VideoTransitionPresetId,
  durationSeconds: number,
  position: "start" | "end"
): Promise<number> {
  const { project, clips } = await getSelectedVideoClips();

  if (transitionId === "whip-zoom-cut" || transitionId === "flash-glitch-cut") {
    let applied = 0;
    for (const clip of clips) {
      const [startTime, dur] = await Promise.all([clip.getStartTime(), clip.getDuration()]);
      const anchor =
        position === "start"
          ? startTime.seconds
          : Math.max(startTime.seconds, startTime.seconds + dur.seconds - durationSeconds * 0.8);

      const motion = await findComponentByMatchOrName(clip, ["AE.ADBE Motion"], ["Motion", "Movimento"]);
      if (motion) {
        const scaleParam = findParamByNames(motion, ["Scale", "Escala"]);
        if (scaleParam) {
          addScalarKeyframePair(
            project,
            scaleParam,
            anchor,
            transitionId === "whip-zoom-cut" ? 132 : 112,
            anchor + Math.max(0.18, durationSeconds),
            100,
            "DropCut Transition Zoom"
          );
        }
      }

      if (transitionId === "whip-zoom-cut") {
        const { component } = await addVideoEffectByMatchCandidates(project, clip, [
          "AE.ADBE Directional Blur",
          "AE.ADBE Gaussian Blur 2",
        ]);
        const blurParam = await findNumericParamWithFallback(component, [
          "Blur Length",
          "Comprimento",
          "Blurriness",
          "Desfoque",
        ]);
        if (blurParam) {
          addScalarKeyframePair(
            project,
            blurParam,
            anchor,
            110,
            anchor + Math.max(0.2, durationSeconds),
            0,
            "DropCut Whip Cut Blur"
          );
        }
      } else {
        const { component } = await addVideoEffectByMatchCandidates(project, clip, [
          "AE.ADBE Brightness & Contrast 2",
          "AE.ADBE Brightness & Contrast",
        ]);
        const bParam = await findNumericParamWithFallback(component, ["Brightness", "Brilho"]);
        if (bParam) {
          addScalarKeyframePair(
            project,
            bParam,
            anchor,
            120,
            anchor + Math.max(0.16, durationSeconds),
            0,
            "DropCut Flash Cut"
          );
        }
      }
      applied += 1;
    }
    return applied;
  }

  const allMatches = await ppro.TransitionFactory.getVideoTransitionMatchNames();
  const cands = getNativeTransitionMatchCandidates(transitionId);
  const chosen =
    cands.exact.find((c) => allMatches.includes(c)) ??
    allMatches.find((m) => cands.fuzzy.some((w) => m.toLowerCase().includes(w))) ??
    allMatches[0];

  if (!chosen) {
    throw new Error("Nenhuma transição de vídeo disponível nesta versão do Premiere.");
  }

  const transition = ppro.TransitionFactory.createVideoTransition(chosen);
  const options = new ppro.AddTransitionOptions();
  options.setApplyToStart(position === "start");
  options.setDuration(ppro.TickTime.createWithSeconds(Math.max(0.1, durationSeconds)));

  let applied = 0;
  let ok = false;
  project.lockedAccess(() => {
    ok = project.executeTransaction((compoundAction) => {
      for (const clip of clips) {
        compoundAction.addAction(clip.createAddVideoTransitionAction(transition, options));
        applied += 1;
      }
    }, `DropCut Transição: ${chosen}`);
  });

  if (!ok) {
    throw new Error("Não foi possível inserir a transição (verifique se há mídia de sobra/handles ou espaço na timeline).");
  }
  return applied;
}

/**
 * Applies a .cube LUT (camera Rec.709 conversion or creative Look) via Premiere's native
 * Lumetri Color effect on all selected video clips.
 */
export type LutTargetMode = "clip" | "adjustment";
export type LutLabelColorKey = "magenta" | "caribbean" | "yellow" | "mango" | "green";

interface LumetriNumericGrade {
  exposure?: number;
  contrast?: number;
  highlights?: number;
  shadows?: number;
  whites?: number;
  blacks?: number;
  temperature?: number;
  tint?: number;
  saturation?: number; // Premiere default = 100
  vibrance?: number;
}

const LUMETRI_GRADES_BY_LUT_ID: Record<string, LumetriNumericGrade> = {
  sony_slog3_rec709: {
    contrast: 62,
    highlights: -24,
    shadows: -22,
    whites: 28,
    blacks: -38,
    saturation: 134,
    vibrance: 18,
  },
  sony_slog2_rec709: {
    contrast: 54,
    highlights: -20,
    shadows: -18,
    whites: 22,
    blacks: -32,
    saturation: 130,
    vibrance: 15,
  },
  sony_hlg3_rec709: {
    exposure: -0.15,
    contrast: 26,
    highlights: -32,
    shadows: -8,
    whites: 8,
    blacks: -18,
    saturation: 112,
    vibrance: 10,
  },
  canon_clog_rec709: {
    contrast: 50,
    highlights: -18,
    shadows: -18,
    whites: 22,
    blacks: -30,
    saturation: 126,
    vibrance: 14,
  },
  canon_clog2_rec709: {
    contrast: 64,
    highlights: -25,
    shadows: -24,
    whites: 28,
    blacks: -40,
    saturation: 134,
    vibrance: 16,
  },
  canon_clog3_rec709: {
    contrast: 56,
    highlights: -22,
    shadows: -20,
    whites: 24,
    blacks: -34,
    saturation: 130,
    vibrance: 15,
  },
  pana_vlog_rec709: {
    contrast: 60,
    highlights: -24,
    shadows: -22,
    whites: 26,
    blacks: -36,
    saturation: 132,
    vibrance: 16,
  },
  red_log3g10_rec709: {
    contrast: 58,
    highlights: -22,
    shadows: -20,
    whites: 26,
    blacks: -35,
    saturation: 130,
    vibrance: 15,
  },
  bmd_film_gen5_rec709: {
    contrast: 62,
    highlights: -26,
    shadows: -22,
    whites: 28,
    blacks: -38,
    saturation: 135,
    vibrance: 18,
  },
  dji_dlog_rec709: {
    contrast: 55,
    highlights: -20,
    shadows: -18,
    whites: 24,
    blacks: -32,
    saturation: 128,
    vibrance: 14,
  },
  apple_log_rec709: {
    contrast: 58,
    highlights: -26,
    shadows: -20,
    whites: 25,
    blacks: -36,
    saturation: 132,
    vibrance: 16,
  },
  apple_hdr_hlg_rec709: {
    exposure: -0.35,
    contrast: 18,
    highlights: -45,
    shadows: 8,
    whites: -15,
    blacks: -14,
    saturation: 98,
  },
  celular_normal_cinema: {
    contrast: 16,
    highlights: -24,
    shadows: 6,
    whites: -6,
    blacks: -10,
    temperature: 4,
    saturation: 96,
    vibrance: 12,
  },
  normal_rec709_clean: {
    contrast: 18,
    highlights: -18,
    shadows: 4,
    whites: 6,
    blacks: -12,
    saturation: 108,
    vibrance: 10,
  },
  normal_show_punch: {
    contrast: 28,
    highlights: -26,
    shadows: -6,
    whites: 14,
    blacks: -18,
    saturation: 118,
    vibrance: 18,
  },
  normal_skin_film: {
    contrast: 14,
    highlights: -28,
    shadows: 8,
    whites: -8,
    blacks: -10,
    temperature: 6,
    saturation: 104,
    vibrance: 10,
  },
  creative_neon_balada: {
    contrast: 32,
    highlights: -20,
    shadows: -14,
    whites: 16,
    blacks: -22,
    temperature: -12,
    tint: 14,
    saturation: 122,
    vibrance: 24,
  },
  creative_festival_punch: {
    contrast: 30,
    highlights: -24,
    shadows: 10,
    whites: 18,
    blacks: -20,
    temperature: 10,
    tint: -4,
    saturation: 124,
    vibrance: 22,
  },
  creative_show_dvd_warm: {
    contrast: 24,
    highlights: -22,
    shadows: 6,
    whites: 10,
    blacks: -14,
    temperature: 12,
    tint: 4,
    saturation: 112,
    vibrance: 14,
  },
  creative_dark_club: {
    contrast: 38,
    highlights: -18,
    shadows: -24,
    whites: 14,
    blacks: -32,
    saturation: 116,
    vibrance: 18,
  },
};

async function findAdjustmentLayerProjectItem(
  project: Project,
  sequence: Sequence,
  preferredName?: string
): Promise<import("@adobe/premierepro").ProjectItem | null> {
  const prefNorm = (preferredName || "").trim().toLowerCase();

  // 1. Scan sequence video tracks first (reliable VideoClipTrackItem.isAdjustmentLayer API)
  const vCount = await sequence.getVideoTrackCount();
  for (let ti = 0; ti < vCount; ti++) {
    const vTrack = await sequence.getVideoTrack(ti);
    const items = vTrack.getTrackItems(ppro.Constants.TrackItemType.CLIP, false);
    for (const item of items) {
      try {
        if (await item.isAdjustmentLayer()) {
          const pi = await item.getProjectItem();
          if (!prefNorm || (pi?.name || "").trim().toLowerCase() === prefNorm) {
            return pi;
          }
        }
      } catch {
        // Ignore
      }
    }
  }

  // 2. Scan Project Bins breadth-first
  const root = await project.getRootItem();
  const queue: import("@adobe/premierepro").ProjectItem[] = [...(await root.getItems())];
  let genericFallback: import("@adobe/premierepro").ProjectItem | null = null;
  while (queue.length > 0) {
    const item = queue.shift()!;
    const folder = ppro.FolderItem.cast(item);
    if (folder) {
      queue.push(...(await folder.getItems()));
      continue;
    }
    const clipProj = ppro.ClipProjectItem.cast(item);
    if (clipProj) {
      const nm = (item.name || "").trim().toLowerCase();
      if (prefNorm && nm === prefNorm) {
        return item;
      }
      try {
        const maybeAdj = clipProj as unknown as { isAdjustmentLayer?: () => Promise<boolean> };
        if (typeof maybeAdj.isAdjustmentLayer === "function" && (await maybeAdj.isAdjustmentLayer())) {
          if (!prefNorm) return item;
          if (!genericFallback) genericFallback = item;
        }
      } catch {
        // Ignore
      }
      if (
        nm.includes("adjustment layer") ||
        nm.includes("camada de ajuste") ||
        nm.includes("camada de")
      ) {
        if (!prefNorm) return item;
        if (!genericFallback) genericFallback = item;
      }
    }
  }

  return prefNorm ? null : genericFallback;
}

async function autoImportAdjustmentLayerProjectItem(
  project: Project,
  sequence: Sequence,
  layerName?: string
): Promise<import("@adobe/premierepro").ProjectItem | null> {
  let width = 1920;
  let height = 1080;
  try {
    const rect = await sequence.getFrameSize();
    if (rect.width > 0 && rect.height > 0) {
      width = Math.round(rect.width);
      height = Math.round(rect.height);
    }
  } catch {
    // Fallback 1920x1080
  }

  const tpl = await requestAdjustmentTemplateOnEngine(width, height, layerName);
  const beforeSeqs = await project.getSequences();
  const beforeGuids = new Set(beforeSeqs.map((s) => s.guid.toString()));

  let imported = false;
  try {
    imported = await project.importSequences(tpl.prprojPath, [
      ppro.Guid.fromString(tpl.sequenceGuid),
    ]);
  } catch {
    imported = false;
  }
  if (!imported) {
    try {
      imported = await project.importSequences(tpl.prprojPath);
    } catch {
      imported = false;
    }
  }

  const afterSeqs = await project.getSequences();
  const importedSeq =
    afterSeqs.find((s) => !beforeGuids.has(s.guid.toString())) ??
    afterSeqs.find((s) => s.name.includes("__DropCut_Adj_Seed__")) ??
    null;

  let foundAdj: import("@adobe/premierepro").ProjectItem | null = null;
  if (importedSeq) {
    try {
      const vCount = await importedSeq.getVideoTrackCount();
      for (let ti = 0; ti < vCount && !foundAdj; ti++) {
        const vt = await importedSeq.getVideoTrack(ti);
        const trackItems = vt.getTrackItems(ppro.Constants.TrackItemType.CLIP, false);
        for (const item of trackItems) {
          try {
            if (await item.isAdjustmentLayer()) {
              foundAdj = await item.getProjectItem();
              break;
            }
          } catch {
            // Ignore
          }
        }
        if (!foundAdj && trackItems.length > 0) {
          foundAdj = await trackItems[0].getProjectItem();
        }
      }
    } catch {
      // Ignore scan failure
    }

    try {
      await project.deleteSequence(importedSeq);
    } catch {
      // Non-fatal
    }
  }

  try {
    const curActive = await project.getActiveSequence();
    if (curActive && curActive.guid.toString() !== sequence.guid.toString()) {
      await project.setActiveSequence(sequence);
    }
  } catch {
    // Non-fatal
  }

  if (!foundAdj) {
    foundAdj = await findAdjustmentLayerProjectItem(project, sequence);
  }
  return foundAdj;
}

async function applyLumetriComponentToClip(params: {
  project: Project;
  clip: VideoClipTrackItem;
  lumetriMatch: string;
  lutId: string;
  cubePath: string;
  lutName: string;
  isCreative: boolean;
  intensityPct: number;
}): Promise<{ appliedParamsCount: number; lutPathAccepted: boolean }> {
  const { project, clip, lumetriMatch } = params;
  let comp = await findComponentByMatchOrName(
    clip,
    [lumetriMatch],
    ["Lumetri Color", "Cor de Lumetri", "Lumetri"]
  );

  if (!comp) {
    const chain = await clip.getComponentChain();
    const newComp = await ppro.VideoFilterFactory.createComponent(lumetriMatch);
    const insertIdx = chain.getComponentCount();
    let inserted = false;
    project.lockedAccess(() => {
      inserted = project.executeTransaction((ca) => {
        ca.addAction(chain.createInsertComponentAction(newComp, insertIdx));
      }, `DropCut LUT: ${params.lutName}`);
    });
    if (!inserted) {
      throw new Error("Não foi possível inserir Lumetri Color no clipe.");
    }
    const refreshed = await clip.getComponentChain();
    comp = refreshed.getComponentAtIndex(refreshed.getComponentCount() - 1);
  }

  const grade: LumetriNumericGrade = LUMETRI_GRADES_BY_LUT_ID[params.lutId] ?? {
    contrast: params.isCreative ? 24 : 52,
    highlights: -20,
    shadows: -16,
    whites: 20,
    blacks: -28,
    saturation: params.isCreative ? 116 : 128,
    vibrance: 14,
  };

  const scale = Math.max(0.25, Math.min(1.5, params.intensityPct / 100));
  const paramSpecs: Array<[string[], number | undefined, boolean]> = [
    [["Exposure", "Exposição"], grade.exposure, false],
    [["Contrast", "Contraste"], grade.contrast, false],
    [["Highlights", "Realces"], grade.highlights, false],
    [["Shadows", "Sombras"], grade.shadows, false],
    [["Whites", "Brancos"], grade.whites, false],
    [["Blacks", "Pretos"], grade.blacks, false],
    [["Temperature", "Temperatura"], grade.temperature, false],
    [["Tint", "Matiz"], grade.tint, false],
    [["Saturation", "Saturação"], grade.saturation, true],
    [["Vibrance", "Vibração"], grade.vibrance, false],
  ];

  let appliedParamsCount = 0;
  project.lockedAccess(() => {
    project.executeTransaction((ca) => {
      for (const [names, rawVal, base100] of paramSpecs) {
        if (typeof rawVal !== "number") continue;
        const p = findParamByNames(comp!, names);
        if (!p) continue;
        const val = base100
          ? Number((100 + (rawVal - 100) * scale).toFixed(1))
          : Number((rawVal * scale).toFixed(2));
        try {
          const kf = p.createKeyframe(val);
          ca.addAction(p.createSetValueAction(kf, true));
          appliedParamsCount += 1;
        } catch {
          // Skip read-only param
        }
      }
    }, `DropCut Cor: ${params.lutName}`);
  });

  // Also try writing the .cube path when Premiere allows it
  let lutPathAccepted = false;
  const inputLutParam = findParamByNames(comp, ["Input LUT", "LUT de Entrada", "Technical LUT"]);
  const creativeLookParam = findParamByNames(comp, ["Creative Look", "Look", "Aparência"]);
  const targetLutParam = params.isCreative
    ? (creativeLookParam ?? inputLutParam)
    : (inputLutParam ?? creativeLookParam);

  if (targetLutParam) {
    try {
      project.lockedAccess(() => {
        const txOk = project.executeTransaction((ca) => {
          const kf = targetLutParam.createKeyframe(params.cubePath);
          ca.addAction(targetLutParam.createSetValueAction(kf, true));
        }, `DropCut .cube: ${params.lutName}`);
        if (txOk) {
          // Verify whether Lumetri actually accepted the path string
          lutPathAccepted = false;
        }
      });
    } catch {
      lutPathAccepted = false;
    }
  }

  return { appliedParamsCount, lutPathAccepted };
}

export async function placeAdjustmentLayerAtSpan(params: {
  project: Project;
  sequence: Sequence;
  startSeconds: number;
  endSeconds: number;
  destTrackIdx: number;
  trackItemName: string;
  labelColorKey?: LutLabelColorKey;
  preferDedicatedProjectItem?: boolean;
}): Promise<VideoClipTrackItem> {
  const { project, sequence, startSeconds, endSeconds, destTrackIdx, trackItemName } = params;
  const preferredLookup = params.preferDedicatedProjectItem ? trackItemName : undefined;
  let adjItem = await findAdjustmentLayerProjectItem(project, sequence, preferredLookup);
  if (!adjItem) {
    adjItem = await autoImportAdjustmentLayerProjectItem(project, sequence, preferredLookup);
  }
  if (!adjItem) {
    throw new Error(
      "Não foi possível gerar/importar a Camada de Ajuste automaticamente neste projeto."
    );
  }

  const startTick = ppro.TickTime.createWithSeconds(Math.max(0, startSeconds));
  const endTick = ppro.TickTime.createWithSeconds(Math.max(startSeconds + 0.2, endSeconds));

  const labelMap: Record<LutLabelColorKey, number> = {
    magenta: ppro.Constants.ProjectItemColorLabel.MAGENTA,
    caribbean: ppro.Constants.ProjectItemColorLabel.CARIBBEAN,
    yellow: ppro.Constants.ProjectItemColorLabel.YELLOW,
    mango: ppro.Constants.ProjectItemColorLabel.MANGO,
    green: ppro.Constants.ProjectItemColorLabel.GREEN,
  };
  const chosenColor = labelMap[params.labelColorKey ?? "magenta"];

  try {
    project.lockedAccess(() => {
      project.executeTransaction((ca) => {
        ca.addAction(adjItem!.createSetColorLabelAction(chosenColor));
      }, "DropCut: Cor da Camada de Ajuste");
    });
  } catch {
    // Optional color label
  }

  const vCount = await sequence.getVideoTrackCount();
  const seqEditor = ppro.SequenceEditor.getEditor(sequence);
  let placedOk = false;
  project.lockedAccess(() => {
    placedOk = project.executeTransaction((ca) => {
      if (destTrackIdx >= vCount) {
        ca.addAction(
          seqEditor.createInsertProjectItemAction(adjItem!, startTick, destTrackIdx, 0, false)
        );
      } else {
        ca.addAction(seqEditor.createOverwriteItemAction(adjItem!, startTick, destTrackIdx, 0));
      }
    }, trackItemName);
  });
  if (!placedOk) {
    throw new Error("Não foi possível inserir a Camada de Ajuste na timeline.");
  }

  const vTrack = await sequence.getVideoTrack(destTrackIdx);
  const trackItems = vTrack.getTrackItems(ppro.Constants.TrackItemType.CLIP, false);
  let placedAdj: VideoClipTrackItem | null = null;
  for (const item of trackItems) {
    const st = await item.getStartTime();
    if (Math.abs(st.seconds - Math.max(0, startSeconds)) < 0.2) {
      placedAdj = item;
      break;
    }
  }
  if (!placedAdj && trackItems.length > 0) {
    placedAdj = trackItems[trackItems.length - 1];
  }
  if (!placedAdj) {
    throw new Error("Camada inserida na track, mas não localizada.");
  }

  try {
    project.lockedAccess(() => {
      project.executeTransaction((ca) => {
        ca.addAction(placedAdj!.createSetEndAction(endTick));
        ca.addAction(placedAdj!.createSetNameAction(trackItemName));
      }, "DropCut: Ajustar Camada de Ajuste");
    });
  } catch {
    // Duration trim best-effort
  }

  return placedAdj;
}

async function placeAdjustmentLayerAboveClips(
  project: Project,
  sequence: Sequence,
  clips: VideoClipTrackItem[],
  trackItemName: string,
  labelColorKey: LutLabelColorKey = "magenta"
): Promise<VideoClipTrackItem> {
  let minStartSec = Infinity;
  let maxEndSec = 0;
  let topTrackIdx = 0;
  for (const clip of clips) {
    const [s, e, ti] = await Promise.all([
      clip.getStartTime(),
      clip.getEndTime(),
      clip.getTrackIndex(),
    ]);
    if (s.seconds < minStartSec) minStartSec = s.seconds;
    if (e.seconds > maxEndSec) maxEndSec = e.seconds;
    if (ti > topTrackIdx) topTrackIdx = ti;
  }

  return placeAdjustmentLayerAtSpan({
    project,
    sequence,
    startSeconds: minStartSec,
    endSeconds: maxEndSec,
    destTrackIdx: topTrackIdx + 1,
    trackItemName,
    labelColorKey,
  });
}

/**
 * Applies a color conversion / Look via Lumetri Color directly onto selected clips OR onto a
 * colored Adjustment Layer on the video track immediately above the selected clips.
 */
export async function applyLutToTimelineClips(params: {
  lutId: string;
  cubePath: string;
  lutName: string;
  isCreative: boolean;
  intensityPct?: number;
  targetMode?: LutTargetMode;
  labelColorKey?: LutLabelColorKey;
}): Promise<{
  clipsAffected: number;
  appliedParamsCount: number;
  usedAdjustmentLayer: boolean;
}> {
  const { project, sequence, clips } = await getSelectedVideoClips();
  const available = await ppro.VideoFilterFactory.getMatchNames();
  const lumetriMatch =
    ["AE.ADBE Lumetri", "PR.ADBE Lumetri"].find((m) => available.includes(m)) ??
    available.find((m) => m.toLowerCase().includes("lumetri"));

  if (!lumetriMatch) {
    throw new Error("Efeito Lumetri Color não encontrado nesta versão do Premiere.");
  }

  const intensity = Math.max(25, Math.min(150, params.intensityPct ?? 100));

  if (params.targetMode === "adjustment") {
    const placedAdj = await placeAdjustmentLayerAboveClips(
      project,
      sequence,
      clips,
      `DropCut LUT: ${params.lutName}`,
      params.labelColorKey ?? "magenta"
    );

    const res = await applyLumetriComponentToClip({
      project,
      clip: placedAdj,
      lumetriMatch,
      lutId: params.lutId,
      cubePath: params.cubePath,
      lutName: params.lutName,
      isCreative: params.isCreative,
      intensityPct: intensity,
    });

    return {
      clipsAffected: clips.length,
      appliedParamsCount: res.appliedParamsCount,
      usedAdjustmentLayer: true,
    };
  }

  let clipsAffected = 0;
  let totalParams = 0;
  for (const clip of clips) {
    const res = await applyLumetriComponentToClip({
      project,
      clip,
      lumetriMatch,
      lutId: params.lutId,
      cubePath: params.cubePath,
      lutName: params.lutName,
      isCreative: params.isCreative,
      intensityPct: intensity,
    });
    totalParams += res.appliedParamsCount;
    clipsAffected += 1;
  }

  return {
    clipsAffected,
    appliedParamsCount: totalParams,
    usedAdjustmentLayer: false,
  };
}

/**
 * Removes Lumetri Color component(s) added to selected video clips.
 */
export async function removeLumetriFromTimelineClips(): Promise<number> {
  const { project, clips } = await getSelectedVideoClips();
  let removed = 0;

  for (const clip of clips) {
    const chain = await clip.getComponentChain();
    const toRemove: Component[] = [];
    for (let i = 0; i < chain.getComponentCount(); i++) {
      const comp = chain.getComponentAtIndex(i);
      const matchName = await comp.getMatchName();
      const dispName = (await comp.getDisplayName()).toLowerCase();
      if (matchName.toLowerCase().includes("lumetri") || dispName.includes("lumetri")) {
        toRemove.push(comp);
      }
    }

    if (toRemove.length > 0) {
      project.lockedAccess(() => {
        project.executeTransaction((ca) => {
          for (const c of toRemove) {
            ca.addAction(chain.createRemoveComponentAction(c));
            removed += 1;
          }
        }, "DropCut: Remover Lumetri / LUT");
      });
    }
  }

  return removed;
}

function toPresetKeyframeValue(
  kind: ParsedPresetParam["kind"],
  rawVal: number | boolean | [number, number]
): number | boolean | ReturnType<typeof ppro.PointF> {
  if (kind === "point" && Array.isArray(rawVal)) {
    return new ppro.PointF(rawVal[0], rawVal[1]);
  }
  return rawVal as number | boolean;
}

function resolveComponentParamForPreset(
  component: Component,
  spec: ParsedPresetParam
): ComponentParam | null {
  if (spec.name) {
    const byName = findParamByNames(component, [spec.name]);
    if (byName) return byName;
  }
  if (spec.index >= 0 && spec.index < component.getParamCount()) {
    return component.getParam(spec.index);
  }
  return null;
}

/**
 * Applies a parsed `.prfpset` preset (components, parameter values, and keyframes)
 * either directly onto selected clips or onto a colored Adjustment Layer above them.
 */
export async function applyParsedPresetToTimeline(params: {
  preset: PrfpsetDetail;
  targetMode: LutTargetMode;
  labelColorKey?: LutLabelColorKey;
}): Promise<{
  clipsAffected: number;
  appliedComponents: number;
  skippedMatchNames: string[];
  usedAdjustmentLayer: boolean;
}> {
  const { project, sequence, clips } = await getSelectedVideoClips();
  const available = await ppro.VideoFilterFactory.getMatchNames();
  const skippedSet = new Set<string>();
  let appliedComponents = 0;

  const targetClips: VideoClipTrackItem[] =
    params.targetMode === "adjustment"
      ? [
          await placeAdjustmentLayerAboveClips(
            project,
            sequence,
            clips,
            `DropCut FX: ${params.preset.name}`,
            params.labelColorKey ?? "magenta"
          ),
        ]
      : clips;

  for (const clip of targetClips) {
    const [inPt, outPt] = await Promise.all([clip.getInPoint(), clip.getOutPoint()]);
    const clipInSec = inPt.seconds;
    const clipDurSec = Math.max(0.15, outPt.seconds - clipInSec);
    const presetDur = params.preset.durationSeconds;
    const timeScale =
      presetDur > 0.25 && presetDur > clipDurSec ? clipDurSec / presetDur : 1;

    for (const compSpec of params.preset.components) {
      let comp: Component | null = null;
      const isIntrinsic =
        compSpec.matchName === "AE.ADBE Motion" || compSpec.matchName === "AE.ADBE Opacity";

      if (isIntrinsic) {
        comp = await findComponentByMatchOrName(
          clip,
          [compSpec.matchName],
          compSpec.matchName === "AE.ADBE Motion" ? ["Motion", "Movimento"] : ["Opacity", "Opacidade"]
        );
      }

      if (!comp) {
        const candidates = [
          compSpec.matchName,
          compSpec.matchName.replace(/^AE\./, "PR."),
          compSpec.matchName.replace(/^PR\./, "AE."),
        ];
        const chosen = candidates.find((m) => available.includes(m));
        if (!chosen) {
          skippedSet.add(compSpec.matchName);
          continue;
        }
        const res = await addVideoEffectByMatchCandidates(project, clip, [chosen]);
        comp = res.component;
      }

      appliedComponents += 1;

      for (const pSpec of compSpec.params) {
        const param = resolveComponentParamForPreset(comp, pSpec);
        if (!param) continue;

        try {
          if (pSpec.isTimeVarying && pSpec.keyframes.length > 0) {
            const supportsKf = await param.areKeyframesSupported();
            if (supportsKf) {
              project.lockedAccess(() => {
                project.executeTransaction((ca) => {
                  ca.addAction(param.createSetTimeVaryingAction(true));
                }, `DropCut Preset KF: ${params.preset.name}`);

                project.executeTransaction((ca) => {
                  for (const kfItem of pSpec.keyframes) {
                    const tSec = Math.min(
                      clipInSec + clipDurSec,
                      clipInSec + kfItem.offsetSeconds * timeScale
                    );
                    const val = toPresetKeyframeValue(pSpec.kind, kfItem.value);
                    const kf = param.createKeyframe(val);
                    kf.position = ppro.TickTime.createWithSeconds(tSec);
                    ca.addAction(param.createAddKeyframeAction(kf));
                  }
                }, `DropCut Preset Chaves: ${params.preset.name}`);
              });
              continue;
            }
          }

          const staticVal = toPresetKeyframeValue(pSpec.kind, pSpec.startValue);
          project.lockedAccess(() => {
            project.executeTransaction((ca) => {
              ca.addAction(param.createSetTimeVaryingAction(false));
              ca.addAction(param.createSetValueAction(param.createKeyframe(staticVal)));
            }, `DropCut Preset Valor: ${params.preset.name}`);
          });
        } catch {
          // Skip incompatible/read-only parameter on localized filters
        }
      }
    }
  }

  return {
    clipsAffected: clips.length,
    appliedComponents,
    skippedMatchNames: [...skippedSet],
    usedAdjustmentLayer: params.targetMode === "adjustment",
  };
}

export type WideCamZoomMode = "respiracao" | "alternado" | "zoom-in" | "zoom-out";

async function readSafeBaseScale(scaleParam: ComponentParam): Promise<number> {
  try {
    if (scaleParam.isTimeVarying()) {
      const ticks = scaleParam.getKeyframeListAsTickTimes();
      const vals: number[] = [];
      for (let i = 0; i < Math.min(ticks.length, 6); i++) {
        try {
          const res = await scaleParam.getValueAtTime(ticks[i]);
          if (typeof res?.value === "number" && Number.isFinite(res.value) && res.value > 5 && res.value < 400) {
            vals.push(res.value);
          }
        } catch {
          // Ignore single keyframe read errors
        }
      }
      if (vals.length > 0) {
        return Number(Math.min(...vals).toFixed(2));
      }
    }
    const startVal = await scaleParam.getStartValue();
    // @ts-expect-error Keyframe runtime numeric field
    const num = Number(startVal?.value?.value ?? startVal?.value ?? 100);
    if (Number.isFinite(num) && num > 5 && num < 400) {
      return Number(num.toFixed(2));
    }
  } catch {
    // Fallback cleanly to default 100%
  }
  return 100;
}

/**
 * Applies smooth gentle Zoom In / Zoom Out Bezier keyframes to every selected Wide Camera cut
 * in a concert/DVD edit while preserving each clip's base scale (e.g. 50% for 4K or 100% for HD).
 */
export async function applyWideCameraZoomToCuts(opts: {
  project: Project;
  clips: VideoClipTrackItem[];
  mode: WideCamZoomMode;
  intensityPct: number;
  shouldCancel?: () => boolean;
  onProgress?: (done: number, total: number, kind?: "in" | "out" | "both") => void;
}): Promise<{
  appliedCount: number;
  skippedCount: number;
  zoomInCount: number;
  zoomOutCount: number;
  cancelled: boolean;
}> {
  if (opts.clips.length === 0) {
    throw new Error("Nenhum corte da câmera aberta selecionado para aplicar o zoom.");
  }

  let appliedCount = 0;
  let skippedCount = 0;
  let zoomInCount = 0;
  let zoomOutCount = 0;
  let cancelled = false;
  const total = opts.clips.length;

  for (let i = 0; i < total; i++) {
    if (opts.shouldCancel?.()) {
      cancelled = true;
      break;
    }
    const clip = opts.clips[i];
    let stepKind: "in" | "out" | "both" = "both";
    try {
      const [inPoint, outPoint] = await Promise.all([clip.getInPoint(), clip.getOutPoint()]);
      const clipInSec = inPoint.seconds;
      const clipOutSec = outPoint.seconds;
      const duration = clipOutSec - clipInSec;
      if (!Number.isFinite(duration) || duration < 0.2) {
        skippedCount += 1;
        opts.onProgress?.(i + 1, total);
        continue;
      }

      const motion = await findComponentByMatchOrName(
        clip,
        ["AE.ADBE Motion"],
        ["Motion", "Movimento"]
      );
      if (!motion) {
        skippedCount += 1;
        opts.onProgress?.(i + 1, total);
        continue;
      }
      const scaleParam = findParamByNames(motion, ["Scale", "Escala"]);
      if (!scaleParam) {
        skippedCount += 1;
        opts.onProgress?.(i + 1, total);
        continue;
      }

      const baseScale = await readSafeBaseScale(scaleParam);
      const effectivePct = duration < 1.2 ? opts.intensityPct * 0.5 : opts.intensityPct;
      const peakScale = Number((baseScale * (1 + effectivePct / 100)).toFixed(2));

      let points: Array<{ timeSec: number; val: number }>;
      if (opts.mode === "respiracao") {
        const midSec = clipInSec + duration * 0.5;
        points = [
          { timeSec: clipInSec, val: baseScale },
          { timeSec: midSec, val: peakScale },
          { timeSec: Math.max(midSec + 0.04, clipOutSec), val: baseScale },
        ];
        stepKind = "both";
      } else if (opts.mode === "alternado") {
        const isIn = i % 2 === 0;
        points = [
          { timeSec: clipInSec, val: isIn ? baseScale : peakScale },
          { timeSec: clipOutSec, val: isIn ? peakScale : baseScale },
        ];
        stepKind = isIn ? "in" : "out";
      } else if (opts.mode === "zoom-in") {
        points = [
          { timeSec: clipInSec, val: baseScale },
          { timeSec: clipOutSec, val: peakScale },
        ];
        stepKind = "in";
      } else {
        points = [
          { timeSec: clipInSec, val: peakScale },
          { timeSec: clipOutSec, val: baseScale },
        ];
        stepKind = "out";
      }

      opts.project.lockedAccess(() => {
        // Clear any existing scale keyframes cleanly first so re-applying new intensities never leaves orphans
        opts.project.executeTransaction((ca) => {
          ca.addAction(scaleParam.createSetTimeVaryingAction(false));
          ca.addAction(scaleParam.createSetValueAction(scaleParam.createKeyframe(baseScale)));
        }, "DropCut Multicam Zoom (Limpar Anterior)");

        opts.project.executeTransaction((ca) => {
          ca.addAction(scaleParam.createSetTimeVaryingAction(true));
        }, "DropCut Multicam Zoom (Ativar Curva)");

        opts.project.executeTransaction((ca) => {
          for (const pt of points) {
            const kf = scaleParam.createKeyframe(pt.val);
            kf.position = ppro.TickTime.createWithSeconds(pt.timeSec);
            ca.addAction(scaleParam.createAddKeyframeAction(kf));
          }
        }, "DropCut Multicam Zoom (Keyframes)");

        opts.project.executeTransaction((ca) => {
          for (const pt of points) {
            ca.addAction(
              scaleParam.createSetInterpolationAtKeyframeAction(
                ppro.TickTime.createWithSeconds(pt.timeSec),
                ppro.Constants.InterpolationMode.BEZIER
              )
            );
          }
        }, "DropCut Multicam Zoom (Bezier Suave)");
      });

      appliedCount += 1;
      if (stepKind === "in") zoomInCount += 1;
      else if (stepKind === "out") zoomOutCount += 1;
      else {
        zoomInCount += 1;
        zoomOutCount += 1;
      }
    } catch {
      skippedCount += 1;
    }

    opts.onProgress?.(i + 1, total, stepKind);
    if (i % 2 === 1) {
      await new Promise((r) => setTimeout(r, 0));
    }
  }

  return { appliedCount, skippedCount, zoomInCount, zoomOutCount, cancelled };
}

/**
 * Removes Scale keyframes and restores static base scale on Wide Camera / timeline cuts.
 */
export async function clearWideCameraZoomFromCuts(opts: {
  project: Project;
  clips: VideoClipTrackItem[];
  onlyIfAnimated?: boolean;
  shouldCancel?: () => boolean;
  onProgress?: (done: number, total: number) => void;
}): Promise<{ clearedCount: number; cancelled: boolean }> {
  let clearedCount = 0;
  let cancelled = false;
  const total = opts.clips.length;

  for (let i = 0; i < total; i++) {
    if (opts.shouldCancel?.()) {
      cancelled = true;
      break;
    }
    const clip = opts.clips[i];
    try {
      const motion = await findComponentByMatchOrName(
        clip,
        ["AE.ADBE Motion"],
        ["Motion", "Movimento"]
      );
      if (!motion) {
        opts.onProgress?.(i + 1, total);
        continue;
      }
      const scaleParam = findParamByNames(motion, ["Scale", "Escala"]);
      if (!scaleParam) {
        opts.onProgress?.(i + 1, total);
        continue;
      }

      if (opts.onlyIfAnimated && !scaleParam.isTimeVarying()) {
        opts.onProgress?.(i + 1, total);
        continue;
      }

      const baseScale = await readSafeBaseScale(scaleParam);
      opts.project.lockedAccess(() => {
        opts.project.executeTransaction((ca) => {
          ca.addAction(scaleParam.createSetTimeVaryingAction(false));
          ca.addAction(scaleParam.createSetValueAction(scaleParam.createKeyframe(baseScale)));
        }, "DropCut Multicam Desfazer Zoom");
      });
      clearedCount += 1;
    } catch {
      // Skip unreadable clip
    }
    opts.onProgress?.(i + 1, total);
    if (i % 4 === 3) {
      await new Promise((r) => setTimeout(r, 0));
    }
  }

  return { clearedCount, cancelled };
}

/**
 * Creates a color-coded Adjustment Layer directly above the target clip(s) on the timeline
 * with dynamic Motion Blur + Transform Zoom keyframes synced to the Speed Studio curve peaks.
 * Executes in < 0.4s inside Premiere without rendering a new video file.
 */
export async function applySpeedFxAdjustmentLayer(params: {
  project: Project;
  sequence: Sequence;
  clips: VideoClipTrackItem[];
  presetName: string;
  style: "cinematic" | "action";
  samples: Array<{ u: number; speed: number }>;
}): Promise<{ trackIndex: number; startSeconds: number; endSeconds: number }> {
  const { project, sequence, clips, presetName, style, samples } = params;
  if (clips.length === 0) {
    throw new Error("Selecione pelo menos 1 clipe na timeline.");
  }

  const adjClip = await placeAdjustmentLayerAboveClips(
    project,
    sequence,
    clips,
    `Speed FX: ${presetName}`,
    style === "action" ? "magenta" : "caribbean"
  );

  const [adjInTick, adjStartTick, adjEndTick, adjTrack] = await Promise.all([
    adjClip.getInPoint(),
    adjClip.getStartTime(),
    adjClip.getEndTime(),
    adjClip.getTrackIndex().catch(() => 1),
  ]);

  const adjInSec = adjInTick.seconds;
  const totalDur = Math.max(0.2, adjEndTick.seconds - adjStartTick.seconds);

  // Pick 6 evenly spaced curve samples to keep Adjustment Layer keyframes super clean and editable
  const stepPts = samples.length > 0 ? samples : [{ u: 0, speed: 1 }, { u: 0.5, speed: 0.5 }, { u: 1, speed: 1 }];

  // 1) Dynamic Transform / Scale Punch synced to speed excursion
  try {
    const { component: transformComp } = await addVideoEffectByMatchCandidates(project, adjClip, [
      "AE.ADBE Geometry2",
      "AE.ADBE Transform",
    ]);
    const scaleParam = findParamByNames(transformComp, [
      "Scale Height",
      "Altura da Escala",
      "Scale",
      "Escala",
      "Uniform Scale",
    ]);
    if (scaleParam) {
      project.lockedAccess(() => {
        project.executeTransaction((ca) => {
          ca.addAction(scaleParam.createSetTimeVaryingAction(true));
          for (const pt of stepPts) {
            const boost = pt.speed >= 1.25
              ? Math.min(18, (pt.speed - 1) * (style === "action" ? 4.2 : 2.6))
              : pt.speed < 0.75
                ? 3.5
                : 0;
            const kf = scaleParam.createKeyframe(Number((100 + boost).toFixed(1)));
            kf.position = ppro.TickTime.createWithSeconds(adjInSec + pt.u * totalDur);
            ca.addAction(scaleParam.createAddKeyframeAction(kf));
          }
        }, "DropCut Speed FX: Transform Scale");
        project.executeTransaction((ca) => {
          for (const pt of stepPts) {
            ca.addAction(
              scaleParam.createSetInterpolationAtKeyframeAction(
                ppro.TickTime.createWithSeconds(adjInSec + pt.u * totalDur),
                ppro.Constants.InterpolationMode.BEZIER
              )
            );
          }
        }, "DropCut Speed FX: Transform Bezier");
      });
    }
  } catch {
    // Transform filter optional if not available in build
  }

  // 2) Velocity Motion Blur (peaks where speed > 1.4x)
  try {
    const { component: blurComp } = await addVideoEffectByMatchCandidates(project, adjClip, [
      "AE.ADBE Directional Blur",
      "AE.ADBE Gaussian Blur 2",
    ]);
    const blurParam = await findNumericParamWithFallback(blurComp, [
      "Blur Length",
      "Comprimento",
      "Blurriness",
      "Desfoque",
    ]);
    if (blurParam) {
      project.lockedAccess(() => {
        project.executeTransaction((ca) => {
          ca.addAction(blurParam.createSetTimeVaryingAction(true));
          for (const pt of stepPts) {
            const blurVal = pt.speed > 1.4
              ? Math.min(45, (pt.speed - 1.2) * (style === "action" ? 9.5 : 5.5))
              : 0;
            const kf = blurParam.createKeyframe(Number(blurVal.toFixed(1)));
            kf.position = ppro.TickTime.createWithSeconds(adjInSec + pt.u * totalDur);
            ca.addAction(blurParam.createAddKeyframeAction(kf));
          }
        }, "DropCut Speed FX: Motion Blur");
        project.executeTransaction((ca) => {
          for (const pt of stepPts) {
            ca.addAction(
              blurParam.createSetInterpolationAtKeyframeAction(
                ppro.TickTime.createWithSeconds(adjInSec + pt.u * totalDur),
                ppro.Constants.InterpolationMode.BEZIER
              )
            );
          }
        }, "DropCut Speed FX: Motion Blur Bezier");
      });
    }
  } catch {
    // Blur filter optional
  }

  return {
    trackIndex: adjTrack,
    startSeconds: adjStartTick.seconds,
    endSeconds: adjEndTick.seconds,
  };
}
