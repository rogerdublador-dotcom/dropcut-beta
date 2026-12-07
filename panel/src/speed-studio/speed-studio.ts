import {
  buildCurveFromSmartParams,
  buildTimeMapping,
  cloneCurveSpec,
  deriveSmartParamsFromCurve,
  normalizeCurveSpec,
} from "./core/curveEngine";
import type {
  SmartRampParams,
  SpeedAudioMode,
  SpeedCodecPreset,
  SpeedCurveSpec,
  SpeedInterpolationQuality,
  SpeedPreset,
  SpeedSegmentMode,
  SpeedStudioRenderOptions,
} from "./core/types";
import { BUILTIN_SPEED_PRESETS } from "./presets/defaultPresets";
import {
  cancelSpeedStudioRenderJob,
  deleteCustomSpeedPresetOnEngine,
  fetchCustomSpeedPresets,
  getSpeedStudioEngineStatus,
  importAndPlaceSpeedRenderedClips,
  pollSpeedStudioJobProgress,
  saveCustomSpeedPresetOnEngine,
  startSpeedStudioRenderJob,
} from "./adapters/ffmpegEngineAdapter";
import {
  applySpeedAdjustmentLayerToSelection,
  inspectSelectedTimelineClipsForSpeedStudio,
  probeAndApplyNativeSpeedRamp,
  type InspectedSpeedSelection,
} from "./adapters/nativePremiereAdapter";
import { mountSpeedCurveEditor, type CurveViewController } from "./utils/canvasCurveView";

export interface SpeedStudioHostCallbacks {
  logMsg: (text: string, level?: "info" | "ok" | "err" | "") => void;
  setGlobalLoader: (active: boolean, text?: string, pct?: number) => void;
}

let initialized = false;
let refreshSelectionHook: (() => Promise<void>) | null = null;

export function onSpeedStudioTabActivated(host: SpeedStudioHostCallbacks): void {
  if (!initialized) {
    initSpeedStudioTab(host);
  }
  if (refreshSelectionHook) {
    void refreshSelectionHook().catch(() => {});
  }
}

function buildMiniSparklineSvg(curve: SpeedCurveSpec): string {
  const m = buildTimeMapping(curve, 3.0, 28);
  const w = 116;
  const h = 20;
  const maxS = Math.max(2.2, m.maxSpeed);
  const pts = m.samples
    .map((s) => {
      const x = (s.u * w).toFixed(1);
      const normY = Math.min(1, Math.max(0, Math.log(Math.max(0.1, s.speed) / 0.1) / Math.log(maxS / 0.1)));
      const y = (h - 2.5 - normY * (h - 5)).toFixed(1);
      return `${x},${y}`;
    })
    .join(" L ");
  const stroke = curve.style === "action" ? "#fb7185" : "#22d3ee";
  return `<svg viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" style="display:block;background-color:#070c18;border-radius:5px;border:1px solid #1b284d;"><path d="M ${pts}" fill="none" stroke="${stroke}" stroke-width="1.8" stroke-linecap="round"/></svg>`;
}

export function initSpeedStudioTab(host: SpeedStudioHostCallbacks): void {
  if (initialized) return;
  const container = document.getElementById("tab-speedstudio");
  if (!container) return;
  initialized = true;

  try {
    initSpeedStudioTabInner(host);
  } catch (err) {
    host.logMsg(
      `Erro ao inicializar Speed Studio: ${err instanceof Error ? err.message : String(err)}`,
      "err"
    );
  }
}

function initSpeedStudioTabInner(host: SpeedStudioHostCallbacks): void {

  const el = <T extends HTMLElement = HTMLElement>(id: string) =>
    document.getElementById(id) as T;

  let customPresets: SpeedPreset[] = [];
  let styleFilter: "all" | "cinematic" | "action" | "custom" = "all";
  let activePreset: SpeedPreset = BUILTIN_SPEED_PRESETS[0];
  let currentCurve: SpeedCurveSpec = cloneCurveSpec(activePreset.curve);
  let smartParams: SmartRampParams = deriveSmartParamsFromCurve(currentCurve);

  let interpQuality: SpeedInterpolationQuality = "fast";
  let audioMode: SpeedAudioMode = "sync-pitch-keep";
  let codecPreset: SpeedCodecPreset = "h264-fast";
  let insertTimeline = true;

  let inspectedSelection: InspectedSpeedSelection | null = null;
  const batchCheckedIds = new Set<string>();
  const batchOverrides = new Map<string, { presetName: string; curve: SpeedCurveSpec }>();
  let activeJobId: string | null = null;
  let isRendering = false;
  let curveCtrl: CurveViewController;

  const esc = (s: string) =>
    s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");

  function getRefSourceDuration(): number {
    if (inspectedSelection && inspectedSelection.clips.length > 0) {
      const first =
        inspectedSelection.clips.find((c) => batchCheckedIds.has(c.clipId)) ||
        inspectedSelection.clips[0];
      return Math.max(0.3, first.outSeconds - first.inSeconds);
    }
    return 4.0;
  }

  function setBarPct(id: string, val: number, min: number, max: number): void {
    const pct = Math.max(2, Math.min(100, ((val - min) / Math.max(1e-6, max - min)) * 100));
    const node = document.getElementById(id);
    if (node) node.style.width = `${pct.toFixed(0)}%`;
  }

  function syncSmartSlidersFromParams(): void {
    el("spd-val-start").textContent = `${smartParams.startSpeed.toFixed(2)}x`;
    el("spd-val-end").textContent = `${smartParams.endSpeed.toFixed(2)}x`;
    el("spd-val-min").textContent = `${smartParams.minSpeed.toFixed(2)}x`;
    el("spd-val-max").textContent = `${smartParams.maxSpeed.toFixed(1)}x`;
    el("spd-val-accel").textContent = `${Math.round(smartParams.accelPointU * 100)}%`;
    el("spd-val-decel").textContent = `${Math.round(smartParams.decelPointU * 100)}%`;
    el("spd-val-sharp").textContent = `${Math.round(smartParams.sharpness)}%`;
    el("spd-val-int").textContent = `${Math.round(smartParams.intensityPct)}%`;

    setBarPct("spd-bar-start", smartParams.startSpeed, 0.1, 8.0);
    setBarPct("spd-bar-end", smartParams.endSpeed, 0.1, 8.0);
    setBarPct("spd-bar-min", smartParams.minSpeed, 0.1, 2.0);
    setBarPct("spd-bar-max", smartParams.maxSpeed, 1.0, 16.0);
    setBarPct("spd-bar-accel", smartParams.accelPointU, 0.08, 0.45);
    setBarPct("spd-bar-decel", smartParams.decelPointU, 0.25, 0.88);
    setBarPct("spd-bar-sharp", smartParams.sharpness, 0, 100);
    setBarPct("spd-bar-int", smartParams.intensityPct, 25, 180);

    el("spd-switch-reverse").classList.toggle("on", Boolean(currentCurve.reverseSegment?.enabled));
    const badge = el("spd-style-badge");
    badge.textContent = currentCurve.style === "action" ? "ACTION" : "CINEMATIC";
    badge.className = `badge ${currentCurve.style === "action" ? "violet" : "cyan"}`;
  }

  function renderPresetGrid(): void {
    const grid = el("spd-preset-grid");
    const all = [...BUILTIN_SPEED_PRESETS, ...customPresets];
    const filtered = all.filter((p) => {
      if (styleFilter === "custom") return !p.isBuiltin;
      if (styleFilter === "cinematic" || styleFilter === "action") return p.style === styleFilter;
      return true;
    });

    if (filtered.length === 0) {
      grid.innerHTML = `<div class="empty-box" style="width:100%;">Nenhuma curva salva ainda. Ajuste a curva abaixo e clique em Salvar Curva!</div>`;
      return;
    }

    grid.innerHTML = "";
    for (const preset of filtered) {
      const card = document.createElement("div");
      const isAct = preset.id === activePreset.id;
      card.className = `spd-preset-item ${preset.style === "action" ? "action" : ""}${isAct ? " active" : ""}`;
      card.setAttribute("role", "button");
      card.setAttribute("tabindex", "0");
      card.innerHTML = `
        <div class="spd-preset-head">
          <span class="spd-preset-name">${esc(preset.name)}</span>
          <span class="badge ${preset.style === "action" ? "violet" : "cyan"}" style="font-size:8px;padding:1px 5px;">
            ${preset.style === "action" ? "ACT" : "CIN"}
          </span>
        </div>
        ${buildMiniSparklineSvg(preset.curve)}
        <span class="spd-preset-desc">${esc(preset.description)}</span>
      `;
      if (!preset.isBuiltin) {
        const del = document.createElement("span");
        del.textContent = "Excluir";
        del.style.cssText = "font-size:9px;color:#fda4af;margin-top:4px;align-self:flex-end;";
        del.addEventListener("click", async (ev) => {
          ev.stopPropagation();
          try {
            customPresets = await deleteCustomSpeedPresetOnEngine(preset.id);
            renderPresetGrid();
            host.logMsg(`Preset "${preset.name}" removido.`, "info");
          } catch (err) {
            host.logMsg(err instanceof Error ? err.message : String(err), "err");
          }
        });
        card.appendChild(del);
      }

      card.addEventListener("click", () => {
        activePreset = preset;
        currentCurve = cloneCurveSpec(preset.curve);
        smartParams = deriveSmartParamsFromCurve(currentCurve);
        el("spd-active-preset-badge").textContent = preset.name;
        syncSmartSlidersFromParams();
        curveCtrl.setCurve(currentCurve, getRefSourceDuration());
        renderPresetGrid();
        host.logMsg(`Preset "${preset.name}" carregado na curva.`, "info");
      });

      grid.appendChild(card);
    }
  }

  function renderBatchList(): void {
    const listEl = el("spd-batch-list");
    const warnEl = el("spd-warnings-box");
    const badgeEl = el("spd-batch-badge");
    const bannerEl = el("spd-sel-banner");

    if (!inspectedSelection || inspectedSelection.clips.length === 0) {
      badgeEl.textContent = "0 CLIPES";
      warnEl.style.display = "none";
      bannerEl.textContent =
        "Selecione 1 ou mais takes na timeline e clique em Aplicar Direto ou Ler Seleção.";
      listEl.innerHTML = `<div class="empty-box">Clique em "Ler Seleção" no topo para listar os clipes em lote.</div>`;
      return;
    }

    if (inspectedSelection.warnings.length > 0) {
      warnEl.style.display = "block";
      warnEl.textContent = inspectedSelection.warnings.join(" | ");
    } else {
      warnEl.style.display = "none";
    }

    const total = inspectedSelection.clips.length;
    const checkedCount = Array.from(batchCheckedIds).length;
    badgeEl.textContent = `${checkedCount}/${total} CLIPES`;
    bannerEl.textContent = `${total} take(s) selecionado(s) em "${inspectedSelection.sequenceName}" • Pronto para aplicar ${activePreset.name}!`;

    listEl.innerHTML = "";
    for (const clip of inspectedSelection.clips) {
      const checked = batchCheckedIds.has(clip.clipId);
      const ov = batchOverrides.get(clip.clipId);
      const srcDur = Math.max(0.1, clip.outSeconds - clip.inSeconds);
      const previewMap = buildTimeMapping(ov ? ov.curve : currentCurve, srcDur, 64);

      const row = document.createElement("div");
      row.className = `spd-batch-item${checked ? " selected" : ""}`;
      row.innerHTML = `
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:4px;">
          <div style="display:flex;align-items:center;min-width:0;">
            <div class="stem-check-box${checked ? " on" : ""}" style="margin-right:7px;">${checked ? "✓" : ""}</div>
            <span style="font-size:11px;font-weight:700;color:#f8fafc;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(clip.clipName)}</span>
          </div>
          <span class="badge ${clip.mediaPath ? "cyan" : "amber"}" style="font-size:8.5px;">V${clip.trackIndex + 1} • ${srcDur.toFixed(1)}s → ${previewMap.outputDurationSec.toFixed(1)}s</span>
        </div>
        <div style="display:flex;justify-content:space-between;align-items:center;">
          <span style="font-size:9.5px;color:${ov ? "#fde047" : "#94a3b8"};">
            ${ov ? `Curva própria: ${esc(ov.presetName)}` : `Curva global (${esc(activePreset.name)})`}
          </span>
          <span class="tl-mini-btn spd-pin-curve" style="font-size:9px;min-height:20px;padding:2px 7px;">
            ${ov ? "Usar Global" : "Fixar Curva"}
          </span>
        </div>
      `;

      row.querySelector(".stem-check-box")?.addEventListener("click", (ev) => {
        ev.stopPropagation();
        if (batchCheckedIds.has(clip.clipId)) batchCheckedIds.delete(clip.clipId);
        else batchCheckedIds.add(clip.clipId);
        renderBatchList();
        curveCtrl.setSourceDuration(getRefSourceDuration());
      });

      row.querySelector(".spd-pin-curve")?.addEventListener("click", (ev) => {
        ev.stopPropagation();
        if (batchOverrides.has(clip.clipId)) {
          batchOverrides.delete(clip.clipId);
        } else {
          batchOverrides.set(clip.clipId, {
            presetName: activePreset.name,
            curve: cloneCurveSpec(currentCurve),
          });
        }
        renderBatchList();
      });

      listEl.appendChild(row);
    }
  }

  curveCtrl = mountSpeedCurveEditor({
    container: el("spd-curve-svg-wrap"),
    initialCurve: currentCurve,
    sourceDurationSec: 4.0,
    onChange(updated, summary, selectedId) {
      currentCurve = updated;
      el("spd-m-src").textContent = `${summary.sourceDurationSec.toFixed(2)}s`;
      el("spd-m-out").textContent = `${summary.outputDurationSec.toFixed(2)}s`;
      el("spd-m-min").textContent = `${summary.minSpeed.toFixed(2)}x`;
      el("spd-m-max").textContent = `${summary.maxSpeed.toFixed(2)}x`;
      el("spd-m-avg").textContent = `${summary.avgSpeed.toFixed(2)}x`;

      const selPt = updated.points.find((p) => p.id === selectedId);
      if (selPt) {
        el("spd-sel-point-label").textContent = `Ponto ${(selPt.u * 100).toFixed(0)}%: ${selPt.speed.toFixed(2)}x`;
        document.querySelectorAll(".spd-segmode-pill").forEach((pill) => {
          pill.classList.toggle("active", pill.getAttribute("data-segmode") === selPt.segmentMode);
        });
      }
      renderBatchList();
    },
  });

  document.querySelectorAll(".spd-style-pill").forEach((pill) => {
    pill.addEventListener("click", () => {
      styleFilter = (pill.getAttribute("data-spdstyle") || "all") as typeof styleFilter;
      document.querySelectorAll(".spd-style-pill").forEach((p) => p.classList.remove("active"));
      pill.classList.add("active");
      renderPresetGrid();
    });
  });

  document.querySelectorAll(".spd-segmode-pill").forEach((pill) => {
    pill.addEventListener("click", () => {
      const mode = (pill.getAttribute("data-segmode") || "bezier") as SpeedSegmentMode;
      const selId = curveCtrl.getSelectedPointId();
      const pt = currentCurve.points.find((p) => p.id === selId);
      if (!pt) return;
      pt.segmentMode = mode;
      curveCtrl.setCurve(currentCurve, getRefSourceDuration());
    });
  });

  el("btn-spd-add-point").addEventListener("click", () => {
    if (!curveCtrl.addPointAt(0.5, 1.0)) {
      host.logMsg("Limite de pontos atingido ou posição ocupada.", "info");
    }
  });

  el("btn-spd-del-point").addEventListener("click", () => {
    if (!curveCtrl.deleteSelectedPoint()) {
      host.logMsg("Os pontos das pontas (0% e 100%) são fixos.", "info");
    }
  });

  el("btn-spd-reset-curve").addEventListener("click", () => {
    currentCurve = cloneCurveSpec(activePreset.curve);
    smartParams = deriveSmartParamsFromCurve(currentCurve);
    syncSmartSlidersFromParams();
    curveCtrl.setCurve(currentCurve, getRefSourceDuration());
    host.logMsg(`Curva restaurada para "${activePreset.name}".`, "info");
  });

  el("btn-spd-save-preset").addEventListener("click", async () => {
    const inp = el<HTMLInputElement>("spd-custom-name");
    const name = inp.value.trim();
    if (!name) {
      host.logMsg("Digite um nome para salvar a curva personalizada.", "err");
      return;
    }
    try {
      const newPreset: SpeedPreset = {
        id: `custom-${Date.now().toString(36)}`,
        name,
        style: currentCurve.style,
        description: `Curva personalizada (${currentCurve.points.length} pontos)`,
        isBuiltin: false,
        recommendedInterpolation: interpQuality,
        curve: cloneCurveSpec(currentCurve),
      };
      customPresets = await saveCustomSpeedPresetOnEngine(newPreset);
      inp.value = "";
      activePreset = newPreset;
      el("spd-active-preset-badge").textContent = newPreset.name;
      renderPresetGrid();
      host.logMsg(`Curva "${name}" salva na biblioteca Speed Studio!`, "ok");
    } catch (err) {
      host.logMsg(err instanceof Error ? err.message : String(err), "err");
    }
  });

  const SMART_BOUNDS: Record<keyof SmartRampParams, [number, number]> = {
    startSpeed: [0.1, 8.0],
    endSpeed: [0.1, 8.0],
    minSpeed: [0.1, 2.0],
    maxSpeed: [1.0, 16.0],
    accelPointU: [0.08, 0.45],
    decelPointU: [0.25, 0.88],
    sharpness: [0, 100],
    intensityPct: [25, 180],
  };

  document.querySelectorAll(".spd-step-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const key = btn.getAttribute("data-spdparam") as keyof SmartRampParams | null;
      const delta = Number(btn.getAttribute("data-spddelta") || "0");
      if (!key || !(key in SMART_BOUNDS) || !Number.isFinite(delta)) return;
      const [minV, maxV] = SMART_BOUNDS[key];
      const nextVal = Math.max(minV, Math.min(maxV, Number(smartParams[key]) + delta));
      smartParams = {
        ...smartParams,
        [key]: Number(nextVal.toFixed(2)),
      };
      if (smartParams.decelPointU <= smartParams.accelPointU + 0.1) {
        smartParams.decelPointU = Math.min(0.88, Number((smartParams.accelPointU + 0.12).toFixed(2)));
      }
      const rev = currentCurve.reverseSegment;
      currentCurve = buildCurveFromSmartParams(smartParams, currentCurve.style, rev);
      syncSmartSlidersFromParams();
      curveCtrl.setCurve(currentCurve, getRefSourceDuration());
    });
  });

  el("spd-toggle-reverse").addEventListener("click", () => {
    const enabled = !currentCurve.reverseSegment?.enabled;
    currentCurve = normalizeCurveSpec({
      ...currentCurve,
      reverseSegment: enabled ? { enabled: true, startU: 0.42, endU: 0.58, speed: 1.2 } : undefined,
    });
    syncSmartSlidersFromParams();
    curveCtrl.setCurve(currentCurve, getRefSourceDuration());
  });

  document.querySelectorAll(".spd-interp-pill").forEach((p) => {
    p.addEventListener("click", () => {
      interpQuality = (p.getAttribute("data-spdinterp") || "fast") as SpeedInterpolationQuality;
      document.querySelectorAll(".spd-interp-pill").forEach((x) => x.classList.remove("active"));
      p.classList.add("active");
    });
  });
  document.querySelectorAll(".spd-audio-pill").forEach((p) => {
    p.addEventListener("click", () => {
      audioMode = (p.getAttribute("data-spdaudio") || "sync-pitch-keep") as SpeedAudioMode;
      document.querySelectorAll(".spd-audio-pill").forEach((x) => x.classList.remove("active"));
      p.classList.add("active");
    });
  });
  document.querySelectorAll(".spd-codec-pill").forEach((p) => {
    p.addEventListener("click", () => {
      codecPreset = (p.getAttribute("data-spdcodec") || "h264-fast") as SpeedCodecPreset;
      document.querySelectorAll(".spd-codec-pill").forEach((x) => x.classList.remove("active"));
      p.classList.add("active");
    });
  });
  el("spd-toggle-timeline").addEventListener("click", () => {
    insertTimeline = !insertTimeline;
    el("spd-switch-timeline").classList.toggle("on", insertTimeline);
  });

  const captureSelectionNow = async () => {
    const sel = await inspectSelectedTimelineClipsForSpeedStudio();
    inspectedSelection = sel;
    batchCheckedIds.clear();
    sel.clips.forEach((c) => batchCheckedIds.add(c.clipId));
    renderBatchList();
    curveCtrl.setSourceDuration(getRefSourceDuration());
    return sel;
  };
  refreshSelectionHook = async () => {
    await captureSelectionNow();
  };

  el("btn-spd-capture-sel").addEventListener("click", async () => {
    try {
      const sel = await captureSelectionNow();
      host.logMsg(
        `Speed Studio: ${sel.clips.length} clipe(s) lido(s) de "${sel.sequenceName}".`,
        sel.clips.length > 0 ? "ok" : "info"
      );
    } catch (err) {
      host.logMsg(err instanceof Error ? err.message : String(err), "err");
    }
  });

  // Tentar Nativo (UXP Time Remapping)
  el("btn-spd-apply-direct").addEventListener("click", async () => {
    try {
      const sel = await captureSelectionNow();
      if (sel.clips.length === 0) {
        host.logMsg("Selecione pelo menos 1 clipe de vídeo na timeline do Premiere.", "err");
        return;
      }

      host.setGlobalLoader(true, "Testando Time Remapping nativo no take...", 45);
      const probe = await probeAndApplyNativeSpeedRamp({
        selection: sel,
        curve: currentCurve,
        clipIds: sel.clips.map((c) => c.clipId),
      });
      host.setGlobalLoader(false);

      el("spd-report-box").style.display = "block";
      el("spd-report-box").innerHTML = `<div style="color:${probe.supported ? "#34d399" : "#fcd34d"};">${esc(probe.reason)}</div>`;
      host.logMsg(probe.reason, probe.supported ? "ok" : "info");
    } catch (err) {
      host.setGlobalLoader(false);
      host.logMsg(err instanceof Error ? err.message : String(err), "err");
    }
  });

  // Camada de Ajuste FX (0s, sem novo arquivo)
  el("btn-spd-adj-layer").addEventListener("click", async () => {
    try {
      const sel = await captureSelectionNow();
      if (sel.clips.length === 0) {
        host.logMsg("Selecione pelo menos 1 clipe na timeline para criar a Camada de Ajuste FX.", "err");
        return;
      }

      host.setGlobalLoader(true, `Criando Camada de Ajuste FX (${activePreset.name})...`, 60);
      const placed = await applySpeedAdjustmentLayerToSelection({
        selection: sel,
        curve: currentCurve,
        presetName: activePreset.name,
      });
      host.setGlobalLoader(false);

      el("spd-report-box").style.display = "block";
      el("spd-report-box").innerHTML = `<div class="spd-report-ok">✓ Camada de Ajuste "<b>Speed FX: ${esc(activePreset.name)}</b>" aplicada em <b>V${placed.trackIndex + 1}</b> (${placed.startSeconds.toFixed(1)}s → ${placed.endSeconds.toFixed(1)}s) com Zoom Dinâmico + Motion Blur!</div>`;
      host.logMsg(`Camada de Ajuste FX (${activePreset.name}) aplicada em V${placed.trackIndex + 1}!`, "ok");
    } catch (err) {
      host.setGlobalLoader(false);
      host.logMsg(err instanceof Error ? err.message : String(err), "err");
    }
  });

  el("btn-spd-cancel").addEventListener("click", async () => {
    if (!activeJobId) return;
    try {
      await cancelSpeedStudioRenderJob(activeJobId);
      host.logMsg("Cancelamento enviado para o Speed Studio...", "info");
    } catch {
      // ignore
    }
  });

  // Render GPU Turbo (Speed Ramp real com curva Bézier + áudio sync + inserção na timeline V2+)
  const runGpuSpeedRender = async () => {
    if (isRendering) return;
    const sel = await captureSelectionNow().catch((err) => {
      host.logMsg(err instanceof Error ? err.message : String(err), "err");
      return null;
    });
    if (!sel) return;

    const selectedClips = sel.clips.filter((c) => batchCheckedIds.has(c.clipId));
    if (selectedClips.length === 0) {
      host.logMsg("Selecione pelo menos 1 clipe de vídeo na timeline do Premiere.", "err");
      return;
    }

    const invalidClips = selectedClips.filter((c) => !c.mediaPath);
    const renderableClips = selectedClips
      .filter((c) => Boolean(c.mediaPath))
      .map((c) => {
        const ov = batchOverrides.get(c.clipId);
        return ov ? { ...c, curveOverride: ov.curve } : c;
      });

    if (renderableClips.length === 0) {
      el("spd-report-box").style.display = "block";
      el("spd-report-box").innerHTML = `<div style="color:#fcd34d;">Este take é aninhado/Multicam e não tem arquivo de mídia direto. Achate (Flatten) o corte ou use <b>+ Camada de Ajuste FX (0s)</b>.</div>`;
      host.logMsg("Clipes aninhados/Multicam não possuem arquivo físico para render FFmpeg.", "err");
      return;
    }

    const options: SpeedStudioRenderOptions = {
      method: "render",
      interpolation: interpQuality,
      audioMode,
      codec: codecPreset,
      targetFps: sel.sequenceFps,
      insertIntoTimeline: insertTimeline,
      binName: "DropCut Speed Studio",
    };

    isRendering = true;
    el("btn-spd-cancel").style.display = "flex";
    el("spd-progress-wrap").classList.add("visible");
    el("spd-progress-fill").style.width = "3%";
    el("spd-progress-stage").textContent = "Renderizando (GPU Turbo)...";
    el("spd-progress-pct").textContent = "3%";
    el("spd-report-box").style.display = "block";
    el("spd-report-box").innerHTML = `<div style="color:#67e8f9;">⚡ Processando Speed Ramp (${esc(activePreset.name)}) em GPU Turbo para ${renderableClips.length} take(s)...</div>`;
    host.setGlobalLoader(true, "Renderizando Speed Ramp (GPU Turbo)...", 3);

    try {
      const jobId = await startSpeedStudioRenderJob({
        clips: renderableClips,
        curve: currentCurve,
        options,
      });
      activeJobId = jobId;

      while (true) {
        await new Promise((r) => setTimeout(r, 200));
        const st = await pollSpeedStudioJobProgress(jobId);
        el("spd-progress-fill").style.width = `${st.progress}%`;
        el("spd-progress-stage").textContent = st.stage;
        el("spd-progress-pct").textContent = `${st.progress}%`;
        host.setGlobalLoader(true, st.stage, st.progress);

        if (st.status === "done" || st.status === "error" || st.status === "cancelled") {
          const lines: string[] = [];
          if (invalidClips.length > 0) {
            lines.push(
              `<div class="spd-report-err">• Ignorados (sem arquivo): ${invalidClips.map((x) => esc(x.clipName)).join(", ")}</div>`
            );
          }
          for (const rep of st.results) {
            if (rep.ok) {
              lines.push(
                `<div class="spd-report-ok">✓ ${esc(rep.clipName)}: ${rep.sourceDurationSec.toFixed(2)}s → ${rep.outputDurationSec.toFixed(2)}s (${(rep.elapsedMs / 1000).toFixed(1)}s)</div>`
              );
            } else {
              lines.push(
                `<div class="spd-report-err">✕ ${esc(rep.clipName)}: ${esc(rep.error || "Erro")}</div>`
              );
            }
          }

          if (st.status === "done") {
            const placed = await importAndPlaceSpeedRenderedClips({
              project: sel.project,
              sequence: sel.sequence,
              reports: st.results,
              clips: renderableClips,
              options,
            });
            lines.push(
              `<div style="color:#67e8f9;margin-top:4px;font-weight:700;">Importados na Bin: ${placed.importedCount} • Inseridos na Timeline: ${placed.placedCount}</div>`
            );
            host.logMsg(`Speed Studio concluído: ${placed.importedCount} arquivo(s) inserido(s)!`, "ok");
          } else if (st.status === "cancelled") {
            host.logMsg("Renderização do Speed Studio cancelada.", "info");
          } else {
            host.logMsg(st.error || "Erro ao renderizar.", "err");
          }

          el("spd-report-box").style.display = "block";
          el("spd-report-box").innerHTML = lines.join("");
          break;
        }
      }
    } catch (err) {
      el("spd-report-box").style.display = "block";
      el("spd-report-box").innerHTML = `<div class="spd-report-err">✕ ${esc(err instanceof Error ? err.message : String(err))}</div>`;
      host.logMsg(err instanceof Error ? err.message : String(err), "err");
    } finally {
      isRendering = false;
      activeJobId = null;
      el("btn-spd-cancel").style.display = "none";
      host.setGlobalLoader(false);
    }
  };

  el("btn-spd-apply-hero").addEventListener("click", () => {
    void runGpuSpeedRender();
  });
  el("btn-spd-apply").addEventListener("click", () => {
    void runGpuSpeedRender();
  });

  syncSmartSlidersFromParams();
  renderPresetGrid();
  host.logMsg("Speed Studio pronto: 8 presets carregados.", "info");

  void getSpeedStudioEngineStatus()
    .then((st) => {
      el("spd-engine-badge").textContent = st.hardwareEncoder
        ? `GPU ${st.hardwareEncoder.replace("h264_", "").toUpperCase()}`
        : `FFMPEG ${st.ffmpegVersion}`;
    })
    .catch(() => {
      el("spd-engine-badge").textContent = "MODO PREMIERE";
    });

  void fetchCustomSpeedPresets()
    .then((list) => {
      customPresets = list;
      renderPresetGrid();
    })
    .catch(() => {
      // ignore if engine offline
    });
}
