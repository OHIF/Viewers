import { Enums } from '@cornerstonejs/tools';
import { Types as OhifTypes } from '@ohif/core';
import { VolumeViewport3D, type Volume3DDisplaySetAppearance } from '@cornerstonejs/core';
import { litPreset, shiftedPreset, volumePreset } from '../utils/volumeAppearance';
import {
  rotateVolume3D,
  setVolume3DSpin,
  setVolume3DViewDirection,
  type ViewDirection,
} from '../utils/volume3dView';
import { toolNames } from '../initCornerstoneTools';
import getVolumeCroppingToolGroup, {
  getVolumeCroppingState,
  setDisjointSegmentationMode,
} from '../utils/getVolumeCroppingToolGroup';

export default function volumeRenderingCommands({
  servicesManager,
  commandsManager,
}: OhifTypes.Extensions.ExtensionParams) {
  const { viewportGridService, toolGroupService, cornerstoneViewportService } =
    servicesManager.services;

  function _getVolumeCroppingToolGroup(viewportId?: string) {
    return getVolumeCroppingToolGroup(toolGroupService, viewportId);
  }
  function updateAppearance(
    viewportId: string,
    change: (
      appearance: Volume3DDisplaySetAppearance
    ) => Partial<Volume3DDisplaySetAppearance> | undefined
  ) {
    const viewport = cornerstoneViewportService.getCornerstoneViewport(viewportId);
    if (!(viewport instanceof VolumeViewport3D)) {
      return;
    }
    const current = viewport.getEffectiveDisplaySetAppearance();
    const patch = current && change(current);
    if (patch) {
      viewport.setDisplaySetAppearance(patch);
      viewport.render();
    }
  }

  const actions = {
    /**
     * Steps the crop tool through its three states: off -> Active -> Passive -> off, or sets
     * `mode` directly. Active: VolumeCropping owns the primary button (drag a handle to crop,
     * drag elsewhere to rotate). Passive: the crop box stays, and the previous primary tool
     * comes back. VolumeCroppingControl shows the same box in the MPR viewports.
     */
    cycleVolumeCropping: ({ mode, viewportId }: { mode?: string; viewportId?: string } = {}) => {
      const toolGroup = _getVolumeCroppingToolGroup(
        viewportId ?? viewportGridService.getActiveViewportId()
      );
      if (!toolGroup) {
        return;
      }
      const { Active, Passive, Disabled } = Enums.ToolModes;
      const current = getVolumeCroppingState(toolGroup);
      const next = mode ?? (current === Active ? Passive : current === Passive ? Disabled : Active);
      if (next === current) {
        // A second activation would record VolumeCropping as its own previous primary tool.
        return;
      }
      const tool = toolGroup.getToolInstance(toolNames.VolumeCropping);

      // The crop box is built in onSetToolActive, so Disabled -> Passive activates first.
      if (next === Active || current === Disabled) {
        commandsManager.runCommand('setToolActive', {
          toolName: toolNames.VolumeCropping,
          toolGroupId: toolGroup.id,
          bindings: [
            { mouseButton: Enums.MouseBindings.Primary },
            {
              mouseButton: Enums.MouseBindings.Primary,
              modifierKey: Enums.KeyboardBindings.Shift,
            },
          ],
        });
        // onSetToolActive hides the box, so show it after activation.
        tool.setClippingPlanesVisible(true);
      }
      if (next !== Active && current !== Passive) {
        commandsManager.runCommand('setToolActive', {
          toolName: toolGroup.getPrevActivePrimaryToolName(),
          toolGroupId: toolGroup.id,
        });
        // The SHIFT binding would otherwise keep VolumeCropping in Active mode.
        toolGroup.setToolPassive(toolNames.VolumeCropping, { removeAllBindings: true });
      }
      if (next === Disabled) {
        tool.setClippingPlanesVisible(false);
        toolGroup.setToolDisabled(toolNames.VolumeCropping);
      }

      toolGroupService.getToolGroupIds().forEach(toolGroupId => {
        const controlGroup = toolGroupService.getToolGroup(toolGroupId);
        if (!controlGroup?.hasTool(toolNames.VolumeCroppingControl)) {
          return;
        }
        if (next === Disabled) {
          controlGroup.setToolDisabled(toolNames.VolumeCroppingControl);
        } else if (current === Disabled) {
          // Enabled adds the listener that follows the 3D handles; Active adds the box.
          // No binding: handles of an Active tool drag anyway, and a Primary binding would
          // overwrite the MPR group's previous primary tool.
          controlGroup.setToolEnabled(toolNames.VolumeCroppingControl);
          controlGroup.setToolActive(toolNames.VolumeCroppingControl);
        }
      });
    },

    /** Shows or hides the drag handles of the crop box. */
    toggle3Dhandles: ({ viewportId, visible }: { viewportId?: string; visible?: boolean } = {}) => {
      const tool = _getVolumeCroppingToolGroup(viewportId)?.getToolInstance(
        toolNames.VolumeCropping
      );
      tool?.setHandlesVisible(visible ?? !tool.getHandlesVisible());
    },

    /** Makes a plain drag rotate the crop planes, not the camera (SHIFT-drag always does). */
    togglePlaneRotation: ({
      viewportId,
      enabled,
    }: { viewportId?: string; enabled?: boolean } = {}) => {
      const tool = _getVolumeCroppingToolGroup(viewportId)?.getToolInstance(
        toolNames.VolumeCropping
      );
      tool?.setRotatePlanesOnDrag(enabled ?? !tool.getRotatePlanesOnDrag());
    },

    /** Shows the segmentation only outside the crop box (toggles when `enabled` is undefined). */
    setVolumeCroppingDisjointMode: ({
      viewportId,
      enabled,
    }: { viewportId?: string; enabled?: boolean } = {}) =>
      setDisjointSegmentationMode(_getVolumeCroppingToolGroup(viewportId), enabled),

    /** Looks at a volume3d viewport from an anatomical direction (S, I, R, L, A, P). */
    setViewport3DViewDirection: ({
      viewportId,
      direction,
    }: {
      viewportId: string;
      direction: ViewDirection;
    }) => {
      setVolume3DViewDirection(
        cornerstoneViewportService.getCornerstoneViewport(viewportId),
        direction
      );
    },

    /** Orbits a volume3d viewport camera by `angle` degrees about the patient superior axis. */
    rotateViewport3DBy: ({ viewportId, angle }: { viewportId: string; angle: number }) => {
      rotateVolume3D(cornerstoneViewportService.getCornerstoneViewport(viewportId), angle);
    },

    /** Spins a volume3d viewport continuously; `speed` 0 stops it, a negative value reverses it. */
    setViewport3DSpin: ({ viewportId, speed }: { viewportId: string; speed: number }) => {
      setVolume3DSpin(viewportId, speed, id =>
        cornerstoneViewportService.getCornerstoneViewport(id)
      );
    },

    setViewportPreset: ({ viewportId, preset }) => updateAppearance(viewportId, () => ({ preset })),

    setVolumeRenderingQuality: ({ viewportId, volumeQuality }) =>
      updateAppearance(viewportId, () => ({
        // Cornerstone measures the multiplier in half-voxel steps.
        sampleDistanceMultiplier: volumeQuality > 1 ? 4 / volumeQuality ** 2 : 2,
      })),

    shiftVolumeOpacityPoints: ({ viewportId, shift }) =>
      updateAppearance(viewportId, appearance => {
        const preset = volumePreset(appearance.preset);
        return preset && { preset: shiftedPreset(preset, shift) };
      }),

    setVolumeLighting: ({ viewportId, options }) =>
      updateAppearance(viewportId, appearance => {
        const preset = volumePreset(appearance.preset);
        return preset && { preset: litPreset(preset, options) };
      }),
  };
  return { actions, definitions: actions };
}
