import { annotation as csAnnotation, collections, unload } from '@cornerstonejs/tools';
import { Enums as CSExtensionEnums } from '@ohif/extension-cornerstone';

import { createFindingAnnotation } from './findingAnnotations';
import type { FindingAnnotationContext } from './findingAnnotations';
import { ImageIndex, imageIdsGetter, placeFinding } from './findingPlaces';
import { parseMeasurementReport } from './parseMeasurementReport';
import { derivedDisplaySets, getDisplaySetDataSource } from '@ohif/core';
import { retrieveBulkData } from './retrieveBulkData';
import { indexReport } from './storedFinding';
import type { StructuredReportFinding } from './types';

const { CORNERSTONE_3D_TOOLS_SOURCE_NAME, CORNERSTONE_3D_TOOLS_SOURCE_VERSION } = CSExtensionEnums;

/** How the read-only findings of a report are drawn: dashed, as a report. */
export const REPORT_COLLECTION_STYLE = { lineDash: '4,4' };

type DisplaySet = AppTypes.DisplaySet & Record<string, any>;

type Annotation = Record<string, any>;

/** A report whose findings are in the annotation store. */
type LoadedReport = {
  displaySet: DisplaySet;
  collectionId: string;
};

/**
 * The structured reports of one viewer route. Loading a measurement report
 * puts its findings, read-only, in a collection of its own whose id is the
 * display set id. The row that loaded the findings owns them: they leave the
 * annotation store when that row leaves the catalog (its `release`) or the
 * route ends. A finding whose images are not loaded yet keeps a placeholder
 * until they arrive.
 */
export class StructuredReportSession {
  /** The loaded reports by display set id, each with the row that loaded it. */
  private readonly reports = new Map<string, LoadedReport>();
  /** By working copy, the stored reports that it was made from or saved as. */
  private readonly copies = new Map<string, Set<string>>();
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

  /** Ends the route: unloads the findings of every report it loaded. */
  public end(): void {
    this.subscriptions.forEach(subscription => subscription.unsubscribe());
    this.subscriptions = [];
    this.copies.clear();
    for (const { displaySet } of [...this.reports.values()]) {
      this.unloadReport(displaySet);
    }
  }

  /**
   * A report row left the catalog: it was removed or replaced, or the catalog
   * ended. Unloads the findings that this row loaded, and nothing else: a
   * late or repeated call leaves the findings of the row that holds the id
   * now, and the working copies of the report keep their own collections. A
   * row that the catalog holds is not released.
   */
  public release(displaySet: DisplaySet): void {
    const holder = this.getCatalogRow(displaySet.displaySetInstanceUID);
    if (holder === displaySet) {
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

  /** Records that a working copy was made from a stored report, or saved as it. */
  public linkCopy(workingCopyId: string, displaySet: AppTypes.DisplaySet): void {
    const stored = this.copies.get(workingCopyId) ?? new Set<string>();
    this.copies.set(workingCopyId, stored.add(instanceKey(displaySet)));
  }

  /**
   * Whether a working copy was made from this stored report, or saved as it.
   * The report is its exact DICOM instance in its archive: another report under
   * the same display set id, or a copy of the instance elsewhere, is not one.
   */
  public isCopyOf(workingCopyId: string, displaySet: AppTypes.DisplaySet): boolean {
    return !!this.copies.get(workingCopyId)?.has(instanceKey(displaySet));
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
   * Loads a report: its bulk data, then its findings into its collection.
   * A report without measurements loads nothing.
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
    const built = findings.map(finding =>
      createFindingAnnotation(finding, placeFinding(finding, index), context)
    );
    const placed = this.addAnnotations(
      collectionId,
      built.map(item => item.annotation),
      built.map(item => item.finding),
      context
    );
    const lost = placed.filter(finding => !finding.annotationUID);
    if (lost.length) {
      // A copy of the report is saved from its collection: a finding without
      // an annotation would be left out of it, so the report does not load.
      if (collections.get(collectionId)) {
        unload({ collectionId });
      }
      throw new Error(
        `The structured report ${displaySet.displaySetInstanceUID} cannot keep these findings: ${lost
          .map(finding => `${finding.index} (${finding.reason})`)
          .join(', ')}.`
      );
    }
    this.reports.set(collectionId, { displaySet, collectionId });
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

  /** Places the pending findings of each loaded report whose images arrived. */
  public placePendingFindings(): void {
    for (const report of this.reports.values()) {
      const { displaySet, collectionId } = report;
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
        if (finding.status !== 'pending') {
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
        const [added] = this.addAnnotations(collectionId, [annotation], [placed], context);
        if (!added.annotationUID) {
          // The placeholder stays: the finding is never without an annotation.
          console.warn('Structured report: a finding stays pending', added.reason);
          return finding;
        }
        if (finding.annotationUID && csAnnotation.state.getAnnotation(finding.annotationUID)) {
          unload({ annotationUID: finding.annotationUID });
        }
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
    if (collections.get(report.collectionId)) {
      try {
        unload({ collectionId: report.collectionId });
      } catch (error) {
        console.warn(`Structured report: could not unload ${report.collectionId}`, error);
      }
    }
  }

  /** The row that the catalog holds under an id, if any. */
  private getCatalogRow(displaySetId: string): DisplaySet | undefined {
    const { displaySetService } = this.servicesManager.services;
    return typeof displaySetId === 'string'
      ? displaySetService?.getDisplaySetByUID?.(displaySetId)
      : undefined;
  }

  /**
   * Adds the annotations of findings, read-only, to the report's collection.
   * The store takes a batch whole or not at all; when it refuses one, each is
   * added alone, and one it refuses still keeps its finding as a placeholder.
   * A finding returned without an annotation UID has no annotation at all.
   */
  private addAnnotations(
    collectionId: string,
    annotations: Annotation[],
    findings: StructuredReportFinding[],
    context: FindingAnnotationContext
  ): StructuredReportFinding[] {
    const options = { collectionId, readOnly: true };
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

function instanceKey({
  dataSourceName,
  StudyInstanceUID,
  SeriesInstanceUID,
  SOPInstanceUID,
}: AppTypes.DisplaySet): string {
  return JSON.stringify([dataSourceName, StudyInstanceUID, SeriesInstanceUID, SOPInstanceUID]);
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
