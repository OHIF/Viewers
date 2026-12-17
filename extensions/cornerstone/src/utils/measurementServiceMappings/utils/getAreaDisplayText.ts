import { utils } from '@ohif/core';
import getDisplayUnit from './getDisplayUnit';

/**
 * Returns the area line of an ROI measurement, or undefined when there is no
 * area to show yet.
 *
 * An ROI hydrated from a DICOM SR that has no Area value is seeded by the
 * adapters with `area: 0` and no `areaUnit`. The tool computes the real area,
 * and sets `areaUnit`, the first time the annotation is rendered. Until then
 * the 0 is a placeholder, not a measured area, so it is not shown.
 */
export default function getAreaDisplayText(area: unknown, areaUnit?: string): string | undefined {
  if (typeof area !== 'number' || !Number.isFinite(area)) {
    return;
  }
  if (area === 0 && areaUnit == null) {
    return;
  }
  return `${utils.roundNumber(area, 2)} ${getDisplayUnit(areaUnit)}`;
}
