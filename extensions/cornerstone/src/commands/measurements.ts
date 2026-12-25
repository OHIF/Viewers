import { getEnabledElement, utilities as csUtils } from '@cornerstonejs/core';
import { ToolGroupManager, utilities as cstUtils, annotation, context } from '@cornerstonejs/tools';
import { Types as OhifTypes, utils } from '@ohif/core';
import {
  callInputDialogAutoComplete,
  colorPickerDialog,
  callInputDialog,
} from '@ohif/extension-default';
import { getFirstAnnotationSelected } from '../utils/measurementServiceMappings/utils/selection';
import getActiveViewportEnabledElement from '../utils/getActiveViewportEnabledElement';
import { createMeasurementNavigator, viewReferenceOf } from '../utils/measurementNavigation';
import { CORNERSTONE_3D_TOOLS_SOURCE_NAME, CORNERSTONE_3D_TOOLS_SOURCE_VERSION } from '../enums';
import { toolNames } from '../initCornerstoneTools';
import isMeasurementTool from '../utils/isMeasurementTool';
import { isBidirectionalOutdated } from '../utils/outdatedBidirectionals';
import i18n from '@ohif/i18n';

type Measurement = OhifTypes.Measurement;
type MeasurementChanges = OhifTypes.MeasurementChanges;
type MeasurementCode = OhifTypes.MeasurementCode;

const history = csUtils.HistoryMemo.DefaultHistoryMemo;

/** Style fields that are annotation data, not presentation. */
const DATA_STYLE_KEYS = ['isOpenUShapeContour'];

/**
 * Converts a CSS color (hex or rgb/rgba string) or an RGB(A) array to the
 * { r, g, b, a } object shape the color picker dialog expects.
 */
function _cssColorToRgba(cssColor: unknown = ''): { r: number; g: number; b: number; a: number } {
  if (Array.isArray(cssColor)) {
    const [r = 255, g = 255, b = 0, a = 255] = cssColor as number[];
    return { r, g, b, a: cssColor.length > 3 ? a / 255 : 1 };
  }
  const text = String(cssColor);
  const rgbMatch = text.match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*([\d.]+)\s*)?\)/);
  if (rgbMatch) {
    return {
      r: Number(rgbMatch[1]),
      g: Number(rgbMatch[2]),
      b: Number(rgbMatch[3]),
      a: rgbMatch[4] !== undefined ? Number(rgbMatch[4]) : 1,
    };
  }
  return { r: 255, g: 255, b: 0, ...csUtils.color.hexToRgb(text), a: 1 };
}

/** A code as the SR adapters write it, from a `ref` of `designator:value`. */
function normalizeCode(code: MeasurementCode, label?: string): MeasurementCode {
  if (!code.ref || code.CodeValue) {
    return code;
  }
  const split = code.ref.indexOf(':');
  return {
    ...code,
    CodeValue: code.ref.substring(split + 1),
    CodeMeaning: code.text || label,
    CodingSchemeDesignator: code.ref.substring(0, split),
  };
}

/** Whether it is a line of a segment that changed since. Another source can use the same UID. */
const isOutdated = ({ uid, source }: Measurement) =>
  source.name === CORNERSTONE_3D_TOOLS_SOURCE_NAME &&
  source.version === CORNERSTONE_3D_TOOLS_SOURCE_VERSION &&
  isBidirectionalOutdated(uid);

/** Runs edits as one undo step. */
function asOneStep<T>(run: () => T): T {
  history.startGroupRecording();
  try {
    return run();
  } finally {
    history.endGroupRecording();
  }
}

export default function measurementsCommands({
  servicesManager,
  commandsManager,
}: OhifTypes.Extensions.ExtensionParams) {
  const {
    viewportGridService,
    uiDialogService,
    uiNotificationService,
    cornerstoneViewportService,
    measurementService,
    customizationService,
  } = servicesManager.services;

  const navigator = createMeasurementNavigator({ cornerstoneViewportService, viewportGridService });

  const actions = {
    /**
     * Shows a measurement: selects it, turns a pane that can show it to it,
     * or opens its display set at it in a pane. Resolves with what happened;
     * a newer jump supersedes one that waits for its pane.
     */
    jumpToMeasurementViewport: ({
      annotationUID,
      measurement,
      viewportId,
    }: {
      viewportId?: string;
      annotationUID?: string;
      measurement?: Measurement;
    }) => {
      const uid = annotationUID ?? measurement?.uid;
      const record = uid ? annotation.state.getAnnotation(uid) : undefined;
      if (record) {
        annotation.selection.setAnnotationSelected(uid, true);
      }
      const reference = viewReferenceOf(
        (record?.metadata ?? measurement?.metadata) as Record<string, unknown>
      );
      return navigator.navigate({
        activeViewportId: viewportId,
        annotationUID: uid,
        collectionId:
          measurement?.collectionId ??
          (uid && measurementService.getMeasurement(uid)?.collectionId),
        points: measurement?.points ?? record?.data?.handles?.points,
        reference,
        displaySetId: measurement?.displaySetInstanceUID ?? reference?.displaySetId,
      });
    },

    /**
     * Generates the selector props for the context menu, specific to
     * the cornerstone viewport, and then runs the context menu.
     */
    showCornerstoneContextMenu: options => {
      const viewport = getActiveViewportEnabledElement(viewportGridService)?.viewport;
      if (!viewport) {
        return;
      }
      const { element } = viewport;

      const optionsToUse = { ...options, element };
      const { useSelectedAnnotation, nearbyToolData, event } = optionsToUse;

      // This code is used to invoke the context menu via keyboard shortcuts
      if (useSelectedAnnotation && !nearbyToolData) {
        const firstAnnotationSelected = getFirstAnnotationSelected(element);
        // filter by allowed selected tools from config property (if there is any)
        const isToolAllowed =
          !optionsToUse.allowedSelectedTools ||
          optionsToUse.allowedSelectedTools.includes(firstAnnotationSelected?.metadata?.toolName);
        if (isToolAllowed) {
          optionsToUse.nearbyToolData = firstAnnotationSelected;
        } else {
          return;
        }
      }

      const annotationUID = optionsToUse.nearbyToolData?.annotationUID;
      if (annotationUID) {
        const display = context.forViewport(viewport);
        const target = { annotationUID };
        if (!display.inspect(target)?.visible || !display.check('edit', target).allowed) {
          return;
        }
      }
      optionsToUse.defaultPointsPosition = [];

      // TODO - make the selectorProps richer by including the study metadata and display set.
      optionsToUse.selectorProps = {
        toolName: optionsToUse.nearbyToolData?.metadata?.toolName,
        value: optionsToUse.nearbyToolData,
        uid: optionsToUse.nearbyToolData?.annotationUID,
        nearbyToolData: optionsToUse.nearbyToolData,
        event,
        ...optionsToUse.selectorProps,
      };

      commandsManager.run(options, optionsToUse);
    },

    getNearbyToolData({ nearbyToolData, element, canvasCoordinates }) {
      return nearbyToolData ?? cstUtils.getAnnotationNearPoint(element, canvasCoordinates);
    },

    getNearbyAnnotation({ element, canvasCoordinates }) {
      const nearbyToolData = actions.getNearbyToolData({
        nearbyToolData: null,
        element,
        canvasCoordinates,
      });

      const name = nearbyToolData?.metadata?.toolName;
      const enabled = getEnabledElement(element);
      if (!name || !enabled) {
        return null;
      }
      const { renderingEngineId, viewportId } = enabled;
      const group = ToolGroupManager.getToolGroupForViewport(viewportId, renderingEngineId);
      return isMeasurementTool(name, group?.getToolInstance(name)?.constructor)
        ? nearbyToolData
        : null;
    },

    /**
     * Asks for the label of a measurement and sets it, as one undoable edit.
     * A locked or protected measurement keeps its label.
     */
    _handleMeasurementLabelDialog: async uid => {
      const labelConfig = customizationService.getCustomization('measurementLabels');
      const renderContent = customizationService.getCustomization('ui.labellingComponent');
      const measurement = measurementService.getMeasurement(uid);

      if (!measurement || measurement.isReadOnly || measurement.isLocked) {
        return;
      }

      if (!labelConfig) {
        const label = await callInputDialog({
          uiDialogService,
          title: i18n.t('Tools:Edit Measurement Label'),
          placeholder: measurement.label || i18n.t('Tools:Enter new label'),
          defaultValue: measurement.label,
        });

        if (label !== undefined && label !== null) {
          measurementService.update(uid, { label });
        }
        return;
      }

      // The dialog only reads the label: the edit below records the undo step.
      const val = await callInputDialogAutoComplete({
        measurement: { label: measurement.label },
        uiDialogService,
        labelConfig,
        renderContent,
      });

      if (typeof val === 'string') {
        measurementService.update(uid, { label: val });
      }
    },

    /**
     * Show the measurement labelling input dialog and update the label
     * on the measurement with a response if not cancelled.
     */
    setMeasurementLabel: async ({ uid }) => {
      await actions._handleMeasurementLabelDialog(uid);
    },

    renameMeasurement: async ({ uid }) => {
      await actions._handleMeasurementLabelDialog(uid);
    },

    /**
     * Sets the finding, a finding site or the label of a measurement, as one
     * undoable edit, and the style of its code.
     *
     * @param props.code - a coding scheme value from DICOM: CodeValue,
     *   CodingSchemeDesignator, CodeMeaning, or `ref` as `<designator>:<codeValue>`;
     *   `type` (default `finding`) replaces the code of that type, `style` styles the
     *   measurement. Null removes the finding.
     * @param props.uid - the measurement UID
     * @param props.label - the text of the code; not the measurement label
     * @param props.textLabel - the measurement label; null clears it
     * @returns whether anything changed
     */
    updateMeasurement: props => {
      const { code, uid, textLabel, label } = props;
      const measurement = measurementService.getMeasurement(uid);
      if (!measurement) {
        console.warn('No measurement found to update', uid);
        return false;
      }

      const changes: MeasurementChanges = {};
      if (textLabel !== undefined) {
        changes.label = textLabel ?? '';
      }
      let codeStyle;
      if (code === null) {
        changes.finding = null;
      } else if (code !== undefined) {
        const normalized = normalizeCode(code, label);
        const measurementKey = normalized.type || 'finding';
        codeStyle = normalized.style;
        if (measurementKey === 'finding') {
          changes.finding = normalized;
        } else {
          changes.findingSites = [
            ...(measurement.findingSites ?? []).filter(site => site?.type !== measurementKey),
            normalized,
          ];
        }
      }

      const style =
        props.style ??
        codeStyle ??
        (changes.finding ?? measurement.finding)?.style ??
        (changes.findingSites ?? measurement.findingSites)?.find(site => site?.style)?.style;

      return asOneStep(() => {
        let changed = Object.keys(changes).length ? measurementService.update(uid, changes) : false;
        if (style) {
          changed = applyStyle(uid, measurement.toolName, style) || changed;
        }
        return changed;
      });
    },

    /**
     * Opens a color picker for the measurement and applies the chosen color
     * to the annotation and its text, in every pane that inherits it.
     */
    changeMeasurementColor: ({ uid }) => {
      const handle = annotation.get(uid);
      if (!handle) {
        console.warn('No measurement found to change color', uid);
        return;
      }

      const currentColor = handle.display.getStyle()?.color;

      uiDialogService.show({
        id: 'measurement-color-' + uid,
        content: colorPickerDialog,
        title: i18n.t('Tools:Measurement Color'),
        contentProps: {
          value: _cssColorToRgba(currentColor),
          onSave: newRgbaColor => {
            const { r, g, b, a = 1 } = newRgbaColor;
            const cssColor = `rgba(${r}, ${g}, ${b}, ${a})`;
            // The live handle of this lifetime: a replacement with the same
            // uid keeps its own color.
            handle.display.setStyle({
              color: cssColor,
              colorHighlighted: cssColor,
              colorSelected: cssColor,
              colorLocked: cssColor,
              textBoxColor: cssColor,
              textBoxColorHighlighted: cssColor,
              textBoxColorSelected: cssColor,
              textBoxColorLocked: cssColor,
            });
          },
        },
      });
    },

    /**
     * Records the instance that the given measurements were just stored as, so
     * that storing them again offers to extend that series rather than creating
     * another one. The predecessor stays on the annotation, which the
     * measurement is read from.
     *
     * @param props.measurements - the measurements that were stored
     * @param props.predecessorImageId - imageId of the instance they were stored as
     * @returns the number of measurements the predecessor was recorded on
     */
    recordMeasurementsPredecessor: ({ measurements = [], predecessorImageId }) => {
      if (!predecessorImageId) {
        return 0;
      }

      let recorded = 0;
      for (const { uid } of measurements) {
        const record = uid ? annotation.state.getAnnotation(uid) : undefined;
        if (record) {
          (record as { predecessorImageId?: string }).predecessorImageId = predecessorImageId;
          recorded++;
        }
      }
      return recorded;
    },

    /**
     * Jumps to the specified (by uid) measurement in the active viewport.
     * Selection lives on the Cornerstone annotation.
     */
    jumpToMeasurement: ({ uid }) => {
      if (!uid) {
        return;
      }
      measurementService.jumpToMeasurement(viewportGridService.getActiveViewportId(), uid);
    },

    /** Deletes measurements as one undoable user edit. Locked ones stay. */
    removeMeasurement: ({ uid }) => {
      return Array.isArray(uid)
        ? measurementService.removeMany(uid)
        : measurementService.remove(uid);
    },

    toggleLockMeasurement: ({ uid }) => {
      const uids = Array.isArray(uid) ? uid : [uid];
      return asOneStep(() =>
        uids
          .map(item => measurementService.toggleLockMeasurement(item))
          .reduce((changed, next) => changed || next, false)
      );
    },

    toggleVisibilityMeasurement: ({ uid, items, visibility }) => {
      if (visibility === undefined && items?.length) {
        visibility = !items[0].isVisible;
      }
      if (Array.isArray(uid)) {
        return measurementService.toggleVisibilityMeasurementMany(uid, visibility);
      }
      return measurementService.toggleVisibilityMeasurement(uid, visibility);
    },

    /**
     * Downloads the CSV report of the measurements. When the segment of one of them
     * changed since it was measured, there is no file, and the reader is told why.
     */
    downloadCSVMeasurementsReport: ({ measurementFilter }) => {
      const measurements = measurementService.getMeasurements(measurementFilter);
      if (measurements.some(isOutdated)) {
        uiNotificationService.show({
          id: 'measurements-export-outdated',
          title: i18n.t('MeasurementTable:Export unavailable'),
          message: i18n.t(
            'MeasurementTable:A segment changed. Select the outdated measurement and update it before exporting.'
          ),
          type: 'warning',
          duration: 8000,
          // The default hides the answer to a second click for a while.
          allowDuplicates: true,
        });
        return;
      }
      utils.downloadCSVReport(measurements);
    },

    /**
     * Asks for the text of an arrow. A drawing that Cornerstone cancels while
     * the dialog is open closes it: its late reply would create nothing.
     */
    arrowTextCallback: async ({ callback, data, eventDetails }) => {
      const labelConfig = customizationService.getCustomization('measurementLabels');
      const renderContent = customizationService.getCustomization('ui.labellingComponent');
      const signal: AbortSignal | undefined = eventDetails?.signal;
      // The native drawing stays pending until its callback runs. Returning
      // undefined cancels a new drawing and leaves an existing label unchanged.
      const current = data?.data?.label ?? '';
      let value: string | undefined;
      try {
        value = labelConfig
          ? await callInputDialogAutoComplete({
              measurement: { label: current },
              uiDialogService,
              labelConfig,
              renderContent,
              signal,
            })
          : await callInputDialog({
              uiDialogService,
              title: i18n.t('Tools:Edit Arrow Text'),
              placeholder: current || i18n.t('Tools:Enter new text'),
              defaultValue: current,
              signal,
            });
      } finally {
        if (!signal?.aborted) {
          callback?.(value);
        }
      }
    },

    /**
     * The Delete key: removes the last point of a drawing in progress, else
     * deletes the selected measurements as one undoable edit.
     */
    deleteActiveAnnotation: () => {
      const viewport = getActiveViewportEnabledElement(viewportGridService)?.viewport;
      if (!viewport || annotation.removeLastPoint(viewport)) {
        return;
      }
      // Selection is shared across panes. Delete can affect only annotations
      // the active pane is displaying and permits the user to remove.
      const display = context.forViewport(viewport);
      const selected = annotation.selection.getAnnotationsSelected().filter(annotationUID => {
        const target = { annotationUID };
        return display.inspect(target)?.wouldDraw && display.check('delete', target).allowed;
      });
      if (selected.length) {
        measurementService.removeMany(selected);
      }
    },

    /** Makes the edits until `endRecordingForAnnotationGroup` one undo step. */
    startRecordingForAnnotationGroup: () => {
      history.startGroupRecording();
    },

    endRecordingForAnnotationGroup: () => {
      history.endGroupRecording();
    },
  };

  /** The style of a code on its measurement; a freehand ROI takes its contour shape. */
  function applyStyle(uid: string, toolName: string, style: Record<string, unknown>): boolean {
    const handle = annotation.get(uid);
    if (!handle) {
      return false;
    }
    const presentation = Object.fromEntries(
      Object.entries(style).filter(([key]) => !DATA_STYLE_KEYS.includes(key))
    ) as Parameters<typeof handle.display.setStyle>[0];
    // Keep the dash of a selected measurement.
    presentation.lineDashSelected ??= presentation.lineDash;
    let changed = false;
    try {
      changed = handle.display.setStyle(presentation);
    } catch (error) {
      console.warn('The measurement style was not applied', error);
    }
    if (toolName === toolNames.PlanarFreehandROI) {
      changed =
        annotation.state.updateAnnotationData(
          uid,
          { isOpenUShapeContour: !!style.isOpenUShapeContour },
          { recordHistory: true }
        ) || changed;
    }
    return changed;
  }

  const definitions = {
    // The command here is to show the viewer context menu, as being the
    // context menu
    showCornerstoneContextMenu: {
      commandFn: actions.showCornerstoneContextMenu,
      options: {
        menuCustomizationId: 'measurementsContextMenu',
        commands: [
          {
            commandName: 'showContextMenu',
          },
        ],
      },
    },

    getNearbyToolData: {
      commandFn: actions.getNearbyToolData,
    },

    getNearbyAnnotation: {
      commandFn: actions.getNearbyAnnotation,
      storeContexts: [],
      options: {},
    },

    setMeasurementLabel: {
      commandFn: actions.setMeasurementLabel,
    },

    renameMeasurement: {
      commandFn: actions.renameMeasurement,
    },

    updateMeasurement: {
      commandFn: actions.updateMeasurement,
    },

    changeMeasurementColor: {
      commandFn: actions.changeMeasurementColor,
    },

    jumpToMeasurement: actions.jumpToMeasurement,

    recordMeasurementsPredecessor: {
      commandFn: actions.recordMeasurementsPredecessor,
    },

    removeMeasurement: {
      commandFn: actions.removeMeasurement,
    },

    toggleLockMeasurement: {
      commandFn: actions.toggleLockMeasurement,
    },

    toggleVisibilityMeasurement: {
      commandFn: actions.toggleVisibilityMeasurement,
    },

    downloadCSVMeasurementsReport: {
      commandFn: actions.downloadCSVMeasurementsReport,
    },

    arrowTextCallback: {
      commandFn: actions.arrowTextCallback,
    },

    deleteActiveAnnotation: {
      commandFn: actions.deleteActiveAnnotation,
    },

    startRecordingForAnnotationGroup: actions.startRecordingForAnnotationGroup,

    endRecordingForAnnotationGroup: actions.endRecordingForAnnotationGroup,

    jumpToMeasurementViewport: actions.jumpToMeasurementViewport,
  };
  return { actions, definitions };
}
