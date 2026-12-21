/**
 * OHIF helpers and type aliases for CS3D GPU memory APIs (#3167).
 */

import type { GpuMemoryLimitSource, Types } from '@cornerstonejs/core';

export type { GpuMemoryLimitSource };
export type WebGLBlockReason = Types.WebGLBlockReason;
export type GpuMemoryFailureKind = Types.GpuMemoryFailureKind;
export type GpuMemoryStatus = Types.GpuMemoryStatus;
export type GpuMemoryBucket = Types.GpuMemoryBucket;
export type GpuMemoryLargestSuccess = Types.GpuMemoryLargestSuccess;
export type GpuMemoryCalibration = Types.GpuMemoryCalibration;
export type GpuMemoryFailure = Types.GpuMemoryFailure;
export type GpuMemoryHistory = Types.GpuMemoryHistory;
export type GpuMemoryCalibrationResult = Types.GpuMemoryCalibration;
/** CS3D event detail; kept under the OHIF name used by the failure UI. */
export type GpuMemoryFailureDetail = Types.GpuMemoryFailureEventDetail;
export type WebGLAvailabilityDetail = Types.WebGLAvailabilityChangedEventDetail;

export const GIGABYTE = 1024 * 1024 * 1024;
export const MEGABYTE = 1024 * 1024;

/**
 * Fixed memory-limit steps from auto-gpu-mode-behaviour-v6 §4 (Preferences / dialog).
 * Distinct from CS3D history buckets (`GPU_MEMORY_BUCKETS_GB`).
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
