import { derivedDisplaySets, utils, Types as OhifTypes } from '@ohif/core';
import i18n from '@ohif/i18n';

import { SOPClassHandlerId, SOPClassHandlerName } from './id';
import { isSegmentationImported, loadSegmentation, releaseSegmentation } from './loadSegmentation';

const sopClassUids = ['1.2.840.10008.5.1.4.1.1.66.4', '1.2.840.10008.5.1.4.1.1.66.7'];

type HandlerContext = {
  servicesManager: AppTypes.ServicesManager;
  extensionManager: AppTypes.ExtensionManager;
};

/**
 * The `extendDisplaySet` of the `segmentation` handler name. DisplaySetService
 * keeps a display set per SEG instance, so the display set shows its one
 * instance and never changes it.
 *
 * It gives the display set:
 * - the SEG fields, from the instance metadata;
 * - `resolveReferences()`: the display sets that hold the images the SEG
 *   references, never a guess (see `resolveReferencedDisplaySets`);
 * - `load({ signal, onProgress })`: the SEG as a read-only segmentation whose
 *   id and collection are the display set UID (see `loadSegmentation`). It
 *   loads this display set, whatever object it is called on, and only while
 *   the catalog holds it: a spread copy is no display set of its own, and its
 *   `load` adds nothing;
 * - `release()`: closes the SEG that this row loaded when the row leaves the
 *   catalog, unless it has unsaved changes (see `releaseSegmentation`);
 * - `resolveOpen()`: the id of the loaded SEG that was saved as this
 *   instance, which opens in its place (see `findLoadedRevision`);
 * - `referencedDisplaySetInstanceUID`, `isReconstructable` and `isLoaded`,
 *   computed when they are read, from the catalog and the segmentation state.
 *   `isLoaded` is true only for the row object that loaded the SEG, edited
 *   since or not.
 */
export function extendSegDisplaySet(
  displaySet: AppTypes.DisplaySet,
  { servicesManager, extensionManager }: HandlerContext
): boolean {
  const instances = displaySet.instances ?? [];
  const instance = displaySet.instance ?? instances[instances.length - 1];
  if (!instance) {
    return false;
  }
  const { displaySetService, segmentationService } = servicesManager.services;
  const {
    StudyInstanceUID,
    SeriesInstanceUID,
    SOPInstanceUID,
    SeriesDescription = '',
    SeriesNumber,
    SOPClassUID,
    FrameOfReferenceUID,
  } = instance as unknown as Record<string, string>;

  // The date/time of a derived display set is the one of the instance it shows.
  const { SeriesDate, SeriesTime } = utils.getLatestInstanceDateTime(instance);
  const imageId = (instance as { imageId?: string | string[] }).imageId;

  Object.assign(displaySet, {
    Modality: 'SEG',
    SOPClassHandlerId,
    SOPClassUID,
    sopClassUids,
    StudyInstanceUID,
    SeriesInstanceUID,
    SOPInstanceUID,
    SeriesDescription,
    SeriesNumber,
    SeriesDate,
    SeriesTime,
    FrameOfReferenceUID,
    instance,
    predecessorImageId: Array.isArray(imageId) ? imageId[0] : imageId,
    isOverlayDisplaySet: true,
    isDerivedDisplaySet: true,
    label: SeriesDescription || `${i18n.t('Series')} ${SeriesNumber} - ${i18n.t('SEG')}`,
    resolveOpen(this: AppTypes.DisplaySet) {
      return segmentationService.findLoadedRevision(this);
    },
  });

  const references = derivedDisplaySets.getImageDerivedReferences(
    instance as unknown as Record<string, unknown>
  );
  const resolve = () =>
    derivedDisplaySets.resolveReferencedDisplaySetsCached(
      displaySet,
      references,
      displaySetService.getActiveDisplaySets()
    );
  derivedDisplaySets.defineDerivedFields(displaySet, {
    resolve,
    isLoaded: () => isSegmentationImported(segmentationService, displaySet),
  });
  displaySet.getInitialView = source => derivedDisplaySets.firstSegmentedView(displaySet, source);
  displaySet.load = options =>
    loadSegmentation(displaySet, { servicesManager, extensionManager }, options);
  displaySet.release = function release(this: AppTypes.DisplaySet) {
    releaseSegmentation(segmentationService, this);
  };
  return true;
}

function getSopClassHandlerModule({
  servicesManager,
  extensionManager,
}: OhifTypes.Extensions.ExtensionParams) {
  return [
    {
      name: SOPClassHandlerName,
      sopClassUids,
      handlerNames: ['segmentation'],
      extendDisplaySet: (displaySet: AppTypes.DisplaySet) =>
        extendSegDisplaySet(displaySet, { servicesManager, extensionManager }),
    },
  ];
}

export default getSopClassHandlerModule;
