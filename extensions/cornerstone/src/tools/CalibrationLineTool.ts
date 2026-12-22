import { Enums } from '@cornerstonejs/core';
import { LengthTool, utilities } from '@cornerstonejs/tools';
import type { Types as cstTypes } from '@cornerstonejs/tools';
import { callInputDialog } from '@ohif/extension-default';
import i18n from '@ohif/i18n';
import getActiveViewportEnabledElement from '../utils/getActiveViewportEnabledElement';

const { calibrateImageSpacing } = utilities;

// Keep native LengthTool drawing and override only the completion workflow.
class CalibrationLineTool extends LengthTool {
  static toolName = 'CalibrationLine';
}

function calculateLength3(pos1, pos2) {
  const dx = pos1[0] - pos2[0];
  const dy = pos1[1] - pos2[1];
  const dz = pos1[2] - pos2[2];

  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

export default CalibrationLineTool;

/**
 * The image a calibration line calibrates: the image that the pane draws as
 * it is. A pane that draws from a volume (a reformatted plane, or slices cut
 * from the volume) has none to calibrate: the volume keeps the spacing of its
 * grid, which a calibration of one of its images does not change.
 */
export function getCalibratedImageId(
  metadata: { volumeId?: string; referencedImageId?: string } | undefined
): string | undefined {
  return metadata?.volumeId ? undefined : metadata?.referencedImageId;
}

/**
 * Asks the real length of a completed calibration line and calibrates its
 * image with it: a line measured `length` mm where the user says `distance`
 * gets the scale `length / distance`. A line on a view drawn from a volume
 * calibrates nothing, and says so. Resolves to whether an image was
 * calibrated.
 */
export async function onCompletedCalibrationLine(
  servicesManager: AppTypes.ServicesManager,
  csToolsEvent: Event
): Promise<boolean> {
  const { uiDialogService, uiNotificationService, viewportGridService } = servicesManager.services;
  const { metadata, data } = (csToolsEvent as CustomEvent<{ annotation: cstTypes.Annotation }>)
    .detail.annotation;
  const imageId = getCalibratedImageId(metadata);
  if (!imageId) {
    uiNotificationService?.show({
      title: i18n.t('Tools:Calibration'),
      message: i18n.t(
        'Tools:Calibration applies to an image shown as it was acquired. This view is drawn from a volume, so nothing was calibrated.'
      ),
      type: 'warning',
    });
    return false;
  }
  const viewport = getActiveViewportEnabledElement(viewportGridService)?.viewport;
  // The length in mm of the image's own pixel spacing: a calibration replaces an earlier one.
  const [start, end] = data.handles.points;
  const length = calculateLength3(start, end);
  if (!viewport || !Number.isFinite(length) || length <= 0) {
    return false;
  }

  const value = await callInputDialog({
    uiDialogService,
    title: 'Calibration',
    placeholder: 'Actual Physical distance (mm)',
    defaultValue: String(Math.round(length * 100) / 100),
  });
  const distance = Number(value);
  if (!Number.isFinite(distance) || distance <= 0) {
    return false;
  }
  calibrateImageSpacing(imageId, viewport.getRenderingEngine(), {
    type: Enums.CalibrationTypes.USER,
    scale: length / distance,
  });
  return true;
}
