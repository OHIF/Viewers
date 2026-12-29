import React, { useState } from 'react';
import {
  Tabs,
  TabsList,
  TabsTrigger,
  TabsContent,
  Numeric,
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
} from '@ohif/ui-next';
import { useViewportRendering } from '../../hooks/useViewportRendering';

interface VOIManualControlMenuProps {
  viewportId: string;
  className?: string;
}

const TABS = {
  MINMAX: 'minmax',
  MANUAL: 'manual',
};

/**
 * The step of the sliders: 1 for ranges of a hundred values or more, as CT
 * numbers, and about a hundredth of a smaller range, as PET SUVs.
 */
export function getSliderStep(span: number): number {
  return span > 0 && span < 100 ? 10 ** Math.floor(Math.log10(span / 100)) : 1;
}

/**
 * Use the range of the layer's loaded data and include the entire current window.
 * Scrolling to another image never narrows the sliders or clips the window.
 */
export function getSliderBounds(
  pixelValueRange: { min: number; max: number },
  voiRange: { lower: number; upper: number },
  windowLevel: { windowWidth: number; windowCenter: number }
) {
  const min = Math.min(pixelValueRange.min, voiRange.lower, windowLevel.windowCenter);
  const max = Math.max(pixelValueRange.max, voiRange.upper, windowLevel.windowCenter);
  const step = getSliderStep(max - min);
  return {
    min,
    max,
    step,
    // A window is never narrower than one step: Cornerstone takes no window of width 0.
    width: { min: step, max: Math.max(max - min, windowLevel.windowWidth) },
  };
}

function layerLabel(displaySet: AppTypes.DisplaySet): string {
  return (
    `${displaySet.SeriesDescription ?? ''}`.trim() ||
    displaySet.Modality ||
    displaySet.displaySetInstanceUID
  );
}

function VOIManualControlMenu({ viewportId, className }: VOIManualControlMenuProps) {
  const { viewportDisplaySets, activeDisplaySetInstanceUID: topDisplaySetUID } =
    useViewportRendering(viewportId);
  const [pickedDisplaySetUID, setPickedDisplaySetUID] = useState<string>();
  // The layer the reader picked while the pane still shows it, else the top
  // layer, as the window presets: after the pane changes its display sets the
  // menu never writes to a layer that is no longer drawn.
  const selectedDisplaySetUID = viewportDisplaySets.some(
    ds => ds.displaySetInstanceUID === pickedDisplaySetUID
  )
    ? pickedDisplaySetUID
    : topDisplaySetUID;

  const { voiRange, setVOIRange, windowLevel, setWindowLevel, pixelValueRange } =
    useViewportRendering(viewportId, { displaySetInstanceUID: selectedDisplaySetUID });

  if (!voiRange) {
    return null;
  }

  const { upper, lower } = voiRange;
  const { windowWidth, windowCenter } = windowLevel;
  const { min, max, step, width } = getSliderBounds(pixelValueRange, voiRange, {
    windowWidth,
    windowCenter,
  });

  const selectedDisplaySet = viewportDisplaySets.find(
    ds => ds.displaySetInstanceUID === selectedDisplaySetUID
  );

  return (
    <div className={className}>
      <div className="bg-popover w-72 rounded-lg p-4 shadow-md">
        <Tabs defaultValue={TABS.MINMAX}>
          <div className="mb-4 flex items-center space-x-2">
            {viewportDisplaySets.length > 1 && (
              <Select
                value={selectedDisplaySetUID}
                onValueChange={setPickedDisplaySetUID}
              >
                <SelectTrigger>
                  <SelectValue>
                    {selectedDisplaySet ? layerLabel(selectedDisplaySet) : 'Select Display Set'}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {viewportDisplaySets.map(ds => (
                    <SelectItem
                      key={ds.displaySetInstanceUID}
                      value={ds.displaySetInstanceUID}
                    >
                      {layerLabel(ds)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
            <TabsList className="w-full flex-1">
              <TabsTrigger
                value={TABS.MINMAX}
                className="flex-1"
              >
                Min/Max
              </TabsTrigger>
              <TabsTrigger
                value={TABS.MANUAL}
                className="flex-1"
              >
                Manual
              </TabsTrigger>
            </TabsList>
          </div>

          <TabsContent value={TABS.MINMAX}>
            <Numeric.Container
              mode="doubleRange"
              min={min}
              max={max}
              values={[lower, upper]}
              step={step}
              className="space-y-1"
              onChange={(vals: [number, number]) => {
                const [newLower, newUpper] = vals;
                if (newUpper > newLower && (newLower !== lower || newUpper !== upper)) {
                  setVOIRange({ lower: newLower, upper: newUpper });
                }
              }}
            >
              <Numeric.DoubleRange showNumberInputs />
            </Numeric.Container>
          </TabsContent>
          <TabsContent value={TABS.MANUAL}>
            <div className="space-y-1">
              <Numeric.Container
                mode="singleRange"
                min={width.min}
                max={width.max}
                step={step}
                value={windowWidth}
                className="space-y-1"
                onChange={(val: number) => {
                  if (val > 0 && val !== windowWidth) {
                    setWindowLevel({ windowWidth: val, windowCenter });
                  }
                }}
              >
                <div className="flex items-center space-x-2">
                  <Numeric.Label>W:</Numeric.Label>
                  <Numeric.SingleRange showNumberInput />
                </div>
              </Numeric.Container>

              <Numeric.Container
                mode="singleRange"
                min={min}
                max={max}
                step={step}
                value={windowCenter}
                className="space-y-1"
                onChange={(val: number) => {
                  if (val !== windowCenter) {
                    setWindowLevel({ windowWidth, windowCenter: val });
                  }
                }}
              >
                <div className="flex items-center space-x-2">
                  <Numeric.Label>L:</Numeric.Label>
                  <Numeric.SingleRange showNumberInput />
                </div>
              </Numeric.Container>
            </div>
          </TabsContent>
        </Tabs>
      </div>
    </div>
  );
}

export default VOIManualControlMenu;
