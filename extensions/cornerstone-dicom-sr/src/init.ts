import {
  addTool,
  AngleTool,
  display,
  ArrowAnnotateTool,
  BidirectionalTool,
  CobbAngleTool,
  EllipticalROITool,
  CircleROITool,
  LengthTool,
  PlanarFreehandROITool,
  RectangleROITool,
} from '@cornerstonejs/tools';
import { Types } from '@ohif/core';

import DICOMSRDisplayTool from './tools/DICOMSRDisplayTool';
import SRPointTool from './tools/SRPointTool';
import addToolInstance from './utils/addToolInstance';
import toolNames from './tools/toolNames';
import { getSRRectangleROITextLines } from './utils/srToolGetTextLines';

/**
 * @param {object} configuration
 */
export default function init({
  configuration = {},
  servicesManager,
}: Types.Extensions.ExtensionParams): void {
  addToolInstance(toolNames.DICOMSRDisplay, DICOMSRDisplayTool);
  addToolInstance(toolNames.SRLength, LengthTool);
  addToolInstance(toolNames.SRBidirectional, BidirectionalTool);
  addToolInstance(toolNames.SREllipticalROI, EllipticalROITool);
  addToolInstance(toolNames.SRCircleROI, CircleROITool);
  addToolInstance(toolNames.SRArrowAnnotate, ArrowAnnotateTool);
  addToolInstance(toolNames.SRAngle, AngleTool);
  addToolInstance(toolNames.SRPlanarFreehandROI, PlanarFreehandROITool);

  /** SR subtypes: show label (e.g. Lesion) instead of intensity/stats */
  addTool(SRPointTool);
  addToolInstance(toolNames.SRRectangleROI, RectangleROITool, {
    getTextLines: getSRRectangleROITextLines,
  });

  /** TODO - fix the SR display of Cobb Angle, as it joins the two lines */
  addToolInstance(toolNames.SRCobbAngle, CobbAngleTool);

  for (const toolName of [
    toolNames.DICOMSRDisplay,
    toolNames.SRPoint,
    'SRLength',
    'SRBidirectional',
    'SREllipticalROI',
    'SRCircleROI',
    'SRArrowAnnotate',
    'SRCobbAngle',
    'SRAngle',
    'SRPlanarFreehandROI',
    'SRRectangleROI',
  ]) {
    display.setStyle({ toolName, toolGroupId: 'SRToolGroup' }, { lineDash: '4,4' });
  }
}
