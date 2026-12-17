/**
 * Thin OHIF adapter over `@cornerstonejs/core` GPU memory APIs (CS3D #3167).
 */

import {
  Enums,
  GPU_MEMORY_BUCKETS_GB,
  acknowledgeGpuMemoryFailure as csAcknowledgeGpuMemoryFailure,
  canRunGpuMemoryCalibration as csCanRunGpuMemoryCalibration,
  eventTarget,
  getGpuMemoryHistory as csGetGpuMemoryHistory,
  getGpuMemoryStatus as csGetGpuMemoryStatus,
  getLastGpuMemoryFailure as csGetLastGpuMemoryFailure,
  resetGpuMemoryLimit as csResetGpuMemoryLimit,
  runGpuMemoryCalibration as csRunGpuMemoryCalibration,
  setGpuMemoryLimit,
  setRenderBackend,
  whenWebGLAvailable as csWhenWebGLAvailable,
} from '@cornerstonejs/core';
import type { Types } from '@cornerstonejs/core';
import {
  GIGABYTE,
  GPU_MEMORY_LIMIT_STEPS_BYTES,
  GPU_MEMORY_MIN_BYTES,
  MEGABYTE,
} from './gpuMemoryTypes';
import type {
  GpuMemoryCalibrationResult,
  GpuMemoryFailureDetail,
  GpuMemoryHistory,
  GpuMemoryStatus,
  WebGLAvailabilityDetail,
} from './gpuMemoryTypes';

const { Events } = Enums;

let modalOpen = false;

export function formatGpuBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) {
    return '—';
  }
  if (bytes >= GIGABYTE) {
    const gb = bytes / GIGABYTE;
    return `${gb >= 10 ? gb.toFixed(0) : gb.toFixed(2).replace(/\.?0+$/, '')} GB`;
  }
  const mb = bytes / (1024 * 1024);
  return `${mb >= 10 ? mb.toFixed(0) : mb.toFixed(1).replace(/\.0$/, '')} MB`;
}

export function nextLowerGpuBucketBytes(suggestedBytes: number): number | undefined {
  return [...GPU_MEMORY_BUCKETS_GB]
    .reverse()
    .map(gb => gb * GIGABYTE)
    .find(bytes => Number.isFinite(bytes) && bytes < suggestedBytes);
}

export function getGpuMemoryStatus(): GpuMemoryStatus {
  return csGetGpuMemoryStatus();
}

export function getGpuMemoryHistory(): GpuMemoryHistory {
  return csGetGpuMemoryHistory();
}

export function getLastGpuMemoryFailure(): GpuMemoryFailureDetail | null {
  return csGetLastGpuMemoryFailure() ?? null;
}

export function acknowledgeGpuMemoryFailure(): void {
  csAcknowledgeGpuMemoryFailure();
}

export function setGpuMemoryFailureModalOpen(open: boolean): void {
  modalOpen = open;
}

export function isGpuMemoryFailureModalOpen(): boolean {
  return modalOpen;
}

/** Apply a user-chosen limit (Preferences Save / failure dialog Apply). */
export function applySuggestedGpuMemoryLimit(bytes: number, hard = false): void {
  const clamped = Math.max(GPU_MEMORY_MIN_BYTES, bytes);
  setGpuMemoryLimit({ bytes: clamped, hard });
}

/** Parse a free-form size like "1.5 GB", "512MB", or a bare number as MB. */
export function parseGpuMemoryFreeValue(input: string): number | undefined {
  const trimmed = input.trim().toLowerCase();
  if (!trimmed) {
    return undefined;
  }
  const match = trimmed.match(/^([\d.]+)\s*(gb|g|mb|m)?$/);
  if (!match) {
    return undefined;
  }
  const value = Number(match[1]);
  if (!Number.isFinite(value) || value <= 0) {
    return undefined;
  }
  const unit = match[2];
  const bytes = !unit || unit === 'mb' || unit === 'm' ? value * MEGABYTE : value * GIGABYTE;
  return Math.max(GPU_MEMORY_MIN_BYTES, bytes);
}

export function requestCpuRendering(): void {
  setRenderBackend('cpu');
}

/**
 * Options forwarded to CS3D `runGpuMemoryCalibration`.
 * `signal` is supported from CS3D #3237; older cores ignore unknown fields at runtime.
 */
export type RunGpuMemoryCalibrationOptions = {
  startBytes?: number;
  stepBytes?: number;
  maxBytes?: number;
  signal?: AbortSignal;
};

export async function runGpuMemoryCalibration(
  options?: RunGpuMemoryCalibrationOptions
): Promise<GpuMemoryCalibrationResult> {
  // Cast: published @cornerstonejs/core typings may lag behind #3237 (`signal` / `maxBytes`).
  return (
    csRunGpuMemoryCalibration as (
      opts?: RunGpuMemoryCalibrationOptions
    ) => Promise<GpuMemoryCalibrationResult>
  )(options);
}

export function canRunGpuMemoryCalibration(): boolean {
  return csCanRunGpuMemoryCalibration();
}

export function whenWebGLAvailable(): Promise<void> {
  return csWhenWebGLAvailable();
}

export function resetGpuMemoryLimit(): void {
  csResetGpuMemoryLimit();
}

export function subscribeGpuMemoryFailure(
  callback: (detail: GpuMemoryFailureDetail) => void
): () => void {
  const handler = (event: Event) => {
    callback((event as CustomEvent<GpuMemoryFailureDetail>).detail);
  };
  eventTarget.addEventListener(Events.GPU_MEMORY_FAILURE, handler);
  return () => eventTarget.removeEventListener(Events.GPU_MEMORY_FAILURE, handler);
}

export function subscribeWebGLAvailability(
  callback: (detail: WebGLAvailabilityDetail) => void
): () => void {
  const handler = (event: Event) => {
    callback((event as CustomEvent<WebGLAvailabilityDetail>).detail);
  };
  eventTarget.addEventListener(Events.WEBGL_AVAILABILITY_CHANGED, handler);
  return () => eventTarget.removeEventListener(Events.WEBGL_AVAILABILITY_CHANGED, handler);
}

export function subscribeGpuMemoryCalibrated(
  callback: (detail: GpuMemoryCalibrationResult) => void
): () => void {
  const handler = (event: Event) => {
    const detail = (event as CustomEvent<Types.GpuMemoryCalibration>).detail;
    callback(detail);
  };
  eventTarget.addEventListener(Events.GPU_MEMORY_CALIBRATED, handler);
  return () => eventTarget.removeEventListener(Events.GPU_MEMORY_CALIBRATED, handler);
}

export {
  GPU_MEMORY_BUCKETS_GB,
  GPU_MEMORY_LIMIT_STEPS_BYTES,
  GPU_MEMORY_MIN_BYTES,
  GIGABYTE,
  MEGABYTE,
};
