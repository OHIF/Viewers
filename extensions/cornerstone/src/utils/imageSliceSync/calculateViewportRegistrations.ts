import { Types, getRenderingEngine, utilities } from '@cornerstonejs/core';

type SyncableViewport = Types.IStackViewport | Types.IVolumeViewport;

/**
 * Pre-calculates spatial registration matrices for pairs of synchronized viewports
 * across different Frames of Reference when Image Slice Sync is enabled.
 *
 * Pairs sharing the same Frame of Reference UID are skipped so Cornerstone3D
 * synchronizes them directly using shared anatomical world coordinates.
 */
export default function calculateViewportRegistrations(viewports: Types.IViewportId[]) {
  const viewportPairs = _getViewportPairs(viewports);

  for (const [viewport, nextViewport] of viewportPairs) {
    const renderingEngine1 = getRenderingEngine(viewport.renderingEngineId);
    const renderingEngine2 = getRenderingEngine(nextViewport.renderingEngineId);

    const csViewport1 = renderingEngine1?.getViewport(viewport.viewportId) as
      | SyncableViewport
      | undefined;
    const csViewport2 = renderingEngine2?.getViewport(nextViewport.viewportId) as
      | SyncableViewport
      | undefined;

    if (!csViewport1?.getCurrentImageId?.() || !csViewport2?.getCurrentImageId?.()) {
      continue;
    }

    const frameOfReferenceUID1 = csViewport1.getFrameOfReferenceUID?.();
    const frameOfReferenceUID2 = csViewport2.getFrameOfReferenceUID?.();

    if (frameOfReferenceUID1 && frameOfReferenceUID1 === frameOfReferenceUID2) {
      continue;
    }

    utilities.calculateViewportsSpatialRegistration(csViewport1, csViewport2);
  }
}

const _getViewportPairs = (viewports: Types.IViewportId[]) => {
  const viewportPairs: [Types.IViewportId, Types.IViewportId][] = [];

  for (let i = 0; i < viewports.length; i++) {
    for (let j = i + 1; j < viewports.length; j++) {
      viewportPairs.push([viewports[i], viewports[j]]);
    }
  }

  return viewportPairs;
};
