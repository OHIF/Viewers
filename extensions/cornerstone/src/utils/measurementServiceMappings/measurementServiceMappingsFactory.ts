import { MeasurementService } from '@ohif/core';
import Length from './Length';
import Bidirectional from './Bidirectional';
import EllipticalROI from './EllipticalROI';
import CircleROI from './CircleROI';
import ArrowAnnotate from './ArrowAnnotate';
import CobbAngle from './CobbAngle';
import Angle from './Angle';
import PlanarFreehandROI from './PlanarFreehandROI';
import RectangleROI from './RectangleROI';
import SplineROI from './SplineROI';
import LivewireContour from './LivewireContour';
import Probe from './Probe';
import UltrasoundDirectional from './UltrasoundDirectional';
import SegmentBidirectional from './SegmentBidirectional';
import UltrasoundPleuraBLine from './UltrasoundPleuraBLine';
import type { CornerstoneMeasurementMapping } from './createMeasurementMapping';

const { POLYLINE, ELLIPSE, CIRCLE, RECTANGLE, BIDIRECTIONAL, POINT, ANGLE } =
  MeasurementService.VALUE_TYPES;

/** The value type of the measurements of each tool, for the measurement filters. */
const VALUE_TYPE_OF_TOOL: Record<string, string> = {
  Length: POLYLINE,
  CalibrationLine: POLYLINE,
  EllipticalROI: ELLIPSE,
  CircleROI: CIRCLE,
  RectangleROI: RECTANGLE,
  PlanarFreehandROI: POLYLINE,
  Bidirectional: BIDIRECTIONAL,
  ArrowAnnotate: POINT,
  CobbAngle: ANGLE,
  Angle: ANGLE,
  SplineROI: POLYLINE,
  LivewireContour: POLYLINE,
  Probe: POINT,
  SRPoint: POINT,
  SRRectangleROI: RECTANGLE,
  UltrasoundDirectionalTool: POLYLINE,
  UltrasoundPleuraBLineTool: POLYLINE,
  SegmentBidirectional: BIDIRECTIONAL,
};

const getValueTypeFromToolType = (toolName: string) => VALUE_TYPE_OF_TOOL[toolName];

const MAPPINGS = {
  Length,
  Bidirectional,
  SegmentBidirectional,
  EllipticalROI,
  CircleROI,
  RectangleROI,
  PlanarFreehandROI,
  SplineROI,
  LivewireContour,
  ArrowAnnotate,
  Probe,
  CobbAngle,
  Angle,
  UltrasoundDirectional,
  UltrasoundPleuraBLine,
} satisfies Record<string, CornerstoneMeasurementMapping>;

/** Called with `{ annotation }`, the stored Cornerstone annotation. */
type ToMeasurement = (detail: { annotation }) => Record<string, unknown> | null;

/**
 * The function that makes the measurement of each Cornerstone tool, bound to
 * the services it reads. It maps a stored annotation on every read.
 */
const measurementServiceMappingsFactory = (
  _measurementService: unknown,
  displaySetService: AppTypes.DisplaySetService,
  cornerstoneViewportService?: unknown,
  customizationService?: AppTypes.CustomizationService
): Record<keyof typeof MAPPINGS, ToMeasurement> => {
  const mappings = {} as Record<keyof typeof MAPPINGS, ToMeasurement>;
  for (const [name, mapping] of Object.entries(MAPPINGS)) {
    mappings[name] = detail =>
      mapping.toMeasurement(
        detail,
        displaySetService,
        cornerstoneViewportService,
        getValueTypeFromToolType,
        customizationService
      );
  }
  return mappings;
};

export { getValueTypeFromToolType };
export default measurementServiceMappingsFactory;
