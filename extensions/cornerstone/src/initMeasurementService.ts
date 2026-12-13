import { eventTarget, utilities as csUtils } from '@cornerstonejs/core';
import { Enums, annotation, display } from '@cornerstonejs/tools';
import { DicomMetadataStore } from '@ohif/core';

import * as CSExtensionEnums from './enums';
import { toolNames } from './initCornerstoneTools';
import { onCompletedCalibrationLine } from './tools/CalibrationLineTool';
import measurementServiceMappingsFactory from './utils/measurementServiceMappings/measurementServiceMappingsFactory';
import getSOPInstanceAttributes from './utils/measurementServiceMappings/utils/getSOPInstanceAttributes';
import { setAnnotationLabel } from '@cornerstonejs/tools/utilities';
import getActiveViewportEnabledElement from './utils/getActiveViewportEnabledElement';

const { CORNERSTONE_3D_TOOLS_SOURCE_NAME, CORNERSTONE_3D_TOOLS_SOURCE_VERSION } = CSExtensionEnums;
const { removeAnnotation } = annotation.state;
const csToolsEvents = Enums.Events;

const { DefaultHistoryMemo } = csUtils.HistoryMemo;

const initMeasurementService = (
  measurementService,
  displaySetService,
  cornerstoneViewportService,
  customizationService
) => {
  /* Initialization */
  const {
    Length,
    Bidirectional,
    EllipticalROI,
    CircleROI,
    ArrowAnnotate,
    Angle,
    CobbAngle,
    RectangleROI,
    PlanarFreehandROI,
    SplineROI,
    LivewireContour,
    Probe,
    UltrasoundDirectional,
    UltrasoundPleuraBLine,
    SegmentBidirectional,
  } = measurementServiceMappingsFactory(
    measurementService,
    displaySetService,
    cornerstoneViewportService,
    customizationService
  );
  const csTools3DVer1MeasurementSource = measurementService.createSource(
    CORNERSTONE_3D_TOOLS_SOURCE_NAME,
    CORNERSTONE_3D_TOOLS_SOURCE_VERSION
  );

  /* Mappings */
  measurementService.addMapping(
    csTools3DVer1MeasurementSource,
    'Length',
    Length.matchingCriteria,
    Length.toAnnotation,
    Length.toMeasurement
  );

  measurementService.addMapping(
    csTools3DVer1MeasurementSource,
    'Crosshairs',
    Length.matchingCriteria,
    () => {
      return null;
    },
    () => {
      return null;
    }
  );

  measurementService.addMapping(
    csTools3DVer1MeasurementSource,
    'Bidirectional',
    Bidirectional.matchingCriteria,
    Bidirectional.toAnnotation,
    Bidirectional.toMeasurement
  );

  measurementService.addMapping(
    csTools3DVer1MeasurementSource,
    'EllipticalROI',
    EllipticalROI.matchingCriteria,
    EllipticalROI.toAnnotation,
    EllipticalROI.toMeasurement
  );

  measurementService.addMapping(
    csTools3DVer1MeasurementSource,
    'CircleROI',
    CircleROI.matchingCriteria,
    CircleROI.toAnnotation,
    CircleROI.toMeasurement
  );

  measurementService.addMapping(
    csTools3DVer1MeasurementSource,
    'ArrowAnnotate',
    ArrowAnnotate.matchingCriteria,
    ArrowAnnotate.toAnnotation,
    ArrowAnnotate.toMeasurement
  );

  measurementService.addMapping(
    csTools3DVer1MeasurementSource,
    'CobbAngle',
    CobbAngle.matchingCriteria,
    CobbAngle.toAnnotation,
    CobbAngle.toMeasurement
  );

  measurementService.addMapping(
    csTools3DVer1MeasurementSource,
    'Angle',
    Angle.matchingCriteria,
    Angle.toAnnotation,
    Angle.toMeasurement
  );

  measurementService.addMapping(
    csTools3DVer1MeasurementSource,
    'RectangleROI',
    RectangleROI.matchingCriteria,
    RectangleROI.toAnnotation,
    RectangleROI.toMeasurement
  );

  measurementService.addMapping(
    csTools3DVer1MeasurementSource,
    'PlanarFreehandROI',
    PlanarFreehandROI.matchingCriteria,
    PlanarFreehandROI.toAnnotation,
    PlanarFreehandROI.toMeasurement
  );

  measurementService.addMapping(
    csTools3DVer1MeasurementSource,
    'SplineROI',
    SplineROI.matchingCriteria,
    SplineROI.toAnnotation,
    SplineROI.toMeasurement
  );

  // On the UI side, the Calibration Line tool will work almost the same as the
  // Length tool
  measurementService.addMapping(
    csTools3DVer1MeasurementSource,
    'CalibrationLine',
    Length.matchingCriteria,
    Length.toAnnotation,
    Length.toMeasurement
  );

  measurementService.addMapping(
    csTools3DVer1MeasurementSource,
    'LivewireContour',
    LivewireContour.matchingCriteria,
    LivewireContour.toAnnotation,
    LivewireContour.toMeasurement
  );

  measurementService.addMapping(
    csTools3DVer1MeasurementSource,
    'Probe',
    Probe.matchingCriteria,
    Probe.toAnnotation,
    Probe.toMeasurement
  );

  /** SR subtypes use same schema as base tools (Probe/RectangleROI) */
  measurementService.addMapping(
    csTools3DVer1MeasurementSource,
    'SRPoint',
    Probe.matchingCriteria,
    Probe.toAnnotation,
    Probe.toMeasurement
  );

  measurementService.addMapping(
    csTools3DVer1MeasurementSource,
    'SRRectangleROI',
    RectangleROI.matchingCriteria,
    RectangleROI.toAnnotation,
    RectangleROI.toMeasurement
  );

  measurementService.addMapping(
    csTools3DVer1MeasurementSource,
    'UltrasoundDirectionalTool',
    UltrasoundDirectional.matchingCriteria,
    UltrasoundDirectional.toAnnotation,
    UltrasoundDirectional.toMeasurement
  );

  measurementService.addMapping(
    csTools3DVer1MeasurementSource,
    'UltrasoundPleuraBLineTool',
    UltrasoundPleuraBLine.matchingCriteria,
    UltrasoundPleuraBLine.toAnnotation,
    UltrasoundPleuraBLine.toMeasurement
  );

  measurementService.addMapping(
    csTools3DVer1MeasurementSource,
    'SegmentBidirectional',
    SegmentBidirectional.matchingCriteria,
    SegmentBidirectional.toAnnotation,
    SegmentBidirectional.toMeasurement
  );

  return csTools3DVer1MeasurementSource;
};

const connectToolsToMeasurementService = ({
  commandsManager,
  servicesManager,
}: {
  commandsManager: AppTypes.CommandsManager;
  servicesManager: AppTypes.ServicesManager;
}) => {
  const { measurementService, cornerstoneViewportService, segmentationService } =
    servicesManager.services;
  const csTools3DVer1MeasurementSource = measurementService.getSource(
    CORNERSTONE_3D_TOOLS_SOURCE_NAME,
    CORNERSTONE_3D_TOOLS_SOURCE_VERSION
  );
  const { annotationToMeasurement, remove } = csTools3DVer1MeasurementSource;

  //
  function addMeasurement(csToolsEvent) {
    try {
      const annotationAddedEventDetail = csToolsEvent.detail;
      const {
        annotation: { metadata, annotationUID },
      } = annotationAddedEventDetail;
      const { toolName } = metadata;
      const { collectionId } = annotationAddedEventDetail.annotation;
      if (toolName === 'DICOMSRDisplay') return;
      if (collectionId) segmentationService.readings.updateReport(collectionId, true);
      if (csToolsEvent.type === addedEvt && measurementService.getMeasurement(annotationUID))
        return;

      if (csToolsEvent.type === completedEvt && toolName === toolNames.CalibrationLine) {
        // show modal to input the measurement (mm)
        onCompletedCalibrationLine(servicesManager, csToolsEvent)
          .then(
            () => {
              console.log('Calibration applied.');
            },
            () => true
          )
          .finally(() => {
            // we don't need the calibration line lingering around, remove the
            // annotation from the display
            removeAnnotation(annotationUID);
            removeMeasurement(csToolsEvent);
            // this will ensure redrawing of annotations
            cornerstoneViewportService.resize();
          });
      } else {
        // To force the measurementUID be the same as the annotationUID
        // Todo: this should be changed when a measurement can include multiple annotations
        // in the future
        annotationAddedEventDetail.uid = annotationUID;
        // A data-only add (import, undo or redo) is already complete.
        // Refresh subscribers without opening a new tracking prompt.
        const restored = csToolsEvent.type === addedEvt && !annotationAddedEventDetail.viewportId;
        annotationToMeasurement(toolName, annotationAddedEventDetail, restored);
      }
    } catch (error) {
      console.warn('Failed to add measurement:', error);
    }
  }

  function updateMeasurement(csToolsEvent) {
    try {
      const annotationModifiedEventDetail = csToolsEvent.detail;

      const {
        annotation: { metadata, annotationUID },
      } = annotationModifiedEventDetail;

      // If the measurement hasn't been added, don't modify it
      const measurement = measurementService.getMeasurement(annotationUID);

      if (!measurement) {
        return;
      }
      const { toolName } = metadata;

      annotationModifiedEventDetail.uid = annotationUID;
      // Passing true to indicate this is an update and NOT a annotation (start) completion.
      annotationToMeasurement(toolName, annotationModifiedEventDetail, true);
    } catch (error) {
      console.warn('Failed to update measurement:', error);
    }
  }

  function selectMeasurement(csToolsEvent) {
    try {
      const annotationSelectionEventDetail = csToolsEvent.detail;

      const { added: addedSelectedAnnotationUIDs, removed: removedSelectedAnnotationUIDs } =
        annotationSelectionEventDetail;

      if (removedSelectedAnnotationUIDs) {
        removedSelectedAnnotationUIDs.forEach(annotationUID =>
          measurementService.setMeasurementSelected(annotationUID, false)
        );
      }

      if (addedSelectedAnnotationUIDs) {
        addedSelectedAnnotationUIDs.forEach(annotationUID =>
          measurementService.setMeasurementSelected(annotationUID, true)
        );
      }
    } catch (error) {
      console.warn('Failed to select/unselect measurements:', error);
    }
  }

  /**
   * When csTools fires a removed event, remove the same measurement
   * from the measurement service
   *
   * @param {*} csToolsEvent
   */
  function removeMeasurement(csToolsEvent) {
    try {
      const annotationRemovedEventDetail = csToolsEvent.detail;
      const {
        annotation: { annotationUID },
      } = annotationRemovedEventDetail;
      const { collectionId } = annotationRemovedEventDetail.annotation;
      if (
        segmentationService.readings.isReport(collectionId) &&
        !annotation.state.getAnnotations({ collectionId }).length
      ) {
        segmentationService.readings.updateReport(collectionId, false);
      }
      const measurement = measurementService.getMeasurement(annotationUID);
      if (measurement) {
        remove(annotationUID);
      }
    } catch (error) {
      console.warn('Failed to remove measurement:', error);
    }
  }

  // on display sets added, check if there are any measurements in measurement service that need to be
  // put into cornerstone tools
  const addedEvt = csToolsEvents.ANNOTATION_ADDED;
  const completedEvt = csToolsEvents.ANNOTATION_COMPLETED;
  const updatedEvt = csToolsEvents.ANNOTATION_MODIFIED;
  const removedEvt = csToolsEvents.ANNOTATION_REMOVED;
  const selectionEvt = csToolsEvents.ANNOTATION_SELECTION_CHANGE;

  const disconnect = connectMeasurementServiceToTools({ servicesManager, commandsManager });

  function syncRows({ detail }) {
    const changed = [
      ...(detail.added ?? []),
      ...(detail.removed ?? []),
      ...(detail.lastHidden ?? []),
      ...(detail.lastVisible ?? []),
    ];
    for (const uid of changed) {
      const record = annotation.state.getAnnotation(uid);
      const row = measurementService.getMeasurement(uid);
      if (
        record &&
        row &&
        (row.isLocked !== !!record.isLocked || row.isVisible !== record.isVisible)
      ) {
        updateMeasurement({ detail: { annotation: record } });
      }
    }
  }
  const events = new Map<string, (event: CustomEvent) => void>([
    [addedEvt, addMeasurement],
    [
      csToolsEvents.ANNOTATIONS_ADDED,
      ({ detail }) =>
        detail.annotations.forEach(record =>
          addMeasurement({ type: addedEvt, detail: { annotation: record } })
        ),
    ],
    [completedEvt, addMeasurement],
    [updatedEvt, updateMeasurement],
    [removedEvt, removeMeasurement],
    [selectionEvt, selectMeasurement],
    [csToolsEvents.ANNOTATION_LOCK_CHANGE, syncRows],
    [csToolsEvents.ANNOTATION_VISIBILITY_CHANGE, syncRows],
    [
      csToolsEvents.COLLECTION_REMOVED,
      ({ detail }) => detail.annotationUIDs.forEach(uid => remove(uid)),
    ],
  ]);
  for (const [type, listener] of events) eventTarget.addEventListener(type, listener);
  return () => {
    disconnect();
    for (const [type, listener] of events) eventTarget.removeEventListener(type, listener);
  };
};

/** This bridge lives for one mode. The source and its schema mappings are
 * installed once, before any modes are entered. */
const connectMeasurementServiceToTools = ({ servicesManager, commandsManager }) => {
  const {
    measurementService,
    cornerstoneViewportService,
    segmentationService,
    viewportGridService,
  } = servicesManager.services;
  const { readings } = segmentationService;
  const isOurs = source => source?.name === CORNERSTONE_3D_TOOLS_SOURCE_NAME;
  const releasePolicy = measurementService.setCanChange((measurement, action) => {
    if (!isOurs(measurement.source)) return true;
    const { uid: annotationUID } = measurement;
    const record = annotation.state.getAnnotation(annotationUID);
    if (!record) return true;
    if (action !== 'clear' && readings.isReportReadOnly(record.collectionId)) return false;
    return display.check(action === 'clear' ? 'delete' : action, { annotationUID }).allowed;
  });

  const {
    MEASUREMENT_REMOVED,
    MEASUREMENTS_CLEARED,
    MEASUREMENT_UPDATED,
    RAW_MEASUREMENT_ADDED,
    JUMP_TO_MEASUREMENT,
  } = measurementService.EVENTS;
  const subscriptions = [
    measurementService.subscribe(JUMP_TO_MEASUREMENT, evt => {
      const { measurement } = evt;
      commandsManager.runCommand('jumpToMeasurementViewport', {
        measurement,
        annotationUID: measurement.uid,
        evt,
      });
    }),

    measurementService.subscribe(
      MEASUREMENTS_CLEARED,
      ({ measurements, trackingContext, unload }) => {
        if (unload || !measurements.length) return;
        DefaultHistoryMemo.startGroupRecording();
        try {
          let changed = false;
          for (const { uid, source } of measurements) {
            if (isOurs(source) && removeAnnotation(uid, { recordHistory: true })) changed = true;
          }
          if (changed && trackingContext) {
            DefaultHistoryMemo.push({
              id: csUtils.uuidv4(),
              operationType: 'trackingState',
              restoreMemo(undo = true) {
                if (undo) commandsManager.run('restoreTrackedSeries', trackingContext);
                else commandsManager.run('clearTrackedSeries', trackingContext);
              },
            });
          }
        } finally {
          DefaultHistoryMemo.endGroupRecording();
        }
        cornerstoneViewportService.getRenderingEngine()?.render();
      }
    ),

    measurementService.subscribe(
      MEASUREMENT_UPDATED,
      ({ source, measurement, field, notYetUpdatedAtSource }) => {
        if (!isOurs(source) || !notYetUpdatedAtSource) return;
        const { uid: annotationUID, label, isLocked, isVisible } = measurement;
        const record = annotation.state.getAnnotation(annotationUID);
        if (!record?.data) return;
        // An eye change cannot create a lock, lift a sign-off or submit a label.
        if (field === 'isLocked') {
          display.setLocked({ annotationUID }, isLocked);
        } else if (field === 'isVisible') {
          display.setVisible({ annotationUID }, isVisible);
        } else if (field === 'color') {
          display.setStyle({ annotationUID }, { color: measurement.color });
        } else if (record.data.label !== label) {
          const element = getActiveViewportEnabledElement(viewportGridService)?.viewport.element;
          setAnnotationLabel(record, element, label, { recordHistory: true });
        }
      }
    ),

    measurementService.subscribe(
      RAW_MEASUREMENT_ADDED,
      ({ source, measurement, data, dataSource }) => {
        if (!isOurs(source)) return;
        const { referenceSeriesUID, referenceStudyUID, SOPInstanceUID, metadata } = measurement;
        const original = data.annotation;
        let imageId = metadata?.referencedImageId ?? original.metadata?.referencedImageId;
        let frameNumber = original.data?.frameNumber ?? 1;
        if (imageId) {
          frameNumber = getSOPInstanceAttributes(imageId).frameNumber ?? frameNumber;
        } else if (SOPInstanceUID && !original.metadata?.planeRestriction) {
          const instance = DicomMetadataStore.getInstance(
            referenceStudyUID,
            referenceSeriesUID,
            SOPInstanceUID
          );
          if (instance)
            imageId = dataSource.getImageIdsForInstance({ instance })?.[frameNumber - 1];
        }

        const record = {
          annotationUID: measurement.uid,
          collectionId: original.collectionId,
          predecessorImageId: measurement.predecessorImageId,
          highlighted: false,
          invalidated: true,
          metadata: {
            ...original.metadata,
            ...metadata,
            toolName: measurement.toolName ?? original.metadata.toolName,
            FrameOfReferenceUID:
              measurement.FrameOfReferenceUID ?? original.metadata.FrameOfReferenceUID,
            referencedImageId: imageId,
          },
          data: {
            ...original.data,
            handles: { ...original.data.handles },
            cachedStats: { ...original.data.cachedStats },
            frameNumber,
          },
        };
        if (!annotation.state.addAnnotation(record, { recordHistory: true }))
          source.remove(measurement.uid);
      }
    ),

    measurementService.subscribe(
      MEASUREMENT_REMOVED,
      ({ source, measurement: uid, fromSource }) => {
        if (fromSource || !isOurs(source)) return;
        if (removeAnnotation(uid, { recordHistory: true }))
          cornerstoneViewportService.getRenderingEngine()?.render();
      }
    ),
  ];
  return () => {
    releasePolicy();
    subscriptions.forEach(item => item.unsubscribe());
  };
};

export {
  initMeasurementService,
  connectToolsToMeasurementService,
  connectMeasurementServiceToTools,
};
