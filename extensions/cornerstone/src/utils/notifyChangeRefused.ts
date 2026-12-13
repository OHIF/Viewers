import { eventTarget } from '@cornerstonejs/core';
import { Enums, type Types } from '@cornerstonejs/tools';
import type { UINotificationService } from '@ohif/core';
import i18n from '@ohif/i18n';

const messages = {
  noTarget:
    'No active segmentation detected, create a segmentation representation before using the brush tool',
  changedWhileRunning:
    'The data changed while the operation was running. Run it again to use the latest data.',
  maskPending: 'Wait for the mask to finish before accepting it.',
  previewShown: 'Accept or discard the preview before changing slices.',
};

/** Locks and visibility already have indicators in the panel. Reserve a
 * warning for cases where the viewer needs to tell the user what to do. */
export function notifyChangeRefused(notifications: Pick<UINotificationService, 'show'>) {
  const name = Enums.Events.CHANGE_REFUSED;
  function notify({ detail }: Types.EventTypes.ChangeRefusedEventType) {
    const { reason } = detail;
    if (!Object.hasOwn(messages, reason)) return;
    const message =
      reason === 'noTarget' && detail.target?.annotationUID
        ? 'This measurement is no longer available.'
        : messages[reason as keyof typeof messages];
    notifications.show({
      id: 'cornerstone-change-' + reason,
      title: String(i18n.t('Tools:Edit unavailable')),
      message: String(i18n.t('Tools:' + message)),
      type: 'warning',
    });
  }
  eventTarget.addEventListener(name, notify);
  return () => eventTarget.removeEventListener(name, notify);
}
