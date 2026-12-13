import React, { useEffect, useState } from 'react';
import { utilities } from '@cornerstonejs/core';
import { useActiveViewportSegmentationRepresentations } from '@ohif/extension-cornerstone';
import { useSystem } from '@ohif/core';
import { Button } from '@ohif/ui-next';

export default function PanelRoiThresholdSegmentation() {
  const { commandsManager, servicesManager } = useSystem();
  const { segmentationService, cornerstoneViewportService } = servicesManager.services;
  const { segmentationsWithRepresentations: rows } = useActiveViewportSegmentationRepresentations();
  const segmentations = (rows ?? [])
    .map(row => row.segmentation)
    .filter(mask => mask.representationData.Labelmap && mask.segments[1]);
  const viewportId = rows?.[0]?.representation.viewportId;
  const viewport = viewportId && cornerstoneViewportService.getCornerstoneViewport(viewportId);
  const group = viewport ? utilities.getViewportDimensionGroup(viewport) : undefined;
  const key = JSON.stringify([viewportId, group, segmentations.map(mask => mask.segmentationId)]);
  const [result, setResult] = useState<{ key: string; volume: number }>();
  const tmtvValue = result?.key === key ? result.volume : undefined;

  // A group total belongs to this panel. Writing every segmentation back into
  // the source would invalidate in-flight measurements from those same pixels.
  useEffect(() => {
    const [, , ids] = JSON.parse(key);
    if (!ids.length || !viewport) return;
    let current = true;
    let timer: ReturnType<typeof setTimeout>;
    function schedule() {
      clearTimeout(timer);
      timer = setTimeout(async () => {
        const masks = ids.map(id => segmentationService.getSegmentation(id));
        if (!masks.every(Boolean)) return;
        let stats;
        try {
          stats = await commandsManager.runCommand('calculateTMTV', {
            segmentations: masks,
            viewport,
          });
        } catch (error) {
          if (current) console.warn('Cannot calculate TMTV', error);
          return;
        }
        if (current && stats) setResult({ key, volume: stats.tmtv });
      }, 100);
    }
    schedule();
    const subscription = segmentationService.subscribe(
      segmentationService.EVENTS.SEGMENTATION_DATA_MODIFIED,
      ({ segmentationId, voxelsUnchanged }) => {
        if (ids.includes(segmentationId) && !voxelsUnchanged) {
          setResult(undefined);
          schedule();
        }
      }
    );
    return () => {
      current = false;
      clearTimeout(timer);
      subscription.unsubscribe();
    };
  }, [commandsManager, segmentationService, key, viewport]);

  const handleExportCSV = () => {
    if (!segmentations.length) {
      return;
    }

    commandsManager.runCommand('exportTMTVReportCSV', {
      segmentations,
      config: {},
    });
  };

  return (
    <div className="mb-1 flex flex-col">
      <div className="invisible-scrollbar overflow-y-auto overflow-x-hidden">
        <div className="bg-popover flex items-baseline justify-between px-2 py-1">
          <div className="py-1">
            <span className="text-muted-foreground text-base font-bold uppercase">{'TMTV: '}</span>
            <span className="text-foreground">
              {tmtvValue != null ? `${tmtvValue.toFixed(3)} mL` : ''}
            </span>
          </div>
          <div className="flex items-center">
            <Button
              dataCY="exportTmtvCsvReport"
              size="sm"
              variant="ghost"
              onClick={handleExportCSV}
            >
              <span className="pl-1">CSV</span>
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
