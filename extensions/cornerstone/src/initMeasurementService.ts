import { eventTarget, utilities as csUtils } from '@cornerstonejs/core';
import { annotation, Enums, unload, type Types as ToolTypes } from '@cornerstonejs/tools';

import * as CSExtensionEnums from './enums';
import { toolNames } from './initCornerstoneTools';
import { onCompletedCalibrationLine } from './tools/CalibrationLineTool';
import measurementServiceMappingsFactory from './utils/measurementServiceMappings/measurementServiceMappingsFactory';
import { createCornerstoneMeasurementProvider } from './utils/measurementServiceMappings/cornerstoneMeasurementProvider';

const { CORNERSTONE_3D_TOOLS_SOURCE_NAME, CORNERSTONE_3D_TOOLS_SOURCE_VERSION } = CSExtensionEnums;

/** The mapping of each tool that makes measurements, by tool name. */
const MAPPING_OF_TOOL = {
  Length: 'Length',
  Bidirectional: 'Bidirectional',
  EllipticalROI: 'EllipticalROI',
  CircleROI: 'CircleROI',
  ArrowAnnotate: 'ArrowAnnotate',
  CobbAngle: 'CobbAngle',
  Angle: 'Angle',
  RectangleROI: 'RectangleROI',
  PlanarFreehandROI: 'PlanarFreehandROI',
  SplineROI: 'SplineROI',
  // The calibration line draws as a Length until it becomes a calibration.
  CalibrationLine: 'Length',
  LivewireContour: 'LivewireContour',
  Probe: 'Probe',
  // The SR display tools read as the tools they stand for.
  SRPoint: 'Probe',
  SRRectangleROI: 'RectangleROI',
  UltrasoundDirectionalTool: 'UltrasoundDirectional',
  UltrasoundPleuraBLineTool: 'UltrasoundPleuraBLine',
  SegmentBidirectional: 'SegmentBidirectional',
} as const;

/**
 * Makes the Cornerstone measurement source and adds the mapping of each tool.
 * Another extension can add the mappings of its tools to the same source.
 */
const initMeasurementService = (
  measurementService: AppTypes.MeasurementService,
  displaySetService: AppTypes.DisplaySetService,
  cornerstoneViewportService: AppTypes.CornerstoneViewportService,
  customizationService: AppTypes.CustomizationService
) => {
  const mappings = measurementServiceMappingsFactory(
    measurementService,
    displaySetService,
    cornerstoneViewportService,
    customizationService
  );
  const source = measurementService.createSource(
    CORNERSTONE_3D_TOOLS_SOURCE_NAME,
    CORNERSTONE_3D_TOOLS_SOURCE_VERSION
  );

  for (const [toolName, mappingName] of Object.entries(MAPPING_OF_TOOL)) {
    const { matchingCriteria, toAnnotation, toMeasurement } = mappings[mappingName];
    measurementService.addMapping(source, toolName, matchingCriteria, toAnnotation, toMeasurement);
  }

  return source;
};

/**
 * Makes the Cornerstone annotation store the source of the measurement
 * service: the service reads the stored annotations, runs its commands as
 * Cornerstone user edits, and publishes the changes of the store.
 *
 * A finished calibration line asks for the true length, calibrates the image
 * and leaves the store; it never becomes a measurement.
 *
 * @returns the measurement source of the Cornerstone tools
 */
const connectToolsToMeasurementService = ({
  commandsManager,
  servicesManager,
}: {
  commandsManager: AppTypes.CommandsManager;
  servicesManager: AppTypes.ServicesManager;
  extensionManager?: AppTypes.ExtensionManager;
}) => {
  const {
    measurementService,
    displaySetService,
    cornerstoneViewportService,
    customizationService,
  } = servicesManager.services;

  const source = initMeasurementService(
    measurementService,
    displaySetService,
    cornerstoneViewportService,
    customizationService
  );

  const provider = createCornerstoneMeasurementProvider({
    getViewport: viewportId => cornerstoneViewportService.getCornerstoneViewport(viewportId),
    isTransient: record => record.metadata?.toolName === toolNames.CalibrationLine,
    onRemoved: (_removed, metadata) => {
      const trackingContext = metadata?.trackingContext as Record<string, unknown> | undefined;
      if (!trackingContext) {
        return;
      }
      // One undo brings the measurements and the tracked series back
      // together; a redo clears the series again. The removals of the
      // measurements have undo steps of their own in the same group.
      csUtils.HistoryMemo.DefaultHistoryMemo.push({
        id: csUtils.uuidv4(),
        operationType: 'trackingState',
        restoreMemo(undo = true) {
          commandsManager.run(
            undo ? 'restoreTrackedSeries' : 'clearTrackedSeries',
            trackingContext
          );
        },
      });
    },
  });
  measurementService.connectSource(source, provider);

  eventTarget.addEventListener(Enums.Events.ANNOTATION_COMPLETED, (evt: Event) => {
    const record = (evt as CustomEvent<{ annotation: ToolTypes.Annotation }>).detail?.annotation;
    if (record?.metadata?.toolName !== toolNames.CalibrationLine) {
      return;
    }
    onCompletedCalibrationLine(servicesManager, evt)
      .catch(() => undefined)
      .finally(() => {
        // The line was a means of the calibration, not a finding.
        if (annotation.state.getAnnotation(record.annotationUID) === record) {
          unload({ annotationUID: record.annotationUID });
        }
        cornerstoneViewportService.getRenderingEngine().render();
      });
  });

  return source;
};

export { initMeasurementService, connectToolsToMeasurementService, MAPPING_OF_TOOL };
