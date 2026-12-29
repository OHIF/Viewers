import { SOPClassHandlerId } from './id';
import { getDisplaySetDataSource, utils } from '@ohif/core';
import i18n from '@ohif/i18n';
import { Enums as csEnums } from '@cornerstonejs/core';
import { attachRenderedVideoUrl } from './renderedVideoUrl';

const SOP_CLASS_UIDS = {
  VIDEO_MICROSCOPIC_IMAGE_STORAGE: '1.2.840.10008.5.1.4.1.1.77.1.2.1',
  VIDEO_PHOTOGRAPHIC_IMAGE_STORAGE: '1.2.840.10008.5.1.4.1.1.77.1.4.1',
  VIDEO_ENDOSCOPIC_IMAGE_STORAGE: '1.2.840.10008.5.1.4.1.1.77.1.1.1',
  /** Need to use fallback, could be video or image */
  SECONDARY_CAPTURE_IMAGE_STORAGE: '1.2.840.10008.5.1.4.1.1.7',
  MULTIFRAME_TRUE_COLOR_SECONDARY_CAPTURE_IMAGE_STORAGE: '1.2.840.10008.5.1.4.1.1.7.4',
};

const sopClassUids = Object.values(SOP_CLASS_UIDS);

/**
 * Adds the video fields to a display set that a split rule with the `video`
 * handler made. The `isVideo` test of the split rules decides what a video
 * is; the default rules make one display set for each video instance, which
 * shows its first instance.
 *
 * The Cornerstone video viewport mounts the display set by its id: it reads
 * its `imageId`, and plays the rendered URL that the `imageUrlModule` of that
 * image id names. The display set's `load` asks its data source for that URL
 * and registers it, and its `release` removes it (see `renderedVideoUrl`).
 * DisplaySetService registers the display set in `displaySetRegistry`, runs
 * its load before a viewport mounts it, and releases it with the row or at the
 * end of the session; this handler requests nothing and registers nothing.
 */
export function extendVideoDisplaySet(displaySet, { extensionManager }) {
  const [instance] = displaySet.instances;
  const dataSource = getDisplaySetDataSource(displaySet, extensionManager);
  const { Modality, SOPInstanceUID, SeriesDescription = 'VIDEO', imageId } = instance;
  const { SeriesNumber, NumberOfFrames } = instance;
  // The date/time of a display set is the date/time of the instance it
  // shows, chosen from all the attributes that instance carries.
  const { SeriesDate, SeriesTime } = utils.getLatestInstanceDateTime(instance);

  Object.assign(displaySet, {
    Modality,
    SeriesDescription,
    SeriesNumber,
    SeriesDate,
    SeriesTime,
    SOPInstanceUID,
    SOPClassHandlerId,
    referencedImages: null,
    measurements: null,
    viewportType: csEnums.ViewportType.VIDEO,
    getThumbnailSrc: dataSource?.retrieve.getGetThumbnailSrc?.(instance),
    thumbnailSrc: null,
    imageId,
    imageIds: [imageId],
    isDerivedDisplaySet: true,
    sopClassUids,
    numImageFrames: NumberOfFrames,
    instance,
    supportsWindowLevel: true,
    label: SeriesDescription || `${i18n.t('Series')} ${SeriesNumber} - ${i18n.t(Modality)}`,
  });
  attachRenderedVideoUrl(displaySet, instance, extensionManager);
}

export default function getSopClassHandlerModule() {
  return [
    {
      name: 'dicom-video',
      sopClassUids,
      handlerNames: ['video'],
      extendDisplaySet: extendVideoDisplaySet,
    },
  ];
}
