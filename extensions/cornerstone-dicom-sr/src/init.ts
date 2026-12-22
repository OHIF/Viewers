import { addTool, RectangleROITool } from '@cornerstonejs/tools';
import type { Types } from '@ohif/core';
import { Enums as CornerstoneEnums } from '@ohif/extension-cornerstone';
import DICOMSRDisplayTool from './tools/DICOMSRDisplayTool';
import SRPointTool from './tools/SRPointTool';
import addToolInstance from './utils/addToolInstance';
import toolNames from './tools/toolNames';
import { getSRRectangleROITextLines } from './utils/srToolGetTextLines';
import { reportFindingMeasurement } from './reportFindingMeasurement';

/** Ordinary measurements use the same tools as new drawings. */
export default function init({ servicesManager }: Types.Extensions.ExtensionParams): void {
  addTool(DICOMSRDisplayTool);
  addTool(SRPointTool);
  addToolInstance(toolNames.SRRectangleROI, RectangleROITool, {
    getTextLines: getSRRectangleROITextLines,
  });
  const { measurementService } = servicesManager.services;
  const source = measurementService.createSource(
    CornerstoneEnums.CORNERSTONE_3D_TOOLS_SOURCE_NAME,
    CornerstoneEnums.CORNERSTONE_3D_TOOLS_SOURCE_VERSION
  );
  measurementService.addMapping(
    source,
    toolNames.DICOMSRDisplay,
    [],
    () => undefined,
    ({ annotation }) => reportFindingMeasurement(annotation, servicesManager.services)
  );
}
