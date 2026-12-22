import { createElement } from 'react';
import { act, render } from '@testing-library/react';
import { useViewportGrid } from '@ohif/ui-next';
import { TrackedMeasurementsContextProvider } from './TrackedMeasurementsContext';
import promptBeginTracking from './promptBeginTracking';

let mockMode: string;
jest.mock('@state', () => ({ useAppConfig: () => [{ measurementTrackingMode: mockMode }] }), {
  virtual: true,
});
jest.mock('@ohif/ui-next', () => ({ useViewportGrid: jest.fn() }));
jest.mock('./trackingStyles', () => ({ applyTrackingStyles: jest.fn() }));

/** The provider and its state machine around one pane that shows the CT. */
function openViewer(mode: string) {
  mockMode = mode;
  let draw: (event: unknown) => void;
  const trackedMeasurementsService = {
    updateTrackedSeries: jest.fn(),
    updateTrackedDrawings: jest.fn(),
  };
  const services = {
    trackedMeasurementsService,
    measurementService: {
      EVENTS: { MEASUREMENT_ADDED: 'added' },
      subscribe: (_event, listener) => {
        draw = listener;
        return { unsubscribe: () => undefined };
      },
    },
    customizationService: {
      getCustomization: id =>
        id === 'measurement.promptBeginTracking' ? promptBeginTracking : undefined,
    },
    displaySetService: { getDisplaySetByUID: id => ({ SeriesInstanceUID: id }) },
    segmentationService: {
      getWorkingCopy: () => ({
        kind: 'annotation',
        collectionId: 'copy',
        provenance: { StudyInstanceUID: 'study', SeriesInstanceUID: 'sr', SOPInstanceUID: 'sop' },
      }),
    },
  };
  const grid = { getActiveViewportId: () => 'pane', getCollectionShares: () => [] };
  const viewer = createElement(() =>
    TrackedMeasurementsContextProvider(
      {
        servicesManager: { services: { ...services, viewportGridService: grid } },
        extensionManager: { appConfig: { measurementTrackingMode: mode } },
        commandsManager: { registerCommand: jest.fn() },
      } as never,
      { children: null }
    )
  );
  const showPane = (assignment: object) =>
    (useViewportGrid as jest.Mock).mockReturnValue([
      { activeViewportId: 'pane', viewports: new Map([['pane', { assignment }]]) },
      grid,
    ]);
  showPane({ source: 'ct' });
  const view = render(viewer);
  return {
    draw: () =>
      act(async () =>
        draw({
          measurement: {
            uid: 'length',
            collectionId: 'default',
            referenceStudyUID: 'study',
            referenceSeriesUID: 'ct',
          },
        })
      ),
    /** The pane goes to a report on the PET and edits its copy. */
    loadReport: () => {
      showPane({ source: 'pet', display: { drawTo: 'copy', collections: { copy: 'edit' } } });
      view.rerender(createElement(viewer.type));
    },
    series: () => trackedMeasurementsService.updateTrackedSeries.mock.lastCall[0],
    drawings: () => trackedMeasurementsService.updateTrackedDrawings.mock.lastCall[0],
  };
}

it('keeps protecting the drawings of the user while a pane edits a report on another series', async () => {
  const viewer = openViewer('simplified');
  await viewer.draw();
  const drawings = { trackedStudy: 'study', trackedSeries: ['ct'] };
  expect(viewer.drawings()).toEqual(drawings);

  viewer.loadReport();
  expect(viewer.series()).toEqual(['pet']);
  expect(viewer.drawings()).toEqual(drawings);
});

it('protects no drawing while tracking is off', async () => {
  const viewer = openViewer('none');
  await viewer.draw();
  expect(viewer.drawings()).toEqual({ trackedStudy: '', trackedSeries: [] });
});
