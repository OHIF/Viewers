type LoadServices = Pick<
  AppTypes.Services,
  'viewportGridService' | 'segmentationService' | 'customizationService' | 'displaySetService'
>;

export type LoadOpenedOptions = {
  /** Defaults to the active viewport. */
  viewportId?: string;
  /** Defaults to the SEG, RTSTRUCT or SR opened in the viewport. */
  displaySetInstanceUID?: string;
  /** A read-only segmentation that the pane lists, instead of a display set. */
  segmentationId?: string;
};

export type LoadOpenedResult =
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
export function canEditOpened(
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
 * Promote a displayed record in place. The viewport owns access and visibility.
 * Cornerstone keeps the same record, IDs and voxel or annotation data.
 */
export async function loadOpened(
  services: LoadServices,
  editReport: EditReport,
  options: LoadOpenedOptions = {}
): Promise<LoadOpenedResult> {
  const { viewportGridService, segmentationService, displaySetService } = services;
  const viewportId = options.viewportId ?? viewportGridService.getActiveViewportId();
  const id =
    options.segmentationId ??
    options.displaySetInstanceUID ??
    viewportGridService.get(viewportId)?.opened;
  if (!viewportId || !id) {
    return { status: 'rejected', reason: 'Open a SEG, an RT structure set or a report to load' };
  }

  const imported = segmentationService.getImport(id);
  const displaySetInstanceUID = imported?.displaySetInstanceUID ?? id;
  const displaySet = displaySetService.getDisplaySetByUID(displaySetInstanceUID);
  const display = viewportGridService.get(viewportId)?.display;
  if (display?.collections?.[displaySetInstanceUID] !== 'view') {
    return { status: 'rejected', reason: 'This item is no longer open in the viewport' };
  }

  if (viewportGridService.isLocked(viewportId) || !canEditOpened(services, displaySet)) {
    return viewportGridService.keepReview(viewportId, displaySetInstanceUID)
      ? { status: 'loaded', editable: false }
      : { status: 'aborted' };
  }

  if (displaySet?.Modality === 'SR') {
    const report = await editReport({ viewportId, displaySetInstanceUID });
    return report === null ? { status: 'aborted' } : { status: 'loaded', editable: true };
  }

  if (!imported || !segmentationService.unlockSegmentation(id)) {
    return { status: 'rejected', reason: 'The segmentation could not be unlocked' };
  }
  return viewportGridService.keepReview(viewportId, displaySetInstanceUID, {
    access: 'edit',
    activeSegmentationId: id,
  })
    ? { status: 'loaded', editable: true }
    : { status: 'aborted' };
}
