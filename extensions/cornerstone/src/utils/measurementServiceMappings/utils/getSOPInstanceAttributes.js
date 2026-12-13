import * as cornerstone from '@cornerstonejs/core';

function getDisplaySet({ metadata, displaySetService }) {
  const { displaySetInstanceUID, volumeId, FrameOfReferenceUID } = metadata;
  const tracked =
    displaySetInstanceUID && displaySetService.getDisplaySetByUID(displaySetInstanceUID);
  const sameFrame = ds =>
    !FrameOfReferenceUID ||
    (ds.FrameOfReferenceUID ?? ds.instance?.FrameOfReferenceUID) === FrameOfReferenceUID;
  if (tracked && sameFrame(tracked)) return tracked;
  const sources = Array.from(displaySetService.getDisplaySetCache().values()).filter(
    ds => sameFrame(ds) && !ds.isDerivedDisplaySet && !ds.isDerived && !ds.isOverlayDisplaySet
  );
  const source = sources.find(
    ds =>
      volumeId && (ds.volumeId === volumeId || volumeId.endsWith(':' + ds.displaySetInstanceUID))
  );
  if (source) return source;
  if (!FrameOfReferenceUID || !sources.length)
    throw new Error('No source display set for this frame of reference.');
  return sources[0];
}

/**
 * It checks if the imageId is provided then it uses it to query
 * the metadata and get the SOPInstanceUID, SeriesInstanceUID and StudyInstanceUID.
 * If the imageId is not provided then undefined is returned.
 * @param {string} imageId The image id of the referenced image
 * @returns
 */
export default function getSOPInstanceAttributes(imageId, displaySetService, annotation) {
  if (imageId) {
    return _getUIDFromImageID(imageId);
  }

  const { metadata } = annotation;
  const displaySet = getDisplaySet({ metadata, displaySetService });
  const { StudyInstanceUID, SeriesInstanceUID } = displaySet;

  return {
    SOPInstanceUID: undefined,
    SeriesInstanceUID,
    StudyInstanceUID,
  };
}

function _getUIDFromImageID(imageId) {
  const instance = cornerstone.metaData.get('instance', imageId);

  return {
    SOPInstanceUID: instance.SOPInstanceUID,
    SeriesInstanceUID: instance.SeriesInstanceUID,
    StudyInstanceUID: instance.StudyInstanceUID,
    frameNumber: instance.frameNumber || 1,
  };
}

/** Resolve once by the actual image or the series picked while reading the
 * report. Several display sets can have the same Series Instance UID. */
export function getMeasurementSource(annotation, displaySetService) {
  const { metadata } = annotation;
  const { referencedImageId } = metadata;
  if (!referencedImageId) {
    const displaySet = getDisplaySet({ metadata, displaySetService });
    const { SeriesInstanceUID, StudyInstanceUID } = displaySet;
    return {
      displaySet,
      SeriesInstanceUID,
      StudyInstanceUID,
      SOPInstanceUID: undefined,
      frameNumber: undefined,
    };
  }
  const attributes = _getUIDFromImageID(referencedImageId);
  const id = metadata.displaySetInstanceUID ?? metadata.displaySetId;
  const named = id && displaySetService.getDisplaySetByUID?.(id);
  const { SOPInstanceUID, SeriesInstanceUID, frameNumber } = attributes;
  const displaySet =
    named?.SeriesInstanceUID === SeriesInstanceUID &&
    (named?.imageIds?.includes(referencedImageId) ||
      named?.instances?.some(image => image.SOPInstanceUID === SOPInstanceUID))
      ? named
      : displaySetService.getDisplaySetForSOPInstanceUID(
          SOPInstanceUID,
          SeriesInstanceUID,
          frameNumber
        );
  return { ...attributes, displaySet };
}

/** Keep static fusion partners and the finding's own time point. */
export function measurementTargetIds({ metadata, data }) {
  const group = metadata?.dimensionGroupNumber;
  return Object.keys(data.cachedStats ?? {}).filter(id => {
    const target = cornerstone.utilities.getTargetDimensionGroup(id);
    return group == null || target == null || target === group;
  });
}
