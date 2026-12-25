import { derivedDisplaySets, utils, Types as OhifTypes } from '@ohif/core';
import i18n from '@ohif/i18n';

import { SOPClassHandlerId, SOPClassHandlerName } from './id';
import { isStructureSetImported, loadStructureSet, releaseStructureSet } from './loadStructureSet';

const { sopClassDictionary } = utils;

const sopClassUids = [sopClassDictionary.RTStructureSetStorage];

type HandlerContext = {
  servicesManager: AppTypes.ServicesManager;
  extensionManager: AppTypes.ExtensionManager;
};

/**
 * The `extendDisplaySet` of the `rtStructureSet` handler name.
 * DisplaySetService keeps a display set per RTSTRUCT instance, so the display
 * set shows its one instance and never changes it.
 *
 * It gives the display set:
 * - the RTSTRUCT fields, from the instance metadata;
 * - `resolveReferences()`: the display sets that hold the images its contours
 *   are drawn on, from the metadata, and once loaded from the contours too;
 * - `load({ signal, onProgress })`: the contours as a read-only segmentation
 *   whose id and collection are the display set UID (see `loadStructureSet`).
 *   It loads this display set, whatever object it is called on, and only
 *   while the catalog holds it: a spread copy is no display set of its own,
 *   and its `load` adds nothing;
 * - `release()`: closes the contours that this row loaded when the row leaves
 *   the catalog, unless they have unsaved changes (see `releaseStructureSet`);
 * - `resolveOpen()`: the id of the loaded RTSTRUCT that was saved as this
 *   instance, which opens in its place (see `findLoadedRevision`);
 * - `referencedDisplaySetInstanceUID`, `isReconstructable` and `isLoaded`,
 *   computed when they are read. `isLoaded` is true only for the row object
 *   that loaded the contours, edited since or not.
 */
export function extendRTDisplaySet(
  displaySet: AppTypes.DisplaySet,
  { servicesManager, extensionManager }: HandlerContext
): boolean {
  const instances = displaySet.instances ?? [];
  const instance = displaySet.instance ?? instances[instances.length - 1];
  if (!instance) {
    return false;
  }
  const { displaySetService, segmentationService } = servicesManager.services;
  const record = instance as unknown as Record<string, unknown>;
  const {
    StudyInstanceUID,
    SeriesInstanceUID,
    SOPInstanceUID,
    SeriesDescription = '',
    SeriesNumber,
    SOPClassUID,
  } = record as Record<string, string>;

  // The date/time of a derived display set is the one of the instance it shows.
  const { SeriesDate, SeriesTime } = utils.getLatestInstanceDateTime(instance);
  const imageId = (instance as { imageId?: string | string[] }).imageId;
  const FrameOfReferenceUID =
    derivedDisplaySets.uidOf(record.FrameOfReferenceUID) ??
    derivedDisplaySets.uidOf(
      derivedDisplaySets.asArray(record.ReferencedFrameOfReferenceSequence)[0]?.FrameOfReferenceUID
    );

  Object.assign(displaySet, {
    Modality: 'RTSTRUCT',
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
    label: SeriesDescription || `${i18n.t('Series')} ${SeriesNumber} - ${i18n.t('RTSTRUCT')}`,
    resolveOpen(this: AppTypes.DisplaySet) {
      return segmentationService.findLoadedRevision(this);
    },
  });

  let references: derivedDisplaySets.DerivedReferences =
    derivedDisplaySets.getStructureSetReferences(record);
  const getReferences = (loadedSopInstanceUIDs?: Iterable<string>) => {
    if (loadedSopInstanceUIDs) {
      references = derivedDisplaySets.getStructureSetReferences(record, loadedSopInstanceUIDs);
    }
    return references;
  };
  const resolve = () =>
    derivedDisplaySets.resolveReferencedDisplaySetsCached(
      displaySet,
      references,
      displaySetService.getActiveDisplaySets()
    );
  derivedDisplaySets.defineDerivedFields(displaySet, {
    resolve,
    isLoaded: () => isStructureSetImported(segmentationService, displaySet),
  });
  displaySet.getInitialView = source => derivedDisplaySets.firstSegmentedView(displaySet, source);
  displaySet.load = options =>
    loadStructureSet(displaySet, { servicesManager, extensionManager, getReferences }, options);
  displaySet.release = function release(this: AppTypes.DisplaySet) {
    releaseStructureSet(segmentationService, this);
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
      handlerNames: ['rtStructureSet'],
      extendDisplaySet: (displaySet: AppTypes.DisplaySet) =>
        extendRTDisplaySet(displaySet, { servicesManager, extensionManager }),
    },
  ];
}

export default getSopClassHandlerModule;
