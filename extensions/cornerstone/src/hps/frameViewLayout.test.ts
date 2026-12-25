/**
 * Frame View from the layout menu to the images on display: the protocol, the grid, the viewport
 * service, the synchronizer and Cornerstone's own viewports, on the CPU. Only the images and React
 * are stand-ins. `render` does what the grid component does with a change of the grid.
 */
import { HangingProtocolService, ViewportGridService } from '@ohif/core';
import {
  cache,
  cornerstoneStreamingDynamicImageVolumeLoader,
  cornerstoneStreamingImageVolumeLoader,
  displaySetRegistry,
  Enums,
  imageLoader,
  init,
  metaData,
  setRenderBackend,
  utilities as csUtils,
  volumeLoader,
  type PlanarViewport,
} from '@cornerstonejs/core';
import { utilities as csToolsUtilities } from '@cornerstonejs/tools';

import CornerstoneViewportService from '../services/ViewportService/CornerstoneViewportService';
import { registerEligibility } from '../services/ViewportService/scope';
import SyncGroupService from '../services/SyncGroupService';
import { useLutPresentationStore } from '../stores/useLutPresentationStore';
import { usePositionPresentationStore } from '../stores/usePositionPresentationStore';
import { createFrameViewSynchronizer } from '../synchronizers/frameViewSynchronizer';
import { createFrameViewImage, frameView } from './frameView';

const SIZE = 8;
const PLACES = Array.from({ length: 16 }, (_, place) => place);

// jsdom draws nothing. Cornerstone needs a context to draw on.
const contexts = new WeakMap<HTMLCanvasElement, unknown>();
HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, type: string) {
  if (type === '2d' && !contexts.has(this)) {
    const getImageData = (...args: number[]) => {
      const [width, height] = args.slice(-2);
      return { width, height, data: new Uint8ClampedArray(width * height * 4) };
    };
    const known = { canvas: this, getImageData, createImageData: getImageData };
    contexts.set(this, new Proxy(known, { get: (own, key) => own[key] ?? (() => undefined) }));
  }
  return type === '2d' ? contexts.get(this) : null;
} as never;

/**
 * `strip:<series>:<image>`, with images counted from 1 as the reader sees them. The images of `ct`
 * and `mr` run from the head down, those of `4d` from the feet up, in two time points.
 */
const imageIdsOf = (series: string, count: number) =>
  Array.from({ length: count }, (_, index) => `strip:${series}:${index + 1}`);
const numberOf = (imageId: string | undefined) => Number(imageId?.split(':')[2]);
const SLICES_4D = 40;

metaData.addProvider((type: string, imageId: string) => {
  if (typeof imageId !== 'string' || !imageId.startsWith('strip:')) {
    return;
  }
  const is4D = imageId.startsWith('strip:4d');
  const index = numberOf(imageId) - 1;
  switch (type) {
    case 'imagePlaneModule':
      return {
        rows: SIZE,
        columns: SIZE,
        rowCosines: [1, 0, 0],
        columnCosines: [0, 1, 0],
        imageOrientationPatient: [1, 0, 0, 0, 1, 0],
        imagePositionPatient: [0, 0, is4D ? index % SLICES_4D : -index],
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
      return { modality: 'CT', seriesInstanceUID: imageId.split(':')[1] };
    case 'TemporalPositionIdentifier':
      return is4D ? 1 + Math.floor(index / SLICES_4D) : undefined;
  }
}, 10000);

/** The images that no decoder can read. */
const unreadable = new Set<string>();
/** Every image that was asked for, in order. */
const requested: string[] = [];

imageLoader.registerImageLoader('strip', (imageId: string) => {
  requested.push(imageId);
  const pixels = new Uint16Array(SIZE * SIZE);
  const image = {
    imageId,
    rows: SIZE,
    columns: SIZE,
    width: SIZE,
    height: SIZE,
    rowPixelSpacing: 1,
    columnPixelSpacing: 1,
    sliceThickness: 1,
    slope: 1,
    intercept: 0,
    windowCenter: 1,
    windowWidth: 2,
    minPixelValue: 0,
    maxPixelValue: 1,
    color: false,
    rgba: false,
    numberOfComponents: 1,
    invert: false,
    photometricInterpretation: 'MONOCHROME2',
    dataType: 'Uint16Array',
    sizeInBytes: pixels.byteLength,
    getPixelData: () => pixels,
    getCanvas: () => document.createElement('canvas'),
    voxelManager: csUtils.VoxelManager.createImageVoxelManager({
      width: SIZE,
      height: SIZE,
      numberOfComponents: 1,
      scalarData: pixels,
    }),
  };
  const promise = Promise.resolve().then(() => {
    if (unreadable.has(imageId)) {
      throw new Error(`${imageId} does not decode`);
    }
    return image;
  });
  return { promise } as never;
});

const singleViewport = (id: string, viewportId: string, orientation?: string) => ({
  id,
  protocolMatchingRules: [],
  displaySetSelectors: { first: { seriesMatchingRules: [] } },
  stages: [
    {
      id: 'single',
      name: 'single',
      viewportStructure: { layoutType: 'grid', properties: { rows: 1, columns: 1 } },
      viewports: [
        {
          viewportOptions: { viewportId, toolGroupId: 'default', orientation },
          displaySets: [{ id: 'first' }],
        },
      ],
    },
  ],
});

const study = { StudyInstanceUID: 'study' };

/**
 * Lets every image load, every scroll arrive and every volume get ready. Only the clock is a
 * stand-in, so the wait takes no time.
 */
const settle = () => jest.advanceTimersByTimeAsync(100);

let destroy: () => void;

async function openStudy(series: Array<[id: string, images: number]>, protocolId = 'single') {
  const displaySets = series.map(([displaySetInstanceUID, images], index) => {
    const imageIds = imageIdsOf(displaySetInstanceUID, images);
    const dynamicVolumeInfo = csUtils.getDynamicVolumeInfo(imageIds);
    const { isDynamicVolume } = dynamicVolumeInfo;
    return {
      ...study,
      displaySetInstanceUID,
      SeriesInstanceUID: displaySetInstanceUID,
      SeriesNumber: index + 1,
      Modality: 'CT',
      imageIds,
      numImageFrames: images,
      instances: [],
      dynamicVolumeInfo,
      ...(isDynamicVolume && {
        isDynamicVolume,
        volumeId: `cornerstoneStreamingDynamicImageVolume:${displaySetInstanceUID}`,
      }),
    };
  });
  const byId = new Map(displaySets.map(item => [item.displaySetInstanceUID, item]));
  displaySets.forEach(item =>
    displaySetRegistry.add(item.displaySetInstanceUID as never, item as never)
  );

  const services = {
    displaySetService: {
      EVENTS: {},
      subscribe: () => ({ unsubscribe: () => undefined }),
      getDisplaySetByUID: (id: string) => byId.get(id),
      getActiveDisplaySets: () => displaySets,
      requireRegisteredDisplaySet: (id: string) => byId.get(id),
    },
    customizationService: { hasCustomization: () => false, getCustomization: () => undefined },
    toolGroupService: {
      addViewportToToolGroup: () => undefined,
      removeViewportFromToolGroup: () => undefined,
    },
  } as unknown as AppTypes.Services;
  const servicesManager = { services } as unknown as AppTypes.ServicesManager;
  const viewports = new CornerstoneViewportService(servicesManager);
  const syncGroups = new SyncGroupService(servicesManager);
  const grid = new ViewportGridService({ servicesManager });
  const protocols = new HangingProtocolService(
    { run: () => undefined, runCommand: () => undefined } as never,
    servicesManager as never
  );
  Object.assign(services, {
    cornerstoneViewportService: viewports,
    syncGroupService: syncGroups,
    viewportGridService: grid,
    hangingProtocolService: protocols,
  });
  // As the extension does when it registers.
  syncGroups.registerCustomSynchronizer('frameview', id =>
    createFrameViewSynchronizer(id, services)
  );
  protocols.addCustomAttribute(
    'frameViewImage',
    'The image that a viewport of Frame View opens on',
    createFrameViewImage(servicesManager)
  );
  const removeScopeKey = registerEligibility(grid);
  const { getPresentationId } = usePositionPresentationStore.getState();
  grid.addPresentationIdProvider('positionPresentationId', getPresentationId as never);

  const elements = new Map<string, HTMLDivElement>();
  const render = () => {
    const { viewports: panes } = grid.getState();
    for (const viewportId of viewports.getViewportIds()) {
      if (!panes.has(viewportId)) {
        viewports.detachElement(viewportId);
        elements.delete(viewportId);
      }
    }
    for (const [viewportId, pane] of panes) {
      if (!elements.has(viewportId)) {
        const element = document.createElement('div');
        Object.defineProperties(element, {
          clientWidth: { value: 100 },
          clientHeight: { value: 100 },
        });
        elements.set(viewportId, element);
        viewports.attachElement(viewportId, element);
      }
      if (pane.content) {
        void viewports
          .mount(viewportId, {
            content: pane.content,
            displaySets: pane.displaySetInstanceUIDs.map(id => byId.get(id)) as never,
            viewportOptions: pane.viewportOptions,
            displaySetOptions: pane.displaySetOptions as never,
          })
          .then(({ status }) => {
            if (status === 'committed' || status === 'unchanged') {
              grid.markViewportReady(viewportId, pane.content);
            }
          });
      }
    }
  };
  grid.subscribe(grid.EVENTS.GRID_STATE_CHANGED, render);

  protocols.addProtocol('single', singleViewport('single', 'default') as never);
  protocols.addProtocol(
    'sagittal',
    singleViewport('sagittal', 'mpr-sagittal', 'sagittal') as never
  );
  protocols.addProtocol(frameView.id, frameView);
  protocols.run({ studies: [study], displaySets, activeStudy: study } as never, protocolId);
  await settle();

  destroy = () => {
    syncGroups.destroy();
    viewports.destroy();
    removeScopeKey();
    series.forEach(([id]) => displaySetRegistry.remove(id as never));
  };

  const idAt = (place: number) => [...grid.getState().viewports.keys()][place];
  const viewportAt = (place: number) =>
    viewports.getCornerstoneViewport(idAt(place)) as PlanarViewport;
  return {
    grid,
    viewports,
    idAt,
    viewportAt,
    openProtocol: async (protocolId: string) => {
      protocols.setProtocol(protocolId);
      await settle();
    },
    openFrameView: async (stageId?: string) => {
      protocols.setProtocol(frameView.id, stageId ? { stageId } : undefined);
      await settle();
    },
    scroll: async (place: number, delta: number) => {
      await viewportAt(place).scroll(delta);
      await settle();
    },
    turn: async (place: number, orientation: 'acquisition' | 'sagittal') => {
      grid.update(idAt(place), { view: { orientation } });
      await settle();
    },
    /** The image that each viewport has on display, NaN where a slice crosses the images. */
    images: () =>
      [...grid.getState().viewports.keys()].map((_, place) =>
        numberOf(viewportAt(place).getViewReference().referencedImageId)
      ),
    statuses: () => PLACES.map(place => viewports.getRenderState(idAt(place)).status),
  };
}

/** The images of a strip that starts at `first`. */
const from = (first: number, count = PLACES.length) =>
  Array.from({ length: count }, (_, place) => first + place);
const except = (images: number[], ...places: number[]) =>
  images.filter((_, place) => !places.includes(place));

beforeAll(async () => {
  await init({});
  setRenderBackend(Enums.RenderBackends.CPU);
  volumeLoader.registerUnknownVolumeLoader(cornerstoneStreamingImageVolumeLoader as never);
  volumeLoader.registerVolumeLoader(
    'cornerstoneStreamingDynamicImageVolume',
    cornerstoneStreamingDynamicImageVolumeLoader as never
  );
  jest.useFakeTimers();
});
afterAll(() => jest.useRealTimers());

beforeEach(() => {
  // It loads the neighbours of an image ahead, which no test here is about.
  jest.spyOn(csToolsUtilities.stackContextPrefetch, 'enable').mockImplementation(() => undefined);
});

afterEach(() => {
  destroy?.();
  cache.purgeCache();
  unreadable.clear();
  requested.length = 0;
  usePositionPresentationStore.getState().clearPositionPresentationStore();
  useLutPresentationStore.getState().clearLutPresentationStore();
  jest.restoreAllMocks();
});

it('continues from the image on display and scrolls as one strip', async () => {
  const { openFrameView, images, scroll } = await openStudy([['ct', 60]]);
  await scroll(0, 30);
  await openFrameView();
  expect(images()).toEqual(from(31));
  await scroll(0, 1);
  expect(images()).toEqual(from(32));
  await scroll(9, -3);
  expect(images()).toEqual(from(29));
});

describe('a viewport turned to another plane', () => {
  const SIXTH = 5;

  it('opens in the middle of its plane and leaves the strip where it is', async () => {
    const { openFrameView, images, scroll, turn, viewportAt } = await openStudy([['ct', 60]]);
    await scroll(0, 30);
    await openFrameView();
    await turn(SIXTH, 'sagittal');
    expect(viewportAt(SIXTH).isInAcquisitionPlane()).toBe(false);
    expect(viewportAt(SIXTH).getSliceIndex()).toBe(SIZE / 2);
    expect(except(images(), SIXTH)).toEqual(except(from(31), SIXTH));
  });

  it('leaves the strip where it is also when it is the first one', async () => {
    const { openFrameView, images, scroll, turn } = await openStudy([['ct', 60]]);
    await scroll(0, 30);
    await openFrameView();
    await turn(0, 'sagittal');
    expect(except(images(), 0)).toEqual(except(from(31), 0));
  });

  it('scrolls alone, and the strip scrolls without it', async () => {
    const { openFrameView, images, scroll, turn, viewportAt } = await openStudy([['ct', 60]]);
    await scroll(0, 30);
    await openFrameView();
    await turn(SIXTH, 'sagittal');
    await scroll(SIXTH, 2);
    expect(except(images(), SIXTH)).toEqual(except(from(31), SIXTH));
    await scroll(0, 1);
    expect(except(images(), SIXTH)).toEqual(except(from(32), SIXTH));
    expect(viewportAt(SIXTH).getSliceIndex()).toBe(SIZE / 2 + 2);
  });

  // It then draws from a volume, which counts its slices from the other end of the series.
  it('is in the strip again when it is turned back', async () => {
    const { openFrameView, images, scroll, turn } = await openStudy([['mr', 60]]);
    await scroll(0, 30);
    await openFrameView();
    await turn(SIXTH, 'sagittal');
    await turn(SIXTH, 'acquisition');
    expect(images()).toEqual(from(31));
    await scroll(SIXTH, 1);
    const [first] = images();
    expect(images()).toEqual(from(first));
    await scroll(0, 4);
    expect(images()).toEqual(from(first + 4));
  });
});

const openTwoSeries = async () => {
  const study = await openStudy([
    ['ct', 60],
    ['mr', 60],
  ]);
  await study.openFrameView();
  return {
    ...study,
    open: async (place: number, view?: AppTypes.ViewportGrid.ViewportView) => {
      await study.grid.open(study.idAt(place), 'mr', { view });
      await settle();
    },
  };
};
const finding = { initialViewReference: { referencedImageId: 'strip:mr:40' } as never };

describe('a series in some of the viewports', () => {
  it('starts at its first image where nothing else shows it', async () => {
    const { images, open } = await openTwoSeries();
    await open(5);
    expect(images()).toEqual([...from(1, 5), 1, ...from(7, 10)]);
  });

  it('opens beside the viewport that shows it', async () => {
    const { images, open, scroll } = await openTwoSeries();
    await open(0);
    await scroll(0, 9);
    await open(5);
    expect(images()).toEqual([10, ...from(2, 4), 15, ...from(7, 10)]);
  });

  it('opens beside the next viewport when the first one is turned to another plane', async () => {
    const { images, open, scroll, turn } = await openTwoSeries();
    await open(0);
    await open(5);
    await turn(0, 'sagittal');
    await scroll(5, 10);
    await open(9);
    expect([images()[5], images()[9]]).toEqual([16, 20]);
  });

  it.each([
    ['later', 5, 0, [35, ...from(2, 4), 40, ...from(7, 10)]],
    ['earlier', 0, 5, [40, ...from(2, 4), 45, ...from(7, 10)]],
  ])(
    'stays at the finding that it opened at in the %s viewport',
    async (_, at, other, expected) => {
      const { images, open } = await openTwoSeries();
      await open(other);
      await open(at, finding);
      expect(images()).toEqual(expected);
    }
  );

  it('follows the reader away from the finding', async () => {
    const { images, open, scroll } = await openTwoSeries();
    await open(5, finding);
    await scroll(5, 3);
    await open(0);
    expect([images()[0], images()[5]]).toEqual([1, 6]);
  });
});

describe('an unreadable image', () => {
  it('fails no viewport when the strip stands elsewhere', async () => {
    const { openFrameView, images, scroll, statuses } = await openStudy([['ct', 60]]);
    await scroll(0, 30);
    cache.purgeCache();
    imageIdsOf('ct', 16).forEach(imageId => unreadable.add(imageId));
    await openFrameView();
    expect(statuses()).not.toContain('failed');
    expect(images()).toEqual(from(31));
  });

  it('fails no viewport when the strip comes back from another plane', async () => {
    const { openFrameView, openProtocol, images, scroll, statuses, viewportAt } = await openStudy([
      ['ct', 60],
    ]);
    // The strip has one position to come back to, that of its first viewport.
    await scroll(0, 30);
    await openProtocol('sagittal');
    expect(viewportAt(0).isInAcquisitionPlane()).toBe(false);
    cache.purgeCache();
    imageIdsOf('ct', 16).forEach(imageId => unreadable.add(imageId));
    await openFrameView();
    expect(statuses()).not.toContain('failed');
    expect(images()).toEqual(from(31));
  });

  it('fails a finding only until the viewports of its series move on', async () => {
    const { images, open, scroll, statuses } = await openTwoSeries();
    await open(0);
    unreadable.add('strip:mr:40');
    await open(5, finding);
    expect(statuses()[5]).toBe('failed');
    // The reader has left the finding, also when its image can be read by now.
    unreadable.clear();
    await scroll(0, 1);
    expect(statuses()[5]).not.toBe('failed');
    expect([images()[0], images()[5]]).toEqual([2, 7]);
  });

  it('fails a viewport only until another one opens the series', async () => {
    const { images, open, scroll, statuses } = await openTwoSeries();
    await open(0);
    await scroll(0, 9);
    cache.purgeCache();
    unreadable.add('strip:mr:1');
    await open(2);
    await open(9);
    expect([statuses()[2], statuses()[9]]).toEqual(['failed', 'failed']);

    unreadable.clear();
    await open(5);
    expect([0, 2, 5, 9].map(place => images()[place])).toEqual([10, 12, 15, 19]);
  });

  it('fails a viewport for as long as only another series moves', async () => {
    const { grid, idAt, openFrameView, scroll, viewports } = await openStudy([
      ['ct', 60],
      ['mr', 60],
    ]);
    unreadable.add('strip:ct:3');
    await openFrameView();
    const { requestId, status } = viewports.getRenderState(idAt(2));
    expect(status).toBe('failed');
    await grid.open(idAt(0), 'mr');
    await settle();
    await scroll(0, 1);
    expect(viewports.getRenderState(idAt(2))).toMatchObject({ requestId, status });
  });

  it('fails the viewport that should show it, until the strip moves on', async () => {
    const { openFrameView, images, scroll, statuses } = await openStudy([['ct', 60]]);
    unreadable.add('strip:ct:3');
    await openFrameView();
    expect(statuses().map(status => status === 'failed')).toEqual(PLACES.map(place => place === 2));
    await scroll(0, 3);
    expect(statuses()).not.toContain('failed');
    expect(images()).toEqual(from(4));
    await scroll(2, 1);
    expect(images()).toEqual(from(5));
  });
});

it('loads no image that it does not show', async () => {
  const { openFrameView, scroll } = await openStudy([['ct', 60]]);
  await scroll(0, 30);
  cache.purgeCache();
  requested.length = 0;
  await openFrameView();
  expect(requested.map(numberOf).sort((a, b) => a - b)).toEqual(from(31));
});

it('keeps the place of the strip when its size changes', async () => {
  const { openFrameView, images, scroll } = await openStudy([['ct', 60]]);
  await openFrameView('3x3');
  expect(images()).toEqual(from(1, 9));
  await openFrameView('3x2');
  await scroll(0, 3);
  expect(images()).toEqual(from(4, 6));
  await openFrameView('3x3');
  expect(images()).toEqual(from(4, 9));
});

describe('a 4D series that is stored from the feet up', () => {
  it('opens on its first images', async () => {
    const { images, scroll } = await openStudy([['4d', 2 * SLICES_4D]], frameView.id);
    expect(images()).toEqual(from(1));
    await scroll(3, -2);
    expect(images()).toEqual(from(3));
  });

  it('continues from the image on display', async () => {
    const { images, openFrameView } = await openStudy([['4d', 2 * SLICES_4D]]);
    const [first] = images();
    await openFrameView();
    expect(images()).toEqual(from(first));
  });
});
