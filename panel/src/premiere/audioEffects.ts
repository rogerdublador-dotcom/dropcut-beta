import type {
  AudioClipTrackItem,
  Component,
  ComponentParam,
  premierepro,
  Project,
  Sequence,
} from "@adobe/premierepro";
import type { AudioFxPresetId, EqBands } from "../services/engineClient";
import { isAudioClipTrackItem, isVideoClipTrackItem } from "./timeline";

// eslint-disable-next-line @typescript-eslint/no-require-imports
const ppro = require("premierepro") as premierepro;

const BUILTIN_AUDIO_CORE_NAMES = [
  "volume",
  "canal de volume",
  "channel volume",
  "panner",
  "panorama",
  "pan",
  "mute",
  "mudo",
];

async function getTargetAudioClips(): Promise<{
  project: Project;
  sequence: Sequence;
  clips: AudioClipTrackItem[];
}> {
  const project = await ppro.Project.getActiveProject();
  if (!project) throw new Error("Nenhum projeto ativo.");
  const sequence = await project.getActiveSequence();
  if (!sequence) throw new Error("Nenhuma sequência ativa.");

  const selection = await sequence.getSelection();
  const selected = await selection.getTrackItems();
  if (selected.length === 0) {
    throw new Error("Selecione pelo menos 1 clipe de áudio na timeline.");
  }

  let audioClips = selected.filter(isAudioClipTrackItem);

  // If user selected only Video clips, resolve linked audio clips sharing same start & mediaPath
  if (audioClips.length === 0) {
    const videoClips = selected.filter(isVideoClipTrackItem);
    const wantedKeys = new Set<string>();
    for (const vc of videoClips) {
      try {
        const pi = await vc.getProjectItem();
        const cpi = ppro.ClipProjectItem.cast(pi);
        const mediaPath = cpi ? await cpi.getMediaFilePath() : "";
        const st = await vc.getStartTime();
        if (mediaPath) {
          wantedKeys.add(`${mediaPath.toLowerCase()}::${st.seconds.toFixed(2)}`);
        }
      } catch {
        // Ignore
      }
    }

    if (wantedKeys.size > 0) {
      const aCount = await sequence.getAudioTrackCount();
      const matched: AudioClipTrackItem[] = [];
      for (let t = 0; t < aCount; t++) {
        const track = await sequence.getAudioTrack(t);
        const items = track.getTrackItems(ppro.Constants.TrackItemType.CLIP, false);
        for (const ac of items) {
          try {
            const pi = await ac.getProjectItem();
            const cpi = ppro.ClipProjectItem.cast(pi);
            const mediaPath = cpi ? await cpi.getMediaFilePath() : "";
            const st = await ac.getStartTime();
            const key = `${mediaPath.toLowerCase()}::${st.seconds.toFixed(2)}`;
            if (mediaPath && wantedKeys.has(key)) {
              matched.push(ac);
            }
          } catch {
            // Ignore
          }
        }
      }
      audioClips = matched;
    }
  }

  if (audioClips.length === 0) {
    throw new Error("Nenhum clipe de áudio encontrado na seleção da timeline.");
  }

  return { project, sequence, clips: audioClips };
}

function findMatchingFilterName(availableNames: string[], candidates: string[]): string | null {
  const lowerMap = availableNames.map((raw) => ({ raw, low: raw.toLowerCase() }));
  for (const cand of candidates) {
    const c = cand.toLowerCase();
    const exact = lowerMap.find((x) => x.low === c);
    if (exact) return exact.raw;
    const partial = lowerMap.find((x) => x.low.includes(c));
    if (partial) return partial.raw;
  }
  return null;
}

async function isNumericParam(param: ComponentParam): Promise<boolean> {
  try {
    const v = await param.getStartValue();
    // @ts-expect-error runtime scalar check
    return v instanceof ppro.Keyframe && typeof v.value?.value === "number";
  } catch {
    return false;
  }
}

async function tryQueueParamValue(
  actions: ReturnType<ComponentParam["createSetValueAction"]>[],
  component: Component,
  nameCandidates: string[],
  value: number
): Promise<boolean> {
  const count = component.getParamCount();
  for (let i = 0; i < count; i++) {
    const param = component.getParam(i);
    const disp = (param.displayName || "").toLowerCase();
    if (!nameCandidates.some((c) => disp.includes(c.toLowerCase()))) continue;
    if (!(await isNumericParam(param))) continue;
    try {
      const kf = param.createKeyframe(value);
      actions.push(param.createSetValueAction(kf, true));
      return true;
    } catch {
      // Try next param if incompatible
    }
  }
  return false;
}

function getFilterCandidatesForPreset(preset: AudioFxPresetId): string[][] {
  switch (preset) {
    case "voz-radio":
      return [
        [
          "equalizador gráfico (10 bandas)",
          "graphic equalizer (10 bands)",
          "equalizador paramétrico",
          "parametric equalizer",
          "filtro científico",
          "scientific filter",
          "passa-faixa",
          "bandpass",
          "equalizer",
        ],
      ];
    case "delay-show":
      return [
        [
          "atraso analógico",
          "analog delay",
          "atraso multitoque",
          "multitap delay",
          "atraso",
          "delay",
        ],
      ];
    case "reverb-palco":
      return [
        [
          "reverb de estúdio",
          "studio reverb",
          "reverb surround",
          "surround reverb",
          "reverb de convolução",
          "convolution reverb",
          "reverb",
        ],
      ];
    case "presenca-vocal":
      return [
        [
          "aperfeiçoador vocal",
          "vocal enhancer",
          "equalizador paramétrico",
          "parametric equalizer",
          "equalizador gráfico (10 bandas)",
          "graphic equalizer (10 bands)",
        ],
        ["compressor de tubo", "tube-modeled compressor", "dinâmica", "dynamics"],
      ];
    case "bass-punch":
      return [
        [
          "equalizador paramétrico",
          "parametric equalizer",
          "equalizador gráfico (10 bandas)",
          "graphic equalizer (10 bands)",
          "aumento de graves",
          "bass",
        ],
      ];
    case "limpar-abafado":
      return [
        [
          "equalizador paramétrico",
          "parametric equalizer",
          "equalizador gráfico (10 bandas)",
          "graphic equalizer (10 bands)",
          "passa-alta",
          "highpass",
        ],
      ];
    case "custom":
    default:
      return [
        [
          "equalizador gráfico (10 bandas)",
          "graphic equalizer (10 bands)",
          "equalizador paramétrico",
          "parametric equalizer",
          "equalizador simples paramétrico",
          "simple parametric eq",
        ],
      ];
  }
}

async function configureInsertedAudioFilter(
  component: Component,
  preset: AudioFxPresetId,
  eq?: EqBands
): Promise<ReturnType<ComponentParam["createSetValueAction"]>[]> {
  const actions: ReturnType<ComponentParam["createSetValueAction"]>[] = [];
  const dispName = (await component.getDisplayName()).toLowerCase();
  const is10BandEq = dispName.includes("10") || dispName.includes("gráfico") || dispName.includes("graphic");

  if (preset === "delay-show") {
    await tryQueueParamValue(actions, component, ["delay", "atraso", "time", "tempo"], 260);
    await tryQueueParamValue(actions, component, ["feedback", "realimentação"], 24);
    await tryQueueParamValue(actions, component, ["mix", "wet", "úmido", "mistura"], 24);
    return actions;
  }

  if (preset === "reverb-palco") {
    await tryQueueParamValue(actions, component, ["decay", "decaimento", "room", "sala"], 3.2);
    await tryQueueParamValue(actions, component, ["wet", "úmido", "reverb"], 28);
    await tryQueueParamValue(actions, component, ["dry", "seco"], 92);
    return actions;
  }

  if (preset === "voz-radio") {
    if (is10BandEq) {
      await tryQueueParamValue(actions, component, ["31"], -18);
      await tryQueueParamValue(actions, component, ["63", "62"], -18);
      await tryQueueParamValue(actions, component, ["125"], -14);
      await tryQueueParamValue(actions, component, ["250"], -8);
      await tryQueueParamValue(actions, component, ["1k", "1000"], 6);
      await tryQueueParamValue(actions, component, ["2k", "2000"], 8);
      await tryQueueParamValue(actions, component, ["8k", "8000"], -12);
      await tryQueueParamValue(actions, component, ["16k"], -18);
    }
    return actions;
  }

  if (preset === "bass-punch") {
    await tryQueueParamValue(actions, component, ["63", "62", "low", "graves"], eq ? eq.low60 || 6 : 6);
    await tryQueueParamValue(actions, component, ["125"], 4);
    await tryQueueParamValue(actions, component, ["250"], -2);
    return actions;
  }

  if (preset === "presenca-vocal") {
    await tryQueueParamValue(actions, component, ["2k", "2000"], 4);
    await tryQueueParamValue(actions, component, ["4k", "4000", "high", "agudos"], eq ? eq.highMid4k || 5 : 5);
    await tryQueueParamValue(actions, component, ["8k", "8000", "air", "brilho"], eq ? eq.air10k || 4 : 4);
    await tryQueueParamValue(actions, component, ["threshold", "limiar"], -18);
    return actions;
  }

  if (preset === "limpar-abafado") {
    await tryQueueParamValue(actions, component, ["250"], -5);
    await tryQueueParamValue(actions, component, ["500"], -2);
    await tryQueueParamValue(actions, component, ["4k", "4000"], 3);
    await tryQueueParamValue(actions, component, ["8k", "8000"], 2);
    return actions;
  }

  // Custom 5-band DropCut Graphic EQ mapping onto Premiere 10-band / Parametric EQ
  if (eq) {
    await tryQueueParamValue(actions, component, ["63", "62", "60"], eq.low60);
    await tryQueueParamValue(actions, component, ["125"], Math.round((eq.low60 + eq.lowMid250) * 0.5));
    await tryQueueParamValue(actions, component, ["250"], eq.lowMid250);
    await tryQueueParamValue(actions, component, ["500"], Math.round((eq.lowMid250 + eq.mid1k) * 0.5));
    await tryQueueParamValue(actions, component, ["1k", "1000"], eq.mid1k);
    await tryQueueParamValue(actions, component, ["2k", "2000"], Math.round((eq.mid1k + eq.highMid4k) * 0.5));
    await tryQueueParamValue(actions, component, ["4k", "4000"], eq.highMid4k);
    await tryQueueParamValue(actions, component, ["8k", "8000"], Math.round((eq.highMid4k + eq.air10k) * 0.5));
    await tryQueueParamValue(actions, component, ["16k", "10k"], eq.air10k);
  }
  return actions;
}

/**
 * Inserts native Premiere Pro Audio FX / EQ onto all selected timeline audio clips so the
 * editor can tweak or remove them at any time directly inside Effect Controls or DropCut.
 */
export async function applyAudioFxToTimelineClips(opts: {
  preset: AudioFxPresetId;
  label: string;
  eq?: EqBands;
}): Promise<{ clipsAffected: number; appliedFilterNames: string[] }> {
  const { project, clips } = await getTargetAudioClips();
  const availableDisplayNames = await ppro.AudioFilterFactory.getDisplayNames();
  const filterGroups = getFilterCandidatesForPreset(opts.preset);

  const chosenNames: string[] = [];
  for (const group of filterGroups) {
    const match = findMatchingFilterName(availableDisplayNames, group);
    if (match && !chosenNames.includes(match)) {
      chosenNames.push(match);
    }
  }

  if (chosenNames.length === 0) {
    throw new Error(
      `Nenhum filtro de áudio compatível encontrado para "${opts.label}" nesta versão do Premiere.`
    );
  }

  const pendingActions: ReturnType<ComponentParam["createSetValueAction"]>[] = [];

  for (const clip of clips) {
    const chain = await clip.getComponentChain();
    const createdForClip: Component[] = [];

    for (const displayName of chosenNames) {
      const newComp = await ppro.AudioFilterFactory.createComponentByDisplayName(displayName, clip);
      pendingActions.push(chain.createAppendComponentAction(newComp));
      createdForClip.push(newComp as unknown as Component);
    }

    let okInsert = false;
    project.lockedAccess(() => {
      okInsert = project.executeTransaction((compoundAction) => {
        for (const act of pendingActions.splice(0, pendingActions.length)) {
          compoundAction.addAction(act);
        }
      }, `DropCut Audio FX: ${opts.label}`);
    });

    if (!okInsert) {
      throw new Error(`Falha ao inserir efeito "${chosenNames[0]}" no clipe da timeline.`);
    }

    // Configure inserted filter params cleanly in a second transaction after chain attaches
    const paramActions: ReturnType<ComponentParam["createSetValueAction"]>[] = [];
    const freshChain = await clip.getComponentChain();
    const total = freshChain.getComponentCount();
    const tailStart = Math.max(0, total - chosenNames.length);
    for (let i = tailStart; i < total; i++) {
      const comp = freshChain.getComponentAtIndex(i);
      const pActs = await configureInsertedAudioFilter(comp, opts.preset, opts.eq);
      paramActions.push(...pActs);
    }

    if (paramActions.length > 0) {
      project.lockedAccess(() => {
        project.executeTransaction((compoundAction) => {
          for (const act of paramActions) {
            compoundAction.addAction(act);
          }
        }, `DropCut Params: ${opts.label}`);
      });
    }
  }

  return { clipsAffected: clips.length, appliedFilterNames: chosenNames };
}

/**
 * Removes all non-core Audio Effect components (EQ, Delay, Reverb, Filters, etc.) from
 * the currently selected timeline audio clips while preserving Volume and Panner.
 */
export async function removeTimelineAudioEffects(): Promise<{ clipsCleaned: number; removedCount: number }> {
  const { project, clips } = await getTargetAudioClips();
  const removeActions: ReturnType<Awaited<ReturnType<AudioClipTrackItem["getComponentChain"]>>["createRemoveComponentAction"]>[] = [];

  for (const clip of clips) {
    const chain = await clip.getComponentChain();
    const count = chain.getComponentCount();
    for (let i = 0; i < count; i++) {
      const comp = chain.getComponentAtIndex(i);
      const [disp, match] = await Promise.all([comp.getDisplayName(), comp.getMatchName()]);
      const dLow = disp.trim().toLowerCase();
      const mLow = match.trim().toLowerCase();
      const isCore =
        BUILTIN_AUDIO_CORE_NAMES.some((core) => dLow === core) ||
        mLow.includes("adbe volume") ||
        mLow.includes("panner");
      if (!isCore) {
        removeActions.push(chain.createRemoveComponentAction(comp));
      }
    }
  }

  if (removeActions.length === 0) {
    return { clipsCleaned: clips.length, removedCount: 0 };
  }

  let ok = false;
  project.lockedAccess(() => {
    ok = project.executeTransaction((compoundAction) => {
      for (const act of removeActions) {
        compoundAction.addAction(act);
      }
    }, "DropCut: Remover Efeitos de Áudio da Timeline");
  });

  if (!ok) {
    throw new Error("Não foi possível remover os efeitos de áudio deste clipe.");
  }

  return { clipsCleaned: clips.length, removedCount: removeActions.length };
}
