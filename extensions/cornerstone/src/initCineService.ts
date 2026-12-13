import { utilities } from '@cornerstonejs/tools';
import { dynamicVolume, localGroup } from './utils/viewReferenceDimensionGroup';

/**
 * Return all viewports that needs to be synchronized with the source
 * viewport passed as parameter when cine is updated.
 * @param servicesManager ServiceManager
 * @param srcViewportIndex Source viewport index
 * @returns array with viewport information.
 */
function _getSyncedViewports(servicesManager: AppTypes.ServicesManager, srcViewportId) {
  const { viewportGridService, cornerstoneViewportService } = servicesManager.services;

  const { viewports: viewportsStates } = viewportGridService.getState();
  const srcViewportState = viewportsStates.get(srcViewportId);

  if (srcViewportState?.viewportOptions?.viewportType !== 'volume') {
    return [];
  }

  const srcViewport = cornerstoneViewportService.getCornerstoneViewport(srcViewportId);

  const srcVolume = srcViewport && dynamicVolume(srcViewport);

  if (!srcVolume || localGroup(srcViewport) !== undefined) {
    return [];
  }

  const { volumeId: srcVolumeId } = srcVolume;

  return Array.from(viewportsStates.values())
    .filter(({ viewportId }) => {
      const viewport = cornerstoneViewportService.getCornerstoneViewport(viewportId);

      return (
        viewportId !== srcViewportId &&
        !!viewport &&
        localGroup(viewport) === undefined &&
        dynamicVolume(viewport)?.volumeId === srcVolumeId
      );
    })
    .map(({ viewportId }) => ({ viewportId }));
}

function initCineService(servicesManager: AppTypes.ServicesManager) {
  const { cineService } = servicesManager.services;

  const getSyncedViewports = viewportId => {
    return _getSyncedViewports(servicesManager, viewportId);
  };

  // A click may stop playback in a different pane through a synchronizer.
  // Listen on the clip itself so both OHIF players follow its actual state.
  const owners = new WeakMap<HTMLDivElement, string>();
  const onStopped = (event: Event) => {
    const element = event.currentTarget as HTMLDivElement;
    const viewportId = owners.get(element);
    if (!viewportId) return;
    cineService.stopClip(element, { viewportId, stopDynamicCine: false });
    cineService.setCine({ id: viewportId, isPlaying: false });
  };
  const playClip = (element, playClipOptions) => {
    utilities.cine.playClip(element, playClipOptions);
    owners.set(element, playClipOptions?.viewportId ?? element.dataset.viewportUid);
    element.addEventListener(utilities.cine.Events.CLIP_STOPPED, onStopped);
  };

  const stopClip = (element, stopClipOptions) => {
    owners.delete(element);
    element?.removeEventListener(utilities.cine.Events.CLIP_STOPPED, onStopped);
    return utilities.cine.stopClip(element, stopClipOptions);
  };

  cineService.setServiceImplementation({
    getSyncedViewports,
    playClip,
    stopClip,
  });
}

export default initCineService;
