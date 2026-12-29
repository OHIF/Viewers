import React, { useEffect, useState } from 'react';
import { PanelSection, WindowLevel } from '@ohif/ui-next';
import { EVENTS, eventTarget, cache, utilities } from '@cornerstonejs/core';
import vtkColorMaps from '@kitware/vtk.js/Rendering/Core/ColorTransferFunction/ColorMaps';
import { useViewportDisplaySets } from '../../hooks/useViewportDisplaySets';
import { useViewportRendering } from '../../hooks/useViewportRendering';
import { getHistogram } from './getViewportVolumeHistogram';
import { countsImage, readScalarData } from './utils';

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
  const { layerSource, windowLevel, setWindowLevel, setOpacity, opacity, colormap } =
    useViewportRendering(viewportId, { displaySetInstanceUID });
  const { volume, group, imageId } = layerSource ?? {};
  const [result, setResult] = useState<{
    source: typeof volume | string;
    group?: number;
    histogram: Histogram;
  }>();

  useEffect(() => {
    if (!volume && !imageId) {
      return;
    }
    // The read whose histogram may show: the newest one, and none once the data changed since.
    let current: object | undefined;
    let timer: ReturnType<typeof setTimeout>;
    const update = async () => {
      const read = {};
      current = read;
      const data = volume ? readScalarData(volume, group) : cache.getImage(imageId)?.getPixelData();
      if (!data?.length) {
        // The data of the last histogram is not all in any more.
        setResult(undefined);
        return;
      }
      const histogram = await getHistogram(data, Modality);
      if (read === current) {
        setResult({ source: volume ?? imageId, group, histogram });
      }
    };
    const schedule = (event?: CustomEvent) => {
      if (event && event.detail.volumeId !== volume?.volumeId) {
        return;
      }
      current = undefined;
      clearTimeout(timer);
      timer = setTimeout(() => {
        update().catch(error => console.warn('Unable to compute window level histogram', error));
      }, 100);
    };

    // An image can leave the cache long after its load, which no event of the volume tells.
    const onImageRemoved = ({ detail }: CustomEvent<{ imageId: string }>) => {
      if (volume && countsImage(volume, group, detail.imageId)) {
        schedule();
      }
    };

    // Seed an already-loaded source as well as listening for late streaming frames.
    schedule();
    const events = volume
      ? [
          EVENTS.IMAGE_VOLUME_LOADING_COMPLETED,
          EVENTS.IMAGE_VOLUME_LOADING_CANCELLED,
          EVENTS.DYNAMIC_VOLUME_DIMENSION_GROUP_LOADED,
        ]
      : [];
    events.forEach(name => eventTarget.addEventListener(name, schedule));
    eventTarget.addEventListener(EVENTS.IMAGE_CACHE_IMAGE_REMOVED, onImageRemoved);
    return () => {
      current = undefined;
      clearTimeout(timer);
      events.forEach(name => eventTarget.removeEventListener(name, schedule));
      eventTarget.removeEventListener(EVENTS.IMAGE_CACHE_IMAGE_REMOVED, onImageRemoved);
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
