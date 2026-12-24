import { updateLayerAppearance } from '../utils/updateLayerAppearance';
import { useState, useSyncExternalStore } from 'react';
import { PlanarViewport, VolumeViewport3D, utilities } from '@cornerstonejs/core';
import { ButtonLocation, useSystem } from '@ohif/core';
import type { ColorbarPositionType, ColorbarOptions } from '../types/Colorbar';
import type { VolumeRenderingConfig } from '../types/VolumeRenderingConfig';
import { getWindowLevelReadout } from '../utils/voiLUTFunction';
import { useViewportDisplaySets } from './useViewportDisplaySets';
import { observeViewportLayer } from './viewportLayerStore';

type Options = { location?: number; displaySetInstanceUID?: string };

const positions: Record<number, ColorbarPositionType> = {
  [ButtonLocation.LeftMiddle]: 'left',
  [ButtonLocation.RightMiddle]: 'right',
  [ButtonLocation.TopMiddle]: 'top',
  [ButtonLocation.BottomMiddle]: 'bottom',
};
const tickPositions = { left: 'right', right: 'left', bottom: 'top', top: 'bottom' } as const;

export function useViewportRendering(viewportId?: string, options?: Options) {
  const { servicesManager, commandsManager } = useSystem();
  const { customizationService, cornerstoneViewportService } = servicesManager.services;
  const { viewportDisplaySets, foregroundDisplaySets } = useViewportDisplaySets(viewportId);
  const activeDisplaySetInstanceUID =
    options?.displaySetInstanceUID ??
    foregroundDisplaySets?.at(-1)?.displaySetInstanceUID ??
    viewportDisplaySets?.[0]?.displaySetInstanceUID;
  // The bounds of a layer span its data, never only the image on display: see observeViewportLayer.
  const store = observeViewportLayer(
    servicesManager.services,
    viewportId,
    activeDisplaySetInstanceUID
  );
  const { viewport, appearance, volumeAppearance, pixelValueRange, source, hasColorbar, voi } =
    useSyncExternalStore(store.subscribe, store.getSnapshot);
  const [colorbarPosition, setColorbarPosition] = useState<ColorbarPositionType>(
    positions[options?.location] ?? 'bottom'
  );

  const { presets, colorbarProperties, volumeRenderingPresets, volumeRenderingQualityRange } =
    getCustomizationData(customizationService);
  const isViewportBackgroundLight = utilities.isEqual(
    viewport?.defaultOptions?.background ?? [0, 0, 0],
    [1, 1, 1]
  );
  const allWindowLevelPresets = viewportDisplaySets
    .filter(ds => presets?.[ds.Modality as string])
    .map(ds => ({
      displaySetInstanceUID: ds.displaySetInstanceUID,
      modality: ds.Modality,
      presets: presets[ds.Modality as string],
    }));
  const windowLevelPresets =
    allWindowLevelPresets.find(entry => entry.displaySetInstanceUID === activeDisplaySetInstanceUID)
      ?.presets ?? [];

  function updateAppearance(patch: Parameters<PlanarViewport['setDisplaySetAppearance']>[1]) {
    if (
      !viewport ||
      cornerstoneViewportService.getCornerstoneViewport(viewportId) !== viewport ||
      !activeDisplaySetInstanceUID ||
      !viewport.getEffectiveDisplaySetAppearance(activeDisplaySetInstanceUID)
    ) {
      return;
    }
    updateLayerAppearance(viewport, activeDisplaySetInstanceUID, patch);
  }

  function toggleColorbar(overrides?: Partial<ColorbarOptions>) {
    if (!viewport || !viewportDisplaySets.length || !colorbarProperties) {
      return;
    }
    const position = tickPositions[colorbarPosition];
    const style = isViewportBackgroundLight
      ? {
          font: '13px Inter',
          color: '#000000',
          maxNumTicks: 8,
          tickSize: 5,
          tickWidth: 1,
          labelMargin: 3,
        }
      : undefined;
    commandsManager.runCommand('toggleViewportColorbar', {
      viewportId,
      displaySetInstanceUIDs: viewportDisplaySets.map(ds => ds.displaySetInstanceUID),
      options: {
        viewportId,
        colormaps: colorbarProperties.colormaps,
        ticks: { position, style },
        width: colorbarProperties.width,
        position: colorbarPosition,
        activeColormapName: colorbarProperties.colorbarInitialColormap || 'Grayscale',
        ...overrides,
      },
    });
  }

  function setOpacity(opacity: number) {
    updateAppearance({ opacity });
  }

  return {
    activeDisplaySetInstanceUID,
    viewport,
    is3DVolume: viewport instanceof VolumeViewport3D,
    isViewportBackgroundLight,
    viewportDisplaySets,
    voiRange: appearance?.voiRange,
    windowLevel: getWindowLevelReadout(appearance?.voiRange, voi?.VOILUTFunction),
    VOILUTFunction: voi?.VOILUTFunction,
    voiLUTSequenceApplied: Boolean(voi?.voiLUTSequenceApplied),
    setWindowLevel: preset =>
      commandsManager.runCommand('setViewportWindowLevel', {
        ...preset,
        viewportId,
        displaySetInstanceUID: activeDisplaySetInstanceUID,
      }),
    setVOIRange: voiRange => updateAppearance({ voiRange }),
    colormap: appearance?.colormap,
    setColormap: props =>
      commandsManager.runCommand('setViewportColormap', {
        ...props,
        viewportId,
        displaySetInstanceUID: activeDisplaySetInstanceUID,
      }),
    opacity: appearance?.opacity ?? 1,
    setOpacity,
    threshold: appearance?.colormap?.threshold,
    setThreshold: (threshold: number) =>
      updateAppearance({ colormap: { ...appearance?.colormap, threshold } }),
    pixelValueRange,
    layerSource: source,
    hasColorbar,
    toggleColorbar,
    colorbarProperties,
    colorbarPosition,
    setColorbarPosition,
    windowLevelPresets,
    allWindowLevelPresets,
    volumeAppearance,
    volumeRenderingPresets,
    volumeRenderingQualityRange,
  };
}

export default useViewportRendering;

function getCustomizationData(customizationService) {
  const presets = customizationService.getCustomization('cornerstone.windowLevelPresets');
  const colorbarProperties = customizationService.getCustomization('cornerstone.colorbar');
  const { volumeRenderingPresets = [], volumeRenderingQualityRange = { min: 1, max: 4, step: 1 } } =
    (customizationService.getCustomization(
      'cornerstone.3dVolumeRendering'
    ) as VolumeRenderingConfig) || {};
  return { presets, colorbarProperties, volumeRenderingPresets, volumeRenderingQualityRange };
}
