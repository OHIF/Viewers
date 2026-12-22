import { DicomMetadataStore, IWebApiDataSource, derivedDisplaySets } from '@ohif/core';
import OHIF from '@ohif/core';
import qs from 'query-string';

import getImageId from '../DicomWebDataSource/utils/getImageId';
import getDirectURL, { getDirectResource, renderedResource } from '../utils/getDirectURL';
import { resolveConfigFetchPolicy, fetchConfigJson } from '../utils/secureConfigFetch';

const metadataProvider = OHIF.classes.MetadataProvider;

/** The image loader schemes of a DICOM JSON `url` that name the URL of a Part 10 object. */
const PART10_IMAGE_ID_SCHEMES = ['dicomweb:', 'wadouri:'];

/**
 * Drops the frame selector that a DICOM JSON image id adds to the URL of its file, as the
 * image loader does before it requests the file. The rest of the URL stays as it is.
 *
 * @param {string} url
 */
const withoutFrameSelector = url =>
  url.replace(/([?&])frame=\d+(&|$)/, (_match, separator, next) => (next ? separator : ''));

/**
 * @param {unknown} value
 * @returns {value is string}
 */
const isNonEmptyString = value => typeof value === 'string' && value !== '';

/**
 * The URL of the Part 10 object of a DICOM JSON instance: its `wadoUri`, else its `url`.
 * A `dicomweb:` or `wadouri:` image id names an HTTP(S) URL; a frame selector is dropped.
 * A `blob:` URL is used as it is. Any other URL is not supported. An error never shows
 * the URL: a signed URL carries its credentials.
 *
 * @param {Record<string, unknown> | undefined} instance
 * @returns {string}
 */
function getPart10Url(instance) {
  const source = [instance?.wadoUri, instance?.url].find(isNonEmptyString);
  if (!source) {
    throw new Error('This DICOM JSON instance has no URL of its Part 10 object.');
  }
  const scheme = PART10_IMAGE_ID_SCHEMES.find(prefix => source.toLowerCase().startsWith(prefix));
  const address = scheme ? source.slice(scheme.length) : source;
  if (/^blob:/i.test(address)) {
    return address;
  }
  let url;
  try {
    url = new URL(withoutFrameSelector(address), window.location.href);
  } catch {
    throw new Error('The URL of the Part 10 object of this DICOM JSON instance is not valid.');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`The DICOM JSON data source does not retrieve "${url.protocol}" URLs.`);
  }
  return url.href;
}

/**
 * Fetches the Part 10 object of a DICOM JSON instance. The request carries no
 * authorization of the viewer: the files of a manifest can be on any server.
 *
 * @param {{ instance?: Record<string, unknown>, signal?: AbortSignal }} [request]
 * @returns {Promise<ArrayBuffer>} the bytes of the object; a rejection for an instance
 *   without a supported URL, a failed or empty response, or an abort.
 */
async function retrieveJSONPart10({ instance, signal } = {}) {
  derivedDisplaySets.throwIfAborted(signal);
  const url = getPart10Url(instance);
  const response = await derivedDisplaySets.raceAbort(
    fetch(url, { method: 'GET', credentials: 'same-origin', signal }),
    signal
  );
  if (!response.ok) {
    throw new Error(
      `The Part 10 object of this DICOM JSON instance could not be retrieved (${response.status}).`
    );
  }
  const buffer = await derivedDisplaySets.raceAbort(response.arrayBuffer(), signal);
  if (!buffer?.byteLength) {
    throw new Error('The Part 10 object of this DICOM JSON instance is empty.');
  }
  return buffer;
}

const mappings = {
  studyInstanceUid: 'StudyInstanceUID',
  patientId: 'PatientID',
};

let _store = {
  urls: [],
  studyInstanceUIDMap: new Map(), // map of urls to array of study instance UIDs
  // {
  //   url: url1
  //   studies: [Study1, Study2], // if multiple studies
  // }
  // {
  //   url: url2
  //   studies: [Study1],
  // }
  // }
};

function wrapSequences(obj) {
  return Object.keys(obj).reduce(
    (acc, key) => {
      if (typeof obj[key] === 'object' && obj[key] !== null) {
        // Recursively wrap sequences for nested objects
        acc[key] = wrapSequences(obj[key]);
      } else {
        acc[key] = obj[key];
      }
      if (key.endsWith('Sequence')) {
        acc[key] = OHIF.utils.addAccessors(acc[key]);
      }
      return acc;
    },
    Array.isArray(obj) ? [] : {}
  );
}
const getMetaDataByURL = url => {
  return _store.urls.find(metaData => metaData.url === url);
};

const findStudies = (key, value) => {
  let studies = [];
  _store.urls.map(metaData => {
    metaData.studies.map(aStudy => {
      if (aStudy[key] === value) {
        studies.push(aStudy);
      }
    });
  });
  return studies;
};

function createDicomJSONApi(dicomJsonConfig, servicesManager) {
  const { userAuthenticationService } = servicesManager.services;
  const implementation = {
    initialize: async ({ query, url }) => {
      if (!url) {
        url = query.get('url');
      }
      const evaluatedUrl = resolveConfigFetchPolicy(url, {
        allowedOrigins: dicomJsonConfig.dangerouslyAllowedOriginsForAuthenticatedEnvironments,
        userAuthenticationService,
      });
      let metaData = getMetaDataByURL(evaluatedUrl.normalizedUrl);

      // if we have already cached the data from this specific url
      // We are only handling one StudyInstanceUID to run; however,
      // all studies for patientID will be put in the correct tab
      if (metaData) {
        return metaData.studies.map(aStudy => {
          return aStudy.StudyInstanceUID;
        });
      }

      const data = await fetchConfigJson(evaluatedUrl);

      let StudyInstanceUID;
      let SeriesInstanceUID;
      data.studies.forEach(study => {
        StudyInstanceUID = study.StudyInstanceUID;

        study.series.forEach(series => {
          SeriesInstanceUID = series.SeriesInstanceUID;

          series.instances.forEach(instance => {
            const { metadata: naturalizedDicom } = instance;
            const imageId = getImageId({ instance, config: dicomJsonConfig });

            const { query } = qs.parseUrl(instance.url);

            // Add imageId specific mapping to this data as the URL isn't necessarily WADO-URI.
            metadataProvider.addImageIdToUIDs(imageId, {
              StudyInstanceUID,
              SeriesInstanceUID,
              SOPInstanceUID: naturalizedDicom.SOPInstanceUID,
              frameNumber: query.frame ? parseInt(query.frame) : undefined,
            });
          });
        });
      });

      _store.urls.push({
        url: evaluatedUrl.normalizedUrl,
        studies: [...data.studies],
      });
      _store.studyInstanceUIDMap.set(
        evaluatedUrl.normalizedUrl,
        data.studies.map(study => study.StudyInstanceUID)
      );
    },
    query: {
      studies: {
        mapParams: () => {},
        search: async param => {
          const [key, value] = Object.entries(param)[0];
          const mappedParam = mappings[key];

          // todo: should fetch from dicomMetadataStore
          const studies = findStudies(mappedParam, value);

          return studies.map(aStudy => {
            return {
              accession: aStudy.AccessionNumber,
              date: aStudy.StudyDate,
              description: aStudy.StudyDescription,
              instances: aStudy.NumInstances,
              modalities: aStudy.Modalities,
              mrn: aStudy.PatientID,
              patientName: aStudy.PatientName,
              studyInstanceUid: aStudy.StudyInstanceUID,
              NumInstances: aStudy.NumInstances,
              time: aStudy.StudyTime,
            };
          });
        },
        processResults: () => {
          console.warn(' DICOMJson QUERY processResults not implemented');
        },
      },
      series: {
        // mapParams: mapParams.bind(),
        search: () => {
          console.warn(' DICOMJson QUERY SERIES SEARCH not implemented');
        },
      },
      instances: {
        search: () => {
          console.warn(' DICOMJson QUERY instances SEARCH not implemented');
        },
      },
    },
    retrieve: {
      /**
       * Generates a URL that can be used for direct retrieve of the bulkdata
       *
       * @param {object} params
       * @param {string} params.tag is the tag name of the URL to retrieve
       * @param {string} params.defaultPath path for the pixel data url
       * @param {object} params.instance is the instance object that the tag is in
       * @param {string} params.defaultType is the mime type of the response
       * @param {string} params.singlepart is the type of the part to retrieve
       * @param {string} params.fetchPart unknown?
       * @returns an absolute URL to the resource, if the absolute URL can be retrieved as singlepart,
       *    or is already retrieved, or a promise to a URL for such use if a BulkDataURI
       */
      directURL: params => {
        return getDirectURL(dicomJsonConfig, params);
      },
      renderedURL: async (params, options) =>
        renderedResource(await getDirectResource(dicomJsonConfig, params), options),
      part10: retrieveJSONPart10,
      series: {
        /**
         * Adds the series of the study to the `DicomMetadataStore`, then their instances.
         *
         * A merge sets `deferSeriesMetadata` so only the selected summaries are announced.
         * With `returnPromises`, it gives a `{ metadata, start }` request for each series,
         * and `start` adds the instances of the series once, as the DICOMweb data source
         * with lazy load does. Otherwise it adds them before it returns.
         *
         * @param {{
         *   StudyInstanceUID?: string,
         *   filters?: Record<string, string[]>,
         *   madeInClient?: boolean,
         *   customSort?: (series: object[]) => object[],
         *   returnPromises?: boolean,
         *   deferSeriesMetadata?: boolean,
         * }} [options]
         */
        metadata: async ({
          filters = {},
          StudyInstanceUID,
          madeInClient = false,
          customSort,
          returnPromises = false,
          deferSeriesMetadata = false,
        } = {}) => {
          if (!StudyInstanceUID) {
            throw new Error('Unable to query for SeriesMetadata without StudyInstanceUID');
          }

          const study = findStudies('StudyInstanceUID', StudyInstanceUID)[0];
          if (!study) {
            return [];
          }
          let series;

          if (customSort) {
            series = customSort(study.series);
          } else {
            series = study.series;
          }

          const seriesKeys = [
            'SeriesInstanceUID',
            'SeriesInstanceUIDs',
            'seriesInstanceUID',
            'seriesInstanceUIDs',
          ];
          const seriesFilter = seriesKeys.find(key => filters[key]);
          if (seriesFilter) {
            const seriesUIDs = filters[seriesFilter];
            series = series.filter(s => seriesUIDs.includes(s.SeriesInstanceUID));
          }

          const seriesSummaryMetadata = series.map(series => {
            const seriesSummary = {
              StudyInstanceUID: study.StudyInstanceUID,
              ...series,
            };
            delete seriesSummary.instances;
            return seriesSummary;
          });

          // Async load series, store as retrieved
          function storeInstances(naturalizedInstances) {
            DicomMetadataStore.addInstances(naturalizedInstances, madeInClient);
          }

          if (!returnPromises || !deferSeriesMetadata) {
            DicomMetadataStore.addSeriesMetadata(seriesSummaryMetadata, madeInClient);
          }

          function setSuccessFlag() {
            const study = DicomMetadataStore.getStudy(StudyInstanceUID);
            study.isLoaded = true;
          }

          const numberOfSeries = series.length;
          let numberOfDeliveredSeries = 0;
          const deliver = async aSeries => {
            const instances = aSeries.instances.map(instance => {
              // for instance.metadata if the key ends with sequence then
              // we need to add a proxy to the first item in the sequence
              // so that we can access the value of the sequence
              // by using sequenceName.value
              const modifiedMetadata = wrapSequences(instance.metadata);

              const obj = {
                ...modifiedMetadata,
                url: instance.url,
                imageId: getImageId({ instance, config: dicomJsonConfig }),
                ...aSeries,
                ...study,
              };
              delete obj.instances;
              delete obj.series;
              return obj;
            });
            storeInstances(instances);
            numberOfDeliveredSeries += 1;
            if (numberOfDeliveredSeries === numberOfSeries) {
              setSuccessFlag();
            }
          };

          const requests = series.map((aSeries, index) => {
            /** @type {Promise<void> | undefined} */
            let delivery;
            return {
              metadata: seriesSummaryMetadata[index],
              start: () => {
                if (!delivery) {
                  delivery = deliver(aSeries);
                }
                return delivery;
              },
            };
          });
          if (returnPromises) {
            return requests;
          }
          await Promise.all(requests.map(request => request.start()));
        },
      },
    },
    store: {
      dicom: () => {
        throw new Error('This DICOM JSON data source does not support storing instances.');
      },
    },
    reject: {},
    deleteStudyMetadataPromise: () => {},
    getImageIdsForDisplaySet(displaySet) {
      const images = displaySet.images;
      const imageIds = [];

      if (!images) {
        return imageIds;
      }

      const { StudyInstanceUID, SeriesInstanceUID } = displaySet;
      const study = findStudies('StudyInstanceUID', StudyInstanceUID)[0];
      const series = study.series.find(s => s.SeriesInstanceUID === SeriesInstanceUID) || {};

      const instanceMap = new Map();
      if (series.instances) {
        series.instances.forEach(instance => {
          if (instance?.metadata?.SOPInstanceUID) {
            const { metadata, url } = instance;
            const existingInstances = instanceMap.get(metadata.SOPInstanceUID) || [];
            existingInstances.push({ ...metadata, url });
            instanceMap.set(metadata.SOPInstanceUID, existingInstances);
          }
        });
      }

      displaySet.images.forEach(instance => {
        const NumberOfFrames = instance.NumberOfFrames || 1;
        const instances = instanceMap.get(instance.SOPInstanceUID) || [instance];
        for (let i = 0; i < NumberOfFrames; i++) {
          const imageId = getImageId({
            instance: instances[Math.min(i, instances.length - 1)],
            frame: NumberOfFrames > 1 ? i : undefined,
            config: dicomJsonConfig,
          });
          imageIds.push(imageId);
        }
      });

      return imageIds;
    },
    getImageIdsForInstance({ instance, frame }) {
      const imageIds = getImageId({ instance, frame });
      return imageIds;
    },
    getStudyInstanceUIDs: ({ params, query }) => {
      const url = query.get('url');
      if (!url) {
        return;
      }

      try {
        const evaluatedUrl = resolveConfigFetchPolicy(url, {
          allowedOrigins: dicomJsonConfig.dangerouslyAllowedOriginsForAuthenticatedEnvironments,
          userAuthenticationService,
        });
        return _store.studyInstanceUIDMap.get(evaluatedUrl.normalizedUrl);
      } catch {
        return;
      }
    },
    getConfig: () => dicomJsonConfig,
  };
  return IWebApiDataSource.create(implementation);
}

export { createDicomJSONApi };
