/**
 * Mock GPU memory facade for OHIF UI work before CS3D #3167 lands.
 * Swap later: replace bodies with real `@cornerstonejs/core` calls / events.
 */

import {
  GPU_MEMORY_FAILURE_FIXTURES,
  GPU_MEMORY_FAILURE_FIXTURE_IDS,
} from './gpuMemoryFixtures';
import {
  GIGABYTE,
  GPU_MEMORY_BUCKETS_GB,
  GPU_MEMORY_LIMIT_STEPS_BYTES,
  GPU_MEMORY_MIN_BYTES,
  MEGABYTE,
} from './gpuMemoryTypes';
import type {
  GpuMemoryCalibrationResult,
  GpuMemoryFailureDetail,
  GpuMemoryFailureFixtureId,
  GpuMemoryHistory,
  GpuMemoryStatus,
  WebGLAvailabilityDetail,
} from './gpuMemoryTypes';

const STORAGE_LIMIT_KEY = 'ohif-mock-gpu-memory-limit-bytes';
const STORAGE_HARD_KEY = 'ohif-mock-gpu-memory-hard-limit';
const STORAGE_CPU_KEY = 'ohif-mock-gpu-cpu-rendering';
const STORAGE_PENDING_FAILURE_KEY = 'ohif-mock-gpu-pending-failure';
const STORAGE_HISTORY_KEY = 'ohif-mock-gpu-memory-history';
const STORAGE_CALIBRATION_KEY = 'ohif-mock-gpu-calibration';

const FAILURE_EVENT = 'mock-gpu-memory-failure';
const WEBGL_EVENT = 'mock-webgl-availability';
const CALIBRATED_EVENT = 'mock-gpu-memory-calibrated';

const bus = new EventTarget();

let lastFailure: GpuMemoryFailureDetail | null = null;
let acknowledged = true;
let webglBlocked = false;
let webglBlockedUntil: number | undefined;
let webglBlockReason: WebGLAvailabilityDetail['reason'];
let webglSourceTab: WebGLAvailabilityDetail['sourceTab'] = 'self';
let unblockTimer: ReturnType<typeof setTimeout> | undefined;
let modalOpen = false;

function readNumber(key: string): number | undefined {
  if (typeof localStorage === 'undefined') {
    return undefined;
  }
  try {
    const raw = localStorage.getItem(key);
    if (raw == null) {
      return undefined;
    }
    const n = Number(raw);
    return Number.isFinite(n) ? n : undefined;
  } catch {
    return undefined;
  }
}

function writeNumber(key: string, value: number | null): void {
  if (typeof localStorage === 'undefined') {
    return;
  }
  try {
    if (value == null) {
      localStorage.removeItem(key);
    } else {
      localStorage.setItem(key, String(value));
    }
  } catch {
    // ignore quota / private mode
  }
}

function readJson<T>(key: string): T | undefined {
  if (typeof localStorage === 'undefined') {
    return undefined;
  }
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : undefined;
  } catch {
    return undefined;
  }
}

function writeJson(key: string, value: unknown | null): void {
  if (typeof localStorage === 'undefined') {
    return;
  }
  try {
    if (value == null) {
      localStorage.removeItem(key);
    } else {
      localStorage.setItem(key, JSON.stringify(value));
    }
  } catch {
    // ignore
  }
}

function defaultHistory(): GpuMemoryHistory {
  return {
    buckets: GPU_MEMORY_BUCKETS_GB.map(gb => ({ gb, successes: 0, failures: 0 })),
    largestLoad: { bytes: 512 * 1024 * 1024, successes: 2 },
    largestTexture: { bytes: 256 * 1024 * 1024, successes: 3 },
  };
}

function emitWebGL(detail: WebGLAvailabilityDetail): void {
  bus.dispatchEvent(new CustomEvent(WEBGL_EVENT, { detail }));
}

function clearUnblockTimer(): void {
  if (unblockTimer !== undefined) {
    clearTimeout(unblockTimer);
    unblockTimer = undefined;
  }
}

function scheduleUnblock(until: number): void {
  clearUnblockTimer();
  const delay = Math.max(0, until - Date.now());
  unblockTimer = setTimeout(() => {
    webglBlocked = false;
    webglBlockedUntil = undefined;
    webglBlockReason = undefined;
    emitWebGL({ blocked: false, sourceTab: webglSourceTab });
  }, delay);
}

function startBlock(
  until: number,
  reason: WebGLAvailabilityDetail['reason'],
  sourceTab: WebGLAvailabilityDetail['sourceTab']
): void {
  webglBlocked = true;
  webglBlockedUntil = until;
  webglBlockReason = reason;
  webglSourceTab = sourceTab;
  emitWebGL({ blocked: true, until, reason, sourceTab });
  scheduleUnblock(until);
}

function emptyBucketsHistory(from?: GpuMemoryHistory): GpuMemoryHistory {
  return from ?? defaultHistory();
}

/**
 * Restore a pending crash-style failure left for the next page load.
 * Exported for unit tests that simulate a reload without re-importing the module.
 */
export function restorePendingGpuMemoryFailure(): void {
  const pending = readJson<GpuMemoryFailureDetail>(STORAGE_PENDING_FAILURE_KEY);
  if (!pending) {
    return;
  }
  lastFailure = pending;
  acknowledged = false;
  writeJson(STORAGE_PENDING_FAILURE_KEY, null);
}

restorePendingGpuMemoryFailure();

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

function isHardLimitEnabled(): boolean {
  if (typeof localStorage === 'undefined') {
    return false;
  }
  try {
    return localStorage.getItem(STORAGE_HARD_KEY) === '1';
  } catch {
    return false;
  }
}

export function getGpuMemoryStatus(): GpuMemoryStatus {
  const storedLimit = readNumber(STORAGE_LIMIT_KEY);
  const limitBytes = storedLimit ?? 2 * GIGABYTE;
  const history = getGpuMemoryHistory();
  const cpuFlag = typeof localStorage !== 'undefined' && localStorage.getItem(STORAGE_CPU_KEY) === '1';
  const noGpuSizeWorks = history.lastFailure
    ? history.lastFailure.failedBytes <= GPU_MEMORY_MIN_BYTES
    : false;

  return {
    applies: true,
    limitBytes,
    source: storedLimit != null ? 'user' : 'mock',
    hard: isHardLimitEnabled(),
    startBytes: 2 * GIGABYTE,
    pageBytes: history.largestLoad?.bytes ?? 0,
    noGpuSizeWorks,
    cpuRecommended: cpuFlag || noGpuSizeWorks,
    canCalibrate: Boolean(history.lastFailure) && !webglBlocked,
    webglBlocked,
    webglBlockedUntil,
    webglBlockReason,
  };
}

export function getGpuMemoryHistory(): GpuMemoryHistory {
  return emptyBucketsHistory(readJson<GpuMemoryHistory>(STORAGE_HISTORY_KEY));
}

export function getLastGpuMemoryFailure(): GpuMemoryFailureDetail | null {
  if (acknowledged || !lastFailure) {
    return null;
  }
  return lastFailure;
}

export function acknowledgeGpuMemoryFailure(): void {
  acknowledged = true;
  console.info('[gpuMemoryFacade] acknowledgeGpuMemoryFailure');
}

export function setGpuMemoryFailureModalOpen(open: boolean): void {
  modalOpen = open;
}

export function isGpuMemoryFailureModalOpen(): boolean {
  return modalOpen;
}

export function applySuggestedGpuMemoryLimit(bytes: number, hard = false): void {
  const clamped = Math.max(GPU_MEMORY_MIN_BYTES, bytes);
  writeNumber(STORAGE_LIMIT_KEY, clamped);
  if (typeof localStorage !== 'undefined') {
    try {
      if (hard) {
        localStorage.setItem(STORAGE_HARD_KEY, '1');
      } else {
        localStorage.removeItem(STORAGE_HARD_KEY);
      }
    } catch {
      // ignore
    }
  }
  console.info(
    '[gpuMemoryFacade] applySuggestedGpuMemoryLimit',
    formatGpuBytes(clamped),
    hard ? '(hard)' : ''
  );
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
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(STORAGE_CPU_KEY, '1');
    } catch {
      // ignore
    }
  }
  console.info('[gpuMemoryFacade] requestCpuRendering');
}

export async function runGpuMemoryCalibration(): Promise<GpuMemoryCalibrationResult> {
  if (webglBlocked) {
    throw new Error('WebGL is blocked; calibration cannot start.');
  }

  const startBlockUntil = Date.now() + 120_000;
  startBlock(startBlockUntil, 'calibration', 'self');

  const result: GpuMemoryCalibrationResult = {
    largestSuccessBytes: 0.5 * GIGABYTE,
    failedBytes: GIGABYTE,
    at: Date.now(),
  };

  const history = getGpuMemoryHistory();
  history.calibration = result;
  writeJson(STORAGE_HISTORY_KEY, history);
  writeJson(STORAGE_CALIBRATION_KEY, result);

  bus.dispatchEvent(new CustomEvent(CALIBRATED_EVENT, { detail: result }));
  console.info(
    '[gpuMemoryFacade] runGpuMemoryCalibration',
    formatGpuBytes(result.largestSuccessBytes)
  );

  return result;
}

export function canRunGpuMemoryCalibration(): boolean {
  return getGpuMemoryStatus().canCalibrate;
}

export function subscribeGpuMemoryFailure(
  callback: (detail: GpuMemoryFailureDetail) => void
): () => void {
  const handler = (event: Event) => {
    callback((event as CustomEvent<GpuMemoryFailureDetail>).detail);
  };
  bus.addEventListener(FAILURE_EVENT, handler);
  return () => bus.removeEventListener(FAILURE_EVENT, handler);
}

export function subscribeWebGLAvailability(
  callback: (detail: WebGLAvailabilityDetail) => void
): () => void {
  const handler = (event: Event) => {
    callback((event as CustomEvent<WebGLAvailabilityDetail>).detail);
  };
  bus.addEventListener(WEBGL_EVENT, handler);
  return () => bus.removeEventListener(WEBGL_EVENT, handler);
}

export function subscribeGpuMemoryCalibrated(
  callback: (detail: GpuMemoryCalibrationResult) => void
): () => void {
  const handler = (event: Event) => {
    callback((event as CustomEvent<GpuMemoryCalibrationResult>).detail);
  };
  bus.addEventListener(CALIBRATED_EVENT, handler);
  return () => bus.removeEventListener(CALIBRATED_EVENT, handler);
}

function publishFailure(detail: GpuMemoryFailureDetail): void {
  lastFailure = detail;
  acknowledged = false;

  const history = { ...detail.history, lastFailure: detail };
  writeJson(STORAGE_HISTORY_KEY, history);

  if (detail.webglBlockedUntil) {
    startBlock(detail.webglBlockedUntil, 'chrome', 'self');
  }

  bus.dispatchEvent(new CustomEvent(FAILURE_EVENT, { detail }));
  console.info('[gpuMemoryFacade] GPU_MEMORY_FAILURE', detail.kind, formatGpuBytes(detail.failedBytes));
}

/**
 * Preferences / debug: fire a canned failure through the same path as a real event.
 */
export function simulateGpuMemoryFailure(
  fixtureId: GpuMemoryFailureFixtureId = 'contextLost'
): GpuMemoryFailureDetail {
  const factory = GPU_MEMORY_FAILURE_FIXTURES[fixtureId];
  const detail = factory();
  publishFailure(detail);
  return detail;
}

/**
 * Crash path: leave a pending failure for the next page (getLastGpuMemoryFailure).
 */
export function simulatePendingCrashFailure(): void {
  const detail = GPU_MEMORY_FAILURE_FIXTURES.crash();
  writeJson(STORAGE_PENDING_FAILURE_KEY, detail);
  console.info('[gpuMemoryFacade] simulatePendingCrashFailure — reload to surface it');
}

export function simulateOtherTabWebGLBlock(durationMs = 120_000): void {
  startBlock(Date.now() + durationMs, 'cooldown', 'other');
  console.info('[gpuMemoryFacade] simulateOtherTabWebGLBlock');
}

export function clearMockGpuMemoryState(): void {
  clearUnblockTimer();
  webglBlocked = false;
  webglBlockedUntil = undefined;
  webglBlockReason = undefined;
  lastFailure = null;
  acknowledged = true;
  modalOpen = false;
  writeNumber(STORAGE_LIMIT_KEY, null);
  writeJson(STORAGE_HISTORY_KEY, null);
  writeJson(STORAGE_CALIBRATION_KEY, null);
  writeJson(STORAGE_PENDING_FAILURE_KEY, null);
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.removeItem(STORAGE_CPU_KEY);
      localStorage.removeItem(STORAGE_HARD_KEY);
    } catch {
      // ignore
    }
  }
  emitWebGL({ blocked: false, sourceTab: 'self' });
}

export {
  GPU_MEMORY_FAILURE_FIXTURE_IDS,
  GPU_MEMORY_FAILURE_FIXTURES,
  GPU_MEMORY_BUCKETS_GB,
  GPU_MEMORY_LIMIT_STEPS_BYTES,
  GPU_MEMORY_MIN_BYTES,
  GIGABYTE,
  MEGABYTE,
};

export type { GpuMemoryFailureFixtureId };
