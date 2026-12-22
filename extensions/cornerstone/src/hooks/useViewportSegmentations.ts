import { useEffect, useState } from 'react';
import debounce from 'lodash.debounce';
import { useSystem } from '@ohif/core';

import type {
  SegmentationData,
  SegmentationImport,
  SegmentationRepresentation,
} from '../services/SegmentationService/SegmentationService';
import { isRemovedFromPane } from '../utils/segmentationPanes';
import { segmentDisplayText, type SegmentDisplayText } from '../utils/segmentDisplayText';

const excludedModalities = ['SM', 'OT', 'DOC', 'ECG'];

const NUMERIC_STYLES = ['fillAlpha', 'fillAlphaInactive', 'outlineWidth'] as const;
const BOOLEAN_STYLES = [
  'renderFill',
  'renderFillInactive',
  'renderOutline',
  'renderOutlineInactive',
] as const;

export type PanelSegment = SegmentationData['segments'][number] & {
  /** The selected segment of its segmentation. */
  active: boolean;
  /** Effective user lock, the segmentation's included. */
  locked: boolean;
  displayText: SegmentDisplayText;
};

/** A segmentation as the panel lists it for one pane. */
export type PanelSegmentation = Omit<SegmentationData, 'segments'> & {
  segments: Record<number, PanelSegment>;
  /** Origin and save status belong to the segmentation, even after a layout change. */
  record?: SegmentationImport;
  saveState?: ReturnType<AppTypes.SegmentationService['getSaveState']>;
  canLoad: boolean;
  /** Whether the pane edits it now. */
  editable: boolean;
  /** Why the pane does not edit it: Cornerstone's reason (`readOnly`, `view`, `locked`, ...). */
  notEditableReason?: string;
};

export type PanelRepresentation = SegmentationRepresentation & {
  /** The resolved style of the segmentation in this pane. */
  styles: Partial<
    Record<(typeof NUMERIC_STYLES)[number], number> &
      Record<(typeof BOOLEAN_STYLES)[number], boolean>
  >;
};

export type ViewportSegmentationRepresentation = {
  segmentationsWithRepresentations: {
    representation: PanelRepresentation;
    segmentation: PanelSegmentation;
  }[];
  /** The pane shows no images that segmentations apply to. */
  disabled: boolean;
  /** The segmentation the pane edits. */
  activeSegmentationId?: string;
  renderInactiveSegmentations: boolean;
  /** The segmentations the pane's assignment leaves out, which Add to Viewport shows again. */
  removedSegmentations: { segmentationId: string; label: string }[];
};

const EMPTY: ViewportSegmentationRepresentation = {
  segmentationsWithRepresentations: [],
  disabled: false,
  renderInactiveSegmentations: true,
  removedSegmentations: [],
};

type Services = Pick<
  AppTypes.Services,
  | 'segmentationService'
  | 'viewportGridService'
  | 'customizationService'
  | 'displaySetService'
  | 'cornerstoneViewportService'
>;

/** Cornerstone's decision whether the pane can edit a segmentation now. */
function editDecision(
  services: Services,
  viewportId: string,
  segmentationId: string
): { editable: boolean; reason?: string } {
  const decision = services.segmentationService.checkAccess('edit', { segmentationId }, viewportId);
  return 'reason' in decision
    ? { editable: false, reason: decision.reason }
    : { editable: decision.allowed };
}

function stylesOf(
  services: Services,
  viewportId: string,
  representation: SegmentationRepresentation
): PanelRepresentation['styles'] {
  if (!representation.type) {
    return {};
  }
  const style =
    services.segmentationService.getStyle({
      type: representation.type,
      viewportId,
      segmentationId: representation.segmentationId,
    }) ?? {};
  const styles: PanelRepresentation['styles'] = {};
  for (const key of NUMERIC_STYLES) {
    if (typeof style[key] === 'number') {
      styles[key] = style[key];
    }
  }
  for (const key of BOOLEAN_STYLES) {
    if (typeof style[key] === 'boolean') {
      styles[key] = style[key];
    }
  }
  return styles;
}

/**
 * The segmentations one pane lists, as the segmentation panel shows them:
 * Cornerstone's display list of the pane (its collections, scope, eyes,
 * locks and edit target), without what the pane's assignment leaves out,
 * with the source and save status of each segmentation and whether the pane
 * can edit each. Nothing here is stored.
 */
export function getViewportSegmentations(
  services: Services,
  viewportId: string | undefined
): ViewportSegmentationRepresentation {
  const { segmentationService, viewportGridService, customizationService, displaySetService } =
    services;
  const pane = viewportId ? viewportGridService.get(viewportId) : undefined;
  if (!viewportId || !pane) {
    return EMPTY;
  }
  const source = displaySetService.getDisplaySetByUID(pane.source);
  if (!source || excludedModalities.includes(source.Modality)) {
    return { ...EMPTY, disabled: !!source };
  }
  const readableText = customizationService.getCustomization('panelSegmentation.readableText') as
    | Record<string, string>
    | undefined;

  const seen = new Set<string>();
  const rows: ViewportSegmentationRepresentation['segmentationsWithRepresentations'] = [];
  for (const representation of segmentationService.getSegmentationRepresentations(viewportId)) {
    const { segmentationId } = representation;
    const data = segmentationService.getSegmentation(segmentationId);
    if (
      !data ||
      seen.has(segmentationId) ||
      isRemovedFromPane(segmentationService, pane, segmentationId)
    ) {
      continue;
    }
    seen.add(segmentationId);

    const segments: Record<number, PanelSegment> = {};
    for (const [key, segment] of Object.entries(data.segments)) {
      const segmentIndex = Number(key);
      if (!segment || !segmentIndex) {
        continue;
      }
      const shown = representation.segments[segmentIndex];
      segments[segmentIndex] = {
        ...segment,
        segmentIndex,
        active: data.activeSegmentIndex === segmentIndex,
        locked: shown?.locked ?? !!segment.locked,
        displayText: segmentDisplayText(segment.cachedStats, readableText),
      };
    }

    const { editable, reason } = editDecision(services, viewportId, segmentationId);
    const record = segmentationService.getImport(segmentationId);

    rows.push({
      representation: {
        ...representation,
        styles: stylesOf(services, viewportId, representation),
      },
      segmentation: {
        ...data,
        segments,
        record,
        saveState: segmentationService.getSaveState(segmentationId),
        canLoad:
          !!record &&
          (viewportGridService.isReviewed(viewportId, record.displaySetInstanceUID) ||
            (representation.readOnly &&
              !viewportGridService.isLocked(viewportId) &&
              !customizationService.getCustomization('panelSegmentation.disableEditing'))),
        editable,
        ...(reason ? { notEditableReason: reason } : {}),
      },
    });
  }

  const removedSegmentations = segmentationService
    .getSegmentations()
    .filter(item => isRemovedFromPane(segmentationService, pane, item.segmentationId))
    .map(item => ({
      segmentationId: item.segmentationId,
      label: item.label || item.fallbackLabel || item.segmentationId,
    }));

  return {
    segmentationsWithRepresentations: rows,
    disabled: false,
    activeSegmentationId: rows.find(row => row.representation.active)?.segmentation.segmentationId,
    renderInactiveSegmentations: segmentationService.getRenderInactiveSegmentations(viewportId),
    removedSegmentations,
  };
}

/**
 * The segmentations a pane lists, for the segmentation panel. Refreshes on
 * the segmentation, working copy, grid and viewport events.
 */
export function useViewportSegmentations({
  viewportId,
  subscribeToDataModified = false,
  debounceTime = 0,
}: {
  viewportId: string;
  subscribeToDataModified?: boolean;
  debounceTime?: number;
}): ViewportSegmentationRepresentation {
  const { servicesManager } = useSystem();
  const { services } = servicesManager;
  const { segmentationService, viewportGridService, cornerstoneViewportService } = services;

  const [state, setState] = useState<ViewportSegmentationRepresentation>(EMPTY);

  useEffect(() => {
    const update = () => setState(getViewportSegmentations(services, viewportId));
    const debouncedUpdate =
      debounceTime > 0 ? debounce(update, debounceTime, { leading: true, trailing: true }) : update;

    update();

    const { EVENTS } = segmentationService;
    const segmentationEvents = [
      EVENTS.SEGMENTATION_ADDED,
      EVENTS.SEGMENTATION_MODIFIED,
      EVENTS.SEGMENTATION_REMOVED,
      EVENTS.SEGMENTATION_REPRESENTATION_MODIFIED,
      EVENTS.SEGMENTATION_REPRESENTATION_REMOVED,
      EVENTS.SEGMENTATION_STYLE_MODIFIED,
      EVENTS.SAVE_STATE_CHANGED,
      ...(subscribeToDataModified ? [EVENTS.SEGMENTATION_DATA_MODIFIED] : []),
    ];
    const subscriptions = [
      ...segmentationEvents.map(event => segmentationService.subscribe(event, debouncedUpdate)),
      viewportGridService.subscribe(
        viewportGridService.EVENTS.ACTIVE_VIEWPORT_ID_CHANGED,
        debouncedUpdate
      ),
      viewportGridService.subscribe(viewportGridService.EVENTS.GRID_STATE_CHANGED, debouncedUpdate),
    ];
    const dataChanged = cornerstoneViewportService?.EVENTS?.VIEWPORT_DATA_CHANGED;
    if (dataChanged) {
      subscriptions.push(cornerstoneViewportService.subscribe(dataChanged, debouncedUpdate));
    }

    return () => {
      subscriptions.forEach(subscription => subscription.unsubscribe());
      if (debounceTime > 0) {
        (debouncedUpdate as ReturnType<typeof debounce>).cancel();
      }
    };
  }, [
    services,
    segmentationService,
    viewportGridService,
    cornerstoneViewportService,
    debounceTime,
    subscribeToDataModified,
    viewportId,
  ]);

  return state;
}
