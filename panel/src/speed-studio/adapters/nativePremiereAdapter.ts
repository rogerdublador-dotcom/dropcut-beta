import type {
  Component,
  ComponentParam,
  premierepro,
  Project,
  Sequence,
  VideoClipTrackItem,
} from "@adobe/premierepro";
import { buildTimeMapping, evaluateSpeedAtU, normalizeCurveSpec } from "../core/curveEngine";
import type { SpeedCurveSpec, SpeedStudioClipInput } from "../core/types";
import { applySpeedFxAdjustmentLayer } from "../../premiere/effects";
import { isVideoClipTrackItem } from "../../premiere/timeline";

// eslint-disable-next-line @typescript-eslint/no-require-imports
const ppro = require("premierepro") as premierepro;

export interface InspectedSpeedSelection {
  project: Project;
  sequence: Sequence;
  projectName: string;
  sequenceName: string;
  playheadSeconds: number;
  sequenceFps: number;
  clips: SpeedStudioClipInput[];
  warnings: string[];
  runtimeClips: Map<string, VideoClipTrackItem>;
}

export async function inspectSelectedTimelineClipsForSpeedStudio(): Promise<InspectedSpeedSelection> {
  const project = await ppro.Project.getActiveProject();
  if (!project) throw new Error("Nenhum projeto ativo no Premiere Pro.");

  const sequence = await project.getActiveSequence();
  if (!sequence) throw new Error("Nenhuma sequência ativa na timeline.");

  const [selection, playerPos, timebaseRaw] = await Promise.all([
    sequence.getSelection(),
    sequence.getPlayerPosition(),
    sequence.getTimebase().catch(() => ""),
  ]);

  // Premiere timebase ticks per frame (254016000000 ticks / sec)
  let sequenceFps = 29.97;
  const tbNum = Number(timebaseRaw);
  if (Number.isFinite(tbNum) && tbNum > 0) {
    sequenceFps = Math.max(12, Math.min(240, 254016000000 / tbNum));
  }

  const items = await selection.getTrackItems();
  const videoItems = items.filter(isVideoClipTrackItem);

  const clips: SpeedStudioClipInput[] = [];
  const warnings: string[] = [];
  const runtimeClips = new Map<string, VideoClipTrackItem>();

  await Promise.all(
    videoItems.map(async (vc, i) => {
      try {
        const [isAdj, clipNameRaw, pi, trackIndex, startTick, endTick, inTick, outTick] =
          await Promise.all([
            vc.isAdjustmentLayer().catch(() => false),
            vc.getName().catch(() => `Clipe ${i + 1}`),
            vc.getProjectItem().catch(() => null),
            vc.getTrackIndex().catch(() => 0),
            vc.getStartTime(),
            vc.getEndTime(),
            vc.getInPoint(),
            vc.getOutPoint(),
          ]);

        const clipName = clipNameRaw || `Clipe ${i + 1}`;
        if (isAdj) {
          warnings.push(`"${clipName}" é uma Camada de Ajuste (ignorada).`);
          return;
        }

        const cpi = pi ? ppro.ClipProjectItem.cast(pi) : null;
        const [isSeq, mediaPath] = cpi
          ? await Promise.all([
              cpi.isSequence().catch(() => false),
              cpi.getMediaFilePath().catch(() => ""),
            ])
          : [false, ""];

        if (isSeq || !mediaPath) {
          warnings.push(
            `"${clipName}" é sequência aninhada/Multicam sem caminho direto de arquivo (achate antes para Render FFmpeg, ou aplique Camada de Ajuste FX direto!).`
          );
        }

        const clipId = `spd-${i}-${trackIndex}-${Math.round(startTick.seconds * 1000)}`;
        runtimeClips.set(clipId, vc);
        clips.push({
          clipId,
          clipName,
          mediaPath: mediaPath || "",
          trackIndex,
          startSeconds: startTick.seconds,
          endSeconds: endTick.seconds,
          inSeconds: inTick.seconds,
          outSeconds: outTick.seconds,
        });
      } catch {
        // Ignore unreadable track item
      }
    })
  );

  clips.sort((a, b) => a.startSeconds - b.startSeconds);

  return {
    project,
    sequence,
    projectName: project.name || "Projeto",
    sequenceName: sequence.name || "Sequência",
    playheadSeconds: playerPos?.seconds ?? 0,
    sequenceFps: Number(sequenceFps.toFixed(2)),
    clips,
    warnings,
    runtimeClips,
  };
}

export interface NativeSpeedProbeResult {
  supported: boolean;
  appliedCount: number;
  reason: string;
}

async function findTimeRemappingComponent(
  project: Project,
  clip: VideoClipTrackItem
): Promise<{
  comp: Component | null;
  allComponentNames: string[];
}> {
  const chain = await clip.getComponentChain();
  const count = chain.getComponentCount();
  const allComponentNames: string[] = [];
  let found: Component | null = null;

  for (let i = 0; i < count; i++) {
    const comp = chain.getComponentAtIndex(i);
    const matchName = await comp.getMatchName().catch(() => "");
    const dispName = await comp.getDisplayName().catch(() => "");
    allComponentNames.push(`${dispName || matchName}(${matchName})`);
    const lower = dispName.toLowerCase();
    if (
      !found &&
      (matchName === "AE.ADBE Time Remapping" ||
        matchName.toLowerCase().includes("time remapping") ||
        lower.includes("time remapping") ||
        lower.includes("remapeamento de tempo"))
    ) {
      found = comp;
    }
  }

  // Fallback probe: check if Premiere VideoFilterFactory exposes an attachable time-remap filter
  if (!found) {
    try {
      const available = await ppro.VideoFilterFactory.getMatchNames();
      const timeCandidate = available.find((m) => {
        const lm = m.toLowerCase();
        return lm === "ae.adbe time remapping" || lm.includes("time remapping") || lm.includes("timewarp");
      });
      if (timeCandidate) {
        const compToInsert = await ppro.VideoFilterFactory.createComponent(timeCandidate);
        let inserted = false;
        project.lockedAccess(() => {
          inserted = project.executeTransaction((ca) => {
            ca.addAction(chain.createInsertComponentAction(compToInsert, chain.getComponentCount()));
          }, `DropCut Speed Probe: ${timeCandidate}`);
        });
        if (inserted) {
          const refreshed = await clip.getComponentChain();
          found = refreshed.getComponentAtIndex(refreshed.getComponentCount() - 1);
        }
      }
    } catch {
      // VideoFilterFactory does not expose intrinsic Time Remapping in this Premiere build
    }
  }

  return { comp: found, allComponentNames };
}

async function inspectComponentParams(comp: Component): Promise<{
  chosen: ComponentParam | null;
  isSpeedMode: boolean;
  paramSummary: string;
}> {
  const count = comp.getParamCount();
  const names: string[] = [];
  let speedParam: ComponentParam | null = null;
  let timeParam: ComponentParam | null = null;

  for (let i = 0; i < count; i++) {
    const p = comp.getParam(i);
    const dn = (p.displayName || `param${i}`).trim();
    const kfOk = await p.areKeyframesSupported().catch(() => false);
    names.push(`${dn}${kfOk ? "[KF]" : ""}`);
    const lower = dn.toLowerCase();
    if (!speedParam && (lower.includes("speed") || lower.includes("veloc"))) {
      speedParam = p;
    } else if (!timeParam && (lower.includes("time") || lower.includes("tempo"))) {
      timeParam = p;
    }
  }

  if (speedParam) {
    return { chosen: speedParam, isSpeedMode: true, paramSummary: names.join(", ") };
  }
  if (timeParam) {
    return { chosen: timeParam, isSpeedMode: false, paramSummary: names.join(", ") };
  }
  return {
    chosen: count > 0 ? comp.getParam(0) : null,
    isSpeedMode: false,
    paramSummary: names.join(", "),
  };
}

/**
 * Attempts Native Speed Ramp directly via Adobe Premiere Pro UXP `Time Remapping`.
 * Runs a real capability probe first: if UXP does not expose writable Time Remapping parameters
 * or if Reverse Flow is active (unsupported natively via UXP), returns `{ supported: false }`
 * cleanly without faking success so the user can switch to FFmpeg Render Speed Ramp.
 */
export async function probeAndApplyNativeSpeedRamp(params: {
  selection: InspectedSpeedSelection;
  curve: SpeedCurveSpec;
  clipIds?: string[];
}): Promise<NativeSpeedProbeResult> {
  const curve = normalizeCurveSpec(params.curve);

  if (curve.reverseSegment?.enabled) {
    return {
      supported: false,
      appliedCount: 0,
      reason:
        "Reverse Flow exige inversão de frames e áudio não suportada pela API UXP nativa (`isSpeedReversed` é somente leitura). Use o método Render Speed Ramp (FFmpeg).",
    };
  }

  const targetIds = params.clipIds && params.clipIds.length > 0
    ? params.clipIds
    : params.selection.clips.map((c) => c.clipId);

  if (targetIds.length === 0) {
    return {
      supported: false,
      appliedCount: 0,
      reason: "Selecione pelo menos 1 clipe na timeline do Premiere.",
    };
  }

  let appliedCount = 0;
  let lastFailureReason =
    "Esta versão da API UXP do Premiere Pro não expôs parâmetros graváveis de Time Remapping no clipe.";

  for (const id of targetIds) {
    const clipMeta = params.selection.clips.find((c) => c.clipId === id);
    const runtimeClip = params.selection.runtimeClips.get(id);
    if (!clipMeta || !runtimeClip) continue;

    const { comp: trComp, allComponentNames } = await findTimeRemappingComponent(
      params.selection.project,
      runtimeClip
    );
    if (!trComp) {
      lastFailureReason = `O Premiere UXP não permite alterar velocidade nativa diretamente em "${clipMeta.clipName}" (API UXP expõe apenas ${allComponentNames.join(", ") || "nenhum"}). Use "Aplicar Speed Ramp Real (Turbo GPU)" acima ou "+ Camada de Ajuste FX (0s)".`;
      continue;
    }

    const { chosen: speedParam, isSpeedMode, paramSummary } = await inspectComponentParams(trComp);
    if (!speedParam) {
      lastFailureReason = `Parâmetro de velocidade não encontrado no Time Remapping de "${clipMeta.clipName}" (params: ${paramSummary}).`;
      continue;
    }

    const canKeyframe = await speedParam.areKeyframesSupported().catch(() => false);
    if (!canKeyframe) {
      lastFailureReason = `O Premiere travou keyframes de Time Remapping em "${clipMeta.clipName}" (params: ${paramSummary}). Use "Camada de Ajuste FX" ou "Render Turbo".`;
      continue;
    }

    const srcDur = Math.max(0.2, clipMeta.outSeconds - clipMeta.inSeconds);
    const mapping = buildTimeMapping(curve, srcDur, 64);

    let ok = false;
    try {
      params.selection.project.lockedAccess(() => {
        ok = params.selection.project.executeTransaction((ca) => {
          ca.addAction(speedParam.createSetTimeVaryingAction(true));
          for (const pt of curve.points) {
            const sample =
              mapping.samples.find((s) => s.u >= pt.u) ||
              mapping.samples[mapping.samples.length - 1];
            const kfTimeSec = isSpeedMode
              ? clipMeta.inSeconds + pt.u * srcDur
              : clipMeta.inSeconds + (sample?.outTimeSec ?? pt.u * srcDur);
            const kfVal = isSpeedMode
              ? evaluateSpeedAtU(curve, pt.u) * 100
              : clipMeta.inSeconds + pt.u * srcDur;
            const kf = speedParam.createKeyframe(Number(kfVal.toFixed(3)));
            kf.position = ppro.TickTime.createWithSeconds(kfTimeSec);
            ca.addAction(speedParam.createAddKeyframeAction(kf));
            const interpMode =
              pt.segmentMode === "linear"
                ? ppro.Constants.InterpolationMode.LINEAR
                : pt.segmentMode === "step"
                  ? ppro.Constants.InterpolationMode.HOLD
                  : ppro.Constants.InterpolationMode.BEZIER;
            ca.addAction(
              speedParam.createSetInterpolationAtKeyframeAction(
                ppro.TickTime.createWithSeconds(kfTimeSec),
                interpMode
              )
            );
          }
        }, `DropCut Speed Studio: Native Speed Ramp (${clipMeta.clipName})`);
      });
    } catch (err) {
      lastFailureReason = `${err instanceof Error ? err.message : String(err)} (params: ${paramSummary})`;
      ok = false;
    }

    if (ok) {
      appliedCount += 1;
    } else if (!lastFailureReason.includes("params:")) {
      lastFailureReason = `O Premiere recusou gravar Time Remapping em "${clipMeta.clipName}" (params: ${paramSummary}).`;
    }
  }

  if (appliedCount === 0) {
    return { supported: false, appliedCount: 0, reason: lastFailureReason };
  }

  return {
    supported: true,
    appliedCount,
    reason: `Time Remapping aplicado em ${appliedCount} clipe(s) via UXP (nota: alças Bézier customizadas e áudio sincronizado exigem Render Speed Ramp FFmpeg).`,
  };
}

/**
 * Instantly places a color-coded Adjustment Layer directly above the selected clip(s)
 * with Motion Blur + Transform Zoom Punch synchronized to the current Speed Studio curve.
 */
export async function applySpeedAdjustmentLayerToSelection(params: {
  selection: InspectedSpeedSelection;
  curve: SpeedCurveSpec;
  presetName: string;
  clipIds?: string[];
}): Promise<{ trackIndex: number; startSeconds: number; endSeconds: number }> {
  const targetIds =
    params.clipIds && params.clipIds.length > 0
      ? params.clipIds
      : params.selection.clips.map((c) => c.clipId);
  const targetClips: VideoClipTrackItem[] = [];
  for (const id of targetIds) {
    const rt = params.selection.runtimeClips.get(id);
    if (rt) targetClips.push(rt);
  }
  if (targetClips.length === 0) {
    throw new Error("Selecione pelo menos 1 clipe na timeline para criar a Camada de Ajuste.");
  }

  const normalized = normalizeCurveSpec(params.curve);
  const sampleFracs = [0, 0.2, 0.4, 0.6, 0.8, 1];
  const samples = sampleFracs.map((u) => ({
    u,
    speed: evaluateSpeedAtU(normalized, u),
  }));

  return applySpeedFxAdjustmentLayer({
    project: params.selection.project,
    sequence: params.selection.sequence,
    clips: targetClips,
    presetName: params.presetName,
    style: normalized.style,
    samples,
  });
}
