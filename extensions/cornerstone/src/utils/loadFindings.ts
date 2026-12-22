import { editCopy, type WorkingCopyServices } from './segmentationWorkingCopies';

type LoadServices = WorkingCopyServices &
  Pick<AppTypes.Services, 'customizationService' | 'displaySetService'>;

export type LoadFindingsOptions = {
  /** The pane that shows the findings; the active pane by default. */
  viewportId?: string;
  /** The stored SEG, RTSTRUCT or measurement SR; the one that the pane reviews by default. */
  displaySetInstanceUID?: string;
  /** A read-only segmentation that the pane lists, instead of a display set. */
  segmentationId?: string;
};

export type LoadFindingsResult =
  | {
      status: 'loaded';
      /** Whether the reader can edit them. Otherwise they are the stored findings, locked. */
      editable: boolean;
    }
  | { status: 'aborted' }
  | { status: 'rejected'; reason: string };

type EditReport = (options: { viewportId: string; displaySetInstanceUID: string }) => unknown;

/**
 * Whether the reader can edit stored findings once they are loaded: the mode
 * allows it, and a report has findings that the measurement tools can edit.
 */
export function canEditFindings(
  { customizationService }: Pick<LoadServices, 'customizationService'>,
  displaySet: AppTypes.DisplaySet | undefined
): boolean {
  if (displaySet?.Modality === 'SR') {
    return (
      !customizationService.getCustomization('panelMeasurement.disableEditing') &&
      !!(displaySet.canEdit as (() => boolean) | undefined)?.()
    );
  }
  return !customizationService.getCustomization('panelSegmentation.disableEditing');
}

/**
 * Loads read-only findings into the viewer: the review of the pane ends, and
 * the findings show in every pane that they fit, now and later.
 *
 * Where the reader can edit them, the loaded findings are the working copy of
 * the stored object, new or resumed. In a mode that turns editing off, and in a
 * pane that is view-only by itself, they are the stored findings, still
 * read-only: loading never grants an edit. The stored object does not change,
 * and findings that do not load stay in their review.
 */
export async function loadFindings(
  services: LoadServices,
  editReport: EditReport,
  options: LoadFindingsOptions = {}
): Promise<LoadFindingsResult> {
  const { viewportGridService, segmentationService, displaySetService } = services;
  const viewportId = options.viewportId ?? viewportGridService.getActiveViewportId();
  const id =
    options.segmentationId ??
    options.displaySetInstanceUID ??
    viewportGridService.getReview(viewportId);
  if (!viewportId || !id) {
    return { status: 'rejected', reason: 'Open a SEG, an RT structure set or a report to load' };
  }
  const displaySetInstanceUID = segmentationService.getImport(id)?.displaySetInstanceUID ?? id;
  const displaySet = displaySetService.getDisplaySetByUID(displaySetInstanceUID);

  if (viewportGridService.isLocked(viewportId) || !canEditFindings(services, displaySet)) {
    return viewportGridService.keepReview(viewportId, displaySetInstanceUID)
      ? { status: 'loaded', editable: false }
      : { status: 'rejected', reason: 'The viewport does not show these findings' };
  }
  if (displaySet?.Modality === 'SR') {
    await editReport({ viewportId, displaySetInstanceUID });
    return { status: 'loaded', editable: true };
  }
  const result = await editCopy(services, { viewportId, segmentationId: id });
  if (result.status === 'created' || result.status === 'resumed') {
    return { status: 'loaded', editable: true };
  }
  return result.status === 'rejected' ? result : { status: 'aborted' };
}
