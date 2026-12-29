import retrieveMetadataFiltered from './utils/retrieveMetadataFiltered.js';
import RetrieveMetadata from './wado/retrieveMetadata.js';

const moduleName = 'RetrieveStudyMetadata';
// Cache for promises. Prevents unnecessary subsequent calls to the server
const StudyMetaDataPromises = new Map();

/**
 * Retrieves study metadata.
 *
 * @param {Object} dicomWebClient The DICOMWebClient instance to be used for series load
 * @param {string} StudyInstanceUID The UID of the Study to be retrieved
 * @param {boolean} enableStudyLazyLoad Whether the study metadata should be loaded asynchronously.
 * @param {Object} [filters] Object containing filters to be applied on retrieve metadata process
 * @param {string} [filters.seriesInstanceUID] Series instance uid to filter results against
 * @param {function} [sortCriteria] Sort criteria function
 * @param {function} [sortFunction] Sort function
 *
 * @returns {Promise} that will be resolved with the metadata or rejected with the error
 */
export function retrieveStudyMetadata(
  dicomWebClient,
  StudyInstanceUID,
  enableStudyLazyLoad,
  filters,
  sortCriteria,
  sortFunction,
  dicomWebConfig = {}
) {
  if (!dicomWebClient) {
    throw new Error(`${moduleName}: Required 'dicomWebClient' parameter not provided.`);
  }
  if (!StudyInstanceUID) {
    throw new Error(`${moduleName}: Required 'StudyInstanceUID' parameter not provided.`);
  }

  // The name of a configuration does not tell archives apart: several can share
  // one, and the roots of one can change. The study stays last in the key, where
  // deleteStudyMetadataPromise looks for it.
  const request = JSON.stringify([
    dicomWebConfig.name,
    dicomWebClient.qidoURL,
    dicomWebClient.wadoURL,
    enableStudyLazyLoad,
    filters?.seriesInstanceUID,
  ]);
  const promiseId = `${request}:${StudyInstanceUID}`;

  // Already waiting on result? Return cached promise
  if (StudyMetaDataPromises.has(promiseId)) {
    return StudyMetaDataPromises.get(promiseId);
  }

  let promise;

  if (filters && filters.seriesInstanceUID && Array.isArray(filters.seriesInstanceUID)) {
    promise = retrieveMetadataFiltered(
      dicomWebClient,
      StudyInstanceUID,
      enableStudyLazyLoad,
      filters,
      sortCriteria,
      sortFunction
    );
  } else {
    // Create a promise to handle the data retrieval
    promise = new Promise((resolve, reject) => {
      RetrieveMetadata(
        dicomWebClient,
        StudyInstanceUID,
        enableStudyLazyLoad,
        filters,
        sortCriteria,
        sortFunction
      ).then(function (data) {
        resolve(data);
      }, reject);
    });
  }

  // Store the promise in cache
  StudyMetaDataPromises.set(promiseId, promise);
  // A failure is not an answer: the next call asks the archive again. A newer
  // request can have the place already.
  promise.catch(() => {
    if (StudyMetaDataPromises.get(promiseId) === promise) {
      StudyMetaDataPromises.delete(promiseId);
    }
  });

  return promise;
}

/**
 * Delete the cached study metadata retrieval promise to ensure that the browser will
 * re-retrieve the study metadata when it is next requested.
 *
 * Callers know only the study, so this matches every
 * `<request>:<StudyInstanceUID>` key rather than looking the bare UID
 * up as one.
 *
 * @param {String} StudyInstanceUID The UID of the Study to be removed from cache
 */
export function deleteStudyMetadataPromise(StudyInstanceUID) {
  if (!StudyInstanceUID) {
    return;
  }

  const suffix = `:${StudyInstanceUID}`;

  for (const promiseId of [...StudyMetaDataPromises.keys()]) {
    if (promiseId === StudyInstanceUID || promiseId.endsWith(suffix)) {
      StudyMetaDataPromises.delete(promiseId);
    }
  }
}

/** Test seam: the cached promises, so a test can assert what invalidation removed. */
export function _getStudyMetadataPromiseCache() {
  return StudyMetaDataPromises;
}
