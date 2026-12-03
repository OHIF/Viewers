/**
 * OHIF-owned shapes mirroring CS3D #3167 GPU memory APIs.
 * Swap later: import the real types from `@cornerstonejs/core` instead.
 */

export type WebGLBlockReason = 'chrome' | 'cooldown' | 'calibration';

export type GpuMemoryFailureKind = 'contextLost' | 'crash' | 'outOfMemory';

export type GpuMemoryLimitSource =
  | 'auto'
  | 'user'
  | 'config'
  | 'preset'
  | 'mock'
  | string;

/** Bucket sizes in GB, matching CS3D GPU_MEMORY_BUCKETS_GB. */
export const GPU_MEMORY_BUCKETS_GB: readonly number[] = [
  0.125, 0.25, 0.5, 1, 2, 4, 8, 16, 32, Number.POSITIVE_INFINITY,
];

export const GIGABYTE = 1024 * 1024 * 1024;
export const MEGABYTE = 1024 * 1024;

/**
 * Fixed memory-limit steps from auto-gpu-mode-behaviour-v6 §4.
 * Values are in bytes.
 */
export const GPU_MEMORY_LIMIT_STEPS_BYTES: readonly number[] = [
  128 * MEGABYTE,
  256 * MEGABYTE,
  512 * MEGABYTE,
  1 * GIGABYTE,
  2 * GIGABYTE,
  4 * GIGABYTE,
  6 * GIGABYTE,
  8 * GIGABYTE,
];

export const GPU_MEMORY_MIN_BYTES = 128 * MEGABYTE;

export type GpuMemoryStatus = {
  applies: boolean;
  limitBytes?: number;
  source?: GpuMemoryLimitSource;
  hard: boolean;
  startBytes?: number;
  pageBytes: number;
  noGpuSizeWorks: boolean;
  cpuRecommended: boolean;
  canCalibrate: boolean;
  webglBlocked: boolean;
  webglBlockedUntil?: number;
  webglBlockReason?: WebGLBlockReason;
};

export type GpuMemoryBucket = {
  gb: number;
  successes: number;
  failures: number;
};

export type GpuMemoryLargestSuccess = {
  bytes: number;
  successes: number;
};

export type GpuMemoryCalibration = {
  largestSuccessBytes: number;
  failedBytes?: number;
  at: number;
};

export type GpuMemoryFailure = {
  kind: GpuMemoryFailureKind;
  at: number;
  failedBytes: number;
  textureBytes?: number;
  limitBytes: number;
  limitSource: GpuMemoryLimitSource;
};

export type GpuMemoryHistory = {
  buckets: GpuMemoryBucket[];
  largestLoad?: GpuMemoryLargestSuccess;
  largestTexture?: GpuMemoryLargestSuccess;
  lastFailure?: GpuMemoryFailure;
  calibration?: GpuMemoryCalibration;
};

export type GpuMemoryFailureDetail = GpuMemoryFailure & {
  successesAtOrAboveFailed: number;
  failuresAtOrAboveFailed: number;
  oneOff: boolean;
  largestSuccessBytes?: number;
  largestSuccessCount?: number;
  suggestedBytes: number;
  canCalibrate: boolean;
  mustReload: boolean;
  noGpuSizeWorks: boolean;
  webglBlockedUntil?: number;
  renderingEngineId?: string;
  contextIndex?: number;
  history: GpuMemoryHistory;
};

export type WebGLAvailabilityDetail = {
  blocked: boolean;
  until?: number;
  reason?: WebGLBlockReason;
  sourceTab: 'self' | 'other';
};

export type GpuMemoryCalibrationResult = GpuMemoryCalibration;

/** Named fixtures for mock GPU memory failure simulation (CLI / facade tests). */
export type GpuMemoryFailureFixtureId =
  | 'contextLost'
  | 'crash'
  | 'outOfMemory'
  | 'noGpuSizeWorks';
