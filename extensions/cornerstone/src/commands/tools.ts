import { utilities as csUtils } from '@cornerstonejs/core';
import {
  Enums,
  annotation,
  cancelActiveManipulations,
  context,
  type Types,
} from '@cornerstonejs/tools';
import { Types as OhifTypes } from '@ohif/core';
import { toggleSynchronization } from '../utils/toggleSynchronization';
import getActiveViewportEnabledElement from '../utils/getActiveViewportEnabledElement';

const { DefaultHistoryMemo } = csUtils.HistoryMemo;

export default function toolsCommands({ servicesManager }: OhifTypes.Extensions.ExtensionParams) {
  const { viewportGridService, toolGroupService, cornerstoneViewportService } =
    servicesManager.services;

  function _getActiveViewportToolGroupId() {
    const viewportId = viewportGridService.getActiveViewportId();
    const toolGroup = viewportId && toolGroupService.getToolGroupForViewport(viewportId);
    return toolGroup?.id;
  }

  function _usesPrimaryActivation(bindings) {
    if (!bindings?.length) {
      return true;
    }

    return bindings.some(
      binding =>
        binding.mouseButton === Enums.MouseBindings.Primary &&
        binding.modifierKey == null &&
        binding.numTouchPoints == null
    );
  }
  const actions = {
    /**
     * Cancels what is in progress on the active viewport: the annotation being
     * drawn (e.g. a Spline, Livewire or PlanarFreehand contour), or else an edit
     * that is still being calculated, such as an interpolation. Reached on
     * Escape via the `cancelActiveOperation` command. A no-op when nothing is in
     * progress.
     */
    cancelMeasurement: () => {
      const viewport = getActiveViewportEnabledElement(viewportGridService)?.viewport;
      if (viewport?.element && !cancelActiveManipulations(viewport.element)) {
        context.forViewport(viewport).cancel();
      }
    },

    setToolEnabled: ({ toolName, toggle, toolGroupId }) => {
      const { viewports } = viewportGridService.getState();

      if (!viewports.size) {
        return;
      }

      const toolGroup = toolGroupService.getToolGroup(toolGroupId ?? null);

      if (!toolGroup || !toolGroup.hasTool(toolName)) {
        return;
      }

      const toolIsEnabled = toolGroup.getToolOptions(toolName).mode === Enums.ToolModes.Enabled;

      // Toggle the tool's state only if the toggle is true
      if (toggle) {
        toolIsEnabled ? toolGroup.setToolDisabled(toolName) : toolGroup.setToolEnabled(toolName);
      } else {
        toolGroup.setToolEnabled(toolName);
      }

      const renderingEngine = cornerstoneViewportService.getRenderingEngine();
      renderingEngine.render();
    },

    toggleEnabledDisabledToolbar({ value, itemId, toolGroupId }) {
      const toolName = itemId || value;
      toolGroupId = toolGroupId ?? _getActiveViewportToolGroupId();

      const toolGroup = toolGroupService.getToolGroup(toolGroupId);
      if (!toolGroup || !toolGroup.hasTool(toolName)) {
        return;
      }

      const toolIsEnabled = toolGroup.getToolOptions(toolName).mode === Enums.ToolModes.Enabled;

      toolIsEnabled ? toolGroup.setToolDisabled(toolName) : toolGroup.setToolEnabled(toolName);
    },

    toggleActiveDisabledToolbar({ value, itemId, toolGroupId, toolGroupIds }) {
      const toolName = itemId || value;
      const resolvedToolGroupIds = toolGroupIds?.length
        ? toolGroupIds
        : [toolGroupId ?? _getActiveViewportToolGroupId()];

      resolvedToolGroupIds.forEach(toolGroupId => {
        const toolGroup = toolGroupService.getToolGroup(toolGroupId);
        if (!toolGroup || !toolGroup.hasTool(toolName)) {
          return;
        }

        const toolIsActive = [
          Enums.ToolModes.Active,
          Enums.ToolModes.Enabled,
          Enums.ToolModes.Passive,
        ].includes(toolGroup.getToolOptions(toolName).mode);

        if (toolIsActive) {
          toolGroup.setToolDisabled(toolName);

          const bindings = toolGroupService.getToolBindings(toolGroupId, toolName);

          if (_usesPrimaryActivation(bindings)) {
            // we should set the previously active tool to active after we set the
            // current tool disabled
            const prevToolName = toolGroup.getPrevActivePrimaryToolName();
            if (prevToolName !== toolName) {
              actions.setToolActive({ toolName: prevToolName, toolGroupId });
            }
          }

          return;
        }

        const bindings = toolGroupService.getToolBindings(toolGroupId, toolName);
        if (_usesPrimaryActivation(bindings)) {
          actions.setToolActive({ toolName, toolGroupId, bindings });
        } else {
          toolGroup.setToolActive(toolName, { bindings });
        }
      });
    },

    setToolActiveToolbar: ({ value, itemId, toolName, toolGroupIds = [], bindings }) => {
      // Sometimes it is passed as value (tools with options), sometimes as itemId (toolbar buttons)
      toolName = toolName || itemId || value;

      toolGroupIds = toolGroupIds.length ? toolGroupIds : toolGroupService.getToolGroupIds();

      toolGroupIds.forEach(toolGroupId => {
        actions.setToolActive({ toolName, toolGroupId, bindings });
      });
    },

    setToolActive: ({
      toolName,
      toolGroupId = null,
      bindings = [{ mouseButton: Enums.MouseBindings.Primary }],
    }: {
      toolName: string;
      toolGroupId?: string;
      bindings?: Types.IToolBinding[];
    }) => {
      const { viewports } = viewportGridService.getState();

      if (!viewports.size) {
        return;
      }

      const toolGroup = toolGroupService.getToolGroup(toolGroupId);

      if (!toolGroup) {
        return;
      }

      if (!toolGroup?.hasTool(toolName)) {
        return;
      }

      const activeToolName = toolGroup.getActivePrimaryMouseButtonTool();

      if (activeToolName) {
        const activeToolOptions = toolGroup.getToolConfiguration(activeToolName);
        activeToolOptions &&
        typeof activeToolOptions === 'object' &&
        'disableOnPassive' in activeToolOptions &&
        activeToolOptions.disableOnPassive
          ? toolGroup.setToolDisabled(activeToolName)
          : toolGroup.setToolPassive(activeToolName);
      }

      // Set the new toolName to be active
      toolGroup.setToolActive(toolName, {
        bindings,
      });
    },

    toggleSynchronizer: options => toggleSynchronization(servicesManager.services, options),

    setViewportForToolConfiguration: ({ viewportId, toolName }) => {
      if (!viewportId) {
        const { activeViewportId } = viewportGridService.getState();
        viewportId = activeViewportId ?? 'default';
      }

      const toolGroup = toolGroupService.getToolGroupForViewport(viewportId);

      if (!toolGroup?.hasTool(toolName)) {
        return;
      }

      const prevConfig = toolGroup?.getToolConfiguration(toolName);
      toolGroup?.setToolConfiguration(
        toolName,
        {
          ...(typeof prevConfig === 'object' && prevConfig),
          sourceViewportId: viewportId,
        },
        true // overwrite
      );

      const renderingEngine = cornerstoneViewportService.getRenderingEngine();
      renderingEngine.render();
    },

    resetCrosshairs: ({ viewportId }) => {
      const crosshairInstances = [];

      const getCrosshairInstances = toolGroupId => {
        const toolGroup = toolGroupService.getToolGroup(toolGroupId);
        // Only fetch the instance when Crosshairs is registered in this tool
        // group. getToolInstance logs a warning for an unregistered tool, and a
        // viewport's default tool group does not always include Crosshairs (e.g.
        // next viewports), which made Reset Viewport log a spurious warning.
        if (toolGroup?.hasTool('Crosshairs')) {
          crosshairInstances.push(toolGroup.getToolInstance('Crosshairs'));
        }
      };

      if (!viewportId) {
        const toolGroupIds = toolGroupService.getToolGroupIds();
        toolGroupIds.forEach(getCrosshairInstances);
      } else {
        const toolGroup = toolGroupService.getToolGroupForViewport(viewportId);
        if (toolGroup) {
          getCrosshairInstances(toolGroup.id);
        }
      }

      crosshairInstances.forEach(ins => {
        ins?.computeToolCenter();
      });
    },

    undo: () => {
      DefaultHistoryMemo.undo();
    },

    redo: () => {
      DefaultHistoryMemo.redo();
    },
  };
  const definitions = {
    cancelMeasurement: {
      commandFn: actions.cancelMeasurement,
    },

    setToolActive: {
      commandFn: actions.setToolActive,
    },

    setToolActiveToolbar: {
      commandFn: actions.setToolActiveToolbar,
    },

    setToolEnabled: {
      commandFn: actions.setToolEnabled,
    },

    setViewportForToolConfiguration: {
      commandFn: actions.setViewportForToolConfiguration,
    },

    resetCrosshairs: {
      commandFn: actions.resetCrosshairs,
    },

    toggleSynchronizer: {
      commandFn: actions.toggleSynchronizer,
    },

    toggleEnabledDisabledToolbar: {
      commandFn: actions.toggleEnabledDisabledToolbar,
    },

    toggleActiveDisabledToolbar: {
      commandFn: actions.toggleActiveDisabledToolbar,
    },

    undo: actions.undo,

    redo: actions.redo,
  };
  return { actions, definitions };
}
