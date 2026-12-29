import { derivedDisplaySets } from '@ohif/core';
import loadRTStruct from './loadRTStruct';

export type LoadContext = {
  servicesManager: AppTypes.ServicesManager;
  extensionManager: AppTypes.ExtensionManager;
  /** The references of the RTSTRUCT, with the SOP instances of a loaded structure set. */
  getReferences: (loadedSopInstanceUIDs?: Iterable<string>) => derivedDisplaySets.DerivedReferences;
};

/**
 * Whether this display set loaded its RTSTRUCT, and it is still in the
 * segmentation state. What another row under the same UID loaded is not its.
 */
export function isStructureSetImported(
  segmentationService: AppTypes.SegmentationService,
  displaySet: AppTypes.DisplaySet
): boolean {
  return segmentationService.isImportedBy(displaySet.displaySetInstanceUID, displaySet);
}

/**
 * The `release` of an RTSTRUCT display set: closes the contours that this row
 * loaded, unless they have unsaved changes. The RTSTRUCT of another row under
 * the same UID, or a row that never loaded, changes nothing.
 */
export function releaseStructureSet(
  segmentationService: AppTypes.SegmentationService,
  displaySet: AppTypes.DisplaySet
): void {
  segmentationService.releaseImport(displaySet.displaySetInstanceUID, displaySet);
}

/**
 * Loads the RTSTRUCT of a display set into the segmentation state, as
 * read-only contours whose segmentation id and collection are the display
 * set UID.
 *
 * - Idempotent: an RTSTRUCT that this display set loaded already is kept, with
 *   the edits made to it since. Once it is removed, the next call reads the file.
 * - Retryable: a failure leaves no state behind.
 * - Safe across sessions: it goes on only while `signal` is not aborted (the
 *   caller gave up) and the catalog holds this display set under its UID. A
 *   display set that is removed or replaced, or whose session ends, ends its
 *   load with an `AbortError`, and nothing is added. So does a load that the
 *   catalog did not start, which has no signal from it, and one that starts
 *   after the display set left.
 * - Owned by the row: the contours are this display set's import, which its
 *   `release` closes (see `releaseStructureSet`). It refuses the UID while the
 *   RTSTRUCT that another row loaded under it is still in the segmentation state.
 *
 * The contours are in patient coordinates; the source that they are shown
 * with is the one display set that holds the images they are drawn on, from
 * the metadata, else from the loaded contours.
 */
export async function loadStructureSet(
  displaySet: AppTypes.DisplaySet,
  { servicesManager, extensionManager, getReferences }: LoadContext,
  { signal, onProgress }: AppTypes.DisplaySetLoadOptions = {}
): Promise<Set<string> | undefined> {
  const { segmentationService, displaySetService } = servicesManager.services;
  const segmentationId = displaySet.displaySetInstanceUID;
  if (isStructureSetImported(segmentationService, displaySet)) {
    return undefined;
  }
  const throwIfStale = () => {
    derivedDisplaySets.requireCurrentDisplaySet(displaySetService, displaySet, signal);
  };
  throwIfStale();
  const report = (fraction: number) => {
    try {
      onProgress?.({ fraction });
    } catch (error) {
      console.warn('[RTSTRUCT load] A progress callback failed', error);
    }
  };

  const structureSet = await loadRTStruct(extensionManager, displaySet, { signal });
  throwIfStale();
  report(0.8);

  const loadedSops = structureSet.ReferencedSOPInstanceUIDsSet as Set<string>;
  const what = `The RTSTRUCT "${displaySet.SeriesDescription || displaySet.SOPInstanceUID}"`;
  const referencedDisplaySet = derivedDisplaySets.requireOneReferencedDisplaySet(
    derivedDisplaySets.resolveReferencedDisplaySets(
      displaySet,
      getReferences(loadedSops),
      displaySetService.getActiveDisplaySets()
    ),
    what
  );

  // Nothing waits from here until the contours are added.
  throwIfStale();
  if (isStructureSetImported(segmentationService, displaySet)) {
    return loadedSops;
  }
  const importInput: Record<string, unknown> = {
    displaySetInstanceUID: segmentationId,
    dataSourceName: displaySet.dataSourceName,
    StudyInstanceUID: displaySet.StudyInstanceUID,
    SeriesInstanceUID: displaySet.SeriesInstanceUID,
    SOPInstanceUID: displaySet.SOPInstanceUID,
    SeriesDescription: displaySet.SeriesDescription,
    SeriesNumber: displaySet.SeriesNumber,
    SeriesDate: displaySet.SeriesDate,
    Modality: 'RTSTRUCT',
    predecessorImageId: displaySet.predecessorImageId,
    instance: displaySet.instance,
    referencedDisplaySetInstanceUID: referencedDisplaySet.displaySetInstanceUID,
    structureSet,
  };
  await segmentationService.createSegmentationForRTDisplaySet(importInput, {
    segmentationId,
    collectionId: segmentationId,
    readOnly: true,
    owner: displaySet,
  });
  throwIfStale();
  (displaySet as { firstSegmentedSliceImageId?: string }).firstSegmentedSliceImageId =
    (importInput.firstSegmentedSliceImageId as string | null) ?? undefined;
  warnOfCarriedContours(
    servicesManager,
    what,
    importInput.carriedContours as CarriedContours | undefined
  );
  report(1);
  return loadedSops;
}

/** The contours of an RTSTRUCT that the viewer keeps but does not show, by ROI. */
type CarriedContours = {
  ROINumber: number;
  ROIName?: string;
  types: string[];
  /** The ROI has a hole too. DICOM allows no other contours beside one. */
  hasHole?: boolean;
}[];

/**
 * Tells the user which contours of the RTSTRUCT are not shown: the viewer gives
 * Cornerstone closed and open planar contours only. They are not lost: a save
 * that succeeds includes them. It is refused for a marker and a hole in one ROI,
 * so a file that has both is named before anyone edits it.
 */
function warnOfCarriedContours(
  servicesManager: AppTypes.ServicesManager,
  what: string,
  carried: CarriedContours | undefined
) {
  if (!carried?.length) {
    return;
  }
  const nameOf = ({ ROINumber, ROIName }: CarriedContours[number]) =>
    `"${ROIName || `ROI ${ROINumber}`}"`;
  const rois = carried.map(roi => {
    const { types } = roi;
    const counts = new Map<string, number>();
    types.forEach(type => counts.set(type || 'untyped', (counts.get(type || 'untyped') ?? 0) + 1));
    const kinds = [...counts].map(([type, count]) => `${count} ${type}`).join(', ');
    return `${nameOf(roi)} (${kinds})`;
  });
  const conflicts = carried.filter(({ hasHole }) => hasHole).map(nameOf);
  const message =
    `${what} has contours that the viewer cannot show: ${rois.join('; ')}. ` +
    (conflicts.length
      ? `${conflicts.join(', ')} ${conflicts.length === 1 ? 'has a hole' : 'have holes'} too, ` +
        'and DICOM does not allow both in one structure. You can view the file, but it cannot be ' +
        'saved or downloaded, also after edits of other structures. Ask its source for a ' +
        'corrected one.'
      : 'They are kept, and a successful save of the structure set includes them.');
  console.warn(message);
  servicesManager.services.uiNotificationService?.show({
    title: 'RTSTRUCT contours not shown',
    message,
    type: 'warning',
  });
}
