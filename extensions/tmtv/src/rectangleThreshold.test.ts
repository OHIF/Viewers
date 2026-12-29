/**
 * The rectangle threshold with Cornerstone's own volumes, cache, annotations and access rules, on a
 * mask that OHIF's segmentation service makes. The pane, the grid and the loader's requests are
 * stand-ins, and each test says which images come.
 */
import {
  cache,
  cornerstoneStreamingImageVolumeLoader,
  imageLoader,
  imageLoadPoolManager,
  metaData,
  volumeLoader,
  type Types,
} from '@cornerstonejs/core';
import { annotation, segmentation } from '@cornerstonejs/tools';

import SegmentationService from '../../cornerstone/src/services/SegmentationService/SegmentationService';
import { noteVolumeLoadEnded } from '../../cornerstone/src/utils/volumeLoadState';
import commandsModule from './commandsModule';

// The load state is the real one; the extension around it needs a viewer.
jest.mock('@ohif/extension-cornerstone', () => ({
  utils: jest.requireActual('../../cornerstone/src/utils/volumeLoadState'),
}));
jest.mock('./utils/dicomRTAnnotationExport/RTStructureSet', () => jest.fn());

const SLICES = [0, 1, 2];
/** The CT has the finer grid, over the same 4 x 4 mm. */
const GRID = { PT: { size: 4, spacing: 1 }, CT: { size: 8, spacing: 0.5 } };
type Modality = keyof typeof GRID;

/** `threshold:<modality>:<slice>` */
const imageIdsOf = (modality: Modality) => SLICES.map(slice => `threshold:${modality}:${slice}`);
const parse = (imageId: string) => {
  const [, modality, slice] = imageId.split(':');
  return { ...GRID[modality as Modality], modality: modality as Modality, slice: Number(slice) };
};
/** The center of the first voxel, so that both grids start at the same edge. */
const originOf = ({ spacing }: { spacing: number }) => (spacing - 1) / 2;

function provider(type: string, imageId: string) {
  if (typeof imageId !== 'string' || !imageId.startsWith('threshold:')) {
    return undefined;
  }
  const { size, spacing, modality, slice } = parse(imageId);
  const origin = originOf({ spacing });
  switch (type) {
    case 'imagePlaneModule':
      return {
        rows: size,
        columns: size,
        rowCosines: [1, 0, 0],
        columnCosines: [0, 1, 0],
        imageOrientationPatient: [1, 0, 0, 0, 1, 0],
        imagePositionPatient: [origin, origin, slice],
        pixelSpacing: [spacing, spacing],
        rowPixelSpacing: spacing,
        columnPixelSpacing: spacing,
        sliceThickness: 1,
        frameOfReferenceUID: 'FOR',
      };
    case 'imagePixelModule':
      return {
        bitsAllocated: 16,
        bitsStored: 16,
        highBit: 15,
        samplesPerPixel: 1,
        pixelRepresentation: 1,
        photometricInterpretation: 'MONOCHROME2',
      };
    case 'generalSeriesModule':
      return { modality, seriesInstanceUID: modality };
    default:
      return undefined;
  }
}

/** The PET is 10 in the voxels 5 and 6 of each slice, 5 in voxel 9 and 1 elsewhere. The CT is 40. */
function pixelsOf(imageId: string) {
  const { size, modality } = parse(imageId);
  const pixels = new Int16Array(size * size).fill(modality === 'CT' ? 40 : 1);
  if (modality === 'PT') {
    pixels.set([10, 10], 5);
    pixels[9] = 5;
  }
  return pixels;
}
/** The voxels that are at least 0.41 of the maximum. */
const HOT = [5, 6, 9];

function loadImage(imageId: string) {
  const { size, spacing, slice } = parse(imageId);
  const origin = originOf({ spacing });
  return imageLoader.createAndCacheLocalImage(imageId, {
    scalarData: pixelsOf(imageId),
    dimensions: [size, size],
    spacing: [spacing, spacing],
    origin: [origin, origin, slice],
    direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
    frameOfReferenceUID: 'FOR',
  } as never);
}

HTMLCanvasElement.prototype.getContext = (() => null) as never;
volumeLoader.registerVolumeLoader(
  'thresholdVolume',
  cornerstoneStreamingImageVolumeLoader as never
);

/** What becomes of an image: it comes, the server has none, or it is still on its way. */
type Fate = 'comes' | 'fails' | 'waits';

/** Mounts a series as a pane does. */
async function mount(modality: Modality, fates: Fate[] = ['comes', 'comes', 'comes']) {
  const imageIds = imageIdsOf(modality);
  const volume = (await volumeLoader.createAndCacheVolume(`thresholdVolume:${modality}`, {
    imageIds,
  })) as unknown as Types.IImageVolume & Record<string, (...args: unknown[]) => void>;
  volume.load();
  volume.getImageLoadRequests(0);
  // In the order of the volume, which can be another one than that of the series.
  volume.imageIds.forEach(imageId => {
    const fate = fates[parse(imageId).slice];
    if (fate === 'comes') {
      volume.successCallback(imageId, loadImage(imageId));
    } else if (fate === 'fails') {
      volume.errorCallback(imageId, true, new Error('HTTP 404'));
    }
  });
  if (!fates.includes('waits')) {
    // The viewport service does this when it hears of the end of a load.
    noteVolumeLoadEnded(volume);
  }
}

const displaySets = (['PT', 'CT'] as const).map(modality => ({
  displaySetInstanceUID: modality,
  Modality: modality,
  volumeId: `thresholdVolume:${modality}`,
  imageIds: imageIdsOf(modality),
  FrameOfReferenceUID: 'FOR',
}));

let service: SegmentationService;
let notify: jest.Mock;
let run: (config: Record<string, unknown>) => unknown;
let segmentationId: string;

/** The painted voxels of each slice of the mask. */
const painted = () =>
  segmentation.getLabelmapImageIds(segmentationId).map(imageId => {
    const pixels = cache.getImage(imageId).voxelManager.getScalarData() as ArrayLike<number>;
    return Array.from(pixels).flatMap((label, voxel) => (label ? [voxel] : []));
  });
const NOTHING = SLICES.map(() => []);

beforeAll(() => metaData.addProvider(provider, 100000));
afterAll(() => metaData.removeProvider(provider));

beforeEach(async () => {
  jest.spyOn(imageLoadPoolManager, 'addRequest').mockImplementation(() => undefined);
  notify = jest.fn();
  // The axial PET pane, with nothing mounted behind it.
  const viewport = {
    id: 'ptAXIAL',
    renderingEngineId: 'engine',
    type: 'planar',
    getFrameOfReferenceUID: () => 'FOR',
    getViewReference: () => ({ FrameOfReferenceUID: 'FOR', displaySetId: 'PT' }),
    getDisplaySets: () => [{ displaySetId: 'PT', options: {} }],
  };
  const services = {
    displaySetService: {
      getDisplaySetByUID: (id: string) =>
        displaySets.find(({ displaySetInstanceUID }) => displaySetInstanceUID === id),
    },
    viewportGridService: {
      getActiveViewportId: () => viewport.id,
      getState: () => ({ viewports: new Map([[viewport.id, {}]]) }),
      getLayoutState: () => ({
        viewports: new Map([
          [viewport.id, { content: { source: 'PT' } }],
          ['ctAXIAL', { content: { source: 'CT' } }],
        ]),
      }),
    },
    cornerstoneViewportService: {
      getCornerstoneViewport: (id: string) => (id === viewport.id ? viewport : undefined),
    },
    uiNotificationService: { show: notify },
  } as Record<string, unknown>;
  const servicesManager = { services } as unknown as AppTypes.ServicesManager;
  service = new SegmentationService({ servicesManager });
  service.onModeEnter();
  services.segmentationService = service;

  // As Add Segmentation does: a mask made of images, which names no volume.
  segmentationId = await service.createLabelmapForDisplaySet(
    displaySets[0] as never,
    {
      segments: { 1: { label: 'Segment 1' } },
    } as never
  );
  expect(
    (service.getSegmentation(segmentationId).representationData.Labelmap as { volumeId?: string })
      .volumeId
  ).toBeUndefined();

  // The whole slice, on every slice.
  const corners = (slice: number) => [
    [0, 0, slice],
    [3, 0, slice],
    [0, 3, slice],
    [3, 3, slice],
  ];
  annotation.state.addAnnotation({
    annotationUID: 'rectangle',
    metadata: { toolName: 'RectangleROIStartEndThreshold', FrameOfReferenceUID: 'FOR' },
    data: {
      handles: { points: corners(1) },
      cachedStats: { projectionPoints: SLICES.map(corners) },
    },
  } as never);
  annotation.selection.setAnnotationSelected('rectangle', true);

  const { actions } = commandsModule({ servicesManager } as never);
  run = config =>
    actions.thresholdSegmentationByRectangleROITool({
      segmentationId,
      segmentIndex: 1,
      config: config as never,
    });
});

afterEach(() => {
  service.removeAllSegmentations();
  service.destroy();
  annotation.state.removeAllAnnotations();
  cache.purgeCache();
  jest.restoreAllMocks();
});

const fraction = { strategy: 'roi_stat', weight: 0.41 };
const range = {
  strategy: 'range',
  ptUnit: 'native',
  ptLower: 4,
  ptUpper: 100,
  ctLower: -100,
  ctUpper: 100,
};

it('fills the voxels above a fraction of the PET maximum on every slice of the rectangle', async () => {
  await mount('PT');
  await mount('CT');
  run(fraction);
  expect(notify).not.toHaveBeenCalled();
  expect(painted()).toEqual(SLICES.map(() => HOT));
});

describe('a CT that is not all there', () => {
  it.each<[string, Fate[] | undefined, string]>([
    ['with an image that the server does not have', ['comes', 'fails', 'comes'], 'Select Retry'],
    ['of which no image came', ['fails', 'fails', 'fails'], 'Select Retry'],
    ['that still loads', ['comes', 'waits', 'waits'], 'has not finished loading'],
    ['that no pane mounted', undefined, 'No CT volume found'],
  ])(
    '%s stops a range, which reads it, and not a fraction of the PET maximum',
    async (_, fates, message) => {
      await mount('PT');
      if (fates) {
        await mount('CT', fates);
      }

      run(range);
      expect(notify).toHaveBeenCalledTimes(1);
      expect(notify).toHaveBeenCalledWith(
        expect.objectContaining({ message: expect.stringContaining(message) })
      );
      expect(painted()).toEqual(NOTHING);

      notify.mockClear();
      run(fraction);
      expect(notify).not.toHaveBeenCalled();
      expect(painted()).toEqual(SLICES.map(() => HOT));
    }
  );
});

it('stops both for a PET with a missing image, and leaves the mask', async () => {
  await mount('PT', ['comes', 'comes', 'fails']);
  await mount('CT');
  for (const config of [range, fraction]) {
    notify.mockClear();
    run(config);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith(
      expect.objectContaining({ message: expect.stringContaining('images of the PET are not') })
    );
  }
  expect(painted()).toEqual(NOTHING);
});
