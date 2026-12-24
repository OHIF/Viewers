import {
  eventTarget,
  getEnabledElements,
  utilities as csUtils,
  type Types as CoreTypes,
} from '@cornerstonejs/core';
import {
  annotation,
  batch,
  context,
  Enums,
  state as toolsState,
  unload,
  utilities as toolsUtilities,
  type Types as ToolTypes,
} from '@cornerstonejs/tools';
import isMeasurementTool from '../isMeasurementTool';
import { subscribeToOutdatedBidirectionals } from '../outdatedBidirectionals';
import type { Types as OhifTypes } from '@ohif/core';

type Annotation = ToolTypes.Annotation;
type MeasurementChanges = OhifTypes.MeasurementChanges;
type MeasurementSourceChange = OhifTypes.MeasurementSourceChange;
type MeasurementSourceProvider = OhifTypes.MeasurementSourceProvider;
type MeasurementState = OhifTypes.MeasurementState;
type MeasurementViewportRow = OhifTypes.MeasurementViewportRow;

const { Events, ChangeTypes } = Enums;

/** Changes of the geometry, the label or the finding: unsaved work. */
const EDITS = new Set<string>([
  ChangeTypes.HandlesUpdated,
  ChangeTypes.LabelChange,
  ChangeTypes.History,
  ChangeTypes.Completed,
  ChangeTypes.InterpolationUpdated,
  ChangeTypes.MetadataReferenceModified,
]);

export type CornerstoneMeasurementProviderOptions = {
  /** The live Cornerstone viewport of a pane, for the pane lists. */
  getViewport?: (viewportId: string) => CoreTypes.IViewport | null | undefined;
  /**
   * A finished drawing of this annotation is no measurement: a calibration
   * line becomes a calibration. It is listed while it is drawn.
   */
  isTransient?: (record: Annotation) => boolean;
  /**
   * Runs inside the undo step of a user delete with the metadata of the
   * clear, after the removals: a tracking context pushes its memo here.
   */
  onRemoved?: (removedUIDs: string[], metadata: Record<string, unknown> | undefined) => void;
};

/**
 * Measurements belong to a collection. Segmentation contours and tool
 * guides have their own controls.
 */
export function isMeasurementRecord(record: Annotation | undefined): boolean {
  const toolName = record?.metadata?.toolName;
  if (!record?.annotationUID || !toolName || !record.collectionId || record.data?.segmentation) {
    return false;
  }
  return isMeasurementTool(toolName, toolsState.tools[toolName]?.toolClass);
}

function stored(uid: string): Annotation | undefined {
  if (typeof uid !== 'string' || !uid) {
    return;
  }
  const record = annotation.state.getAnnotation(uid);
  return isMeasurementRecord(record) ? record : undefined;
}

function liveHandle(uid: string) {
  try {
    return annotation.get(uid);
  } catch {
    return undefined;
  }
}

/**
 * The measurement source of the Cornerstone annotation store. Every read
 * goes to the store; every command is a Cornerstone user edit, which checks
 * the locks, the protection and the collection, and records the undo step.
 */
export function createCornerstoneMeasurementProvider(
  options: CornerstoneMeasurementProviderOptions = {}
): MeasurementSourceProvider {
  const { getViewport, isTransient = () => false, onRemoved } = options;

  return {
    getAnnotations() {
      return annotation.state.getAnnotations({}).filter(isMeasurementRecord);
    },

    getAnnotation: stored,

    describe(record: Annotation): MeasurementState {
      const uid = record.annotationUID;
      const handle = liveHandle(uid);
      const data = (record.data ?? {}) as Record<string, unknown>;
      return {
        uid,
        annotationType: record.metadata.toolName,
        collectionId: record.collectionId,
        label: data.label as string | undefined,
        finding: data.finding as MeasurementState['finding'],
        findingSites: data.findingSites as MeasurementState['findingSites'],
        predecessorImageId: (record as { predecessorImageId?: string }).predecessorImageId,
        isLocked: !!handle?.isLocked,
        isReadOnly: !!handle?.isReadOnly,
        isVisible: handle ? handle.display.visible : record.isVisible !== false,
        isSelected: annotation.selection.isAnnotationSelected(uid),
        referencedImageId: record.metadata.referencedImageId,
        FrameOfReferenceUID: record.metadata.FrameOfReferenceUID,
        metadata: record.metadata as unknown as Record<string, unknown>,
      };
    },

    listForViewport(viewportId: string): MeasurementViewportRow[] {
      const viewport = getViewport?.(viewportId);
      if (!viewport || viewport.isDestroyed) {
        return [];
      }
      let rows: Array<{
        target: { annotationUID: string };
        eligible: boolean;
        eye: boolean;
        visible: boolean;
        wouldDraw: boolean;
        mode?: string;
        position?: string;
        reason?: string;
      }>;
      try {
        rows = context.forViewport(viewport).list('annotation');
      } catch {
        return [];
      }
      return rows
        .filter(row => stored(row.target.annotationUID))
        .map(row => ({
          uid: row.target.annotationUID,
          eligible: row.eligible,
          eye: row.eye,
          visible: row.visible,
          wouldDraw: row.wouldDraw,
          mode: row.mode,
          position: row.position,
          reason: row.reason,
        }));
    },

    remove(uids: string[], metadata?: Record<string, unknown>): string[] {
      const history = csUtils.HistoryMemo.DefaultHistoryMemo;
      const removed: string[] = [];
      history.startGroupRecording();
      try {
        for (const uid of uids) {
          if (stored(uid) && annotation.state.removeAnnotation(uid, { recordHistory: true })) {
            removed.push(uid);
          }
        }
        if (removed.length) {
          onRemoved?.(removed, metadata);
        }
      } finally {
        history.endGroupRecording();
      }
      return removed;
    },

    update(uid: string, changes: MeasurementChanges): boolean {
      const record = stored(uid);
      if (!record) {
        return false;
      }
      const { label, ...codes } = changes;
      const history = csUtils.HistoryMemo.DefaultHistoryMemo;
      let changed = false;
      history.startGroupRecording();
      try {
        if ('label' in changes) {
          changed =
            toolsUtilities.setAnnotationLabel(record, undefined, label ?? '', {
              recordHistory: true,
            }) || changed;
        }
        const patch = Object.fromEntries(
          Object.entries(codes).map(([key, value]) => [key, value ?? undefined])
        );
        if (Object.keys(patch).length) {
          changed =
            annotation.state.updateAnnotationData(uid, patch, { recordHistory: true }) || changed;
        }
      } finally {
        history.endGroupRecording();
      }
      return changed;
    },

    setLocked(uid: string, locked: boolean): boolean {
      const handle = stored(uid) && liveHandle(uid);
      if (!handle || handle.isLocked === locked) {
        return false;
      }
      return locked ? handle.lock() : handle.unlock();
    },

    setVisible(uids: string[], visible: boolean): boolean {
      const handles = uids
        .filter(uid => stored(uid))
        .map(liveHandle)
        .filter(Boolean);
      if (!handles.length) {
        return false;
      }
      const result = batch(() => {
        for (const handle of handles) {
          handle.display.setVisible(visible);
        }
      });
      return result.ok && result.changed;
    },

    setSelected(uid: string, selected: boolean): void {
      if (stored(uid) && annotation.selection.isAnnotationSelected(uid) !== selected) {
        annotation.selection.setAnnotationSelected(uid, selected);
      }
    },

    unload(uids: string[]): void {
      for (const uid of uids) {
        const record = stored(uid);
        if (!record) {
          continue;
        }
        try {
          unload({ annotationUID: uid });
        } catch {
          // A child of another record leaves with its owner.
        }
      }
    },

    subscribe(listener: (change: MeasurementSourceChange) => void): () => void {
      /** Draws the annotations again in the panes that show any of these, and no image. */
      const redraw = (uids: readonly string[]) => {
        const panes = getEnabledElements()
          .map(({ viewport }) => viewport)
          .filter(
            viewport =>
              !viewport.isDestroyed &&
              uids.some(
                annotationUID => context.forViewport(viewport).inspect({ annotationUID })?.wouldDraw
              )
          );
        toolsUtilities.triggerAnnotationRender(panes);
      };
      const added = (evt: Event) => {
        const { annotation: record, viewportId } = (evt as CustomEvent).detail ?? {};
        if (record && stored(record.annotationUID) === record) {
          listener({
            type: 'added',
            uids: [record.annotationUID],
            // A pane adds a record when a user starts to draw it; a record
            // without a pane arrived complete (an import, an undo).
            origin: viewportId ? 'drawing' : 'import',
          });
        }
      };
      const addedMany = (evt: Event) => {
        const records: Annotation[] = (evt as CustomEvent).detail?.annotations ?? [];
        const uids = records
          .filter(record => stored(record?.annotationUID) === record)
          .map(record => record.annotationUID);
        if (uids.length) {
          listener({ type: 'added', uids, origin: 'import' });
        }
      };
      const completed = (evt: Event) => {
        const { annotation: record } = (evt as CustomEvent).detail ?? {};
        if (!record || stored(record.annotationUID) !== record) {
          return;
        }
        listener(
          isTransient(record)
            ? { type: 'updated', uids: [record.annotationUID] }
            : { type: 'added', uids: [record.annotationUID], origin: 'completed' }
        );
      };
      const modified = (evt: Event) => {
        const { annotation: record, changeType, viewportId } = (evt as CustomEvent).detail ?? {};
        if (record && stored(record.annotationUID) === record) {
          const edited = EDITS.has(changeType ?? ChangeTypes.HandlesUpdated);
          listener({ type: 'updated', uids: [record.annotationUID], edited });
          // The native listener redraws the event's viewport. Panel edits and
          // undo have no viewport, so redraw the panes actually showing this record.
          if (edited && !viewportId) {
            redraw([record.annotationUID]);
          }
        }
      };
      const removed = (evt: Event) => {
        const { annotation: record } = (evt as CustomEvent).detail ?? {};
        // The record left the store: judge it by its own fields. A restore
        // that put a record with the same uid back did not remove it.
        if (isMeasurementRecord(record) && !annotation.state.getAnnotation(record.annotationUID)) {
          listener({ type: 'removed', uids: [record.annotationUID] });
        }
      };
      const changedMany = (uids: string[]) => {
        const present = [...new Set(uids)].filter(uid => stored(uid));
        if (present.length) {
          listener({ type: 'updated', uids: present });
        }
      };
      const selection = (evt: Event) => {
        const { added: selected = [], removed: deselected = [] } =
          (evt as CustomEvent).detail ?? {};
        changedMany([...selected, ...deselected]);
      };
      const locks = (evt: Event) => {
        const { added: locked = [], removed: unlocked = [] } = (evt as CustomEvent).detail ?? {};
        changedMany([...locked, ...unlocked]);
      };
      const eyes = (evt: Event) => {
        const { lastHidden = [], lastVisible = [] } = (evt as CustomEvent).detail ?? {};
        changedMany([...lastHidden, ...lastVisible]);
      };
      // A shared change of a collection, a protection or a style. A change in
      // one pane leaves the measurement as the panels show it.
      const display = (evt: Event) => {
        const { target, viewportId } = (evt as CustomEvent).detail ?? {};
        if (viewportId) {
          return;
        }
        if (target?.annotationUID) {
          changedMany([target.annotationUID]);
        } else if (target?.segmentationId) {
          return;
        } else {
          changedMany(
            annotation.state
              .getAnnotations(target?.collectionId ? { collectionId: target.collectionId } : {})
              .map(record => record.annotationUID)
          );
        }
      };

      const listeners: Array<[string, (evt: Event) => void]> = [
        [Events.ANNOTATION_ADDED, added],
        [Events.ANNOTATIONS_ADDED, addedMany],
        [Events.ANNOTATION_COMPLETED, completed],
        [Events.ANNOTATION_MODIFIED, modified],
        [Events.ANNOTATION_REMOVED, removed],
        [Events.ANNOTATION_SELECTION_CHANGE, selection],
        [Events.ANNOTATION_LOCK_CHANGE, locks],
        [Events.ANNOTATION_VISIBILITY_CHANGE, eyes],
        [Events.DISPLAY_MODIFIED, display],
      ];
      listeners.forEach(([name, handler]) => eventTarget.addEventListener(name, handler));
      // The segment changed, not the annotation: its row and its text on the image are made
      // again, and nothing is unsaved.
      const unsubscribeFromOutdated = subscribeToOutdatedBidirectionals(uids => {
        changedMany([...uids]);
        redraw(uids);
      });
      return () => {
        listeners.forEach(([name, handler]) => eventTarget.removeEventListener(name, handler));
        unsubscribeFromOutdated();
      };
    },
  };
}
