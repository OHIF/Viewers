/**
 * Which volumes a viewport draws, with the real viewport service on Cornerstone's own rendering
 * engine and viewports. jsdom has no WebGL, so Cornerstone draws with its CPU paths, which mount
 * and answer in the same way. The requests of a volume are held back, and each test answers them.
 *
 * `getVolumeIds` of a viewport that draws a stack also names the cached volume of the same series.
 */
import {
  cache,
  cornerstoneStreamingImageVolumeLoader,
  displaySetRegistry,
  imageLoader,
  imageLoadPoolManager,
  init,
  metaData,
  type PlanarViewport,
  volumeLoader,
  type Types,
} from '@cornerstonejs/core';
import CornerstoneViewportService from './CornerstoneViewportService';
import { registerEligibility } from './scope';
import { getLayerSource } from '../../hooks/viewportLayerStore';

const SIZE = 4;
const VOLUME = 'drawn:ct-volume';
const imageIds = [0, 1, 2].map(slice => `drawn:ct:${slice}`);

function provider(type: string, imageId: string) {
  if (!imageIds.includes(imageId)) {
    return undefined;
  }
  switch (type) {
    case 'imagePlaneModule':
      return {
        rows: SIZE,
        columns: SIZE,
        rowCosines: [1, 0, 0],
        columnCosines: [0, 1, 0],
        imageOrientationPatient: [1, 0, 0, 0, 1, 0],
        imagePositionPatient: [0, 0, imageIds.indexOf(imageId)],
        pixelSpacing: [1, 1],
        rowPixelSpacing: 1,
        columnPixelSpacing: 1,
        sliceThickness: 1,
        frameOfReferenceUID: 'FOR',
      };
    case 'imagePixelModule':
      return {
        bitsAllocated: 16,
        bitsStored: 16,
        highBit: 15,
        samplesPerPixel: 1,
        pixelRepresentation: 0,
        photometricInterpretation: 'MONOCHROME2',
      };
    case 'generalSeriesModule':
      return { modality: 'MR' };
  }
}

type Volume = Types.IImageVolume & {
  errorCallback(imageId: string, permanent: boolean, error: unknown): void;
};
/** The server refuses these images of the volume, and its load ends. */
const refuseVolume = (...refused: string[]) =>
  refused.forEach(imageId =>
    (cache.getVolume(VOLUME) as Volume).errorCallback(imageId, true, new Error('HTTP 500'))
  );
/** The images that another loader than that of the volume brings, as the one of a stack. */
const arrive = (count = imageIds.length) =>
  imageIds.slice(0, count).forEach((imageId, slice) =>
    imageLoader.createAndCacheLocalImage(imageId, {
      scalarData: new Uint16Array(SIZE * SIZE).fill(slice + 1),
      dimensions: [SIZE, SIZE],
      spacing: [1, 1],
      origin: [0, 0, slice],
      direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
      frameOfReferenceUID: 'FOR',
    } as never)
  );

let service: InstanceType<typeof CornerstoneViewportService>;

async function open(viewportId: string, orientation?: 'sagittal') {
  if (!service.getCornerstoneViewport(viewportId)) {
    const element = document.createElement('div');
    Object.defineProperties(element, { clientWidth: { value: 100 }, clientHeight: { value: 100 } });
    service.attachElement(viewportId, element);
  }
  const { status } = await service.mount(viewportId, {
    content: { viewportId, source: 'ct', layers: [], view: { orientation } },
    viewportOptions: { viewportId, viewportType: 'planar' },
  } as never);
  expect(status).toBe('committed');
}
const viewport = (viewportId: string) =>
  service.getCornerstoneViewport(viewportId) as PlanarViewport;
const missing = (viewportId: string) => service.getRenderState(viewportId).missingImages;

beforeAll(() => {
  const calls: Record<string, unknown> = {
    createImageData: (width: number, height: number) => ({
      data: new Uint8ClampedArray(width * height * 4),
      width,
      height,
    }),
  };
  const canvas = new Proxy(calls, { get: (target, name: string) => target[name] ?? (() => null) });
  HTMLCanvasElement.prototype.getContext = ((type: string) =>
    type === '2d' ? canvas : null) as never;
  init();
  registerEligibility({ isEligible: () => true, isCollectionShared: () => true });
  volumeLoader.registerVolumeLoader('drawn', cornerstoneStreamingImageVolumeLoader as never);
});
beforeEach(() => {
  metaData.addProvider(provider, 20000);
  jest.spyOn(imageLoadPoolManager, 'addRequest').mockImplementation(() => undefined);
  displaySetRegistry.add('ct', { imageIds, volumeId: VOLUME });
  service = new CornerstoneViewportService({
    services: {
      viewportGridService: { getState: () => ({}) },
      displaySetService: {
        getDisplaySetByUID: (id: string) => ({ displaySetInstanceUID: id }),
        requireRegisteredDisplaySet: () => undefined,
        subscribe: () => ({ unsubscribe: () => undefined }),
        EVENTS: { DISPLAY_SET_UPDATED: 'updated' },
      },
    },
  } as never);
});
afterEach(() => {
  service.destroy();
  displaySetRegistry.remove('ct');
  cache.purgeCache();
  metaData.removeProvider(provider);
  jest.restoreAllMocks();
});

it('does not take the failed volume of an MPR for the images of a stack', async () => {
  await open('mpr', 'sagittal');
  refuseVolume(...imageIds);
  expect(missing('mpr')).toBe('all');

  // The server works again, and the reader goes back to a stack layout.
  service.detachElement('mpr');
  arrive();
  await open('stack');
  // The premise: the viewport draws the images, and still names the volume.
  expect(viewport('stack').getCurrentImageId()).toBe(imageIds[0]);
  expect(viewport('stack').getVolumeIds()).toEqual([VOLUME]);
  expect(missing('stack')).toBeUndefined();

  const load = jest.spyOn(cache.getVolume(VOLUME), 'load');
  service.retryImages('stack');
  expect(load).not.toHaveBeenCalled();
});

it('still tells of the volume that a viewport draws after a turn back to the acquired plane', async () => {
  await open('mpr', 'sagittal');
  refuseVolume(...imageIds);
  // Cornerstone turns the viewport in place, and goes on with the volume.
  await open('mpr');
  expect(missing('mpr')).toBe('all');
});

it('tells only the viewport that draws a volume when its load fails', async () => {
  // The stack has one image in, which the volume takes from the cache.
  arrive(1);
  await open('stack');
  await open('mpr', 'sagittal');
  refuseVolume(imageIds[1], imageIds[2]);
  expect(missing('mpr')).toBe('some');
  expect(missing('stack')).toBeUndefined();
});

it('gives the window level panel the image of a stack, and the volume of an MPR', async () => {
  /** What the panel reads, by id: Jest cannot print a volume. */
  const source = (viewportId: string) => {
    const { volume, imageId } = getLayerSource(viewport(viewportId), 'ct');
    return volume?.volumeId ?? imageId;
  };
  arrive();
  await open('stack');
  expect(source('stack')).toBe(imageIds[0]);

  await open('mpr', 'sagittal');
  expect(source('mpr')).toBe(VOLUME);
  expect(source('stack')).toBe(imageIds[0]);
});
