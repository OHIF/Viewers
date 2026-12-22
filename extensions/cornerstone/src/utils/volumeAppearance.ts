import { CONSTANTS, type Types } from '@cornerstonejs/core';

export function volumePreset(
  preset: string | Types.ViewportPreset | undefined,
  presets: Types.ViewportPreset[] = CONSTANTS.VIEWPORT_PRESETS
) {
  return typeof preset === 'string' ? presets.find(item => item.name === preset) : preset;
}

// The first field gives the number of values. Each remaining pair is
// [input intensity, opacity]. Moving the curve must preserve the opacity values.
export function shiftedPreset(preset: Types.ViewportPreset, delta: number): Types.ViewportPreset {
  const points = preset.scalarOpacity.trim().split(/\s+/);
  if (!Number.isFinite(delta) || points.length < 3 || Number(points[0]) !== points.length - 1) {
    return preset;
  }
  for (let index = 1; index < points.length; index += 2) {
    points[index] = String(Number(points[index]) + delta);
  }
  return { ...preset, scalarOpacity: points.join(' ') };
}

export function opacityRange(preset: Types.ViewportPreset) {
  const points = preset.scalarOpacity.trim().split(/\s+/).map(Number);
  return { lower: points[1], upper: points[points.length - 2] };
}

export function litPreset(
  preset: Types.ViewportPreset,
  options: { shade?: boolean; diffuse?: number; specular?: number; ambient?: number }
): Types.ViewportPreset {
  const updated = { ...preset };
  if (options.shade !== undefined) {
    updated.shade = options.shade ? '1' : '0';
  }
  for (const key of ['ambient', 'diffuse', 'specular'] as const) {
    if (Number.isFinite(options[key])) {
      updated[key] = String(options[key]);
    }
  }
  return updated;
}
