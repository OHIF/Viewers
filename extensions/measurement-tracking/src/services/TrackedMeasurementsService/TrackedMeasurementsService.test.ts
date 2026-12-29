import { TrackedMeasurementsService } from './TrackedMeasurementsService';

jest.mock('@ohif/core', () =>
  jest.requireActual('../../../../../platform/core/src/services/_shared/pubSubServiceInterface')
);

const drawing = {
  toolName: 'Length',
  collectionId: 'default',
  isDirty: true,
  isReadOnly: false,
  referenceStudyUID: 'study',
  referenceSeriesUID: 'ct',
};

/** The service in a mode with these panels, tracking the CT, with one measurement in the viewer. */
function setup(change = {}, panels = ['@ohif/extension-measurement-tracking.panelModule.x']) {
  const service = TrackedMeasurementsService.REGISTRATION.create({
    servicesManager: {
      services: {
        measurementService: {
          getMeasurements: filter => [{ ...drawing, ...change }].filter(filter),
        },
        panelService: {
          PanelPosition: { Left: 'left', Right: 'right' },
          getPanels: position => (position === 'right' ? panels.map(id => ({ id })) : []),
        },
      },
    },
  } as never);
  service.updateTrackedDrawings({ trackedStudy: 'study', trackedSeries: ['ct'] });
  return service;
}

it.each([
  [true, 'a tracked drawing', {}],
  [false, 'a drawing that a report stored', { isDirty: false }],
  [false, 'a drawing on a series that is not tracked', { referenceSeriesUID: 'mr' }],
  [false, 'a drawing in another study', { referenceStudyUID: 'prior' }],
  [false, 'a finding of a loaded report', { collectionId: 'sr' }],
  [false, 'a finding of a report that is not loaded', { collectionId: 'sr', isReadOnly: true }],
  [false, 'an ultrasound line, which no report stores', { toolName: 'UltrasoundPleuraBLineTool' }],
  [false, 'a line that calibrates the image', { toolName: 'CalibrationLine' }],
])('answers %s for %s', (expected, _name, change) => {
  expect(setup(change).hasUnsavedChanges()).toBe(expected);
});

it('stays silent in a mode without the tracking panels', () => {
  const panels = ['@ohif/extension-tmtv.panelModule.petSUV'];
  expect(setup({}, panels).hasUnsavedChanges()).toBe(false);
});

it('forgets the drawings when nothing is tracked and when the mode ends', () => {
  const service = setup();
  service.updateTrackedDrawings({ trackedStudy: '', trackedSeries: [] });
  expect(service.hasUnsavedChanges()).toBe(false);
  service.updateTrackedDrawings({ trackedStudy: 'study', trackedSeries: ['ct'] });
  expect(service.hasUnsavedChanges()).toBe(true);
  service.updateTrackedSeries(['ct']);
  service.onModeExit();
  expect(service.getTrackedSeries()).toEqual([]);
  expect(service.hasUnsavedChanges()).toBe(false);
});
