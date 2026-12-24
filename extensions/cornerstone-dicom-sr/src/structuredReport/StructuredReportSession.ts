import { Enums, eventTarget } from '@cornerstonejs/core';
import { annotation as csAnnotation, collections, setReadOnly, unload } from '@cornerstonejs/tools';
import { Enums as CSExtensionEnums } from '@ohif/extension-cornerstone';

import { createFindingAnnotation } from './findingAnnotations';
import type { FindingAnnotationContext } from './findingAnnotations';
import { areTimePointsKnown, ImageIndex, imageIdsGetter, placeFinding } from './findingPlaces';
import type { FindingPlace } from './findingPlaces';
import { parseMeasurementReport } from './parseMeasurementReport';
import { derivedDisplaySets, getDisplaySetDataSource } from '@ohif/core';
import { annotationsOfReport, ReportEdits } from './reportEdits';
import { retrieveBulkData } from './retrieveBulkData';
import { changedParts, fingerprintOf, indexReport, storedFindingOf } from './storedFinding';
import type { StructuredReportFinding } from './types';

const { CORNERSTONE_3D_TOOLS_SOURCE_NAME, CORNERSTONE_3D_TOOLS_SOURCE_VERSION } = CSExtensionEnums;

/** How the read-only findings of a report are drawn: dashed, until Load unlocks them. */
export const REPORT_COLLECTION_STYLE = { lineDash: '4,4' };

type DisplaySet = AppTypes.DisplaySet & Record<string, any>;

type Annotation = Record<string, any>;

/** A report whose findings are in the annotation store. */
type LoadedReport = {
  /** The row that loaded the findings. A save takes the context of the report from it. */
  displaySet: DisplaySet;
  collectionId: string;
  /** Set once the findings are unlocked. */
  edits?: ReportEdits;
  /** The rows of the reports that the unlocked findings were saved as. */
  revisions?: DisplaySet[];
  /**
   * The findings that show on their image, but whose time point the headers of
   * their series do not tell yet: the image lists to ask again, by annotation.
   */
  untimed: Map<string, string[][]>;
};

/**
 * The structured reports of one viewer route. Loading a measurement report
 * puts its findings, read-only, in a collection of its own whose id is the
 * display set id. The row that loaded the findings owns them: they leave the
 * annotation store when that row leaves the catalog (its `release`) or the
 * route ends. A finding whose images are not loaded yet keeps a placeholder
 * until they arrive.
 *
 * `unlock` makes the findings measurements of the viewer: the same annotations,
 * in the same collection, which the reader edits and saves. They stay until
 * the reader deletes them or the route ends, whatever becomes of the row.
 *
 * It is the `structuredReportService`, so that the viewer asks it for unsaved
 * changes in every mode.
 *
 * @internal
 */
export class StructuredReportSession {
  /** The loaded reports by display set id, each with the row that loaded it. */
  private readonly reports = new Map<string, LoadedReport>();
  private subscriptions: { unsubscribe: () => void }[] = [];

  constructor(
    private readonly servicesManager: AppTypes.ServicesManager,
    private readonly extensionManager: AppTypes.ExtensionManager
  ) {}

  /**
   * Starts the route: places pending findings as their images arrive, in a
   * new display set or in one that grows.
   */
  public start(): void {
    this.end();
    const { displaySetService } = this.servicesManager.services;
    const { DISPLAY_SETS_ADDED, DISPLAY_SETS_REMOVED, DISPLAY_SET_UPDATED } =
      displaySetService.EVENTS;
    this.subscriptions = [
      displaySetService.subscribe(DISPLAY_SETS_ADDED, () => this.placePendingFindings()),
      // Removing a duplicate can make a previously ambiguous reference unique.
      displaySetService.subscribe(DISPLAY_SETS_REMOVED, () => this.placePendingFindings()),
      displaySetService.subscribe(DISPLAY_SET_UPDATED, ({ displaySetInstanceUID }) => {
        // A report that this session changed brings no new images.
        if (!this.reports.has(displaySetInstanceUID)) {
          this.placePendingFindings();
        }
      }),
    ];
  }

  /** Ends the route: unloads the findings of every report, with their edits. */
  public end(): void {
    this.subscriptions.forEach(subscription => subscription.unsubscribe());
    this.subscriptions = [];
    for (const { displaySet } of [...this.reports.values()]) {
      this.unloadReport(displaySet);
    }
  }

  /**
   * A report row left the catalog: it was removed or replaced, or the catalog
   * ended. Unloads the findings that this row loaded, and nothing else: a
   * late or repeated call leaves the findings of the row that holds the id
   * now. Unlocked findings stay, and another row of the same report takes
   * them over. A row that the catalog holds is not released.
   */
  public release(displaySet: DisplaySet): void {
    const holder = this.getCatalogRow(displaySet.displaySetInstanceUID);
    if (holder === displaySet) {
      return;
    }
    const report = this.reports.get(displaySet.displaySetInstanceUID);
    if (report?.edits && report.displaySet === displaySet) {
      if (isSameReport(holder, displaySet)) {
        handOver(report, holder);
      }
      return;
    }
    this.unloadReport(displaySet);
    // A copy of this row that took its id carries the findings this row
    // loaded. It starts unloaded, and loads its own.
    if (
      holder &&
      holder.release === displaySet.release &&
      holder.isImagingMeasurementReport &&
      !this.isLoaded(holder)
    ) {
      clearLoadedState(holder);
    }
  }

  /** The collection of a loaded report; undefined when it is not loaded. */
  public getCollectionId(displaySetId: string): string | undefined {
    const report = this.reports.get(displaySetId);
    return report && collections.get(report.collectionId) ? report.collectionId : undefined;
  }

  public isLoaded(displaySet: DisplaySet): boolean {
    const report = this.reports.get(displaySet.displaySetInstanceUID);
    return report?.displaySet === displaySet && !!collections.get(report.collectionId);
  }

  /**
   * Unlocks the findings of a loaded report. They are the same annotations as
   * before, drawn as the measurements of the viewer. The reader's edits,
   * deletions and new measurements in the collection belong to the report.
   */
  public unlock(displaySet: DisplaySet): void {
    if (!this.isLoaded(displaySet)) {
      throw new Error(`The report ${displaySet.displaySetInstanceUID} is not loaded.`);
    }
    const report = this.reports.get(displaySet.displaySetInstanceUID);
    if (report.edits) {
      return;
    }
    const { collectionId } = report;
    for (const { annotationUID } of csAnnotation.state.getAnnotations({ collectionId })) {
      setReadOnly({ annotationUID }, false);
    }
    collections.get(collectionId).display.resetStyle('lineDash');
    report.edits = new ReportEdits(collectionId, displaySet.predecessorImageId);
    report.revisions = [];
  }

  /** The row of a report that `unlock` made editable, by its collection. */
  public getUnlockedReport(collectionId: string): DisplaySet | undefined {
    return this.getUnlocked(collectionId)?.displaySet;
  }

  /** The stored report that the next save of an unlocked report revises. */
  public getPredecessorImageId(collectionId: string): string | undefined {
    return this.getUnlocked(collectionId)?.edits.predecessorImageId;
  }

  /** Whether the reader changed a report, or any report, since the archive stored it. */
  public hasUnsavedChanges(collectionId?: string): boolean {
    const ids = collectionId ? [collectionId] : [...this.reports.keys()];
    return ids.some(id => !!this.getUnlocked(id)?.edits.hasUnsavedChanges());
  }

  /**
   * Starts a save of an unlocked report. The function that it returns takes the
   * row of the stored report. See {@link ReportEdits.beginSave}.
   */
  public beginSave(collectionId: string): (stored: DisplaySet) => void {
    const report = this.getUnlocked(collectionId);
    if (!report) {
      throw new Error(`There is no loaded report ${collectionId} to save.`);
    }
    const confirm = report.edits.beginSave();
    return stored => {
      report.revisions.push(stored);
      confirm(stored.predecessorImageId);
    };
  }

  /**
   * The display set that shows when the reader opens a report. A loaded report
   * shows in place of the stored one that it came from, and of those that it was
   * saved as. When the reader has deleted all its findings it ends instead, and
   * the row opens as stored.
   */
  public resolveOpen(displaySet: DisplaySet): string {
    for (const { displaySet: loaded, collectionId, revisions } of this.reports.values()) {
      if (
        !this.getUnlocked(collectionId) ||
        ![loaded, ...revisions].some(row => isSameReport(row, displaySet))
      ) {
        continue;
      }
      if (annotationsOfReport(collectionId).length) {
        return collectionId;
      }
      this.delete(collectionId);
    }
    return displaySet.displaySetInstanceUID;
  }

  /**
   * Deletes an unlocked report from the viewer, with its edits and without
   * undo. The archive keeps the report: its row opens it again as stored.
   */
  public delete(collectionId: string): boolean {
    const report = this.getUnlocked(collectionId);
    if (!report) {
      return false;
    }
    // First, because a viewport that still names the collection loads it again.
    this.servicesManager.services.viewportGridService.forgetCollection(collectionId);
    this.unloadReport(report.displaySet);
    return true;
  }

  /** The findings of a loaded report that the reader did not delete. */
  public getFindings(displaySet: DisplaySet): StructuredReportFinding[] {
    const findings: StructuredReportFinding[] = displaySet.measurements ?? [];
    return this.getUnlockedReport(displaySet.displaySetInstanceUID)
      ? findings.filter(finding => csAnnotation.state.getAnnotation(finding.annotationUID))
      : findings;
  }

  /**
   * Loads a report: its bulk data, then its findings into its collection.
   * A report without measurements loads nothing, and neither does one that is
   * loaded: the reader may have edited it.
   */
  public async load(
    displaySet: DisplaySet,
    { signal, onProgress }: AppTypes.DisplaySetLoadOptions = {}
  ): Promise<void> {
    const { displaySetService } = this.servicesManager.services;
    derivedDisplaySets.requireCurrentDisplaySet(displaySetService, displaySet, signal);
    if (this.isLoaded(displaySet)) {
      displaySet.isLoaded = true;
      return;
    }
    const unlocked = this.getUnlocked(displaySet.displaySetInstanceUID);
    if (unlocked) {
      if (!isSameReport(displaySet, unlocked.displaySet)) {
        throw new Error(
          `The viewer still edits another report as ${displaySet.displaySetInstanceUID}.`
        );
      }
      handOver(unlocked, displaySet);
      return;
    }
    if (!displaySet.isImagingMeasurementReport) {
      displaySet.measurements = [];
      displaySet.referencedImages = [];
      displaySet.isLoaded = true;
      return;
    }

    await retrieveBulkData(
      displaySet.instance,
      getDisplaySetDataSource(displaySet, this.extensionManager),
      {
        signal,
        onProgress,
      }
    );
    derivedDisplaySets.requireCurrentDisplaySet(displaySetService, displaySet, signal);

    // A collection that someone else unloaded is made again.
    const previous = this.reports.get(displaySet.displaySetInstanceUID);
    if (previous) {
      this.unloadReport(previous.displaySet);
    }
    const { findings, referencedImages } = parseMeasurementReport(displaySet.instance);
    const index = this.createImageIndex(displaySet);
    const context = this.createAnnotationContext(displaySet);
    const collectionId = displaySet.displaySetInstanceUID;
    const places = findings.map(finding => placeFinding(finding, index));
    const built = findings.map((finding, i) =>
      createFindingAnnotation(finding, places[i], context)
    );
    const placed = this.addAnnotations(
      collectionId,
      built.map(item => item.annotation),
      built.map(item => item.finding),
      context
    );
    const lost = placed.filter(finding => !finding.annotationUID);
    if (lost.length) {
      // A report is saved from its collection: a finding without an annotation
      // would be left out of it, so the report does not load.
      if (collections.get(collectionId)) {
        unload({ collectionId });
      }
      throw new Error(
        `The structured report ${displaySet.displaySetInstanceUID} cannot keep these findings: ${lost
          .map(finding => `${finding.index} (${finding.reason})`)
          .join(', ')}.`
      );
    }
    const report: LoadedReport = { displaySet, collectionId, untimed: new Map() };
    this.reports.set(collectionId, report);
    placed.forEach((finding, i) => noteTimePoint(report, finding, places[i]));
    this.watchHeaders();
    collections.get(collectionId)?.display.setStyle(REPORT_COLLECTION_STYLE);

    displaySet.measurements = placed;
    displaySet.referencedImages = referencedImages;
    displaySet.isLoaded = true;
  }

  /**
   * The display sets a report's findings reference: those that show the image
   * of a finding, and those of the frame of reference of a 3D finding, among
   * the display sets the report can reference (never those of an unrelated
   * data source with the same UIDs). Read from the report itself, before it
   * is loaded. Undefined for a report without measurements.
   */
  public resolveReferences(displaySet: DisplaySet): string[] | undefined {
    if (!displaySet.isImagingMeasurementReport) {
      return undefined;
    }
    const findings: StructuredReportFinding[] = this.isLoaded(displaySet)
      ? displaySet.measurements
      : parseMeasurementReport(displaySet.instance).findings;
    const index = this.createImageIndex(displaySet);
    const ids: string[] = [];
    for (const finding of findings) {
      const place = placeFinding(finding, index, { requirePoints: false });
      for (const id of place.displaySetInstanceUIDs) {
        if (!ids.includes(id)) {
          ids.push(id);
        }
      }
    }
    return ids;
  }

  /**
   * Places the pending findings of each loaded report whose images arrived. In
   * an unlocked report, a finding keeps what the reader named it, and a deleted
   * one waits for an undo.
   */
  public placePendingFindings(): void {
    for (const report of this.reports.values()) {
      const { displaySet, collectionId, edits } = report;
      const findings: StructuredReportFinding[] = displaySet.measurements ?? [];
      if (!findings.some(finding => finding.status === 'pending')) {
        continue;
      }
      if (!collections.get(collectionId)) {
        continue;
      }
      const index = this.createImageIndex(displaySet);
      const context = this.createAnnotationContext(displaySet);
      let changed = false;
      const next = findings.map(finding => {
        const placeholder = csAnnotation.state.getAnnotation(finding.annotationUID) as Annotation;
        if (finding.status !== 'pending' || (edits && !placeholder)) {
          return finding;
        }
        const place = placeFinding(finding, index);
        // Keep the read-only placeholder and its reason in sync with the catalog.
        // An unrelated update should not replace the annotation.
        if (place.status === 'pending' && place.reason === finding.reason) {
          return finding;
        }
        const { annotation, finding: placed } = createFindingAnnotation(
          { ...finding, status: 'pending' },
          place,
          context
        );
        if (edits) {
          keepNames(placeholder, annotation);
        }
        const [added] = this.addAnnotations(collectionId, [annotation], [placed], context, !edits);
        if (!added.annotationUID) {
          // The placeholder stays: the finding is never without an annotation.
          console.warn('Structured report: a finding stays pending', added.reason);
          return finding;
        }
        if (placeholder) {
          edits?.replace(
            placeholder as never,
            csAnnotation.state.getAnnotation(added.annotationUID) as never
          );
          unload({ annotationUID: finding.annotationUID });
        }
        noteTimePoint(report, added, place);
        changed = true;
        return added;
      });
      if (changed) {
        displaySet.measurements = next;
        this.servicesManager.services.displaySetService.notifyDisplaySetUpdated(
          displaySet.displaySetInstanceUID,
          'metadata'
        );
      }
    }
    this.watchHeaders();
  }

  /** Listens to the files that arrive only while a loaded report needs their headers. */
  private watchHeaders(): void {
    const { IMAGE_LOADED } = Enums.Events;
    if ([...this.reports.values()].some(report => report.untimed.size)) {
      // A listener that is there already is not added twice.
      eventTarget.addEventListener(IMAGE_LOADED, this.placeUntimedFindings);
    } else {
      eventTarget.removeEventListener(IMAGE_LOADED, this.placeUntimedFindings);
    }
  }

  /**
   * A file can bring the last header that tells the time points of a series.
   * It runs for each image that loads, so it asks once for each list, and
   * Cornerstone goes on from the first header that was missing.
   */
  private readonly placeUntimedFindings = (): void => {
    const answers = new Map<string[], boolean>();
    const isKnown = (imageIds: string[]) => {
      if (!answers.has(imageIds)) {
        answers.set(imageIds, areTimePointsKnown(imageIds));
      }
      return answers.get(imageIds);
    };
    let isAnyTimed = false;
    let isAmbiguous = false;
    for (const report of this.reports.values()) {
      const timed = [...report.untimed]
        .filter(([, imageLists]) => imageLists.every(isKnown))
        .map(([annotationUID]) => annotationUID);
      if (!timed.length) {
        continue;
      }
      isAnyTimed = true;
      timed.forEach(annotationUID => report.untimed.delete(annotationUID));
      isAmbiguous = this.addTimePoints(report, new Set(timed)) || isAmbiguous;
    }
    if (isAmbiguous) {
      this.placePendingFindings();
    }
    if (isAnyTimed) {
      this.watchHeaders();
    }
  };

  /**
   * Gives findings of a report their time point, now that the headers tell it.
   * One that the reader deleted, or whose annotation is not of this report and
   * image any more, stays as it is. When the display sets that hold the image
   * turn out to disagree, the finding is pending with that reason, as if the
   * headers had been there from the start; in an unlocked report the reader's
   * annotation stays, and the finding says why it has no time point.
   *
   * @returns whether a finding is pending now
   */
  private addTimePoints(report: LoadedReport, timed: Set<string>): boolean {
    const { displaySet, collectionId, edits } = report;
    const index = this.createImageIndex(displaySet);
    let isAmbiguous = false;
    let changed = false;
    const findings: StructuredReportFinding[] = displaySet.measurements ?? [];
    const next = findings.map(finding => {
      const annotation = timed.has(finding.annotationUID)
        ? csAnnotation.state.getAnnotation(finding.annotationUID)
        : undefined;
      if (
        annotation?.collectionId !== collectionId ||
        annotation.metadata.referencedImageId !== finding.imageId
      ) {
        return finding;
      }
      const place = placeFinding(finding, index);
      if (place.status !== 'shown') {
        changed = true;
        isAmbiguous ||= !edits;
        return edits
          ? { ...finding, reason: place.reason }
          : { ...finding, status: 'pending' as const, reason: undefined };
      }
      // Another display set with the image can have arrived, without its headers.
      noteTimePoint(report, finding, place);
      const { dimensionGroupNumber } = place;
      if (dimensionGroupNumber === undefined) {
        return finding;
      }
      changed = true;
      annotation.metadata.dimensionGroupNumber = dimensionGroupNumber;
      return {
        ...finding,
        dimensionGroupNumber,
        viewReference: { ...finding.viewReference, dimensionGroupNumber },
      };
    });
    if (changed) {
      displaySet.measurements = next;
      this.servicesManager.services.displaySetService.notifyDisplaySetUpdated(
        displaySet.displaySetInstanceUID,
        'metadata'
      );
    }
    return isAmbiguous;
  }

  /** Unloads the findings that a row loaded, and the row reads as not loaded. */
  private unloadReport(displaySet: DisplaySet): void {
    const displaySetId = displaySet.displaySetInstanceUID;
    const report = this.reports.get(displaySetId);
    clearLoadedState(displaySet);
    if (report?.displaySet !== displaySet) {
      return;
    }
    this.reports.delete(displaySetId);
    this.watchHeaders();
    if (collections.get(report.collectionId)) {
      try {
        unload({ collectionId: report.collectionId });
      } catch (error) {
        console.warn(`Structured report: could not unload ${report.collectionId}`, error);
      }
    }
  }

  /** An unlocked report whose collection is in the store. */
  private getUnlocked(collectionId: string): LoadedReport | undefined {
    const report = this.reports.get(collectionId);
    return report?.edits && collections.get(collectionId) ? report : undefined;
  }

  /** The row that the catalog holds under an id, if any. */
  private getCatalogRow(displaySetId: string): DisplaySet | undefined {
    const { displaySetService } = this.servicesManager.services;
    return typeof displaySetId === 'string'
      ? displaySetService?.getDisplaySetByUID?.(displaySetId)
      : undefined;
  }

  /**
   * Adds the annotations of findings to the report's collection.
   * The store takes a batch whole or not at all; when it refuses one, each is
   * added alone, and one it refuses still keeps its finding as a placeholder.
   * A finding returned without an annotation UID has no annotation at all.
   */
  private addAnnotations(
    collectionId: string,
    annotations: Annotation[],
    findings: StructuredReportFinding[],
    context: FindingAnnotationContext,
    readOnly = true
  ): StructuredReportFinding[] {
    const options = { collectionId, readOnly };
    try {
      const added = csAnnotation.state.addAnnotations(annotations as never, options);
      if (added.length === annotations.length) {
        return findings;
      }
      if (added.length) {
        added.forEach(annotationUID => unload({ annotationUID }));
      }
    } catch (error) {
      console.warn('Structured report: the findings were refused together; adding each', error);
    }
    return findings.map((finding, i) => {
      try {
        if (csAnnotation.state.addAnnotations([annotations[i]] as never, options).length === 1) {
          return finding;
        }
        throw new Error('The annotation store refused the finding.');
      } catch (error) {
        const reason = `The finding could not be shown: ${(error as Error)?.message ?? error}`;
        try {
          const { annotation, finding: kept } = createFindingAnnotation(
            finding,
            { status: 'unrenderable', reason, displaySetInstanceUIDs: [] },
            context
          );
          const added = csAnnotation.state.addAnnotations([annotation] as never, options);
          return added.length === 1 ? kept : { ...kept, annotationUID: undefined, reason };
        } catch (placeholderError) {
          return {
            ...finding,
            status: 'unrenderable',
            annotationUID: undefined,
            reason: `${reason}; ${(placeholderError as Error)?.message ?? placeholderError}`,
          };
        }
      }
    });
  }

  /** The images that a report can reference: see `canReferenceDisplaySet`. */
  private createImageIndex(displaySet: DisplaySet): ImageIndex {
    const { displaySetService } = this.servicesManager.services;
    return new ImageIndex(
      displaySet,
      displaySetService.getActiveDisplaySets(),
      imageIdsGetter(this.extensionManager)
    );
  }

  private createAnnotationContext(displaySet: DisplaySet): FindingAnnotationContext {
    const { measurementService, customizationService } = this.servicesManager.services;
    const mappings = measurementService?.getSourceMappings?.(
      CORNERSTONE_3D_TOOLS_SOURCE_NAME,
      CORNERSTONE_3D_TOOLS_SOURCE_VERSION
    );
    return {
      srInstance: displaySet.instance,
      reportIndex: indexReport(displaySet.instance),
      predecessorImageId: displaySet.predecessorImageId,
      editableToolNames: Array.isArray(mappings)
        ? new Set(mappings.map(mapping => mapping.annotationType))
        : undefined,
      codingValues: customizationService.getCustomization('codingValues') as Record<
        string,
        unknown
      >,
      onBeforeSRImport: functionCustomization(customizationService, 'onBeforeSRImport'),
      onBeforeSRAddMeasurement: functionCustomization(
        customizationService,
        'onBeforeSRAddMeasurement'
      ),
      displaySet,
    };
  }
}

/** Notes a finding that shows, and whose time point the headers do not tell yet. */
function noteTimePoint(
  { untimed }: LoadedReport,
  { annotationUID, status }: StructuredReportFinding,
  place: FindingPlace
): void {
  if (place.status === 'shown' && place.unindexedImageIds && status === 'shown' && annotationUID) {
    untimed.set(annotationUID, place.unindexedImageIds);
  }
}

/** Whether two rows show the same stored instance of the same archive. */
function isSameReport(a: DisplaySet | undefined, b: DisplaySet): boolean {
  return (
    !!a &&
    ['dataSourceName', 'StudyInstanceUID', 'SeriesInstanceUID', 'SOPInstanceUID'].every(
      key => a[key] === b[key]
    )
  );
}

/** Gives the unlocked findings of a report to another row that shows the report. */
function handOver(report: LoadedReport, displaySet: DisplaySet): void {
  const { measurements, referencedImages } = report.displaySet;
  Object.assign(displaySet, { measurements, referencedImages, isLoaded: true });
  report.displaySet = displaySet;
}

/** Gives an annotation the label and codes that the reader gave its placeholder. */
function keepNames(placeholder: Annotation, annotation: Annotation): void {
  const { fingerprint } = storedFindingOf(placeholder);
  const changed = changedParts(fingerprint, fingerprintOf(placeholder));
  for (const part of ['label', 'finding', 'findingSites'] as const) {
    if (changed.has(part)) {
      annotation.data[part] = placeholder.data[part];
    }
  }
}

/** A report row as before it loaded: no findings, not loaded. */
function clearLoadedState(displaySet: DisplaySet): void {
  displaySet.isLoaded = false;
  displaySet.measurements = [];
  displaySet.referencedImages = [];
}

/** A customization that is a function: the function itself, or the `value` of its entry. */
function functionCustomization(customizationService, id: string) {
  const customization = customizationService.getCustomization(id) as
    | ((...args: unknown[]) => unknown)
    | { value?: unknown }
    | undefined;
  if (typeof customization === 'function') {
    return customization as never;
  }
  const value = (customization as { value?: unknown } | undefined)?.value;
  return typeof value === 'function' ? (value as never) : undefined;
}
