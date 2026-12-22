import { useEffect, useState } from 'react';
import { useSystem } from '@ohif/core';
import { useViewportDisplaySets } from './useViewportDisplaySets';

type TrackingState = {
  isTracked: boolean;
  isLocked: boolean;
  trackedMeasurementUIDs: string[];
};

const UNTRACKED: TrackingState = { isTracked: false, isLocked: false, trackedMeasurementUIDs: [] };

function sameState(a: TrackingState, b: TrackingState) {
  return (
    a.isTracked === b.isTracked &&
    a.isLocked === b.isLocked &&
    a.trackedMeasurementUIDs.length === b.trackedMeasurementUIDs.length &&
    a.trackedMeasurementUIDs.every((uid, index) => uid === b.trackedMeasurementUIDs[index])
  );
}

/**
 * Whether the series a pane shows is tracked, and the tracked measurements
 * of the pane, including findings shared from another series by a loaded
 * report. The viewport has already applied collection access and scope.
 *
 * A reformat that shows no acquired image is not tracked.
 *
 * @param options.viewportId - The ID of the viewport to track
 */
export function useMeasurementTracking({ viewportId }: { viewportId: string }) {
  const { servicesManager } = useSystem();
  const {
    cornerstoneViewportService,
    trackedMeasurementsService,
    measurementService,
    segmentationService,
  } = servicesManager.services;

  const { backgroundDisplaySet } = useViewportDisplaySets(viewportId);
  const seriesInstanceUID = backgroundDisplaySet?.SeriesInstanceUID;
  const [state, setState] = useState<TrackingState>(UNTRACKED);

  useEffect(() => {
    const read = (): TrackingState => {
      const isLocked = !!trackedMeasurementsService?.isTrackingEnabled();
      const trackedSeries = trackedMeasurementsService?.getTrackedSeries() ?? [];
      if (!seriesInstanceUID || !trackedSeries.includes(seriesInstanceUID)) {
        return { ...UNTRACKED, isLocked };
      }
      const viewport = cornerstoneViewportService?.getCornerstoneViewport(viewportId) as {
        getCurrentImageId?: () => string | undefined;
      } | null;
      if (viewport?.getCurrentImageId && !viewport.getCurrentImageId()) {
        return { ...UNTRACKED, isLocked };
      }
      const trackedMeasurementUIDs = measurementService
        .getViewportMeasurements(
          viewportId,
          measurement =>
            measurement.referenceSeriesUID === seriesInstanceUID ||
            (!!measurement.collectionId &&
              segmentationService?.getWorkingCopy(measurement.collectionId)?.kind === 'annotation')
        )
        .map(measurement => measurement.uid);
      return { isTracked: true, isLocked, trackedMeasurementUIDs };
    };

    const update = () => {
      const next = read();
      setState(previous => (sameState(previous, next) ? previous : next));
    };
    update();

    const subscriptions = [
      measurementService.EVENTS.MEASUREMENT_ADDED,
      measurementService.EVENTS.RAW_MEASUREMENT_ADDED,
      measurementService.EVENTS.MEASUREMENT_UPDATED,
      measurementService.EVENTS.MEASUREMENT_REMOVED,
      measurementService.EVENTS.MEASUREMENTS_CLEARED,
    ].map(event => measurementService.subscribe(event, update));

    if (trackedMeasurementsService) {
      const { EVENTS } = trackedMeasurementsService;
      for (const event of [
        EVENTS.TRACKING_ENABLED,
        EVENTS.TRACKING_DISABLED,
        EVENTS.TRACKED_SERIES_CHANGED,
        EVENTS.SERIES_ADDED,
        EVENTS.SERIES_REMOVED,
      ]) {
        subscriptions.push(trackedMeasurementsService.subscribe(event, update));
      }
    }

    if (cornerstoneViewportService) {
      subscriptions.push(
        cornerstoneViewportService.subscribe(
          cornerstoneViewportService.EVENTS.VIEWPORT_DATA_CHANGED,
          ({ viewportId: changed }) => {
            if (changed === viewportId) {
              update();
            }
          }
        )
      );
    }

    return () => {
      subscriptions.forEach(subscription => subscription.unsubscribe());
    };
  }, [
    viewportId,
    seriesInstanceUID,
    cornerstoneViewportService,
    trackedMeasurementsService,
    segmentationService,
    measurementService,
  ]);

  return {
    isTracked: state.isTracked,
    isLocked: state.isLocked,
    seriesInstanceUID,
    trackedMeasurementUIDs: state.trackedMeasurementUIDs,
  };
}

export default useMeasurementTracking;
