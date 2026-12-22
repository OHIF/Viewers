import { derivedDisplaySets } from '@ohif/core';

/** A slide annotation needs one unambiguous pyramid in its study. */
export default function getSourceDisplaySet(allDisplaySets, overlay) {
  const instance = overlay.instance;
  const series = derivedDisplaySets.getInstanceReferences(instance);
  const frame = overlay.ReferencedFrameOfReferenceUID ?? instance.FrameOfReferenceUID;
  const slides = allDisplaySets.filter(ds => {
    if (ds.Modality !== 'SM' || ds.StudyInstanceUID !== overlay.StudyInstanceUID) {
      return false;
    }
    if (!derivedDisplaySets.canReferenceDisplaySet(overlay, ds)) {
      return false;
    }
    const levels = ds.instances ?? [];
    if (
      frame &&
      frame !== ds.FrameOfReferenceUID &&
      !levels.some(level => level.FrameOfReferenceUID === frame)
    ) {
      return false;
    }
    return (
      !series.length ||
      series.some(
        ref =>
          ref.SeriesInstanceUID === ds.SeriesInstanceUID &&
          ref.SOPInstanceUIDs.every(uid => levels.some(level => level.SOPInstanceUID === uid))
      )
    );
  });
  return slides.length === 1 ? slides[0] : undefined;
}

/**
 * DisplaySetService owns the shared request. Each OpenLayers viewer
 * attaches the result to its own slide, independently of pane focus.
 */
export function configureSlideOverlay(displaySet, displaySetService, prepare) {
  const source = () => getSourceDisplaySet(displaySetService.getActiveDisplaySets(), displaySet);
  displaySet.resolveReferences = () => {
    const slide = source();
    return slide ? [slide.displaySetInstanceUID] : [];
  };
  // A later instance of a series may replace the one these annotations describe.
  delete displaySet.overlay;
  /** @param {{ signal?: AbortSignal }} [options] */
  displaySet.load = async ({ signal } = {}) => {
    derivedDisplaySets.throwIfAborted(signal);
    const slide = source();
    if (!slide) {
      throw new Error('This microscopy overlay does not identify a unique slide in the study.');
    }
    if (displaySet.overlay?.slideId === slide.displaySetInstanceUID) {
      return;
    }
    const data = await prepare(slide, signal);
    derivedDisplaySets.throwIfAborted(signal);
    if (source() !== slide) {
      throw new Error('The source slide changed while loading annotations.');
    }
    displaySet.overlay = { slideId: slide.displaySetInstanceUID, ...data };
  };
}
