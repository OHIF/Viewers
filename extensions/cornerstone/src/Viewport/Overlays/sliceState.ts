import {
  EVENTS,
  PlanarViewport,
  VideoViewport,
  VolumeViewport3D,
  metaData,
} from '@cornerstonejs/core';
import { vec3 } from 'gl-matrix';

export type ImageViewport = PlanarViewport | VideoViewport | VolumeViewport3D;

export type ImageSliceData = {
  /** The slice on display, which `imageId` names. */
  sliceIndex: number;
  /** The slice asked for. A scroll gets here before its image does. */
  requestedIndex: number;
  numberOfSlices: number;
  imageId?: string;
  imageIds: string[];
  imageIdToIndex: Map<string, number>;
  zoom: number;
  directions?: { row: vec3; column: vec3 };
};

const empty = { imageIds: [] as string[], imageIdToIndex: new Map<string, number>() };

/**
 * The display order of the acquired images may run against the stored order.
 * A reformat or slab has no single source per slice. Never mark an unrelated
 * frame as viewed just because its position in the series is the same.
 */
export function displayOrder(
  viewport: PlanarViewport,
  count: number,
  sliceIndex: number,
  imageId?: string
) {
  if (!imageId || !viewport.isInAcquisitionPlane()) {
    return empty;
  }
  const ids = viewport.getImageIds();
  if (ids.length !== count) {
    return empty;
  }
  const first = viewport.getCurrentImageId({ sliceIndex: 0 });
  const imageIds = first === ids[0] ? ids : first === ids.at(-1) ? [...ids].reverse() : [];
  if (imageIds[sliceIndex] !== imageId) {
    return empty;
  }
  return { imageIds, imageIdToIndex: new Map(imageIds.map((id, index) => [id, index])) };
}

function directionsOf(viewport: PlanarViewport, imageId?: string) {
  if (imageId) {
    const plane = metaData.get('imagePlaneModule', imageId);
    if (plane?.isDefaultValueSetForColumnCosine || plane?.isDefaultValueSetForRowCosine) {
      return;
    }
  }
  const origin = viewport.canvasToWorld([0, 0]);
  const right = viewport.canvasToWorld([1, 0]);
  const down = viewport.canvasToWorld([0, 1]);
  if (!origin || !right || !down) {
    return;
  }
  const row = vec3.sub(vec3.create(), right, origin);
  const column = vec3.sub(vec3.create(), down, origin);
  return { row: vec3.normalize(row, row), column: vec3.normalize(column, column) };
}

/** Read the actual displayed slice on mount as well as after navigation. */
export function observeSlice(viewport: ImageViewport) {
  function read(previous?: ImageSliceData): ImageSliceData {
    const zoom = viewport.getZoom();
    if (viewport instanceof VolumeViewport3D) {
      return { ...empty, zoom, sliceIndex: 0, requestedIndex: 0, numberOfSlices: 0 };
    }
    const requestedIndex = viewport.getSliceIndex();
    const imageId = viewport.getCurrentImageId();
    const numberOfSlices = viewport.getNumberOfSlices();
    if (viewport instanceof VideoViewport) {
      // The frames of a stream have no cached images to mark and no patient directions.
      // The view reference names the played range during playback, not the frame on display.
      // That frame is another one than asked for only during a seek, so playback never
      // searches the frames. A slice is one scroll step, which can be several frames.
      const frames = viewport.getImageIds();
      const isShown = frames[viewport.getCurrentImageIdIndex()] === imageId;
      const shownFrame = isShown ? -1 : frames.indexOf(imageId);
      return {
        ...empty,
        zoom,
        sliceIndex: shownFrame < 0 ? requestedIndex : (shownFrame * numberOfSlices) / frames.length,
        requestedIndex,
        imageId,
        numberOfSlices,
      };
    }
    const sliceIndex = viewport.getViewReference().sliceIndex ?? requestedIndex;
    const reuseOrder =
      previous &&
      previous.numberOfSlices === numberOfSlices &&
      imageId &&
      previous.imageIds[sliceIndex] === imageId &&
      viewport.isInAcquisitionPlane();
    const { imageIds, imageIdToIndex } = reuseOrder
      ? previous
      : displayOrder(viewport, numberOfSlices, sliceIndex, imageId);
    return {
      zoom,
      sliceIndex,
      requestedIndex,
      imageId,
      numberOfSlices,
      imageIds,
      imageIdToIndex,
      directions: directionsOf(viewport, imageId),
    };
  }

  let snapshot = read();
  return {
    getSnapshot: () => snapshot,
    subscribe(notify: () => void) {
      const { element } = viewport;
      const events = [
        EVENTS.NEW_IMAGE,
        EVENTS.CAMERA_MODIFIED,
        EVENTS.VIEWPORT_DIMENSION_GROUP_CHANGED,
        EVENTS.DISPLAY_SETS_CHANGED,
      ];
      function refresh(event: Event) {
        if (viewport.isDestroyed) {
          return;
        }
        const reset =
          event.type === EVENTS.DISPLAY_SETS_CHANGED ||
          event.type === EVENTS.VIEWPORT_DIMENSION_GROUP_CHANGED;
        const next = read(reset ? undefined : snapshot);
        if (
          !reset &&
          snapshot.sliceIndex === next.sliceIndex &&
          snapshot.requestedIndex === next.requestedIndex &&
          snapshot.numberOfSlices === next.numberOfSlices &&
          snapshot.imageId === next.imageId &&
          snapshot.zoom === next.zoom &&
          sameDirections(snapshot.directions, next.directions)
        ) {
          return;
        }
        snapshot = next;
        notify();
      }
      events.forEach(name => element.addEventListener(name, refresh));
      return () => events.forEach(name => element.removeEventListener(name, refresh));
    },
  };
}

function sameDirections(a: ImageSliceData['directions'], b: ImageSliceData['directions']) {
  if (!a || !b) {
    return a === b;
  }
  return vec3.equals(a.row, b.row) && vec3.equals(a.column, b.column);
}
