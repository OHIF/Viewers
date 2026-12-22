import { imagingMeasurementsOf, toList } from './structuredReport/parseMeasurementReport';
import OHIF, { derivedDisplaySets, utils } from '@ohif/core';
import { annotation as csAnnotation, collections } from '@cornerstonejs/tools';

import generateReport from './utils/generateReport';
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

type StoreFunction = (
  dicom: unknown,
  options: { measurementData?: unknown; dicomDict?: unknown }
) => Promise<StoreReceipt>;

/** The annotations of a collection that a report writes: its measurements, hidden ones too. */
function annotationsOfCollection(collectionId: string): Annotation[] {
  if (!collections.get(collectionId)) {
    throw new Error(`There is no collection ${collectionId} to write.`);
  }
  return csAnnotation.state
    .getAnnotations({ collectionId })
    .filter(
      record => !record.data?.segmentation && !record.metadata?.segmentationId
    ) as Annotation[];
}

/** The annotations of measurements of the measurement service, every one or none. */
function annotationsOfMeasurements(measurementData: { uid: string }[]): Annotation[] {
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

  /** The report that a pane opened, or undefined. */
  function reportOfViewport(viewportId: string) {
    const { viewportGridService, displaySetService } = servicesManager.services;
    const opened = viewportGridService.getAssignment(viewportId)?.opened;
    const displaySet = opened
      ? (displaySetService.getDisplaySetByUID(opened) as ReportDisplaySet)
      : undefined;
    return displaySet?.isImagingMeasurementReport ? displaySet : undefined;
  }

  // Multiple findings can share a slice. Keep the last choice only for the
  // lifetime of this report, and reconcile it with the live view on each step.
  const navigationIndex = new WeakMap<ReportDisplaySet, Map<string, number>>();

  const actions = {
    /**
     * Writes a structured report and stores it. The annotations are a whole
     * collection (`collectionId`), hidden measurements included, or the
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
      measurementData,
      collectionId,
      sourceInstance,
      dataSource,
      options = {},
    }: {
      measurementData?: {
        uid: string;
        label?: string;
        finding?: unknown;
        findingSites?: unknown[];
      }[];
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
        const annotations = collectionId
          ? annotationsOfCollection(collectionId)
          : annotationsOfMeasurements(measurementData ?? []);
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
          collectionId ? [] : measurementData,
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
            measurementData: measurementData ?? annotations,
            naturalizedReport,
          });
        }

        return await storeFn(naturalizedReport, {
          measurementData: measurementData ?? annotations,
          dicomDict,
        });
      } catch (error) {
        console.warn(error);
        log.error(`[DICOMSR] Error while saving the measurements: ${error.message}`);
        throw new Error(error.message || 'Error while saving the measurements.');
      }
    },

    /**
     * Opens a measurement report in a pane, on the display set of one of its
     * findings, at that finding. Without a finding that shows, the grid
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
      const findings: StructuredReportFinding[] = displaySet?.measurements ?? [];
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
     * that a pane opened, or the finding `findingIndex`. A finding on another
     * display set opens the report on that display set.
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
      const findings: StructuredReportFinding[] = displaySet.measurements ?? [];
      const shown = findings.filter(finding => finding.status === 'shown' && finding.viewReference);
      if (!shown.length) {
        return undefined;
      }
      const source = viewportGridService.getAssignment(viewportId)?.source;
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
     * Makes an editable copy of a report's findings, under new UIDs, and lets
     * a pane edit it: the copy is drawn and edited there (`editing: true`),
     * the report stays available for read-only review. A pane that did not open the
     * report opens it first. The copy that was made from the report, or saved
     * as it, is used again with its later edits.
     *
     * @returns the working copy, and the study and series of the findings.
     */
    editStructuredReport: async ({
      displaySetInstanceUID,
      viewportId,
    }: {
      displaySetInstanceUID: string;
      viewportId?: string;
    }) => {
      const { segmentationService, viewportGridService } = servicesManager.services;
      if (customizationService.getCustomization('panelMeasurement.disableEditing')) {
        throw new Error('Editing measurements is turned off.');
      }
      if (viewportId && viewportGridService.isLocked(viewportId)) {
        throw new Error('This viewport is view-only.');
      }
      if (
        viewportId &&
        viewportGridService.getAssignment(viewportId)?.opened !== displaySetInstanceUID
      ) {
        const opened = await actions.openStructuredReport({ viewportId, displaySetInstanceUID });
        if (opened.status !== 'opened') {
          throw new Error('Open the report on its source images before editing.');
        }
      }
      const { displaySet, collectionId } = await requireLoadedReport(displaySetInstanceUID);
      if (
        viewportId &&
        viewportGridService.getAssignment(viewportId)?.opened !== displaySetInstanceUID
      ) {
        throw new Error('The pane no longer shows this report.');
      }
      if (displaySet.canEdit && !displaySet.canEdit()) {
        throw new Error('The report contains no editable findings.');
      }
      // Deleting the last finding is an edit. Resume the same copy until
      // the user explicitly discards it. A copy of another report that held
      // this id before stays that report's.
      const copy =
        segmentationService
          .getWorkingCopies({ kind: 'annotation' })
          .filter(({ id }) => segmentationService.isWorkingCopyOf(id, displaySet))
          .at(-1) ??
        segmentationService.createAnnotationWorkingCopy({
          sourceCollectionId: collectionId,
          provenance: {
            displaySetInstanceUID,
            dataSourceName: displaySet.dataSourceName,
            StudyInstanceUID: displaySet.StudyInstanceUID,
            SeriesInstanceUID: displaySet.SeriesInstanceUID,
            SOPInstanceUID: displaySet.SOPInstanceUID,
          },
        });

      const { references, StudyInstanceUID, SeriesInstanceUIDs } = referencedSeriesOf(displaySet);
      const shares = viewportGridService.getCollectionShares();
      const sourcesOf = (id: string) =>
        shares.find(share => share.collectionId === id)?.sourceDisplaySetIds;
      viewportGridService.shareCollection({
        collectionId: copy.collectionId,
        replaces: collectionId,
        isCopyOf: stored => segmentationService.isWorkingCopyOf(copy.id, stored),
        displaySetId: displaySetInstanceUID,
        // A resumed copy can have findings that this version was saved without.
        sourceDisplaySetIds: [
          ...(sourcesOf(collectionId) ?? references),
          ...(sourcesOf(copy.collectionId) ?? []),
        ],
        access: 'edit',
      });

      const assignment = viewportId ? viewportGridService.getAssignment(viewportId) : undefined;
      if (assignment) {
        const planes = viewportGridService.getReviewViewportIds(viewportId);
        const viewOnly = planes.filter(id => viewportGridService.isLocked(id));
        const editable = planes.filter(id => !viewOnly.includes(id));
        const changes = editable.map(id => {
          const { display } = viewportGridService.getAssignment(id);
          const target = segmentationService.getWorkingCopyDisplay(copy.id, {
            ...display?.collections,
            [collectionId]: 'hide',
          });
          return { viewportId: id, display: { ...display, ...target, editing: true } };
        });
        viewportGridService.setDisplays(changes);
        // The review ends in its view-only planes too. The share shows the copy there.
        for (const id of viewOnly) {
          viewportGridService.setCollectionAccess(id, collectionId, 'hide');
        }
      }

      return {
        workingCopyId: copy.id,
        collectionId: copy.collectionId,
        StudyInstanceUID,
        SeriesInstanceUIDs,
      };
    },

    /**
     * Stores the complete collection of a working copy as a new report. The
     * copy is marked saved only for a stored instance that the viewer then
     * holds; a local export, a cancel or a failure leaves it unsaved. The
     * report the copy was made from gives the context of the new one: the
     * catalog must hold that report, under its own id or another one.
     *
     * @returns the receipt of the store, and the display set of a stored report.
     */
    saveStructuredReportCopy: async ({
      workingCopyId,
      dataSource,
      options = {},
    }: {
      workingCopyId: string;
      dataSource: string;
      options?: Record<string, any>;
    }) => {
      const { segmentationService, displaySetService } = servicesManager.services;
      const copy = segmentationService.getWorkingCopy(workingCopyId);
      if (!copy || copy.kind !== 'annotation') {
        throw new Error(`There is no annotation working copy ${workingCopyId}.`);
      }
      const report = derivedDisplaySets.findInstanceDisplaySet(
        displaySetService,
        copy.provenance
      ) as ReportDisplaySet;
      if (!report?.isImagingMeasurementReport || !report.instance) {
        throw new Error(
          'Reload the original report before saving this copy. Its context is unavailable.'
        );
      }
      const predecessorImageId =
        'predecessorImageId' in options
          ? options.predecessorImageId
          : predecessorOfCopy(copy, report, displaySetService);
      const confirm = segmentationService.beginWorkingCopySave(copy.id);
      const receipt = await actions.storeMeasurements({
        collectionId: copy.collectionId,
        sourceInstance: report.instance,
        dataSource,
        options: { ...options, predecessorImageId },
      });
      if (receipt?.kind !== 'stored') {
        return { receipt };
      }
      const { SOPInstanceUID, SeriesInstanceUID, StudyInstanceUID } = receipt.instance;
      const stored = derivedDisplaySets.findInstanceDisplaySet(displaySetService, receipt.instance);
      if (!stored) {
        throw new Error(
          'The report was stored, but the viewer does not hold its instance: the copy stays unsaved.'
        );
      }
      // The copy and this report are the same findings: a pane shows one of them.
      confirm({
        dataSourceName: stored.dataSourceName,
        SOPInstanceUID,
        SeriesInstanceUID,
        StudyInstanceUID,
        predecessorImageId: stored.predecessorImageId,
      });
      return { receipt, displaySetInstanceUID: stored.displaySetInstanceUID };
    },
  };

  const definitions = {
    storeMeasurements: actions.storeMeasurements,
    openStructuredReport: actions.openStructuredReport,
    navigateStructuredReportFinding: actions.navigateStructuredReportFinding,
    editStructuredReport: actions.editStructuredReport,
    saveStructuredReportCopy: actions.saveStructuredReportCopy,
  };

  return {
    actions,
    definitions,
    defaultContext: 'CORNERSTONE_STRUCTURED_REPORT',
  };
};

/**
 * The instance that a copy is saved after: the report it last stored, else
 * the report it was copied from, so a saved copy is a revision in its series.
 */
function predecessorOfCopy(copy, report: ReportDisplaySet, displaySetService): string | undefined {
  const saved = copy.saved;
  if (saved?.SOPInstanceUID) {
    const stored = derivedDisplaySets.findInstanceDisplaySet(displaySetService, saved);
    if (stored?.predecessorImageId) {
      return stored.predecessorImageId;
    }
  }
  return report.predecessorImageId;
}

export default commandsModule;
