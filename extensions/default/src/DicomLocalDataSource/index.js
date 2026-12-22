import { DicomMetadataStore, IWebApiDataSource, derivedDisplaySets, utils } from '@ohif/core';
import OHIF from '@ohif/core';
import dicomImageLoader from '@cornerstonejs/dicom-image-loader';
import {
  datasetToDicomBlob,
  makeExistingPropertiesNonEnumerable,
  setNonEnumerableInstanceProperty,
} from '../utils/dicomWriter';
import { appendFrameQueryToImageId } from '../utils/appendFrameQueryToImageId';

import { asDirectURL, renderedResource } from '../utils/getDirectURL';

function localResource({ instance, tag, defaultType = 'video/mp4' }) {
  const value = instance[tag];
  if (Array.isArray(value) && value[0] instanceof ArrayBuffer) {
    return new Blob([value[0]], { type: defaultType });
  }
}

/** The image id scheme of the files in the file manager of the image loader. */
const LOCAL_FILE_SCHEME = 'dicomfile:';

/**
 * The `dicomfile:` image id of an instance of a file that the user opened: the local
 * file loader sets its `url` to the image id that the file manager gave the file.
 *
 * @param {Record<string, unknown> | undefined} instance
 * @returns {string | undefined}
 */
function getLocalFileImageId(instance) {
  const imageId = instance?.url ?? instance?.imageId;
  return typeof imageId === 'string' && imageId.startsWith(LOCAL_FILE_SCHEME) ? imageId : undefined;
}

/**
 * A series of files that the user opened: each of its instances is a local file. The
 * series of another data source in the same study is not one.
 *
 * @param {{ instances: Record<string, unknown>[] }} aSeries
 */
const isLocalFileSeries = aSeries =>
  aSeries.instances.length > 0 &&
  aSeries.instances.every(instance => getLocalFileImageId(instance) !== undefined);

/** @param {{ SeriesInstanceUID: string, instances: Record<string, unknown>[] }} aSeries */
function getSeriesSummary(aSeries) {
  const [instance] = aSeries.instances;
  return {
    StudyInstanceUID: instance.StudyInstanceUID,
    SeriesInstanceUID: aSeries.SeriesInstanceUID,
    Modality: instance.Modality,
    SeriesNumber: instance.SeriesNumber,
    SeriesDescription: instance.SeriesDescription,
  };
}

/**
 * Reads the Part 10 object of a local file instance with `loadFileRequest` of the image
 * loader, the file reader that the local file loader uses. The file index of the image
 * id selects the file; a frame selector of the image id is dropped. An abort rejects at
 * once; the read goes on, and its result is dropped.
 *
 * @param {{ instance?: Record<string, unknown>, signal?: AbortSignal }} [request]
 * @returns {Promise<ArrayBuffer>} the bytes of the file; a rejection for an instance
 *   that is not a local file, a file that is no longer open, an empty file, or an abort.
 */
async function retrieveLocalPart10({ instance, signal } = {}) {
  derivedDisplaySets.throwIfAborted(signal);
  const { StudyInstanceUID, SeriesInstanceUID } = instance ?? {};
  const SOPInstanceUID = instance?.SOPInstanceUID || instance?.SopInstanceUID;
  const storedInstance =
    instance && DicomMetadataStore.getInstance(StudyInstanceUID, SeriesInstanceUID, SOPInstanceUID);
  const imageId = getLocalFileImageId(storedInstance) ?? getLocalFileImageId(instance);
  if (!imageId) {
    throw new Error('The local data source reads only the instances of opened files.');
  }
  const { fileManager, loadFileRequest, parseImageId } = dicomImageLoader.wadouri;
  const fileIndex = parseImageId(imageId).url;
  if (!/^\d+$/.test(fileIndex) || !fileManager.get(Number(fileIndex))) {
    throw new Error(`The file of the local image id "${imageId}" is not open.`);
  }
  const buffer = await derivedDisplaySets.raceAbort(
    loadFileRequest(`${LOCAL_FILE_SCHEME}${fileIndex}`),
    signal
  );
  if (!buffer?.byteLength) {
    throw new Error(`The file of the local image id "${imageId}" is empty.`);
  }
  return buffer;
}

const metadataProvider = OHIF.classes.MetadataProvider;
const { EVENTS } = DicomMetadataStore;

/**
 * The request of a series of opened files: `start` gives its instances their image ids
 * and announces them, once, before the promise that it returns settles.
 *
 * @param {{ SeriesInstanceUID: string, instances: Record<string, unknown>[] }} aSeries
 * @param {boolean} madeInClient
 * @returns {{ metadata: ReturnType<typeof getSeriesSummary>, instancesInStore: true, start: () => Promise<void> }}
 */
function createSeriesRequest(aSeries, madeInClient) {
  /** @type {Promise<void> | undefined} */
  let delivery;
  const deliver = async () => {
    const { SeriesInstanceUID } = aSeries;
    const isMultiframe = Number(aSeries.instances[0].NumberOfFrames) > 1;

    aSeries.instances.forEach((instance, index) => {
      const { StudyInstanceUID, SOPInstanceUID } = instance;
      const imageId = getLocalFileImageId(instance);

      setNonEnumerableInstanceProperty(instance, 'imageId', imageId);
      makeExistingPropertiesNonEnumerable(instance);

      // Add imageId specific mapping to this data as the URL isn't necessarily WADO-URI.
      metadataProvider.addImageIdToUIDs(imageId, {
        StudyInstanceUID,
        SeriesInstanceUID,
        SOPInstanceUID,
        frameNumber: isMultiframe ? index + 1 : 1,
      });
    });

    DicomMetadataStore._broadcastEvent(EVENTS.INSTANCES_ADDED, {
      StudyInstanceUID: aSeries.instances[0].StudyInstanceUID,
      SeriesInstanceUID,
      madeInClient,
    });
  };
  return {
    metadata: getSeriesSummary(aSeries),
    // File import has already indexed the instances, including their local file IDs.
    instancesInStore: true,
    start: () => {
      if (!delivery) {
        delivery = deliver();
      }
      return delivery;
    },
  };
}

const END_MODALITIES = {
  SR: true,
  SEG: true,
  DOC: true,
};

const compareValue = (v1, v2, def = 0) => {
  if (v1 === v2) {
    return def;
  }
  if (v1 < v2) {
    return -1;
  }
  return 1;
};

// Sorting SR modalities to be at the end of series list
const customSort = (seriesA, seriesB) => {
  const instanceA = seriesA.instances[0];
  const instanceB = seriesB.instances[0];
  const modalityA = instanceA.Modality;
  const modalityB = instanceB.Modality;

  const isEndA = END_MODALITIES[modalityA];
  const isEndB = END_MODALITIES[modalityB];

  if (isEndA && isEndB) {
    // Compare by series date
    return compareValue(instanceA.SeriesNumber, instanceB.SeriesNumber);
  }
  if (!isEndA && !isEndB) {
    return compareValue(instanceB.SeriesNumber, instanceA.SeriesNumber);
  }
  return isEndA ? -1 : 1;
};

function createDicomLocalApi(dicomLocalConfig) {
  const { name } = dicomLocalConfig;

  const implementation = {
    initialize: ({ params, query }) => {},
    query: {
      studies: {
        mapParams: () => {},
        search: params => {
          const studyUIDs = DicomMetadataStore.getStudyInstanceUIDs();

          return studyUIDs.map(StudyInstanceUID => {
            let numInstances = 0;
            const modalities = new Set();

            // Calculating the number of instances in the study and modalities
            // present in the study
            const study = DicomMetadataStore.getStudy(StudyInstanceUID);
            study.series.forEach(aSeries => {
              numInstances += aSeries.instances.length;
              modalities.add(aSeries.instances[0].Modality);
            });

            // first instance in the first series
            const firstInstance = study?.series[0]?.instances[0];

            if (firstInstance) {
              return {
                accession: firstInstance.AccessionNumber,
                date: firstInstance.StudyDate,
                description: firstInstance.StudyDescription,
                mrn: firstInstance.PatientID,
                patientName: utils.formatPN(firstInstance.PatientName),
                studyInstanceUid: firstInstance.StudyInstanceUID,
                time: firstInstance.StudyTime,
                //
                instances: numInstances,
                modalities: Array.from(modalities).join('/'),
                NumInstances: numInstances,
              };
            }
          });
        },
        processResults: () => {
          console.warn(' DICOMLocal QUERY processResults not implemented');
        },
      },
      series: {
        search: studyInstanceUID => {
          const study = DicomMetadataStore.getStudy(studyInstanceUID);
          return study.series.map(aSeries => {
            const firstInstance = aSeries?.instances[0];
            return {
              studyInstanceUid: studyInstanceUID,
              seriesInstanceUid: firstInstance.SeriesInstanceUID,
              modality: firstInstance.Modality,
              seriesNumber: firstInstance.SeriesNumber,
              seriesDate: firstInstance.SeriesDate,
              numSeriesInstances: aSeries.instances.length,
              description: firstInstance.SeriesDescription,
            };
          });
        },
      },
      instances: {
        search: () => {
          console.warn(' DICOMLocal QUERY instances SEARCH not implemented');
        },
      },
    },
    retrieve: {
      directURL: params => asDirectURL(localResource(params)),
      renderedURL: (params, options) => renderedResource(localResource(params), options),
      part10: retrieveLocalPart10,
      series: {
        /**
         * Gives the series of the opened files of the study. The series of another data
         * source in the study (a merge data source can hold one) keep their instances as
         * they are.
         *
         * A merge sets `deferSeriesMetadata` so only the selected summaries are announced.
         * With `returnPromises`, it gives a `{ metadata, start }` request for each series,
         * and `start` delivers the instances of the series once, as the DICOMweb data
         * source with lazy load does. Otherwise it delivers them before it returns.
         *
         * @param {{
         *   StudyInstanceUID?: string,
         *   madeInClient?: boolean,
         *   returnPromises?: boolean,
         *   deferSeriesMetadata?: boolean,
         * }} [options]
         */
        metadata: async ({
          StudyInstanceUID,
          madeInClient = false,
          returnPromises = false,
          deferSeriesMetadata = false,
        } = {}) => {
          if (!StudyInstanceUID) {
            throw new Error('Unable to query for SeriesMetadata without StudyInstanceUID');
          }

          // Instances metadata already added via local upload
          const study = DicomMetadataStore.getStudy(StudyInstanceUID);
          if (!study) {
            return [];
          }
          if (!returnPromises || !deferSeriesMetadata) {
            DicomMetadataStore._broadcastEvent(EVENTS.SERIES_ADDED, {
              StudyInstanceUID,
              madeInClient,
            });
          }

          const requests = study.series
            .filter(isLocalFileSeries)
            .map(aSeries => createSeriesRequest(aSeries, madeInClient));
          if (returnPromises) {
            return requests;
          }
          await Promise.all(requests.map(request => request.start()));
        },
      },
    },
    store: {
      dicom: naturalizedReport => {
        const reportBlob = datasetToDicomBlob(naturalizedReport);

        //Create a URL for the binary.
        var objectUrl = URL.createObjectURL(reportBlob);
        window.location.assign(objectUrl);
      },
    },
    getImageIdsForDisplaySet(displaySet) {
      const images = displaySet.images;
      const imageIds = [];

      if (!images) {
        return imageIds;
      }

      displaySet.images.forEach(instance => {
        const NumberOfFrames = instance.NumberOfFrames;
        if (NumberOfFrames > 1) {
          // in multiframe we start at frame 1
          for (let i = 1; i <= NumberOfFrames; i++) {
            const imageId = this.getImageIdsForInstance({
              instance,
              frame: i,
            });
            imageIds.push(imageId);
          }
        } else {
          const imageId = this.getImageIdsForInstance({ instance });
          imageIds.push(imageId);
        }
      });

      return imageIds;
    },
    getImageIdsForInstance({ instance, frame }) {
      // Important: Never use instance.imageId because it might be multiframe,
      // which would make it an invalid imageId.

      const { StudyInstanceUID, SeriesInstanceUID } = instance;
      const SOPInstanceUID = instance.SOPInstanceUID || instance.SopInstanceUID;
      const storedInstance = DicomMetadataStore.getInstance(
        StudyInstanceUID,
        SeriesInstanceUID,
        SOPInstanceUID
      );

      const baseImageId = storedInstance?.url || instance.url;

      if (!baseImageId) {
        return;
      }

      const numberOfFrames = Number(storedInstance?.NumberOfFrames || instance.NumberOfFrames) || 1;

      if (numberOfFrames > 1) {
        const frameNumber = frame !== undefined ? frame : 1;
        return appendFrameQueryToImageId(baseImageId, frameNumber);
      }

      return baseImageId;
    },
    deleteStudyMetadataPromise() {
      console.log('deleteStudyMetadataPromise not implemented');
    },
    getStudyInstanceUIDs: ({ params, query }) => {
      const { StudyInstanceUIDs: paramsStudyInstanceUIDs } = params;
      const queryStudyInstanceUIDs = query.getAll('StudyInstanceUIDs');

      const StudyInstanceUIDs = queryStudyInstanceUIDs || paramsStudyInstanceUIDs;
      const StudyInstanceUIDsAsArray =
        StudyInstanceUIDs && Array.isArray(StudyInstanceUIDs)
          ? StudyInstanceUIDs
          : [StudyInstanceUIDs];

      // Put SRs at the end of series list to make sure images are loaded first
      let isStudyInCache = false;
      StudyInstanceUIDsAsArray.forEach(StudyInstanceUID => {
        const study = DicomMetadataStore.getStudy(StudyInstanceUID);
        if (study) {
          study.series = study.series.sort(customSort);
          isStudyInCache = true;
        }
      });

      return isStudyInCache ? StudyInstanceUIDsAsArray : [];
    },
  };
  return IWebApiDataSource.create(implementation);
}

export { createDicomLocalApi };
