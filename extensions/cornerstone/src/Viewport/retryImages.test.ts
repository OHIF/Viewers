/**
 * Image volumes that load without some or all of their images, with the real viewport service, the
 * message of the pane and Cornerstone's own volumes and cache. The engine and its viewports need
 * WebGL: a stand-in mounts volumes as Cornerstone's data provider does. The requests of a volume
 * are held back, and each test answers them.
 */
import { createElement, Fragment } from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import {
  cache,
  cornerstoneStreamingImageVolumeLoader,
  Enums,
  eventTarget,
  imageLoader,
  imageLoadPoolManager,
  metaData,
  triggerEvent,
  volumeLoader,
  type Types,
} from '@cornerstonejs/core';
import CornerstoneViewportService from '../services/ViewportService/CornerstoneViewportService';
import { getMissingImages } from '../utils/volumeLoadState';
import ViewportMountStatus from './ViewportMountStatus';

jest.mock('@ohif/ui-next', () => ({
  Button: ({ onClick, children }) =>
    jest.requireActual('react').createElement('button', { onClick }, children),
}));
jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (_key: string, text: string) => text }),
}));
// The findings policy of a pane is not part of this.
jest.mock('@cornerstonejs/tools', () => ({
  ...jest.requireActual('@cornerstonejs/tools'),
  batch: (change: () => void) => {
    change();
    return { ok: true, changed: true };
  },
  context: {
    forViewport: () => ({
      configure: () => true,
      scope: { reset: () => undefined, configure: () => undefined, exclude: () => undefined },
    }),
  },
}));
jest.mock('@cornerstonejs/core', () => {
  const actual = jest.requireActual('@cornerstonejs/core');

  class Viewport {
    type = 'planarNext';
    id: string;
    element: HTMLDivElement;
    defaultOptions = {};
    isDestroyed = false;
    mounts = 0;
    shown: string[] = [];
    constructor({ viewportId, element }) {
      this.id = viewportId;
      this.element = element;
    }
    async load(id: string) {
      const volume = await actual.volumeLoader.createAndCacheVolume(`test:${id}`, {
        imageIds: [0, 1, 2].map(slice => `test:${id}:${slice}`),
      });
      volume.load();
    }
    show(ids: string[]) {
      if (this.isDestroyed) {
        return;
      }
      this.shown = ids;
      this.element.dispatchEvent(
        new CustomEvent(actual.Enums.Events.DISPLAY_SETS_CHANGED, {
          detail: { viewportId: this.id, sourceDisplaySetId: ids[0] },
        })
      );
    }
    async setDisplaySets(...entries: Array<{ displaySetId: string }>) {
      this.mounts++;
      const ids = entries.map(({ displaySetId }) => displaySetId);
      for (const id of ids) {
        await this.load(id);
      }
      this.show(ids);
    }
    async addDisplaySet(id: string) {
      await this.load(id);
      this.show([...this.shown, id]);
    }
    removeDisplaySet = (id: string) => this.show(this.shown.filter(shown => shown !== id));
    getDisplaySets = () => this.shown.map(displaySetId => ({ displaySetId }));
    getVolumeIds = ({ includeSegmentations = false } = {}) => [
      ...this.shown.map(id => `test:${id}`),
      ...(includeSegmentations ? ['test:mask'] : []),
    ];
    getViewState = () => ({});
    getViewReference = () => undefined;
    getViewFraming = () => undefined;
    getDisplaySetAppearance = () => undefined;
    setDisplaySetAppearance = () => undefined;
    setViewState = () => undefined;
    isReferenceViewable = () => false;
    render = () =>
      void this.element.dispatchEvent(new CustomEvent(actual.Enums.Events.IMAGE_RENDERED));
  }

  class Engine {
    static current: Engine;
    id: string;
    hasBeenDestroyed = false;
    viewports = new Map<string, Viewport>();
    constructor(id: string) {
      this.id = id;
      Engine.current = this;
    }
    enableElement(input) {
      this.viewports.set(input.viewportId, new Viewport(input));
    }
    disableElement(id: string) {
      this.viewports.get(id).isDestroyed = true;
      this.viewports.delete(id);
    }
    getViewport = (id: string) => this.viewports.get(id);
    resize = () => undefined;
    destroy = () => (this.hasBeenDestroyed = true);
  }
  return { ...actual, RenderingEngine: Engine, getRenderingEngine: () => Engine.current };
});

// The load options of a streaming volume ask for a WebGL context, which jsdom has not.
HTMLCanvasElement.prototype.getContext = (() => null) as never;
volumeLoader.registerVolumeLoader('test', cornerstoneStreamingImageVolumeLoader as never);

const SIZE = 4;
const provider = (type: string, imageId: string) => {
  if (typeof imageId !== 'string' || !imageId.startsWith('test:')) {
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
        imagePositionPatient: [0, 0, Number(imageId.split(':')[2])],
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
};

type Volume = Types.IImageVolume & {
  cancelLoading(): void;
  successCallback(imageId: string, image: unknown): void;
  errorCallback(imageId: string, permanent: boolean, error: unknown): void;
};
const volumeOf = (series: string) => cache.getVolume(`test:${series}`) as Volume;

/** The images asked for since the last call, as `<series>:<slice>`. */
let requested: string[] = [];
const takeRequests = () => requested.splice(0).sort();

const cacheImage = (series: string, slice: number) =>
  imageLoader.createAndCacheLocalImage(`test:${series}:${slice}`, {
    scalarData: new Uint16Array(SIZE * SIZE).fill(slice + 1),
    dimensions: [SIZE, SIZE],
    spacing: [1, 1],
    origin: [0, 0, slice],
    direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
    frameOfReferenceUID: 'FOR',
  } as never);

/** Answers the slices of a series that a load waits for, and lets the panes show it. */
const deliver = (series: string, ...slices: number[]) =>
  act(async () =>
    slices.forEach(slice =>
      volumeOf(series).successCallback(`test:${series}:${slice}`, cacheImage(series, slice))
    )
  );
const refuse = (series: string, ...slices: number[]) =>
  act(async () =>
    slices.forEach(slice =>
      volumeOf(series).errorCallback(`test:${series}:${slice}`, true, new Error('HTTP 500'))
    )
  );

type StandIn = Types.IViewport & { mounts: number };
let service: InstanceType<typeof CornerstoneViewportService>;

/** Panes with their messages. Each shows the series named for it, the source first. */
async function show(layout: Record<string, string[]>) {
  const elements: Record<string, HTMLDivElement> = {};
  const open = (viewportId: string, [source, ...layers]: string[]) =>
    act(
      async () =>
        void service.mount(viewportId, {
          content: { viewportId, source, layers: layers.map(displaySetId => ({ displaySetId })) },
          viewportOptions: { viewportId, viewportType: 'planar' },
        } as never)
    );
  for (const viewportId of Object.keys(layout)) {
    elements[viewportId] = document.createElement('div');
    service.attachElement(viewportId, elements[viewportId]);
  }
  render(
    createElement(
      Fragment,
      null,
      Object.entries(elements).map(([viewportId, element]) =>
        createElement(
          'section',
          { key: viewportId, 'aria-label': viewportId },
          createElement(ViewportMountStatus, { viewportId, element, service })
        )
      )
    )
  );
  for (const [viewportId, series] of Object.entries(layout)) {
    await open(viewportId, series);
  }
  return { open, elements };
}

const pane = (viewportId: string) => within(screen.getByRole('region', { name: viewportId }));
/** What each pane tells, in the order of the layout. */
const messages = () =>
  screen
    .getAllByRole('region')
    .map(region => within(region).queryByRole('alert')?.textContent.replace('Retry', '') ?? '');
const retry = (viewportId: string) =>
  act(async () => void fireEvent.click(pane(viewportId).getByRole('button', { name: 'Retry' })));
const viewport = (viewportId: string) => service.getCornerstoneViewport(viewportId) as StandIn;

const SOME = 'Some images are not loaded.';
const ALL = 'The images are not loaded.';

beforeEach(() => {
  requested = [];
  metaData.addProvider(provider, 20000);
  jest
    .spyOn(imageLoadPoolManager, 'addRequest')
    .mockImplementation((_request, _type, { volumeId, imageIdIndex }: never) => {
      requested.push(`${(volumeId as string).slice('test:'.length)}:${imageIdIndex}`);
    });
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
  act(() => service.destroy());
  metaData.removeProvider(provider);
  jest.restoreAllMocks();
});

const MPR = { axial: ['ct'], sagittal: ['ct'], coronal: ['ct'] };

it('tells every pane of a volume once, and one retry asks for the failed image alone', async () => {
  await show(MPR);
  expect(messages()).toEqual(['', '', '']);
  await deliver('ct', 0, 1);
  expect(messages()).toEqual(['', '', '']);
  await refuse('ct', 2);
  expect(messages()).toEqual([SOME, SOME, SOME]);

  const volume = volumeOf('ct');
  const requests = ['axial', 'sagittal', 'coronal'].map(id => service.getRenderState(id).requestId);
  takeRequests();
  await retry('sagittal');
  expect(takeRequests()).toEqual(['ct:2']);
  // The panes that were not clicked know that a load runs, so nobody asks twice.
  expect(messages()).toEqual(['', '', '']);

  await deliver('ct', 2);
  expect(messages()).toEqual(['', '', '']);
  expect(volume.loadStatus.loaded).toBe(true);
  // Nothing was mounted, and masks and edits keep their volume.
  expect(volumeOf('ct')).toBe(volume);
  expect(['axial', 'sagittal', 'coronal'].map(id => viewport(id).mounts)).toEqual([1, 1, 1]);
  expect(['axial', 'sagittal', 'coronal'].map(id => service.getRenderState(id).requestId)).toEqual(
    requests
  );
});

it('leaves a way to retry after each failure, from no image to all of them', async () => {
  await show(MPR);
  await refuse('ct', 0, 1, 2);
  expect(service.getRenderState('axial')).toMatchObject({
    status: 'rendered',
    missingImages: 'all',
  });
  expect(messages()).toEqual([ALL, ALL, ALL]);

  takeRequests();
  await retry('axial');
  expect(takeRequests()).toEqual(['ct:0', 'ct:1', 'ct:2']);
  await refuse('ct', 0, 1, 2);
  expect(messages()).toEqual([ALL, ALL, ALL]);

  await retry('coronal');
  await deliver('ct', 0, 2);
  await refuse('ct', 1);
  expect(messages()).toEqual([SOME, SOME, SOME]);

  takeRequests();
  await retry('axial');
  expect(takeRequests()).toEqual(['ct:1']);
  await deliver('ct', 1);
  expect(messages()).toEqual(['', '', '']);
});

it('retries the failed layer of a fusion alone, and leaves panes without it out', async () => {
  await show({ fusion: ['ct', 'pet'], ct: ['ct'], pet: ['pet'] });
  await deliver('ct', 0, 1, 2);
  await refuse('pet', 0, 1, 2);
  // The CT of the fusion is there to see.
  expect(messages()).toEqual([SOME, '', ALL]);

  const healthy = jest.spyOn(volumeOf('ct'), 'load');
  takeRequests();
  await retry('fusion');
  expect(takeRequests()).toEqual(['pet:0', 'pet:1', 'pet:2']);
  expect(healthy).not.toHaveBeenCalled();
  await deliver('pet', 0, 1, 2);
  expect(messages()).toEqual(['', '', '']);
});

it('leaves out the volume of a mask', async () => {
  await show({ axial: ['ct'] });
  await deliver('ct', 0, 1, 2);
  await volumeLoader.createAndCacheVolume('test:mask', { imageIds: ['test:mask:0'] });
  volumeOf('mask').load();
  await refuse('mask', 0);
  expect(messages()).toEqual(['']);
});

it('says nothing of a load that runs or was cancelled, and does not start it again', async () => {
  await show({ axial: ['ct'] });
  await deliver('ct', 0);
  takeRequests();
  act(() => service.retryImages('axial'));
  expect(takeRequests()).toEqual([]);

  await refuse('ct', 1, 2);
  await retry('axial');
  takeRequests();
  act(() => volumeOf('ct').cancelLoading());
  expect(messages()).toEqual(['']);
  act(() => service.retryImages('axial'));
  expect(takeRequests()).toEqual([]);
});

it('belongs to what a pane shows: another series, that series again, and another pane', async () => {
  const { open } = await show({ left: ['ct'], right: ['mr'] });
  await deliver('mr', 0, 1, 2);
  await refuse('ct', 0, 1, 2);
  expect(messages()).toEqual([ALL, '']);

  // The reader opens another series: until it is there, a late click does not load the old one.
  takeRequests();
  const opening = open('left', ['mr']);
  service.retryImages('left');
  await opening;
  expect(takeRequests()).toEqual([]);
  expect(messages()).toEqual(['', '']);
  act(() => service.retryImages('left'));
  expect(takeRequests()).toEqual([]);

  // A mount asks again by itself, and tells again when that fails.
  await open('right', ['ct']);
  expect(takeRequests()).toEqual(['ct:0', 'ct:1', 'ct:2']);
  expect(messages()).toEqual(['', '']);
  await refuse('ct', 0, 1, 2);
  expect(messages()).toEqual(['', ALL]);

  // The retry of a series that left its pane ends without a word there.
  await retry('right');
  await open('right', ['mr']);
  await refuse('ct', 0, 1, 2);
  expect(messages()).toEqual(['', '']);
});

it('reads the images when a load ends, not when a pane draws or its message renders', async () => {
  const { elements } = await show({ axial: ['ct'] });
  await deliver('ct', 0, 1);
  await refuse('ct', 2);
  const read = jest.spyOn(volumeOf('ct'), 'getImageQuality');
  act(() => {
    for (let i = 0; i < 5; i++) {
      elements.axial.dispatchEvent(new CustomEvent(Enums.Events.IMAGE_RENDERED));
      elements.axial.dispatchEvent(new CustomEvent(Enums.Events.NEW_IMAGE));
      elements.axial.dispatchEvent(new Event('error'));
    }
  });
  expect(messages()).toEqual([SOME]);
  expect(read).not.toHaveBeenCalled();
});

it('follows a layer that joins or leaves the pane, also by another caller', async () => {
  const { open } = await show({ axial: ['ct'] });
  await deliver('ct', 0, 1, 2);
  await open('axial', ['ct', 'pet']);
  await refuse('pet', 0, 1, 2);
  expect(messages()).toEqual([SOME]);
  await open('axial', ['ct']);
  expect(messages()).toEqual(['']);
  expect(viewport('axial').mounts).toBe(1);

  await open('axial', ['ct', 'pet']);
  await refuse('pet', 0, 1, 2);
  expect(messages()).toEqual([SOME]);
  act(() => viewport('axial').removeDisplaySet('pet'));
  expect(messages()).toEqual(['']);
});

it('tells of images that the cache dropped, and loads them again', async () => {
  await show({ axial: ['ct'], other: ['mr'] });
  await deliver('ct', 0, 1, 2);
  await deliver('mr', 0, 1, 2);
  await act(async () =>
    [0, 2].forEach(slice => cache.removeImageLoadObject(`test:ct:${slice}`, { force: true }))
  );
  expect(messages()).toEqual([SOME, '']);

  takeRequests();
  await retry('axial');
  expect(takeRequests()).toEqual(['ct:0', 'ct:2']);
  await deliver('ct', 0, 2);
  expect(messages()).toEqual(['', '']);
});

it('tells when the cache dropped every image, and a retry drops the message once they are back', async () => {
  await show({ axial: ['ct'] });
  await deliver('ct', 0, 1, 2);
  const changed = jest.fn();
  service.subscribe(service.EVENTS.RENDER_STATE_CHANGED, changed);
  await act(async () =>
    [0, 1, 2].forEach(slice => cache.removeImageLoadObject(`test:ct:${slice}`, { force: true }))
  );
  // Once for all of them, not for the first and then for the last.
  expect(changed).toHaveBeenCalledTimes(1);
  // The volume itself still records them.
  expect(volumeOf('ct').getImageQuality(0)).toBeDefined();
  expect(messages()).toEqual([ALL]);

  // Another viewer of the images can bring them back, which the volume does not announce.
  await act(async () => [0, 1, 2].forEach(slice => cacheImage('ct', slice)));
  takeRequests();
  await retry('axial');
  expect(takeRequests()).toEqual([]);
  expect(messages()).toEqual(['']);
});

it('takes the word of a volume that holds its voxels itself', () => {
  const own = {
    imageIds: ['own:0', 'own:1'],
    loadStatus: { loading: false },
    voxelManager: {},
    getImageQuality: (index: number) =>
      index ? undefined : Enums.ImageQualityStatus.FULL_RESOLUTION,
  };
  expect(cache.getImageQuality('own:0')).toBeUndefined();
  expect(getMissingImages([own as never])).toBe('some');
});

it('hears of no load after the session of the panes ends', async () => {
  await show({ axial: ['ct'] });
  const end = () =>
    act(() => {
      triggerEvent(eventTarget, Enums.Events.IMAGE_VOLUME_LOADING_COMPLETED, {
        volumeId: 'test:ct',
      });
    });
  const read = jest.spyOn(cache, 'getVolume');
  end();
  expect(read).toHaveBeenCalledWith('test:ct');
  act(() => service.destroy());
  read.mockClear();
  end();
  expect(read).not.toHaveBeenCalled();
});
