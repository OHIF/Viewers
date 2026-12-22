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

const MATCHING_CRITERIA = {
  Length: [{ valueType: POLYLINE, points: 2 }],
  Bidirectional: [
    { valueType: POLYLINE, points: 2 },
    { valueType: POLYLINE, points: 2 },
  ],
  SegmentBidirectional: [
    { valueType: POLYLINE, points: 2 },
    { valueType: POLYLINE, points: 2 },
  ],
  EllipticalROI: [{ valueType: ELLIPSE }],
  CircleROI: [{ valueType: CIRCLE }],
  RectangleROI: [{ valueType: POLYLINE }],
  PlanarFreehandROI: [{ valueType: POLYLINE }],
  SplineROI: [{ valueType: POLYLINE }],
  LivewireContour: [{ valueType: POLYLINE }],
  ArrowAnnotate: [{ valueType: POINT, points: 1 }],
  Probe: [{ valueType: POINT, points: 1 }],
  CobbAngle: [{ valueType: ANGLE }],
  Angle: [{ valueType: ANGLE }],
  UltrasoundDirectional: [{ valueType: POLYLINE, points: 2 }],
  UltrasoundPleuraBLine: [{ valueType: POLYLINE, points: 2 }],
};

const MAPPINGS: Record<keyof typeof MATCHING_CRITERIA, CornerstoneMeasurementMapping> = {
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
};

export type MeasurementServiceMapping = {
  toAnnotation: () => undefined;
  /** Called with `{ annotation }`, the stored Cornerstone annotation. */
  toMeasurement: (detail: { annotation }) => Record<string, unknown> | null;
  matchingCriteria: unknown[];
};

/**
 * The mappings of the Cornerstone tools, bound to the services they read.
 * Each maps a stored annotation to a measurement on every read.
 */
const measurementServiceMappingsFactory = (
  _measurementService: unknown,
  displaySetService: AppTypes.DisplaySetService,
  cornerstoneViewportService?: unknown,
  customizationService?: AppTypes.CustomizationService
): Record<keyof typeof MATCHING_CRITERIA, MeasurementServiceMapping> => {
  const factories = {} as Record<keyof typeof MATCHING_CRITERIA, MeasurementServiceMapping>;
  for (const [name, mapping] of Object.entries(MAPPINGS)) {
    factories[name] = {
      toAnnotation: mapping.toAnnotation,
      toMeasurement: detail =>
        mapping.toMeasurement(
          detail,
          displaySetService,
          cornerstoneViewportService,
          getValueTypeFromToolType,
          customizationService
        ),
      matchingCriteria: MATCHING_CRITERIA[name],
    };
  }
  return factories;
};

export { getValueTypeFromToolType };
export default measurementServiceMappingsFactory;
