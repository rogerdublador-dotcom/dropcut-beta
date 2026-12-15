import type {
  AudioClipTrackItem,
  ClipProjectItem,
  premierepro,
  Project,
  ProjectItem,
  Sequence,
  VideoClipTrackItem,
} from "@adobe/premierepro";
import {
  resolvePrprojMulticamAnglesOnEngine,
  type MulticamClipInput,
  type MulticamSyncedClip,
  type PrprojCutQuery,
} from "../services/engineClient";
import { ensureBin, findProjectItemsByPaths, isVideoClipTrackItem } from "./timeline";
import { placeAdjustmentLayerAtSpan } from "./effects";

// eslint-disable-next-line @typescript-eslint/no-require-imports
const ppro = require("premierepro") as premierepro;

export interface ScannedMulticamTrack {
  trackIndex: number;
  trackLabel: string;
  clipCount: number;
  totalDurationSeconds: number;
  sampleNames: string[];
  linkedVideoCount: number;
}

export interface ScannedMulticamClipRuntime {
  id: string;
  audioItem: AudioClipTrackItem;
  linkedVideoItems: Array<{ item: VideoClipTrackItem; oldStartSeconds: number }>;
}

export interface MulticamScanResult {
  project: Project;
  sequence: Sequence;
  sequenceName: string;
  suggestedRefTrackIndex: number;
  tracks: ScannedMulticamTrack[];
  clips: MulticamClipInput[];
  runtimeMap: Map<string, ScannedMulticamClipRuntime>;
}

/**
 * Scans all audio & linked video tracks in the active Premiere sequence so the user can
 * choose a master reference track and run offline Syncaila-style audio alignment.
 */
export async function scanSequenceForMulticam(): Promise<MulticamScanResult> {
  const project = await ppro.Project.getActiveProject();
  if (!project) throw new Error("Nenhum projeto ativo no Premiere.");
  const sequence = await project.getActiveSequence();
  if (!sequence) throw new Error("Nenhuma sequência ativa no Premiere.");

  const [audioTrackCount, videoTrackCount] = await Promise.all([
    sequence.getAudioTrackCount(),
    sequence.getVideoTrackCount(),
  ]);

  // Index all video clips so linked Video+Audio stay locked cleanly during sync moves
  interface IndexedVideo {
    item: VideoClipTrackItem;
    mediaPath: string;
    startSeconds: number;
    inSeconds: number;
  }
  const allVideoClips: IndexedVideo[] = [];
  for (let v = 0; v < videoTrackCount; v++) {
    const vTrack = await sequence.getVideoTrack(v);
    const vItems = vTrack.getTrackItems(ppro.Constants.TrackItemType.CLIP, false);
    for (const vc of vItems) {
      try {
        const pi = await vc.getProjectItem();
        const cpi = ppro.ClipProjectItem.cast(pi);
        const mediaPath = cpi ? await cpi.getMediaFilePath() : "";
        if (!mediaPath) continue;
        const [st, inPt] = await Promise.all([vc.getStartTime(), vc.getInPoint()]);
        allVideoClips.push({
          item: vc,
          mediaPath: mediaPath.toLowerCase(),
          startSeconds: st.seconds,
          inSeconds: inPt.seconds,
        });
      } catch {
        // Skip synthetic items (adjustment layers / graphics without media path)
      }
    }
  }

  const tracks: ScannedMulticamTrack[] = [];
  const clips: MulticamClipInput[] = [];
  const runtimeMap = new Map<string, ScannedMulticamClipRuntime>();

  for (let a = 0; a < audioTrackCount; a++) {
    const aTrack = await sequence.getAudioTrack(a);
    const aItems = aTrack.getTrackItems(ppro.Constants.TrackItemType.CLIP, false);
    if (aItems.length === 0) continue;

    let totalDur = 0;
    let linkedVideoCount = 0;
    const sampleNames: string[] = [];

    for (let idx = 0; idx < aItems.length; idx++) {
      const ac = aItems[idx];
      try {
        const pi = await ac.getProjectItem();
        const cpi = ppro.ClipProjectItem.cast(pi);
        const mediaPath = cpi ? await cpi.getMediaFilePath() : "";
        if (!mediaPath) continue;

        const [name, st, dur, inPt, outPt] = await Promise.all([
          ac.getName(),
          ac.getStartTime(),
          ac.getDuration(),
          ac.getInPoint(),
          ac.getOutPoint(),
        ]);

        const clipDur = Math.max(0.1, dur.seconds);
        totalDur += clipDur;
        if (sampleNames.length < 2 && name) sampleNames.push(name);

        const normPath = mediaPath.toLowerCase();
        const matchedVideos = allVideoClips
          .filter(
            (vc) =>
              vc.mediaPath === normPath &&
              Math.abs(vc.startSeconds - st.seconds) < 0.025 &&
              Math.abs(vc.inSeconds - inPt.seconds) < 0.025
          )
          .map((vc) => ({ item: vc.item, oldStartSeconds: vc.startSeconds }));

        linkedVideoCount += matchedVideos.length;

        const id = `A${a}_I${idx}_${Math.round(st.seconds * 1000)}`;
        clips.push({
          id,
          name: name || `Clipe A${a + 1}`,
          trackIndex: a,
          mediaPath,
          inSeconds: inPt.seconds,
          outSeconds: outPt.seconds,
          sequenceStartSeconds: st.seconds,
        });

        runtimeMap.set(id, {
          id,
          audioItem: ac,
          linkedVideoItems: matchedVideos,
        });
      } catch {
        // Ignore unmapped clips
      }
    }

    if (sampleNames.length > 0 || totalDur > 0) {
      tracks.push({
        trackIndex: a,
        trackLabel: `A${a + 1}`,
        clipCount: aItems.length,
        totalDurationSeconds: Number(totalDur.toFixed(1)),
        sampleNames,
        linkedVideoCount,
      });
    }
  }

  if (tracks.length < 2 && clips.length < 2) {
    throw new Error("Coloque pelo menos 2 faixas/clipes de áudio na sequência para sincronizar.");
  }

  // Prefer track without linked video (external audio mixer/recorder) OR longest total duration
  let suggested = tracks[0].trackIndex;
  let bestScore = -1;
  for (const tr of tracks) {
    const externalBonus = tr.linkedVideoCount === 0 ? 1.35 : 1.0;
    const score = tr.totalDurationSeconds * externalBonus;
    if (score > bestScore) {
      bestScore = score;
      suggested = tr.trackIndex;
    }
  }

  return {
    project,
    sequence,
    sequenceName: sequence.name || "Sequência",
    suggestedRefTrackIndex: suggested,
    tracks,
    clips,
    runtimeMap,
  };
}

/**
 * Applies computed timeline offsets onto Audio + Video tracks inside Premiere Pro.
 * Automatically checks whether linked Video clips already moved alongside Audio to
 * guarantee zero double-shifting.
 */
export async function applyMulticamSyncToTimeline(
  scan: MulticamScanResult,
  syncedClips: MulticamSyncedClip[],
  opts?: {
    separateTracks?: boolean;
    isolateUnsynced?: boolean;
    markUnsyncedLayer?: boolean;
  }
): Promise<{
  movedAudioCount: number;
  movedVideoCount: number;
  separatedTracks: boolean;
  unsyncedCount: number;
  unsyncedLayerPlaced: boolean;
}> {
  const toMove = syncedClips.filter(
    (c) => c.matched && Math.abs(c.deltaSeconds) >= 0.002
  );

  let movedAudioCount = 0;
  let movedVideoCount = 0;

  if (toMove.length > 0) {
    // Step 1: Move all matched audio track items
    let okAudio = false;

    scan.project.lockedAccess(() => {
      okAudio = scan.project.executeTransaction((compoundAction) => {
        for (const itemRes of toMove) {
          const rt = scan.runtimeMap.get(itemRes.id);
          if (!rt) continue;
          const deltaTick = ppro.TickTime.createWithSeconds(itemRes.deltaSeconds);
          compoundAction.addAction(rt.audioItem.createMoveAction(deltaTick));
          movedAudioCount += 1;
        }
      }, "DropCut Multicam: Sincronizar Áudios");
    });

    if (!okAudio) {
      throw new Error("Premiere recusou mover os clipes de áudio (verifique se alguma faixa está travada).");
    }

    // Step 2: Move linked video items ONLY if Premiere did not auto-shift them via Link Selection
    const pendingVideoMoves: Array<{ item: VideoClipTrackItem; deltaSeconds: number }> = [];
    for (const itemRes of toMove) {
      const rt = scan.runtimeMap.get(itemRes.id);
      if (!rt) continue;
      const moveThresh = Math.min(0.001, Math.abs(itemRes.deltaSeconds) * 0.25);
      for (const lv of rt.linkedVideoItems) {
        const curStart = await lv.item.getStartTime();
        if (Math.abs(curStart.seconds - lv.oldStartSeconds) <= moveThresh) {
          pendingVideoMoves.push({ item: lv.item, deltaSeconds: itemRes.deltaSeconds });
        }
      }
    }

    if (pendingVideoMoves.length > 0) {
      scan.project.lockedAccess(() => {
        const okVideo = scan.project.executeTransaction((compoundAction) => {
          for (const mv of pendingVideoMoves) {
            compoundAction.addAction(
              mv.item.createMoveAction(ppro.TickTime.createWithSeconds(mv.deltaSeconds))
            );
            movedVideoCount += 1;
          }
        }, "DropCut Multicam: Sincronizar Câmeras (Vídeo)");

        if (!okVideo) {
          movedVideoCount = 0;
        }
      });
    }
  }

  // Step 3: Optionally space out contiguous synced tracks vertically (0->0, 1->2, 2->4, ...)
  let separatedTracks = false;
  if (opts?.separateTracks !== false) {
    try {
      const seqEditor = ppro.SequenceEditor.getEditor(scan.sequence);
      const occupiedTracks = Array.from(new Set(scan.tracks.map((t) => t.trackIndex))).sort((a, b) => a - b);
      const zeroTick = ppro.TickTime.createWithSeconds(0);

      // Process from highest occupied track downward so higher empty spacer tracks never collide
      for (let i = occupiedTracks.length - 1; i >= 1; i--) {
        const srcIdx = occupiedTracks[i];
        const targetIdx = i * 2;
        const deltaTracks = targetIdx - srcIdx;
        if (deltaTracks <= 0) continue;

        try {
          const [vCount, aCount] = await Promise.all([
            scan.sequence.getVideoTrackCount(),
            scan.sequence.getAudioTrackCount(),
          ]);

          if (srcIdx < vCount) {
            const vTrack = await scan.sequence.getVideoTrack(srcIdx);
            const vItems = vTrack.getTrackItems(ppro.Constants.TrackItemType.CLIP, false);
            if (vItems.length > 0) {
              scan.project.lockedAccess(() => {
                scan.project.executeTransaction((ca) => {
                  for (const vi of vItems) {
                    ca.addAction(
                      seqEditor.createCloneTrackItemAction(
                        vi,
                        zeroTick,
                        deltaTracks,
                        deltaTracks,
                        true,
                        false
                      )
                    );
                  }
                }, `DropCut Multicam: Separar V${srcIdx + 1} -> V${targetIdx + 1}`);
              });

              ppro.TrackItemSelection.createEmptySelection((sel) => {
                for (const vi of vItems) sel.addItem(vi, true);
                scan.project.lockedAccess(() => {
                  scan.project.executeTransaction((ca) => {
                    ca.addAction(
                      seqEditor.createRemoveItemsAction(sel, false, ppro.Constants.MediaType.VIDEO, false)
                    );
                  }, `DropCut Multicam: Limpar V${srcIdx + 1}`);
                });
              });
              separatedTracks = true;
            }
          }

          if (srcIdx < aCount) {
            const aTrack = await scan.sequence.getAudioTrack(srcIdx);
            const aItems = aTrack.getTrackItems(ppro.Constants.TrackItemType.CLIP, false);
            if (aItems.length > 0) {
              scan.project.lockedAccess(() => {
                scan.project.executeTransaction((ca) => {
                  for (const ai of aItems) {
                    ca.addAction(
                      seqEditor.createCloneTrackItemAction(
                        ai,
                        zeroTick,
                        0,
                        deltaTracks,
                        false,
                        false
                      )
                    );
                  }
                }, `DropCut Multicam: Separar A${srcIdx + 1} -> A${targetIdx + 1}`);
              });

              ppro.TrackItemSelection.createEmptySelection((sel) => {
                for (const ai of aItems) sel.addItem(ai, true);
                scan.project.lockedAccess(() => {
                  scan.project.executeTransaction((ca) => {
                    ca.addAction(
                      seqEditor.createRemoveItemsAction(sel, false, ppro.Constants.MediaType.AUDIO, false)
                    );
                  }, `DropCut Multicam: Limpar A${srcIdx + 1}`);
                });
              });
              separatedTracks = true;
            }
          }
        } catch {
          // Skip track separation if user locked track or premiere doesn't allow vertical clone
        }
      }
    } catch {
      // Safe fallback to horizontal sync only
    }
  }

  // Step 4: Isolate unmatched clips cleanly after the synced block + optional "NÃO SINCRONIZADO" Adjustment Layer
  const unmatchedClips = syncedClips.filter((c) => !c.matched);
  let unsyncedLayerPlaced = false;

  if (unmatchedClips.length > 0 && opts?.isolateUnsynced !== false) {
    let syncedMaxEnd = 0;
    for (const sc of syncedClips) {
      if (sc.matched) {
        const endSec = sc.newStartSeconds + Math.max(0.5, sc.durationSeconds || 0);
        if (endSec > syncedMaxEnd) syncedMaxEnd = endSec;
      }
    }

    const step = separatedTracks ? 2 : 1;
    const occupiedSorted = Array.from(new Set(scan.tracks.map((t) => t.trackIndex))).sort((a, b) => a - b);
    const resolveFinalTrackIdx = (origTrackIdx: number): number => {
      if (!separatedTracks) return origTrackIdx;
      const pos = occupiedSorted.indexOf(origTrackIdx);
      return pos >= 1 ? pos * step : origTrackIdx;
    };

    const unsyncedStartSec = syncedMaxEnd > 0 ? syncedMaxEnd + 6.0 : 0;
    let cursorSec = unsyncedStartSec;
    let maxUnsyncedVideoTrack = 0;

    // Rescan moved track items so we move exact current Audio + Video items even if tracks were separated
    const audioCountNow = await scan.sequence.getAudioTrackCount();
    const videoCountNow = await scan.sequence.getVideoTrackCount();
    const audioTrackItemsCache = new Map<number, AudioClipTrackItem[]>();
    const videoTrackItemsCache = new Map<number, VideoClipTrackItem[]>();

    for (let a = 0; a < audioCountNow; a++) {
      const tr = await scan.sequence.getAudioTrack(a);
      audioTrackItemsCache.set(a, tr.getTrackItems(ppro.Constants.TrackItemType.CLIP, false));
    }
    for (let v = 0; v < videoCountNow; v++) {
      const tr = await scan.sequence.getVideoTrack(v);
      videoTrackItemsCache.set(v, tr.getTrackItems(ppro.Constants.TrackItemType.CLIP, false));
    }

    for (const uc of unmatchedClips) {
      const finalTrackIdx = resolveFinalTrackIdx(uc.trackIndex);
      if (finalTrackIdx > maxUnsyncedVideoTrack) maxUnsyncedVideoTrack = finalTrackIdx;

      const origClipInput = scan.clips.find((c) => c.id === uc.id);
      const origInSec = origClipInput?.inSeconds ?? 0;

      // Match current track item by name + inPoint + oldStart
      let targetAudio: AudioClipTrackItem | undefined;
      for (const ai of audioTrackItemsCache.get(finalTrackIdx) ?? []) {
        try {
          const [nm, inPt, st] = await Promise.all([ai.getName(), ai.getInPoint(), ai.getStartTime()]);
          if (
            nm === uc.name &&
            Math.abs(inPt.seconds - origInSec) < 0.05 &&
            Math.abs(st.seconds - uc.oldStartSeconds) < 0.15
          ) {
            targetAudio = ai;
            break;
          }
        } catch {
          // Ignore
        }
      }

      if (targetAudio) {
        const curAStart = await targetAudio.getStartTime();
        const deltaA = cursorSec - curAStart.seconds;
        if (Math.abs(deltaA) >= 0.002) {
          scan.project.lockedAccess(() => {
            scan.project.executeTransaction((ca) => {
              ca.addAction(targetAudio!.createMoveAction(ppro.TickTime.createWithSeconds(deltaA)));
            }, "DropCut Multicam: Separar não sincronizado (Áudio)");
          });
        }

        // Also ensure linked video moves cleanly if Link Selection didn't shift it
        for (const vi of videoTrackItemsCache.get(finalTrackIdx) ?? []) {
          try {
            const [vIn, vSt] = await Promise.all([vi.getInPoint(), vi.getStartTime()]);
            if (Math.abs(vIn.seconds - origInSec) < 0.05 && Math.abs(vSt.seconds - uc.oldStartSeconds) < 0.15) {
              const deltaV = cursorSec - vSt.seconds;
              if (Math.abs(deltaV) >= 0.002) {
                scan.project.lockedAccess(() => {
                  scan.project.executeTransaction((ca) => {
                    ca.addAction(vi.createMoveAction(ppro.TickTime.createWithSeconds(deltaV)));
                  }, "DropCut Multicam: Separar não sincronizado (Vídeo)");
                });
              }
              break;
            }
          } catch {
            // Ignore
          }
        }
      }

      const dur = Math.max(1.0, uc.durationSeconds || 5.0);
      cursorSec += dur + 1.0;
    }

    const unsyncedEndSec = Math.max(unsyncedStartSec + 1.0, cursorSec - 1.0);
    if (opts?.markUnsyncedLayer !== false) {
      try {
        await placeAdjustmentLayerAtSpan({
          project: scan.project,
          sequence: scan.sequence,
          startSeconds: unsyncedStartSec,
          endSeconds: unsyncedEndSec,
          destTrackIdx: maxUnsyncedVideoTrack + 1,
          trackItemName: "NÃO SINCRONIZADO",
          labelColorKey: "mango",
          preferDedicatedProjectItem: true,
        });
        unsyncedLayerPlaced = true;
      } catch {
        // Non-fatal if Premiere blocks adjustment import
      }
    }
  }

  return {
    movedAudioCount,
    movedVideoCount,
    separatedTracks,
    unsyncedCount: unmatchedClips.length,
    unsyncedLayerPlaced,
  };
}

export interface MulticamDiskFileEntry {
  id: string;
  name: string;
  mediaPath: string;
  trackIndex: number;
  isAudioOnly: boolean;
}

/**
 * Imports user-selected camera video takes and external master audios from disk, then places
 * all synced clips either into a brand-new Premiere sequence (opened in Program) or at the
 * playhead of the active timeline sequence, leaving empty spacer tracks between cameras when enabled.
 */
export async function placeSyncedMulticamFilesOnPremiere(opts: {
  destination: "new-sequence" | "active-timeline";
  files: MulticamDiskFileEntry[];
  syncedResults: MulticamSyncedClip[];
  separateTracks?: boolean;
  isolateUnsynced?: boolean;
  markUnsyncedLayer?: boolean;
}): Promise<{
  sequenceName: string;
  placedCount: number;
  trackStep: number;
  unsyncedCount: number;
  unsyncedLayerPlaced: boolean;
}> {
  const project = await ppro.Project.getActiveProject();
  if (!project) throw new Error("Nenhum projeto ativo no Premiere.");

  const trackStep = opts.separateTracks !== false ? 2 : 1;
  const bin = await ensureBin(project, "DropCut Multicam");
  const rootFolder = await project.getRootItem();
  const targetBin: ProjectItem = bin?.projectItem ?? (rootFolder as unknown as ProjectItem);

  const uniquePaths = Array.from(new Set(opts.files.map((f) => f.mediaPath)));
  const imported = await project.importFiles(uniquePaths, true, targetBin, false);
  if (!imported) {
    throw new Error("Falha ao importar os arquivos de câmera/áudio para o Premiere.");
  }

  const searchFolder = bin?.folder ?? rootFolder;
  const itemMap = await findProjectItemsByPaths(searchFolder, uniquePaths);

  let sequence: Sequence | null = null;
  let baseOffsetSeconds = 0;
  let alreadyPlacedSeedId: string | null = null;

  if (opts.destination === "new-sequence") {
    const stamp = new Date().toLocaleTimeString("pt-BR", {
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
    const seqName = `DropCut Multicam (${stamp})`;

    // Prefer first matched Camera 1 video clip (or any matched video clip) as sequence preset seed
    const cam1First = opts.files.find((f) => {
      if (f.trackIndex !== 0 || f.isAudioOnly) return false;
      const r = opts.syncedResults.find((x) => x.id === f.id);
      return r ? r.matched : true;
    }) ?? opts.files.find((f) => f.trackIndex === 0 && !f.isAudioOnly);

    const seedProjItem = cam1First ? itemMap.get(cam1First.mediaPath) : undefined;
    const seedClipProj = seedProjItem ? ppro.ClipProjectItem.cast(seedProjItem) : undefined;

    if (cam1First && seedClipProj) {
      sequence = await project.createSequenceFromMedia(
        seqName,
        [seedClipProj as unknown as ClipProjectItem],
        targetBin
      );
      alreadyPlacedSeedId = cam1First.id;
    } else {
      sequence = await project.createSequence(seqName);
    }

    if (!sequence) {
      throw new Error("Não foi possível criar a nova sequência Multicam.");
    }

    await project.openSequence(sequence).catch(() => false);
    await project.setActiveSequence(sequence).catch(() => false);

    // If Camera 1 clip needed to shift right (because master audio or another cam started earlier), shift it now
    if (alreadyPlacedSeedId && cam1First) {
      const seedRes = opts.syncedResults.find((r) => r.id === cam1First.id);
      if (seedRes && seedRes.newStartSeconds > 0.002) {
        const deltaTick = ppro.TickTime.createWithSeconds(seedRes.newStartSeconds);
        const [vTrack0, aTrack0] = await Promise.all([
          sequence.getVideoTrack(0),
          sequence.getAudioTrack(0),
        ]);
        const vItems0 = vTrack0.getTrackItems(ppro.Constants.TrackItemType.CLIP, false);
        const aItems0 = aTrack0.getTrackItems(ppro.Constants.TrackItemType.CLIP, false);
        project.lockedAccess(() => {
          project.executeTransaction((compoundAction) => {
            if (vItems0[0]) compoundAction.addAction(vItems0[0].createMoveAction(deltaTick));
            if (aItems0[0]) compoundAction.addAction(aItems0[0].createMoveAction(deltaTick));
          }, "DropCut Multicam: Ajustar Câmera 1");
        });
      }
    }
  } else {
    sequence = await project.getActiveSequence();
    if (!sequence) {
      throw new Error("Nenhuma sequência ativa na timeline (ou escolha 'Nova Sequência').");
    }
    const playhead = await sequence.getPlayerPosition();
    baseOffsetSeconds = playhead.seconds;
  }

  const seqEditor = ppro.SequenceEditor.getEditor(sequence);
  let placedCount = alreadyPlacedSeedId ? 1 : 0;

  const seedResObj = alreadyPlacedSeedId
    ? opts.syncedResults.find((r) => r.id === alreadyPlacedSeedId)
    : undefined;
  const seedEndSec = seedResObj
    ? seedResObj.newStartSeconds + Math.max(0.5, seedResObj.durationSeconds ?? 5)
    : 0;

  let syncedMaxEnd = alreadyPlacedSeedId && seedEndSec > 0 ? baseOffsetSeconds + seedEndSec : baseOffsetSeconds;

  const matchedFiles: MulticamDiskFileEntry[] = [];
  const unmatchedFiles: MulticamDiskFileEntry[] = [];
  for (const file of opts.files) {
    const res = opts.syncedResults.find((r) => r.id === file.id);
    if (res && !res.matched && opts.isolateUnsynced !== false) {
      unmatchedFiles.push(file);
    } else {
      matchedFiles.push(file);
    }
  }

  matchedFiles.sort((a, b) => a.trackIndex - b.trackIndex);

  let okPlace = false;
  project.lockedAccess(() => {
    okPlace = project.executeTransaction((compoundAction) => {
      for (const file of matchedFiles) {
        if (file.id === alreadyPlacedSeedId) continue;
        const projItem = itemMap.get(file.mediaPath);
        if (!projItem) continue;

        const targetTrack = file.trackIndex * trackStep;
        const res = opts.syncedResults.find((r) => r.id === file.id);
        const targetTimeSec = baseOffsetSeconds + (res ? res.newStartSeconds : 0);
        const durSec = Math.max(0.5, res?.durationSeconds ?? 5);
        if (targetTimeSec + durSec > syncedMaxEnd) {
          syncedMaxEnd = targetTimeSec + durSec;
        }

        const timeTick = ppro.TickTime.createWithSeconds(Math.max(0, targetTimeSec));
        const videoIdx = file.isAudioOnly ? 0 : targetTrack;
        const audioIdx = targetTrack;
        compoundAction.addAction(
          seqEditor.createOverwriteItemAction(projItem, timeTick, videoIdx, audioIdx)
        );
        placedCount += 1;
      }
    }, "DropCut Multicam: Inserir Câmeras e Áudios Sincronizados");
  });

  // Place all unmatched takes clearly separated AFTER the synchronized block + Adjustment Layer "NÃO SINCRONIZADO"
  let unsyncedLayerPlaced = false;
  if (unmatchedFiles.length > 0) {
    const unsyncedStartSec = syncedMaxEnd + 6.0;
    let cursorSec = unsyncedStartSec;
    let maxUnsyncedVideoTrack = 0;

    project.lockedAccess(() => {
      const okUn = project.executeTransaction((compoundAction) => {
        for (const file of unmatchedFiles) {
          if (file.id === alreadyPlacedSeedId) continue;
          const projItem = itemMap.get(file.mediaPath);
          if (!projItem) continue;

          const targetTrack = file.trackIndex * trackStep;
          if (!file.isAudioOnly && targetTrack > maxUnsyncedVideoTrack) {
            maxUnsyncedVideoTrack = targetTrack;
          }
          const res = opts.syncedResults.find((r) => r.id === file.id);
          const durSec = Math.max(1.0, res?.durationSeconds ?? 5);

          const timeTick = ppro.TickTime.createWithSeconds(Math.max(0, cursorSec));
          const videoIdx = file.isAudioOnly ? 0 : targetTrack;
          const audioIdx = targetTrack;
          compoundAction.addAction(
            seqEditor.createOverwriteItemAction(projItem, timeTick, videoIdx, audioIdx)
          );
          placedCount += 1;
          cursorSec += durSec + 1.0;
        }
      }, "DropCut Multicam: Separar Takes Não Sincronizados");
      if (okUn) okPlace = true;
    });

    const unsyncedEndSec = Math.max(unsyncedStartSec + 1.0, cursorSec - 1.0);
    if (opts.markUnsyncedLayer !== false) {
      try {
        await placeAdjustmentLayerAtSpan({
          project,
          sequence,
          startSeconds: unsyncedStartSec,
          endSeconds: unsyncedEndSec,
          destTrackIdx: maxUnsyncedVideoTrack + 1,
          trackItemName: "NÃO SINCRONIZADO",
          labelColorKey: "mango",
          preferDedicatedProjectItem: true,
        });
        unsyncedLayerPlaced = true;
      } catch {
        // Non-fatal if Premiere refuses Adjustment Layer
      }
    }
  }

  if (!okPlace && placedCount <= (alreadyPlacedSeedId ? 1 : 0)) {
    throw new Error("Falha ao inserir os clipes sincronizados na sequência do Premiere.");
  }

  return {
    sequenceName: sequence.name || "Multicam Sync",
    placedCount,
    trackStep,
    unsyncedCount: unmatchedFiles.length,
    unsyncedLayerPlaced,
  };
}

export interface MappedCameraCut {
  clip: VideoClipTrackItem;
  startSeconds: number;
  endSeconds: number;
  inSeconds: number;
  outSeconds: number;
  durationSeconds: number;
  trackIndex: number;
  clipName: string;
}

export interface MappedCameraGroup {
  cameraKey: string;
  displayName: string;
  subtitle: string;
  trackBadges: string[];
  clipCount: number;
  totalDurationSeconds: number;
  isUnflattenedMc: boolean;
  isSequenceItem: boolean;
  hasAmbiguousMcTag: boolean;
  cuts: MappedCameraCut[];
}

export interface SongScopeInfo {
  label: string;
  startSeconds: number;
  endSeconds: number;
  totalTrackCuts: number;
  scopedCuts: number;
}

export interface MappedTimelineCamerasResult {
  project: Project;
  sequence: Sequence;
  sequenceName: string;
  sourceKind: "selection" | "track" | "base-clip";
  videoTrackCount: number;
  scannedTrackIndex: number;
  totalCuts: number;
  baseClipNames: string[];
  matchedBaseCameraKeys: string[];
  requiresFlattenWarning: boolean;
  diagnosticHint: string;
  songScopeInfo?: SongScopeInfo;
  cameras: MappedCameraGroup[];
}

function getFileBaseName(rawPath: string): string {
  const parts = String(rawPath || "").split(/[\\/]/).filter(Boolean);
  return parts.length > 0 ? parts[parts.length - 1] : rawPath;
}

/**
 * Selects a specific set of video clips on the active Premiere timeline.
 */
export function selectCameraCutsOnTimeline(
  sequence: Sequence,
  clips: VideoClipTrackItem[]
): number {
  if (clips.length === 0) return 0;
  let added = 0;
  ppro.TrackItemSelection.createEmptySelection((sel) => {
    for (const clip of clips) {
      if (sel.addItem(clip, true)) {
        added += 1;
      }
    }
    sequence.setSelection(sel);
  });
  return added;
}

async function resolveMulticamTrackNames(
  projectItem: ClipProjectItem
): Promise<Map<number, string>> {
  const map = new Map<number, string>();
  try {
    const innerSeq = await projectItem.getSequence();
    if (!innerSeq) return map;
    const vCount = await innerSeq.getVideoTrackCount();
    for (let v = 0; v < vCount; v++) {
      const vt = await innerSeq.getVideoTrack(v);
      const items = vt.getTrackItems(ppro.Constants.TrackItemType.CLIP, false);
      if (items.length === 0) continue;
      for (const it of items) {
        try {
          const itPi = await it.getProjectItem();
          const itCpi = ppro.ClipProjectItem.cast(itPi);
          const itPath = itCpi ? await itCpi.getMediaFilePath().catch(() => "") : "";
          const label = itPath ? getFileBaseName(itPath) : await it.getName().catch(() => "");
          if (label) {
            map.set(v + 1, label); // V1 => MC1, V2 => MC2, ...
            break;
          }
        } catch {
          // Ignore individual inner clip read error
        }
      }
    }
  } catch {
    // Inner sequence lookup may not be supported on all item states
  }
  return map;
}

async function resolveClipCameraIdentity(
  clip: VideoClipTrackItem,
  clipName: string,
  trackIndex: number,
  mcTrackNameCache: Map<string, Map<number, string>>
): Promise<{
  cameraKey: string;
  displayName: string;
  isUnflattenedMc: boolean;
  isSequenceItem: boolean;
  hasAmbiguousMcTag: boolean;
  hasMediaPath: boolean;
  diagSummary: string;
}> {
  const pi = await clip.getProjectItem().catch(() => null);
  const cpi = pi ? ppro.ClipProjectItem.cast(pi) : null;
  const [isMc, isSeq] = cpi
    ? await Promise.all([
        cpi.isMulticamClip().catch(() => false),
        cpi.isSequence().catch(() => false),
      ])
    : [false, Boolean(pi)];

  const rawMediaPath = cpi ? await cpi.getMediaFilePath().catch(() => "") : "";
  const diagSummary = `nome="${clipName}" | cpi=${cpi ? "sim" : "nao"} | mc=${isMc ? "sim" : "nao"} | seq=${isSeq ? "sim" : "nao"} | path="${rawMediaPath ? getFileBaseName(rawMediaPath) : "(vazio)"}"`;

  if (isMc && cpi) {
    const mcTagMatch = clipName.match(/\[?\b(?:MC|CAM)\s*0*(\d+)\b\]?/i);
    if (mcTagMatch) {
      const camNum = Number(mcTagMatch[1]);
      const piKey = pi?.name || clipName;
      let innerMap = mcTrackNameCache.get(piKey);
      if (!innerMap) {
        innerMap = await resolveMulticamTrackNames(cpi);
        mcTrackNameCache.set(piKey, innerMap);
      }
      const innerCamName = innerMap.get(camNum) || "";
      return {
        cameraKey: `mc:${camNum}:${innerCamName.toLowerCase()}`,
        displayName: innerCamName
          ? `Câm ${camNum} (MC${camNum}) • ${innerCamName}`
          : `Câm ${camNum} (MC${camNum})`,
        isUnflattenedMc: true,
        isSequenceItem: isSeq,
        hasAmbiguousMcTag: false,
        hasMediaPath: false,
        diagSummary,
      };
    }
    return {
      cameraKey: `mc-untagged:${trackIndex}:${clipName.toLowerCase()}`,
      displayName: `${clipName} (Multicam agrupado)`,
      isUnflattenedMc: true,
      isSequenceItem: isSeq,
      hasAmbiguousMcTag: true,
      hasMediaPath: false,
      diagSummary,
    };
  }

  if (rawMediaPath && !isSeq) {
    const base = getFileBaseName(rawMediaPath);
    return {
      cameraKey: `file:${rawMediaPath.toLowerCase()}`,
      displayName: base,
      isUnflattenedMc: false,
      isSequenceItem: false,
      hasAmbiguousMcTag: false,
      hasMediaPath: true,
      diagSummary,
    };
  }

  const normalizedName = (clipName || `Faixa V${trackIndex + 1}`).trim();
  return {
    cameraKey: `name:${normalizedName.toLowerCase()}`,
    displayName: normalizedName,
    isUnflattenedMc: !cpi || isMc || isSeq,
    isSequenceItem: !cpi || isSeq,
    hasAmbiguousMcTag: !cpi || isSeq || !rawMediaPath,
    hasMediaPath: Boolean(rawMediaPath),
    diagSummary,
  };
}

async function detectSongBoundaryAroundSeed(
  sequence: Sequence,
  seedClips: VideoClipTrackItem[]
): Promise<{ label: string; startSeconds: number; endSeconds: number } | undefined> {
  if (seedClips.length === 0) return undefined;

  let seedMinStart = Number.POSITIVE_INFINITY;
  let seedMaxEnd = Number.NEGATIVE_INFINITY;
  for (const sc of seedClips) {
    const [st, en] = await Promise.all([sc.getStartTime(), sc.getEndTime()]);
    if (st.seconds < seedMinStart) seedMinStart = st.seconds;
    if (en.seconds > seedMaxEnd) seedMaxEnd = en.seconds;
  }
  if (!Number.isFinite(seedMinStart) || !Number.isFinite(seedMaxEnd)) return undefined;
  const seedMid = (seedMinStart + seedMaxEnd) * 0.5;

  const audioTrackCount = await sequence.getAudioTrackCount().catch(() => 0);
  if (audioTrackCount <= 0) return undefined;

  interface AudioCandidate {
    trackIndex: number;
    trackClipCount: number;
    name: string;
    startSeconds: number;
    endSeconds: number;
    durationSeconds: number;
  }

  let maxTimelineEnd = seedMaxEnd;
  const allTrackMeta: Array<{ trackIndex: number; count: number }> = [];
  const candidates: AudioCandidate[] = [];

  for (let a = 0; a < audioTrackCount; a++) {
    const track = await sequence.getAudioTrack(a).catch(() => null);
    if (!track) continue;
    const items = track.getTrackItems(ppro.Constants.TrackItemType.CLIP, false);
    allTrackMeta.push({ trackIndex: a, count: items.length });

    for (const item of items) {
      try {
        const [st, en, name] = await Promise.all([
          item.getStartTime(),
          item.getEndTime(),
          item.getName().catch(() => `Áudio A${a + 1}`),
        ]);
        if (en.seconds > maxTimelineEnd) maxTimelineEnd = en.seconds;
        const dur = en.seconds - st.seconds;
        if (dur >= 12 && st.seconds <= seedMid + 0.5 && en.seconds >= seedMid - 0.5) {
          candidates.push({
            trackIndex: a,
            trackClipCount: items.length,
            name: name || `Áudio A${a + 1}`,
            startSeconds: st.seconds,
            endSeconds: en.seconds,
            durationSeconds: dur,
          });
        }
      } catch {
        // Ignore unreadable audio track item
      }
    }
  }

  if (candidates.length === 0) return undefined;

  // On multi-song timelines, ignore single full-DVD continuous clips (>85% of total span) when song-sized clips exist
  const hasMultiClipTrack = candidates.some((c) => c.trackClipCount >= 2);
  const nonFullDvd = candidates.filter(
    (c) => c.durationSeconds <= Math.max(60, maxTimelineEnd * 0.85)
  );
  const pool =
    hasMultiClipTrack && nonFullDvd.length > 0
      ? nonFullDvd
      : candidates;

  // Among valid song-covering audio clips, prefer multi-song segmented tracks (e.g. Audio Mesa A5),
  // breaking ties toward the longest continuous clip (whole song rather than short camera sub-clips).
  pool.sort((a, b) => {
    const aMulti = a.trackClipCount >= 2 ? 1 : 0;
    const bMulti = b.trackClipCount >= 2 ? 1 : 0;
    if (aMulti !== bMulti) return bMulti - aMulti;
    return b.durationSeconds - a.durationSeconds;
  });

  const best = pool[0];
  return {
    label: `Áudio A${best.trackIndex + 1} (${getFileBaseName(best.name)})`,
    startSeconds: Math.max(0, best.startSeconds - 0.5),
    endSeconds: best.endSeconds + 0.5,
  };
}

/**
 * Scans edited video clips (`track`, `selection`, or `base-clip` where the user selects 1 sample take
 * like `C0134.MP4` and all matching cuts across the sequence/song are mapped & auto-selected).
 */
export async function scanEditedCamerasForWideZoom(opts: {
  mode: "selection" | "track" | "base-clip";
  trackIndex?: number;
  selectScannedOnTimeline?: boolean;
  scopeToSong?: boolean;
}): Promise<MappedTimelineCamerasResult> {
  const project = await ppro.Project.getActiveProject();
  if (!project) throw new Error("Nenhum projeto ativo no Premiere.");
  const sequence = await project.getActiveSequence();
  if (!sequence) throw new Error("Nenhuma sequência ativa no Premiere.");

  const videoTrackCount = await sequence.getVideoTrackCount();
  let targetTrackIndex = typeof opts.trackIndex === "number" ? opts.trackIndex : 0;
  const mcTrackNameCache = new Map<string, Map<number, string>>();

  const baseClipNames: string[] = [];
  const baseKeySet = new Set<string>();
  const seedDiagSamples: string[] = [];
  let seedClips: VideoClipTrackItem[] = [];
  const seedClipKeys = new Set<string>();
  let detectedSongBoundary: { label: string; startSeconds: number; endSeconds: number } | undefined;

  if (opts.mode === "base-clip") {
    const sel = await sequence.getSelection();
    const selItems = await sel.getTrackItems();
    const selectedVideos = selItems.filter(isVideoClipTrackItem);

    for (const sc of selectedVideos) {
      const isAdj = await sc.isAdjustmentLayer().catch(() => false);
      if (!isAdj) seedClips.push(sc);
    }

    if (seedClips.length === 0) {
      throw new Error(
        "Clique em 1 take na timeline primeiro (ex: C0134.MP4) para usar como referência!"
      );
    }

    const seedTracks = new Set<number>();
    for (const sc of seedClips) {
      const [scName, scTrack, scStart, scEnd] = await Promise.all([
        sc.getName().catch(() => "Clipe"),
        sc.getTrackIndex().catch(() => 0),
        sc.getStartTime(),
        sc.getEndTime(),
      ]);
      seedTracks.add(scTrack);
      seedClipKeys.add(`${scTrack}:${scStart.seconds.toFixed(3)}:${scEnd.seconds.toFixed(3)}`);
      const idInfo = await resolveClipCameraIdentity(sc, scName, scTrack, mcTrackNameCache);
      if (seedDiagSamples.length < 2) {
        seedDiagSamples.push(idInfo.diagSummary);
      }
      baseKeySet.add(idInfo.cameraKey);
      if (!baseClipNames.includes(idInfo.displayName)) {
        baseClipNames.push(idInfo.displayName);
      }
    }
    if (baseKeySet.size > 1 && seedClips.length > 3) {
      throw new Error(
        `Você está com ${seedClips.length} clipes diferentes selecionados na timeline. Clique em apenas 1 corte do take desejado (ex: C0134.MP4) e aperte 'Usar 1 Take como Base'.`
      );
    }
    if (targetTrackIndex !== -1 && !seedTracks.has(targetTrackIndex)) {
      targetTrackIndex = Array.from(seedTracks)[0];
    }

    if (opts.scopeToSong !== false) {
      detectedSongBoundary = await detectSongBoundaryAroundSeed(sequence, seedClips);
    }
  }

  let rawClips: VideoClipTrackItem[] = [];
  if (opts.mode === "selection") {
    const sel = await sequence.getSelection();
    const selItems = await sel.getTrackItems();
    rawClips = selItems.filter(isVideoClipTrackItem);
    if (rawClips.length === 0) {
      throw new Error(
        "Nenhum clipe de vídeo selecionado na timeline. Selecione os cortes ou use 'Mapear Faixa'."
      );
    }
  } else {
    if (targetTrackIndex === -1) {
      for (let v = 0; v < videoTrackCount; v++) {
        const track = await sequence.getVideoTrack(v);
        const trackItems = track.getTrackItems(ppro.Constants.TrackItemType.CLIP, false);
        rawClips.push(...trackItems);
      }
    } else {
      if (targetTrackIndex < 0 || targetTrackIndex >= videoTrackCount) {
        throw new Error(`Faixa V${targetTrackIndex + 1} não existe nesta sequência.`);
      }
      const track = await sequence.getVideoTrack(targetTrackIndex);
      rawClips = track.getTrackItems(ppro.Constants.TrackItemType.CLIP, false);
    }
    if (rawClips.length === 0) {
      const label = targetTrackIndex === -1 ? "nenhuma faixa de vídeo" : `V${targetTrackIndex + 1}`;
      throw new Error(`Nenhum clipe encontrado em ${label}.`);
    }
  }

  interface ScannedCutRecord {
    clip: VideoClipTrackItem;
    clipName: string;
    trackIndex: number;
    startSeconds: number;
    endSeconds: number;
    inSeconds: number;
    outSeconds: number;
    durationSeconds: number;
    cpi: ClipProjectItem | null;
    idInfo: Awaited<ReturnType<typeof resolveClipCameraIdentity>>;
  }

  const totalTrackCuts = rawClips.length;
  const scannedRecords: ScannedCutRecord[] = [];
  const diagSamples: string[] = [];

  for (const clip of rawClips) {
    try {
      const isAdj = await clip.isAdjustmentLayer().catch(() => false);
      if (isAdj) continue;

      const [startTick, endTick] = await Promise.all([
        clip.getStartTime(),
        clip.getEndTime(),
      ]);

      // Skip cuts outside detected song audio bounds when scoping to the active song
      if (detectedSongBoundary) {
        const mid = (startTick.seconds + endTick.seconds) * 0.5;
        if (mid < detectedSongBoundary.startSeconds || mid > detectedSongBoundary.endSeconds) {
          continue;
        }
      }

      const [clipName, trackIndex, inTick, outTick, pi] = await Promise.all([
        clip.getName().catch(() => "Clipe"),
        clip.getTrackIndex().catch(() => 0),
        clip.getInPoint(),
        clip.getOutPoint(),
        clip.getProjectItem().catch(() => null),
      ]);

      const cpi = pi ? ppro.ClipProjectItem.cast(pi) : null;
      const durationSeconds = Math.max(0.04, endTick.seconds - startTick.seconds);
      const idInfo = await resolveClipCameraIdentity(clip, clipName, trackIndex, mcTrackNameCache);
      if (diagSamples.length < 2) {
        diagSamples.push(idInfo.diagSummary);
      }

      scannedRecords.push({
        clip,
        clipName,
        trackIndex,
        startSeconds: startTick.seconds,
        endSeconds: endTick.seconds,
        inSeconds: inTick.seconds,
        outSeconds: outTick.seconds,
        durationSeconds,
        cpi,
        idInfo,
      });
    } catch {
      // Skip non-playable synthetic or empty track items
    }
  }

  if (scannedRecords.length === 0) {
    throw new Error("Nenhum take de câmera válido foi encontrado nos itens escaneados.");
  }

  // If cuts inside this song are unflattened nested sequences (Multicam), try reading active angles from .prproj
  const hasAmbiguousSequenceCuts = scannedRecords.some(
    (r) => !r.idInfo.hasMediaPath && r.idInfo.isSequenceItem
  );
  if (hasAmbiguousSequenceCuts && scannedRecords.length > 1 && project.path) {
    try {
      // Pre-load inner camera track filenames (V1=C0134.MP4, V2=C0135.MP4...) from each nested sequence
      for (const rec of scannedRecords) {
        if (rec.cpi && rec.idInfo.isSequenceItem && !mcTrackNameCache.has(rec.clipName)) {
          const innerNames = await resolveMulticamTrackNames(rec.cpi);
          mcTrackNameCache.set(rec.clipName, innerNames);
        }
      }

      await project.save().catch(() => false);
      const prprojCuts: PrprojCutQuery[] = scannedRecords.map((r, index) => ({
        index,
        startSeconds: r.startSeconds,
        endSeconds: r.endSeconds,
        inSeconds: r.inSeconds,
        outSeconds: r.outSeconds,
        trackIndex: r.trackIndex,
        clipName: r.clipName,
      }));
      const seqGuid = String((sequence as { guid?: unknown }).guid || "");
      const prprojRes = await resolvePrprojMulticamAnglesOnEngine({
        prprojPath: project.path,
        sequenceName: sequence.name || "",
        sequenceGuid: seqGuid,
        cuts: prprojCuts,
      });

      if (prprojRes.diagnostic) {
        seedDiagSamples.push(prprojRes.diagnostic);
      }

      if (prprojRes.resolved) {
        let updatedSeeds = false;
        const nextBaseKeys = new Set<string>();
        const nextBaseNames: string[] = [];

        for (const a of prprojRes.angles) {
          if (!a.matched || typeof a.angleTrackIndex !== "number") continue;
          const rec = scannedRecords[a.index];
          if (!rec) continue;
          const innerNames = mcTrackNameCache.get(rec.clipName);
          const innerCamName = innerNames?.get(a.angleTrackIndex + 1) || "";
          const nestTag = a.nestedSeqUid || rec.clipName.toLowerCase();
          const camNum = a.angleTrackIndex + 1;
          const newKey = `prproj:${nestTag}:v${a.angleTrackIndex}`;
          const newDisplay = innerCamName
            ? `Câm ${camNum} (MC${camNum}) • ${innerCamName}`
            : `Câm ${camNum} (MC${camNum}) • ${rec.clipName}`;

          rec.idInfo = {
            ...rec.idInfo,
            cameraKey: newKey,
            displayName: newDisplay,
            isUnflattenedMc: true,
            isSequenceItem: false,
            hasAmbiguousMcTag: false,
          };

          const seedToken = `${rec.trackIndex}:${rec.startSeconds.toFixed(3)}:${rec.endSeconds.toFixed(3)}`;
          if (seedClipKeys.has(seedToken)) {
            updatedSeeds = true;
            nextBaseKeys.add(newKey);
            if (!nextBaseNames.includes(newDisplay)) {
              nextBaseNames.push(newDisplay);
            }
          }
        }

        if (updatedSeeds && nextBaseKeys.size > 0) {
          baseKeySet.clear();
          nextBaseKeys.forEach((k) => baseKeySet.add(k));
          baseClipNames.length = 0;
          baseClipNames.push(...nextBaseNames);
        }
      }
    } catch (prprojErr) {
      const msg = prprojErr instanceof Error ? prprojErr.message : String(prprojErr);
      seedDiagSamples.push(`prproj err: ${msg}`);
    }
  }

  const groupsMap = new Map<
    string,
    {
      cameraKey: string;
      displayName: string;
      isUnflattenedMc: boolean;
      isSequenceItem: boolean;
      hasAmbiguousMcTag: boolean;
      hasMediaPath: boolean;
      trackSet: Set<string>;
      cuts: MappedCameraCut[];
      totalDurationSeconds: number;
    }
  >();

  for (const rec of scannedRecords) {
    const { idInfo } = rec;
    let group = groupsMap.get(idInfo.cameraKey);
    if (!group) {
      group = {
        cameraKey: idInfo.cameraKey,
        displayName: idInfo.displayName,
        isUnflattenedMc: idInfo.isUnflattenedMc,
        isSequenceItem: idInfo.isSequenceItem,
        hasAmbiguousMcTag: idInfo.hasAmbiguousMcTag,
        hasMediaPath: idInfo.hasMediaPath,
        trackSet: new Set<string>(),
        cuts: [],
        totalDurationSeconds: 0,
      };
      groupsMap.set(idInfo.cameraKey, group);
    }
    group.trackSet.add(`V${rec.trackIndex + 1}`);
    group.cuts.push({
      clip: rec.clip,
      startSeconds: rec.startSeconds,
      endSeconds: rec.endSeconds,
      inSeconds: rec.inSeconds,
      outSeconds: rec.outSeconds,
      durationSeconds: rec.durationSeconds,
      trackIndex: rec.trackIndex,
      clipName: rec.clipName,
    });
    group.totalDurationSeconds += rec.durationSeconds;
  }

  const validTimelineClips = scannedRecords.map((r) => r.clip);

  const singleGroup = groupsMap.size === 1 ? Array.from(groupsMap.values())[0] : null;
  const matchedGroupsAreAmbiguous =
    opts.mode === "base-clip" &&
    Array.from(baseKeySet).some((k) => {
      const g = groupsMap.get(k);
      return (
        g !== undefined &&
        g.cuts.length > 1 &&
        g.hasAmbiguousMcTag &&
        !g.hasMediaPath
      );
    });

  const requiresFlattenWarning =
    matchedGroupsAreAmbiguous ||
    (singleGroup !== null &&
      validTimelineClips.length > 1 &&
      singleGroup.hasAmbiguousMcTag &&
      !singleGroup.hasMediaPath);

  const matchedBaseCameraKeys = requiresFlattenWarning
    ? []
    : Array.from(baseKeySet).filter((k) => groupsMap.has(k));

  // Only auto-select matching cuts on the timeline when NOT ambiguous/unflattened AND strictly fewer than total
  if (
    opts.mode === "base-clip" &&
    !requiresFlattenWarning &&
    groupsMap.size >= 2 &&
    matchedBaseCameraKeys.length > 0
  ) {
    try {
      const matchedClips: VideoClipTrackItem[] = [];
      for (const key of matchedBaseCameraKeys) {
        const g = groupsMap.get(key);
        if (g) matchedClips.push(...g.cuts.map((c) => c.clip));
      }
      if (matchedClips.length > 0 && matchedClips.length < validTimelineClips.length) {
        selectCameraCutsOnTimeline(sequence, matchedClips);
      }
    } catch {
      // Ignore selection error on locked tracks
    }
  }

  const cameras: MappedCameraGroup[] = Array.from(groupsMap.values())
    .map((g) => {
      g.cuts.sort((a, b) => a.startSeconds - b.startSeconds);
      const avgSec = g.cuts.length > 0 ? g.totalDurationSeconds / g.cuts.length : 0;
      const mins = Math.floor(g.totalDurationSeconds / 60);
      const secs = Math.round(g.totalDurationSeconds % 60);
      const durText = mins > 0 ? `${mins}m ${String(secs).padStart(2, "0")}s` : `${secs}s`;
      return {
        cameraKey: g.cameraKey,
        displayName: g.displayName,
        subtitle: `${g.cuts.length} corte(s) • ${durText} • média ${avgSec.toFixed(1)}s/corte`,
        trackBadges: Array.from(g.trackSet),
        clipCount: g.cuts.length,
        totalDurationSeconds: Number(g.totalDurationSeconds.toFixed(1)),
        isUnflattenedMc: g.isUnflattenedMc,
        isSequenceItem: g.isSequenceItem,
        hasAmbiguousMcTag: g.hasAmbiguousMcTag,
        cuts: g.cuts,
      };
    })
    .sort((a, b) => {
      // Put matched base camera(s) first at the top of the list!
      const aBase = baseKeySet.has(a.cameraKey) ? 1 : 0;
      const bBase = baseKeySet.has(b.cameraKey) ? 1 : 0;
      if (aBase !== bBase) return bBase - aBase;
      return b.clipCount - a.clipCount || b.totalDurationSeconds - a.totalDurationSeconds;
    });

  return {
    project,
    sequence,
    sequenceName: sequence.name || "Sequência Ativa",
    sourceKind: opts.mode,
    videoTrackCount,
    scannedTrackIndex: targetTrackIndex,
    totalCuts: validTimelineClips.length,
    baseClipNames,
    matchedBaseCameraKeys,
    requiresFlattenWarning,
    diagnosticHint: (seedDiagSamples.length > 0 ? seedDiagSamples : diagSamples).join(" || "),
    songScopeInfo: detectedSongBoundary
      ? {
          label: detectedSongBoundary.label,
          startSeconds: detectedSongBoundary.startSeconds,
          endSeconds: detectedSongBoundary.endSeconds,
          totalTrackCuts,
          scopedCuts: validTimelineClips.length,
        }
      : undefined,
    cameras,
  };
}

export async function getCurrentlySelectedVideoCutsForWideZoom(): Promise<{
  project: Project;
  sequence: Sequence;
  cuts: MappedCameraCut[];
}> {
  const project = await ppro.Project.getActiveProject();
  if (!project) throw new Error("Nenhum projeto ativo no Premiere.");
  const sequence = await project.getActiveSequence();
  if (!sequence) throw new Error("Nenhuma sequência ativa no Premiere.");

  const sel = await sequence.getSelection();
  const selItems = await sel.getTrackItems();
  const selectedVideos = selItems.filter(isVideoClipTrackItem);

  const cuts: MappedCameraCut[] = [];
  for (const clip of selectedVideos) {
    try {
      const isAdj = await clip.isAdjustmentLayer().catch(() => false);
      if (isAdj) continue;
      const [clipName, trackIndex, startTick, endTick, inTick, outTick] = await Promise.all([
        clip.getName().catch(() => "Clipe"),
        clip.getTrackIndex().catch(() => 0),
        clip.getStartTime(),
        clip.getEndTime(),
        clip.getInPoint(),
        clip.getOutPoint(),
      ]);
      cuts.push({
        clip,
        startSeconds: startTick.seconds,
        endSeconds: endTick.seconds,
        inSeconds: inTick.seconds,
        outSeconds: outTick.seconds,
        durationSeconds: Math.max(0.04, endTick.seconds - startTick.seconds),
        trackIndex,
        clipName,
      });
    } catch {
      // Ignore unreadable clip
    }
  }

  cuts.sort((a, b) => a.startSeconds - b.startSeconds);
  if (cuts.length === 0) {
    throw new Error("Selecione na timeline apenas os cortes onde deseja aplicar Zoom In / Out.");
  }

  return { project, sequence, cuts };
}
