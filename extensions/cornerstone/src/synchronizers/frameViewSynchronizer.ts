import { SynchronizerManager, type Synchronizer } from '@cornerstonejs/tools';
import { EVENTS, getRenderingEngine, PlanarViewport, type Types } from '@cornerstonejs/core';

/** A pane of the strip that has a series, with its place in the strip. */
type StripPane = { viewport: PlanarViewport; place: number; series: string };

/** The move of a pane that the strip itself has asked for last, while it lasts. */
const stripMoves = new WeakMap<PlanarViewport, { slice: number }>();

const getStripPane = (
  sync: Synchronizer,
  { viewportId, renderingEngineId }: Types.IViewportId
): StripPane | undefined => {
  const viewport = getRenderingEngine(renderingEngineId)?.getViewport(viewportId);
  if (
    !(viewport instanceof PlanarViewport) ||
    viewport.isDestroyed ||
    !viewport.getNumberOfSlices()
  ) {
    return;
  }
  const series = viewport.getSourceDisplaySetId();
  const place = Number(sync.getOptions(viewportId, renderingEngineId)?.viewportIndex);
  return series && Number.isInteger(place) ? { viewport, place, series } : undefined;
};

/** The first place of the strip that has the series. */
const getFirstPlace = (sync: Synchronizer, series: string) =>
  Math.min(
    ...sync
      .getSourceViewports()
      .map(pane => getStripPane(sync, pane))
      .filter(pane => pane?.series === series)
      .map(pane => pane.place)
  );

const isOpening = (sync: Synchronizer) =>
  sync.getSourceViewports().some(pane => !getStripPane(sync, pane));

/** Scrolls a pane to its place beside another one. Beyond an end of the series
 * it repeats the slice at that end. */
async function moveBeside({ viewport, place }: StripPane, reference: StripPane) {
  const slice = Math.min(
    Math.max(reference.viewport.getSliceIndex() + place - reference.place, 0),
    viewport.getNumberOfSlices() - 1
  );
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

/** Filmstrip positions are relative slice offsets. The imageSlice synchronizer
 * is for physical positions, including registered series and reconstructions. */
export function frameViewSyncCallback(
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
  const to = getStripPane(sync, target);
  if (!from || !to || from.series !== to.series) {
    return;
  }

  // The synchronizer skips the events of the other panes while it waits for a
  // move. So it does not get the promise while the panes of the strip open.
  // The first pane keeps the image that it opens with, whichever loads first.
  if (cause === 'mount') {
    const first = getFirstPlace(sync, from.series);
    if (to.place === first) {
      moveBesideDetached(from, to);
    } else if (from.place === first) {
      moveBesideDetached(to, from);
    }
    return;
  }

  // The image of a move arrives. Nobody has scrolled this pane.
  if (stripMoves.get(from.viewport)?.slice === from.viewport.getSliceIndex()) {
    return;
  }
  if (isOpening(sync)) {
    moveBesideDetached(to, from);
    return;
  }
  return moveBeside(to, from);
}

export const createFrameViewSynchronizer = (id: string): Synchronizer =>
  SynchronizerManager.createSynchronizer(id, EVENTS.NEW_IMAGE, frameViewSyncCallback, {
    synchronizesPosition: true,
  });
