import { useState, useEffect } from 'react';
import debounce from 'lodash.debounce';
import { useSystem } from '@ohif/core';

import type { SegmentationData } from '../services/SegmentationService/SegmentationService';
import { segmentDisplayText } from '../utils/segmentDisplayText';

/** A segmentation with each segment's selection and description, for lists outside a pane. */
function toListedSegmentation(
  segmentation: SegmentationData,
  readableText: Record<string, string> | undefined
): SegmentationData {
  const segments = {};
  for (const [key, segment] of Object.entries(segmentation.segments)) {
    if (!segment) {
      continue;
    }
    segments[key] = {
      ...segment,
      active: segmentation.activeSegmentIndex === Number(key),
      displayText: segmentDisplayText(segment.cachedStats, readableText),
    };
  }
  return { ...segmentation, segments };
}

/**
 * Every segmentation of the session, whatever pane shows it.
 * @param options.subscribeToDataModified - also refresh after edits of the data
 * @param options.debounceTime - debounce of the refreshes, in milliseconds
 */
export function useSegmentations(options?: {
  subscribeToDataModified?: boolean;
  debounceTime?: number;
}): SegmentationData[] {
  const { subscribeToDataModified = false, debounceTime = 0 } = options || {};
  const { servicesManager } = useSystem();
  const { segmentationService, customizationService } = servicesManager.services;

  const [segmentations, setSegmentations] = useState<SegmentationData[]>([]);

  useEffect(() => {
    const update = () => {
      const readableText = customizationService.getCustomization(
        'panelSegmentation.readableText'
      ) as Record<string, string> | undefined;
      setSegmentations(
        segmentationService
          .getSegmentations()
          .map(segmentation => toListedSegmentation(segmentation, readableText))
      );
    };

    const debouncedUpdate =
      debounceTime > 0 ? debounce(update, debounceTime, { leading: true, trailing: true }) : update;

    update();

    const { EVENTS } = segmentationService;
    const events = [
      EVENTS.SEGMENTATION_ADDED,
      EVENTS.SEGMENTATION_MODIFIED,
      EVENTS.SEGMENTATION_REMOVED,
      ...(subscribeToDataModified ? [EVENTS.SEGMENTATION_DATA_MODIFIED] : []),
    ];
    const subscriptions = events.map(event =>
      segmentationService.subscribe(event, debouncedUpdate)
    );

    return () => {
      subscriptions.forEach(subscription => subscription.unsubscribe());
      if (debounceTime > 0) {
        (debouncedUpdate as ReturnType<typeof debounce>).cancel();
      }
    };
  }, [segmentationService, customizationService, debounceTime, subscribeToDataModified]);

  return segmentations;
}
