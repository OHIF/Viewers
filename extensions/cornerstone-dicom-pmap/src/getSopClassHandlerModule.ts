import { utils, Types as OhifTypes } from '@ohif/core';
import i18n from '@ohif/i18n';
import { metaData, cache, utilities as csUtils, volumeLoader } from '@cornerstonejs/core';
import { adaptersPMAP } from '@cornerstonejs/adapters';
import { SOPClassHandlerId } from './id';
import { dicomLoaderService, VOLUME_LOADER_SCHEME } from '@ohif/extension-cornerstone';
const sopClassUids = ['1.2.840.10008.5.1.4.1.1.30'];

/**
 * Adds the parametric map fields to `displaySet`, for the first of its
 * instances. Shared by the legacy builder and the split-rule path (the
 * `parametricMap` handler).
 *
 * @returns false when the map has no ReferencedSeriesSequence.
 */
function _extendDisplaySet(
  displaySet,
  {
    servicesManager,
    extensionManager,
  }: { servicesManager: AppTypes.ServicesManager; extensionManager }
): displaySet is OhifTypes.DisplaySet & { getReferencedVolumeId(): string } {
  const instance = displaySet.instances[0];

  const {
    StudyInstanceUID,
    SeriesInstanceUID,
    SOPInstanceUID,
    SeriesDescription,
    SeriesNumber,
    SOPClassUID,
    wadoRoot,
    wadoUri,
    wadoUriRoot,
  } = instance;

  // The date/time of a display set is the date/time of the instance it shows,
  // chosen from all the attributes that instance carries.
  const { SeriesDate, SeriesTime } = utils.getLatestInstanceDateTime(instance);

  Object.assign(displaySet, {
    // Parametric map use to have the same modality as its referenced volume but
    // "PMAP" is used in the viewer even though this is not a valid DICOM modality
    Modality: 'PMAP',
    isReconstructable: true, // by default for now
    SeriesDescription,
    SeriesNumber,
    SeriesDate,
    SeriesTime,
    SOPInstanceUID,
    SeriesInstanceUID,
    StudyInstanceUID,
    SOPClassHandlerId,
    SOPClassUID,
    referencedImages: null,
    referencedSeriesInstanceUID: null,
    referencedDisplaySetInstanceUID: null,
    referencedVolumeURI: null,
    referencedVolumeId: null,
    isDerivedDisplaySet: true,
    loadStatus: {
      loading: false,
      loaded: false,
    },
    sopClassUids,
    instance,
    wadoRoot,
    wadoUriRoot,
    wadoUri,
    supportsWindowLevel: true,
    label: SeriesDescription || `${i18n.t('Series')} ${SeriesNumber} - ${i18n.t('PMAP')}`,
  });

  const referencedSeriesSequence = instance.ReferencedSeriesSequence;

  if (!referencedSeriesSequence) {
    console.error('ReferencedSeriesSequence is missing for the parametric map');
    return false;
  }

  const referencedSeries = referencedSeriesSequence[0] || referencedSeriesSequence;

  displaySet.referencedImages = instance.ReferencedSeriesSequence.ReferencedInstanceSequence;
  displaySet.referencedSeriesInstanceUID = referencedSeries.SeriesInstanceUID;

  // Does not get the referenced displaySet during parametric displaySet creation
  // because it is still not available (getDisplaySetByUID returns `undefined`).
  displaySet.getReferenceDisplaySet = () => {
    const { displaySetService } = servicesManager.services;

    if (displaySet.referencedDisplaySetInstanceUID) {
      return displaySetService.getDisplaySetByUID(displaySet.referencedDisplaySetInstanceUID);
    }

    // A series can be split into several display sets. An arbitrary first
    // match could put the map on the wrong images.
    const references = (
      Array.isArray(referencedSeriesSequence)
        ? referencedSeriesSequence
        : [referencedSeriesSequence]
    ).map(series => ({
      ...series,
      ReferencedInstanceSequence: [series.ReferencedInstanceSequence ?? []].flat(),
    }));
    const matches = references.some(series => series.ReferencedInstanceSequence.length)
      ? displaySetService.getDisplaySetsForReferences(references)
      : displaySetService.getDisplaySetsForSeries(referencedSeries.SeriesInstanceUID);
    return matches?.length === 1 ? matches[0] : undefined;
  };

  displaySet.getReferencedVolumeId = () => {
    const source = displaySet.getReferenceDisplaySet();
    if (!source) throw new Error('Referenced display set is missing for the parametric map');
    return `${source.volumeLoaderSchema ?? VOLUME_LOADER_SCHEME}:${source.displaySetInstanceUID}`;
  };

  displaySet.load = ({ headers = undefined } = {}) => loadMap(displaySet, servicesManager, headers);

  return true;
}

function _getDisplaySetsFromSeries(
  instances,
  servicesManager: AppTypes.ServicesManager,
  extensionManager
) {
  const displaySet = { displaySetInstanceUID: `pmap.${utils.guid()}`, instances: [instances[0]] };
  if (!_extendDisplaySet(displaySet, { servicesManager, extensionManager })) {
    return;
  }
  return [displaySet];
}

const getRangeFromPixelData = (pixelData: Float32Array) => {
  let lowest = pixelData[0];
  let highest = pixelData[0];

  for (let i = 1; i < pixelData.length; i++) {
    if (pixelData[i] < lowest) {
      lowest = pixelData[i];
    }
    if (pixelData[i] > highest) {
      highest = pixelData[i];
    }
  }

  return [lowest, highest];
};

/** One derived volume per map. A reader can open it twice before its first
 * frame is decoded. Cache only the final data under the same ID the pane uses. */
export function loadMap(displaySet, servicesManager: AppTypes.ServicesManager, headers) {
  const volumeId = `${displaySet.volumeLoaderSchema ?? VOLUME_LOADER_SCHEME}:${displaySet.displaySetInstanceUID}`;
  const cached = cache.getVolume(volumeId);
  if (cached) {
    displaySet.isLoaded = true;
    return Promise.resolve(cached);
  }
  if (displaySet.loadingPromise) return displaySet.loadingPromise;
  const { segmentationService } = servicesManager.services;
  displaySet.loading = true;
  displaySet.isLoaded = false;
  const finish = (error?: unknown) => {
    displaySet.loading = false;
    displaySet.isLoaded = !error;
    displaySet.loadingPromise = undefined;
    segmentationService._broadcastEvent(segmentationService.EVENTS.SEGMENTATION_LOADING_COMPLETE, {
      pmapDisplaySet: displaySet,
      error,
    });
  };
  const promise = decodeMap(displaySet, headers, volumeId).then(
    volume => {
      displaySet.volumeId = volumeId;
      finish();
      return volume;
    },
    error => {
      finish(error);
      throw error;
    }
  );
  displaySet.loadingPromise = promise;
  return promise;
}

async function decodeMap(displaySet, headers, volumeId: string) {
  const sourceId = displaySet.getReferencedVolumeId();
  const source = cache.getVolume(sourceId);
  if (!source) throw new Error('The referenced volume must load before its parametric map.');
  const instance = displaySet.instance;
  const buffer = await dicomLoaderService.findDicomDataPromise(displaySet, null, headers);
  const { pixelData } = await adaptersPMAP.Cornerstone3D.ParametricMap.generateToolState(
    source.imageIds,
    buffer,
    metaData
  );
  if (displaySet.instance !== instance || cache.getVolume(sourceId) !== source) {
    throw new DOMException('The source of the parametric map changed.', 'AbortError');
  }
  // Scaling an integer array in place can wrap valid values.
  const scaled = Float32Array.from(pixelData, value => value * 100);
  const volume = volumeLoader.createAndCacheDerivedVolume(sourceId, {
    volumeId,
    targetBuffer: { type: 'Float32Array' },
  });
  volume.voxelManager.setCompleteScalarDataArray(scaled);
  const [low, high] = getRangeFromPixelData(scaled);
  volume.metadata.voiLut = [csUtils.windowLevel.toWindowLevel(low, high)];
  volume.loadStatus = { loaded: true };
  return volume;
}

function getSopClassHandlerModule(params: OhifTypes.Extensions.ExtensionParams) {
  const { servicesManager, extensionManager } = params;
  const getDisplaySetsFromSeries = instances => {
    return _getDisplaySetsFromSeries(instances, servicesManager, extensionManager);
  };

  return [
    {
      name: 'dicom-pmap',
      sopClassUids,
      getDisplaySetsFromSeries,
      handlerNames: ['parametricMap'],
      extendDisplaySet: (displaySet, options) => _extendDisplaySet(displaySet, options),
    },
  ];
}

export default getSopClassHandlerModule;
