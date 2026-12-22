import React, { useContext, useEffect, useState } from 'react';
import { Machine } from 'xstate';
import { useMachine } from '@xstate/react';
import { useViewportGrid } from '@ohif/ui-next';
import { machineConfiguration, defaultOptions, RESPONSE } from './measurementTrackingMachine';
import { measurementTrackingMode } from './promptBeginTracking';
import { useAppConfig } from '@state';
import {
  promptBeginTrackingWrapper,
  promptTrackNewSeriesWrapper,
  promptTrackNewStudyWrapper,
  promptLabelAnnotationWrapper,
  promptSaveReportWrapper,
} from './promptWrapperFunctions';
import {
  isDrawing,
  getReportTarget,
  trackedEditableFilter,
  withLoadedReportSeries,
} from './structuredReports';
import { applyTrackingStyle, applyTrackingStyles, isPaneTracked } from './trackingStyles';

function useTrackingMachine(machineOptions: typeof defaultOptions) {
  const [machine] = useState(() => Machine(machineConfiguration, machineOptions));
  const [state, send] = useMachine(machine);
  return [state, send] as const;
}

const TrackedMeasurementsContext =
  React.createContext<ReturnType<typeof useTrackingMachine>>(undefined);
TrackedMeasurementsContext.displayName = 'TrackedMeasurementsContext';
const useTrackedMeasurements = () => useContext(TrackedMeasurementsContext);

/**
 * The measurement tracking of a mode. It needs no viewport of its own: it
 * follows the measurements that users draw, styles every pane by whether it
 * shows a tracked series. A report is edited in its own collection and can
 * be opened alongside unrelated tracked drawings.
 */
function TrackedMeasurementsContextProvider(
  { servicesManager, commandsManager, extensionManager }: withAppTypes, // Bound by consumer
  { children } // Component props
) {
  const [appConfig] = useAppConfig();

  const [viewportGrid, viewportGridService] = useViewportGrid();
  const { activeViewportId, viewports } = viewportGrid;
  const {
    measurementService,
    customizationService,
    trackedMeasurementsService,
    cornerstoneViewportService,
  } = servicesManager.services as AppTypes.Services;

  const machineOptions = Object.assign({}, defaultOptions);
  machineOptions.actions = Object.assign({}, machineOptions.actions, {
    showStructuredReportDisplaySetInActiveViewport: (ctx, evt) => {
      const uids = evt.data?.createdDisplaySetInstanceUIDs;
      if (uids?.length > 0) {
        openInViewport(evt.data.viewportId, uids[0]);
      }
    },
    discardPreviouslyTrackedMeasurements: (ctx, evt) => {
      const measurements = measurementService.getMeasurements(
        measurement =>
          isDrawing(measurement) && ctx.prevTrackedSeries.includes(measurement.referenceSeriesUID)
      );
      measurementService.removeMany(measurements.map(measurement => measurement.uid));
    },
    clearSavedMeasurements: (_ctx, evt) => {
      const saved = new Set(evt.data.savedMeasurementUIDs);
      measurementService.clearMeasurements(row => isDrawing(row) && saved.has(row.uid));
      measurementService.setIsMeasurementDeletedIndividually(false);
    },
    clearAllMeasurements: (ctx, evt) => {
      const trackingContext = evt.trackedStudy
        ? { StudyInstanceUID: evt.trackedStudy, SeriesInstanceUIDs: [...(evt.trackedSeries || [])] }
        : undefined;
      // A report open for review is read-only: it stays.
      measurementService.clearMeasurements(
        trackingContext ? trackedEditableFilter(evt) : isDrawing,
        trackingContext ? { trackingContext } : undefined
      );
      measurementService.setIsMeasurementDeletedIndividually(false);
    },
    updatedViewports: (ctx, evt) => {
      const { displaySetInstanceUID, viewportId } = evt.data ?? evt;
      openInViewport(viewportId, displaySetInstanceUID);
    },
  });
  machineOptions.services = Object.assign({}, machineOptions.services, {
    promptBeginTracking: promptBeginTrackingWrapper.bind(null, {
      servicesManager,
      extensionManager,
      appConfig,
    }),
    promptTrackNewSeries: promptTrackNewSeriesWrapper.bind(null, {
      servicesManager,
      extensionManager,
      appConfig,
    }),
    promptTrackNewStudy: promptTrackNewStudyWrapper.bind(null, {
      servicesManager,
      extensionManager,
      appConfig,
    }),
    promptSaveReport: promptSaveReportWrapper.bind(null, {
      servicesManager,
      commandsManager,
      extensionManager,
      appConfig,
    }),
    promptLabelAnnotation: promptLabelAnnotationWrapper.bind(null, {
      servicesManager,
      extensionManager,
      commandsManager,
    }),
  });
  machineOptions.guards = Object.assign({}, machineOptions.guards, {
    isLabelOnMeasure: (ctx, evt, condMeta) => {
      const labelConfig = customizationService.getCustomization('measurementLabels');
      return labelConfig?.labelOnMeasure;
    },
    isLabelOnMeasureAndShouldKillMachine: (ctx, evt, condMeta) => {
      const labelConfig = customizationService.getCustomization('measurementLabels');
      return evt.data && evt.data.userResponse === RESPONSE.NO_NEVER && labelConfig?.labelOnMeasure;
    },
    simplifiedAndLoadSR: (ctx, evt, condMeta) => {
      return (
        appConfig?.measurementTrackingMode === measurementTrackingMode.SIMPLIFIED &&
        evt.data?.userResponse === RESPONSE.CREATE_REPORT &&
        evt.data.savedMeasurementUIDs?.length > 0 &&
        evt.data.isBackupSave === false
      );
    },
  });

  /** Opens a display set in a pane; a report opens on the images it measures. */
  function openInViewport(viewportId: string, displaySetInstanceUID: string) {
    if (!viewportId || !displaySetInstanceUID) {
      return;
    }
    viewportGridService
      .open(viewportId, displaySetInstanceUID)
      .catch(error => console.warn(`Tracking: ${displaySetInstanceUID} did not open`, error));
  }

  const [trackedMeasurements, sendTrackedMeasurementsEvent] = useTrackingMachine(machineOptions);
  const assignment = viewports.get(activeViewportId)?.assignment;
  const report = getReportTarget(servicesManager, assignment);
  const trackedSeries = withLoadedReportSeries(
    servicesManager.services,
    viewports,
    report?.series ?? trackedMeasurements?.context?.trackedSeries
  );

  // Update TrackedMeasurementsService when trackedSeries changes in context
  useEffect(() => {
    if (trackedSeries && trackedMeasurementsService) {
      trackedMeasurementsService.updateTrackedSeries(trackedSeries);
    }
  }, [trackedSeries, trackedMeasurementsService]);

  // A loaded report can replace the series above. The drawings that the user
  // tracks stay the same, and leaving the viewer would lose them.
  const { trackedStudy, trackedSeries: drawnSeries } = trackedMeasurements.context;
  useEffect(() => {
    trackedMeasurementsService?.updateTrackedDrawings({ trackedStudy, trackedSeries: drawnSeries });
  }, [trackedStudy, drawnSeries, trackedMeasurementsService]);

  useEffect(() => {
    // Update the state machine with the active viewport ID
    sendTrackedMeasurementsEvent('UPDATE_ACTIVE_VIEWPORT_ID', {
      activeViewportId,
    });
  }, [activeViewportId, sendTrackedMeasurementsEvent]);

  // A measurement that a user finished drawing asks to be tracked. Imports (a
  // report that loads, a copy, a restore) are not drawings.
  useEffect(() => {
    const { unsubscribe } = measurementService.subscribe(
      measurementService.EVENTS.MEASUREMENT_ADDED,
      ({ measurement }) => {
        if (!isDrawing(measurement)) {
          return;
        }
        const {
          referenceStudyUID: StudyInstanceUID,
          referenceSeriesUID: SeriesInstanceUID,
          uid: measurementId,
          toolName,
        } = measurement;
        const viewportId = viewportGridService.getActiveViewportId();
        sendTrackedMeasurementsEvent('SET_DIRTY', { SeriesInstanceUID });
        sendTrackedMeasurementsEvent('TRACK_SERIES', {
          viewportId,
          StudyInstanceUID,
          SeriesInstanceUID,
          measurementId,
          toolName,
        });
      }
    );
    return unsubscribe;
  }, [measurementService, sendTrackedMeasurementsEvent, viewportGridService]);

  // Each pane draws its measurements solid when it shows a tracked series.
  useEffect(() => {
    const series = trackedSeries ?? [];
    applyTrackingStyles(servicesManager, series);
    if (!cornerstoneViewportService) {
      return;
    }
    const { unsubscribe } = cornerstoneViewportService.subscribe(
      cornerstoneViewportService.EVENTS.VIEWPORT_DATA_CHANGED,
      ({ viewportId, viewport }) => {
        if (viewport) {
          applyTrackingStyle(viewport, isPaneTracked(servicesManager, viewportId, series));
        }
      }
    );
    return unsubscribe;
  }, [trackedSeries, servicesManager, cornerstoneViewportService]);

  useEffect(() => {
    // These commands are bound to the context's sendTrackedMeasurementsEvent, so they have
    // to be registered from inside this (React) component. Re-registration on each
    // render is safe — registerCommand overwrites by key.
    commandsManager.registerCommand('DEFAULT', 'restoreTrackedSeries', {
      commandFn: ({ StudyInstanceUID, SeriesInstanceUIDs }) =>
        sendTrackedMeasurementsEvent('SET_TRACKED_SERIES', {
          StudyInstanceUID,
          SeriesInstanceUIDs,
        }),
    });
    commandsManager.registerCommand('DEFAULT', 'clearTrackedSeries', {
      commandFn: () => sendTrackedMeasurementsEvent('CLEAR_TRACKING_CONTEXT'),
    });
  }, [commandsManager, sendTrackedMeasurementsEvent]);

  return (
    <TrackedMeasurementsContext.Provider
      value={[trackedMeasurements, sendTrackedMeasurementsEvent]}
    >
      {children}
    </TrackedMeasurementsContext.Provider>
  );
}

export { TrackedMeasurementsContext, TrackedMeasurementsContextProvider, useTrackedMeasurements };
