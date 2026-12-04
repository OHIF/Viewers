/**
 * User preference for interactive 3D quality / Target FPS (CS3D #2922).
 * UI + localStorage only until that PR merges; no Cornerstone apply yet.
 */

export const INTERACTIVE_FIDELITY_STORAGE_KEY = 'user-preferred-interactive-fidelity';

export const INTERACTIVE_FIDELITY_TARGET_FPS_MIN = 1;
export const INTERACTIVE_FIDELITY_TARGET_FPS_MAX = 60;

export type InteractiveFidelityPreference = {
  /** Master switch for interactive LOD (`lossyDownsampling.interactive`). */
  interactiveLod: boolean;
  /** When true, use Target FPS policy; when false, fixed sample-distance factor. */
  targetFpsEnabled: boolean;
  /** Target frames per second during drag (clamped 1–60). */
  targetFps: number;
};

export const DEFAULT_INTERACTIVE_FIDELITY: InteractiveFidelityPreference = {
  interactiveLod: true,
  targetFpsEnabled: true,
  targetFps: 20,
};

export function clampTargetFps(value: number): number {
  if (!Number.isFinite(value)) {
    return DEFAULT_INTERACTIVE_FIDELITY.targetFps;
  }
  return Math.min(
    INTERACTIVE_FIDELITY_TARGET_FPS_MAX,
    Math.max(INTERACTIVE_FIDELITY_TARGET_FPS_MIN, Math.round(value))
  );
}

export function normalizeInteractiveFidelityPreference(
  value: Partial<InteractiveFidelityPreference> | null | undefined
): InteractiveFidelityPreference {
  return {
    interactiveLod:
      typeof value?.interactiveLod === 'boolean'
        ? value.interactiveLod
        : DEFAULT_INTERACTIVE_FIDELITY.interactiveLod,
    targetFpsEnabled:
      typeof value?.targetFpsEnabled === 'boolean'
        ? value.targetFpsEnabled
        : DEFAULT_INTERACTIVE_FIDELITY.targetFpsEnabled,
    targetFps: clampTargetFps(
      typeof value?.targetFps === 'number'
        ? value.targetFps
        : DEFAULT_INTERACTIVE_FIDELITY.targetFps
    ),
  };
}

export function readInteractiveFidelityPreference(): InteractiveFidelityPreference {
  try {
    if (typeof localStorage === 'undefined') {
      return { ...DEFAULT_INTERACTIVE_FIDELITY };
    }
    const raw = localStorage.getItem(INTERACTIVE_FIDELITY_STORAGE_KEY);
    if (!raw) {
      return { ...DEFAULT_INTERACTIVE_FIDELITY };
    }
    return normalizeInteractiveFidelityPreference(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_INTERACTIVE_FIDELITY };
  }
}

export function writeInteractiveFidelityPreference(
  preference: InteractiveFidelityPreference | null
): void {
  try {
    if (typeof localStorage === 'undefined') {
      return;
    }
    if (!preference) {
      localStorage.removeItem(INTERACTIVE_FIDELITY_STORAGE_KEY);
      return;
    }
    const normalized = normalizeInteractiveFidelityPreference(preference);
    localStorage.setItem(INTERACTIVE_FIDELITY_STORAGE_KEY, JSON.stringify(normalized));
  } catch {
    // Ignore quota / private-mode failures.
  }
}
