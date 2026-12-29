import { cache, utilities } from '@cornerstonejs/core';
import type { WindowLevelPreset } from '../types/WindowLevel';

/** Use the selected layer's scaling. The source of a fusion is usually CT. */
export function hasSUVScale(imageId?: string) {
  if (!imageId) {
    return false;
  }
  const image = cache.getImage(imageId);
  if (image) {
    return utilities.isPTPrescaledWithSUV(image);
  }
  // A streamed volume can be on screen before its first slice is cached.
  const { suvbw } = utilities.getScalingParameters(imageId);
  return Number.isFinite(suvbw) && suvbw > 0;
}

/** Both the preset menu and preset hotkeys use this layer's VOI LUT function. */
export function windowLevelPresetRange(preset: WindowLevelPreset, voiLUTFunction?: string) {
  if (preset.voiRange) {
    const { lower, upper } = preset.voiRange;
    return Number.isFinite(lower) && Number.isFinite(upper) && lower < upper
      ? { lower, upper }
      : undefined;
  }
  return windowLevelRange(preset.window, preset.level, voiLUTFunction);
}

export function windowLevelRange(
  window: number | string,
  level: number | string,
  voiLUTFunction?: string
) {
  const width = Number(window);
  const center = Number(level);
  if (width <= 0 || !Number.isFinite(width) || !Number.isFinite(center)) {
    return undefined;
  }
  return utilities.windowLevel.toLowHighRange(width, center, voiLUTFunction);
}
