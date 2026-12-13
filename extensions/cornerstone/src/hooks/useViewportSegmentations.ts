import { useState, useEffect } from 'react';
import debounce from 'lodash.debounce';
import { Enums as CoreEnums } from '@cornerstonejs/core';
import { Enums } from '@cornerstonejs/tools';
import { roundNumber } from '@ohif/core/src/utils';
import {
  SegmentationData,
  SegmentationRepresentation,
} from '../services/SegmentationService/SegmentationService';
import { useSystem } from '@ohif/core';
import { statisticsGroup, statsForGroup } from '../utils/segmentStatistics';
const excludedModalities = ['SM', 'OT', 'DOC', 'ECG'];

type PanelSegment = SegmentationData['segments'][number] & {
  displayText: { primary: string[]; secondary: string[] };
};
type PanelSegmentation = Omit<SegmentationData, 'segments'> & {
  segments: Record<number, PanelSegment>;
};

function mapSegmentationToDisplay(
  segmentation: SegmentationData,
  customizationService,
  viewport
): PanelSegmentation {
  const group = statisticsGroup(viewport, segmentation);
  const { label, segments, fallbackLabel } = segmentation;

  // Get the readable text mapping once
  const readableTextMap = customizationService.getCustomization('panelSegmentation.readableText');

  // Helper function to recursively map cachedStats to readable display text
  function mapStatsToDisplay(stats, indent = 0) {
    const primary = [];
    const indentation = '  '.repeat(indent);

    for (const key in stats) {
      if (Object.prototype.hasOwnProperty.call(stats, key)) {
        const value = stats[key];
        const readableText = readableTextMap?.[key];

        if (!readableText) {
          continue;
        }

        if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
          // Add empty row before category (except for the first category)
          if (primary.length > 0) {
            primary.push('');
          }
          // Add category title
          primary.push(`${indentation}${readableText}`);
          // Recursively handle nested objects
          primary.push(...mapStatsToDisplay(value, indent + 1));
        } else {
          // For non-nested values, don't add empty rows
          primary.push(`${indentation}${readableText}: ${roundNumber(value, 2)}`);
        }
      }
    }

    return primary;
  }

  // Get customization for display text mapping
  const displayTextMapper = segment => {
    const defaultDisplay = {
      primary: [],
      secondary: [],
    };

    // If the segment has cachedStats, map it to readable text
    if (segment.cachedStats) {
      const primary = mapStatsToDisplay(segment.cachedStats);
      defaultDisplay.primary = primary;
    }

    return defaultDisplay;
  };

  const updatedSegments: Record<number, PanelSegment> = {};

  Object.entries(segments).forEach(([segmentIndex, segment]) => {
    const scoped = { ...segment, cachedStats: statsForGroup(segment.cachedStats, group) };
    updatedSegments[Number(segmentIndex)] = {
      ...scoped,
      displayText: displayTextMapper(scoped),
    };
  });

  // Map the segments and apply the display text mapper
  return {
    ...segmentation,
    label,
    fallbackLabel,
    segments: updatedSegments,
  };
}

/**
 * Represents the combination of segmentation data and its representation in a viewport.
 */
type ViewportSegmentationRepresentation = {
  segmentationsWithRepresentations: {
    representation: SegmentationRepresentation;
    segmentation: PanelSegmentation;
  }[];
  disabled: boolean;
};

/**
 * Custom hook that provides segmentation data and their representations for the active viewport.
 * @param options - The options object.
 * @param options.servicesManager - The services manager object.
 * @param options.subscribeToDataModified - Whether to subscribe to segmentation data modifications.
 * @param options.debounceTime - Debounce time in milliseconds for updates.
 * @returns An array of segmentation data and their representations for the active viewport.
 */
export function useViewportSegmentations({
  viewportId,
  subscribeToDataModified = false,
  debounceTime = 0,
}: {
  viewportId: string;
  subscribeToDataModified?: boolean;
  debounceTime?: number;
}): ViewportSegmentationRepresentation {
  const { servicesManager } = useSystem();
  const {
    segmentationService,
    viewportGridService,
    customizationService,
    displaySetService,
    cornerstoneViewportService,
  } = servicesManager.services;

  const [result, setResult] = useState<
    ViewportSegmentationRepresentation & { viewportId: string }
  >();

  useEffect(() => {
    const update = () => {
      const displaySetUIDs = viewportGridService.getDisplaySetsUIDsForViewport(viewportId);

      const displaySet =
        displaySetUIDs?.length && displaySetService.getDisplaySetByUID(displaySetUIDs[0]);
      if (!displaySet || excludedModalities.includes(displaySet.Modality)) {
        setResult({ viewportId, segmentationsWithRepresentations: [], disabled: true });
        return;
      }

      const viewport = cornerstoneViewportService.getCornerstoneViewport(viewportId);
      const newSegmentationsWithRepresentations = segmentationService
        .getPanelSegmentations(viewportId)
        .map(representation => {
          const segmentation = segmentationService.getSegmentation(representation.segmentationId);
          const mappedSegmentation = mapSegmentationToDisplay(
            segmentation,
            customizationService,
            viewport
          );
          return {
            representation,
            segmentation: mappedSegmentation,
          };
        });

      setResult({
        viewportId,
        segmentationsWithRepresentations: newSegmentationsWithRepresentations,
        disabled: false,
      });
    };

    const debouncedUpdate =
      debounceTime > 0 ? debounce(update, debounceTime, { leading: true, trailing: true }) : update;

    update();
    const stop = segmentationService.subscribeToViewport(viewportId, event => {
      if (
        event?.type === CoreEnums.Events.CAMERA_MODIFIED ||
        (!subscribeToDataModified && event?.type === Enums.Events.SEGMENTATION_DATA_MODIFIED)
      ) {
        return;
      }
      debouncedUpdate();
    });

    const subscriptions = [
      viewportGridService.subscribe(
        viewportGridService.EVENTS.ACTIVE_VIEWPORT_ID_CHANGED,
        debouncedUpdate
      ),
      viewportGridService.subscribe(viewportGridService.EVENTS.GRID_STATE_CHANGED, debouncedUpdate),
    ];

    return () => {
      stop?.();
      subscriptions.forEach(subscription => subscription.unsubscribe());
      if (debounceTime > 0) {
        debouncedUpdate.cancel();
      }
    };
  }, [
    cornerstoneViewportService,
    segmentationService,
    viewportGridService,
    customizationService,
    displaySetService,
    debounceTime,
    subscribeToDataModified,
    viewportId,
  ]);

  // React can paint a new pane before its subscription runs.
  if (result?.viewportId !== viewportId || !result) {
    return { segmentationsWithRepresentations: [], disabled: true };
  }
  return {
    segmentationsWithRepresentations: result.segmentationsWithRepresentations,
    disabled: result.disabled,
  };
}
