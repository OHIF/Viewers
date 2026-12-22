import type {
  SegmentationImport,
  WorkingCopy,
} from '../services/SegmentationService/SegmentationService';
import {
  getPanesShowing,
  persistActiveSegmentation,
  updatePaneDisplays,
} from './segmentationPanes';

type Grid = AppTypes.ViewportGridService;
type Segmentations = AppTypes.SegmentationService;
type PaneCollections = AppTypes.ViewportGrid.PaneDisplay['collections'];

export type WorkingCopyServices = {
  viewportGridService: Grid;
  segmentationService: Segmentations;
  displaySetService?: AppTypes.DisplaySetService;
  customizationService?: Pick<AppTypes.CustomizationService, 'getCustomization'>;
};

export type EditCopyOptions = {
  /** Resolve and load a stored segmentation first, if necessary. */
  displaySetInstanceUID?: string;
  /** A loaded segmentation to copy: a SEG or RTSTRUCT import, or any other. */
  segmentationId?: string;
  /** The pane to edit in; the active pane by default. */
  viewportId?: string;
  /** The label of a segmentation copy; the original's by default. */
  label?: string;
};

export type EditCopyResult =
  | {
      status: 'created' | 'resumed';
      /** The segmentation id of the new or resumed copy. */
      id: string;
      kind: 'segmentation';
      /** The panes that edit the copy now. */
      viewportIds: string[];
    }
  | { status: 'ambiguous'; candidates: string[] }
  | { status: 'aborted' }
  | { status: 'rejected'; reason: string };

// The same catalog ID can be assigned to another instance while a
// working copy is still being edited.
export function matchesSegmentationSource(copy: WorkingCopy, source?: SegmentationImport): boolean {
  const { provenance } = copy;
  if (!source) {
    return !provenance.displaySetInstanceUID;
  }
  return (
    provenance.sourceId === source.segmentationId &&
    provenance.displaySetInstanceUID === source.displaySetInstanceUID &&
    provenance.dataSourceName === source.dataSourceName &&
    provenance.StudyInstanceUID === source.StudyInstanceUID &&
    provenance.SeriesInstanceUID === source.SeriesInstanceUID &&
    provenance.SOPInstanceUID === source.SOPInstanceUID
  );
}

function unique(ids: (string | undefined)[]): string[] {
  return Array.from(new Set(ids.filter(Boolean)));
}

/**
 * The panes that edit a new copy: the requested pane, and the other panes
 * that draw the same source (the planes of an MPR). They show the copy of a
 * stored original through its share, and the copy of another segmentation
 * when they showed that one. A pane that reviews something, that is view-only
 * by itself, that left the original out or that has another edit target keeps
 * what it does.
 */
function editingPanes(
  viewportGridService: Grid,
  viewportId: string | undefined,
  originalId: string,
  showsCopy: (viewportId: string) => boolean
): string[] {
  const target = viewportId && viewportGridService.getAssignment(viewportId);
  if (!target) {
    return [];
  }
  const linked = new Set(viewportGridService.getReviewViewportIds(viewportId));
  const isFree = ({ display }: AppTypes.ViewportGrid.PaneAssignment) =>
    display?.editing !== false &&
    display?.collections?.[originalId] !== 'hide' &&
    (!display?.activeSegmentationId || display.activeSegmentationId === originalId);
  const siblings = Array.from(viewportGridService.getState().viewports.values())
    .filter(
      pane =>
        pane.viewportId !== viewportId &&
        pane.assignment?.source === target.source &&
        !viewportGridService.isLocked(pane.viewportId) &&
        (linked.has(pane.viewportId) || isFree(pane.assignment)) &&
        showsCopy(pane.viewportId)
    )
    .map(pane => pane.viewportId);
  return [viewportId, ...siblings];
}

/**
 * Edit or resume a working copy of a segmentation. The original is available for independent
 * read-only review in another pane.
 *
 * The copy is edited in the requested pane and in the free panes that draw the
 * same source. A copy of a stored display set (SEG, RTSTRUCT) is also shared,
 * so that every pane that it fits shows it, now and after a layout change. An
 * explicit review pane and a pane that is view-only by itself stay read-only.
 */
export async function editCopy(
  services: WorkingCopyServices,
  options: EditCopyOptions
): Promise<EditCopyResult> {
  const { viewportGridService, segmentationService, displaySetService } = services;
  const viewportId = options.viewportId ?? viewportGridService.getActiveViewportId() ?? undefined;

  const originalId = options.segmentationId ?? options.displaySetInstanceUID;
  if (originalId) {
    if (services.customizationService?.getCustomization('panelSegmentation.disableEditing')) {
      return { status: 'rejected', reason: 'Segmentation editing is disabled in this mode' };
    }
    if (viewportId && viewportGridService.isLocked(viewportId)) {
      return { status: 'rejected', reason: 'This viewport is view-only' };
    }
    const displaySetId = options.displaySetInstanceUID;
    if (displaySetId) {
      const original = displaySetService?.getDisplaySetByUID(displaySetId);
      if (!original || !['SEG', 'RTSTRUCT'].includes(original.Modality) || !viewportId) {
        return {
          status: 'rejected',
          reason: 'Select a pane and a SEG or RT structure set to edit',
        };
      }
      const pane = viewportGridService.getAssignment(viewportId);
      const references = await displaySetService.resolveReferences(displaySetId);
      if (
        displaySetService.getDisplaySetByUID(displaySetId) !== original ||
        viewportGridService.getAssignment(viewportId)?.source !== pane?.source
      ) {
        return { status: 'aborted' };
      }
      if (!pane || !viewportGridService.isEligible(displaySetId, pane.source, references)) {
        const opened = await viewportGridService.open(viewportId, displaySetId, { share: 'pane' });
        if (opened.status === 'failed') {
          throw opened.error;
        }
        if (opened.status !== 'opened') {
          return opened;
        }
      } else {
        await displaySetService.load(displaySetId);
        if (viewportGridService.getAssignment(viewportId)?.source !== pane.source) {
          return { status: 'aborted' };
        }
      }
      if (displaySetService.getDisplaySetByUID(displaySetId) !== original) {
        return { status: 'aborted' };
      }
    }
    if (!segmentationService.getSegmentation(originalId)) {
      return { status: 'rejected', reason: `Segmentation ${originalId} is not loaded` };
    }
    const target = viewportId && viewportGridService.getAssignment(viewportId);
    const source = target?.source;
    // A double click or a return to the stored SEG, or to a revision that the
    // copy was saved as, resumes its editing session. The service's lower-level
    // copy API still makes distinct copies.
    const imported = segmentationService.getImport(originalId);
    const existing = imported
      ? segmentationService
          .getWorkingCopies({ kind: 'segmentation' })
          .filter(
            copy =>
              matchesSegmentationSource(copy, imported) ||
              segmentationService.isWorkingCopyOf(copy.id, imported)
          )
          .at(-1)
      : undefined;
    const copyId = await (existing?.id ??
      segmentationService.createWorkingCopy(originalId, {
        ...(options.label ? { label: options.label } : {}),
      }));
    const current = viewportId && viewportGridService.getAssignment(viewportId);
    if (
      segmentationService.getImport(originalId) !== imported ||
      (source &&
        (current?.source !== source ||
          current?.opened !== target.opened ||
          (current?.display?.activeSegmentationId !== target.display?.activeSegmentationId &&
            current?.display?.activeSegmentationId !== copyId)))
    ) {
      if (!existing) {
        segmentationService.discardWorkingCopy(copyId);
      }
      return { status: 'aborted' };
    }
    const showing = new Set(getPanesShowing(segmentationService, originalId));
    const panes = editingPanes(
      viewportGridService,
      viewportId,
      originalId,
      id => !!imported || showing.has(id)
    );
    const copy = segmentationService.getWorkingCopy(copyId);
    if (!copy) {
      return { status: 'aborted' };
    }
    if (imported && panes.length) {
      viewportGridService.shareCollection({
        collectionId: copy.collectionId,
        displaySetId: imported.displaySetInstanceUID,
        replaces: originalId,
        isCopyOf: stored => segmentationService.isWorkingCopyOf(copyId, stored),
        sourceDisplaySetIds: unique(panes.map(id => viewportGridService.getAssignment(id)?.source)),
        access: 'edit',
      });
    }
    const viewOnly = imported
      ? viewportGridService
          .getReviewViewportIds(viewportId)
          .filter(id => viewportGridService.isLocked(id))
      : [];
    assignCopy(services, panes, copyId, originalId);
    for (const id of panes) {
      segmentationService.setActiveSegmentation(id, copyId);
    }
    // The review ends in its view-only planes too. The share shows the copy there.
    for (const id of viewOnly) {
      viewportGridService.setCollectionAccess(id, originalId, 'hide');
    }
    return {
      status: existing ? 'resumed' : 'created',
      id: copyId,
      kind: 'segmentation',
      viewportIds: panes,
    };
  }

  return { status: 'rejected', reason: 'Select a segmentation to edit' };
}

/**
 * The panes edit the copy: its collection, its edit target, and editing on.
 * The pane's collections are the base, the default collection editable
 * unless the pane says otherwise, so that the original of a segmentation made
 * from scratch never makes the pane's default collection view-only.
 */
function assignCopy(
  services: WorkingCopyServices,
  viewportIds: string[],
  copyId: string,
  originalId: string
) {
  const { viewportGridService, segmentationService } = services;
  updatePaneDisplays(viewportGridService, viewportIds, display => {
    // A `hide` of the pane is kept as it is: the copy display only adds.
    const base: PaneCollections = { default: 'edit', ...display.collections };
    // A resumed copy also takes the place of the revision that it was saved as.
    if (originalId in base) {
      base[originalId] = 'hide';
    }
    return {
      ...display,
      ...segmentationService.getWorkingCopyDisplay(copyId, base),
      editing: true,
    };
  });
}

/**
 * Discards a working copy everywhere: its data, its frames, its sharing and
 * what the panes kept about it. The original stays. A pane that edited the
 * copy selects the original again when it shows it. Not undoable.
 */
export function discardCopy(services: WorkingCopyServices, id: string): boolean {
  const { viewportGridService, segmentationService } = services;
  const copy = segmentationService.getWorkingCopy(id);
  if (!copy) {
    return false;
  }
  const editing =
    copy.kind === 'segmentation'
      ? Array.from(viewportGridService.getState().viewports.keys()).filter(
          viewportId =>
            segmentationService.getActiveSegmentation(viewportId)?.segmentationId === id ||
            viewportGridService.getAssignment(viewportId)?.display?.activeSegmentationId === id
        )
      : [];
  if (!segmentationService.discardWorkingCopy(id)) {
    return false;
  }
  viewportGridService.forgetCollection(copy.collectionId, copy.provenance.sourceCollectionId);
  if (copy.kind === 'annotation') {
    return true;
  }
  const originalId = copy.provenance.sourceId;
  if (
    segmentationService.getSegmentation(originalId) &&
    !segmentationService.getImport(originalId)
  ) {
    const showing = new Set(getPanesShowing(segmentationService, originalId));
    for (const viewportId of editing) {
      if (showing.has(viewportId)) {
        segmentationService.setActiveSegmentation(viewportId, originalId);
        persistActiveSegmentation(viewportGridService, viewportId, originalId);
      }
    }
  }
  return true;
}
