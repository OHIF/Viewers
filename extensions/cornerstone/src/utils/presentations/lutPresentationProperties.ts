import { cache, metaData, utilities as csUtils } from '@cornerstonejs/core';

import type {
  IViewportAdapter,
  ViewportColormap,
  ViewportPresentation,
  VOIRange,
} from '../../services/ViewportService/adapter/IViewportAdapter';
import type { LutPresentationProperties } from '../../types/Presentation';

/**
 * The volume id a legacy volume viewport uses for a display set. Volume ids are built as
 * `${volumeLoaderSchema}:${displaySetInstanceUID}` (see CornerstoneCacheService), and the
 * scheme changes with the loader, so match on the `:${uid}` suffix only.
 */
export function getVolumeIdForDisplaySet(
  volumeIds: string[],
  displaySetInstanceUID: string
): string | undefined {
  return volumeIds.find(volumeId => volumeId.endsWith(`:${displaySetInstanceUID}`));
}

const first = (value: unknown): unknown => (Array.isArray(value) ? value[0] : value);

/**
 * The window a legacy volume viewport computes for a volume when nothing else sets one,
 * following cornerstone's default (setDefaultVolumeVOI): the first window of the nearest
 * instance to the middle slice that has one, converted through its VOI LUT function.
 *
 * Returns undefined, so the window is kept, when the default can't be read back here: a
 * VOI LUT Sequence, a PT volume (prescaled to SUV, its default is a fixed range), or no
 * window at all (cornerstone then uses the min/max of the middle slice's pixel data).
 *
 * @param volumeId - The cached volume's id.
 */
export function getDefaultVolumeVOIRange(volumeId: string): VOIRange | undefined {
  const imageIds = cache.getVolume(volumeId)?.imageIds;
  if (!imageIds?.length) {
    return undefined;
  }
  const middle = Math.floor(imageIds.length / 2);
  if (metaData.get('generalSeriesModule', imageIds[middle])?.modality === 'PT') {
    return undefined;
  }

  /** middle, middle + 1, middle - 1, middle + 2, ... */
  for (let offset = 0; offset < imageIds.length; offset++) {
    const index = middle + (offset % 2 === 0 ? 1 : -1) * Math.ceil(offset / 2);
    if (index < 0 || index >= imageIds.length) {
      continue;
    }
    const voiLutModule = metaData.get('voiLutModule', imageIds[index]) ?? {};
    const hasVOILUTSequence =
      voiLutModule.voiLUTSequence ||
      voiLutModule.VOILUTSequence ||
      cache.getImage(imageIds[index])?.voiLUT;
    if (hasVOILUTSequence) {
      return undefined;
    }
    const width = Number(first(voiLutModule.windowWidth));
    const center = first(voiLutModule.windowCenter);
    if (!width || center == null) {
      continue;
    }
    const { lower, upper } = csUtils.windowLevel.toLowHighRange(
      width,
      Number(center),
      voiLutModule.voiLUTFunction
    );
    return Number.isNaN(lower) || Number.isNaN(upper) ? undefined : { lower, upper };
  }
  return undefined;
}

const voiRangesClose = (a: VOIRange, b: VOIRange, eps = 0.001): boolean =>
  Math.abs(a.lower - b.lower) < eps && Math.abs(a.upper - b.upper) < eps;

/**
 * Whether a colormap carries nothing a user picked. A volume reports a colormap even when
 * nobody picked one: "Grayscale", or "X Ray" once inverted, since inverting a volume flips
 * its transfer function, and no name at all when its transfer function matches no preset
 * (e.g. a SIGMOID window). Saving the gray ramps would invert a stack a second time (the
 * inversion is already saved as `invert`), and a stack can't apply a colormap without a name.
 */
function isDefaultColormap(colormap: ViewportColormap, invert?: boolean): boolean {
  const isGrayRamp =
    !colormap.name ||
    colormap.name === 'Grayscale' ||
    (invert === true && colormap.name === 'X Ray');
  const { opacity, threshold, opacityMapping } = colormap;
  const hasDefaultOpacity =
    opacity == null || opacity === 1 || (Array.isArray(opacity) && opacity.length === 0);
  const hasOpacityMapping = Array.isArray(opacityMapping) && opacityMapping.length > 0;
  return isGrayRamp && hasDefaultOpacity && threshold == null && !hasOpacityMapping;
}

/** Sharpening and smoothing start at 0 on every viewport type */
const ZERO_BY_DEFAULT = ['sharpening', 'smoothing'];

/**
 * Keeps only the appearance a user or a hanging protocol set explicitly, so a viewport of
 * another type can apply it as is.
 *
 * @param properties - The appearance a viewport reports for one display set.
 * @param defaultVOIRange - The window the viewport computes by itself, when the viewport
 *   can't flag a computed window (legacy volumes have no `isComputedVOI`).
 * @returns The explicit appearance, or undefined when nothing explicit is left.
 */
export function cleanLutProperties(
  properties: ViewportPresentation | null | undefined,
  defaultVOIRange?: VOIRange
): ViewportPresentation | undefined {
  if (!properties) {
    return undefined;
  }
  const { isComputedVOI, voiLUTFunctionSetByUser, ...cleaned } = properties;

  const { voiRange } = cleaned;
  if (isComputedVOI || (voiRange && defaultVOIRange && voiRangesClose(voiRange, defaultVOIRange))) {
    delete cleaned.voiRange;
    delete cleaned.VOILUTFunction;
  }
  /** Viewports report the file's VOI LUT function too; keep it only when a user set it */
  if (voiLUTFunctionSetByUser === false) {
    delete cleaned.VOILUTFunction;
  }

  if (cleaned.colormap) {
    const colormap = { ...cleaned.colormap };
    if (Array.isArray(colormap.opacity) && colormap.opacity.length === 0) {
      delete colormap.opacity;
    }
    if (isDefaultColormap(colormap, cleaned.invert)) {
      delete cleaned.colormap;
    } else {
      cleaned.colormap = colormap;
    }
  }

  Object.keys(cleaned).forEach(key => {
    if (cleaned[key] === undefined || (ZERO_BY_DEFAULT.includes(key) && cleaned[key] === 0)) {
      delete cleaned[key];
    }
  });

  return Object.keys(cleaned).length ? cleaned : undefined;
}

/**
 * The saved appearance of a display set as a legacy stack can apply it. A stack applies a
 * colormap by name, so a colormap without one (kept for a volume because it carries an
 * opacity or a threshold) is left out.
 *
 * @param properties - The saved appearance of the display set the stack shows.
 */
export function toStackLutProperties(
  properties: ViewportPresentation | undefined
): ViewportPresentation | undefined {
  if (!properties?.colormap || properties.colormap.name) {
    return properties;
  }
  const { colormap: _colormap, ...stackProperties } = properties;
  return Object.keys(stackProperties).length ? stackProperties : undefined;
}

/**
 * Reads the explicit appearance of each display set a viewport shows, keyed by display set
 * UID, the same key for every viewport type:
 * - legacy stack: one layer, the first display set;
 * - legacy volume: one layer per volume, found by its volume id;
 * - native: one presentation per display set binding.
 *
 * @param adapter - The viewport's adapter.
 * @param displaySetInstanceUIDs - The viewport's display sets, overlays (SEG, RTSTRUCT) excluded.
 * @param getDefaultVOIRange - The computed window of a legacy volume.
 */
export function captureLutProperties(
  adapter: IViewportAdapter,
  displaySetInstanceUIDs: string[],
  getDefaultVOIRange: (volumeId: string) => VOIRange | undefined = getDefaultVolumeVOIRange
): LutPresentationProperties {
  const volumeIds = adapter.getVolumeIds();
  const properties: LutPresentationProperties = {};

  displaySetInstanceUIDs.forEach((displaySetInstanceUID, index) => {
    let cleaned: ViewportPresentation | undefined;
    if (volumeIds.length) {
      const volumeId = getVolumeIdForDisplaySet(volumeIds, displaySetInstanceUID);
      if (!volumeId) {
        return;
      }
      cleaned = cleanLutProperties(adapter.getPresentation(volumeId), getDefaultVOIRange(volumeId));
    } else {
      /** A native binding is keyed by the display set UID; a legacy stack has no key */
      const dataId = adapter.getDataIdForDisplaySet(displaySetInstanceUID);
      if (dataId === undefined && index > 0) {
        return;
      }
      cleaned = cleanLutProperties(adapter.getPresentation(dataId));
    }
    if (cleaned) {
      properties[displaySetInstanceUID] = cleaned;
    }
  });

  return properties;
}
