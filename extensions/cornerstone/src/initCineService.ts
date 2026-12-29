import {
  cache,
  PlanarViewport,
  VideoViewport,
  VolumeViewport3D,
  StreamingDynamicImageVolume,
  type Types,
} from '@cornerstonejs/core';
import { utilities } from '@cornerstonejs/tools';

export function dynamicSource(viewport: Types.IViewport | undefined) {
  if (!(viewport instanceof PlanarViewport || viewport instanceof VolumeViewport3D)) {
    return;
  }
  for (const id of viewport.getVolumeIds({ includeSegmentations: false })) {
    const volume = cache.getVolume(id);
    if (volume instanceof StreamingDynamicImageVolume) {
      const group = viewport.getViewState().dimensionGroupNumber;
      const independent =
        Number.isInteger(group) && group >= 1 && group <= volume.numDimensionGroups;
      return {
        viewport,
        volume,
        independent,
        group: independent ? group : volume.dimensionGroupNumber,
      };
    }
  }
}

/** The normal speed of a video, in whole frames per second as the player shows it. */
export function videoFrameRate(viewport: Types.IViewport | undefined) {
  if (viewport instanceof VideoViewport) {
    return Math.max(1, Math.round(viewport.getFrameRate()));
  }
}

export default function initCineService({ services }: AppTypes.ServicesManager) {
  const { cineService, cornerstoneViewportService } = services;
  const source = (id: string) =>
    dynamicSource(cornerstoneViewportService.getCornerstoneViewport(id));
  cineService.setServiceImplementation({
    getSyncedViewports(id) {
      const current = source(id);
      if (!current || current.independent) {
        return [];
      }
      return cornerstoneViewportService
        .getViewportIds()
        .filter(other => {
          if (other === id) {
            return false;
          }
          const candidate = source(other);
          return candidate?.volume === current.volume && !candidate.independent;
        })
        .map(viewportId => ({ viewportId }));
    },
    playClip: (element, options) => utilities.cine.playClip(element, options),
    stopClip: (element, options) =>
      utilities.cine.stopClip(element, { ...options, stopDynamicCine: false }),
  });
}
