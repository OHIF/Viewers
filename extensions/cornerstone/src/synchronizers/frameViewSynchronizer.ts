import { SynchronizerManager, type Synchronizer } from '@cornerstonejs/tools';
import {
  displaySetRegistry,
  EVENTS,
  getRenderingEngine,
  PlanarViewport,
  type Types,
} from '@cornerstonejs/core';

/** A pane of the strip that has a series, with its place in the strip. */
type StripPane = { viewport: PlanarViewport; place: number; series: string };

/** The move of a pane that the strip itself has asked for last, while it lasts. */
const stripMoves = new WeakMap<PlanarViewport, { slice: number }>();

const getPlace = (sync: Synchronizer, { viewportId, renderingEngineId }: Types.IViewportId) =>
  Number(sync.getOptions(viewportId, renderingEngineId)?.viewportIndex);

const getStripPane = (sync: Synchronizer, pane: Types.IViewportId): StripPane | undefined => {
  const viewport = getRenderingEngine(pane.renderingEngineId)?.getViewport(pane.viewportId);
  if (
    !(viewport instanceof PlanarViewport) ||
    viewport.isDestroyed ||
    !viewport.getNumberOfSlices()
  ) {
    return;
  }
  const series = viewport.getSourceDisplaySetId();
  const place = getPlace(sync, pane);
  return series && Number.isInteger(place) ? { viewport, place, series } : undefined;
};

/** Whether the pane shows the images of its series. One that is turned to another plane shows
 * slices across them, which have no place in the strip. */
const showsImages = ({ viewport }: StripPane) => viewport.isInAcquisitionPlane();

/**
 * The slice of an image of the series, counted from 0, or the image of a slice.
 *
 * A pane that draws from a volume can count its slices against the order of the images. A 4D
 * series always draws from one, and so does a pane that was turned to another plane and back.
 */
function flipToImageOrder({ viewport, series }: StripPane, index: number): number {
  const imageIds = displaySetRegistry.get(series)?.imageIds ?? [];
  const last = viewport.getNumberOfSlices() - 1;
  const [imageOfFirst, imageOfLast] = [0, last].map(sliceIndex =>
    imageIds.indexOf(viewport.getCurrentImageId({ sliceIndex }))
  );
  const runsBackwards = imageOfLast >= 0 && imageOfFirst > imageOfLast;
  return runsBackwards ? last - index : index;
}

/** The image that belongs in a place of the strip. Beyond an end of the series it is the image at
 * that end. */
function getImageAt(place: number, reference: StripPane): number {
  const image = flipToImageOrder(reference, reference.viewport.getSliceIndex());
  return Math.min(
    Math.max(image + place - reference.place, 0),
    reference.viewport.getNumberOfSlices() - 1
  );
}

/**
 * The pane that the others line up beside while they open: one that shows what it was asked to
 * open at, such as a finding, or else the first one.
 */
function getAnchor(sync: Synchronizer, series: string, services: AppTypes.Services): StripPane {
  const panes = sync
    .getSourceViewports()
    .map(pane => getStripPane(sync, pane))
    .filter(pane => pane?.series === series && showsImages(pane))
    .sort((a, b) => a.place - b.place);
  const showsItsRequest = ({ viewport }: StripPane) => {
    const { requested } = services.cornerstoneViewportService.getRenderState(viewport.id) ?? {};
    const reference = requested?.view?.initialViewReference;
    return !!reference && viewport.isReferenceViewable(reference);
  };
  return panes.find(showsItsRequest) ?? panes[0];
}

const isOpening = (sync: Synchronizer) =>
  sync.getSourceViewports().some(pane => !getStripPane(sync, pane));

/** Scrolls a pane to its place beside another one. */
async function moveBeside(pane: StripPane, reference: StripPane) {
  const { viewport, place } = pane;
  const slice = flipToImageOrder(pane, getImageAt(place, reference));
  const delta = slice - viewport.getSliceIndex();
  if (!delta) {
    return;
  }
  const move = { slice };
  stripMoves.set(viewport, move);
  try {
    await viewport.scroll(delta);
  } finally {
    // Unless the strip has moved the pane again meanwhile.
    if (stripMoves.get(viewport) === move) {
      stripMoves.delete(viewport);
    }
  }
}

/** The same without the synchronizer, which would wait for the promise. */
const moveBesideDetached = (pane: StripPane, reference: StripPane) => {
  moveBeside(pane, reference).catch(error =>
    console.warn(`[FrameView] ${pane.viewport.id} did not move to its place in the strip`, error)
  );
};

/** A pane whose first image cannot be read has no images that could scroll. It opens again when
 * another image is in its place. The same request again would wait for the reader's Retry. */
function reopenIfFailed(
  sync: Synchronizer,
  pane: Types.IViewportId,
  reference: StripPane,
  { cornerstoneViewportService, viewportGridService }: AppTypes.Services
) {
  const state = cornerstoneViewportService.getRenderState(pane.viewportId);
  const place = getPlace(sync, pane);
  if (
    state?.status === 'failed' &&
    state.requested?.source === reference.series &&
    Number.isInteger(place)
  ) {
    viewportGridService.update(pane.viewportId, {
      view: {
        initialImageIdIndex: getImageAt(place, reference),
        initialViewReference: undefined,
      },
    });
  }
}

/** The strip shows the images of a series in their order. The imageSlice synchronizer
 * is for physical positions, including registered series and reconstructions. */
function frameViewSyncCallback(
  services: AppTypes.Services,
  sync: Synchronizer,
  source: Types.IViewportId,
  target: Types.IViewportId,
  event?: Event
): Promise<void> | undefined {
  const cause = (event as Types.EventTypes.NewImageEvent)?.detail?.cause;
  // A sharper copy of the image on display is no scroll.
  if (cause === 'betterStage') {
    return;
  }
  const from = getStripPane(sync, source);
  if (!from || !showsImages(from)) {
    return;
  }

  // The image of a move arrives. Nobody has scrolled this pane.
  const opens = cause === 'mount';
  if (!opens && stripMoves.get(from.viewport)?.slice === from.viewport.getSliceIndex()) {
    return;
  }
  // The strip lines up beside the pane that the reader scrolls. While panes open it
  // does so beside the anchor, which keeps its image, whichever loads first.
  const lead = opens ? getAnchor(sync, from.series, services) : from;
  const to = getStripPane(sync, target);
  if (to?.series !== from.series) {
    reopenIfFailed(sync, target, lead, services);
    return;
  }
  if (from.place !== lead.place) {
    if (to.place === lead.place) {
      moveBesideDetached(from, lead);
    }
    return;
  }
  if (!showsImages(to)) {
    return;
  }

  // The synchronizer skips the events of the other panes while it waits for a
  // move. So it does not get the promise while the panes of the strip open.
  if (opens || isOpening(sync)) {
    moveBesideDetached(to, from);
    return;
  }
  return moveBeside(to, from);
}

export const createFrameViewSynchronizer = (
  id: string,
  services: AppTypes.Services
): Synchronizer =>
  SynchronizerManager.createSynchronizer(
    id,
    EVENTS.NEW_IMAGE,
    (sync: Synchronizer, source: Types.IViewportId, target: Types.IViewportId, event?: Event) =>
      frameViewSyncCallback(services, sync, source, target, event),
    { synchronizesPosition: true }
  );
