import React, { ReactElement, useEffect, useRef, useState } from 'react';
import type { Types } from '@cornerstonejs/core';
import { AllInOneMenu, ScrollArea, Switch, Tabs, TabsList, TabsTrigger } from '@ohif/ui-next';
import { useViewportRendering } from '../../hooks/useViewportRendering';
import type { ColorMapPreset } from '../../types/Colormap';
import { updateLayerAppearance } from '../../utils/updateLayerAppearance';
import { useTranslation } from 'react-i18next';

// The colormaps that leave a fused overlay opaque; any other one blends it at half opacity.
const OPAQUE_COLORMAPS = ['Grayscale', 'X Ray'];

/** The layer whose colormap a preview changed, and its colormap and opacity overrides before. */
type Preview = {
  current: {
    viewport: Parameters<typeof updateLayerAppearance>[0];
    displaySetUID: string;
    colormap?: Types.AppearanceColormap;
    opacity?: number;
  } | null;
};

/** Gives the previewed layer its colormap and opacity back; undefined fields remove overrides. */
function restorePreview({ current: before }: Preview) {
  if (before) {
    updateLayerAppearance(before.viewport, before.displaySetUID, {
      colormap: before.colormap && { name: undefined, ...before.colormap },
      opacity: before.opacity,
    });
  }
}

function endPreview(preview: Preview) {
  restorePreview(preview);
  preview.current = null;
}

export function Colormap({ viewportId }: { viewportId?: string } = {}): ReactElement<any> {
  const { t } = useTranslation('WindowLevelActionMenu');
  const { viewportDisplaySets, activeDisplaySetInstanceUID: topDisplaySetUID } =
    useViewportRendering(viewportId);
  const [pickedDisplaySetUID, setPickedDisplaySetUID] = useState<string>();
  // The tab the reader picked while the pane still shows that layer, else the
  // top layer, such as the PT over a CT: the same default as the window presets.
  const activeDisplaySetUID = viewportDisplaySets.some(
    ds => ds.displaySetInstanceUID === pickedDisplaySetUID
  )
    ? pickedDisplaySetUID
    : topDisplaySetUID;

  const { viewport, colorbarProperties, setColormap } = useViewportRendering(viewportId, {
    displaySetInstanceUID: activeDisplaySetUID,
  });
  const colormaps: ColorMapPreset[] = colorbarProperties?.colormaps ?? [];
  // A layer over the source of a fusion. The source is never blended with the background.
  const isOverlay =
    viewportDisplaySets.length > 1 &&
    activeDisplaySetUID !== viewportDisplaySets[0]?.displaySetInstanceUID;

  const [showPreview, setShowPreview] = useState(false);
  // The colormap before the pointer previewed the first one, given back when it
  // leaves the colormaps. A ref, because the pointer leaves one colormap and
  // enters the next in the same event, before a render.
  const beforePreview = useRef<Preview['current']>(null);
  // A preview still shown when the menu closes, as on Escape, is given back.
  useEffect(() => () => endPreview(beforePreview), []);

  const applyColormap = (colormap: ColorMapPreset) => {
    setColormap({
      // Cornerstone keeps the threshold and the opacity mapping of the layer.
      colormap: { name: colormap.Name },
      ...(isOverlay && { opacity: OPAQUE_COLORMAPS.includes(colormap.Name) ? 1 : 0.5 }),
    });
  };

  const startPreview = (colormap: ColorMapPreset) => {
    if (!beforePreview.current && viewport && activeDisplaySetUID) {
      const overrides = viewport.getDisplaySetAppearance(activeDisplaySetUID);
      beforePreview.current = {
        viewport,
        displaySetUID: activeDisplaySetUID,
        colormap: overrides?.colormap && { ...overrides.colormap },
        opacity: overrides?.opacity,
      };
    }
    applyColormap(colormap);
  };

  const setPreview = (preview: boolean) => {
    setShowPreview(preview);
    if (!preview) {
      endPreview(beforePreview);
    }
  };

  return (
    <>
      {viewportDisplaySets.length > 1 && (
        <div className="flex h-8 w-full flex-shrink-0 items-center justify-center px-2 text-base">
          <Tabs
            value={activeDisplaySetUID}
            onValueChange={displaySetUID => {
              endPreview(beforePreview);
              setPickedDisplaySetUID(displaySetUID);
            }}
          >
            <TabsList>
              {viewportDisplaySets.map(ds => (
                <TabsTrigger
                  key={ds.displaySetInstanceUID}
                  value={ds.displaySetInstanceUID}
                >
                  {ds.Modality}
                </TabsTrigger>
              ))}
            </TabsList>
          </Tabs>
        </div>
      )}

      <div
        className="hover:bg-accent flex h-8 w-full flex-shrink-0 cursor-pointer items-center px-2 text-base hover:rounded"
        onClick={() => setPreview(!showPreview)}
      >
        <span className="flex-shrink-0">{t('Preview in viewport')}</span>
        <Switch
          className="ml-auto flex-shrink-0"
          checked={showPreview}
          onCheckedChange={setPreview}
        />
      </div>

      <AllInOneMenu.DividerItem />

      <div className="h-[300px] flex-grow">
        <ScrollArea className="h-full w-full">
          <div
            className="p-1"
            onMouseLeave={() => endPreview(beforePreview)}
          >
            {colormaps.map((colormap, index) => (
              <AllInOneMenu.Item
                key={index}
                label={t(`Colormaps:${colormap.Name}`, { defaultValue: colormap.Name })}
                useIconSpace={false}
                onClick={() => {
                  applyColormap(colormap);
                  // The clicked colormap stays when the pointer leaves.
                  beforePreview.current = null;
                }}
                onMouseEnter={() => {
                  if (showPreview) {
                    startPreview(colormap);
                  }
                }}
                onMouseLeave={() => restorePreview(beforePreview)}
              />
            ))}
          </div>
        </ScrollArea>
      </div>
    </>
  );
}
