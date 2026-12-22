import {
  display as cstDisplay,
  segmentation as cstSegmentation,
  utilities as cstUtils,
  SplineContourSegmentationTool,
} from '@cornerstonejs/tools';
import * as cornerstoneTools from '@cornerstonejs/tools';
import type { Types as csTypes } from '@cornerstonejs/core';
import { ONNXSegmentationController } from '@cornerstonejs/ai';
import { Types as OhifTypes } from '@ohif/core';
import i18n from '@ohif/i18n';
import { toolNames } from '../initCornerstoneTools';

const { add, intersect, subtract, xor, copy, LogicalOperation } = cstUtils.contourSegmentation;
type SegmentInfo = cstUtils.contourSegmentation.SegmentInfo;
type OperatorOptions = cstUtils.contourSegmentation.OperatorOptions;
const segmentationUtilities = cstSegmentation.utilities;

const { segmentation: segmentationUtils } = cstUtils;

type ToolInstance = { toolName: string; configuration: Record<string, unknown> };

const getLabelmapTools = ({ toolGroupService }) => {
  const labelmapTools = [];
  const toolGroupIds = toolGroupService.getToolGroupIds();
  toolGroupIds.forEach(toolGroupId => {
    const toolGroup = cornerstoneTools.ToolGroupManager.getToolGroup(toolGroupId);
    const tools = toolGroup.getToolInstances();
    // tools is an object with toolName as the key and tool as the value
    Object.keys(tools).forEach(toolName => {
      const tool = tools[toolName];
      if (tool instanceof cornerstoneTools.LabelmapBaseTool) {
        labelmapTools.push(tool);
      }
    });
  });
  return labelmapTools;
};

const segmentAI = new ONNXSegmentationController({
  autoSegmentMode: true,
  models: {
    sam_b: [
      {
        name: 'sam-b-encoder',
        url: 'https://huggingface.co/schmuell/sam-b-fp16/resolve/b64d0347d4d2cafd9a4e43b38853d6b5daa319fb/sam_vit_b_01ec64.encoder-fp16.onnx',
        size: 180,
        key: 'encoder',
      },
      {
        name: 'sam-b-decoder',
        url: 'https://huggingface.co/schmuell/sam-b-fp16/resolve/b64d0347d4d2cafd9a4e43b38853d6b5daa319fb/sam_vit_b_01ec64.decoder.onnx',
        size: 17,
        key: 'decoder',
      },
    ],
  },
  modelName: 'sam_b',
});

let segmentAIModelLoaded = false;

/** The brush that the AI assist drives. */
const AI_BRUSH_TOOL_NAME = 'CircularBrushForAutoSegmentAI';

export default function segmentationToolsCommands({
  servicesManager,
  commandsManager,
}: OhifTypes.Extensions.ExtensionParams) {
  const {
    viewportGridService,
    toolbarService,
    toolGroupService,
    cornerstoneViewportService,
    segmentationService,
  } = servicesManager.services;

  /** The live Cornerstone viewport of a pane, the active one by default. */
  function paneViewport(viewportId = viewportGridService.getActiveViewportId()) {
    const viewport = viewportId
      ? cornerstoneViewportService.getCornerstoneViewport(viewportId)
      : undefined;
    return viewport && !viewport.isDestroyed ? viewport : undefined;
  }

  /** The active pane first, then the other panes of the grid. */
  function panesActiveFirst(): csTypes.IViewport[] {
    const active = viewportGridService.getActiveViewportId();
    const ids = Array.from(viewportGridService.getState().viewports.keys());
    return [active, ...ids.filter(id => id !== active)].map(id => paneViewport(id)).filter(Boolean);
  }

  /** The selected segment of the active pane's edit target, and the pane. */
  function activeSegmentTarget() {
    const viewportId = viewportGridService.getActiveViewportId();
    const segmentationId = segmentationService.getActiveSegmentation(viewportId)?.segmentationId;
    const segmentIndex = segmentationService.getActiveSegment(viewportId)?.segmentIndex;
    if (!segmentationId || !segmentIndex) {
      return undefined;
    }
    return { segmentationId, segmentIndex, viewport: paneViewport(viewportId) };
  }

  function render() {
    cornerstoneViewportService.getRenderingEngine()?.render();
  }

  // AI assist follows the active pane while it is on.
  let aiViewport: csTypes.IViewport | undefined;
  let aiSubscriptions: { unsubscribe: () => void }[] = [];

  function connectAI(viewport: csTypes.IViewport | undefined) {
    if (!viewport || viewport === aiViewport) {
      return;
    }
    aiViewport = viewport;
    segmentAI.initViewport(viewport);
  }

  /** Whether a tool group still has the AI brush: not after the mode that had it ends. */
  function hasAIBrush() {
    return toolGroupService
      .getToolGroupIds()
      .some(id =>
        cornerstoneTools.ToolGroupManager.getToolGroup(id)?.hasTool?.(AI_BRUSH_TOOL_NAME)
      );
  }

  function followActivePane() {
    if (aiSubscriptions.length) {
      return;
    }
    const reconnect = () => {
      if (!segmentAI.enabled) {
        return;
      }
      if (!hasAIBrush()) {
        // The mode that turned it on ended: turn it off rather than run unseen.
        segmentAI.enabled = false;
        stopFollowingActivePane();
        return;
      }
      connectAI(paneViewport());
    };
    aiSubscriptions = [
      viewportGridService.subscribe(
        viewportGridService.EVENTS.ACTIVE_VIEWPORT_ID_CHANGED,
        reconnect
      ),
    ];
    const dataChanged = cornerstoneViewportService.EVENTS?.VIEWPORT_DATA_CHANGED;
    if (dataChanged) {
      aiSubscriptions.push(cornerstoneViewportService.subscribe(dataChanged, reconnect));
    }
  }

  function stopFollowingActivePane() {
    aiSubscriptions.forEach(subscription => subscription.unsubscribe());
    aiSubscriptions = [];
    if (aiViewport && !aiViewport.isDestroyed) {
      segmentAI.disconnectViewport(aiViewport);
    }
    aiViewport = undefined;
  }

  function _handleBrushSizeAction(action: 'increase' | 'decrease') {
    const toolGroupIds = toolGroupService.getToolGroupIds();
    if (!toolGroupIds?.length) {
      return;
    }

    for (const toolGroupId of toolGroupIds) {
      const brushSize = segmentationUtils.getBrushSizeForToolGroup(toolGroupId);

      const newBrushSize = action === 'increase' ? brushSize + 3 : brushSize - 3;

      if (brushSize) {
        segmentationUtils.setBrushSizeForToolGroup(toolGroupId, newBrushSize);

        toolbarService.refreshToolbarState({ toolGroupId });
      }
    }
  }

  /**
   * Accepts or rejects the pending preview of the active pane's edit target
   * (a brush preview, a region grow, an AI prediction), through Cornerstone's
   * preview of the pane, which rechecks the pane's access. A pane without a
   * preview passes to the next one, so a preview left in another pane is
   * still resolved.
   */
  function resolvePreviews(action: 'accept' | 'reject'): boolean {
    let resolved = false;
    for (const viewport of panesActiveFirst()) {
      const preview = cstSegmentation.getPreview(viewport);
      if (preview) {
        resolved = preview[action]() || resolved;
      }
    }
    return resolved;
  }

  const actions = {
    toggleSegmentPreviewEdit: ({ toggle }) => {
      let labelmapTools = getLabelmapTools({ toolGroupService });
      labelmapTools = labelmapTools.filter(tool => !tool.toolName.includes('Eraser'));
      labelmapTools.forEach(tool => {
        tool.configuration = {
          ...tool.configuration,
          preview: {
            ...tool.configuration.preview,
            enabled: toggle,
          },
        };
      });
    },

    toggleSegmentSelect: ({ toggle }) => {
      const toolGroupIds = toolGroupService.getToolGroupIds();
      toolGroupIds.forEach(toolGroupId => {
        const toolGroup = cornerstoneTools.ToolGroupManager.getToolGroup(toolGroupId);
        if (toggle) {
          toolGroup.setToolActive(cornerstoneTools.SegmentSelectTool.toolName);
        } else {
          toolGroup.setToolDisabled(cornerstoneTools.SegmentSelectTool.toolName);
        }
      });
    },

    toggleSegmentLabel: ({ enabled }: { enabled?: boolean }) => {
      const toolName = cornerstoneTools.SegmentLabelTool.toolName;
      const toolGroupIds = toolGroupService.getToolGroupIds();

      const isToolOn = toolGroupIds.some(toolGroupId => {
        const toolGroup = cornerstoneTools.ToolGroupManager.getToolGroup(toolGroupId);
        const mode = toolGroup.getToolInstance(toolName)?.mode;
        return mode === 'Active';
      });

      const enableTool = enabled !== undefined ? enabled : !isToolOn;

      toolGroupIds.forEach(toolGroupId => {
        const toolGroup = cornerstoneTools.ToolGroupManager.getToolGroup(toolGroupId);
        if (enableTool) {
          toolGroup.setToolActive(toolName);
        } else {
          toolGroup.setToolDisabled(toolName);
        }
      });
    },

    /**
     * Used to sync the apps initial state with the config file settings.
     *
     * Will mutate the tools object of the given tool group and add the segmentLabelTool to the proper place.
     *
     * Use it before initializing the toolGroup with the tools.
     */
    initializeSegmentLabelTool: ({ tools }) => {
      const { customizationService } = servicesManager.services;
      const segmentLabelConfig = customizationService.getCustomization(
        'segmentation.segmentLabel'
      ) as {
        enabledByDefault?: boolean;
        labelColor?: number[];
        hoverTimeout?: number;
        background?: string;
      };

      if (segmentLabelConfig?.enabledByDefault) {
        const activeTools = tools?.active ?? [];
        activeTools.push({
          toolName: toolNames.SegmentLabel,
          configuration: {
            hoverTimeout: segmentLabelConfig?.hoverTimeout ?? 1,
            color: segmentLabelConfig?.labelColor,
            background: segmentLabelConfig?.background,
          },
        });

        tools.active = activeTools;
        return tools;
      }

      const disabledTools = tools?.disabled ?? [];
      disabledTools.push({
        toolName: toolNames.SegmentLabel,
        configuration: {
          hoverTimeout: segmentLabelConfig?.hoverTimeout ?? 1,
          color: segmentLabelConfig?.labelColor,
        },
      });
      tools.disabled = disabledTools;
      return tools;
    },

    toggleUseCenterSegmentIndex: ({ toggle }) => {
      let labelmapTools = getLabelmapTools({ toolGroupService });
      labelmapTools = labelmapTools.filter(tool => !tool.toolName.includes('Eraser'));
      labelmapTools.forEach(tool => {
        tool.configuration = {
          ...tool.configuration,
          useCenterSegmentIndex: toggle,
        };
      });
    },

    acceptPreview: () => resolvePreviews('accept'),

    rejectPreview: () => resolvePreviews('reject'),

    /**
     * Generic Escape handler. A single Escape press should discard whatever the
     * user has in progress, but that can be one of two unrelated things: a
     * provisional segmentation preview, or an annotation being drawn. Rather
     * than bind both `rejectPreview` and `cancelMeasurement` to `esc` (Mousetrap
     * keeps only one handler per key, so the second silently shadows the first),
     * this command orchestrates both single-purpose commands. Each is a no-op
     * when its state is not active, so running both is safe and order-independent.
     */
    cancelActiveOperation: () => {
      try {
        actions.rejectPreview();
      } catch (error) {
        console.debug('Error rejecting active preview', error);
      } finally {
        commandsManager.runCommand('cancelMeasurement');
      }
    },

    clearMarkersForMarkerLabelmap: () => {
      const viewport = paneViewport();
      const toolInstance = viewport
        ? cornerstoneTools.ToolGroupManager.getToolGroupForViewport(viewport.id)?.getToolInstance(
            'MarkerLabelmap'
          )
        : undefined;
      toolInstance?.clearMarkers(viewport);
    },

    interpolateScrollForMarkerLabelmap: () => {
      const viewport = paneViewport();
      const toolInstance = viewport
        ? cornerstoneTools.ToolGroupManager.getToolGroupForViewport(viewport.id)?.getToolInstance(
            'MarkerLabelmap'
          )
        : undefined;
      toolInstance?.interpolateScroll(viewport, 1);
    },

    /**
     * Turns the AI assisted brush on or off. While it is on, it predicts in
     * the active pane, into the pane's edit target, as a preview that Accept
     * and Reject resolve.
     */
    toggleLabelmapAssist: async () => {
      const enable = !segmentAI.enabled;
      segmentAI.enabled = enable;

      if (enable && !segmentAIModelLoaded) {
        await segmentAI.initModel();
        segmentAIModelLoaded = true;
      }

      const toolGroupIds = toolGroupService.getToolGroupIds();
      if (segmentAI.enabled) {
        commandsManager.runCommand('setToolActiveToolbar', {
          toolName: AI_BRUSH_TOOL_NAME,
          toolGroupIds: toolGroupIds,
        });
        connectAI(paneViewport());
        followActivePane();
      } else {
        toolGroupIds.forEach(toolGroupId => {
          const toolGroup = cornerstoneTools.ToolGroupManager.getToolGroup(toolGroupId);
          toolGroup.setToolPassive(AI_BRUSH_TOOL_NAME);
        });
        stopFollowingActivePane();
      }
    },

    setBrushSize: ({ value }) => {
      const brushSize = Number(value);

      toolGroupService.getToolGroupIds()?.forEach(toolGroupId => {
        segmentationUtils.setBrushSizeForToolGroup(toolGroupId, brushSize);
      });
    },

    setThresholdRange: ({
      value,
      toolNames = [
        'ThresholdCircularBrush',
        'ThresholdSphereBrush',
        'ThresholdCircularBrushDynamic',
        'ThresholdSphereBrushDynamic',
      ],
    }) => {
      const toolGroupIds = toolGroupService.getToolGroupIds();
      if (!toolGroupIds?.length) {
        return;
      }

      for (const toolGroupId of toolGroupIds) {
        const toolGroup = toolGroupService.getToolGroup(toolGroupId);
        toolNames?.forEach(toolName => {
          toolGroup.setToolConfiguration(toolName, {
            threshold: {
              range: value,
            },
          });
        });
      }
    },

    increaseBrushSize: () => {
      _handleBrushSizeAction('increase');
    },

    decreaseBrushSize: () => {
      _handleBrushSizeAction('decrease');
    },

    setDynamicCursorSizeForSculptorTool: ({ value: isDynamicCursorSize }) => {
      const viewportId = viewportGridService.getActiveViewportId();
      const toolGroup = toolGroupService.getToolGroupForViewport(viewportId);
      const sculptorToolInstance = toolGroup.getToolInstance(toolNames.SculptorTool);
      const oldConfiguration = sculptorToolInstance.configuration;

      sculptorToolInstance.configuration = {
        ...oldConfiguration,
        updateCursorSize: isDynamicCursorSize ? 'dynamic' : '',
      };
    },

    setInterpolationToolConfiguration: ({ value: interpolateContours, toolNames }) => {
      const viewportId = viewportGridService.getActiveViewportId();
      const toolGroup = toolGroupService.getToolGroupForViewport(viewportId);

      // Set the interpolation configuration for the active tool.
      const activeTool = toolGroupService.getActiveToolForViewport(viewportId);
      const interpolationConfig = {
        interpolation: {
          enabled: interpolateContours,
        },
      };
      toolGroup.setToolConfiguration(activeTool, interpolationConfig);

      // Now set the interpolation configuration for the other tools specified.
      if (toolNames) {
        Object.values(toolGroup.getToolInstances() as Record<string, ToolInstance>).forEach(
          toolInstance => {
            if (toolNames?.includes(toolInstance.toolName)) {
              toolGroup.setToolConfiguration(toolInstance.toolName, interpolationConfig);
            }
          }
        );
      }
    },

    setSimplifiedSplineForSplineContourSegmentationTool: ({ value: simplifiedSpline }) => {
      const viewportId = viewportGridService.getActiveViewportId();
      const toolGroup = toolGroupService.getToolGroupForViewport(viewportId);
      Object.values(toolGroup.getToolInstances()).forEach(toolInstance => {
        if (toolInstance instanceof SplineContourSegmentationTool) {
          const oldConfiguration = toolInstance.configuration;
          toolInstance.configuration = {
            ...oldConfiguration,
            simplifiedSpline,
          };
        }
      });
    },

    /** Removes the small contours of the selected segment, as one undo step. */
    removeSmallContours: ({ areaThreshold: threshold }) => {
      const target = activeSegmentTarget();
      if (!target) {
        return;
      }
      segmentationUtilities.removeContourIslands(target.segmentationId, target.segmentIndex, {
        threshold,
        viewport: target.viewport,
        recordHistory: true,
      });
      render();
    },

    applyLogicalContourOperation: ({
      segmentAInfo,
      segmentBInfo,
      resultSegmentInfo,
      logicalOperation,
    }: {
      segmentAInfo: SegmentInfo;
      segmentBInfo: SegmentInfo;
      resultSegmentInfo: OperatorOptions;
      logicalOperation: cstUtils.contourSegmentation.LogicalOperation;
    }) => {
      const options: OperatorOptions = {
        viewport: paneViewport(),
        recordHistory: true,
        ...resultSegmentInfo,
      };
      switch (logicalOperation) {
        case LogicalOperation.Union:
          return add(segmentAInfo, segmentBInfo, options);
        case LogicalOperation.Intersect:
          return intersect(segmentAInfo, segmentBInfo, options);
        case LogicalOperation.Subtract:
          return subtract(segmentAInfo, segmentBInfo, options);
        case LogicalOperation.XOR:
          return xor(segmentAInfo, segmentBInfo, options);
        default:
          throw new Error('Unsupported logical operation');
      }
    },

    /**
     * Copies a contour segment, into a new segment of its segmentation by
     * default, as one undo step. The new segment gets the next label and
     * color, and the source's statistics so that its center can be found.
     */
    copyContourSegment: ({
      sourceSegmentInfo,
      targetSegmentInfo,
    }: {
      sourceSegmentInfo: SegmentInfo;
      targetSegmentInfo?: SegmentInfo;
    }) => {
      const viewport = paneViewport();
      if (targetSegmentInfo) {
        return copy(sourceSegmentInfo, { ...targetSegmentInfo, viewport, recordHistory: true });
      }
      const { segmentationId } = sourceSegmentInfo;
      const segmentIndex = segmentationService.getNextAvailableSegmentIndex(segmentationId);
      if (segmentIndex === undefined) {
        return false;
      }
      return copy(sourceSegmentInfo, {
        segmentationId,
        segmentIndex,
        label: `${i18n.t('Segment')} ${segmentIndex}`,
        color: cstDisplay.defaultSegmentColor(segmentIndex),
        viewport,
        recordHistory: true,
      });
    },

    smoothContours: () => {
      const target = activeSegmentTarget();
      if (!target) {
        return;
      }
      segmentationUtilities.smoothContours(target.segmentationId, target.segmentIndex, {
        viewport: target.viewport,
        recordHistory: true,
      });
      render();
    },

    removeContourHoles: () => {
      const target = activeSegmentTarget();
      if (!target) {
        return;
      }
      segmentationUtilities.removeContourHoles(target.segmentationId, target.segmentIndex, {
        viewport: target.viewport,
        recordHistory: true,
      });
      render();
    },

    decimateContours: () => {
      const target = activeSegmentTarget();
      if (!target) {
        return;
      }
      segmentationUtilities.decimateContours(target.segmentationId, target.segmentIndex, {
        viewport: target.viewport,
        recordHistory: true,
      });
      render();
    },

    /** Turns the holes of the selected segment into a new segment of its own, as one undo step. */
    convertContourHoles: () => {
      const target = activeSegmentTarget();
      if (!target) {
        return;
      }
      const { segmentationId, segmentIndex, viewport } = target;
      const next = segmentationService.getNextAvailableSegmentIndex(segmentationId);
      if (next === undefined) {
        return false;
      }
      const created = segmentationUtilities.convertContourHoles({
        from: { segmentationId, segmentIndex },
        to: { segmentationId, segmentIndex: next },
        viewport,
        recordHistory: true,
      });
      render();
      return created;
    },
  };
  const definitions = {
    toggleSegmentPreviewEdit: actions.toggleSegmentPreviewEdit,

    toggleSegmentSelect: actions.toggleSegmentSelect,

    acceptPreview: actions.acceptPreview,

    rejectPreview: actions.rejectPreview,

    cancelActiveOperation: actions.cancelActiveOperation,

    toggleUseCenterSegmentIndex: actions.toggleUseCenterSegmentIndex,

    toggleLabelmapAssist: actions.toggleLabelmapAssist,

    interpolateScrollForMarkerLabelmap: actions.interpolateScrollForMarkerLabelmap,

    clearMarkersForMarkerLabelmap: actions.clearMarkersForMarkerLabelmap,

    setBrushSize: actions.setBrushSize,

    setThresholdRange: actions.setThresholdRange,

    increaseBrushSize: actions.increaseBrushSize,

    decreaseBrushSize: actions.decreaseBrushSize,

    toggleSegmentLabel: actions.toggleSegmentLabel,

    initializeSegmentLabelTool: actions.initializeSegmentLabelTool,

    setDynamicCursorSizeForSculptorTool: actions.setDynamicCursorSizeForSculptorTool,

    setSimplifiedSplineForSplineContourSegmentationTool:
      actions.setSimplifiedSplineForSplineContourSegmentationTool,

    removeSmallContours: actions.removeSmallContours,

    applyLogicalContourOperation: actions.applyLogicalContourOperation,

    copyContourSegment: actions.copyContourSegment,

    smoothContours: actions.smoothContours,

    removeContourHoles: actions.removeContourHoles,

    decimateContours: actions.decimateContours,

    convertContourHoles: actions.convertContourHoles,

    setInterpolationToolConfiguration: actions.setInterpolationToolConfiguration,
  };
  return { actions, definitions };
}
