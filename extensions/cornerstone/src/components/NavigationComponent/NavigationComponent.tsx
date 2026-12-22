import React, { useState } from 'react';
import { useSystem } from '@ohif/core';
import { useViewportGrid, ViewportActionArrows } from '@ohif/ui-next';
import { Enums as csToolsEnums } from '@cornerstonejs/tools';
import { useViewportSegmentations } from '../../hooks/useViewportSegmentations';
import { useMeasurementTracking } from '../../hooks/useMeasurementTracking';
import { cycle, segmentIndices } from '../../utils/segmentUtils';
import { useMeasurements } from '../../hooks/useMeasurements';

/** Arrows navigate findings of the opened collection, then the active
 * segmentation, the tracked series or the stored reports of the pane. Neither
 * a review nor a stored report requires an edit target.
 */
export default function NavigationComponent({ viewportId }: { viewportId: string }) {
  const { servicesManager, commandsManager } = useSystem();
  const { segmentationService, displaySetService, measurementService } = servicesManager.services;
  const [{ viewports }] = useViewportGrid();
  const pane = viewports.get(viewportId)?.assignment;
  const { isTracked, trackedMeasurementUIDs } = useMeasurementTracking({ viewportId });
  const measurements = useMeasurements({ viewportId });
  const [lastUid, setLastUid] = useState<string>();
  const { segmentationsWithRepresentations, activeSegmentationId } = useViewportSegmentations({
    viewportId,
  });
  const opened = pane?.opened;
  const report = opened && displaySetService.getDisplaySetByUID(opened)?.Modality === 'SR';
  const review = pane?.display?.editing === false;
  const collection = review ? opened : pane?.display?.drawTo;
  const rows = segmentationsWithRepresentations.filter(
    row => row.representation?.type !== csToolsEnums.SegmentationRepresentations.Surface
  );
  const selected = review ? opened : (pane?.display?.activeSegmentationId ?? activeSegmentationId);
  const current =
    rows.find(row => row.segmentation.segmentationId === selected) ??
    rows.find(row => row.representation?.active) ??
    (rows.length === 1 ? rows[0] : undefined);
  const segmentation = !report && current?.segmentation;
  const segments = segmentation ? segmentIndices(segmentation) : [];
  const uids =
    isTracked && !report
      ? trackedMeasurementUIDs
      : measurements
          .filter(m => (report ? m.collectionId === collection : m.isReadOnly))
          .map(m => m.uid);

  if (!segments.length && !uids.length) {
    return null;
  }

  function navigate(direction: 1 | -1) {
    if (report && review) {
      commandsManager.runCommand('navigateStructuredReportFinding', { viewportId, direction });
      return;
    }
    if (segmentation && segments.length) {
      const { segmentationId } = segmentation;
      const active = segmentationService.getSegmentation(segmentationId)?.activeSegmentIndex;
      const segmentIndex = cycle(segments, active, direction);
      if (segmentIndex === undefined) {
        return;
      }
      segmentationService.setActiveSegment(segmentationId, segmentIndex);
      segmentationService.jumpToSegment(segmentationId, segmentIndex, { viewportId, direction });
      return;
    }
    const selectedUid = measurements.find(m => m.isSelected && uids.includes(m.uid))?.uid;
    // A fresh copy is already showing the report's first finding. Preserve
    // that starting position even if the user scrolls away before stepping.
    const uid = selectedUid ?? (uids.includes(lastUid) ? lastUid : report ? uids[0] : undefined);
    const next = cycle(uids, uid, direction);
    if (!next) {
      return;
    }
    setLastUid(next);
    measurementService.jumpToMeasurement(viewportId, next);
  }

  return (
    <ViewportActionArrows
      onArrowsClick={navigate}
      className="h-6"
    />
  );
}
