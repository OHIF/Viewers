import React, { useState, useEffect } from 'react';

import { OHIFCornerstoneViewport } from '@ohif/extension-cornerstone';

import { display } from '@cornerstonejs/tools';
import { useTrackedMeasurements } from './../getContextModule';
import type { Types } from '@cornerstonejs/core';
import { useSystem } from '@ohif/core';

function TrackedCornerstoneViewport(
  props: withAppTypes<{ viewportId: string; displaySets: AppTypes.DisplaySet[] }>
) {
  const { servicesManager } = useSystem();
  const { displaySets, viewportId } = props as {
    displaySets: AppTypes.DisplaySet[];
    viewportId: string;
    servicesManager: AppTypes.Services;
  };

  const { measurementService, cornerstoneViewportService, viewportGridService } =
    servicesManager.services;

  const [trackedMeasurements, sendTrackedMeasurementsEvent] = useTrackedMeasurements();
  const [viewport, setViewport] = useState<Types.IViewport>();
  const source = displaySets[0]?.SeriesInstanceUID;
  const isTracked = trackedMeasurements.context.trackedSeries.includes(source);

  useEffect(() => {
    if (!viewport || viewport.isDestroyed) return;

    const view = display.forViewport(viewport);
    const overrides = [
      { target: { toolName: '*' }, style: { lineDash: isTracked ? '' : '4,4' } },
      { target: { toolName: 'ReferenceLines' }, style: { lineDash: '4,4' } },
    ];
    const previous = view.snapshot().overrides;
    view.update({ overrides });

    return () => {
      if (
        viewport.isDestroyed ||
        cornerstoneViewportService.getCornerstoneViewport(viewportId) !== viewport
      )
        return;
      const restore = overrides.map(({ target }) => ({
        target,
        style:
          previous?.find(
            item =>
              'toolName' in item.target &&
              !item.target.toolGroupId &&
              item.target.toolName === target.toolName
          )?.style ?? null,
      }));
      view.update({
        overrides: [...overrides.map(({ target }) => ({ target, style: null })), ...restore],
      });
    };
  }, [cornerstoneViewportService, viewportId, viewport, isTracked]);

  /**
   * The effect for listening to measurement service measurement added events
   * and in turn firing an event to update the measurement tracking state machine.
   * The TrackedCornerstoneViewport is the best place for this because when
   * a measurement is added, at least one TrackedCornerstoneViewport will be in
   * the DOM and thus can react to the events fired.
   */
  useEffect(() => {
    const added = measurementService.EVENTS.MEASUREMENT_ADDED;
    const addedRaw = measurementService.EVENTS.RAW_MEASUREMENT_ADDED;
    const subscriptions = [];

    [added, addedRaw].forEach(evt => {
      subscriptions.push(
        measurementService.subscribe(evt, ({ source, measurement }) => {
          const { activeViewportId } = viewportGridService.getState();

          // Each TrackedCornerstoneViewport receives the MeasurementService's events.
          // Only send the tracked measurements event for the active viewport to avoid
          // sending it more than once.
          if (viewportId === activeViewportId) {
            const {
              referenceStudyUID: StudyInstanceUID,
              referenceSeriesUID: SeriesInstanceUID,
              uid: measurementId,
              toolName,
            } = measurement;

            sendTrackedMeasurementsEvent('SET_DIRTY', { SeriesInstanceUID });
            sendTrackedMeasurementsEvent('TRACK_SERIES', {
              viewportId,
              StudyInstanceUID,
              SeriesInstanceUID,
              measurementId,
              toolName,
            });
          }
        }).unsubscribe
      );
    });

    return () => {
      subscriptions.forEach(unsub => {
        unsub();
      });
    };
  }, [measurementService, sendTrackedMeasurementsEvent, viewportId, viewportGridService]);

  return (
    <div className="relative flex h-full w-full flex-row overflow-hidden">
      <OHIFCornerstoneViewport
        {...props}
        onElementEnabled={evt => {
          props.onElementEnabled?.(evt);
          setViewport(cornerstoneViewportService.getCornerstoneViewport(viewportId));
        }}
        onElementDisabled={() => setViewport(undefined)}
      />
    </div>
  );
}

export default TrackedCornerstoneViewport;
