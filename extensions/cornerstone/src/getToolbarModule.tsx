import type { Types } from '@ohif/core';
import { Enums } from '@cornerstonejs/tools';
import i18n from '@ohif/i18n';
import { PlanarViewport, VolumeViewport3D } from '@cornerstonejs/core';
import { utils } from '@ohif/ui-next';
import { ViewportDataOverlayMenuWrapper } from './components/ViewportDataOverlaySettingMenu/ViewportDataOverlayMenuWrapper';
import { ViewportOrientationMenuWrapper } from './components/ViewportOrientationMenu/ViewportOrientationMenuWrapper';
import VolumeCroppingMenu from './components/VolumeCroppingMenu/VolumeCroppingMenu';
import { getCalibratedImageId } from './tools/CalibrationLineTool';
import { toolNames } from './initCornerstoneTools';
import getVolumeCroppingToolGroup, {
  getVolumeCroppingState,
} from './utils/getVolumeCroppingToolGroup';
import { WindowLevelActionMenuWrapper } from './components/WindowLevelActionMenu/WindowLevelActionMenuWrapper';
import { VOIManualControlMenuWrapper } from './components/VOIManualControlMenu';
import { ThresholdMenuWrapper } from './components/ThresholdMenu/ThresholdMenuWrapper';
import { OpacityMenuWrapper } from './components/OpacityMenu/OpacityMenuWrapper';
import FindingsBadge from './components/FindingsBadge/FindingsBadge';
import NavigationComponent from './components/NavigationComponent/NavigationComponent';
import TrackingStatus from './components/TrackingStatus/TrackingStatus';
import ViewportColorbarsContainer from './components/ViewportColorbar';
import AdvancedRenderingControls from './components/AdvancedRenderingControls';

const getDisabledState = (disabledText?: string) => ({
  disabled: true,
  disabledText: disabledText ?? i18n.t('Buttons:Not available on the current viewport'),
});

export default function getToolbarModule({
  servicesManager,
  extensionManager,
}: Types.Extensions.ExtensionParams) {
  const {
    toolGroupService,
    toolbarService,
    syncGroupService,
    cornerstoneViewportService,
    colorbarService,
    displaySetService,
    viewportGridService,
    segmentationService,
  } = servicesManager.services;

  return [
    {
      name: 'ohif.advancedRenderingControls',
      defaultComponent: AdvancedRenderingControls,
    },
    {
      name: 'evaluate.advancedRenderingControls',
      evaluate: ({ viewportId }) => {
        const viewport = cornerstoneViewportService.getCornerstoneViewport(viewportId);

        if (!viewport) {
          return {
            disabled: true,
          };
        }

        const hasColorbar = colorbarService?.hasColorbar(viewportId) || false;
        return {
          disabled: !hasColorbar,
        };
      },
    },
    {
      name: 'ohif.colorbar',
      defaultComponent: ViewportColorbarsContainer,
    },
    {
      name: 'ohif.trackingStatus',
      defaultComponent: TrackingStatus,
    },
    {
      name: 'evaluate.trackingStatus',
      evaluate: ({ viewportId }) => {
        const displaySetUIDs = viewportGridService.getDisplaySetsUIDsForViewport(viewportId);

        if (!displaySetUIDs?.length) {
          return {
            disabled: true,
          };
        }

        return {
          disabled: false,
        };
      },
    },
    // FindingsBadge
    {
      name: 'ohif.findingsBadge',
      defaultComponent: FindingsBadge,
    },
    {
      name: 'evaluate.findingsBadge',
      // The toolbar evaluates the active pane alone. The badge of each pane, also
      // of one that is only hovered, follows the review of its own pane.
      evaluate: () => ({ disabled: false }),
    },
    {
      name: 'ohif.navigationComponent',
      defaultComponent: NavigationComponent,
    },
    {
      name: 'evaluate.navigationComponent',
      evaluate: ({ viewportId }) => {
        const pane = viewportGridService.getAssignment(viewportId);
        if (!pane) {
          return { disabled: true };
        }
        const series = displaySetService.getDisplaySetByUID(pane.source)?.SeriesInstanceUID;
        const tracked =
          series && servicesManager.services.trackedMeasurementsService?.isSeriesTracked(series);
        const hasCollection =
          (pane.opened && viewportGridService.getOpenRole(pane.opened) === 'collection') ||
          Object.entries(pane.display?.collections ?? {}).some(
            ([id, access]) =>
              access === 'view' && displaySetService.getDisplaySetByUID(id)?.Modality === 'SR'
          );
        return {
          disabled:
            !hasCollection &&
            !tracked &&
            !segmentationService.getSegmentationRepresentations(viewportId).length,
        };
      },
    },
    {
      name: 'ohif.dataOverlayMenu',
      defaultComponent: ViewportDataOverlayMenuWrapper,
    },
    {
      name: 'evaluate.dataOverlayMenu',
      evaluate: ({ viewportId }) => {
        const viewport = cornerstoneViewportService.getCornerstoneViewport(viewportId);

        if (!viewport) {
          return {
            disabled: true,
          };
        }

        // Example: Show data overlay menu only for certain modalities
        const displaySetUIDs = viewportGridService.getDisplaySetsUIDsForViewport(viewportId);
        if (!displaySetUIDs?.length) {
          return {
            disabled: true,
          };
        }

        return {
          disabled: false,
        };
      },
    },
    {
      name: 'ohif.orientationMenu',
      defaultComponent: ViewportOrientationMenuWrapper,
    },
    {
      name: 'evaluate.orientationMenu',
      evaluate: ({ viewportId }) => {
        const viewport = cornerstoneViewportService.getCornerstoneViewport(viewportId);

        if (!viewport) {
          return {
            disabled: true,
          };
        }

        // Only show orientation menu for 3D capable viewports
        const displaySetUIDs = viewportGridService.getDisplaySetsUIDsForViewport(viewportId);
        const displaySets = displaySetUIDs.map(displaySetService.getDisplaySetByUID);
        const isNotReconstructable = displaySets.some(displaySet => !displaySet?.isReconstructable);

        const disabled = isNotReconstructable;

        return {
          disabled,
        };
      },
    },
    {
      name: 'ohif.volumeCroppingMenu',
      defaultComponent: VolumeCroppingMenu,
    },
    {
      // The corner menu shows only on a volume3d viewport while the crop box is on.
      name: 'evaluate.volumeCroppingMenu',
      evaluate: ({ viewportId }) => {
        const viewport = cornerstoneViewportService.getCornerstoneViewport(viewportId);
        const toolGroup = toolGroupService.getToolGroupForViewport(viewportId);
        const isOn =
          toolGroup?.hasTool(toolNames.VolumeCropping) &&
          getVolumeCroppingState(toolGroup) !== Enums.ToolModes.Disabled;
        return {
          disabled: !isOn || !(viewport instanceof VolumeViewport3D),
        };
      },
    },
    {
      // Three states of the crop button: Active (highlighted), Passive (toggled), off.
      name: 'evaluate.volumeCropping',
      evaluate: ({ viewportId, disabledText }) => {
        const toolGroup = getVolumeCroppingToolGroup(toolGroupService, viewportId);
        if (!toolGroup) {
          return getDisabledState(disabledText);
        }
        const mode = getVolumeCroppingState(toolGroup);
        return mode === Enums.ToolModes.Active
          ? { disabled: false, isActive: true }
          : {
              disabled: false,
              isActive: false,
              className: utils.getToggledClassName(mode === Enums.ToolModes.Passive),
            };
      },
    },
    {
      name: 'ohif.windowLevelMenu',
      defaultComponent: WindowLevelActionMenuWrapper,
    },
    {
      name: 'ohif.voiManualControlMenu',
      defaultComponent: VOIManualControlMenuWrapper,
    },
    {
      name: 'ohif.windowLevelMenuEmbedded',
      defaultComponent: WindowLevelActionMenuWrapper,
    },
    {
      name: 'evaluate.windowLevelMenuEmbedded',
      evaluate: () => {
        return {
          isEmbedded: true,
        };
      },
    },
    {
      name: 'ohif.thresholdMenu',
      defaultComponent: ThresholdMenuWrapper,
    },
    {
      name: 'ohif.opacityMenu',
      defaultComponent: OpacityMenuWrapper,
    },
    {
      name: 'evaluate.windowLevelMenu',
      evaluate: ({ viewportId }) => {
        const viewport = cornerstoneViewportService.getCornerstoneViewport(viewportId);

        if (!viewport) {
          return {
            disabled: true,
          };
        }

        const displaySetUIDs = viewportGridService.getDisplaySetsUIDsForViewport(viewportId);
        const displaySets = displaySetUIDs.map(displaySetService.getDisplaySetByUID);

        const supportWindowLevel = displaySets.some(displaySet => displaySet?.supportsWindowLevel);

        const isInAnySection = toolbarService.isInAnySection('windowLevelMenuEmbedded');

        return {
          disabled: !supportWindowLevel,
          hasEmbeddedVariantToUse: !!isInAnySection,
        };
      },
    },
    {
      name: 'evaluate.voiManualControlMenu',
      evaluate: ({ viewportId }) => {
        const viewport = cornerstoneViewportService.getCornerstoneViewport(viewportId);

        if (!viewport) {
          return {
            disabled: true,
          };
        }

        const displaySetUIDs = viewportGridService.getDisplaySetsUIDsForViewport(viewportId);
        const displaySets = displaySetUIDs.map(displaySetService.getDisplaySetByUID);

        const supportWindowLevel = displaySets.some(displaySet => displaySet?.supportsWindowLevel);

        return {
          disabled: !supportWindowLevel,
        };
      },
    },
    {
      name: 'evaluate.thresholdMenu',
      evaluate: ({ viewportId }) => {
        const viewport = cornerstoneViewportService.getCornerstoneViewport(viewportId);

        return {
          disabled:
            !(viewport instanceof PlanarViewport || viewport instanceof VolumeViewport3D) ||
            !viewport.getDisplaySets({ includeSegmentations: false }).length,
        };
      },
    },
    {
      name: 'evaluate.opacityMenu',
      evaluate: ({ viewportId }) => {
        const viewport = cornerstoneViewportService.getCornerstoneViewport(viewportId);
        return {
          disabled:
            !(viewport instanceof PlanarViewport || viewport instanceof VolumeViewport3D) ||
            viewport.getDisplaySets({ includeSegmentations: false }).length < 2,
        };
      },
    },
    // functions/helpers to be used by the toolbar buttons to decide if they should
    // enabled or not
    {
      name: 'evaluate.calibration',
      evaluate: ({ viewportId }) => {
        const viewport = cornerstoneViewportService.getCornerstoneViewport(viewportId);
        if (
          !(viewport instanceof PlanarViewport) ||
          viewport.isDestroyed ||
          !getCalibratedImageId(viewport.getViewReference())
        ) {
          return getDisabledState(
            i18n.t('Buttons:Calibration requires an image shown as it was acquired')
          );
        }
      },
    },
    {
      name: 'evaluate.viewport.supported',
      evaluate: ({ viewportId, unsupportedViewportTypes, disabledText }) => {
        const viewport = cornerstoneViewportService.getCornerstoneViewport(viewportId);

        if (viewport && unsupportedViewportTypes?.includes(viewport.type)) {
          return getDisabledState(disabledText);
        }

        return undefined;
      },
    },
    {
      name: 'evaluate.modality.supported',
      evaluate: ({ viewportId, unsupportedModalities, supportedModalities, disabledText }) => {
        const displaySetUIDs = viewportGridService.getDisplaySetsUIDsForViewport(viewportId);

        if (!displaySetUIDs?.length) {
          return;
        }

        const displaySets = displaySetUIDs.map(displaySetService.getDisplaySetByUID);

        // Check for unsupported modalities (exclusion)
        if (unsupportedModalities?.length) {
          const hasUnsupportedModality = displaySets.some(displaySet =>
            unsupportedModalities.includes(displaySet?.Modality)
          );

          if (hasUnsupportedModality) {
            return getDisabledState(disabledText);
          }
        }

        // Check for supported modalities (inclusion)
        if (supportedModalities?.length) {
          const hasAnySupportedModality = displaySets.some(displaySet =>
            supportedModalities.includes(displaySet?.Modality)
          );

          if (!hasAnySupportedModality) {
            return getDisabledState(
              disabledText || i18n.t('Buttons:Tool not available for this modality')
            );
          }
        }
      },
    },
    {
      name: 'evaluate.cornerstoneTool',
      evaluate: ({ viewportId, button, toolNames, disabledText }) => {
        const toolGroup = toolGroupService.getToolGroupForViewport(viewportId);

        if (!toolGroup) {
          return;
        }

        const toolName = toolbarService.getToolNameForButton(button);

        if (!toolGroup || (!toolGroup.hasTool(toolName) && !toolNames)) {
          return getDisabledState(disabledText);
        }

        const isPrimaryActive = toolNames
          ? toolNames.includes(toolGroup.getActivePrimaryMouseButtonTool())
          : toolGroup.getActivePrimaryMouseButtonTool() === toolName;

        return {
          disabled: false,
          isActive: isPrimaryActive,
        };
      },
    },
    {
      name: 'evaluate.cornerstoneTool.toggleWithModifier',
      evaluate: ({ viewportId, button, disabledText, toggledOnIcon, defaultIcon }) => {
        const toolGroup = toolGroupService.getToolGroupForViewport(viewportId);
        if (!toolGroup) {
          return;
        }

        const toolName = toolbarService.getToolNameForButton(button);
        if (!toolGroup.hasTool(toolName)) {
          return getDisabledState(disabledText);
        }

        const { mode } = toolGroup.getToolOptions(toolName) ?? {};
        const isToggled =
          mode === Enums.ToolModes.Passive ||
          mode === Enums.ToolModes.Active ||
          mode === Enums.ToolModes.Enabled;

        const toolBindings = toolGroupService.getToolBindings(toolGroup.id, toolName);
        const hasModifierKey = toolBindings?.some(binding => binding.modifierKey != null) ?? false;

        return {
          disabled: false,
          isActive: false,
          isToggled,
          icon:
            isToggled && hasModifierKey && toggledOnIcon
              ? toggledOnIcon
              : (defaultIcon ?? button.props.icon),
        };
      },
    },
    {
      name: 'evaluate.action',
      evaluate: () => {
        return {
          disabled: false,
        };
      },
    },
    {
      name: 'evaluate.cornerstoneTool.toggle.ifStrictlyDisabled',
      evaluate: ({ viewportId, button, disabledText }) =>
        _evaluateToggle({
          viewportId,
          button,
          toolbarService,
          disabledText,
          offModes: [Enums.ToolModes.Disabled],
          toolGroupService,
        }),
    },
    {
      name: 'evaluate.cornerstoneTool.toggle',
      evaluate: ({ viewportId, button, disabledText }) =>
        _evaluateToggle({
          viewportId,
          button,
          toolbarService,
          disabledText,
          offModes: [Enums.ToolModes.Disabled, Enums.ToolModes.Passive],
          toolGroupService,
        }),
    },
    {
      name: 'evaluate.cornerstone.synchronizer',
      evaluate: ({ viewportId, button }) => {
        const commands = button.props?.commands;
        const { type, syncId } =
          (Array.isArray(commands) ? commands[0] : commands)?.commandOptions ?? {};
        const active = syncGroupService
          .getSynchronizersForViewport(viewportId)
          .some(
            sync =>
              !sync.isDisabled() &&
              (syncId
                ? sync.id === syncId || (type === 'voi' && sync.id.startsWith(`${syncId}_`))
                : syncGroupService.getSynchronizerType(sync) === type?.toLowerCase())
          );
        return { className: utils.getToggledClassName(active) };
      },
    },
    {
      name: 'evaluate.viewportProperties.toggle',
      evaluate: ({ viewportId, button }) => {
        const viewport = cornerstoneViewportService.getCornerstoneViewport(viewportId);

        if (
          !(viewport instanceof PlanarViewport || viewport instanceof VolumeViewport3D) ||
          viewport.isDestroyed
        ) {
          return;
        }

        const propId = button.id;
        const prop =
          viewport.getViewState()[propId] ?? viewport.getEffectiveDisplaySetAppearance()?.[propId];

        if (!prop) {
          return {
            disabled: false,
          };
        }

        const isToggled = prop;

        return {
          className: utils.getToggledClassName(isToggled),
        };
      },
    },
    {
      name: 'evaluate.displaySetIsReconstructable',
      evaluate: ({ viewportId, disabledText = 'Selected viewport is not reconstructable' }) => {
        const viewport = cornerstoneViewportService.getCornerstoneViewport(viewportId);

        if (!viewport) {
          return;
        }

        const displaySetUIDs = viewportGridService.getDisplaySetsUIDsForViewport(viewportId);

        const displaySets = displaySetUIDs.map(displaySetService.getDisplaySetByUID);

        const areReconstructable = displaySets.every(displaySet => {
          return displaySet?.isReconstructable;
        });

        if (!areReconstructable) {
          return getDisabledState(disabledText);
        }

        return {
          disabled: false,
        };
      },
    },
  ];
}

function _evaluateToggle({
  viewportId,
  toolbarService,
  button,
  disabledText,
  offModes,
  toolGroupService,
}) {
  const toolGroup = toolGroupService.getToolGroupForViewport(viewportId);

  if (!toolGroup) {
    return;
  }
  const toolName = toolbarService.getToolNameForButton(button);

  if (!toolGroup?.hasTool(toolName)) {
    return getDisabledState(disabledText);
  }

  const isOff = offModes.includes(toolGroup.getToolOptions(toolName).mode);

  return {
    className: utils.getToggledClassName(!isOff),
  };
}
