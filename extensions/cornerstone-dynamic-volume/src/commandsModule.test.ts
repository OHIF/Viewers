const mockComputed = {
  displaySetInstanceUID: 'computed',
  Modality: 'PT',
  referencedDisplaySetInstanceUID: 'pt4d',
};
const mockVolumes: Record<string, Record<string, unknown>> = {};

jest.mock('./utils/computedImages', () => ({
  getComputedDisplaySet: jest.fn(
    (_displaySetService: unknown, dynamicDisplaySetInstanceUID: string) =>
      dynamicDisplaySetInstanceUID === 'pt4d' ? mockComputed : undefined
  ),
}));
jest.mock('./utils/segmentationsChart', () => ({
  showSegmentationsChart: jest.fn(async () => undefined),
}));
// The volumes of these tests hold no images; timeReportCsv.test.ts reads the
// images of a Cornerstone volume. A group of these that has loaded can be read.
jest.mock('./utils/dynamicVolume', () => ({
  ...jest.requireActual('./utils/dynamicVolume'),
  getDynamicVolume: (displaySet?: { displaySetInstanceUID: string }) =>
    displaySet && mockVolumes[displaySet.displaySetInstanceUID],
  describeMissingGroups: (volume: {
    numDimensionGroups: number;
    isDimensionGroupLoaded: (group: number) => boolean;
  }) =>
    Array.from({ length: volume.numDimensionGroups }, (_, index) => index + 1).every(group =>
      volume.isDimensionGroupLoaded(group)
    )
      ? undefined
      : 'The 4D series has not finished loading',
}));
jest.mock('@ohif/core', () => ({
  utils: { downloadCsv: jest.fn(), csvRow: jest.requireActual('@ohif/core/src/utils/csv').csvRow },
}));
/**
 * What reading a segmentation in its 4D series gives, by segmentation: by
 * default its one segment, of two voxels, with the values of the volume.
 * timeReportCsv.test.ts reads Cornerstone's labelmaps.
 */
const mockReads: Record<string, unknown> = {};
jest.mock('./utils/timeData', () => ({
  ...jest.requireActual('./utils/timeData'),
  readSegmentationInTime: jest.fn(
    (
      segmentation: { segmentationId: string; label: string },
      volume: { values: number[][] },
      { label }: { label?: string } = {}
    ) =>
      mockReads[segmentation.segmentationId] ?? {
        segments: [
          {
            segmentationId: segmentation.segmentationId,
            segmentIndex: 1,
            label: label || segmentation.label,
            ijk: [
              [1, 2, 3],
              [4, 5, 6],
            ],
            values: volume.values,
          },
        ],
      }
  ),
  getDimensionGroupTimes: (volume: { times?: unknown }) => volume.times,
}));

import { utils } from '@ohif/core';
import { parseCsv } from './__tests__/parseCsv';
import commandsModule from './commandsModule';
import { getComputedDisplaySet } from './utils/computedImages';
import { showSegmentationsChart } from './utils/segmentationsChart';
import { readSegmentationInTime } from './utils/timeData';

const displaySets = {
  ct: { displaySetInstanceUID: 'ct', Modality: 'CT' },
  pt4d: {
    displaySetInstanceUID: 'pt4d',
    Modality: 'PT',
    isDynamicVolume: true,
    instances: [{ PatientID: 'M1', StudyInstanceUID: 'study', SeriesInstanceUID: 'pt' }],
  },
  dwi: {
    displaySetInstanceUID: 'dwi',
    Modality: 'MR',
    isDynamicVolume: true,
    instances: [{ PatientID: 'M1', StudyInstanceUID: 'study', SeriesInstanceUID: 'dwi' }],
  },
  computed: mockComputed,
};

function setup({ activeViewportId = 'ptAxial', openStatus = 'opened' } = {}) {
  const panes = new Map([
    [
      'fusionAxial',
      {
        viewportId: 'fusionAxial',
        content: { viewportId: 'fusionAxial', source: 'ct', layers: [{ displaySetId: 'pt4d' }] },
      },
    ],
    ['ptAxial', { viewportId: 'ptAxial', content: { viewportId: 'ptAxial', source: 'pt4d' } }],
    ['ctAxial', { viewportId: 'ctAxial', content: { viewportId: 'ctAxial', source: 'ct' } }],
  ]);
  const shown = { fusionAxial: ['ct', 'pt4d'], ptAxial: ['pt4d'], ctAxial: ['ct'] };
  const segmentations = {
    liver: { segmentationId: 'liver', label: 'Liver', source: { displaySetId: 'pt4d' } },
    lesion: { segmentationId: 'lesion', label: 'Lesion', source: { displaySetId: 'computed' } },
    brain: { segmentationId: 'brain', label: 'Brain', source: { displaySetId: 'dwi' } },
    bone: { segmentationId: 'bone', label: 'Bone', source: { displaySetId: 'ct' } },
  };
  const services = {
    displaySetService: {
      getActiveDisplaySets: () => [displaySets.ct, displaySets.pt4d],
      getDisplaySetByUID: (uid: string) => displaySets[uid],
    },
    viewportGridService: {
      getState: () => ({ viewports: panes, activeViewportId }),
      getActiveViewportId: jest.fn(() => activeViewportId),
      open: jest.fn(async () =>
        openStatus === 'opened'
          ? { status: 'opened', assignments: [] }
          : { status: 'rejected', code: 'MISMATCH', reason: 'Not a PT' }
      ),
    },
    cornerstoneViewportService: {
      getViewportDisplaySets: jest.fn((viewportId: string) =>
        shown[viewportId].map(id => displaySets[id])
      ),
      reloadDisplaySet: jest.fn(async () => []),
    },
    segmentationService: {
      getSegmentation: (id: string) => segmentations[id],
    },
    uiNotificationService: { show: jest.fn() },
  };
  const commandsManager = { run: jest.fn() };
  const servicesManager = { services };
  const { actions } = commandsModule({ servicesManager, commandsManager } as never);
  return { actions, services, commandsManager, servicesManager };
}

beforeEach(() => {
  jest.clearAllMocks();
  Object.keys(mockReads).forEach(id => delete mockReads[id]);
  mockVolumes.pt4d = {
    numDimensionGroups: 3,
    isDimensionGroupLoaded: () => true,
    values: [
      [1, 2, 3],
      [3, 4, 5],
    ],
    // The PET records the time of each dimension group; the DWI does not.
    times: { name: 'Frame Reference Time', unit: 'ms', values: [1000, 120000, 3600000] },
  };
  mockVolumes.dwi = {
    numDimensionGroups: 2,
    isDimensionGroupLoaded: () => true,
    values: [
      [10, 20],
      [30, 40],
    ],
  };
});

describe('the 4D commands', () => {
  it('find the 4D series by the dimension groups its handler found', () => {
    const { actions } = setup();
    expect(actions.getDynamic4DDisplaySet()).toBe(displaySets.pt4d);
  });

  it('open the computed image in the active pane that shows its 4D series', async () => {
    const { actions, services } = setup();
    await actions.swapDynamicWithComputedDisplaySet({ displaySet: mockComputed as never });
    expect(services.viewportGridService.open).toHaveBeenCalledTimes(1);
    expect(services.viewportGridService.open).toHaveBeenCalledWith('ptAxial', 'computed');
    // The panes that show it already draw the values written in place.
    expect(services.cornerstoneViewportService.reloadDisplaySet).not.toHaveBeenCalled();
  });

  it('leave the panes that already show the computed image to the catalog, which the computation told: no second mount', async () => {
    const { actions, services } = setup();
    // An older caller still says that the volume was made anew.
    await actions.swapDynamicWithComputedDisplaySet({
      displaySet: mockComputed,
      volumeRemade: true,
    } as never);
    expect(services.cornerstoneViewportService.reloadDisplaySet).not.toHaveBeenCalled();
    expect(services.viewportGridService.open).toHaveBeenCalledTimes(1);
    expect(services.viewportGridService.open).toHaveBeenCalledWith('ptAxial', 'computed');
  });

  it('open nothing for a display set that is not computed from a 4D series', async () => {
    const { actions, services } = setup();
    expect(
      actions.swapDynamicWithComputedDisplaySet({ displaySet: displaySets.ct as never })
    ).toBeUndefined();
    expect(services.viewportGridService.open).not.toHaveBeenCalled();
  });

  it('open the computed image in the first pane that shows its 4D series, a fusion layer included', async () => {
    const { actions, services } = setup({ activeViewportId: 'ctAxial' });
    await actions.swapDynamicWithComputedDisplaySet({ displaySet: mockComputed as never });
    expect(services.viewportGridService.open).toHaveBeenCalledWith('fusionAxial', 'computed');
  });

  it('open the 4D series again where the computed image shows', async () => {
    const { actions, services } = setup();
    const ptAxial = services.viewportGridService.getState().viewports.get('ptAxial');
    ptAxial.content = { viewportId: 'ptAxial', source: 'computed' };
    await actions.swapComputedWithDynamicDisplaySet();
    expect(services.viewportGridService.open).toHaveBeenCalledWith('ptAxial', 'pt4d');
    // The computed image of the 4D series in the catalog of this viewer.
    expect(getComputedDisplaySet).toHaveBeenCalledWith(services.displaySetService, 'pt4d');
  });

  it('does not repeat the rejection already reported by the grid', async () => {
    const { actions, services } = setup({ openStatus: 'rejected' });
    await actions.swapDynamicWithComputedDisplaySet({ displaySet: mockComputed as never });
    expect(services.viewportGridService.open).toHaveBeenCalledTimes(1);
    expect(services.uiNotificationService.show).not.toHaveBeenCalled();
  });

  it('show the chart of the segmentations in the pane asked for', async () => {
    const { actions, servicesManager } = setup();
    await actions.showSegmentationsChart({ viewportId: 'seriesChart' });
    expect(showSegmentationsChart).toHaveBeenCalledWith({
      servicesManager,
      viewportId: 'seriesChart',
    });
  });

  it('create a labelmap of every dimension group over what the active pane shows', async () => {
    const { actions, services, commandsManager } = setup();
    await actions.createNewLabelMapForDynamicVolume({ label: 'Liver' });
    expect(commandsManager.run).toHaveBeenLastCalledWith('createLabelmapForViewport', {
      viewportId: 'ptAxial',
      options: {
        displaySetInstanceUID: 'pt4d',
        label: 'Liver',
        dimensionGroupScope: 'all',
      },
    });

    services.cornerstoneViewportService.getViewportDisplaySets.mockReturnValueOnce([mockComputed]);
    await actions.createNewLabelMapForDynamicVolume();
    expect(commandsManager.run).toHaveBeenLastCalledWith(
      'createLabelmapForViewport',
      expect.objectContaining({
        options: expect.objectContaining({ displaySetInstanceUID: 'computed' }),
      })
    );
  });
});

describe('the CSV of the 4D series in the segmentations', () => {
  const csvText = () => (utils.downloadCsv as jest.Mock).mock.calls[0][0] as string;
  const rowsOf = () => parseCsv(csvText());
  const rowOf = (first: string, second: string) =>
    rowsOf().find(row => row[0] === first && row[1] === second);
  const notified = (services: { uiNotificationService: { show: jest.Mock } }) =>
    services.uiNotificationService.show.mock.calls.map(([{ type, message }]) => [type, message]);

  it('samples each segmentation in the 4D series it was drawn over, and names the ones it leaves out', () => {
    const { actions, services } = setup();
    actions.exportTimeReportCSV({
      segmentations: [
        { segmentationId: 'liver', label: 'Liver' },
        { segmentationId: 'lesion', label: 'Lesion' },
        { segmentationId: 'brain', label: 'Brain' },
        { segmentationId: 'bone', label: 'Bone' },
      ],
      summaryStats: true,
      options: { filename: 'ROIStats.csv' },
    });

    expect(utils.downloadCsv).toHaveBeenCalledWith(expect.any(String), {
      filename: 'ROIStats.csv',
    });
    const rows = rowsOf();
    expect(rows.filter(row => row[0] === 'SeriesInstanceUID')).toEqual([
      ['SeriesInstanceUID', 'pt', ''],
      ['SeriesInstanceUID', 'dwi', ''],
    ]);
    // The liver and the lesion (over the computed image) sample the PET, in its three groups.
    expect(rowOf('Mean', 'Liver')).toEqual(['Mean', 'Liver', '2', '3', '4']);
    expect(rowOf('Standard Deviation', 'Liver')).toEqual([
      'Standard Deviation',
      'Liver',
      '1',
      '1',
      '1',
    ]);
    expect(rowOf('Min', 'Liver')).toEqual(['Min', 'Liver', '1', '2', '3']);
    expect(rowOf('Mean', 'Lesion')).toEqual(['Mean', 'Lesion', '2', '3', '4']);
    expect(rowOf('Max', 'Lesion')).toEqual(['Max', 'Lesion', '3', '4', '5']);
    // The brain samples the DWI, in its two groups; the CT segmentation is in no part.
    expect(rowOf('Mean', 'Brain')).toEqual(['Mean', 'Brain', '20', '30']);
    expect(rows.some(row => row.includes('Bone'))).toBe(false);
    // The columns are the dimension groups, numbered from 1, under the time
    // of each group when the series records one.
    expect(rows.filter(row => row[0] === 'Operation')).toEqual([
      [
        'Operation',
        'Segmentation Label ID',
        'Dimension Group 1',
        'Dimension Group 2',
        'Dimension Group 3',
      ],
      [
        'Operation',
        'Segmentation Label ID',
        'Dimension Group 1',
        'Dimension Group 2',
        'Dimension Group 3',
      ],
      ['Operation', 'Segmentation Label ID', 'Dimension Group 1', 'Dimension Group 2'],
    ]);
    expect(rows.filter(row => row[0].startsWith('Frame Reference Time'))).toEqual([
      ['Frame Reference Time (ms)', '', '1000', '120000', '3600000'],
    ]);
    expect(notified(services)).toEqual([
      ['warning', 'Not in the file: Bone (it is not drawn over a 4D series)'],
    ]);
  });

  it('writes every voxel with its index', () => {
    const { actions } = setup();
    actions.exportTimeReportCSV({ segmentations: [{ segmentationId: 'liver', label: 'Liver' }] });
    expect((utils.downloadCsv as jest.Mock).mock.calls[0][1]).toEqual({ filename: 'M1.csv' });
    expect(rowsOf()).toEqual(
      expect.arrayContaining([
        [
          'Pixel Identifier (IJK)',
          'Segmentation Label ID',
          'Dimension Group 1',
          'Dimension Group 2',
          'Dimension Group 3',
        ],
        ['1_2_3', 'Liver', '1', '2', '3'],
        ['4_5_6', 'Liver', '3', '4', '5'],
      ])
    );
  });

  it('keeps a label or a DICOM text a text: quoted, and never a formula', () => {
    const { actions } = setup();
    displaySets.pt4d.instances[0] = {
      ...displaySets.pt4d.instances[0],
      StudyDescription: 'PET, "dynamic"\nmouse',
    } as never;
    try {
      actions.exportTimeReportCSV({
        segmentations: [{ segmentationId: 'liver', label: '=HYPERLINK("http://x","Liver, left")' }],
        summaryStats: true,
      });
    } finally {
      delete (displaySets.pt4d.instances[0] as { StudyDescription?: string }).StudyDescription;
    }

    expect(csvText()).toContain('StudyDescription,"PET, ""dynamic""\nmouse",');
    expect(rowOf('StudyDescription', 'PET, "dynamic"\nmouse')).toBeDefined();
    expect(rowOf('Mean', `'=HYPERLINK("http://x","Liver, left")`)).toEqual([
      'Mean',
      `'=HYPERLINK("http://x","Liver, left")`,
      '2',
      '3',
      '4',
    ]);
  });

  it('writes an empty cell for a value that is missing', () => {
    const { actions } = setup();
    // A segment with no voxel yet, and a series that names no patient or date.
    mockReads.liver = {
      segments: [{ segmentationId: 'liver', segmentIndex: 1, label: 'Liver', ijk: [], values: [] }],
    };
    const [instance] = displaySets.pt4d.instances;
    displaySets.pt4d.instances[0] = { StudyInstanceUID: 'study', SeriesInstanceUID: 'pt' } as never;
    try {
      actions.exportTimeReportCSV({
        segmentations: [{ segmentationId: 'liver', label: 'Liver' }],
        summaryStats: true,
      });
    } finally {
      displaySets.pt4d.instances[0] = instance;
    }

    expect(rowOf('Patient ID', '')).toEqual(['Patient ID', '', '']);
    for (const operation of ['Mean', 'Standard Deviation', 'Min', 'Max']) {
      expect(rowOf(operation, 'Liver')).toEqual([operation, 'Liver', '', '', '']);
    }
    expect(csvText()).not.toMatch(/undefined|NaN|Infinity/);
    expect((utils.downloadCsv as jest.Mock).mock.calls[0][1]).toEqual({ filename: 'TimeData.csv' });
  });

  it('names each segment of a segmentation, and numbers a name that another region has', () => {
    const { actions } = setup();
    mockReads.liver = {
      segments: [
        {
          segmentationId: 'liver',
          segmentIndex: 1,
          label: 'Organs - Liver',
          ijk: [[0, 0, 0]],
          values: [[1, 1, 1]],
        },
        {
          segmentationId: 'liver',
          segmentIndex: 2,
          label: 'Organs - Spleen',
          ijk: [[1, 0, 0]],
          values: [[2, 2, 2]],
        },
      ],
    };
    actions.exportTimeReportCSV({
      segmentations: [
        { segmentationId: 'liver', label: 'Organs' },
        { segmentationId: 'lesion', label: 'Organs - Liver' },
      ],
      summaryStats: true,
    });

    expect(
      rowsOf()
        .filter(row => row[0] === 'Mean')
        .map(row => row.slice(0, 3))
    ).toEqual([
      ['Mean', 'Organs - Liver', '1'],
      ['Mean', 'Organs - Spleen', '2'],
      ['Mean', 'Organs - Liver (2)', '2'],
    ]);
    expect(readSegmentationInTime).toHaveBeenCalledWith(
      expect.objectContaining({ segmentationId: 'liver' }),
      mockVolumes.pt4d,
      { label: 'Organs' }
    );
  });

  it('leaves out a segmentation that cannot be read on the grid of its series, and says why', () => {
    const { actions, services } = setup();
    mockReads.lesion = { refusal: 'it is not on the grid of the 4D series' };
    actions.exportTimeReportCSV({
      segmentations: [
        { segmentationId: 'liver', label: 'Liver' },
        { segmentationId: 'lesion', label: 'Lesion' },
      ],
      summaryStats: true,
    });

    expect(rowOf('Mean', 'Liver')).toBeDefined();
    expect(rowsOf().some(row => row.includes('Lesion'))).toBe(false);
    expect(notified(services)).toEqual([
      ['warning', 'Not in the file: Lesion (it is not on the grid of the 4D series)'],
    ]);
  });

  it('writes nothing when no segment can be read, and says why', () => {
    const { actions, services } = setup();
    mockReads.liver = { refusal: 'a single 3D mask shared by all dimension groups is required' };
    actions.exportTimeReportCSV({ segmentations: [{ segmentationId: 'liver', label: 'Liver' }] });
    expect(utils.downloadCsv).not.toHaveBeenCalled();
    expect(notified(services)).toEqual([
      [
        'error',
        'No segment to export: Liver (a single 3D mask shared by all dimension groups is required)',
      ],
    ]);

    actions.exportTimeReportCSV({ segmentations: [{ segmentationId: 'bone', label: 'Bone' }] });
    expect(utils.downloadCsv).not.toHaveBeenCalled();
    expect(notified(services)[1]).toEqual([
      'error',
      'No segmentation of a 4D series to export: Bone (it is not drawn over a 4D series)',
    ]);
  });

  it('waits for the 4D series to load', () => {
    const { actions, services } = setup();
    mockVolumes.pt4d.isDimensionGroupLoaded = (group: number) => group !== 2;
    actions.exportTimeReportCSV({ segmentations: [{ segmentationId: 'liver', label: 'Liver' }] });
    expect(utils.downloadCsv).not.toHaveBeenCalled();
    expect(services.uiNotificationService.show).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'The 4D series has not finished loading' })
    );
  });
});
