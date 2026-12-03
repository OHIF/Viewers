/**
 * CLI coverage for mock GPU failure simulate APIs (replaces Preferences Simulate UI).
 * Run: pnpm test:gpu-mock
 */

import {
  GPU_MEMORY_FAILURE_FIXTURE_IDS,
  GPU_MEMORY_MIN_BYTES,
  acknowledgeGpuMemoryFailure,
  canRunGpuMemoryCalibration,
  clearMockGpuMemoryState,
  getGpuMemoryHistory,
  getGpuMemoryStatus,
  getLastGpuMemoryFailure,
  restorePendingGpuMemoryFailure,
  runGpuMemoryCalibration,
  simulateGpuMemoryFailure,
  simulateOtherTabWebGLBlock,
  simulatePendingCrashFailure,
  subscribeGpuMemoryFailure,
  subscribeWebGLAvailability,
} from './gpuMemoryFacade';
import type { GpuMemoryFailureFixtureId } from './gpuMemoryTypes';

describe('gpuMemoryFacade mock simulate APIs', () => {
  beforeEach(() => {
    clearMockGpuMemoryState();
    localStorage.clear();
    jest.useRealTimers();
  });

  afterEach(() => {
    clearMockGpuMemoryState();
    jest.useRealTimers();
  });

  describe('simulateGpuMemoryFailure fixtures', () => {
    it.each([
      ['contextLost', 'contextLost'],
      ['crash', 'crash'],
      ['outOfMemory', 'outOfMemory'],
      ['noGpuSizeWorks', 'contextLost'],
    ] as const)(
      '%s publishes failure and notifies subscribers',
      (fixtureId, expectedKind) => {
        const seen: string[] = [];
        const unsubscribe = subscribeGpuMemoryFailure(detail => {
          seen.push(detail.kind);
        });

        const detail = simulateGpuMemoryFailure(fixtureId);
        expect(detail.kind).toBe(expectedKind);
        expect(getLastGpuMemoryFailure()?.kind).toBe(expectedKind);
        expect(seen).toEqual([expectedKind]);

        unsubscribe();
      }
    );

    it('defaults to contextLost', () => {
      const detail = simulateGpuMemoryFailure();
      expect(detail.kind).toBe('contextLost');
    });

    it('noGpuSizeWorks marks status for CPU fallback', () => {
      simulateGpuMemoryFailure('noGpuSizeWorks');
      const status = getGpuMemoryStatus();
      expect(status.noGpuSizeWorks).toBe(true);
      expect(status.cpuRecommended).toBe(true);
      expect(getLastGpuMemoryFailure()?.failedBytes).toBeLessThanOrEqual(GPU_MEMORY_MIN_BYTES);
    });

    it('throws for an unknown fixture id', () => {
      expect(() =>
        simulateGpuMemoryFailure('not-a-fixture' as GpuMemoryFailureFixtureId)
      ).toThrow();
    });

    it('exposes the known fixture ids', () => {
      expect(GPU_MEMORY_FAILURE_FIXTURE_IDS).toEqual(
        expect.arrayContaining(['contextLost', 'crash', 'outOfMemory', 'noGpuSizeWorks'])
      );
    });
  });

  describe('other-tab WebGL block', () => {
    it('blocks WebGL and notifies subscribers', () => {
      const events: Array<{ blocked: boolean; sourceTab?: string }> = [];
      const unsubscribe = subscribeWebGLAvailability(detail => {
        events.push({ blocked: detail.blocked, sourceTab: detail.sourceTab });
      });

      simulateOtherTabWebGLBlock(60_000);

      const status = getGpuMemoryStatus();
      expect(status.webglBlocked).toBe(true);
      expect(status.webglBlockReason).toBe('cooldown');
      expect(events.some(e => e.blocked && e.sourceTab === 'other')).toBe(true);

      unsubscribe();
    });

    it('clearMockGpuMemoryState unblocks WebGL', () => {
      simulateOtherTabWebGLBlock(60_000);
      expect(getGpuMemoryStatus().webglBlocked).toBe(true);

      const events: boolean[] = [];
      const unsubscribe = subscribeWebGLAvailability(detail => {
        events.push(detail.blocked);
      });

      clearMockGpuMemoryState();
      expect(getGpuMemoryStatus().webglBlocked).toBe(false);
      expect(events).toContain(false);

      unsubscribe();
    });
  });

  describe('calibration', () => {
    it('canCalibrate is false without a failure record', () => {
      expect(canRunGpuMemoryCalibration()).toBe(false);
    });

    it('runs when a prior failure exists and WebGL is free', async () => {
      // contextLost fixture also starts a WebGL block; clear block but keep history.
      simulateGpuMemoryFailure('crash');
      clearMockGpuMemoryState();
      // Re-seed history via a crash that does not set webglBlockedUntil.
      simulateGpuMemoryFailure('crash');
      expect(getGpuMemoryStatus().webglBlocked).toBe(false);
      expect(canRunGpuMemoryCalibration()).toBe(true);

      const result = await runGpuMemoryCalibration();
      expect(result.largestSuccessBytes).toBeGreaterThan(0);
      expect(getGpuMemoryHistory().calibration?.largestSuccessBytes).toBe(
        result.largestSuccessBytes
      );
      expect(getGpuMemoryStatus().webglBlocked).toBe(true);
      expect(getGpuMemoryStatus().webglBlockReason).toBe('calibration');
    });

    it('rejects while WebGL is blocked', async () => {
      simulateOtherTabWebGLBlock(60_000);
      await expect(runGpuMemoryCalibration()).rejects.toThrow(/WebGL is blocked/);
    });
  });

  describe('pending crash / next load', () => {
    it('queues a crash and surfaces it after restore (reload)', () => {
      simulatePendingCrashFailure();
      expect(getLastGpuMemoryFailure()).toBeNull();

      restorePendingGpuMemoryFailure();
      expect(getLastGpuMemoryFailure()?.kind).toBe('crash');
    });

    it('acknowledge clears the last failure', () => {
      simulateGpuMemoryFailure('contextLost');
      expect(getLastGpuMemoryFailure()).not.toBeNull();

      acknowledgeGpuMemoryFailure();
      expect(getLastGpuMemoryFailure()).toBeNull();
    });
  });

  describe('clearMockGpuMemoryState', () => {
    it('resets limit, history, pending, and block flags', () => {
      simulateGpuMemoryFailure('contextLost');
      simulatePendingCrashFailure();
      simulateOtherTabWebGLBlock(60_000);

      clearMockGpuMemoryState();

      expect(getLastGpuMemoryFailure()).toBeNull();
      expect(getGpuMemoryStatus().webglBlocked).toBe(false);
      expect(getGpuMemoryStatus().source).toBe('mock');
      expect(getGpuMemoryHistory().lastFailure).toBeUndefined();
      expect(getGpuMemoryHistory().calibration).toBeUndefined();

      restorePendingGpuMemoryFailure();
      expect(getLastGpuMemoryFailure()).toBeNull();
    });
  });
});
