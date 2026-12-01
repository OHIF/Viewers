import { GIGABYTE, GPU_MEMORY_BUCKETS_GB } from './gpuMemoryTypes';
import type {
  GpuMemoryFailureDetail,
  GpuMemoryFailureFixtureId,
  GpuMemoryHistory,
} from './gpuMemoryTypes';

function emptyBuckets(): GpuMemoryHistory['buckets'] {
  return GPU_MEMORY_BUCKETS_GB.map(gb => ({ gb, successes: 0, failures: 0 }));
}

function baseHistory(overrides: Partial<GpuMemoryHistory> = {}): GpuMemoryHistory {
  return {
    buckets: emptyBuckets(),
    largestLoad: { bytes: 512 * 1024 * 1024, successes: 3 },
    largestTexture: { bytes: 256 * 1024 * 1024, successes: 5 },
    ...overrides,
  };
}

const TWO_GB = 2 * GIGABYTE;
const ONE_GB = GIGABYTE;
const HALF_GB = 0.5 * GIGABYTE;
const MIN_BUCKET = 0.125 * GIGABYTE;

/**
 * Canned failure details for UI review. Values are illustrative only.
 */
export const GPU_MEMORY_FAILURE_FIXTURES: Record<
  GpuMemoryFailureFixtureId,
  () => GpuMemoryFailureDetail
> = {
  contextLost: () => {
    const history = baseHistory({
      lastFailure: {
        kind: 'contextLost',
        at: Date.now(),
        failedBytes: TWO_GB,
        textureBytes: ONE_GB,
        limitBytes: TWO_GB,
        limitSource: 'mock',
      },
    });
    history.buckets[history.buckets.findIndex(b => b.gb >= 2)] = {
      gb: 2,
      successes: 2,
      failures: 1,
    };

    return {
      kind: 'contextLost',
      at: Date.now(),
      failedBytes: TWO_GB,
      textureBytes: ONE_GB,
      limitBytes: TWO_GB,
      limitSource: 'mock',
      successesAtOrAboveFailed: 2,
      failuresAtOrAboveFailed: 1,
      oneOff: false,
      largestSuccessBytes: HALF_GB,
      largestSuccessCount: 4,
      suggestedBytes: HALF_GB,
      canCalibrate: true,
      mustReload: true,
      noGpuSizeWorks: false,
      webglBlockedUntil: Date.now() + 120_000,
      history,
    };
  },

  crash: () => {
    const history = baseHistory({
      lastFailure: {
        kind: 'crash',
        at: Date.now() - 60_000,
        failedBytes: ONE_GB,
        limitBytes: TWO_GB,
        limitSource: 'mock',
      },
    });

    return {
      kind: 'crash',
      at: Date.now() - 60_000,
      failedBytes: ONE_GB,
      limitBytes: TWO_GB,
      limitSource: 'mock',
      successesAtOrAboveFailed: 1,
      failuresAtOrAboveFailed: 1,
      oneOff: false,
      largestSuccessBytes: HALF_GB,
      largestSuccessCount: 2,
      suggestedBytes: HALF_GB,
      canCalibrate: true,
      mustReload: false,
      noGpuSizeWorks: false,
      history,
    };
  },

  outOfMemory: () => {
    const history = baseHistory({
      lastFailure: {
        kind: 'outOfMemory',
        at: Date.now(),
        failedBytes: ONE_GB,
        textureBytes: HALF_GB,
        limitBytes: TWO_GB,
        limitSource: 'auto',
      },
    });

    return {
      kind: 'outOfMemory',
      at: Date.now(),
      failedBytes: ONE_GB,
      textureBytes: HALF_GB,
      limitBytes: TWO_GB,
      limitSource: 'auto',
      successesAtOrAboveFailed: 5,
      failuresAtOrAboveFailed: 1,
      oneOff: true,
      largestSuccessBytes: ONE_GB,
      largestSuccessCount: 5,
      suggestedBytes: TWO_GB,
      canCalibrate: true,
      mustReload: false,
      noGpuSizeWorks: false,
      history,
    };
  },

  noGpuSizeWorks: () => {
    const history = baseHistory({
      largestLoad: undefined,
      largestTexture: undefined,
      lastFailure: {
        kind: 'contextLost',
        at: Date.now(),
        failedBytes: MIN_BUCKET,
        limitBytes: HALF_GB,
        limitSource: 'mock',
      },
    });
    history.buckets[0] = { gb: 0.125, successes: 0, failures: 2 };

    return {
      kind: 'contextLost',
      at: Date.now(),
      failedBytes: MIN_BUCKET,
      limitBytes: HALF_GB,
      limitSource: 'mock',
      successesAtOrAboveFailed: 0,
      failuresAtOrAboveFailed: 2,
      oneOff: false,
      suggestedBytes: MIN_BUCKET,
      canCalibrate: false,
      mustReload: true,
      noGpuSizeWorks: true,
      webglBlockedUntil: Date.now() + 120_000,
      history,
    };
  },
};

export const GPU_MEMORY_FAILURE_FIXTURE_IDS = Object.keys(
  GPU_MEMORY_FAILURE_FIXTURES
) as GpuMemoryFailureFixtureId[];
