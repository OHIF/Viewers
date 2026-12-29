import { derivedDisplaySets, utils, Types as OhifTypes } from '@ohif/core';
import i18n from '@ohif/i18n';

import { SOPClassHandlerId, SOPClassHandlerName } from './id';
import {
  isParametricMapLoaded,
  loadParametricMap,
  releaseParametricMap,
} from './loadParametricMap';

const sopClassUids = ['1.2.840.10008.5.1.4.1.1.30'];

type HandlerContext = {
  servicesManager: AppTypes.ServicesManager;
  extensionManager: AppTypes.ExtensionManager;
};

/**
 * The `extendDisplaySet` of the `parametricMap` handler name.
 *
 * The display set shows one parametric map instance: the instance it had
 * when it was made. The default split rules keep a display set per series,
 * so a later instance of the series does not change what it shows.
 *
 * It gives the display set:
 * - the map fields, from the instance metadata;
 * - `resolveReferences()`: the display sets that hold the images the map
 *   references (see `resolveReferencedDisplaySets`);
 * - `load({ signal, onProgress })`: the real-world values as a cached volume,
 *   registered by DisplaySetService under the display set UID so a
 *   viewport mounts the map as a layer;
 * - `referencedDisplaySetInstanceUID`, `isReconstructable` and `isLoaded`,
 *   computed when they are read.
 */
export function extendPmapDisplaySet(
  displaySet: AppTypes.DisplaySet,
  { servicesManager, extensionManager }: HandlerContext
): boolean {
  const instances = displaySet.instances ?? [];
  const shown = displaySet.SOPInstanceUID
    ? instances.find(instance => instance.SOPInstanceUID === displaySet.SOPInstanceUID)
    : undefined;
  const instance = shown ?? displaySet.instance ?? instances[0];
  if (!instance) {
    return false;
  }
  const { displaySetService } = servicesManager.services;
  const record = instance as unknown as Record<string, unknown>;
  const {
    StudyInstanceUID,
    SeriesInstanceUID,
    SOPInstanceUID,
    SeriesDescription = '',
    SeriesNumber,
    SOPClassUID,
    FrameOfReferenceUID,
  } = record as Record<string, string>;

  // The date/time of a derived display set is the one of the instance it shows.
  const { SeriesDate, SeriesTime } = utils.getLatestInstanceDateTime(instance);

  Object.assign(displaySet, {
    // Not a DICOM modality: the viewer's name for a parametric map.
    Modality: 'PMAP',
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
    isDerivedDisplaySet: true,
    supportsWindowLevel: true,
    label: SeriesDescription || `${i18n.t('Series')} ${SeriesNumber} - ${i18n.t('PMAP')}`,
  });

  const references = derivedDisplaySets.getImageDerivedReferences(record);
  const resolve = () =>
    derivedDisplaySets.resolveReferencedDisplaySetsCached(
      displaySet,
      references,
      displaySetService.getActiveDisplaySets()
    );
  derivedDisplaySets.defineDerivedFields(displaySet, {
    resolve,
    isLoaded: () => isParametricMapLoaded(displaySet),
  });
  displaySet.release = releaseParametricMap;
  displaySet.load = options =>
    loadParametricMap(
      displaySet,
      { servicesManager, extensionManager, getReferences: () => references },
      options
    );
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
      handlerNames: ['parametricMap'],
      extendDisplaySet: (displaySet: AppTypes.DisplaySet) =>
        extendPmapDisplaySet(displaySet, { servicesManager, extensionManager }),
    },
  ];
}

export default getSopClassHandlerModule;
