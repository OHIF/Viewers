import {
  utils,
  classes,
  DisplaySetService,
  DisplaySetMessage,
  DisplaySetMessageList,
  Types as OhifTypes,
} from '@ohif/core';
import i18n from '@ohif/i18n';
import { Enums as CSExtensionEnums } from '@ohif/extension-cornerstone';
import { adaptersSR } from '@cornerstonejs/adapters';

import addSRAnnotation from './utils/addSRAnnotation';
import isRehydratable from './utils/isRehydratable';
import {
  SOPClassHandlerName,
  SOPClassHandlerId,
  SOPClassHandlerId3D,
  SOPClassHandlerName3D,
} from './id';
import { CodeNameCodeSequenceValues, CodingSchemeDesignators } from './enums';

type MeasurementReportSet = OhifTypes.DisplaySet & {
  measurements: ReturnType<typeof _getMeasurements>;
  referencedImages: ReturnType<typeof _getReferencedImagesList>;
  isImagingMeasurementReport: boolean;
  SOPClassUID: string;
};

const { sopClassDictionary } = utils;
const { CORNERSTONE_3D_TOOLS_SOURCE_NAME, CORNERSTONE_3D_TOOLS_SOURCE_VERSION } = CSExtensionEnums;
const { MetadataProvider: metadataProvider } = classes;
const {
  TEXT_ANNOTATION_POSITION,
  COMMENT_CODE,
  CodeScheme: Cornerstone3DCodeScheme,
} = adaptersSR.Cornerstone3D;

type InstanceMetadata = OhifTypes.InstanceMetadata;

/**
 * TODO
 * - [ ] Add SR thumbnail
 * - [ ] Make viewport
 * - [ ] Get stacks from referenced displayInstanceUID and load into wrapped CornerStone viewport
 */

const sopClassUids = [
  sopClassDictionary.BasicTextSR,
  sopClassDictionary.EnhancedSR,
  sopClassDictionary.ComprehensiveSR,
  sopClassDictionary.Comprehensive3DSR,
  sopClassDictionary.XRayRadiationDoseSR,
];

const validateSameStudyUID = (uid: string, instances): void => {
  instances.forEach(it => {
    if (it.StudyInstanceUID !== uid) {
      console.warn('Not all instances have the same UID', uid, it);
      throw new Error(`Instances ${it.SOPInstanceUID} does not belong to ${uid}`);
    }
  });
};

/**
 * Adds instances to the DICOM SR series, rather than creating a new
 * series, so that as SR's are saved, they append to the series, and the
 * key image display set gets updated as well, containing just the new series.
 * @param instances is a list of instances from THIS series that are not
 *     in this DICOM SR Display Set already.
 */
type Report = OhifTypes.DisplaySet;
type Load = {
  instance: Report['instance'];
  promise: Promise<void>;
  unsubscribe?: () => void;
};
const loads = new Map<Report, Load>();

function releaseReport(report: Report) {
  const pending = loads.get(report);
  loads.delete(report);
  pending?.unsubscribe?.();
}

export function releaseReports() {
  for (const report of loads.keys()) {
    releaseReport(report);
    report.isLoaded = false;
    report.isHydrated = false;
  }
}

function addInstances(instances: InstanceMetadata[], _displaySetService?: DisplaySetService) {
  this.instances.push(...instances);
  utils.sortStudyInstances(this.instances);
  // The last instance is the newest one, so is the one most interesting.
  // Eventually, the SR viewer should have the ability to choose which SR
  // gets loaded, and to navigate among them.
  const next = this.instances[this.instances.length - 1];
  if (next === this.instance) return this;
  releaseReport(this);
  this.instance = next;
  this.SOPInstanceUID = next.SOPInstanceUID;
  this.predecessorImageId = next.imageId;
  this.measurements = null;
  this.referencedImages = null;
  this.keyImageDisplaySet = undefined;
  this.isHydrated = false;
  this.isRehydratable = undefined;
  // The date/time of the display set is that of the instance it shows, so it
  // has to move with that instance.  The series level SeriesDate/SeriesTime
  // still hold those of the first report saved into the series, so leaving
  // them would show, and summarize by, a date older than the report shown and
  // older than the position the series list has just sorted this one into.
  const { SeriesDate, SeriesTime } = utils.getLatestInstanceDateTime(this.instance);
  this.SeriesDate = SeriesDate;
  this.SeriesTime = SeriesTime;
  this.isLoaded = false;
  return this;
}

/**
 * DICOM SR SOP Class Handler
 * For all referenced images in the TID 1500/300 sections, add an image to the
 * display.
 * @param {InstanceMetadata[]} instances - A set of instances all from the same series
 * @param {AppTypes.ServicesManager} servicesManager - The services that can be used for creating
 * @param {AppTypes.ExtensionManager} extensionManager - The extension manager
 * @returns {Types.DisplaySet[]} The list of display sets created for the given instances object
 */
function _getDisplaySetsFromSeries(
  instances,
  servicesManager: AppTypes.ServicesManager,
  extensionManager
) {
  // If the series has no instances, stop here
  if (!instances || !instances.length) {
    throw new Error('No instances were provided');
  }

  const displaySet = { displaySetInstanceUID: utils.guid(), instances };
  _extendDisplaySet(displaySet, { servicesManager, extensionManager });
  return [displaySet];
}

/**
 * Adds the SR fields to `displaySet`, for the newest of its instances. Shared
 * by the legacy builder and the split-rule path (the `structuredReport`
 * handler).
 */
function _extendDisplaySet(
  displaySet,
  {
    servicesManager,
    extensionManager,
  }: { servicesManager: AppTypes.ServicesManager; extensionManager: AppTypes.ExtensionManager }
): asserts displaySet is MeasurementReportSet & { addInstances: typeof addInstances } {
  const { instances } = displaySet;
  utils.sortStudyInstances(instances);
  // The last instance is the newest one, so is the one most interesting.
  // Eventually, the SR viewer should have the ability to choose which SR
  // gets loaded, and to navigate among them.
  const instance = instances[instances.length - 1];

  const {
    StudyInstanceUID,
    SeriesInstanceUID,
    SOPInstanceUID,
    SeriesDescription,
    SeriesNumber,
    ConceptNameCodeSequence,
    SOPClassUID,
    imageId: predecessorImageId,
  } = instance;
  validateSameStudyUID(instance.StudyInstanceUID, instances);

  // The date/time of the display set is that of the instance it shows.  A
  // report saved into an existing series keeps the original SeriesDate, so only
  // the instance level content date/time places it as the newest one.
  const { SeriesDate, SeriesTime } = utils.getLatestInstanceDateTime(instance);

  const is3DSR = SOPClassUID === sopClassDictionary.Comprehensive3DSR;

  const conceptIsImagingMeasurementReport =
    ConceptNameCodeSequence?.CodeValue === CodeNameCodeSequenceValues.ImagingMeasurementReport;

  // A report flagged as an Imaging Measurement Report but stored without its
  // report body (no ContentSequence / (0040,A730)) cannot be parsed or rendered
  // as one. Treat it as a plain SR so neither the loader nor the SR viewport
  // takes the measurement path (which calls `.find` on the missing content and
  // assumes at least one measurement exists), both of which would crash.
  const hasReportContent = !!instance.ContentSequence;
  const isImagingMeasurementReport = conceptIsImagingMeasurementReport && hasReportContent;

  // Surface the empty report through the standard display set message list, so
  // it is reported in the display set tray like any other display set problem.
  const messages = new DisplaySetMessageList();
  if (!hasReportContent) {
    messages.addMessage(DisplaySetMessage.CODES.MISSING_REPORT_CONTENT);
  }

  Object.assign(displaySet, {
    Modality: 'SR',
    SeriesDescription,
    SeriesNumber,
    SeriesDate,
    SeriesTime,
    SOPInstanceUID,
    SeriesInstanceUID,
    StudyInstanceUID,
    SOPClassHandlerId: is3DSR ? SOPClassHandlerId3D : SOPClassHandlerId,
    SOPClassUID,
    referencedImages: null,
    measurements: null,
    isDerivedDisplaySet: true,
    isLoaded: false,
    isImagingMeasurementReport,
    messages,
    sopClassUids,
    instance,
    predecessorImageId,
    addInstances,
    label: SeriesDescription || `${i18n.t('Series')} ${SeriesNumber} - ${i18n.t('SR')}`,
  });

  displaySet.load = () => {
    const pending = loads.get(displaySet);
    if (pending && pending.instance === displaySet.instance) return pending.promise;
    releaseReport(displaySet);
    const load: Load = {
      instance: displaySet.instance,
      promise: Promise.resolve()
        .then(() => _load(displaySet, servicesManager, extensionManager, load))
        .catch(error => {
          if (loads.get(displaySet) === load) {
            releaseReport(displaySet);
            displaySet.isLoaded = false;
          }
          throw error;
        }),
    };
    loads.set(displaySet, load);
    return load.promise;
  };
}

/**
 * Loads the display set with the given services and extension manager.
 * @param srDisplaySet - The display set to load.
 * @param servicesManager - The services manager containing displaySetService and measurementService.
 * @param extensionManager - The extension manager containing data sources.
 */
async function _load(
  srDisplaySet: MeasurementReportSet,
  servicesManager: AppTypes.ServicesManager,
  extensionManager: AppTypes.ExtensionManager,
  load: Load
) {
  const current = () => loads.get(srDisplaySet) === load && srDisplaySet.instance === load.instance;
  if (!current()) return;
  const { displaySetService, measurementService } = servicesManager.services;
  const dataSources = extensionManager.getDataSources();
  const dataSource = dataSources[0];
  const { ContentSequence, StudyInstanceUID, SeriesInstanceUID, SOPInstanceUID } = load.instance;

  async function retrieveBulkData(obj, parentObj = null, key = null) {
    for (const prop in obj) {
      if (typeof obj[prop] === 'object' && obj[prop] !== null) {
        await retrieveBulkData(obj[prop], obj, prop);
      } else if (Array.isArray(obj[prop])) {
        await Promise.all(obj[prop].map(item => retrieveBulkData(item, obj, prop)));
      } else if (prop === 'BulkDataURI') {
        const value = await dataSource.retrieve.bulkDataURI({
          BulkDataURI: obj[prop],
          StudyInstanceUID,
          SeriesInstanceUID,
          SOPInstanceUID,
        });
        if (parentObj && key) {
          parentObj[key] = new Float32Array(value);
        }
      }
    }
  }

  if (srDisplaySet.isLoaded !== true) {
    await retrieveBulkData(ContentSequence);
    if (!current()) return;
  }

  if (srDisplaySet.isImagingMeasurementReport) {
    srDisplaySet.referencedImages = _getReferencedImagesList(ContentSequence);
    srDisplaySet.measurements = _getMeasurements(ContentSequence);
  } else {
    srDisplaySet.referencedImages = [];
    srDisplaySet.measurements = [];
  }
  const { predecessorImageId } = srDisplaySet;
  for (const measurement of srDisplaySet.measurements) {
    measurement.predecessorImageId = predecessorImageId;
  }

  const mappings = measurementService.getSourceMappings(
    CORNERSTONE_3D_TOOLS_SOURCE_NAME,
    CORNERSTONE_3D_TOOLS_SOURCE_VERSION
  );

  srDisplaySet.isHydrated = false;
  srDisplaySet.isRehydratable = isRehydratable(srDisplaySet, mappings);
  if (!current()) return;

  /** Check currently added displaySets and add measurements if the sources exist.
   *  Walk the SR's study first in default series order (not load order) so SCOORD3D
   *  FrameOfReference matching picks a stable series when several share FOR. */
  const displaySetsForSRPass = utils.sortDisplaySetsCopy(displaySetService.activeDisplaySets, {
    studyInstanceUIDFirst: srDisplaySet.StudyInstanceUID,
  });
  displaySetsForSRPass.forEach(activeDisplaySet => {
    _checkIfCanAddMeasurementsToDisplaySet(
      srDisplaySet,
      activeDisplaySet,
      dataSource,
      servicesManager
    );
  });

  if (!current()) return;
  srDisplaySet.isLoaded = true;
  if (!srDisplaySet.measurements.some(item => !item.loaded)) return;
  const subscription = displaySetService.subscribe(
    displaySetService.EVENTS.DISPLAY_SETS_ADDED,
    ({ displaySetsAdded }) => {
      for (const next of displaySetsAdded) {
        if (!current()) return;
        _checkIfCanAddMeasurementsToDisplaySet(srDisplaySet, next, dataSource, servicesManager);
      }
      if (!srDisplaySet.measurements.some(item => !item.loaded)) {
        subscription.unsubscribe();
        load.unsubscribe = undefined;
      }
    }
  );
  load.unsubscribe = () => subscription.unsubscribe();
}

function _measurementBelongsToDisplaySet({ measurement, displaySet }) {
  return (
    measurement.coords[0].ReferencedFrameOfReferenceSequence === displaySet.FrameOfReferenceUID
  );
}

function _checkIfCanAddMeasurementsToDisplaySet(
  srDisplaySet: MeasurementReportSet,
  newDisplaySet: OhifTypes.DisplaySet,
  dataSource,
  servicesManager: AppTypes.ServicesManager
) {
  const { customizationService } = servicesManager.services;

  const unloadedMeasurements = srDisplaySet.measurements.filter(
    measurement => measurement.loaded === false
  );

  // An SR measurement references source images, never the images of a derived
  // display set, which is why hydration already leaves those out. Walking one
  // here is worse than useless: once a SEG is hydrated its display set carries the
  // labelmap's `derived:` image ids, which resolve to no UIDs (the destructure
  // below then throws), and a SEG shares its source's FrameOfReferenceUID, so a
  // SCOORD3D measurement could otherwise land on it. The three flags below all
  // mark a derived display set: a SEG loaded from the server sets
  // `isDerivedDisplaySet`, and one made in the client sets `isDerived` and
  // `isOverlayDisplaySet`.
  if (
    !unloadedMeasurements.length ||
    newDisplaySet.unsupported ||
    newDisplaySet.isDerivedDisplaySet ||
    newDisplaySet.isDerived ||
    newDisplaySet.isOverlayDisplaySet
  ) {
    return;
  }

  // Create a Map to efficiently look up ImageIds by SOPInstanceUID and frame number
  const imageIdMap = new Map<string, string>();
  const imageIds = dataSource.getImageIdsForDisplaySet(newDisplaySet);

  for (const imageId of imageIds) {
    // A metadata provider returns undefined for an image id that it does not
    // know, for example an id of a custom SOP class handler or of a data source
    // that marks no derived flag. Skip that image id, and do not throw.
    const uids = metadataProvider.getUIDsFromImageID(imageId);

    if (!uids) {
      continue;
    }

    const { SOPInstanceUID, frameNumber } = uids;
    const key = `${SOPInstanceUID}:${frameNumber || 1}`;
    imageIdMap.set(key, imageId);
  }

  if (!unloadedMeasurements?.length) {
    return;
  }

  const is3DSR = srDisplaySet.SOPClassUID === sopClassDictionary.Comprehensive3DSR;

  for (let j = unloadedMeasurements.length - 1; j >= 0; j--) {
    let measurement = unloadedMeasurements[j];
    const is3DMeasurement = measurement.coords?.[0]?.ValueType === 'SCOORD3D';

    const onBeforeSRAddMeasurement = customizationService.getCustomization(
      'onBeforeSRAddMeasurement'
    );

    if (typeof onBeforeSRAddMeasurement === 'function') {
      const customized = onBeforeSRAddMeasurement({
        measurement,
        StudyInstanceUID: srDisplaySet.StudyInstanceUID,
        SeriesInstanceUID: srDisplaySet.SeriesInstanceUID,
      });
      if (!customized) continue;
      Object.assign(measurement, customized);
    }

    // if it is 3d SR we can just add the SR annotation
    if (
      is3DSR &&
      is3DMeasurement &&
      _measurementBelongsToDisplaySet({ measurement, displaySet: newDisplaySet })
    ) {
      addSRAnnotation({ measurement, displaySet: newDisplaySet, report: srDisplaySet });
      measurement.loaded = true;
      measurement.displaySetInstanceUID = newDisplaySet.displaySetInstanceUID;
      unloadedMeasurements.splice(j, 1);
      continue;
    }

    const referencedSOPSequence = measurement.coords[0].ReferencedSOPSequence;
    if (!referencedSOPSequence) {
      continue;
    }

    const { ReferencedSOPInstanceUID } = referencedSOPSequence;
    const frame = _getReferencedFrameNumber(referencedSOPSequence);
    const key = `${ReferencedSOPInstanceUID}:${frame}`;
    const imageId = imageIdMap.get(key);

    if (
      imageId &&
      _measurementReferencesSOPInstanceUID(measurement, ReferencedSOPInstanceUID, frame)
    ) {
      addSRAnnotation({
        measurement,
        imageId,
        frameNumber: frame,
        displaySet: newDisplaySet,
        report: srDisplaySet,
      });
      measurement.loaded = true;
      measurement.imageId = imageId;
      measurement.displaySetInstanceUID = newDisplaySet.displaySetInstanceUID;
      measurement.ReferencedSOPInstanceUID = ReferencedSOPInstanceUID;
      measurement.frameNumber = frame;
      unloadedMeasurements.splice(j, 1);
    }
  }
}

/**
 * The first ReferencedFrameNumber of a ReferencedSOPSequence item, or 1.
 * dcmjs 1.0 gives a one-value IS 1-n as a list, and an empty element as `[]`
 * (an invalid but seen DICOM value), so both read as frame 1.
 */
function _getReferencedFrameNumber(referencedSOPSequence) {
  return Number(_getSequenceAsArray(referencedSOPSequence?.ReferencedFrameNumber)[0]) || 1;
}

/**
 * Checks if a measurement references a specific SOP Instance UID.
 * @param {any} measurement - The measurement object.
 * @param {string} sopInstanceUID - The SOP Instance UID to check against.
 * @param {number} frameNumber - The frame number to check against (optional).
 * @returns {boolean} True if the measurement references the specified SOP Instance UID, false otherwise.
 */
function _measurementReferencesSOPInstanceUID(measurement, SOPInstanceUID, frameNumber) {
  const { coords } = measurement;

  /**
   * NOTE: The ReferencedFrameNumber can be multiple values according to the DICOM
   * Standard. But for now, we will support only one ReferenceFrameNumber.
   */
  const ReferencedFrameNumber = _getReferencedFrameNumber(
    measurement.coords[0].ReferencedSOPSequence
  );

  if (frameNumber && Number(frameNumber) !== ReferencedFrameNumber) {
    return false;
  }

  for (let j = 0; j < coords.length; j++) {
    const coord = coords[j];
    const { ReferencedSOPInstanceUID } = coord.ReferencedSOPSequence;
    if (ReferencedSOPInstanceUID === SOPInstanceUID) {
      return true;
    }
  }

  return false;
}

/**
 * Retrieves the SOP class handler module.
 *
 * @param {OhifTypes.Extensions.ExtensionParams} params - The extension parameters.
 * @returns {Array} An array containing the SOP class handler modules.
 */
function getSopClassHandlerModule(params: OhifTypes.Extensions.ExtensionParams) {
  const { servicesManager, extensionManager } = params;
  const getDisplaySetsFromSeries = instances => {
    return _getDisplaySetsFromSeries(instances, servicesManager, extensionManager);
  };
  return [
    {
      name: SOPClassHandlerName,
      sopClassUids,
      getDisplaySetsFromSeries,
      handlerNames: ['structuredReport'],
      extendDisplaySet: _extendDisplaySet,
    },
    {
      name: SOPClassHandlerName3D,
      sopClassUids: [sopClassDictionary.Comprehensive3DSR],
      getDisplaySetsFromSeries,
      handlerNames: ['structuredReport'],
      extendDisplaySet: _extendDisplaySet,
    },
  ];
}

/**
 * Retrieves the measurements from the ImagingMeasurementReportContentSequence.
 *
 * @param {any[]} imagingMeasurementReportContentSequence - The ImagingMeasurementReportContentSequence array.
 * @returns {any[]} The array of measurements.
 */
function _getMeasurements(ImagingMeasurementReportContentSequence) {
  const ImagingMeasurements = _getSequenceAsArray(ImagingMeasurementReportContentSequence).find(
    item =>
      item.ConceptNameCodeSequence.CodeValue === CodeNameCodeSequenceValues.ImagingMeasurements
  );

  if (!ImagingMeasurements) {
    return [];
  }

  const MeasurementGroups = _getSequenceAsArray(ImagingMeasurements.ContentSequence).filter(
    item => item.ConceptNameCodeSequence.CodeValue === CodeNameCodeSequenceValues.MeasurementGroup
  );

  const mergedContentSequencesByTrackingUniqueIdentifiers =
    _getMergedContentSequencesByTrackingUniqueIdentifiers(MeasurementGroups);
  const measurements = [];

  Object.keys(mergedContentSequencesByTrackingUniqueIdentifiers).forEach(
    trackingUniqueIdentifier => {
      const mergedContentSequence =
        mergedContentSequencesByTrackingUniqueIdentifiers[trackingUniqueIdentifier];

      const measurement = _processMeasurement(mergedContentSequence);
      if (measurement) {
        measurements.push(measurement);
      }
    }
  );

  return measurements;
}

/**
 * Retrieves merged content sequences by tracking unique identifiers.
 *
 * @param {any[]} measurementGroups - The measurement groups.
 * @returns {Object} The merged content sequences by tracking unique identifiers.
 */
function _getMergedContentSequencesByTrackingUniqueIdentifiers(MeasurementGroups) {
  const mergedContentSequencesByTrackingUniqueIdentifiers = {};

  MeasurementGroups.forEach(MeasurementGroup => {
    const ContentSequence = _getSequenceAsArray(MeasurementGroup.ContentSequence);

    const TrackingUniqueIdentifierItem = ContentSequence.find(
      item =>
        item.ConceptNameCodeSequence.CodeValue ===
        CodeNameCodeSequenceValues.TrackingUniqueIdentifier
    );
    if (!TrackingUniqueIdentifierItem) {
      console.warn('No Tracking Unique Identifier, skipping ambiguous measurement.');
    }

    const trackingUniqueIdentifier = TrackingUniqueIdentifierItem.UID;

    if (mergedContentSequencesByTrackingUniqueIdentifiers[trackingUniqueIdentifier] === undefined) {
      // Add the full ContentSequence
      mergedContentSequencesByTrackingUniqueIdentifiers[trackingUniqueIdentifier] = [
        ...ContentSequence,
      ];
    } else {
      // Add the ContentSequence minus the tracking identifier, as we have this
      // Information in the merged ContentSequence anyway.
      ContentSequence.forEach(item => {
        if (
          item.ConceptNameCodeSequence.CodeValue !==
          CodeNameCodeSequenceValues.TrackingUniqueIdentifier
        ) {
          mergedContentSequencesByTrackingUniqueIdentifiers[trackingUniqueIdentifier].push(item);
        }
      });
    }
  });

  return mergedContentSequencesByTrackingUniqueIdentifiers;
}

/**
 * Processes the measurement based on the merged content sequence.
 * If the merged content sequence contains SCOORD or SCOORD3D value types,
 * it calls the _processTID1410Measurement function.
 * Otherwise, it calls the _processNonGeometricallyDefinedMeasurement function.
 *
 * @param {any[]} mergedContentSequence - The merged content sequence to process.
 * @returns {any} The processed measurement result.
 */
function _processMeasurement(mergedContentSequence) {
  if (mergedContentSequence.some(group => isScoordOr3d(group) && !isTextPosition(group))) {
    return _processTID1410Measurement(mergedContentSequence);
  }

  return _processNonGeometricallyDefinedMeasurement(mergedContentSequence);
}

/**
 * Processes TID 1410 style measurements from the mergedContentSequence.
 * TID 1410 style measurements have a SCOORD or SCOORD3D at the top level,
 * and non-geometric representations where each NUM has "INFERRED FROM" SCOORD/SCOORD3D.
 *
 * @param {any[]} mergedContentSequence - The merged content sequence containing the measurements.
 * @returns {any} The measurement object containing the loaded status, labels, coordinates, tracking unique identifier, and tracking identifier.
 */
function _processTID1410Measurement(mergedContentSequence) {
  // Need to deal with TID 1410 style measurements, which will have a SCOORD or SCOORD3D at the top level,
  // And non-geometric representations where each NUM has "INFERRED FROM" SCOORD/SCOORD3D

  const graphicItem = mergedContentSequence.find(
    group => group.ValueType === 'SCOORD' || group.ValueType === 'SCOORD3D'
  );

  const UIDREFContentItem = mergedContentSequence.find(group => group.ValueType === 'UIDREF');

  const TrackingIdentifierContentItem = mergedContentSequence.find(
    item => item.ConceptNameCodeSequence.CodeValue === CodeNameCodeSequenceValues.TrackingIdentifier
  );

  if (!graphicItem) {
    console.warn(
      `graphic ValueType ${graphicItem.ValueType} not currently supported, skipping annotation.`
    );
    return;
  }

  const NUMContentItems = mergedContentSequence.filter(group => group.ValueType === 'NUM');

  const { ConceptNameCodeSequence: conceptNameItem } = graphicItem;
  const { CodeValue: graphicValue, CodingSchemeDesignator: graphicDesignator } = conceptNameItem;
  const graphicCode = `${graphicDesignator}:${graphicValue}`;

  const pointDataItem = _getCoordsFromSCOORDOrSCOORD3D(graphicItem);
  const is3DMeasurement = pointDataItem.ValueType === 'SCOORD3D';
  const pointLength = is3DMeasurement ? 3 : 2;
  const pointsLength = pointDataItem.GraphicData.length / pointLength;

  const measurement = {
    loaded: false,
    labels: [],
    coords: [pointDataItem],
    TrackingUniqueIdentifier: UIDREFContentItem.UID,
    TrackingIdentifier: TrackingIdentifierContentItem.TextValue,
    graphicCode,
    is3DMeasurement,
    pointsLength,
    graphicType: pointDataItem.GraphicType,
  };

  NUMContentItems.forEach(item => {
    const { ConceptNameCodeSequence, MeasuredValueSequence } = item;
    // An unavailable measurement has an empty MeasuredValueSequence: no label.
    const measuredValue = _getSequenceAsArray(MeasuredValueSequence)[0];
    if (measuredValue) {
      measurement.labels.push(
        _getLabelFromMeasuredValueSequence(ConceptNameCodeSequence, measuredValue)
      );
    }
  });

  const findingSites = mergedContentSequence.filter(
    item =>
      item.ConceptNameCodeSequence.CodingSchemeDesignator === CodingSchemeDesignators.SCT &&
      item.ConceptNameCodeSequence.CodeValue === CodeNameCodeSequenceValues.FindingSiteSCT
  );
  if (findingSites.length) {
    measurement.labels.push({
      label: CodeNameCodeSequenceValues.FindingSiteSCT,
      value: findingSites[0].ConceptCodeSequence.CodeMeaning,
    });
  }

  return measurement;
}

/**
 * Processes the non-geometrically defined measurement from the merged content sequence.
 *
 * @param {any[]} mergedContentSequence The merged content sequence containing the measurement data.
 * @returns {any} The processed measurement object.
 */
function _processNonGeometricallyDefinedMeasurement(mergedContentSequence) {
  const NUMContentItems = mergedContentSequence.filter(group => group.ValueType === 'NUM');
  const UIDREFContentItem = mergedContentSequence.find(group => group.ValueType === 'UIDREF');

  const TrackingIdentifierContentItem = mergedContentSequence.find(
    item => item.ConceptNameCodeSequence.CodeValue === CodeNameCodeSequenceValues.TrackingIdentifier
  );

  const finding = mergedContentSequence.find(
    item => item.ConceptNameCodeSequence.CodeValue === CodeNameCodeSequenceValues.Finding
  );

  const findingSites = mergedContentSequence.filter(
    item =>
      item.ConceptNameCodeSequence.CodingSchemeDesignator === CodingSchemeDesignators.SRT &&
      item.ConceptNameCodeSequence.CodeValue === CodeNameCodeSequenceValues.FindingSite
  );

  const commentSites = mergedContentSequence.filter(
    item =>
      item.ConceptNameCodeSequence.CodingSchemeDesignator === COMMENT_CODE.schemeDesignator &&
      item.ConceptNameCodeSequence.CodeValue === COMMENT_CODE.value
  );

  const measurement = {
    loaded: false,
    labels: [],
    coords: [],
    TrackingUniqueIdentifier: UIDREFContentItem.UID,
    TrackingIdentifier: TrackingIdentifierContentItem.TextValue,
  };

  if (commentSites) {
    for (const group of commentSites) {
      if (group.TextValue) {
        measurement.labels.push({ label: group.TextValue, value: '' });
      }
    }
  }

  if (
    finding &&
    CodingSchemeDesignators.CornerstoneCodeSchemes.includes(
      finding.ConceptCodeSequence.CodingSchemeDesignator
    ) &&
    finding.ConceptCodeSequence.CodeValue === Cornerstone3DCodeScheme.codeValues.CORNERSTONEFREETEXT
  ) {
    measurement.labels.push({
      label: Cornerstone3DCodeScheme.codeValues.CORNERSTONEFREETEXT,
      value: finding.ConceptCodeSequence.CodeMeaning,
    });
  }

  // TODO -> Eventually hopefully support SNOMED or some proper code library, just free text for now.
  if (findingSites.length) {
    const cornerstoneFreeTextFindingSite = findingSites.find(
      FindingSite =>
        CodingSchemeDesignators.CornerstoneCodeSchemes.includes(
          FindingSite.ConceptCodeSequence.CodingSchemeDesignator
        ) &&
        FindingSite.ConceptCodeSequence.CodeValue ===
          Cornerstone3DCodeScheme.codeValues.CORNERSTONEFREETEXT
    );

    if (cornerstoneFreeTextFindingSite) {
      measurement.labels.push({
        label: Cornerstone3DCodeScheme.codeValues.CORNERSTONEFREETEXT,
        value: cornerstoneFreeTextFindingSite.ConceptCodeSequence.CodeMeaning,
      });
    }
  }

  NUMContentItems.forEach(item => {
    const { ConceptNameCodeSequence, ContentSequence, MeasuredValueSequence } = item;

    // ContentSequence can hold the geometry, named SCOORDs (control points) and
    // HAS CONCEPT MOD items (calibration). Prefer the SCOORD without a concept name.
    // A NUM without a SCOORD (Area, Radius) still gives its label.
    const scoords = ContentSequence
      ? _getSequenceAsArray(ContentSequence).filter(
          cs => cs.ValueType === 'SCOORD' || cs.ValueType === 'SCOORD3D'
        )
      : [];
    const scoordItem = scoords.find(cs => !cs.ConceptNameCodeSequence) ?? scoords[0];
    if (scoordItem) {
      measurement.coords.push(_getCoordsFromSCOORDOrSCOORD3D(scoordItem));
    }

    // An unavailable measurement has an empty MeasuredValueSequence: no label.
    const measuredValue = _getSequenceAsArray(MeasuredValueSequence)[0];
    if (measuredValue) {
      measurement.labels.push(
        _getLabelFromMeasuredValueSequence(ConceptNameCodeSequence, measuredValue)
      );
    }
  });

  return measurement;
}

/**
 * Extracts coordinates from a graphic item of type SCOORD or SCOORD3D.
 * @param {any} graphicItem - The graphic item containing the coordinates.
 * @returns {any} The extracted coordinates.
 */
const _getCoordsFromSCOORDOrSCOORD3D = graphicItem => {
  const { ValueType, GraphicType, GraphicData } = graphicItem;
  const coords = { ValueType, GraphicType, GraphicData };
  coords.ReferencedSOPSequence = graphicItem.ContentSequence?.ReferencedSOPSequence;
  coords.ReferencedFrameOfReferenceSequence =
    graphicItem.ReferencedFrameOfReferenceUID ||
    graphicItem.ContentSequence?.ReferencedFrameOfReferenceSequence;
  return coords;
};

/**
 * Retrieves the label and value from the provided ConceptNameCodeSequence and MeasuredValueSequence.
 * @param {any} conceptNameCodeSequence - The ConceptNameCodeSequence object.
 * @param {any} measuredValueSequence - The MeasuredValueSequence object.
 * @returns {Object} An object containing the label and value.
 *                    The label represents the CodeMeaning from the ConceptNameCodeSequence.
 *                    The value represents the formatted NumericValue and CodeValue from the MeasuredValueSequence.
 *                    Example: { label: 'Long Axis', value: '31.00 mm' }
 */
function _getLabelFromMeasuredValueSequence(ConceptNameCodeSequence, MeasuredValueSequence) {
  const { CodeMeaning } = ConceptNameCodeSequence;
  const { NumericValue, MeasurementUnitsCodeSequence } = MeasuredValueSequence;
  const { CodeValue } = MeasurementUnitsCodeSequence;
  // dcmjs 1.x gives a list: [] has no value, and an RGB statistic has three values.
  const formatedNumericValue = _getSequenceAsArray(NumericValue)
    .filter(value => value != null && value !== '')
    .map(value => Number(value).toFixed(2))
    .join(', ');
  return {
    label: CodeMeaning,
    value: `${formatedNumericValue} ${CodeValue}`,
  }; // E.g. Long Axis: 31.0 mm
}

/**
 * Retrieves a list of referenced images from the Imaging Measurement Report Content Sequence.
 *
 * @param {any[]} imagingMeasurementReportContentSequence - The Imaging Measurement Report Content Sequence.
 * @returns {any[]} The list of referenced images.
 */
function _getReferencedImagesList(ImagingMeasurementReportContentSequence) {
  const ImageLibrary = _getSequenceAsArray(ImagingMeasurementReportContentSequence).find(
    item => item.ConceptNameCodeSequence.CodeValue === CodeNameCodeSequenceValues.ImageLibrary
  );

  if (!ImageLibrary) {
    return [];
  }

  const ImageLibraryGroup = _getSequenceAsArray(ImageLibrary.ContentSequence).find(
    item => item.ConceptNameCodeSequence.CodeValue === CodeNameCodeSequenceValues.ImageLibraryGroup
  );
  if (!ImageLibraryGroup) {
    return [];
  }

  const referencedImages = [];

  _getSequenceAsArray(ImageLibraryGroup.ContentSequence).forEach(item => {
    const { ReferencedSOPSequence } = item;
    if (!ReferencedSOPSequence) {
      return;
    }
    for (const ref of _getSequenceAsArray(ReferencedSOPSequence)) {
      if (ref.ReferencedSOPClassUID) {
        const { ReferencedSOPClassUID, ReferencedSOPInstanceUID } = ref;

        referencedImages.push({
          ReferencedSOPClassUID,
          ReferencedSOPInstanceUID,
        });
      }
    }
  });

  return referencedImages;
}

/**
 * Converts a DICOM sequence to an array.
 * If the sequence is null or undefined, an empty array is returned.
 * If the sequence is already an array, it is returned as is.
 * Otherwise, the sequence is wrapped in an array and returned.
 *
 * @param {any} sequence - The DICOM sequence to convert.
 * @returns {any[]} The converted array.
 */
function _getSequenceAsArray(sequence) {
  if (sequence == null) {
    return [];
  }
  return Array.isArray(sequence) ? sequence : [sequence];
}

function isScoordOr3d(group) {
  return group.ValueType === 'SCOORD' || group.ValueType === 'SCOORD3D';
}

function isTextPosition(group) {
  const concept = group.ConceptNameCodeSequence[0];
  return (
    concept &&
    concept.CodeValue === TEXT_ANNOTATION_POSITION.value &&
    concept.CodingSchemeDesignator === TEXT_ANNOTATION_POSITION.schemeDesignator
  );
}

export { _checkIfCanAddMeasurementsToDisplaySet, _processNonGeometricallyDefinedMeasurement };
export default getSopClassHandlerModule;
