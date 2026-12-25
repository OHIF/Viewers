import {
  EVENTS,
  PlanarViewport,
  StreamingDynamicImageVolume,
  VolumeViewport3D,
  cache,
  displaySetRegistry,
  eventTarget,
} from '@cornerstonejs/core';
import type { Types } from '@cornerstonejs/core';

type ImageViewport = PlanarViewport | VolumeViewport3D;
type ScalarRange = [number, number];
type ValueRange = { min: number; max: number };

/** The bounds of a layer that has neither data nor a window yet. */
const NO_RANGE: ValueRange = { min: 0, max: 255 };

/**
 * The range of the data of each layer that a native event measured last, by
 * viewport instance. A store made again for a layer starts from it, so no
 * range is measured in render, and it goes with its viewport.
 */
const measuredRanges = new WeakMap<ImageViewport, Map<string, ScalarRange>>();

function isFiniteRange(range: readonly number[] | undefined): range is ScalarRange {
  return !!range && Number.isFinite(range[0]) && Number.isFinite(range[1]) && range[0] <= range[1];
}

function union(a: ScalarRange | undefined, b: ScalarRange | undefined): ScalarRange | undefined {
  return a && b ? [Math.min(a[0], b[0]), Math.max(a[1], b[1])] : (a ?? b);
}

/**
 * Whether Cornerstone draws a layer from its images, as a stack. It then gives
 * the range of the image on display (`getScalarRange`); for a layer drawn from
 * a volume it gives the range of the frames of the volume that have arrived.
 */
function isDrawnFromImages(viewport: ImageViewport, displaySetId: string): boolean {
  return (
    viewport instanceof PlanarViewport &&
    viewport
      .getRenderPlan()
      .some(layer => layer.displaySetId === displaySetId && layer.reslice === 'none')
  );
}

/**
 * The range of the values of the images of a display set that have arrived:
 * the extent of a layer drawn from its images, whichever image is on display.
 * The images in the cache are read once, when the tracking starts; each image
 * that arrives after widens the range.
 */
function trackArrivedImages(displaySetId: string, onWiden: () => void) {
  const imageIds = new Set(displaySetRegistry.get(displaySetId)?.imageIds ?? []);
  let range: ScalarRange | undefined;

  function include(next: readonly number[] | undefined): boolean {
    if (!isFiniteRange(next) || (range && range[0] <= next[0] && next[1] <= range[1])) {
      return false;
    }
    range = union(range, [next[0], next[1]]);
    return true;
  }
  function add(image: Types.IImage | undefined): boolean {
    return (
      !!image && imageIds.has(image.imageId) && include([image.minPixelValue, image.maxPixelValue])
    );
  }

  imageIds.forEach(imageId => add(cache.getImage(imageId)));
  const onLoaded = (evt: Types.EventTypes.ImageLoadedEvent) => {
    if (add(evt.detail.image)) {
      onWiden();
    }
  };
  const onCached = (evt: Types.EventTypes.ImageCacheImageAddedEvent) => {
    if (add(evt.detail.image?.image)) {
      onWiden();
    }
  };
  eventTarget.addEventListener(EVENTS.IMAGE_LOADED, onLoaded);
  eventTarget.addEventListener(EVENTS.IMAGE_CACHE_IMAGE_ADDED, onCached);

  return {
    getRange: () => range,
    include,
    stop() {
      eventTarget.removeEventListener(EVENTS.IMAGE_LOADED, onLoaded);
      eventTarget.removeEventListener(EVENTS.IMAGE_CACHE_IMAGE_ADDED, onCached);
    },
  };
}

/** Where a pane has the pixels of a layer from. */
export type LayerSource = {
  volume?: Types.IImageVolume;
  /** The dimension group of a 4D volume that the pane shows. */
  group?: number;
  /** The image on display, of a layer without a volume. */
  imageId?: string;
};

/** Select by mounted layer identity. Never substitute the base image for a missing fusion layer. */
export function getLayerSource(
  viewport: ImageViewport | undefined,
  displaySetId: string
): LayerSource | undefined {
  // Set only while the layer is drawn from its volume. `getVolumeIds` also names the cached volume
  // of a stack, which can lack images that this pane shows.
  const volumeId = viewport
    ?.getDisplaySets({ includeSegmentations: false })
    .find(layer => layer.displaySetId === displaySetId)?.options.volumeId;
  if (volumeId) {
    const volume = cache.getVolume(volumeId);
    return (
      volume && {
        volume,
        group:
          volume instanceof StreamingDynamicImageVolume
            ? (viewport.getViewState().dimensionGroupNumber ?? volume.dimensionGroupNumber)
            : undefined,
      }
    );
  }
  if (viewport instanceof PlanarViewport && viewport.getSourceDisplaySetId() === displaySetId) {
    const imageId = viewport.getCurrentImageId();
    return imageId ? { imageId } : undefined;
  }
}

function sameSource(a: LayerSource | undefined, b: LayerSource | undefined): boolean {
  return a?.volume === b?.volume && a?.group === b?.group && a?.imageId === b?.imageId;
}

/** Runs a callback at the next frame, to measure once for the many events of a frame. */
function nextFrame(callback: () => void) {
  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(callback);
  } else {
    setTimeout(callback, 16);
  }
}

type LayerStore = ReturnType<typeof createLayerStore>;
type ActiveLayer = {
  store: LayerStore;
  listeners: Set<() => void>;
  stop: () => void;
};

// Several controls can watch a single layer. Share its cache scan, native
// listeners and measurements only while at least one of them is mounted.
const activeLayers = new WeakMap<AppTypes.Services, Map<string, ActiveLayer>>();

/**
 * One image layer of a pane as a store for `useSyncExternalStore`, the store
 * of `useViewportRendering`. Cornerstone returns a fresh appearance object on
 * every read: the snapshot is read again at the native events of the pane,
 * never polled.
 *
 * `pixelValueRange` spans the data of the layer that has arrived, not the
 * image on display: the frames of its volume, or the images of a layer drawn
 * from its images. It grows while the data loads and follows the dimension
 * group of a dynamic volume. Before any data has arrived it is the window of
 * the layer, and a layer that the pane does not draw has none of its own. It
 * is measured only at the events that change it, never in render and never as
 * the pane scrolls, and the store never writes to the layer.
 *
 * `source` is read at the same events. Read it here and not from the viewport
 * in render: the viewport stays the same object when it shows another image or
 * dimension group, so the React Compiler would keep the first answer.
 */
export function observeViewportLayer(
  services: AppTypes.Services,
  viewportId: string,
  displaySetId: string
) {
  const key = JSON.stringify([viewportId, displaySetId]);
  // React can render several controls before any of them subscribes. A render
  // may read a live snapshot, but only a subscription can create a live entry.
  let store =
    activeLayers.get(services)?.get(key)?.store ??
    createLayerStore(services, viewportId, displaySetId);
  return {
    getSnapshot: () => store.getSnapshot(),
    subscribe(notify: () => void) {
      let layers = activeLayers.get(services);
      if (!layers) {
        layers = new Map();
        activeLayers.set(services, layers);
      }
      const listener = () => notify();
      let current = layers.get(key);
      if (current) {
        store = current.store;
        current.listeners.add(listener);
      } else {
        const listeners = new Set([listener]);
        const stop = store.subscribe(() => listeners.forEach(update => update()));
        current = { store, listeners, stop };
        layers.set(key, current);
      }
      return () => {
        if (current.listeners.delete(listener) && !current.listeners.size) {
          current.stop();
          layers.delete(key);
        }
      };
    },
  };
}

function createLayerStore(
  { cornerstoneViewportService, colorbarService }: AppTypes.Services,
  viewportId: string,
  displaySetId: string
) {
  const getViewport = (): ImageViewport | undefined => {
    const viewport = viewportId && cornerstoneViewportService.getCornerstoneViewport(viewportId);
    return viewport instanceof PlanarViewport || viewport instanceof VolumeViewport3D
      ? viewport
      : undefined;
  };
  let bounds = NO_RANGE;

  /** The same object while the bounds stay, for the memoization of the consumers. */
  function boundsOf(range: ScalarRange | undefined, voiRange: Types.VOIRange | undefined) {
    const [min, max] =
      range ?? (voiRange ? [voiRange.lower, voiRange.upper] : [NO_RANGE.min, NO_RANGE.max]);
    if (min !== bounds.min || max !== bounds.max) {
      bounds = { min, max };
    }
    return bounds;
  }

  function read() {
    const viewport = getViewport();
    const appearance = displaySetId && viewport?.getEffectiveDisplaySetAppearance(displaySetId);
    return {
      displaySetId,
      viewport,
      appearance,
      volumeAppearance:
        viewport instanceof VolumeViewport3D
          ? viewport.getEffectiveDisplaySetAppearance(displaySetId)
          : undefined,
      voi: appearance && viewport.getVOILUTState(displaySetId),
      pixelValueRange: boundsOf(
        appearance ? measuredRanges.get(viewport)?.get(displaySetId) : undefined,
        appearance?.voiRange
      ),
      source: getLayerSource(viewport, displaySetId),
      hasColorbar: colorbarService.hasColorbar(viewportId),
    };
  }

  let snapshot = read();
  return {
    getSnapshot: () => snapshot,
    subscribe(notify: () => void) {
      let bound: ImageViewport | undefined;
      let images: ReturnType<typeof trackArrivedImages> | undefined;
      let active = true;
      let measuring = false;

      function refresh() {
        snapshot = read();
        notify();
      }

      /** Measures the range of the data of the layer that has arrived, if the pane draws it. */
      function stopImages() {
        images?.stop();
        images = undefined;
      }
      function measureRange() {
        const viewport = getViewport();
        if (
          !viewport ||
          !displaySetId ||
          !viewport.getEffectiveDisplaySetAppearance(displaySetId)
        ) {
          stopImages();
          measuredRanges.get(viewport)?.delete(displaySetId);
          return;
        }
        let ranges = measuredRanges.get(viewport);
        if (!ranges) {
          ranges = new Map();
          measuredRanges.set(viewport, ranges);
        }
        const onDisplay = viewport.getScalarRange(displaySetId);
        let range: ScalarRange | undefined;
        if (isDrawnFromImages(viewport, displaySetId)) {
          images ??= trackArrivedImages(displaySetId, remeasure);
          // The image on display counts also when the cache does not keep it.
          images.include(onDisplay);
          range = union(ranges.get(displaySetId), images.getRange());
        } else {
          stopImages();
          range = isFiniteRange(onDisplay) ? onDisplay : undefined;
        }
        if (range) {
          ranges.set(displaySetId, range);
        } else {
          ranges.delete(displaySetId);
        }
      }

      /** Measures again; only a change of the bounds or of the source gives a new snapshot. */
      function remeasure() {
        measureRange();
        const next = read();
        if (
          next.pixelValueRange !== snapshot.pixelValueRange ||
          !sameSource(next.source, snapshot.source)
        ) {
          snapshot = next;
          notify();
        }
      }

      /** A volume sends an event for each frame: one measure per frame of the screen. */
      function remeasureSoon() {
        if (measuring) {
          return;
        }
        measuring = true;
        nextFrame(() => {
          measuring = false;
          if (active) {
            remeasure();
          }
        });
      }

      function onDisplaySetsChanged(evt: Types.EventTypes.DisplaySetsChangedEvent) {
        if (evt.detail.added?.includes(displaySetId)) {
          // Mounted again, maybe with data that loads again: measured afresh.
          stopImages();
          const viewport = getViewport();
          if (viewport) {
            measuredRanges.get(viewport)?.delete(displaySetId);
          }
        }
        measureRange();
        refresh();
      }
      function onDataChanged() {
        measureRange();
        refresh();
      }
      function onRenderPlanChanged(evt: CustomEvent<{ displaySetId: string }>) {
        if (evt.detail?.displaySetId === displaySetId) {
          remeasure();
        }
      }
      function onVolumeData(evt: Types.EventTypes.ImageVolumeModifiedEvent) {
        if (getViewport()?.getDisplaySetIdForVolumeId(evt.detail.volumeId) === displaySetId) {
          remeasureSoon();
        }
      }

      // A scroll and a new look give the consumers a new snapshot (some read the
      // image on display in render), without measuring the data again.
      const elementListeners: Array<[string, EventListener]> = [
        [EVENTS.DISPLAY_SET_APPEARANCE_CHANGED, refresh],
        [EVENTS.NEW_IMAGE, refresh],
        [EVENTS.DISPLAY_SETS_CHANGED, onDisplaySetsChanged as EventListener],
        [EVENTS.VIEWPORT_DIMENSION_GROUP_CHANGED, onDataChanged],
        [EVENTS.RENDER_PLAN_CHANGED, onRenderPlanChanged as EventListener],
      ];
      const volumeEvents = [EVENTS.IMAGE_VOLUME_MODIFIED, EVENTS.IMAGE_VOLUME_LOADING_COMPLETED];

      function detach() {
        elementListeners.forEach(([event, listener]) =>
          bound?.element.removeEventListener(event, listener)
        );
      }
      function bind() {
        const viewport = getViewport();
        if (viewport === bound) {
          return;
        }
        detach();
        stopImages();
        bound = viewport;
        if (!bound) {
          return;
        }
        // The pane may have switched series while no control was mounted.
        const ranges = measuredRanges.get(bound);
        if (ranges?.size) {
          const ids = new Set(bound.getDisplaySets().map(layer => layer.displaySetId));
          for (const id of ranges.keys()) {
            if (!ids.has(id)) {
              ranges.delete(id);
            }
          }
        }
        elementListeners.forEach(([event, listener]) =>
          bound.element.addEventListener(event, listener)
        );
      }
      bind();
      volumeEvents.forEach(event => eventTarget.addEventListener(event, onVolumeData));
      const subscriptions = [
        cornerstoneViewportService.subscribe(
          cornerstoneViewportService.EVENTS.VIEWPORT_DATA_CHANGED,
          (event: { viewportId: string }) => {
            if (event.viewportId === viewportId) {
              bind();
              onDataChanged();
            }
          }
        ),
        cornerstoneViewportService.subscribe(
          cornerstoneViewportService.EVENTS.RENDER_STATE_CHANGED,
          (event: { viewportId: string; status: string }) => {
            if (event.viewportId === viewportId && event.status === 'empty') {
              bind();
              onDataChanged();
            }
          }
        ),
        colorbarService.subscribe(
          colorbarService.EVENTS.STATE_CHANGED,
          (event: { viewportId: string }) => {
            if (event.viewportId === viewportId) {
              refresh();
            }
          }
        ),
      ];
      remeasure();

      return () => {
        active = false;
        detach();
        volumeEvents.forEach(event => eventTarget.removeEventListener(event, onVolumeData));
        stopImages();
        subscriptions.forEach(subscription => subscription.unsubscribe());
      };
    },
  };
}
