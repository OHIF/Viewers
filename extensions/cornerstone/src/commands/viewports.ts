import { updateLayerAppearance } from '../utils/updateLayerAppearance';
import { PlanarViewport, VideoViewport, VolumeViewport3D } from '@cornerstonejs/core';
import type { Types } from '@ohif/core';
import i18n from '@ohif/i18n';
import CornerstoneViewportDownloadForm from '../utils/CornerstoneViewportDownloadForm';
import getActiveViewportEnabledElement from '../utils/getActiveViewportEnabledElement';
import {
  hasSUVScale,
  windowLevelPresetRange,
  windowLevelRange,
} from '../utils/windowLevelPresetRange';
import { findWindowLevelPreset } from '../utils/findWindowLevelPreset';

type ImageViewport = PlanarViewport | VolumeViewport3D;

function layerId(viewport: ImageViewport, requested?: string) {
  const layers = viewport.getDisplaySets({ includeSegmentations: false });
  if (requested) {
    // A stale menu from a previous assignment must never change the new source.
    return layers.some(layer => layer.displaySetId === requested) ? requested : undefined;
  }
  return viewport instanceof PlanarViewport
    ? viewport.getSourceDisplaySetId()
    : layers[0]?.displaySetId;
}

export default function viewportCommands({ servicesManager }: Types.Extensions.ExtensionParams) {
  const {
    viewportGridService,
    toolGroupService,
    cineService,
    cornerstoneViewportService,
    uiNotificationService,
    customizationService,
    colorbarService,
    displaySetService,
    uiModalService,
  } = servicesManager.services;

  /** A video also has frames to step through and a view to zoom, but no layer controls. */
  function navigableViewport(
    viewportId = viewportGridService.getActiveViewportId()
  ): ImageViewport | VideoViewport | undefined {
    const viewport = cornerstoneViewportService.getCornerstoneViewport(viewportId);
    if (
      viewport instanceof PlanarViewport ||
      viewport instanceof VolumeViewport3D ||
      viewport instanceof VideoViewport
    ) {
      return viewport;
    }
  }

  function imageViewport(viewportId?: string): ImageViewport | undefined {
    const viewport = navigableViewport(viewportId);
    return viewport instanceof VideoViewport ? undefined : viewport;
  }

  function flip(
    key: 'flipHorizontal' | 'flipVertical',
    {
      viewportId,
      flipped,
    }: {
      viewportId?: string;
      flipped?: boolean;
    } = {}
  ) {
    const viewport = imageViewport(viewportId);
    if (viewport instanceof PlanarViewport) {
      viewport.setViewState({ [key]: flipped ?? !viewport.getViewState()[key] });
      viewport.render();
    }
  }

  function rotate(
    { viewportId, rotation }: { viewportId?: string; rotation: number },
    absolute = false
  ) {
    const viewport = imageViewport(viewportId);
    if (!(viewport instanceof PlanarViewport)) {
      return;
    }
    const state = viewport.getViewState();
    const mirrored = Boolean(state.flipVertical) !== Boolean(state.flipHorizontal);
    const angle = absolute ? (mirrored ? -rotation : rotation) : (state.rotation ?? 0) + rotation;
    viewport.setViewState({ rotation: ((angle % 360) + 360) % 360 });
    viewport.render();
  }

  const actions = {
    getActiveViewportEnabledElement: () => getActiveViewportEnabledElement(viewportGridService),
    setViewportActive: ({ viewportId }) => {
      if (viewportGridService.getState().viewports.has(viewportId)) {
        viewportGridService.setActiveViewportId(viewportId);
      }
    },

    toggleCine: () => {
      cineService.setIsCineEnabled(!cineService.getState().isCineEnabled);
    },

    setViewportWindowLevel({
      viewportId,
      windowWidth,
      windowCenter,
      displaySetInstanceUID,
    }: {
      viewportId: string;
      windowWidth: number | string;
      windowCenter: number | string;
      displaySetInstanceUID?: string;
    }) {
      const viewport = imageViewport(viewportId);
      const id = viewport && layerId(viewport, displaySetInstanceUID);
      if (!id) {
        return;
      }
      const voiRange = windowLevelRange(
        windowWidth,
        windowCenter,
        viewport.getVOILUTState(id)?.VOILUTFunction
      );
      if (voiRange) {
        updateLayerAppearance(viewport, id, { voiRange });
      }
    },

    toggleViewportColorbar: ({ viewportId, displaySetInstanceUIDs, options = {} }) => {
      if (colorbarService.hasColorbar(viewportId)) {
        colorbarService.removeColorbar(viewportId);
      } else {
        colorbarService.addColorbar(viewportId, displaySetInstanceUIDs, options);
      }
    },

    setWindowLevel(props) {
      const viewportId = viewportGridService.getActiveViewportId();
      if (
        props.toolGroupId &&
        props.toolGroupId !== toolGroupService.getToolGroupForViewport(viewportId)?.id
      ) {
        return;
      }
      actions.setViewportWindowLevel({ ...props, viewportId });
    },

    setWindowLevelPreset: ({ presetName, presetIndex, displaySetInstanceUID }) => {
      const viewport = imageViewport();
      const id = viewport && layerId(viewport, displaySetInstanceUID);
      const displaySet = id && displaySetService.getDisplaySetByUID(id);
      const modality = displaySet?.Modality;
      if (!modality) {
        return;
      }
      const presets = customizationService.getCustomization('cornerstone.windowLevelPresets');
      const preset = findWindowLevelPreset(presets?.[modality], presetName, presetIndex);
      if (!preset || (preset.requiresSUV && !hasSUVScale(displaySet.imageIds?.[0]))) {
        return;
      }
      const voiRange = windowLevelPresetRange(preset, viewport.getVOILUTState(id)?.VOILUTFunction);
      if (voiRange) {
        updateLayerAppearance(viewport, id, { voiRange });
      }
    },

    showDownloadViewportModal: () => {
      const viewport = imageViewport();
      if (!viewport) {
        uiNotificationService.show({
          title: i18n.t('Tools:Download Image'),
          message: i18n.t('Tools:Image cannot be downloaded'),
          type: 'error',
        });
        return;
      }
      uiModalService.show({
        content: CornerstoneViewportDownloadForm,
        title: i18n.t('Tools:Download High Quality Image'),
        contentProps: { activeViewportId: viewport.id, cornerstoneViewportService },
        containerClassName: 'max-w-4xl p-4',
      });
    },

    rotateViewportBy: options => rotate(options),
    setViewportRotation: options => rotate(options, true),
    flipViewportHorizontal: options => flip('flipHorizontal', options),
    flipViewportVertical: options => flip('flipVertical', options),

    invertViewport: ({ element, viewportId, displaySetInstanceUID }) => {
      const viewport = imageViewport(element?.viewport?.id ?? viewportId);
      const id = viewport && layerId(viewport, displaySetInstanceUID);
      if (id) {
        const invert = !viewport.getEffectiveDisplaySetAppearance(id)?.invert;
        updateLayerAppearance(viewport, id, { invert });
      }
    },

    resetViewport: ({ viewportId } = {} as { viewportId?: string }) => {
      const viewport = navigableViewport(viewportId);
      if (viewport instanceof VideoViewport) {
        // The speed belongs to the cine player, which goes on showing it.
        const speed = viewport.getEffectiveDisplaySetAppearance()?.playbackRate ?? 1;
        viewport.reset();
        viewport.setPlaybackRate(speed);
      } else {
        viewport?.reset();
      }
      viewport?.render();
    },

    scaleViewport: ({ direction, viewportId }) => {
      const viewport = navigableViewport(viewportId);
      if (!viewport) {
        return;
      }
      if (direction) {
        const step = direction > 0 ? 0.9 : 1.1;
        if (viewport instanceof PlanarViewport) {
          const [x, y] = viewport.getScale();
          viewport.setScale([x / step, y / step]);
        } else {
          viewport.setZoom(viewport.getZoom() / step);
        }
      } else if (viewport instanceof PlanarViewport) {
        viewport.resetViewState({ resetOrientation: false });
      } else {
        viewport.resetViewState();
      }
      viewport.render();
    },

    jumpToImage: ({ imageIndex, viewport: pane, viewportId }) => {
      const viewport = navigableViewport(viewportId ?? pane?.viewportId ?? pane?.id);
      if (!viewport || viewport instanceof VolumeViewport3D) {
        return;
      }
      const count = viewport.getNumberOfSlices();
      const index = imageIndex < 0 ? count + imageIndex : imageIndex;
      if (!Number.isInteger(index) || index < 0 || index >= count) {
        return;
      }
      // On an MPR slice the displayed index is independent of the source frame.
      return viewport.scroll(index - viewport.getSliceIndex());
    },

    scroll: ({ direction, delta, viewportId, ...options }) => {
      const viewport = navigableViewport(viewportId);
      const step = delta ?? direction ?? 1;
      if (viewport instanceof VideoViewport) {
        return viewport.scroll(step, options.debounceLoading, options.loop);
      }
      if (viewport instanceof PlanarViewport) {
        return viewport.scroll(step, options);
      }
    },

    setViewportColormap: ({ viewportId, displaySetInstanceUID, colormap, opacity }) => {
      const viewport = imageViewport(viewportId);
      const id = viewport && layerId(viewport, displaySetInstanceUID);
      if (!id) {
        return;
      }
      updateLayerAppearance(viewport, id, {
        colormap,
        ...(opacity != null && { opacity }),
      });
    },

    changeActiveViewport: ({ direction = 1 }) => {
      const { activeViewportId, viewports } = viewportGridService.getState();
      const ids = Array.from(viewports.keys());
      if (ids.length) {
        viewportGridService.setActiveViewportId(
          ids[(ids.indexOf(activeViewportId) + direction + ids.length) % ids.length]
        );
      }
    },

    storePresentation: ({ viewportId }) =>
      cornerstoneViewportService.storePresentation({ viewportId }),
    updateVolumeData: ({ volume }) => volume.modified(),

    setViewportOrientation: ({ viewportId, orientation }) => {
      const viewport = imageViewport(viewportId);
      if (!(viewport instanceof PlanarViewport) || !viewport.canRenderOrientation(orientation)) {
        return;
      }
      const pane = viewportGridService.getAssignment(viewport.id);
      if (!pane || pane.source !== viewport.getSourceDisplaySetId()) {
        return;
      }
      // The host applies an orientation change in place, including after the grid
      // is restored. Keep just one owner of the requested view.
      return viewportGridService.setAssignments([{ ...pane, view: { ...pane.view, orientation } }]);
    },
  };

  const definitions = {
    ...actions,
    rotateViewportCW: { commandFn: actions.rotateViewportBy, options: { rotation: 90 } },
    rotateViewportCCW: { commandFn: actions.rotateViewportBy, options: { rotation: -90 } },
    rotateViewportCWSet: { commandFn: actions.setViewportRotation, options: { rotation: 90 } },
    incrementActiveViewport: actions.changeActiveViewport,
    decrementActiveViewport: {
      commandFn: actions.changeActiveViewport,
      options: { direction: -1 },
    },
    setViewportHorizontalFlip: {
      commandFn: actions.flipViewportHorizontal,
      options: { flipped: true },
    },
    setViewportVerticalFlip: {
      commandFn: actions.flipViewportVertical,
      options: { flipped: true },
    },
    scaleUpViewport: { commandFn: actions.scaleViewport, options: { direction: 1 } },
    scaleDownViewport: { commandFn: actions.scaleViewport, options: { direction: -1 } },
    fitViewportToWindow: { commandFn: actions.scaleViewport, options: { direction: 0 } },
    nextImage: { commandFn: actions.scroll, options: { direction: 1 } },
    previousImage: { commandFn: actions.scroll, options: { direction: -1 } },
    firstImage: { commandFn: actions.jumpToImage, options: { imageIndex: 0 } },
    lastImage: { commandFn: actions.jumpToImage, options: { imageIndex: -1 } },
  };

  return { actions, definitions };
}
