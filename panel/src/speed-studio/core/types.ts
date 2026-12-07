export type SpeedStyle = "cinematic" | "action";

export type SpeedApplyMethod = "render" | "native";

export type SpeedSegmentMode = "bezier" | "linear" | "smooth" | "step";

export type SpeedInterpolationQuality = "fast" | "blend" | "optical";

export type SpeedAudioMode = "sync-pitch-keep" | "sync-pitch-shift" | "keep-original" | "mute";

export type SpeedCodecPreset = "h264-high" | "h264-fast" | "prores-422";

export interface SpeedBezierHandle {
  /** Horizontal offset relative to parent control point in normalized [0..1] source time */
  du: number;
  /** Vertical offset relative to parent control point in speed multiplier (x) */
  ds: number;
}

export interface SpeedControlPoint {
  id: string;
  /** Normalized position in clip source duration [0..1] */
  u: number;
  /** Playback speed multiplier, e.g. 0.25 = 25%, 1.0 = 100%, 6.0 = 600% */
  speed: number;
  segmentMode: SpeedSegmentMode;
  handleOut: SpeedBezierHandle;
  handleIn: SpeedBezierHandle;
}

export interface ReverseFlowSegment {
  enabled: boolean;
  startU: number;
  endU: number;
  speed: number;
}

export interface SmartRampParams {
  startSpeed: number;
  endSpeed: number;
  minSpeed: number;
  maxSpeed: number;
  accelPointU: number;
  decelPointU: number;
  /** 0 = ultra smooth Bezier S-curve, 100 = abrupt snap */
  sharpness: number;
  /** 25..200% intensity multiplier around 1.0x */
  intensityPct: number;
}

export interface SpeedCurveSpec {
  style: SpeedStyle;
  points: SpeedControlPoint[];
  reverseSegment?: ReverseFlowSegment;
  smartParams?: SmartRampParams;
}

export interface SpeedPreset {
  id: string;
  name: string;
  style: SpeedStyle;
  description: string;
  isBuiltin: boolean;
  recommendedInterpolation: SpeedInterpolationQuality;
  curve: SpeedCurveSpec;
}

export interface CurveSamplePoint {
  u: number;
  srcTimeSec: number;
  outTimeSec: number;
  speed: number;
}

export interface TimeMappingSummary {
  sourceDurationSec: number;
  outputDurationSec: number;
  minSpeed: number;
  maxSpeed: number;
  avgSpeed: number;
  hasSlowMotion: boolean;
  hasReverse: boolean;
  samples: CurveSamplePoint[];
}

export interface SpeedStudioClipInput {
  clipId: string;
  clipName: string;
  mediaPath: string;
  trackIndex: number;
  startSeconds: number;
  endSeconds: number;
  inSeconds: number;
  outSeconds: number;
  curveOverride?: SpeedCurveSpec;
}

export interface SpeedStudioRenderOptions {
  method: SpeedApplyMethod;
  interpolation: SpeedInterpolationQuality;
  audioMode: SpeedAudioMode;
  codec: SpeedCodecPreset;
  targetFps?: number; // 0 or undefined = preserve source FPS
  insertIntoTimeline: boolean;
  binName: string;
}

export interface SpeedBatchItemReport {
  clipId: string;
  clipName: string;
  ok: boolean;
  methodUsed: SpeedApplyMethod;
  outputPath?: string;
  sourceDurationSec: number;
  outputDurationSec: number;
  elapsedMs: number;
  error?: string;
}

export interface SpeedStudioJobStatus {
  id: string;
  status: "queued" | "processing" | "done" | "error" | "cancelled";
  progress: number;
  stage: string;
  currentClipIndex: number;
  totalClips: number;
  currentClipName?: string;
  results: SpeedBatchItemReport[];
  error?: string;
}
