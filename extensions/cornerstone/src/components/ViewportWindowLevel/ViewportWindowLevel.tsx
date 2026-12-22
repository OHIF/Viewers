import React, { useEffect, useState } from 'react';
import { PanelSection, WindowLevel } from '@ohif/ui-next';
import { EVENTS, eventTarget, cache, utilities } from '@cornerstonejs/core';
import vtkColorMaps from '@kitware/vtk.js/Rendering/Core/ColorTransferFunction/ColorMaps';
import { useViewportDisplaySets } from '../../hooks/useViewportDisplaySets';
import { useViewportRendering } from '../../hooks/useViewportRendering';
import { getHistogram } from './getViewportVolumeHistogram';
import { getHistogramSource, readScalarData } from './utils';

type Histogram = Awaited<ReturnType<typeof getHistogram>>;

function LayerWindowLevel({
  viewportId,
  displaySet,
  foreground,
}: {
  viewportId: string;
  displaySet: AppTypes.DisplaySet;
  foreground: boolean;
}) {
  const { displaySetInstanceUID, Modality } = displaySet;
  const { viewport, windowLevel, setWindowLevel, setOpacity, opacity, colormap } =
    useViewportRendering(viewportId, { displaySetInstanceUID });
  const { volume, group, imageId } = getHistogramSource(viewport, displaySetInstanceUID) ?? {};
  const [result, setResult] = useState<{
    source: typeof volume | string;
    group?: number;
    histogram: Histogram;
  }>();

  useEffect(() => {
    if (!volume && !imageId) {
      return;
    }
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    const update = async () => {
      const data = volume ? readScalarData(volume, group) : cache.getImage(imageId)?.getPixelData();
      if (!data?.length) {
        return;
      }
      const histogram = await getHistogram(data, Modality);
      if (!disposed) {
        setResult({ source: volume ?? imageId, group, histogram });
      }
    };
    const schedule = (event?: CustomEvent) => {
      if (event && event.detail.volumeId !== volume?.volumeId) {
        return;
      }
      clearTimeout(timer);
      timer = setTimeout(() => {
        update().catch(error => console.warn('Unable to compute window level histogram', error));
      }, 100);
    };

    // Seed an already-loaded source as well as listening for late streaming frames.
    schedule();
    const events = volume
      ? [EVENTS.IMAGE_VOLUME_LOADING_COMPLETED, EVENTS.DYNAMIC_VOLUME_DIMENSION_GROUP_LOADED]
      : [];
    events.forEach(name => eventTarget.addEventListener(name, schedule));
    return () => {
      disposed = true;
      clearTimeout(timer);
      events.forEach(name => eventTarget.removeEventListener(name, schedule));
    };
  }, [volume, group, imageId, Modality]);

  if (!result?.histogram || result.source !== (volume ?? imageId) || result.group !== group) {
    return null;
  }

  const name = colormap?.name;
  return (
    <WindowLevel
      title={Modality}
      histogram={result.histogram}
      voi={windowLevel.windowWidth != null ? windowLevel : undefined}
      step={Modality === 'PT' ? 0.05 : 1}
      showOpacitySlider={foreground}
      colormap={
        name && (utilities.colormap.getColormap(name) ?? vtkColorMaps.getPresetByName(name))
      }
      onVOIChange={setWindowLevel}
      opacity={opacity}
      onOpacityChange={setOpacity}
    />
  );
}

export default function ViewportWindowLevel({ viewportId }: { viewportId: string }) {
  const { viewportDisplaySets } = useViewportDisplaySets(viewportId);
  return (
    <PanelSection defaultOpen>
      <PanelSection.Header>Window Level</PanelSection.Header>
      <PanelSection.Content className="bg-muted py-1">
        {viewportDisplaySets.map((displaySet, index) => (
          <LayerWindowLevel
            key={displaySet.displaySetInstanceUID}
            viewportId={viewportId}
            displaySet={displaySet}
            foreground={index > 0}
          />
        ))}
        {!viewportDisplaySets.length && (
          <div className="text-muted-foreground py-2 text-center text-sm">
            No window level data available
          </div>
        )}
      </PanelSection.Content>
    </PanelSection>
  );
}
