import type { Types as ToolTypes } from '@cornerstonejs/tools';
import { MeasurementService } from '@ohif/core';
import { createMeasurementMapping, roiSpec } from '@ohif/extension-cornerstone';

/** The ROIs that a range of slices bounds, from a start and an end slice. */
export const THRESHOLD_ROI_TOOL_NAMES = [
  'RectangleROIStartEndThreshold',
  'CircleROIStartEndThreshold',
] as const;

export type ThresholdROIToolName = (typeof THRESHOLD_ROI_TOOL_NAMES)[number];

/** Use the same native projection and source identity as the other ROIs. */
export function createThresholdROIMappings(displaySetService: AppTypes.DisplaySetService) {
  const valueType = MeasurementService.VALUE_TYPES.ROI_THRESHOLD_MANUAL;
  return THRESHOLD_ROI_TOOL_NAMES.map(toolName => {
    const mapping = createMeasurementMapping(
      roiSpec('Cornerstone:' + toolName, unit => [
        'max (' + unit + ')',
        'mean (' + unit + ')',
        'std (' + unit + ')',
        'Area',
        'Unit',
      ])
    );
    return {
      toolName,
      matchingCriteria: [{ valueType }],
      toAnnotation: mapping.toAnnotation,
      toMeasurement: (detail: { annotation: ToolTypes.Annotation }) =>
        mapping.toMeasurement(detail, displaySetService, undefined, () => valueType),
    };
  });
}
