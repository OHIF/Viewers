import dcmjs from 'dcmjs';

import pubSubServiceInterface from '../_shared/pubSubServiceInterface';
import createStudyMetadata from './createStudyMetadata';
import type createSeriesMetadata from './createSeriesMetadata';
import addProxyFields from '../../utils/addProxyFields';

const EVENTS = {
  STUDY_ADDED: 'event::dicomMetadataStore:studyAdded',
  INSTANCES_ADDED: 'event::dicomMetadataStore:instancesAdded',
  SERIES_ADDED: 'event::dicomMetadataStore:seriesAdded',
  SERIES_UPDATED: 'event::dicomMetadataStore:seriesUpdated',
};

/**
 * @example
 * studies: [
 *   {
 *     StudyInstanceUID: string,
 *     isLoaded: boolean,
 *     series: [
 *       {
 *         Modality: string,
 *         SeriesInstanceUID: string,
 *         SeriesNumber: number,
 *         SeriesDescription: string,
 *         instances: [
 *           {
 *             // naturalized instance metadata
 *             SOPInstanceUID: string,
 *             SOPClassUID: string,
 *             Rows: number,
 *             Columns: number,
 *             PatientSex: string,
 *             Modality: string,
 *             InstanceNumber: string,
 *           },
 *           {
 *             // instance 2
 *           },
 *         ],
 *       },
 *       {
 *         // series 2
 *       },
 *     ],
 *   },
 * ],
 */
const _model = {
  studies: [],
};

/** The studies as an ended viewer session left them, until a new one adds to them. */
const _endedStudies = new WeakSet<object>();
/** Opened files stay available when a remote series has the same UIDs. */
const _openedFiles = new WeakMap<object, Map<string, ReturnType<typeof createSeriesMetadata>>>();
// Only reader edits can carry across a reload. The archive supplies fresh
// metadata and bulk data loaders, even for an image we have seen before.
type Corrections = Map<string, Record<string, unknown>>;
const _corrections = new WeakMap<object, Corrections>();
const _previousCorrections = new Map<string, Corrections>();

let metaDataProvider;

function _setMetaDataProvider(metaData) {
  metaDataProvider = metaData;
}

function _getStudyInstanceUIDs() {
  return _model.studies.map(aStudy => aStudy.StudyInstanceUID);
}

/**
 * Gets a study (a collection of series) using it's StudyInstanceUID
 * @param {*} StudyInstanceUID - Unique Identifier for the study
 * @returns {*} A study object
 */
function _getStudy(StudyInstanceUID) {
  return _model.studies.find(aStudy => aStudy.StudyInstanceUID === StudyInstanceUID);
}

/**
 * Drops what ended viewer sessions delivered of a study, before a new session
 * adds to it: that copy can be of another archive, with other patient data.
 */
function _replaceEndedStudy(StudyInstanceUID) {
  const study = _getStudy(StudyInstanceUID);
  if (!_endedStudies.delete(study)) {
    return;
  }
  const edits = _corrections.get(study);
  if (edits) {
    _previousCorrections.set(StudyInstanceUID, edits);
    _corrections.delete(study);
  }
  study.series = _getOpenedFileSeries(StudyInstanceUID);
  if (!study.series.length) {
    _model.studies.splice(_model.studies.indexOf(study), 1);
  }
}

/** Read the list of opened files without changing which archive is active. */
function _getOpenedFileSeries(StudyInstanceUID: string) {
  return Array.from(_openedFiles.get(_getStudy(StudyInstanceUID))?.values() ?? []);
}

/** The UIDs alone can identify copies in different archives. */
function correctionKey({ SeriesInstanceUID, SOPInstanceUID, imageId }) {
  return imageId && JSON.stringify([SeriesInstanceUID, SOPInstanceUID, imageId]);
}

function mergeMetadata(target, changes) {
  for (const [key, value] of Object.entries(changes)) {
    target[key] =
      value !== null && typeof value === 'object' ? { ...target[key], ...value } : value;
  }
}

function applyCorrection(study, instance, changes) {
  mergeMetadata(instance, changes);
  const id = correctionKey(instance);
  if (!id) {
    return;
  }
  const edits = _corrections.get(study) ?? new Map();
  const fields = edits.get(id) ?? {};
  mergeMetadata(fields, changes);
  edits.set(id, fields);
  _corrections.set(study, edits);
}

/**
 * Ends the viewer session. What its data sources delivered stays readable, for
 * example for an image that still loads, until a new session adds to the study.
 */
function _endSession() {
  _previousCorrections.clear();
  _model.studies.forEach(study => {
    _endedStudies.add(study);
    // The next session chooses the data source of each series again.
    study.series.forEach(aSeries => {
      delete aSeries.dataSourceName;
    });
  });
}

/**
 * Gets a series (a collection of images) using both
 * the Study and Series InstanceUID's
 * @param {*} StudyInstanceUID - Unique Identifier for the study
 * @param {*} SeriesInstanceUID - Unique Identifier for the series
 * @returns {*} A series object
 */
function _getSeries(StudyInstanceUID, SeriesInstanceUID) {
  if (!StudyInstanceUID) {
    const series = _model.studies.map(study => study.series).flat();
    return series.find(aSeries => aSeries.SeriesInstanceUID === SeriesInstanceUID);
  }

  const study = _getStudy(StudyInstanceUID);

  if (!study) {
    return;
  }

  return study.series.find(aSeries => aSeries.SeriesInstanceUID === SeriesInstanceUID);
}

/**
 * Gets an instance (a single image or object)
 * @param {*} StudyInstanceUID - Unique Identifier for the study
 * @param {*} SeriesInstanceUID - Unique Identifier for the series
 * @param {*} SOPInstanceUID Unique Identifier for a specific instance
 * @returns an instance object
 */
function _getInstance(StudyInstanceUID, SeriesInstanceUID, SOPInstanceUID) {
  const series = _getSeries(StudyInstanceUID, SeriesInstanceUID);

  if (!series) {
    return;
  }

  return series.getInstance(SOPInstanceUID);
}

/**
 * Gets the frame module from the OHIF metadata provider, and then
 * uses the study/series/instance uids to get the instance data.
 */
function _getInstanceByImageId(imageId) {
  const metadataResult = metaDataProvider?.get('frameModule', imageId);
  if (metadataResult) {
    const { studyInstanceUID, seriesInstanceUID, sopInstanceUID } = metadataResult;
    return _getInstance(studyInstanceUID, seriesInstanceUID, sopInstanceUID);
  }
  console.warn('No metadata result found for', imageId, 'looking through instances');
  for (const study of _model.studies) {
    for (const series of study.series) {
      for (const instance of series.instances) {
        if (instance.imageId === imageId) {
          return instance;
        }
      }
    }
  }
}

/**
 * Update the metadata of a specific series
 * @param {*} StudyInstanceUID
 * @param {*} SeriesInstanceUID
 * @param {*} metadata metadata inform of key value pairs. An object value is
 * merged into the existing value. Any other value, null included, replaces it,
 * so that every instance of the series keeps the same value.
 * @returns
 */
function _updateMetadataForSeries(StudyInstanceUID, SeriesInstanceUID, metadata) {
  const study = _getStudy(StudyInstanceUID);

  if (!study) {
    return;
  }

  const series = study.series.find(aSeries => aSeries.SeriesInstanceUID === SeriesInstanceUID);

  series.instances.forEach(instance => applyCorrection(study, instance, metadata));

  // broadcast the series updated event
  this._broadcastEvent(EVENTS.SERIES_UPDATED, {
    SeriesInstanceUID,
    StudyInstanceUID,
    madeInClient: true,
  });
}

const BaseImplementation = {
  EVENTS,
  listeners: {},
  addInstance(dicomJSONDatasetOrP10ArrayBuffer) {
    let dicomJSONDataset;

    // If Arraybuffer, parse to DICOMJSON before naturalizing.
    if (dicomJSONDatasetOrP10ArrayBuffer instanceof ArrayBuffer) {
      const dicomData = dcmjs.data.DicomMessage.readFile(dicomJSONDatasetOrP10ArrayBuffer);

      dicomJSONDataset = dicomData.dict;
    } else {
      dicomJSONDataset = dicomJSONDatasetOrP10ArrayBuffer;
    }

    let naturalizedDataset;

    if (dicomJSONDataset['SeriesInstanceUID'] === undefined) {
      naturalizedDataset = dcmjs.data.DicomMetaDictionary.naturalizeDataset(dicomJSONDataset);
    } else {
      naturalizedDataset = dicomJSONDataset;
    }

    const {
      StudyInstanceUID,
      SeriesInstanceUID,
      NumberOfFrames: numberOfFrames,
    } = naturalizedDataset;

    _replaceEndedStudy(StudyInstanceUID);
    let study = _model.studies.find(study => study.StudyInstanceUID === StudyInstanceUID);

    if (!study) {
      _model.studies.push(createStudyMetadata(StudyInstanceUID));
      study = _model.studies[_model.studies.length - 1];
    }

    naturalizedDataset =
      numberOfFrames > 1 ? addProxyFields(naturalizedDataset) : naturalizedDataset;

    const files = _openedFiles.get(study) ?? new Map();
    const fileSeries = files.get(SeriesInstanceUID);
    if (fileSeries) {
      fileSeries.addInstance(naturalizedDataset);
      return;
    }
    study.series = study.series.filter(series => series.SeriesInstanceUID !== SeriesInstanceUID);
    study.addInstanceToSeries(naturalizedDataset);
    files.set(SeriesInstanceUID, _getSeries(StudyInstanceUID, SeriesInstanceUID));
    _openedFiles.set(study, files);
  },
  addInstances(instances, madeInClient = false) {
    const { StudyInstanceUID, SeriesInstanceUID, NumberOfFrames } = instances[0];
    // For multiframe images (NumberOfFrames > 1), wrap each instance with a metadata proxy
    // to enable fallback access for key image plane fields. This allows fields like
    // ImagePositionPatient, ImageOrientationPatient, and PixelSpacing to be transparently
    // resolved from parent or shared metadata if they are not directly present on the instance directly
    if (NumberOfFrames > 1) {
      instances = instances.map(instance => addProxyFields(instance));
    }

    _replaceEndedStudy(StudyInstanceUID);
    let study = _model.studies.find(study => study.StudyInstanceUID === StudyInstanceUID);

    if (!study) {
      _model.studies.push(createStudyMetadata(StudyInstanceUID));

      study = _model.studies[_model.studies.length - 1];
    }

    // An archive can have the same SOP as an opened file. Keep the file for
    // the local data source, but index this delivery against its own series.
    const local = _openedFiles.get(study)?.get(SeriesInstanceUID);
    if (local) {
      study.series = study.series.filter(series => series !== local);
    }
    const previous = _previousCorrections.get(StudyInstanceUID);
    if (previous) {
      for (const instance of instances) {
        const changes = previous.get(correctionKey(instance));
        if (changes) {
          applyCorrection(study, instance, changes);
        }
      }
    }
    study.addInstancesToSeries(instances);

    // Broadcast an event even if we used cached data.
    // This is because the mode needs to listen to instances that are added to build up its active displaySets.
    // It will see there are cached displaySets and end early if this Series has already been fired in this
    // Mode session for some reason.
    this._broadcastEvent(EVENTS.INSTANCES_ADDED, {
      StudyInstanceUID,
      SeriesInstanceUID,
      madeInClient,
    });
  },
  updateSeriesMetadata(seriesMetadata) {
    const { StudyInstanceUID, SeriesInstanceUID } = seriesMetadata;
    const series = _getSeries(StudyInstanceUID, SeriesInstanceUID);
    if (!series) {
      return;
    }

    const study = _getStudy(StudyInstanceUID);
    if (study) {
      study.setSeriesMetadata(SeriesInstanceUID, seriesMetadata);
    }
  },
  addSeriesMetadata(seriesSummaryMetadata, madeInClient = false) {
    if (!seriesSummaryMetadata || !seriesSummaryMetadata.length || !seriesSummaryMetadata[0]) {
      return;
    }

    const { StudyInstanceUID } = seriesSummaryMetadata[0];
    _replaceEndedStudy(StudyInstanceUID);
    let study = _getStudy(StudyInstanceUID);
    if (!study) {
      study = createStudyMetadata(StudyInstanceUID);
      // Will typically be undefined with a compliant DICOMweb server, reset later
      study.StudyDescription = seriesSummaryMetadata[0].StudyDescription;
      seriesSummaryMetadata.forEach(item => {
        if (study.ModalitiesInStudy.indexOf(item.Modality) === -1) {
          study.ModalitiesInStudy.push(item.Modality);
        }
      });
      study.NumberOfStudyRelatedSeries = seriesSummaryMetadata.length;
      _model.studies.push(study);
    }

    seriesSummaryMetadata.forEach(series => {
      const { SeriesInstanceUID } = series;

      study.setSeriesMetadata(SeriesInstanceUID, series);
    });

    this._broadcastEvent(EVENTS.SERIES_ADDED, {
      StudyInstanceUID,
      seriesSummaryMetadata,
      madeInClient,
    });
  },
  addStudy(study) {
    const { StudyInstanceUID } = study;

    _replaceEndedStudy(StudyInstanceUID);
    const existingStudy = _model.studies.find(study => study.StudyInstanceUID === StudyInstanceUID);

    if (!existingStudy) {
      const newStudy = createStudyMetadata(StudyInstanceUID);

      newStudy.PatientID = study.PatientID;
      newStudy.PatientName = study.PatientName;
      newStudy.StudyDate = study.StudyDate;
      newStudy.ModalitiesInStudy = study.ModalitiesInStudy;
      newStudy.StudyDescription = study.StudyDescription;
      newStudy.AccessionNumber = study.AccessionNumber;
      newStudy.NumInstances = study.NumInstances; // todo: Correct naming?

      _model.studies.push(newStudy);
    }
  },
  getStudyInstanceUIDs: _getStudyInstanceUIDs,
  getStudy: _getStudy,
  getSeries: _getSeries,
  getInstance: _getInstance,
  getInstanceByImageId: _getInstanceByImageId,
  updateMetadataForSeries: _updateMetadataForSeries,
  endSession: _endSession,
  getOpenedFileSeries: _getOpenedFileSeries,
  openFileStudy(StudyInstanceUID: string) {
    _replaceEndedStudy(StudyInstanceUID);
    return _getStudy(StudyInstanceUID);
  },
  setMetaDataProvider: _setMetaDataProvider,
};
const DicomMetadataStore = Object.assign(
  // get study

  // iterate over all series

  {},
  BaseImplementation,
  pubSubServiceInterface
);

export { DicomMetadataStore };
export default DicomMetadataStore;
