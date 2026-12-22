import { imagingMeasurementsOf, toList } from './structuredReport/parseMeasurementReport';
import OHIF, { derivedDisplaySets, utils } from '@ohif/core';
import i18n from '@ohif/i18n';
import { DiscardChanges } from '@ohif/ui-next';
import { annotation as csAnnotation, collections } from '@cornerstonejs/tools';

import generateReport from './utils/generateReport';
import { annotationsOfReport } from './structuredReport/reportEdits';
import { getStructuredReportSession } from './structuredReport/sessions';
import type { ContentItem, StructuredReportFinding } from './structuredReport/types';

const { log } = OHIF;

type Annotation = {
  annotationUID: string;
  metadata?: Record<string, any>;
  data?: Record<string, any>;
};

/** A display set of a structured report, with the fields of its SOP class handler. */
type ReportDisplaySet = AppTypes.DisplaySet & {
  isImagingMeasurementReport?: boolean;
  measurements?: StructuredReportFinding[];
  SOPInstanceUID?: string;
  predecessorImageId?: string;
};

/** What the store of `createStoreFunction` reports. */
type StoreReceipt =
  | {
      kind: 'stored';
      instance: { StudyInstanceUID: string; SeriesInstanceUID: string; SOPInstanceUID: string };
    }
  | { kind: 'download' | 'copyToClipboard' };

/** Measurements of the measurement service, with what the UI says about them. */
type MeasurementData = {
  uid: string;
  label?: string;
  finding?: unknown;
  findingSites?: unknown[];
}[];

type StoreFunction = (
  dicom: unknown,
  options: { measurementData?: unknown; dicomDict?: unknown }
) => Promise<StoreReceipt>;

function annotationsOfCollection(collectionId: string): Annotation[] {
  if (!collections.get(collectionId)) {
    throw new Error(`There is no collection ${collectionId} to write.`);
  }
  return annotationsOfReport(collectionId) as Annotation[];
}

/** The annotations of measurements of the measurement service, every one or none. */
function annotationsOfMeasurements(measurementData: MeasurementData): Annotation[] {
  const missing = measurementData.filter(
    measurement => !csAnnotation.state.getAnnotation(measurement.uid)
  );
  if (missing.length) {
    throw new Error(
      `These measurements are not in the annotation store: ${missing.map(m => m.uid).join(', ')}.`
    );
  }
  return measurementData.map(
    measurement => csAnnotation.state.getAnnotation(measurement.uid) as Annotation
  );
}

/** Use the configured observer or the authenticated person's name. An
 * account identifier, token or email address is not a DICOM person name. */
function observerName(user: unknown): string | undefined {
  const profile = (user as { profile?: Record<string, unknown> } | undefined)?.profile;
  const part = (value: unknown) =>
    typeof value === 'string' ? value.replace(/[=^\\\r\n]/g, ' ').trim() : '';
  const family = part(profile?.family_name);
  const given = part(profile?.given_name);
  if (family || given) {
    return [family, given, part(profile?.middle_name)].join('^').replace(/\^+$/, '');
  }
  return part(profile?.name) || undefined;
}

const commandsModule = (props: withAppTypes) => {
  const { servicesManager, extensionManager } = props;
  const { customizationService } = servicesManager.services;
  const session = getStructuredReportSession(servicesManager, extensionManager);

  /** A loaded measurement report, or an error that says why there is none. */
  async function requireLoadedReport(displaySetInstanceUID: string) {
    const { displaySetService } = servicesManager.services;
    const displaySet = displaySetService.getDisplaySetByUID(
      displaySetInstanceUID
    ) as ReportDisplaySet;
    if (!displaySet) {
      throw new Error(`There is no display set ${displaySetInstanceUID}.`);
    }
    if (!displaySet.isImagingMeasurementReport) {
      throw new Error(`The display set ${displaySetInstanceUID} is not a measurement report.`);
    }
    await displaySetService.load(displaySetInstanceUID);
    const collectionId = session.getCollectionId(displaySetInstanceUID);
    if (!collectionId) {
      throw new Error(`The report ${displaySetInstanceUID} has no findings loaded.`);
    }
    return { displaySet, collectionId };
  }

  /** The study and the series that a report's findings are on. */
  function referencedSeriesOf(displaySet) {
    const { displaySetService } = servicesManager.services;
    const ids = session.resolveReferences(displaySet) ?? [];
    const sources = ids.map(id => displaySetService.getDisplaySetByUID(id)).filter(Boolean);
    return {
      references: ids,
      StudyInstanceUID: sources[0]?.StudyInstanceUID ?? displaySet.StudyInstanceUID,
      SeriesInstanceUIDs: [...new Set(sources.map(source => source.SeriesInstanceUID))],
    };
  }

  /** The report that a viewport opened, or the loaded one that it edits. */
  function reportOfViewport(viewportId: string) {
    const { viewportGridService, displaySetService } = servicesManager.services;
    const { opened, display } = viewportGridService.get(viewportId) ?? {};
    const displaySet = (
      opened
        ? displaySetService.getDisplaySetByUID(opened)
        : session.getUnlockedReport(display?.drawTo)
    ) as ReportDisplaySet;
    return displaySet?.isImagingMeasurementReport ? displaySet : undefined;
  }

  function confirmDelete(): Promise<boolean> {
    const { uiDialogService } = servicesManager.services;
    return new Promise(resolve => {
      uiDialogService.show({
        id: 'delete-structured-report',
        modal: true,
        title: i18n.t('MeasurementTable:Delete report?'),
        content: DiscardChanges,
        contentProps: {
          message: i18n.t('MeasurementTable:Unsaved changes to this report will be lost.'),
          onDecision: resolve,
        },
        shouldCloseOnEsc: true,
        onClose: dialogId => {
          uiDialogService.hide(dialogId);
          resolve(false);
        },
      });
    });
  }

  // Multiple findings can share a slice. Keep the last choice only for the
  // lifetime of this report, and reconcile it with the live view on each step.
  const navigationIndex = new WeakMap<ReportDisplaySet, Map<string, number>>();

  const actions = {
    /**
     * Writes a structured report and stores it. The annotations are a whole
     * collection (`collectionId`), hidden measurements included, and the
     * measurements of `measurementData`, whose label, finding and finding
     * sites win over the stored ones.
     *
     * @param dataSource The data source name ('download', 'copyToClipboard', or a named data source).
     * @param options Naturalized DICOM JSON headers to merge into the displaySet.
     * @return The receipt of the store: `{ kind: 'stored', instance }` for a
     *   stored instance, `{ kind: 'download' | 'copyToClipboard' }` for a
     *   local export.
     */
    storeMeasurements: async ({
      measurementData = [],
      collectionId,
      sourceInstance,
      dataSource,
      options = {},
    }: {
      measurementData?: MeasurementData;
      collectionId?: string;
      sourceInstance?: ContentItem;
      dataSource: string;
      options?: Record<string, any>;
    }) => {
      log.info('[DICOMSR] storeMeasurements');

      const storeFn = props.commandsManager.runCommand('createStoreFunction', {
        dataSource,
        defaultFileName: 'dicom-sr.dcm',
      }) as StoreFunction | null;

      if (!storeFn) {
        log.error('[DICOMSR] No valid store for dataSource:', dataSource);
        throw new Error('No valid destination for the measurement report');
      }

      try {
        // A measurement can also name one of the collection, to give it a label or codes.
        const annotations = [
          ...new Set([
            ...(collectionId ? annotationsOfCollection(collectionId) : []),
            ...annotationsOfMeasurements(measurementData),
          ]),
        ];
        // dcmjs stamps the series date/time of the series it derives in UTC,
        // which is the wrong wall clock reading anywhere else and, around
        // midnight, the wrong day - DICOM DA and TM are displayed as they are
        // stored.  So the series being created here is given the current
        // date/time in its own zone instead.  A report added to an existing
        // series takes that series' date and time, which the adapter copies
        // from the predecessor instance.
        const { date, time } = utils.getCurrentDicomDateTime();
        const personName =
          options.PersonName ??
          observerName(servicesManager.services.userAuthenticationService?.getUser());
        const naturalizedReport = generateReport(
          annotations,
          {
            ...(options.predecessorImageId ? {} : { SeriesDate: date, SeriesTime: time }),
            ...options,
            ...(personName ? { PersonName: personName } : {}),
          },
          measurementData,
          sourceInstance
        );

        // A report saved into an existing series inherits that series' date and
        // time, and its instance number is derived from the one predecessor
        // instance, which is not necessarily the highest in the series.  Stamp
        // both so this report is identifiable as the most recent instance.
        utils.updateNewInstanceMetadata(naturalizedReport);

        // Optional report context changes the order of the root containers.
        const measurements = imagingMeasurementsOf(toList(naturalizedReport.ContentSequence));
        if (!toList(measurements?.ContentSequence).length) {
          throw new Error('Invalid report, no imaging measurements');
        }
        if (!naturalizedReport.SOPClassUID) {
          throw new Error('No sop class uid');
        }

        const onBeforeDicomStore = customizationService.getCustomization('onBeforeDicomStore') as
          | ((props: { dicomDict; measurementData; naturalizedReport }) => unknown)
          | undefined;
        let dicomDict;
        if (typeof onBeforeDicomStore === 'function') {
          dicomDict = onBeforeDicomStore({
            dicomDict,
            measurementData: collectionId ? annotations : measurementData,
            naturalizedReport,
          });
        }

        return await storeFn(naturalizedReport, {
          measurementData: collectionId ? annotations : measurementData,
          dicomDict,
        });
      } catch (error) {
        console.warn(error);
        log.error(`[DICOMSR] Error while saving the measurements: ${error.message}`);
        throw new Error(error.message || 'Error while saving the measurements.');
      }
    },

    /**
     * Opens a measurement report in a viewport, on the display set of one of
     * its findings, at that finding. Without a finding that shows, the grid
     * chooses the source of the report.
     */
    openStructuredReport: async ({
      viewportId,
      displaySetInstanceUID,
      findingIndex,
    }: {
      viewportId: string;
      displaySetInstanceUID: string;
      findingIndex?: number;
    }) => {
      const { viewportGridService, displaySetService } = servicesManager.services;
      if (findingIndex === undefined) {
        return viewportGridService.open(viewportId, displaySetInstanceUID);
      }
      const displaySet = displaySetService.getDisplaySetByUID(
        displaySetInstanceUID
      ) as ReportDisplaySet;
      const findings = displaySet ? session.getFindings(displaySet) : [];
      const finding = findings.find(item => item.index === findingIndex);
      if (finding?.status === 'shown' && finding.displaySetInstanceUID) {
        return viewportGridService.open(viewportId, displaySetInstanceUID, {
          source: finding.displaySetInstanceUID,
          view: finding.viewReference ? { initialViewReference: finding.viewReference } : undefined,
        });
      }
      // The grid owns cancellation while the loader resolves findings.
      const result = await viewportGridService.open(viewportId, displaySetInstanceUID);
      if (result.status === 'opened' && !finding) {
        await actions.navigateStructuredReportFinding({
          viewportId,
          displaySetInstanceUID,
          findingIndex,
        });
      }
      return result;
    },

    /**
     * Shows the next (`direction` 1) or previous (-1) finding of the report
     * that a viewport opened or edits, or the finding `findingIndex`. A finding
     * on another display set opens the report on that display set.
     *
     * @returns the index of the finding shown, or undefined when none shows.
     */
    navigateStructuredReportFinding: async ({
      viewportId,
      displaySetInstanceUID,
      direction,
      findingIndex,
    }: {
      viewportId: string;
      displaySetInstanceUID?: string;
      direction?: 1 | -1;
      findingIndex?: number;
    }) => {
      const { viewportGridService, displaySetService, cornerstoneViewportService } =
        servicesManager.services;
      const displaySet = displaySetInstanceUID
        ? (displaySetService.getDisplaySetByUID(displaySetInstanceUID) as ReportDisplaySet)
        : reportOfViewport(viewportId);
      if (!displaySet) {
        return undefined;
      }
      const shown = session
        .getFindings(displaySet)
        .filter(finding => finding.status === 'shown' && finding.viewReference);
      if (!shown.length) {
        return undefined;
      }
      const source = viewportGridService.get(viewportId)?.source;
      const viewport = cornerstoneViewportService?.getCornerstoneViewport(viewportId);
      const positions = navigationIndex.get(displaySet) ?? new Map<string, number>();
      const current = positions.get(viewportId);
      let next: number;
      if (findingIndex !== undefined) {
        next = shown.findIndex(finding => finding.index === findingIndex);
        if (next === -1) {
          return undefined;
        }
      } else {
        const step = direction ?? 1;
        const onView = (finding: StructuredReportFinding) =>
          (!finding.displaySetInstanceUID || finding.displaySetInstanceUID === source) &&
          viewport?.isReferenceViewable?.(finding.viewReference, { withNavigation: false });
        // A spatial point may lie between two slices. Cornerstone's display
        // knows which slice actually draws it, including the slice tolerance.
        const visible = new Set(
          servicesManager.services.measurementService
            .getViewportMeasurements(
              viewportId,
              row => row.collectionId === displaySet.displaySetInstanceUID
            )
            .filter(row => row.viewport.wouldDraw)
            .map(row => row.uid)
        );
        const selected = shown.findIndex(finding =>
          csAnnotation.selection.isAnnotationSelected(finding.annotationUID)
        );
        let position =
          selected >= 0 ? selected : shown.findIndex(finding => finding.index === current);
        const isHere = (item: StructuredReportFinding) =>
          visible.size ? visible.has(item.annotationUID) : onView(item);
        if (viewport?.isReferenceViewable && (position === -1 || !isHere(shown[position]))) {
          position = shown.findIndex(isHere);
        }
        next =
          position === -1
            ? step < 0
              ? shown.length - 1
              : 0
            : (position + step + shown.length) % shown.length;
      }
      const finding = shown[next];
      navigationIndex.set(displaySet, positions);
      const onSource = !finding.displaySetInstanceUID || finding.displaySetInstanceUID === source;
      if (onSource && viewport?.setViewReference) {
        viewport.setViewReference(finding.viewReference);
        viewport.render?.();
        if (finding.annotationUID) {
          csAnnotation.selection.setAnnotationSelected(finding.annotationUID, true);
        }
        positions.set(viewportId, finding.index);
        return finding.index;
      }
      const result = await viewportGridService.open(viewportId, displaySet.displaySetInstanceUID, {
        source: finding.displaySetInstanceUID,
        view: { initialViewReference: finding.viewReference },
      });
      if (result.status === 'opened') {
        if (finding.annotationUID) {
          csAnnotation.selection.setAnnotationSelected(finding.annotationUID, true);
        }
        positions.set(viewportId, finding.index);
        return finding.index;
      }
      return undefined;
    },

    /**
     * Loads a report for editing. Its findings, the same annotations, become
     * measurements of the viewer in every viewport that they fit, and new
     * drawings in this viewport join them. A viewport that does not show the
     * report opens it first. A report that is loaded, or a version that it was
     * saved as, keeps its edits.
     *
     * @param options.viewportId - the active viewport by default
     * @returns the collection of the findings, and the study and series that they are on
     */
    editStructuredReport: async ({
      displaySetInstanceUID,
      viewportId = servicesManager.services.viewportGridService.getActiveViewportId(),
    }: {
      displaySetInstanceUID: string;
      viewportId?: string;
    }) => {
      const { viewportGridService, displaySetService } = servicesManager.services;
      if (customizationService.getCustomization('panelMeasurement.disableEditing')) {
        throw new Error('Editing measurements is turned off.');
      }
      if (viewportGridService.isLocked(viewportId)) {
        throw new Error('This viewport is view-only.');
      }
      const requested = displaySetService.getDisplaySetByUID(displaySetInstanceUID);
      const reportId = requested ? session.resolveOpen(requested) : displaySetInstanceUID;
      const { collections: shown } = viewportGridService.get(viewportId)?.display ?? {};
      if ((shown?.[reportId] ?? 'hide') === 'hide') {
        const opened = await viewportGridService.open(viewportId, reportId);
        if (opened.status === 'rejected') {
          // The grid already told the reader why.
          return null;
        }
        if (opened.status !== 'opened') {
          throw new Error('Open the report on its source images before editing.');
        }
      }
      const { displaySet, collectionId } = await requireLoadedReport(reportId);
      if (displaySet.canEdit && !displaySet.canEdit()) {
        throw new Error('The report contains no editable findings.');
      }
      if (
        !viewportGridService.keepReview(viewportId, reportId, {
          access: 'edit',
          drawTo: collectionId,
        })
      ) {
        throw new Error('The viewport no longer shows this report.');
      }
      session.unlock(displaySet);
      const { StudyInstanceUID, SeriesInstanceUIDs } = referencedSeriesOf(displaySet);
      return { collectionId, StudyInstanceUID, SeriesInstanceUIDs };
    },

    /**
     * Stores a loaded report, with all its findings, as a new DICOM instance
     * that names its predecessor. Its changes are saved only once the archive
     * confirms the instance and the viewer holds it. A local export, a cancel or
     * a failure leaves them unsaved, and so do changes made in the meantime.
     *
     * @param options.measurementData - other measurements to store in the same report
     * @returns the receipt of the store, and the display set of a stored report
     */
    saveStructuredReport: async ({
      displaySetInstanceUID,
      measurementData,
      dataSource,
      options = {},
    }: {
      displaySetInstanceUID: string;
      measurementData?: MeasurementData;
      dataSource: string;
      options?: Record<string, any>;
    }) => {
      const confirm = session.beginSave(displaySetInstanceUID);
      const receipt = await actions.storeMeasurements({
        collectionId: displaySetInstanceUID,
        measurementData,
        sourceInstance: session.getUnlockedReport(displaySetInstanceUID).instance,
        dataSource,
        options: {
          predecessorImageId: session.getPredecessorImageId(displaySetInstanceUID),
          ...options,
        },
      });
      if (receipt?.kind !== 'stored') {
        return { receipt };
      }
      const stored = derivedDisplaySets.findInstanceDisplaySet(
        servicesManager.services.displaySetService,
        receipt.instance
      ) as ReportDisplaySet;
      if (!stored) {
        throw new Error(
          'The report was stored, but the viewer does not hold its instance: its changes stay unsaved.'
        );
      }
      confirm(stored);
      return { receipt, displaySetInstanceUID: stored.displaySetInstanceUID };
    },

    /**
     * Deletes a loaded report from the viewer, everywhere and without undo.
     * Asks first when it has unsaved changes. The archive keeps the report:
     * opening its row shows it as stored.
     *
     * @returns whether the report was deleted
     */
    deleteStructuredReport: async ({
      displaySetInstanceUID,
    }: {
      displaySetInstanceUID: string;
    }): Promise<boolean> => {
      const report = session.getUnlockedReport(displaySetInstanceUID);
      const confirmed =
        report && (!session.hasUnsavedChanges(displaySetInstanceUID) || (await confirmDelete()));
      // The report can be gone by the time the reader answers.
      if (!confirmed || session.getUnlockedReport(displaySetInstanceUID) !== report) {
        return false;
      }
      return session.delete(displaySetInstanceUID);
    },
  };

  const definitions = {
    storeMeasurements: actions.storeMeasurements,
    openStructuredReport: actions.openStructuredReport,
    navigateStructuredReportFinding: actions.navigateStructuredReportFinding,
    editStructuredReport: actions.editStructuredReport,
    saveStructuredReport: actions.saveStructuredReport,
    deleteStructuredReport: actions.deleteStructuredReport,
  };

  return {
    actions,
    definitions,
    defaultContext: 'CORNERSTONE_STRUCTURED_REPORT',
  };
};

export default commandsModule;
