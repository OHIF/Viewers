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
 * The step between two adjacent values of the layer that the W/L readout shows: the
 * RescaleSlope. Undefined, so the readout uses 3 decimals, for float data with no slope,
 * for a PT image in SUV (the RescaleSlope often differs per slice, so the series has no
 * single step), and when the layer has no imageId. The layer is the `data` entry of
 * `displaySetInstanceUID` (for example the PT of a fusion), else the first entry.
 */
export function getVOIStep(
  data?: { displaySetInstanceUID?: string; imageIds?: string[] }[],
  displaySetInstanceUID?: string
): number | undefined {
  const layer = data?.find(d => d.displaySetInstanceUID === displaySetInstanceUID) ?? data?.[0];
  const imageId = layer?.imageIds?.[0];
  if (!imageId) {
    return undefined;
  }
  const { rescaleSlope } = metaData.get('modalityLutModule', imageId) || {};
  const { bitsAllocated } = metaData.get('imagePixelModule', imageId) || {};
  const { suvbw } = utilities.getScalingParameters(imageId);
  if (suvbw || (!rescaleSlope && bitsAllocated >= 32)) {
    return undefined;
  }
  return Math.abs(Number(rescaleSlope) || 1);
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
  // Relative tolerance, so that a step of 1e-6 or less keeps its decimals.
  while (decimals < 12) {
    const scaled = step * 10 ** decimals;
    if (Math.abs(scaled - Math.round(scaled)) <= 1e-6 * scaled) {
      break;
    }
    decimals++;
  }
  // Keep an exact value that is off the step grid (a preset W 400 / L 40 with slope 0.3).
  const exact = Number(value.toFixed(decimals));
  if (Math.abs(exact - value) <= 1e-9 * Math.max(1, Math.abs(value))) {
    return String(exact);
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
      width: utilities.roundNumberTrim(windowWidth, 3),
      center: utilities.roundNumberTrim(windowCenter, 3),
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
  switch (utilities.normalizeVOILUTFunction(VOILUTFunction)) {
    case Enums.VOILUTFunctionType.LINEAR_EXACT:
      return 'Exact';
    case Enums.VOILUTFunctionType.SAMPLED_SIGMOID:
      return 'Sigmoid';
    default:
      return undefined;
  }
}
