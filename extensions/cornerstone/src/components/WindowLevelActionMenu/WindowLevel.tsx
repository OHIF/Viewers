import React, { ReactElement, useEffect, useRef, useState } from 'react';
import { AllInOneMenu, ScrollArea, Switch, Tabs, TabsList, TabsTrigger } from '@ohif/ui-next';
import { useViewportRendering } from '../../hooks/useViewportRendering';
import { hasSUVScale, windowLevelPresetRange } from '../../utils/windowLevelPresetRange';
import type { WindowLevelPreset } from '../../types/WindowLevel';
import { updateLayerAppearance } from '../../utils/updateLayerAppearance';
import { useTranslation } from 'react-i18next';

type VOIRange = { lower: number; upper: number };
/** The layer whose window a preview changed, and its window override before. */
type Preview = {
  current: {
    viewport: Parameters<typeof updateLayerAppearance>[0];
    displaySetUID: string;
    voiRange?: VOIRange;
  } | null;
};

/** Gives the previewed layer its window back; no range removes the override. */
function restorePreview({ current: before }: Preview) {
  if (before) {
    updateLayerAppearance(before.viewport, before.displaySetUID, { voiRange: before.voiRange });
  }
}

function endPreview(preview: Preview) {
  restorePreview(preview);
  preview.current = null;
}

export function WindowLevel({ viewportId }: { viewportId?: string } = {}): ReactElement<any> {
  const { t } = useTranslation('WindowLevelActionMenu');
  // The image layers of the pane that have presets for their modality, source first.
  const { allWindowLevelPresets: layers } = useViewportRendering(viewportId);
  const [pickedDisplaySetUID, setPickedDisplaySetUID] = useState<string>();
  // The tab the reader picked while the pane still shows that layer, else the
  // top layer, such as the PT over a CT. After the pane changes its display sets
  // the menu never writes to a layer that is no longer drawn.
  const activeDisplaySetUID = (
    layers.find(layer => layer.displaySetInstanceUID === pickedDisplaySetUID) ?? layers.at(-1)
  )?.displaySetInstanceUID;

  const { viewport, viewportDisplaySets, windowLevelPresets, setVOIRange, VOILUTFunction } =
    useViewportRendering(viewportId, {
      displaySetInstanceUID: activeDisplaySetUID,
    });

  const [showPreview, setShowPreview] = useState(false);
  // The window before the pointer previewed the first preset, given back when it
  // leaves the presets. A ref, because the pointer leaves one preset and enters
  // the next in the same event, before a render.
  const beforePreview = useRef<Preview['current']>(null);
  // A preview still shown when the menu closes, as on Escape, is given back.
  useEffect(() => () => endPreview(beforePreview), []);

  const layer = viewportDisplaySets.find(ds => ds.displaySetInstanceUID === activeDisplaySetUID);
  const suv = layer?.Modality === 'PT' && hasSUVScale(layer.imageIds?.[0]);
  const presets = Object.values<WindowLevelPreset>(windowLevelPresets).filter(
    preset => !preset.requiresSUV || suv
  );
  const applyPreset = (preset: WindowLevelPreset) => {
    const range = windowLevelPresetRange(preset, VOILUTFunction);
    if (range) {
      setVOIRange(range);
    }
  };

  const startPreview = (preset: WindowLevelPreset) => {
    if (!beforePreview.current && viewport && activeDisplaySetUID) {
      const voiRange = viewport.getDisplaySetAppearance(activeDisplaySetUID)?.voiRange;
      beforePreview.current = {
        viewport,
        displaySetUID: activeDisplaySetUID,
        voiRange: voiRange && { ...voiRange },
      };
    }
    applyPreset(preset);
  };

  const setPreview = (preview: boolean) => {
    setShowPreview(preview);
    if (!preview) {
      endPreview(beforePreview);
    }
  };

  return (
    <>
      {layers.length > 1 && (
        <div className="flex h-8 w-full flex-shrink-0 items-center justify-center px-2 text-base">
          <Tabs
            value={activeDisplaySetUID}
            onValueChange={displaySetUID => {
              endPreview(beforePreview);
              setPickedDisplaySetUID(displaySetUID);
            }}
          >
            <TabsList>
              {layers.map(layer => (
                <TabsTrigger
                  key={layer.displaySetInstanceUID}
                  value={layer.displaySetInstanceUID}
                >
                  {layer.modality}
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

      <div className="h-[175px] flex-grow">
        <ScrollArea className="h-full w-full">
          <div
            className="p-1"
            onMouseLeave={() => endPreview(beforePreview)}
          >
            {presets.map((preset, index) => (
              <AllInOneMenu.Item
                key={index}
                label={t(preset.description)}
                secondaryLabel={
                  preset.voiRange
                    ? [preset.voiRange.lower, preset.voiRange.upper].join(' – ')
                    : `${preset.window} / ${preset.level}`
                }
                useIconSpace={false}
                onClick={() => {
                  applyPreset(preset);
                  // The clicked preset stays when the pointer leaves.
                  beforePreview.current = null;
                }}
                onMouseEnter={() => {
                  if (showPreview) {
                    startPreview(preset);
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
