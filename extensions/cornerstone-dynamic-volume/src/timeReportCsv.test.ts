const mockInstances = new Map<string, Record<string, unknown>>();

jest.mock('@ohif/core', () => ({
  utils: {
    downloadCsv: jest.fn(),
    csvRow: jest.requireActual('@ohif/core/src/utils/csv').csvRow,
    guid: () => 'guid',
  },
  DicomMetadataStore: { getInstanceByImageId: (imageId: string) => mockInstances.get(imageId) },
}));

import { cache } from '@cornerstonejs/core';
import { segmentation as cstSegmentation } from '@cornerstonejs/tools';
import { utils } from '@ohif/core';

import {
  createDynamicVolume,
  deliverDimensionGroup,
  removeVolume,
  voxelValue,
} from './__tests__/dynamicVolumeFixture';
import { addLabelmap, ijkOf, paint, removeLabelmaps } from './__tests__/labelmapFixture';
import { parseCsv } from './__tests__/parseCsv';
import commandsModule from './commandsModule';

/**
 * The CSV of a 4D series in a segmentation, with Cornerstone's 4D volume,
 * labelmap segmentation and cache.
 */
const VOLUME_ID = 'cornerstoneStreamingDynamicImageVolume:csv';
const GROUPS = [1, 2, 3];
/** Two voxels of the mask: index 5 (i 2, j 1, k 0) and index 13 (i 1, j 0, k 2). */
const MASK_VOXELS = [5, 13];

const pt4d = {
  displaySetInstanceUID: 'pt4d',
  Modality: 'PT',
  isDynamicVolume: true,
  volumeId: VOLUME_ID,
  instances: [{ PatientID: 'M1', StudyInstanceUID: 'study', SeriesInstanceUID: 'pt' }],
};

function setup(missing?: Record<number, number[]>) {
  const volume = createDynamicVolume({ volumeId: VOLUME_ID, numDimensionGroups: 3, missing });
  GROUPS.forEach(group => deliverDimensionGroup(volume, group));
  // The series records the time of each dimension group, in ms.
  GROUPS.forEach(group =>
    mockInstances.set(volume.getDimensionGroupImageIds(group)[0], {
      FrameReferenceTime: group * 1000,
    })
  );
  const uiNotificationService = { show: jest.fn() };
  const services = {
    displaySetService: {
      getActiveDisplaySets: () => [pt4d],
      getDisplaySetByUID: (uid: string) => (uid === 'pt4d' ? pt4d : undefined),
    },
    segmentationService: {
      getSegmentation: (segmentationId: string) =>
        cstSegmentation.state.getSegmentation(segmentationId),
    },
    viewportGridService: {},
    cornerstoneViewportService: {},
    uiNotificationService,
  };
  const { actions } = commandsModule({
    commandsManager: { run: jest.fn() },
    servicesManager: { services },
  } as never);
  return { volume, actions, uiNotificationService };
}

/** The value of a voxel in each dimension group, as the volume keeps it, in single precision. */
const valuesOf = (index: number) => GROUPS.map(group => Math.fround(voxelValue(group, index)));

/** The rows of the CSV that was downloaded. */
const downloadedRows = () => parseCsv((utils.downloadCsv as jest.Mock).mock.calls[0][0]);

afterEach(() => {
  removeLabelmaps();
  removeVolume(VOLUME_ID);
  mockInstances.clear();
  jest.clearAllMocks();
});

describe('the CSV of a 4D series in a segmentation', () => {
  it('holds the value of each voxel of the mask in each dimension group, whatever group shows', () => {
    const { volume, actions, uiNotificationService } = setup();
    addLabelmap(volume, 'lesion', { source: { displaySetId: 'pt4d' } });
    paint('lesion', 1, MASK_VOXELS);
    volume.dimensionGroupNumber = 2;
    actions.exportTimeReportCSV({ segmentations: [{ segmentationId: 'lesion', label: 'Lesion' }] });

    expect(downloadedRows()).toEqual([
      ['Patient ID', 'M1', ''],
      ['Study Date', '', ''],
      ['StudyInstanceUID', 'study', ''],
      ['StudyDescription', '', ''],
      ['SeriesInstanceUID', 'pt', ''],
      // The time of each dimension group, over the column of its values.
      ['Frame Reference Time (ms)', '', '1000', '2000', '3000'],
      [''],
      [''],
      [
        'Pixel Identifier (IJK)',
        'Segmentation Label ID',
        'Dimension Group 1',
        'Dimension Group 2',
        'Dimension Group 3',
      ],
      ...MASK_VOXELS.map(index => [
        ijkOf(index).join('_'),
        'Lesion',
        ...valuesOf(index).map(String),
      ]),
    ]);
    expect(uiNotificationService.show).not.toHaveBeenCalled();
  });

  it('summarizes each segment of the segmentation apart, in each dimension group', () => {
    const { volume, actions } = setup();
    addLabelmap(volume, 'organs', {
      label: 'Organs',
      segments: { 1: { label: 'Liver' }, 2: { label: 'Spleen' } },
      source: { displaySetId: 'pt4d' },
    });
    paint('organs', 1, MASK_VOXELS);
    paint('organs', 2, [20]);
    actions.exportTimeReportCSV({
      segmentations: [{ segmentationId: 'organs' }],
      summaryStats: true,
    });

    const rows = downloadedRows();
    const row = (operation: string, label: string) =>
      rows
        .find(cells => cells[0] === operation && cells[1] === label)
        ?.slice(2)
        .map(Number);
    const liver = MASK_VOXELS.map(valuesOf);
    GROUPS.forEach((_, groupIndex) => {
      const [a, b] = liver.map(values => values[groupIndex]);
      expect(row('Mean', 'Organs - Liver')[groupIndex]).toBeCloseTo((a + b) / 2, 9);
      expect(row('Standard Deviation', 'Organs - Liver')[groupIndex]).toBeCloseTo(
        Math.abs(a - b) / 2,
        9
      );
      expect(row('Min', 'Organs - Liver')[groupIndex]).toBe(Math.min(a, b));
      expect(row('Max', 'Organs - Liver')[groupIndex]).toBe(Math.max(a, b));
    });
    // The spleen is its own region: one voxel, no spread.
    expect(row('Mean', 'Organs - Spleen')).toEqual(valuesOf(20));
    expect(row('Standard Deviation', 'Organs - Spleen')).toEqual([0, 0, 0]);
    expect(rows.filter(cells => cells[0] === 'Operation')).toHaveLength(2);
  });

  it('is not written while an image of the series is not in the cache, the shown group included', () => {
    const { volume, actions, uiNotificationService } = setup();
    addLabelmap(volume, 'lesion', { source: { displaySetId: 'pt4d' } });
    paint('lesion', 1, MASK_VOXELS);
    // The group loaded, and the cache dropped the first image of the group
    // that the series shows: an image that is missing reads as zeros.
    cache.removeImageLoadObject(volume.getDimensionGroupImageIds(1)[0], { force: true });
    expect(volume.isDimensionGroupLoaded(1)).toBe(false);

    actions.exportTimeReportCSV({
      segmentations: [{ segmentationId: 'lesion', label: 'Lesion' }],
      summaryStats: true,
    });

    expect(utils.downloadCsv).not.toHaveBeenCalled();
    expect(uiNotificationService.show).toHaveBeenCalledWith(
      expect.objectContaining({
        message:
          'Some images of the 4D series are not loaded (dimension group 1). Select Retry in a viewport that shows it.',
        type: 'error',
      })
    );
  });

  it.each([true, false])(
    'has empty cells, not zeros, where the series has no image, and the user is told (summary %s)',
    summaryStats => {
      // Group 2 has no image of slice 2, where voxel 13 lies.
      const { volume, actions, uiNotificationService } = setup({ 2: [2] });
      addLabelmap(volume, 'lesion', {
        source: { displaySetId: 'pt4d' },
        dimensionGroupNumber: 1,
      });
      paint('lesion', 1, MASK_VOXELS);
      actions.exportTimeReportCSV({
        segmentations: [{ segmentationId: 'lesion', label: 'Lesion' }],
        summaryStats,
      });

      const cells = downloadedRows().filter(row => row[1] === 'Lesion');
      if (summaryStats) {
        expect(cells.map(row => [row[0], row[3]])).toEqual([
          ['Mean', ''],
          ['Standard Deviation', ''],
          ['Min', ''],
          ['Max', ''],
        ]);
        expect(cells.every(row => row[2] !== '' && row[4] !== '')).toBe(true);
      } else {
        const [first, , third] = valuesOf(13);
        expect(cells.map(row => row.slice(2))).toEqual([
          valuesOf(5).map(String),
          [String(first), '', String(third)],
        ]);
      }
      expect(uiNotificationService.show).toHaveBeenCalledTimes(1);
      expect(uiNotificationService.show).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'warning',
          message: expect.stringContaining('Lesion in dimension group 2'),
        })
      );
    }
  );

  it('is not written for a mask on another grid, and the user is told why', () => {
    const { volume, actions, uiNotificationService } = setup();
    // A labelmap half a voxel off the grid of the series: no voxel of it is a
    // voxel of the series.
    addLabelmap(volume, 'moved', { source: { displaySetId: 'pt4d' }, shift: 0.5 });
    paint('moved', 1, MASK_VOXELS);

    actions.exportTimeReportCSV({
      segmentations: [{ segmentationId: 'moved', label: 'Moved' }],
      summaryStats: true,
    });

    expect(utils.downloadCsv).not.toHaveBeenCalled();
    expect(uiNotificationService.show).toHaveBeenCalledWith(
      expect.objectContaining({
        message: 'No segment to export: Moved (it is not on the grid of the 4D series)',
        type: 'error',
      })
    );
  });
});
