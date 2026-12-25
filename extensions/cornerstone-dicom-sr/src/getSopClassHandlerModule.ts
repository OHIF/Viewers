import { utils, DisplaySetMessage, DisplaySetMessageList, Types as OhifTypes } from '@ohif/core';
import i18n from '@ohif/i18n';

import {
  SOPClassHandlerName,
  SOPClassHandlerId,
  SOPClassHandlerId3D,
  SOPClassHandlerName3D,
} from './id';
import { CodeNameCodeSequenceValues } from './enums';
import { codeOf } from './structuredReport/parseMeasurementReport';
import { getStructuredReportSession } from './structuredReport/sessions';

const { sopClassDictionary } = utils;

const sopClassUids = [
  sopClassDictionary.BasicTextSR,
  sopClassDictionary.EnhancedSR,
  sopClassDictionary.ComprehensiveSR,
  sopClassDictionary.Comprehensive3DSR,
  sopClassDictionary.XRayRadiationDoseSR,
];

type ExtendOptions = {
  servicesManager: AppTypes.ServicesManager;
  extensionManager: AppTypes.ExtensionManager;
  addedInstances?: OhifTypes.InstanceMetadata[];
};

type ReportRow = OhifTypes.DisplaySet & Record<string, any>;

/**
 * Adds the SR fields to a display set that the split rules made with the
 * `structuredReport` handler: one display set for each stored report, so the
 * display set holds exactly one SOP instance and never grows.
 *
 * A measurement report (TID 1500 with content) gets a `load` that puts its
 * findings, read-only, in a collection whose id is the display set id, a
 * `release` that unloads them when the row leaves the catalog, unless the
 * reader edits them, and a `resolveReferences` that names the display sets its
 * findings are on. Its `resolveOpen` names the loaded report that shows in its
 * place, if there is one.
 *
 * Each hook acts on the row it is called on: the catalog may hold this
 * display set again later, or another row in its place.
 */
export function extendStructuredReportDisplaySet(
  displaySet: ReportRow,
  { servicesManager, extensionManager, addedInstances }: ExtendOptions
): void {
  if (addedInstances?.length) {
    throw new Error(
      'A structured report display set holds one SOP instance; a new instance is a new display set.'
    );
  }
  const { instances } = displaySet;
  if (instances?.length !== 1) {
    throw new Error(
      `A structured report display set holds one SOP instance, not ${instances?.length ?? 0}.`
    );
  }
  const [instance] = instances as (OhifTypes.InstanceMetadata & Record<string, any>)[];
  const {
    StudyInstanceUID,
    SeriesInstanceUID,
    SOPInstanceUID,
    SeriesDescription,
    SeriesNumber,
    SOPClassUID,
    imageId: predecessorImageId,
  } = instance;

  // The date and time of the display set are those of the report it shows.
  const { SeriesDate, SeriesTime } = utils.getLatestInstanceDateTime(instance);
  const is3DSR = SOPClassUID === sopClassDictionary.Comprehensive3DSR;
  const isReport =
    codeOf(instance.ConceptNameCodeSequence)?.CodeValue ===
    CodeNameCodeSequenceValues.ImagingMeasurementReport;
  // A measurement report stored without its content cannot be read as one.
  const hasReportContent = !!instance.ContentSequence;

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
    referencedImages: [],
    measurements: [],
    isDerivedDisplaySet: true,
    isLoaded: false,
    isImagingMeasurementReport: isReport && hasReportContent,
    messages,
    sopClassUids,
    instance,
    predecessorImageId,
    label: SeriesDescription || `${i18n.t('Series')} ${SeriesNumber} - ${i18n.t('SR')}`,
  });

  const session = getStructuredReportSession(servicesManager, extensionManager);
  // Called on its own, a hook acts on this display set.
  const rowOf = (row: ReportRow | undefined): ReportRow => row ?? displaySet;
  displaySet.canEdit = function (this: ReportRow | undefined) {
    const row = rowOf(this);
    // Deleting the last finding is an edit too: the report stays editable.
    return (
      session.getUnlockedReport(row.displaySetInstanceUID) === row ||
      session.getFindings(row).some(finding => finding.isNative && finding.status === 'shown')
    );
  };
  displaySet.getInitialView = function (this: ReportRow | undefined, source) {
    const first = session
      .getFindings(rowOf(this))
      .find(
        finding =>
          finding.status === 'shown' &&
          finding.viewReference &&
          (!finding.displaySetInstanceUID ||
            finding.displaySetInstanceUID === source.displaySetInstanceUID)
      );
    return first ? { initialViewReference: first.viewReference } : undefined;
  };
  displaySet.resolveOpen = function (this: ReportRow | undefined) {
    return session.resolveOpen(rowOf(this));
  };
  displaySet.load = function (this: ReportRow | undefined, options) {
    return session.load(rowOf(this), options ?? {});
  };
  displaySet.release = function (this: ReportRow | undefined) {
    session.release(rowOf(this));
  };
  displaySet.resolveReferences = function (this: ReportRow | undefined) {
    return session.resolveReferences(rowOf(this));
  };
}

/**
 * The SR SOP class handlers. Both serve the `structuredReport` handler name of
 * the split rules; the first that the mode lists extends its display sets.
 */
function getSopClassHandlerModule(params: OhifTypes.Extensions.ExtensionParams) {
  const { servicesManager, extensionManager } = params;
  const extendDisplaySet = (displaySet, options: Partial<ExtendOptions> = {}) =>
    extendStructuredReportDisplaySet(displaySet, {
      servicesManager: options.servicesManager ?? servicesManager,
      extensionManager: options.extensionManager ?? extensionManager,
      addedInstances: options.addedInstances,
    });
  return [
    {
      name: SOPClassHandlerName,
      sopClassUids,
      handlerNames: ['structuredReport'],
      extendDisplaySet,
    },
    {
      name: SOPClassHandlerName3D,
      sopClassUids: [sopClassDictionary.Comprehensive3DSR],
      handlerNames: ['structuredReport'],
      extendDisplaySet,
    },
  ];
}

export default getSopClassHandlerModule;
