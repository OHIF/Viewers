jest.mock('./utils/createAndDownloadTMTVReport', () => jest.fn());
jest.mock('./utils/dicomRTAnnotationExport/RTStructureSet', () => jest.fn());
jest.mock('@ohif/core', () => ({ classes: {}, utils: {} }));
jest.mock('@ohif/i18n', () => ({ t: key => key }));
jest.mock('@cornerstonejs/core', () => ({
  utilities: { getViewportDimensionGroup: () => 20 },
  cache: {
    getVolume: jest.fn(),
    getVolumeContainingImageId: (id: string) => ({ volume: { volumeId: id } }),
  },
  getEnabledElement: () => ({ viewport: mockPane }),
}));
jest.mock('@cornerstonejs/tools', () => ({
  Enums: { SegmentationRepresentations: { Labelmap: 'Labelmap' } },
  display: { forViewport: () => mockView },
  annotation: {
    selection: {
      getAnnotationsSelectedByToolName: (name: string) =>
        name === 'RectangleROIStartEndThreshold' ? ['other-phase', 'here'] : [],
    },
    state: {
      getAnnotation: annotationUID => ({
        annotationUID,
        data: {},
        metadata: {
          toolName: annotationUID === 'unrelated' ? 'Length' : 'RectangleROIStartEndThreshold',
          dimensionGroupNumber: annotationUID === 'other-phase' ? 10 : 20,
        },
      }),
      setSliceRange: jest.fn(() => true),
    },
  },
  segmentation: {
    state: { getSegmentation: () => ({ representationData: { Labelmap: { volumeId: 'mask' } } }) },
  },
  utilities: {
    captureRevision: jest.fn(() => () => true),
    segmentation: {
      computeMetabolicStats: jest.fn(async () => ({ tmtv: 0.025, tlg: 1.25 })),
      getOrCreateSegmentationVolume: () => ({ volumeId: 'active-layer' }),
      rectangleROIThresholdVolumeByRange: jest.fn(() => true),
    },
  },
}));

import { annotation, utilities } from '@cornerstonejs/tools';
import commandsModule from './commandsModule';
import download from './utils/createAndDownloadTMTVReport';

const mockPane = {
  id: 'right',
  getViewReference: () => ({ cameraFocalPoint: [1, 2, 20] }),
  render: jest.fn(),
};
const mockView = {
  drawTo: 'A',
  check: jest.fn(() => ({ allowed: true })),
  list: () => [
    ...['other-phase', 'here', 'unrelated'].map(annotationUID => ({
      collectionId: 'A',
      target: { annotationUID },
    })),
    { collectionId: 'B', target: { annotationUID: 'theirs' } },
  ],
  inspect: ({ annotationUID }) => ({ eligible: annotationUID === 'here', eye: true }),
  activeSegmentationId: 'live',
};
const selected = { segmentationId: 'live', segmentIndex: 3 };
function commands(services = {}, commandsManager = {}) {
  const matches = new Map(
    ['ctDisplaySet', 'ptDisplaySet'].map(id => [id, { displaySetInstanceUID: id }])
  );
  return commandsModule({
    servicesManager: {
      services: {
        viewportGridService: { getState: () => ({ activeViewportId: 'right' }) },
        cornerstoneViewportService: { getCornerstoneViewport: () => mockPane },
        segmentationService: {
          getActiveSegmentation: () => selected,
          getViewportDisplay: () => mockView,
        },
        displaySetService: { getDisplaySetByUID: id => ({ imageIds: [id] }) },
        hangingProtocolService: { getMatchDetails: () => ({ displaySetMatchDetails: matches }) },
        ...services,
      },
    },
    extensionManager: { getModuleEntry: () => ({ exports: { getEnabledElement: () => ({}) } }) },
    commandsManager,
  } as never).actions;
}

afterEach(() => jest.clearAllMocks());
test('thresholds only selected ROIs in the active view and requests one undo step', () => {
  const threshold = utilities.segmentation.rectangleROIThresholdVolumeByRange;
  expect(
    commands().thresholdSegmentationByRectangleROITool({
      ...selected,
      config: { strategy: 'range' },
    })
  ).toBe(true);
  expect(threshold).toHaveBeenCalledWith(
    ['here'],
    { volumeId: 'active-layer' },
    expect.any(Array),
    { ...selected, viewport: mockPane, overwrite: true, recordHistory: true }
  );
});
test('an outdated panel cannot overwrite another mask', () => {
  const result = commands().thresholdSegmentationByRectangleROITool({
    ...selected,
    segmentationId: 'old',
    config: { strategy: 'range' },
  });
  expect(result).toBe(false);
  expect(utilities.segmentation.rectangleROIThresholdVolumeByRange).not.toHaveBeenCalled();
});
test.each(['Start', 'End'])('sets the %s coordinate through the guarded data API', side => {
  commands()[`set${side}SliceForROIThresholdTool`]();
  expect(annotation.state.setSliceRange).toHaveBeenCalledWith(
    'here',
    { [side.toLowerCase()]: [1, 2, 20] },
    { viewport: mockPane }
  );
});
describe('RT structure set export', () => {
  test.each([
    [undefined, 'here'],
    ['B', 'theirs'],
  ])('uses only the requested reading (%s) in the active phase', (collectionId, annotationUID) => {
    const runCommand = jest.fn(() => true);
    expect(commands({}, { runCommand }).createTMTVRTReport({ collectionId })).toBe(true);
    expect(runCommand).toHaveBeenCalledWith('exportRTReportForAnnotations', {
      annotations: [expect.objectContaining({ annotationUID })],
    });
  });
  test('does not fall back to another reading', () => {
    const runCommand = jest.fn();
    expect(commands({}, { runCommand }).createTMTVRTReport({ collectionId: 'absent' })).toBe(false);
    expect(runCommand).not.toHaveBeenCalled();
  });
});

describe('PET labelmap creation', () => {
  function fixture(modality = 'PT') {
    const createLabelmapForDisplaySet = jest.fn(() => 'new-mask');
    const show = jest.fn();
    const viewportMatchDetails = new Map(
      ['left', 'right'].map(id => [id, { displaySetsInfo: [{ displaySetInstanceUID: id }] }])
    );
    const actions = commands({
      segmentationService: {
        createLabelmapForDisplaySet,
        getViewportDisplay: () => mockView,
        getPanelSegmentations: () => [],
      },
      uiNotificationService: { show },
      displaySetService: {
        getDisplaySetByUID: id => ({ displaySetInstanceUID: id, Modality: modality }),
      },
      hangingProtocolService: { getMatchDetails: () => ({ viewportMatchDetails }) },
    });
    return { actions, createLabelmapForDisplaySet, show };
  }
  test('uses the active PET source and collection and keeps a supplied label', async () => {
    const { actions, createLabelmapForDisplaySet } = fixture();
    expect(await actions.createNewLabelmapFromPT({ label: 'Lesions' })).toBe('new-mask');
    expect(createLabelmapForDisplaySet).toHaveBeenCalledWith(
      expect.objectContaining({ displaySetInstanceUID: 'right' }),
      expect.objectContaining({ collectionId: 'A', label: 'Lesions', labelIsGenerated: false })
    );
  });
  test('does not create outside a read-only pane', async () => {
    const { actions, createLabelmapForDisplaySet } = fixture();
    mockView.check.mockReturnValueOnce({ allowed: false });
    await actions.createNewLabelmapFromPT({ label: undefined });
    expect(createLabelmapForDisplaySet).not.toHaveBeenCalled();
  });
  test('reports a missing PET match without dereferencing it', async () => {
    const { actions, createLabelmapForDisplaySet, show } = fixture('CT');
    await actions.createNewLabelmapFromPT({ label: undefined });
    expect(show).toHaveBeenCalledWith(expect.objectContaining({ type: 'error' }));
    expect(createLabelmapForDisplaySet).not.toHaveBeenCalled();
  });
});

describe('TMTV export', () => {
  function fixture() {
    const segmentations = [{ segmentationId: 'mask', segments: { 1: {} } }];
    const getSegmentStatistics = jest
      .fn()
      .mockResolvedValue(new Map([[1, { lesionGlycolysis: { value: 1.25 } }]]));
    const setSegmentationGroupStats = jest.fn();
    const runCommand = jest.fn(() => ({ mask: {} }));
    const show = jest.fn();
    const actions = commands(
      {
        uiNotificationService: { show },
        segmentationService: {
          getSegmentStatistics,
          setSegmentationGroupStats,
          getSegmentation: () => segmentations[0],
        },
      },
      { runCommand }
    );
    return {
      execute: () => actions.exportTMTVReportCSV({ segmentations, config: {}, options: undefined }),
      getSegmentStatistics,
      setSegmentationGroupStats,
      show,
      runCommand,
    };
  }
  test('exports freshly measured values even before the panel debounce completes', async () => {
    const { execute, getSegmentStatistics, setSegmentationGroupStats, runCommand } = fixture();
    expect(await execute()).toBe(true);
    expect(utilities.segmentation.computeMetabolicStats).toHaveBeenCalledWith({
      segmentationIds: ['mask'],
      segmentIndex: 1,
      viewport: mockPane,
    });
    expect(getSegmentStatistics).toHaveBeenCalledWith('mask', 'right');
    expect(setSegmentationGroupStats).toHaveBeenCalledWith(
      ['mask'],
      { tmtv: 0.025, tlg: 1.25 },
      20
    );
    expect(runCommand).toHaveBeenCalledWith('getSegmentationCSVReport', {
      segmentations: [
        expect.objectContaining({
          segments: { 1: { cachedStats: { namedStats: { lesionGlycolysis: { value: 1.25 } } } } },
        }),
      ],
    });
    expect(download).toHaveBeenCalledTimes(1);
  });
  test.each(['changed', 'incomplete', 'error'])(
    'does not download a report when results are %s',
    async state => {
      const { execute, getSegmentStatistics, show } = fixture();
      if (state === 'changed')
        jest.mocked(utilities.captureRevision).mockReturnValueOnce(() => false);
      if (state === 'incomplete') getSegmentStatistics.mockResolvedValueOnce(new Map());
      if (state === 'error') getSegmentStatistics.mockRejectedValueOnce(new Error('Missing image'));
      expect(await execute()).toBe(false);
      expect(show).toHaveBeenCalledWith(expect.objectContaining({ type: 'error' }));
      expect(download).not.toHaveBeenCalled();
    }
  );
});
