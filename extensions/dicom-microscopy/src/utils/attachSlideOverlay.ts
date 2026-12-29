import { derivedDisplaySets } from '@ohif/core';
import type ViewerManager from '../tools/viewerManager';

/** Attach prepared data to the viewer that requested it, regardless of focus. */
export async function attachSlideOverlay(
  displaySet,
  slide,
  managedViewer: Pick<ViewerManager, 'viewer' | 'addRoiGraphicWithLabel'>,
  microscopyService: Pick<AppTypes.MicroscopyService, 'getAnnotation'>,
  signal: AbortSignal
) {
  const overlay = displaySet.overlay;
  if (!overlay || overlay.slideId !== slide.displaySetInstanceUID) {
    throw new Error('The annotation data belongs to another slide.');
  }
  for (const group of overlay.groups ?? []) {
    derivedDisplaySets.throwIfAborted(signal);
    await managedViewer.viewer.addAnnotationGroups(group);
    derivedDisplaySets.throwIfAborted(signal);
    for (const { AnnotationGroupUID: id } of group.AnnotationGroupSequence) {
      managedViewer.viewer.setAnnotationGroupStyle(id, { color: [255, 234, 0] });
      managedViewer.viewer.showAnnotationGroup(id);
    }
  }
  for (const [index, roi] of (overlay.rois ?? []).entries()) {
    derivedDisplaySets.throwIfAborted(signal);
    // A new pane for a previously opened report already restored these
    // annotations when its managed viewer was created.
    if (!microscopyService.getAnnotation(roi.uid)) {
      managedViewer.addRoiGraphicWithLabel(roi, overlay.labels[index]);
    }
  }
}
