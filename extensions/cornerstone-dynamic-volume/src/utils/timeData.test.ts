const mockInstances = new Map<string, Record<string, unknown>>();
/** A mask volume that `getOrCreateSegmentationVolume` gives instead of Cornerstone's, by segmentation. */
const mockMaskOverrides = new Map<string, unknown>();

jest.mock('@ohif/core', () => ({
  DicomMetadataStore: { getInstanceByImageId: (imageId: string) => mockInstances.get(imageId) },
}));
jest.mock('@cornerstonejs/tools', () => {
  const actual = jest.requireActual('@cornerstonejs/tools');
  const getOrCreateSegmentationVolume = actual.utilities.segmentation.getOrCreateSegmentationVolume;
  return {
    ...actual,
    utilities: {
      ...actual.utilities,
      segmentation: {
        ...actual.utilities.segmentation,
        getOrCreateSegmentationVolume: (segmentationId: string, segmentIndex?: number) =>
          mockMaskOverrides.has(segmentationId)
            ? mockMaskOverrides.get(segmentationId)
            : getOrCreateSegmentationVolume(segmentationId, segmentIndex),
      },
    },
  };
});

import { segmentation as cstSegmentation, utilities as cstUtils } from '@cornerstonejs/tools';

import {
  createDynamicVolume,
  deliverDimensionGroup,
  removeVolume,
  voxelValue,
} from '../__tests__/dynamicVolumeFixture';
import { addLabelmap, ijkOf, paint, removeLabelmaps } from '../__tests__/labelmapFixture';
import {
  distinctLabels,
  getDimensionGroupTimes,
  GRID_TOLERANCE,
  groupSegmentationsBySeries,
  readSegmentationInTime,
  readSegmentMeansInTime,
} from './timeData';

const VOLUME_ID = 'cornerstoneStreamingDynamicImageVolume:time-data';

/** The value of a voxel in each dimension group, as the volume keeps it, in single precision. */
const valuesOf = (index: number, groups = [1, 2, 3]) =>
  groups.map(group => Math.fround(voxelValue(group, index)));

function setup(missing?: Record<number, number[]>) {
  const volume = createDynamicVolume({ volumeId: VOLUME_ID, numDimensionGroups: 3, missing });
  [1, 2, 3].forEach(group => deliverDimensionGroup(volume, group));
  return volume;
}

afterEach(() => {
  mockMaskOverrides.clear();
  removeLabelmaps();
  mockInstances.clear();
  removeVolume(VOLUME_ID);
});

describe('a segmentation read in the dimension groups of a 4D volume', () => {
  it('gives each voxel of its segment, with its value in every group, whatever group the volume shows', () => {
    const volume = setup();
    volume.dimensionGroupNumber = 3;
    const segmentation = addLabelmap(volume, 'lesion');
    paint('lesion', 1, [13, 5]);

    const read = readSegmentationInTime(segmentation, volume);
    expect(read).toEqual({
      segments: [
        {
          segmentationId: 'lesion',
          segmentIndex: 1,
          label: 'Lesion',
          ijk: [ijkOf(5), ijkOf(13)],
          values: [valuesOf(5), valuesOf(13)],
        },
      ],
    });
  });

  it('reads the dimension groups asked for, in their order', () => {
    const volume = setup();
    const segmentation = addLabelmap(volume, 'lesion');
    paint('lesion', 1, [7]);
    const read = readSegmentationInTime(segmentation, volume, { dimensionGroupNumbers: [3, 1] });
    expect('segments' in read && read.segments[0].values).toEqual([valuesOf(7, [3, 1])]);
  });

  it('gives each segment its own voxels, named after the segmentation and the segment', () => {
    const volume = setup();
    const segmentation = addLabelmap(volume, 'organs', {
      segments: { 1: { label: 'Liver' }, 2: { label: 'Spleen' } },
    });
    paint('organs', 1, [0, 1]);
    paint('organs', 2, [20]);

    const read = readSegmentationInTime(segmentation, volume, { label: 'Organs' });
    expect('segments' in read && read.segments).toEqual([
      expect.objectContaining({
        segmentIndex: 1,
        label: 'Organs - Liver',
        ijk: [ijkOf(0), ijkOf(1)],
        values: [valuesOf(0), valuesOf(1)],
      }),
      expect.objectContaining({
        segmentIndex: 2,
        label: 'Organs - Spleen',
        ijk: [ijkOf(20)],
        values: [valuesOf(20)],
      }),
    ]);
  });

  it('keeps the voxels of segments that overlap, each on a layer of its own', () => {
    const volume = setup();
    const segmentation = addLabelmap(volume, 'overlap', {
      segments: { 1: { label: 'Tumor' }, 2: { label: 'Core' } },
    });
    paint('overlap', 1, [3, 4]);
    // The core moves to a private layer, where it can take voxels of the tumor.
    expect(cstSegmentation.helpers.moveSegmentToPrivateLabelmap('overlap', 2)).toBeTruthy();
    paint('overlap', 2, [4, 22]);
    const layers = [1, 2].map(segmentIndex =>
      cstUtils.segmentation.getOrCreateSegmentationVolume('overlap', segmentIndex)
    );
    expect(layers[0]).not.toBe(layers[1]);

    const positions = layers.map(layer => jest.spyOn(layer.voxelManager, 'toIJK'));
    const means = readSegmentMeansInTime(segmentation, volume);
    const average = (a: number, b: number) =>
      valuesOf(a).map((value, i) => (value + valuesOf(b)[i]) / 2);
    expect('segments' in means && means.segments).toEqual([
      { segmentationId: 'overlap', segmentIndex: 1, label: 'Lesion - Tumor', means: average(3, 4) },
      { segmentationId: 'overlap', segmentIndex: 2, label: 'Lesion - Core', means: average(4, 22) },
    ]);
    positions.forEach(toIJK => expect(toIJK).not.toHaveBeenCalled());

    const read = readSegmentationInTime(segmentation, volume);
    expect('segments' in read && read.segments.map(({ label, ijk }) => ({ label, ijk }))).toEqual([
      { label: 'Lesion - Tumor', ijk: [ijkOf(3), ijkOf(4)] },
      { label: 'Lesion - Core', ijk: [ijkOf(4), ijkOf(22)] },
    ]);
  });

  it('gives no value on a slice of which a group has no image, and no mean of a segment that needs it', () => {
    // Group 2 misses slice 2, where voxel 13 lies. Voxel 5 lies on slice 0, voxel 20 on slice 3.
    const volume = setup({ 2: [2] });
    const segmentation = addLabelmap(volume, 'uneven', {
      dimensionGroupNumber: 1,
      segments: { 1: { label: 'Across' }, 2: { label: 'Beside' } },
    });
    paint('uneven', 1, [5, 13]);
    paint('uneven', 2, [20]);

    const read = readSegmentationInTime(segmentation, volume);
    const [first, , third] = valuesOf(13);
    expect('segments' in read && read.segments.map(({ values }) => values)).toEqual([
      [valuesOf(5), [first, undefined, third]],
      [valuesOf(20)],
    ]);
    const means = readSegmentMeansInTime(segmentation, volume);
    expect('segments' in means && means.segments.map(segment => segment.means)).toEqual([
      [expect.any(Number), undefined, expect.any(Number)],
      valuesOf(20),
    ]);
  });

  it('gives a segment with no voxel no voxels', () => {
    const volume = setup();
    const segmentation = addLabelmap(volume, 'empty');
    expect(readSegmentMeansInTime(segmentation, volume)).toEqual({
      segments: [expect.objectContaining({ means: [] })],
    });
    expect(readSegmentationInTime(segmentation, volume)).toEqual({
      segments: [expect.objectContaining({ label: 'Lesion', ijk: [], values: [] })],
    });
  });

  it('reads a mask whose grid is off by rounding only', () => {
    const volume = setup();
    const segmentation = addLabelmap(volume, 'rounded', { shift: GRID_TOLERANCE / 100 });
    paint('rounded', 1, [9]);
    const mask = cstUtils.segmentation.getOrCreateSegmentationVolume('rounded', 1);
    expect(mask.origin[0] - volume.origin[0]).toBeCloseTo(GRID_TOLERANCE / 100, 12);
    expect(readSegmentationInTime(segmentation, volume)).toEqual({
      segments: [expect.objectContaining({ ijk: [ijkOf(9)], values: [valuesOf(9)] })],
    });
  });

  it('refuses a mask on another grid, which it cannot read without resampling', () => {
    const volume = setup();
    const segmentation = addLabelmap(volume, 'moved', { shift: 0.5 });
    paint('moved', 1, [9]);
    expect(readSegmentationInTime(segmentation, volume)).toEqual({
      refusal: 'it is not on the grid of the 4D series',
    });
  });

  it('refuses a mask for each dimension group, and a segmentation that is not a labelmap', () => {
    const volume = setup();
    const segmentation = addLabelmap(volume, 'each');
    mockMaskOverrides.set('each', {
      ...volume,
      voxelManager: volume.voxelManager,
      dimensions: volume.dimensions,
      spacing: volume.spacing,
      origin: volume.origin,
      direction: volume.direction,
      isDynamicVolume: () => true,
    });
    expect(readSegmentationInTime(segmentation, volume)).toEqual({
      refusal: 'a single 3D mask shared by all dimension groups is required',
    });

    const contour = { ...segmentation, representationData: { Contour: {} } };
    expect(readSegmentationInTime(contour as never, volume)).toEqual({
      refusal: 'it is not a labelmap',
    });
  });
});

describe('the time of the dimension groups', () => {
  it('is the frame reference time of the first image of each group, in ms', () => {
    const volume = setup();
    [1000, '120000', [3600000]].forEach((FrameReferenceTime, index) =>
      mockInstances.set(volume.getDimensionGroupImageIds(index + 1)[0], { FrameReferenceTime })
    );
    expect(getDimensionGroupTimes(volume)).toEqual({
      tag: 'FrameReferenceTime',
      name: 'Frame Reference Time',
      unit: 'ms',
      values: [1000, 120000, 3600000],
    });
  });

  it('is none when a group records no time, or an empty one', () => {
    const volume = setup();
    mockInstances.set(volume.getDimensionGroupImageIds(1)[0], { FrameReferenceTime: 0 });
    mockInstances.set(volume.getDimensionGroupImageIds(2)[0], { FrameReferenceTime: '' });
    mockInstances.set(volume.getDimensionGroupImageIds(3)[0], { FrameReferenceTime: 10 });
    expect(getDimensionGroupTimes(volume)).toBeUndefined();
  });
});

describe('the 4D series of segmentations', () => {
  it('is the series a segmentation was drawn over, or the series of the computed image it was drawn over', () => {
    const displaySets = {
      pt4d: { displaySetInstanceUID: 'pt4d', isDynamicVolume: true },
      computed: { displaySetInstanceUID: 'computed', referencedDisplaySetInstanceUID: 'pt4d' },
      ct: { displaySetInstanceUID: 'ct' },
    };
    const sources = { liver: 'pt4d', lesion: 'computed', bone: 'ct', gone: undefined };
    const segmentations = Object.keys(sources).map(segmentationId => ({ segmentationId }));
    const bySeries = groupSegmentationsBySeries(segmentations, {
      getSegmentation: id => (sources[id] ? { source: { displaySetId: sources[id] } } : undefined),
      getDisplaySetByUID: uid => displaySets[uid],
    });
    expect([...bySeries]).toEqual([[displaySets.pt4d, [segmentations[0], segmentations[1]]]]);
  });
});

describe('the labels of regions', () => {
  it('number a label that an earlier region has', () => {
    expect(distinctLabels(['Liver', 'Spleen', 'Liver', 'Liver'])).toEqual([
      'Liver',
      'Spleen',
      'Liver (2)',
      'Liver (3)',
    ]);
  });
});
