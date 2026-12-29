import { useState, useEffect } from 'react';
import debounce from 'lodash.debounce';
import { useSystem } from '@ohif/core';
import type { Types } from '@ohif/core';
import i18n from '@ohif/i18n';

type Measurement = Types.Measurement;
type MeasurementFilter = Types.MeasurementFilter;

/**
 * A measurement as a panel row shows it: the label falls back to the finding
 * or the first finding site, which then join the details.
 */
export function mapMeasurementToDisplay(measurement: Measurement): Measurement {
  const { findingSites, finding, label: baseLabel, displayText: baseDisplayText } = measurement;

  const firstSite = findingSites?.[0];
  const label = baseLabel || finding?.text || firstSite?.text || i18n.t('MeasurementTable:empty');

  const primary = [...(baseDisplayText?.primary ?? [])];
  for (const site of findingSites ?? []) {
    if (site?.text && site.text !== label) {
      primary.push(site.text);
    }
  }
  if (finding?.text && finding.text !== label) {
    primary.push(finding.text);
  }

  return {
    ...measurement,
    displayText: { primary, secondary: baseDisplayText?.secondary ?? [] },
    label,
  };
}

/**
 * The measurements of the viewer as panel rows, read again when the
 * measurement service reports a change.
 *
 * Without `viewportId` the rows are the stored measurements, every collection
 * and hidden ones included: what a study panel and an export list. With it,
 * the rows of that pane: what its collections and scope admit, each with
 * `viewport` (eye, visible, wouldDraw).
 *
 * @param options.measurementFilter - keeps the measurements it returns true for
 * @param options.viewportId - lists the measurements of this pane
 */
export function useMeasurements({
  measurementFilter,
  viewportId,
}: { measurementFilter?: MeasurementFilter; viewportId?: string } = {}) {
  const { servicesManager } = useSystem();
  const { measurementService, displaySetService, cornerstoneViewportService } =
    servicesManager.services;
  const [displayMeasurements, setDisplayMeasurements] = useState<Measurement[]>([]);

  useEffect(() => {
    const updateDisplayMeasurements = () => {
      const measurements = viewportId
        ? measurementService.getViewportMeasurements(viewportId, measurementFilter)
        : measurementService.getMeasurements(measurementFilter);
      const mappedMeasurements = measurements.map(mapMeasurementToDisplay);
      setDisplayMeasurements(prevMeasurements =>
        JSON.stringify(prevMeasurements) !== JSON.stringify(mappedMeasurements)
          ? mappedMeasurements
          : prevMeasurements
      );
    };

    const debouncedUpdate = debounce(updateDisplayMeasurements, 100);

    updateDisplayMeasurements();

    const subscriptions = [
      measurementService.EVENTS.MEASUREMENT_ADDED,
      measurementService.EVENTS.RAW_MEASUREMENT_ADDED,
      measurementService.EVENTS.MEASUREMENT_UPDATED,
      measurementService.EVENTS.MEASUREMENT_REMOVED,
      measurementService.EVENTS.MEASUREMENTS_CLEARED,
    ].map(evt => measurementService.subscribe(evt, debouncedUpdate));

    // A display set that arrives later can show a measurement that no
    // mapping could read before.
    subscriptions.push(
      displaySetService.subscribe(displaySetService.EVENTS.DISPLAY_SETS_ADDED, debouncedUpdate)
    );

    if (viewportId && cornerstoneViewportService) {
      subscriptions.push(
        cornerstoneViewportService.subscribe(
          cornerstoneViewportService.EVENTS.VIEWPORT_DATA_CHANGED,
          ({ viewportId: changed }) => {
            if (changed === viewportId) {
              debouncedUpdate();
            }
          }
        )
      );
    }

    return () => {
      subscriptions.forEach(({ unsubscribe }) => unsubscribe());
      debouncedUpdate.cancel();
    };
  }, [
    measurementService,
    measurementFilter,
    displaySetService,
    cornerstoneViewportService,
    viewportId,
  ]);

  return displayMeasurements;
}
