import { metaData, utilities, Enums, Types } from '@cornerstonejs/core';
import { getViewportAdapter } from '../services/ViewportService/adapter';

type VOIRange = { lower: number; upper: number };

/**
 * The VOI LUT Function in effect for a viewport binding (the application value,
 * else the file value), or undefined when the viewport does not report it.
 * Undefined converts as LINEAR. Pass it to `toWindowLevel` / `toLowHighRange`
 * so that a range -> window -> range round trip is exact for LINEAR_EXACT.
 */
export function getVOILUTFunction(viewport: Types.IViewport, dataId?: string): string | undefined {
  return getViewportAdapter(viewport).getVOILUTState(dataId).VOILUTFunction;
}

/** The W/L readout of a VOI range, or null values when there is no range. */
export function getWindowLevelReadout(
  voiRange: VOIRange | undefined,
  VOILUTFunction?: string
): { windowWidth: number | null; windowCenter: number | null } {
  return voiRange
    ? utilities.windowLevel.toWindowLevel(voiRange.lower, voiRange.upper, VOILUTFunction)
    : { windowCenter: null, windowWidth: null };
}

/**
 * The step between two adjacent values of the displayed data: the RescaleSlope, times the
 * SUV factor for a PT image in SUV. Undefined for float data with no slope, which has no step.
 */
export function getVOIStep(imageId?: string): number | undefined {
  if (!imageId) {
    return 1;
  }
  const { rescaleSlope } = metaData.get('modalityLutModule', imageId) || {};
  const { bitsAllocated } = metaData.get('imagePixelModule', imageId) || {};
  const { suvbw } = metaData.get('scalingModule', imageId) || {};
  if (!rescaleSlope && bitsAllocated >= 32) {
    return undefined;
  }
  return Math.abs(Number(rescaleSlope) || 1) * (Number(suvbw) || 1);
}

/** The round value of a step: kept when it has up to 4 decimals, else one significant digit. */
function toRoundStep(step: number): number {
  if (Math.abs(step * 1e4 - Math.round(step * 1e4)) < 1e-6) {
    return step;
  }
  const power = 10 ** Math.floor(Math.log10(step));
  return Math.round(step / power) * power;
}

function roundToStep(value: number, step: number): string {
  let decimals = 0;
  while (
    decimals < 10 &&
    Math.abs(step * 10 ** decimals - Math.round(step * 10 ** decimals)) > 1e-6
  ) {
    decimals++;
  }
  return String(Number((Math.round(value / step) * step).toFixed(decimals)));
}

/**
 * The W/L readout text, with exactly the precision of the input step. One input step
 * changes W by `step` and L by `step / 2` (Cornerstone3D `toWindowLevel`), so W rounds
 * to the step and L to half the step. With no step (float data, or a VOI LUT Sequence),
 * the readout uses `roundNumberTrim(value, 3)`.
 */
export function formatWindowLevel(
  windowWidth: number,
  windowCenter: number,
  step?: number
): { width: string; center: string } {
  if (!step) {
    return {
      width: String(utilities.roundNumberTrim(windowWidth, 3)),
      center: String(utilities.roundNumberTrim(windowCenter, 3)),
    };
  }
  return {
    width: roundToStep(windowWidth, toRoundStep(step)),
    center: roundToStep(windowCenter, toRoundStep(step / 2)),
  };
}

/**
 * The short label that the W/L overlay shows before `W:`, or undefined for LINEAR.
 * A VOI LUT Sequence wins: the W/L numbers then do not describe the display.
 */
export function getVOILUTLabel(
  VOILUTFunction?: string,
  voiLUTSequenceApplied?: boolean
): string | undefined {
  if (voiLUTSequenceApplied) {
    return 'VOI LUT';
  }
  switch (VOILUTFunction) {
    case Enums.VOILUTFunctionType.LINEAR_EXACT:
      return 'Exact';
    case Enums.VOILUTFunctionType.SAMPLED_SIGMOID:
      return 'Sigmoid';
    default:
      return undefined;
  }
}
