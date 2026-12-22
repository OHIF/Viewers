import {
  addTool,
  RectangleROIStartEndThresholdTool,
  CircleROIStartEndThresholdTool,
} from '@cornerstonejs/tools';
import { Enums as CSExtensionEnums } from '@ohif/extension-cornerstone';

import { createThresholdROIMappings } from './utils/measurementServiceMappings/thresholdROIMappings';

const { CORNERSTONE_3D_TOOLS_SOURCE_NAME, CORNERSTONE_3D_TOOLS_SOURCE_VERSION } = CSExtensionEnums;

/**
 * Adds the threshold ROI tools to Cornerstone, and their measurement
 * mappings to the measurement source of the Cornerstone tools, which the
 * Cornerstone extension makes when it registers.
 */
export default function init({ servicesManager }: withAppTypes): void {
  const { measurementService, displaySetService } = servicesManager.services;

  addTool(RectangleROIStartEndThresholdTool);
  addTool(CircleROIStartEndThresholdTool);

  const source = measurementService.getSource(
    CORNERSTONE_3D_TOOLS_SOURCE_NAME,
    CORNERSTONE_3D_TOOLS_SOURCE_VERSION
  );
  if (!source) {
    throw new Error(
      'The TMTV extension needs the measurement source of the Cornerstone extension, which registers first'
    );
  }

  for (const mapping of createThresholdROIMappings(displaySetService)) {
    measurementService.addMapping(
      source,
      mapping.toolName,
      mapping.matchingCriteria,
      mapping.toAnnotation,
      mapping.toMeasurement
    );
  }
}
