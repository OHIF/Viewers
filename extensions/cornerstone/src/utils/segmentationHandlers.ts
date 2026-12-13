import * as cornerstoneTools from '@cornerstonejs/tools';
import { statisticsGroup, statsForGroup, mergeNamedStats } from './segmentStatistics';
import type { Types } from '@cornerstonejs/core';
import { calculateSegmentStats } from './updateSegmentationStats';
import { useSelectedSegmentationsForViewportStore } from '../stores';
import { SegmentationRepresentations } from '@cornerstonejs/tools/enums';

/** Keep separate timers for different masks. If another edit invalidates
 * a running job, include its pending groups in the replacement job. */
export function setupSegmentationDataModifiedHandler({
  segmentationService,
  customizationService,
  commandsManager,
  cornerstoneViewportService,
  viewportGridService,
}) {
  type Job = { timer?: ReturnType<typeof setTimeout>; groups: Set<number | undefined> };
  const pending = new Map<string, Job>();

  async function measure(segmentationId: string, job: Job, viewport?: Types.IViewport) {
    const mask = segmentationService.getSegmentation(segmentationId);
    const group = statisticsGroup(viewport, mask);
    const fresh = cornerstoneTools.utilities.captureRevision({ segmentationId }, viewport);
    const current = () =>
      pending.get(segmentationId) === job &&
      fresh() &&
      (!viewport || cornerstoneViewportService.getCornerstoneViewport(viewport.id) === viewport);
    const readableText = customizationService.getCustomization('panelSegmentation.readableText');
    if (viewport) {
      for (const index of Object.keys(mask.segments).map(Number)) {
        if (
          index > 0 &&
          statsForGroup(mask.segments[index]?.cachedStats, group)?.namedStats?.bidirectional
        ) {
          commandsManager.runCommand('runSegmentBidirectional', {
            segmentationId,
            segmentIndex: index,
            viewportId: viewport.id,
            navigate: false,
          });
        }
      }
    }
    const result = await calculateSegmentStats({
      segmentation: mask,
      segmentationId,
      readableText,
      viewport,
    });
    if (!result) return;
    for (const [segmentIndex, values] of result.changes) {
      if (!current()) return;
      const segment = segmentationService.getSegmentation(segmentationId)?.segments[segmentIndex];
      if (segment)
        cornerstoneTools.segmentation.updateSegment(
          { segmentationId, segmentIndex },
          { cachedStats: mergeNamedStats(segment.cachedStats, values, result.group) }
        );
    }
  }

  function panes(segmentationId: string, groups: Job['groups']) {
    const ids = new Set<string>([
      viewportGridService.getActiveViewportId(),
      ...cornerstoneViewportService.getViewportIds(),
    ]);
    const mask = segmentationService.getSegmentation(segmentationId);
    const views = new Map<number | undefined, Types.IViewport>();
    for (const id of ids) {
      if (!id) continue;
      const viewport = cornerstoneViewportService.getCornerstoneViewport(id);
      const view = viewport && segmentationService.getViewportDisplay(id);
      if (!view?.inspect({ segmentationId })?.eligible) continue;
      const group = statisticsGroup(viewport, mask);
      if (!groups.has(undefined) && !groups.has(group)) continue;
      if (!views.has(group)) views.set(group, viewport);
    }
    if (!views.size && groups.has(undefined)) views.set(undefined, undefined);
    return [...views.values()];
  }

  const listener = segmentationService.subscribe(
    segmentationService.EVENTS.SEGMENTATION_DATA_MODIFIED,
    ({ segmentationId, dimensionGroupNumber, voxelsUnchanged }) => {
      if (
        voxelsUnchanged ||
        customizationService.getCustomization('panelSegmentation.disableUpdateSegmentationStats')
      )
        return;
      if (!segmentationService.getSegmentation(segmentationId)) return;
      const previous = pending.get(segmentationId);
      clearTimeout(previous?.timer);
      const job: Job = { groups: previous?.groups ?? new Set() };
      job.groups.add(dimensionGroupNumber);
      const fresh = cornerstoneTools.utilities.captureRevision({ segmentationId });
      pending.set(segmentationId, job);
      job.timer = setTimeout(async () => {
        try {
          if (!fresh()) return;
          const results = await Promise.allSettled(
            panes(segmentationId, job.groups).map(viewport =>
              measure(segmentationId, job, viewport)
            )
          );
          for (const result of results) {
            if (result.status === 'rejected')
              console.warn('Cannot update segment statistics', segmentationId, result.reason);
          }
        } catch (error) {
          console.warn('Cannot update segment statistics', segmentationId, error);
        } finally {
          if (pending.get(segmentationId) === job) pending.delete(segmentationId);
        }
      }, 1000);
    }
  );

  return {
    unsubscribe() {
      listener.unsubscribe();
      for (const job of pending.values()) clearTimeout(job.timer);
      pending.clear();
    },
  };
}

/**
 * Sets up the handler for segmentation modification events
 */
export function setupSegmentationModifiedHandler({ segmentationService }) {
  const { unsubscribe } = segmentationService.subscribe(
    segmentationService.EVENTS.SEGMENTATION_MODIFIED,
    async ({ segmentationId }) => {
      const segmentation = segmentationService.getSegmentation(segmentationId);

      if (!segmentation) {
        return;
      }

      const annotationState = cornerstoneTools.annotation.state.getAllAnnotations();
      const bidirectionalAnnotations = annotationState.filter(
        annotation =>
          annotation.metadata.toolName === cornerstoneTools.SegmentBidirectionalTool.toolName
      );

      const segmentIndices = Object.keys(segmentation.segments)
        .map(index => parseInt(index))
        .filter(index => index > 0);

      // check if there is a bidirectional data that exists but the segment
      // does not exists anymore we need to remove the bidirectional data
      const bidirectionalAnnotationsToRemove = bidirectionalAnnotations.filter(
        annotation =>
          annotation.metadata.segmentationId === segmentationId &&
          !segmentIndices.includes(annotation.metadata.segmentIndex)
      );

      const toRemoveUIDs = bidirectionalAnnotationsToRemove.map(
        annotation => annotation.annotationUID
      );

      toRemoveUIDs.forEach(uid => {
        cornerstoneTools.annotation.state.removeAnnotation(uid);
      });
    }
  );

  return { unsubscribe };
}

/**
 * Sets up auto tab switching for when the first segmentation is added into the viewer.
 */
export function setUpSelectedSegmentationsForViewportHandler({ segmentationService }) {
  const selectedSegmentationsForViewportEvents = [
    segmentationService.EVENTS.SEGMENTATION_MODIFIED,
    segmentationService.EVENTS.DISPLAY_MODIFIED,
  ];

  const unsubscribeSelectedSegmentationsForViewportEvents = selectedSegmentationsForViewportEvents
    .map(eventName =>
      segmentationService.subscribe(eventName, event => {
        const { viewportId } = event;

        if (!viewportId) {
          return;
        }

        const { selectedSegmentationsForViewport, setSelectedSegmentationsForViewport } =
          useSelectedSegmentationsForViewportStore.getState();

        const representations = segmentationService.getPanelSegmentations(viewportId);

        const activeRepresentation = representations.find(representation => representation.active);

        const typeToSegmentationIdMap =
          selectedSegmentationsForViewport[viewportId] ??
          new Map<SegmentationRepresentations, string>();

        if (activeRepresentation) {
          typeToSegmentationIdMap.set(
            activeRepresentation.type,
            activeRepresentation.segmentationId
          );
        } else {
          typeToSegmentationIdMap.clear();
        }

        setSelectedSegmentationsForViewport(viewportId, typeToSegmentationIdMap);
      })
    )
    .map(subscription => subscription.unsubscribe);

  return { unsubscribeSelectedSegmentationsForViewportEvents };
}
