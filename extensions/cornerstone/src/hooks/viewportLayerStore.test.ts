/**
 * The store of `useViewportRendering` bounds a layer by the data of the layer
 * that has arrived, as Cornerstone's own events tell it: the images of a
 * layer drawn from its images, whichever image is on display, and the frames
 * of a volume as they stream in. It measures at those events only, never when
 * it is made (in render) and never as the pane scrolls, follows the layers
 * that the pane commits, and stops with its subscription.
 *
 * The images are real images of Cornerstone's cache, and the events are
 * Cornerstone's, on its event target and on the element of a stand-in planar
 * viewport (a `PlanarViewport` by its prototype). Its `getScalarRange` keeps
 * Cornerstone's contract: the image on display for a layer drawn from its
 * images, the frames that arrived for a layer drawn from a volume.
 */
import {
  EVENTS,
  PlanarViewport,
  cache,
  displaySetRegistry,
  eventTarget,
  imageLoader,
  triggerEvent,
} from '@cornerstonejs/core';
import { PubSubService } from '@ohif/core';
import { CORNERSTONE_VIEWPORT_SERVICE_EVENTS } from '../services/ViewportService/CornerstoneViewportService';
import ColorbarService from '../services/ColorbarService';
import { observeViewportLayer } from './viewportLayerStore';

type Range = [number, number];
type Layer = {
  displaySetId: string;
  drawn: 'images' | 'volume';
  imageIds?: string[];
  volumeId?: string;
  voiRange?: { lower: number; upper: number };
};

/** Caches an image of a display set whose values span a range, as a loader does. */
function arrive(imageId: string, [min, max]: Range) {
  imageLoader.createAndCacheLocalImage(imageId, {
    scalarData: new Float32Array([min, max, min, max]),
    dimensions: [2, 2],
    spacing: [1, 1],
  });
}

/** A planar viewport that commits its layers and reads its data as Cornerstone 6 does. */
function makePlanarViewport(viewportId: string, initial: Layer[]) {
  const element = document.createElement('div');
  let layers = [...initial];
  /** The voxel range that each volume knows: the frames that arrived. */
  const volumeRanges = new Map<string, Range | undefined>();
  let imageIndex = 0;
  const find = (displaySetId: string) => layers.find(layer => layer.displaySetId === displaySetId);
  const displaySets = () =>
    layers.map(({ displaySetId }, index) => ({
      displaySetId,
      role: index ? 'overlay' : 'source',
    }));

  const viewport = Object.setPrototypeOf(
    {
      id: viewportId,
      element,
      isDestroyed: false,
      defaultOptions: { background: [0, 0, 0] },
      volumeRanges,
      // Cornerstone gives the volume of a layer only while it draws the layer from it.
      getDisplaySets: () =>
        layers.map(({ displaySetId, drawn, volumeId }) => ({
          displaySetId,
          options: drawn === 'volume' ? { volumeId } : {},
        })),
      getEffectiveDisplaySetAppearance(displaySetId: string) {
        const layer = find(displaySetId);
        return layer && { voiRange: layer.voiRange, opacity: 1 };
      },
      getVOILUTState: (displaySetId: string) =>
        find(displaySetId) && { VOILUTFunction: 'LINEAR', voiLUTSequenceApplied: false },
      getRenderPlan: () =>
        layers.map(({ displaySetId, drawn }, index) => ({
          displaySetId,
          role: index ? 'overlay' : 'source',
          reslice: drawn === 'images' ? 'none' : 'texture3d',
          slab: 0,
          draw: 'webgl',
          backend: 'gpu',
        })),
      getScalarRange: jest.fn((displaySetId: string) => {
        const layer = find(displaySetId);
        if (layer?.drawn === 'images') {
          const image = cache.getImage(layer.imageIds[imageIndex]);
          return image ? [image.minPixelValue, image.maxPixelValue] : undefined;
        }
        return layer && volumeRanges.get(displaySetId);
      }),
      getViewState: () => ({}),
      getSourceDisplaySetId: () => layers[0]?.displaySetId,
      getCurrentImageId: () => layers[0]?.imageIds?.[imageIndex],
      getDisplaySetIdForVolumeId: (volumeId: string) =>
        layers.find(layer => layer.volumeId === volumeId)?.displaySetId,
      setDisplaySetAppearance: jest.fn(),
      render: () => undefined,
      /** Shows another image of the source, as a scroll does. */
      scrollTo(index: number) {
        imageIndex = index;
        triggerEvent(element, EVENTS.NEW_IMAGE, {
          viewportId,
          renderingEngineId: 'engine',
          displaySetId: layers[0].displaySetId,
          sliceIndex: index,
        });
      },
      /** Commits other layers, then fires DISPLAY_SETS_CHANGED. */
      commit(next: Layer[], added: string[]) {
        const before = layers.map(layer => layer.displaySetId);
        layers = next;
        const after = layers.map(layer => layer.displaySetId);
        triggerEvent(element, EVENTS.DISPLAY_SETS_CHANGED, {
          element,
          viewportId,
          renderingEngineId: 'engine',
          displaySets: displaySets(),
          sourceDisplaySetId: after[0],
          added,
          removed: before.filter(id => !after.includes(id)),
          sourceChanged: added.includes(after[0]),
        });
      },
      /** Turns a layer to another plane: Cornerstone draws it from the volume of its images. */
      turn(displaySetId: string, drawn: Layer['drawn']) {
        layers = layers.map(layer =>
          layer.displaySetId === displaySetId ? { ...layer, drawn } : layer
        );
        triggerEvent(element, EVENTS.RENDER_PLAN_CHANGED, { viewportId, displaySetId });
      },
    },
    PlanarViewport.prototype
  );
  return viewport as PlanarViewport & {
    volumeRanges: typeof volumeRanges;
    getScalarRange: jest.Mock;
    setDisplaySetAppearance: jest.Mock;
    scrollTo(index: number): void;
    commit(next: Layer[], added: string[]): void;
    turn(displaySetId: string, drawn: Layer['drawn']): void;
  };
}

/** The live viewport of the pane, as the viewport service gives it. */
class StandInViewportService extends PubSubService {
  viewports = new Map<string, unknown>();
  constructor() {
    super(CORNERSTONE_VIEWPORT_SERVICE_EVENTS);
  }
  getCornerstoneViewport(viewportId: string) {
    return this.viewports.get(viewportId) ?? null;
  }
}

const subscriptions = new Set<() => void>();

function setup(layers: Layer[]) {
  for (const { displaySetId, imageIds } of layers) {
    displaySetRegistry.add(displaySetId, { imageIds: imageIds ?? [] });
  }
  const viewport = makePlanarViewport('pane', layers);
  const cornerstoneViewportService = new StandInViewportService();
  cornerstoneViewportService.viewports.set('pane', viewport);
  const services = { cornerstoneViewportService } as Record<string, unknown>;
  services.colorbarService = new ColorbarService({ services } as never);

  /** A store of a layer of the pane with its subscription, as React makes it. */
  function observe(displaySetId: string) {
    const store = observeViewportLayer(services as never, 'pane', displaySetId);
    const notify = jest.fn();
    const unsubscribe = store.subscribe(notify);
    subscriptions.add(unsubscribe);
    return { store, notify, unsubscribe, bounds: () => store.getSnapshot().pixelValueRange };
  }
  return { viewport, services, cornerstoneViewportService, observe };
}

/** Only the clock is a stand-in, so the wait takes no time. */
const nextFrame = () => jest.advanceTimersByTimeAsync(50);
const pt: Layer = {
  displaySetId: 'pt',
  drawn: 'images',
  imageIds: ['test:pt-1', 'test:pt-2', 'test:pt-3', 'test:pt-4', 'test:pt-5', 'stream:pt-6'],
  voiRange: { lower: 0, upper: 5 },
};

// A loader that delivers an image without caching it: only IMAGE_LOADED tells it.
const streamed = new Map<string, Range>();
imageLoader.registerImageLoader('stream', (imageId: string) => {
  const [min, max] = streamed.get(imageId);
  const pixelData = new Float32Array([min, max, min, max]);
  return {
    promise: Promise.resolve({
      imageId,
      minPixelValue: min,
      maxPixelValue: max,
      rows: 2,
      columns: 2,
      width: 2,
      height: 2,
      numberOfComponents: 1,
      sizeInBytes: pixelData.byteLength,
      getPixelData: () => pixelData,
      imageFrame: {},
    }),
  } as never;
});
const ct: Layer = {
  displaySetId: 'ct',
  drawn: 'volume',
  volumeId: 'cornerstoneStreamingImageVolume:ct',
  voiRange: { lower: -160, upper: 240 },
};

beforeAll(() => jest.useFakeTimers());
afterAll(() => jest.useRealTimers());
afterEach(() => {
  subscriptions.forEach(stop => stop());
  subscriptions.clear();
  displaySetRegistry.remove('pt');
  displaySetRegistry.remove('ct');
  cache.purgeCache();
});

describe('observeViewportLayer', () => {
  it('bounds a layer drawn from its images by the images that arrived, whichever is on display', () => {
    arrive('test:pt-1', [0, 10]);
    arrive('test:pt-2', [0, 50]);
    arrive('test:pt-3', [5, 20]);
    const { viewport, observe } = setup([pt]);

    const layer = observe('pt');
    const bounds = layer.bounds();
    expect(bounds).toEqual({ min: 0, max: 50 });
    // Cornerstone gives the image on display.
    expect(viewport.getScalarRange('pt')).toEqual([0, 10]);

    viewport.scrollTo(2);
    expect(layer.bounds()).toBe(bounds);

    layer.notify.mockClear();
    arrive('test:pt-4', [-5, 80]);
    expect(layer.bounds()).toEqual({ min: -5, max: 80 });
    expect(layer.notify).toHaveBeenCalledTimes(1);

    // An image inside the range, or of another display set, changes nothing.
    arrive('test:pt-5', [1, 2]);
    arrive('test:other', [-1000, 1000]);
    expect(layer.bounds()).toEqual({ min: -5, max: 80 });
    expect(layer.notify).toHaveBeenCalledTimes(1);
    expect(viewport.setDisplaySetAppearance).not.toHaveBeenCalled();
  });

  it('widens the bounds of a layer drawn from its images by an image that a loader delivers uncached', async () => {
    arrive('test:pt-1', [0, 10]);
    const { observe } = setup([pt]);
    const layer = observe('pt');
    expect(layer.bounds()).toEqual({ min: 0, max: 10 });

    streamed.set('stream:pt-6', [-2, 30]);
    await imageLoader.loadImage('stream:pt-6');
    await nextFrame();

    expect(cache.getImage('stream:pt-6')).toBeUndefined();
    expect(layer.bounds()).toEqual({ min: -2, max: 30 });
  });

  it('bounds a volume by its frames as they arrive, measured once per frame of the screen', async () => {
    const { viewport, observe } = setup([ct]);

    const layer = observe('ct');
    // No frame has arrived: the window of the layer bounds it.
    expect(layer.bounds()).toEqual({ min: -160, max: 240 });

    viewport.getScalarRange.mockClear();
    viewport.volumeRanges.set('ct', [-1000, 200]);
    for (let frame = 0; frame < 5; frame++) {
      triggerEvent(eventTarget, EVENTS.IMAGE_VOLUME_MODIFIED, { volumeId: ct.volumeId });
    }
    expect(layer.bounds()).toEqual({ min: -160, max: 240 });
    await nextFrame();
    expect(layer.bounds()).toEqual({ min: -1000, max: 200 });
    expect(viewport.getScalarRange).toHaveBeenCalledTimes(1);

    // The frames of another volume are not the data of the layer.
    viewport.volumeRanges.set('ct', [-1024, 3071]);
    triggerEvent(eventTarget, EVENTS.IMAGE_VOLUME_MODIFIED, { volumeId: 'another:volume' });
    await nextFrame();
    expect(layer.bounds()).toEqual({ min: -1000, max: 200 });

    triggerEvent(eventTarget, EVENTS.IMAGE_VOLUME_LOADING_COMPLETED, { volumeId: ct.volumeId });
    await nextFrame();
    expect(layer.bounds()).toEqual({ min: -1024, max: 3071 });
    expect(viewport.setDisplaySetAppearance).not.toHaveBeenCalled();
  });

  it('names the image on display, and the volume once the cache has it', async () => {
    const { viewport, observe } = setup([pt, ct]);
    const images = observe('pt');
    expect(images.store.getSnapshot().source).toEqual({ imageId: 'test:pt-1' });
    viewport.scrollTo(2);
    expect(images.store.getSnapshot().source).toEqual({ imageId: 'test:pt-3' });

    const layer = observe('ct');
    // Never the image of the series below.
    expect(layer.store.getSnapshot().source).toBeUndefined();
    const volume = { volumeId: ct.volumeId };
    const getVolume = jest.spyOn(cache, 'getVolume').mockReturnValue(volume as never);
    layer.notify.mockClear();
    // The bounds do not change, only the source.
    triggerEvent(eventTarget, EVENTS.IMAGE_VOLUME_MODIFIED, volume);
    await nextFrame();
    expect(layer.store.getSnapshot().source.volume).toBe(volume);
    expect(layer.notify).toHaveBeenCalledTimes(1);
    getVolume.mockRestore();
  });

  it('measures nothing when it is made, and nothing as the pane scrolls', () => {
    arrive('test:pt-1', [0, 10]);
    const { viewport, services, observe } = setup([ct, pt]);
    viewport.volumeRanges.set('ct', [-1024, 3071]);
    const ctLayer = observe('ct');
    const ptLayer = observe('pt');
    viewport.getScalarRange.mockClear();
    ctLayer.notify.mockClear();
    ptLayer.notify.mockClear();
    const reads = jest.spyOn(cache, 'getImage');

    // React makes the store in render, again whenever its inputs change.
    const again = observeViewportLayer(services as never, 'pane', 'ct');
    viewport.scrollTo(1);
    viewport.scrollTo(2);

    expect(viewport.getScalarRange).not.toHaveBeenCalled();
    expect(reads).not.toHaveBeenCalled();
    // Each scroll still gives the consumers a new snapshot.
    expect(ctLayer.notify).toHaveBeenCalledTimes(2);
    expect(ptLayer.notify).toHaveBeenCalledTimes(2);
    expect(again.getSnapshot().pixelValueRange).toEqual({ min: -1024, max: 3071 });
    reads.mockRestore();
  });

  it('starts a store made again for a layer from the range measured last, so it settles at once', () => {
    arrive('test:pt-1', [0, 10]);
    arrive('test:pt-2', [0, 50]);
    const { services, observe } = setup([pt]);
    const first = observe('pt');
    expect(first.bounds()).toEqual({ min: 0, max: 50 });

    // Without memoization React makes a new store each render: the new one
    // starts where the last one measured, and its subscription changes nothing.
    first.unsubscribe();
    const again = observeViewportLayer(services as never, 'pane', 'pt');
    expect(again.getSnapshot().pixelValueRange).toEqual({ min: 0, max: 50 });
    const notify = jest.fn();
    subscriptions.add(again.subscribe(notify));
    expect(notify).not.toHaveBeenCalled();
  });

  it('reads the range once for controls first rendered together and keeps watching until the last one leaves', async () => {
    const { services, viewport } = setup([ct]);
    viewport.volumeRanges.set('ct', [-200, 500]);
    const first = observeViewportLayer(services as never, 'pane', 'ct');
    const second = observeViewportLayer(services as never, 'pane', 'ct');
    const stopFirst = first.subscribe(jest.fn());
    const notify = jest.fn();
    const stopSecond = second.subscribe(notify);
    subscriptions.add(stopFirst);
    subscriptions.add(stopSecond);
    expect(viewport.getScalarRange).toHaveBeenCalledTimes(1);
    expect(second.getSnapshot()).toBe(first.getSnapshot());
    stopFirst();
    notify.mockClear();
    viewport.volumeRanges.set('ct', [-500, 800]);
    triggerEvent(eventTarget, EVENTS.IMAGE_VOLUME_MODIFIED, { volumeId: ct.volumeId });
    await nextFrame();
    expect(notify).toHaveBeenCalledTimes(1);
    expect(second.getSnapshot().pixelValueRange).toEqual({ min: -500, max: 800 });
    expect(viewport.getScalarRange).toHaveBeenCalledTimes(2);
    stopSecond();
    triggerEvent(eventTarget, EVENTS.IMAGE_VOLUME_MODIFIED, { volumeId: ct.volumeId });
    await nextFrame();
    expect(viewport.getScalarRange).toHaveBeenCalledTimes(2);
  });

  it('drops image subscriptions when a layer is removed even if a menu remains mounted', () => {
    const { viewport, observe } = setup([ct, pt]);
    const layer = observe('pt');
    const removed = jest.spyOn(eventTarget, 'removeEventListener');
    try {
      viewport.commit([ct], []);
      expect(removed.mock.calls.map(([event]) => event).sort()).toEqual(
        [EVENTS.IMAGE_LOADED, EVENTS.IMAGE_CACHE_IMAGE_ADDED].sort()
      );
      expect(layer.store.getSnapshot().appearance).toBeUndefined();
    } finally {
      removed.mockRestore();
    }
  });

  it('does not reuse image measurements after the engine replaces a viewport under the same id', () => {
    arrive('test:pt-1', [0, 45]);
    const { observe, cornerstoneViewportService } = setup([pt]);
    const layer = observe('pt');
    expect(layer.bounds()).toEqual({ min: 0, max: 45 });
    cache.purgeCache();
    arrive('test:pt-1', [0, 5]);
    cornerstoneViewportService.viewports.set('pane', makePlanarViewport('pane', [pt]));
    cornerstoneViewportService._broadcastEvent(
      CORNERSTONE_VIEWPORT_SERVICE_EVENTS.VIEWPORT_DATA_CHANGED,
      { viewportId: 'pane' }
    );
    expect(layer.bounds()).toEqual({ min: 0, max: 5 });
    cornerstoneViewportService.viewports.delete('pane');
    cornerstoneViewportService._broadcastEvent(
      CORNERSTONE_VIEWPORT_SERVICE_EVENTS.RENDER_STATE_CHANGED,
      { viewportId: 'pane', status: 'empty' }
    );
    expect(layer.store.getSnapshot().viewport).toBeUndefined();
  });

  it('falls back to the window while the incoming dimension group has no range', () => {
    const { viewport, observe } = setup([ct]);
    viewport.volumeRanges.set('ct', [-1024, 3071]);
    const layer = observe('ct');
    viewport.volumeRanges.delete('ct');
    triggerEvent(viewport.element, EVENTS.VIEWPORT_DIMENSION_GROUP_CHANGED, { viewportId: 'pane' });
    expect(layer.bounds()).toEqual({ min: ct.voiRange.lower, max: ct.voiRange.upper });
  });

  it('follows the layers that the pane commits', () => {
    arrive('test:pt-1', [0, 10]);
    const { viewport, observe } = setup([ct, pt]);
    viewport.volumeRanges.set('ct', [-1024, 3071]);
    const layer = observe('pt');
    expect(layer.bounds()).toEqual({ min: 0, max: 10 });

    // The pane drops the PT: it has no bounds of its own, and no window.
    viewport.commit([ct], []);
    expect(layer.store.getSnapshot().appearance).toBeUndefined();
    expect(layer.bounds()).toEqual({ min: 0, max: 255 });

    // The PT comes back with data that loaded again (another scaling): measured afresh.
    cache.purgeCache();
    arrive('test:pt-1', [0, 4]);
    viewport.commit([ct, pt], ['pt']);
    expect(layer.bounds()).toEqual({ min: 0, max: 4 });
  });

  it('measures again when the layer turns to be drawn from a volume', () => {
    arrive('test:pt-1', [0, 10]);
    arrive('test:pt-2', [0, 50]);
    const { viewport, observe } = setup([pt]);
    const layer = observe('pt');
    expect(layer.bounds()).toEqual({ min: 0, max: 50 });

    // A reformat: Cornerstone draws the PT from the volume of its images.
    viewport.volumeRanges.set('pt', [0, 60]);
    viewport.turn('pt', 'volume');
    expect(layer.bounds()).toEqual({ min: 0, max: 60 });
  });

  it('stops following the data of the layer when its subscription ends', async () => {
    arrive('test:pt-1', [0, 10]);
    const { viewport, observe } = setup([ct, pt]);
    const ctLayer = observe('ct');
    const ptLayer = observe('pt');
    const removed = jest.spyOn(eventTarget, 'removeEventListener');

    ctLayer.unsubscribe();
    ptLayer.unsubscribe();
    viewport.getScalarRange.mockClear();
    triggerEvent(eventTarget, EVENTS.IMAGE_VOLUME_MODIFIED, { volumeId: ct.volumeId });
    arrive('test:pt-2', [-50, 500]);
    viewport.scrollTo(1);
    await nextFrame();

    expect(viewport.getScalarRange).not.toHaveBeenCalled();
    expect(ctLayer.notify).not.toHaveBeenCalled();
    expect(ptLayer.bounds()).toEqual({ min: 0, max: 10 });
    // The volume events of each store, and the image events of the PT.
    expect(removed.mock.calls.map(([event]) => event).sort()).toEqual(
      [
        EVENTS.IMAGE_VOLUME_MODIFIED,
        EVENTS.IMAGE_VOLUME_LOADING_COMPLETED,
        EVENTS.IMAGE_VOLUME_MODIFIED,
        EVENTS.IMAGE_VOLUME_LOADING_COMPLETED,
        EVENTS.IMAGE_LOADED,
        EVENTS.IMAGE_CACHE_IMAGE_ADDED,
      ].sort()
    );
    removed.mockRestore();
  });
});
