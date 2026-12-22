import { SynchronizerManager, type Synchronizer } from '@cornerstonejs/tools';
import { EVENTS, getRenderingEngine, PlanarViewport, type Types } from '@cornerstonejs/core';

/** Filmstrip positions are relative slice offsets. The imageSlice synchronizer
 * is for physical positions, including registered series and reconstructions. */
export async function frameViewSyncCallback(
  sync: Synchronizer,
  source: Types.IViewportId,
  target: Types.IViewportId
) {
  const from = getRenderingEngine(source.renderingEngineId)?.getViewport(source.viewportId);
  const to = getRenderingEngine(target.renderingEngineId)?.getViewport(target.viewportId);
  if (
    !(from instanceof PlanarViewport) ||
    !(to instanceof PlanarViewport) ||
    from.isDestroyed ||
    to.isDestroyed ||
    !from.getSourceDisplaySetId() ||
    from.getSourceDisplaySetId() !== to.getSourceDisplaySetId()
  ) {
    return;
  }

  const offset = (pane: Types.IViewportId) =>
    Number(sync.getOptions(pane.viewportId, pane.renderingEngineId)?.viewportIndex);
  const index = from.getSliceIndex() + offset(target) - offset(source);
  if (!Number.isInteger(index) || index < 0 || index >= to.getNumberOfSlices()) {
    return;
  }
  const delta = index - to.getSliceIndex();
  if (delta) {
    await to.scroll(delta);
  }
}

export const createFrameViewSynchronizer = (id: string): Synchronizer =>
  SynchronizerManager.createSynchronizer(id, EVENTS.NEW_IMAGE, frameViewSyncCallback, {
    synchronizesPosition: true,
  });
