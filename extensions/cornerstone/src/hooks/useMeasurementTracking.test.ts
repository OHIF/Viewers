import { act, renderHook } from '@testing-library/react';
import { useSystem } from '@ohif/core';
import { useMeasurementTracking } from './useMeasurementTracking';

jest.mock('@ohif/core', () => ({ useSystem: jest.fn() }));
jest.mock('./useViewportDisplaySets', () => ({
  useViewportDisplaySets: () => ({ backgroundDisplaySet: { SeriesInstanceUID: 'ct' } }),
}));

const rows = [
  { uid: 'drawing', collectionId: 'default', referenceSeriesUID: 'ct' },
  { uid: 'drawing elsewhere', collectionId: 'default', referenceSeriesUID: 'pt' },
  { uid: 'loaded finding', collectionId: 'loaded', referenceSeriesUID: 'pt' },
  { uid: 'stored finding', collectionId: 'sr', referenceSeriesUID: 'pt' },
];

/** A viewport on the CT that lists `rows`. Load unlocks the report `loaded`. */
function setup(trackedSeries: string[]) {
  const unlocked = new Set<string>();
  let report: () => void;
  const measurementService = {
    EVENTS: { MEASUREMENT_UPDATED: 'updated' },
    subscribe: (_event: string, listener: () => void) => {
      report = listener;
      return { unsubscribe: () => undefined };
    },
    getViewportMeasurements: (_viewportId: string, filter) => rows.filter(filter),
  };
  const services = {
    measurementService,
    structuredReportService: {
      getUnlockedReport: (id: string) => (unlocked.has(id) ? {} : undefined),
    },
    trackedMeasurementsService: {
      EVENTS: {},
      subscribe: () => ({ unsubscribe: () => undefined }),
      isTrackingEnabled: () => trackedSeries.length > 0,
      getTrackedSeries: () => trackedSeries,
    },
  };
  (useSystem as jest.Mock).mockReturnValue({ servicesManager: { services } });
  const { result } = renderHook(() => useMeasurementTracking({ viewportId: 'vp' }));
  return {
    tracked: () => result.current.trackedMeasurementUIDs,
    load: () =>
      act(() => {
        unlocked.add('loaded');
        report();
      }),
  };
}

it('tracks the findings of a report in the viewport from the moment it is loaded', () => {
  const { load, tracked } = setup(['ct']);
  expect(tracked()).toEqual(['drawing']);
  load();
  expect(tracked()).toEqual(['drawing', 'loaded finding']);
});

it('tracks nothing on a series that is not tracked', () => {
  const { load, tracked } = setup([]);
  load();
  expect(tracked()).toEqual([]);
});
