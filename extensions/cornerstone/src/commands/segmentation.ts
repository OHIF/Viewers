import {
  Enums as csToolsEnums,
  SegmentBidirectionalTool,
  utilities as cstUtils,
} from '@cornerstonejs/tools';
import * as labelmapInterpolation from '@cornerstonejs/labelmap-interpolation';
import { Types as OhifTypes } from '@ohif/core';
import { createReportAsync, colorPickerDialog, callInputDialog } from '@ohif/extension-default';
import i18n from '@ohif/i18n';
import { DiscardChanges } from '@ohif/ui-next';

import { getSegmentBidirectionalAnnotations } from '../utils/updateSegmentationStats';
import { generateSegmentationCSVReport } from '../utils/generateSegmentationCSVReport';
import { createSegmentationForViewport } from '../utils/createSegmentationForViewport';
import {
  findEditableInPane,
  forgetInPanes,
  removeFromPane,
  showInPane,
} from '../utils/segmentationPanes';
import { loadOpened, type LoadOpenedOptions, type LoadOpenedResult } from '../utils/loadOpened';

type StyleType =
  | csToolsEnums.SegmentationRepresentations.Labelmap
  | csToolsEnums.SegmentationRepresentations.Contour;
type SegmentTarget = { segmentationId?: string; segmentIndex?: number; viewportId?: string };

const STYLE_TYPES: StyleType[] = [
  csToolsEnums.SegmentationRepresentations.Labelmap,
  csToolsEnums.SegmentationRepresentations.Contour,
];

/** Whether the handles of a bidirectional annotation are these points, to a micrometre. */
function hasPoints(record: { data?: { handles?: { points?: number[][] } } }, points: number[][]) {
  const handles = record.data?.handles?.points;
  return (
    handles?.length === points.length &&
    handles.every((handle, i) =>
      handle.every((value, axis) => Math.abs(value - points[i][axis]) < 1e-3)
    )
  );
}

/**
 * The segmentation commands. Every command that acts on a viewport takes an
 * optional `viewportId` and defaults to the active one. What a pane shows is
 * the pane's own: its edit target, what it leaves out and what it edits are
 * kept in its grid assignment, and never change another pane.
 */
export default function segmentationCommands({
  servicesManager,
  commandsManager,
}: OhifTypes.Extensions.ExtensionParams) {
  const {
    viewportGridService,
    uiDialogService,
    uiNotificationService,
    customizationService,
    segmentationService,
    displaySetService,
    cornerstoneViewportService,
  } = servicesManager.services;

  const loadServices = {
    viewportGridService,
    segmentationService,
    displaySetService,
    customizationService,
  };
  const paneId = (viewportId?: string) => viewportId ?? viewportGridService.getActiveViewportId();

  async function confirmDelete(segmentationId: string, viewportId: string): Promise<boolean> {
    const target = segmentationService.getSegmentation(segmentationId);
    const canDelete = () =>
      segmentationService.checkAccess('delete', { segmentationId }, viewportId).allowed;
    if (!target || !canDelete()) {
      return false;
    }
    if (!segmentationService.getSaveState(segmentationId)?.dirty) {
      return true;
    }
    const confirmed = await new Promise<boolean>(resolve => {
      uiDialogService.show({
        id: 'delete-segmentation',
        modal: true,
        title: i18n.t('SegmentationPanel:Delete segmentation?'),
        content: DiscardChanges,
        contentProps: {
          message: i18n.t('SegmentationPanel:Unsaved changes to this segmentation will be lost.'),
          onDecision: resolve,
        },
        shouldCloseOnEsc: true,
        onClose: dialogId => {
          uiDialogService.hide(dialogId);
          resolve(false);
        },
      });
    });
    return (
      confirmed && segmentationService.getSegmentation(segmentationId) === target && canDelete()
    );
  }

  const liveViewport = (viewportId?: string) => {
    const id = paneId(viewportId);
    const viewport = id ? cornerstoneViewportService.getCornerstoneViewport(id) : undefined;
    return viewport && !viewport.isDestroyed ? viewport : undefined;
  };

  /** The segment a command acts on: the one given, else the pane's selected one. */
  function targetSegment({ segmentationId, segmentIndex, viewportId }: SegmentTarget) {
    const id = paneId(viewportId);
    const resolvedSegmentationId =
      segmentationId ?? segmentationService.getActiveSegmentation(id)?.segmentationId;
    const resolvedSegmentIndex =
      segmentIndex ??
      (resolvedSegmentationId
        ? segmentationService.getSegmentation(resolvedSegmentationId)?.activeSegmentIndex
        : undefined);
    return {
      viewportId: id,
      segmentationId: resolvedSegmentationId,
      segmentIndex: resolvedSegmentIndex,
    };
  }

  const setStyleForTypes = (type: StyleType | undefined, style: Record<string, unknown>) => {
    for (const each of type ? [type] : STYLE_TYPES) {
      segmentationService.setStyle({ type: each }, style);
    }
  };

  const createSetStyleCommand =
    (propertyName: string) =>
    ({ type, value }: { type?: StyleType; value: unknown }) =>
      setStyleForTypes(type, { [propertyName]: value });

  type Viewport = ReturnType<typeof liveViewport>;

  /** Whether a segment has pixels in the group or frame the pane shows. */
  const hasPixelsIn = (viewport: Viewport, segmentationId: string, segmentIndex: number) => {
    const present = cstUtils.segmentation.getUniqueSegmentIndices(segmentationId, viewport);
    return !!present?.includes(segmentIndex);
  };

  /** The largest bidirectional of a segment in the group or frame the pane shows. */
  async function largestBidirectional(
    viewport: Viewport,
    segmentationId: string,
    segmentIndex: number
  ) {
    const [measurement] = await cstUtils.segmentation.getSegmentLargestBidirectional({
      segmentationId,
      segmentIndices: [segmentIndex],
      viewport,
    });
    return measurement;
  }

  const actions = {
    /**
     * Measures the largest bidirectional of a segment in the group or frame
     * the pane shows, draws it there and shows it. The segment's statistics
     * give the annotation's own measurement once a pane has drawn it
     * (`setupSegmentBidirectionalHandler`).
     */
    runSegmentBidirectional: async (target: SegmentTarget = {}) => {
      const { viewportId, segmentationId, segmentIndex } = targetSegment(target);
      const viewport = liveViewport(viewportId);
      if (!segmentationId || !segmentIndex) {
        return;
      }
      if (!hasPixelsIn(viewport, segmentationId, segmentIndex)) {
        uiNotificationService.show({
          title: i18n.t('SegmentationPanel:Segment Bidirectional'),
          message: i18n.t(
            'SegmentationPanel:Draw a segment before using bidirectional measurement'
          ),
          type: 'warning',
        });
        return;
      }
      const measurement = await largestBidirectional(viewport, segmentationId, segmentIndex);
      if (!measurement) {
        return;
      }
      const annotation = SegmentBidirectionalTool.hydrate(
        viewportId,
        [measurement.majorAxis, measurement.minorAxis],
        { segmentIndex, segmentationId }
      );
      if (!annotation) {
        // Cornerstone refused it and said why (read-only, locked).
        return;
      }
      commandsManager.run('jumpToMeasurement', { uid: annotation.annotationUID });
    },

    /**
     * Measures the largest bidirectional of a segment that has one again,
     * after its pixels changed, in the given pane. The annotation takes the
     * new axes, and is left as it is when they are the same. No pane moves,
     * and nothing is drawn for a segment without a bidirectional.
     */
    updateSegmentBidirectional: async (target: SegmentTarget = {}) => {
      const { viewportId, segmentationId, segmentIndex } = targetSegment(target);
      const viewport = liveViewport(viewportId);
      if (!segmentationId || !segmentIndex || !viewport) {
        return;
      }
      const drawn = getSegmentBidirectionalAnnotations(segmentationId, segmentIndex);
      if (!drawn.length || !hasPixelsIn(viewport, segmentationId, segmentIndex)) {
        return;
      }
      const measurement = await largestBidirectional(viewport, segmentationId, segmentIndex);
      if (!measurement) {
        return;
      }
      const { majorAxis, minorAxis } = measurement;
      if (drawn.some(record => hasPoints(record, [...majorAxis, ...minorAxis]))) {
        return;
      }
      SegmentBidirectionalTool.hydrate(viewportId, [majorAxis, minorAxis], {
        segmentIndex,
        segmentationId,
      });
    },

    /** Fills the slices between drawn slices of the selected segment, as one undo step. */
    interpolateLabelmap: async (target: SegmentTarget = {}) => {
      const { viewportId, segmentationId, segmentIndex } = targetSegment(target);
      const viewport = liveViewport(viewportId);
      if (!segmentationId || !segmentIndex || !viewport) {
        return false;
      }
      return labelmapInterpolation.interpolate({
        segmentationId,
        segmentIndex,
        viewport,
        recordHistory: true,
      });
    },

    downloadCSVSegmentationReport: ({ segmentationId }: { segmentationId: string }) => {
      const segmentation = segmentationService.getSegmentation(segmentationId);
      if (!segmentation) {
        return;
      }
      const sourceId =
        segmentation.source?.displaySetId ??
        segmentationService.getImport(segmentationId)?.referencedDisplaySetInstanceUID;
      const source = sourceId ? displaySetService.getDisplaySetByUID(sourceId) : undefined;
      generateSegmentationCSVReport(segmentation, {
        reference: {
          SeriesNumber: source?.SeriesNumber,
          SeriesInstanceUID: source?.SeriesInstanceUID,
          StudyInstanceUID: source?.StudyInstanceUID,
          SeriesDate: source?.SeriesDate,
          SeriesTime: source?.SeriesTime,
          SeriesDescription: source?.SeriesDescription,
        },
      });
    },

    /**
     * Creates an empty labelmap over the display set the pane draws, edited
     * in that pane. A 4D series asks whether the labelmap applies to each
     * dimension group or to all of them, unless `options.dimensionGroupScope`
     * says it.
     */
    createLabelmapForViewport: async ({ viewportId, options = {} }) =>
      createSegmentationForViewport(servicesManager, {
        viewportId: paneId(viewportId),
        options,
        segmentationType: csToolsEnums.SegmentationRepresentations.Labelmap,
      }),

    /** Creates an empty contour segmentation over the display set the pane draws. */
    createContourForViewport: async ({ viewportId, options = {} }) =>
      createSegmentationForViewport(servicesManager, {
        viewportId: paneId(viewportId),
        options,
        segmentationType: csToolsEnums.SegmentationRepresentations.Contour,
      }),

    /** The segmentation a pane edits. Kept in the pane's assignment. */
    setActiveSegmentation: ({
      segmentationId,
      viewportId,
    }: {
      segmentationId: string;
      viewportId?: string;
    }) => {
      const id = paneId(viewportId);
      if (id && segmentationId) {
        segmentationService.setActiveSegmentation(id, segmentationId);
      }
    },

    addSegmentCommand: ({ segmentationId, config, viewportId }) =>
      segmentationService.addSegment(segmentationId, config, paneId(viewportId)),

    /**
     * Selects a segment, makes its segmentation the pane's edit target, and
     * shows the segment's slice in the panes that show it.
     */
    setActiveSegmentAndCenterCommand: ({
      segmentationId,
      segmentIndex,
      viewportId,
    }: {
      segmentationId: string;
      segmentIndex: number;
      viewportId?: string;
    }) => {
      const id = paneId(viewportId);
      if (id) {
        segmentationService.setActiveSegmentation(id, segmentationId);
      }
      segmentationService.setActiveSegment(segmentationId, segmentIndex);

      const highlight = customizationService.getCustomization('panelSegmentation.segmentHighlight');
      segmentationService.jumpToSegment(segmentationId, segmentIndex, { highlight });
    },

    /** A segment's eye in one pane. */
    toggleSegmentVisibilityCommand: ({ segmentationId, segmentIndex, viewportId }) =>
      segmentationService.toggleSegmentVisibility(paneId(viewportId), segmentationId, segmentIndex),

    toggleSegmentLockCommand: ({ segmentationId, segmentIndex, viewportId }) =>
      segmentationService.toggleSegmentLocked(segmentationId, segmentIndex, paneId(viewportId)),

    /** A segmentation's eye in one pane. */
    toggleSegmentationVisibilityCommand: ({ segmentationId, viewportId }) =>
      segmentationService.toggleSegmentationRepresentationVisibility(paneId(viewportId), {
        segmentationId,
      }),

    /** The store command confirms the saved revision only after a successful store. */
    saveSegmentationCommand: async (args: {
      segmentationId: string;
      modality?: string;
      [key: string]: unknown;
    }) => {
      return createReportAsync({
        servicesManager,
        getReport: () => commandsManager.runCommand('storeSegmentation', args),
        reportType: 'Segmentation',
      });
    },

    setSegmentationStyleCommand: ({ type, key, value }) => setStyleForTypes(type, { [key]: value }),

    deleteSegmentCommand: ({ segmentationId, segmentIndex, viewportId }) =>
      segmentationService.removeSegment(segmentationId, segmentIndex, {
        viewportId: paneId(viewportId),
      }),

    /** Delete the live segmentation everywhere. Its archive row can be opened again. */
    deleteSegmentationCommand: async ({
      segmentationId,
      viewportId,
    }: {
      segmentationId: string;
      viewportId?: string;
    }) => {
      const id = paneId(viewportId);
      if (!(await confirmDelete(segmentationId, id))) {
        return false;
      }
      const paneIds = Array.from(viewportGridService.getState().viewports.keys()) as string[];
      const editing = paneIds.filter(
        id => segmentationService.getActiveSegmentation(id)?.segmentationId === segmentationId
      );
      if (!segmentationService.remove(segmentationId, id)) {
        return false;
      }
      forgetInPanes(viewportGridService, segmentationId);
      for (const id of editing) {
        const next = findEditableInPane(segmentationService, id, { except: segmentationId });
        if (next) {
          segmentationService.setActiveSegmentation(id, next);
        }
      }
      return true;
    },

    /**
     * Leaves a segmentation out of one pane, the given or active one. The data
     * and the other panes keep it; Add to Viewport shows it again.
     */
    removeSegmentationFromViewportCommand: ({
      segmentationId,
      viewportId,
    }: {
      segmentationId: string;
      viewportId?: string;
    }) => removeFromPane(loadServices, paneId(viewportId), segmentationId),

    /** Shows a segmentation in one pane again after Remove from Viewport. */
    addSegmentationToViewportCommand: ({
      segmentationId,
      viewportId,
    }: {
      segmentationId: string;
      viewportId?: string;
    }) => showInPane(loadServices, paneId(viewportId), segmentationId),

    /** Load a stored SEG, RTSTRUCT or measurement SR from the viewport or the panel. */
    loadOpenedCommand: async (options: LoadOpenedOptions): Promise<LoadOpenedResult> => {
      let result: LoadOpenedResult;
      try {
        result = await loadOpened(
          loadServices,
          report => commandsManager.runCommand('editStructuredReport', report),
          options
        );
      } catch (error) {
        result = { status: 'rejected', reason: (error as Error)?.message ?? String(error) };
      }
      if (result.status === 'rejected') {
        uiNotificationService.show({
          title: i18n.t('Common:Load'),
          message: result.reason,
          type: 'warning',
        });
      }
      return result;
    },

    toggleRenderInactiveSegmentationsCommand: ({ viewportId }: { viewportId?: string } = {}) => {
      const id = paneId(viewportId);
      segmentationService.setRenderInactiveSegmentations(
        id,
        !segmentationService.getRenderInactiveSegmentations(id)
      );
    },

    editSegmentLabel: async ({ segmentationId, segmentIndex, viewportId }) => {
      const id = paneId(viewportId);
      const segment = segmentationService.getSegmentation(segmentationId)?.segments[segmentIndex];
      if (
        !segment ||
        !segmentationService.checkAccess('edit', { segmentationId, segmentIndex }, id).allowed
      ) {
        return false;
      }
      const { label: previous, segmentUID } = segment;
      const label = await callInputDialog({
        uiDialogService,
        title: i18n.t('Tools:Edit Segment Label'),
        placeholder: i18n.t('Tools:Enter new label'),
        defaultValue: segment.label,
      });
      const current = segmentationService.getSegmentation(segmentationId)?.segments[segmentIndex];
      if (
        typeof label !== 'string' ||
        label === previous ||
        !current ||
        current.label !== previous ||
        current.segmentUID !== segmentUID
      ) {
        return false;
      }
      return segmentationService.setSegmentLabel(segmentationId, segmentIndex, label, id);
    },

    editSegmentationLabel: async ({ segmentationId, viewportId }) => {
      const id = paneId(viewportId);
      const segmentation = segmentationService.getSegmentation(segmentationId);
      if (
        !segmentation ||
        !segmentationService.checkAccess('edit', { segmentationId }, id).allowed
      ) {
        return false;
      }
      const previous = segmentation.label;
      const label = await callInputDialog({
        uiDialogService,
        title: i18n.t('Tools:Edit Segmentation Label'),
        placeholder: i18n.t('Tools:Enter new label'),
        defaultValue: segmentation.label,
      });
      if (
        typeof label !== 'string' ||
        label === previous ||
        segmentationService.getSegmentation(segmentationId)?.label !== previous
      ) {
        return false;
      }
      return segmentationService.setSegmentationLabel(segmentationId, label, id);
    },

    editSegmentColor: ({ segmentationId, segmentIndex, viewportId }) => {
      const id = paneId(viewportId);
      const color = segmentationService.getSegmentColor(id, segmentationId, segmentIndex);
      if (!color) {
        return;
      }
      uiDialogService.show({
        id: 'segment-color-' + segmentationId + '-' + segmentIndex,
        content: colorPickerDialog,
        title: i18n.t('Tools:Segment Color'),
        contentProps: {
          value: { r: color[0], g: color[1], b: color[2], a: color[3] / 255.0 },
          onSave: ({ r, g, b, a }) => {
            segmentationService.setSegmentColor(id, segmentationId, segmentIndex, [
              r,
              g,
              b,
              a * 255.0,
            ]);
          },
        },
      });
    },

    getRenderInactiveSegmentations: ({ viewportId }: { viewportId?: string } = {}) =>
      segmentationService.getRenderInactiveSegmentations(paneId(viewportId)),

    /** Adds a segment to the segmentation the pane edits. */
    addNewSegment: ({ viewportId }: { viewportId?: string } = {}) => {
      const active = segmentationService.getActiveSegmentation(paneId(viewportId));
      if (active) {
        return segmentationService.addSegment(active.segmentationId, {}, paneId(viewportId));
      }
    },

    /**
     * Makes the pane edit a segmentation of the representation a tool draws:
     * the edit target when it is of that type, else the first editable one of
     * that type the pane lists. Nothing changes when the pane has none.
     */
    activateSelectedSegmentationOfType: ({
      segmentationRepresentationType,
      viewportId,
    }: {
      segmentationRepresentationType: string;
      viewportId?: string;
    }) => {
      const id = paneId(viewportId);
      if (!id) {
        return;
      }
      const rows = segmentationService.getSegmentationRepresentations(id);
      if (rows.some(row => row.active && row.type === segmentationRepresentationType)) {
        return;
      }
      const next =
        findEditableInPane(segmentationService, id, { type: segmentationRepresentationType }) ??
        rows.find(row => row.type === segmentationRepresentationType)?.segmentationId;
      if (next) {
        segmentationService.setActiveSegmentation(id, next);
      }
    },
  };

  const definitions = {
    createLabelmapForViewport: { commandFn: actions.createLabelmapForViewport },
    createContourForViewport: { commandFn: actions.createContourForViewport },
    setActiveSegmentation: { commandFn: actions.setActiveSegmentation },
    addSegment: { commandFn: actions.addSegmentCommand },
    setActiveSegmentAndCenter: { commandFn: actions.setActiveSegmentAndCenterCommand },
    toggleSegmentVisibility: { commandFn: actions.toggleSegmentVisibilityCommand },
    toggleSegmentLock: { commandFn: actions.toggleSegmentLockCommand },
    toggleSegmentationVisibility: { commandFn: actions.toggleSegmentationVisibilityCommand },
    saveSegmentation: { commandFn: actions.saveSegmentationCommand },
    setSegmentationStyle: { commandFn: actions.setSegmentationStyleCommand },
    deleteSegment: { commandFn: actions.deleteSegmentCommand },
    deleteSegmentation: { commandFn: actions.deleteSegmentationCommand },
    removeSegmentationFromViewport: { commandFn: actions.removeSegmentationFromViewportCommand },
    addSegmentationToViewport: { commandFn: actions.addSegmentationToViewportCommand },
    loadOpened: { commandFn: actions.loadOpenedCommand },
    toggleRenderInactiveSegmentations: {
      commandFn: actions.toggleRenderInactiveSegmentationsCommand,
    },
    setFillAlpha: { commandFn: createSetStyleCommand('fillAlpha') },
    setOutlineWidth: { commandFn: createSetStyleCommand('outlineWidth') },
    setRenderFill: { commandFn: createSetStyleCommand('renderFill') },
    setRenderFillInactive: { commandFn: createSetStyleCommand('renderFillInactive') },
    setRenderOutline: { commandFn: createSetStyleCommand('renderOutline') },
    setRenderOutlineInactive: { commandFn: createSetStyleCommand('renderOutlineInactive') },
    setFillAlphaInactive: { commandFn: createSetStyleCommand('fillAlphaInactive') },
    editSegmentLabel: { commandFn: actions.editSegmentLabel },
    editSegmentationLabel: { commandFn: actions.editSegmentationLabel },
    editSegmentColor: { commandFn: actions.editSegmentColor },
    getRenderInactiveSegmentations: { commandFn: actions.getRenderInactiveSegmentations },
    interpolateLabelmap: actions.interpolateLabelmap,
    runSegmentBidirectional: actions.runSegmentBidirectional,
    updateSegmentBidirectional: actions.updateSegmentBidirectional,
    downloadCSVSegmentationReport: actions.downloadCSVSegmentationReport,
    addNewSegment: actions.addNewSegment,
    activateSelectedSegmentationOfType: actions.activateSelectedSegmentationOfType,
  };
  return { actions, definitions };
}
