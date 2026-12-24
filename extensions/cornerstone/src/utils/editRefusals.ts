import { eventTarget } from '@cornerstonejs/core';
import { Enums, type Types as cstTypes } from '@cornerstonejs/tools';
import i18n from '@ohif/i18n';

import { canEditOpened } from './loadOpened';

type Reason = Extract<cstTypes.DisplayDecision, { allowed: false }>['reason'];

/**
 * What the reader is told when Cornerstone refuses an edit. The other reasons
 * stay silent: they describe a viewport that edits nothing, such as a review.
 *
 * `changedWhileRunning` also comes from a viewport that went to another dimension
 * group, and from an Undo that a later change blocks. `representation` also comes
 * from a tool that draws another type than the viewport shows.
 */
const MESSAGES: Partial<Record<Reason, string>> = {
  readOnly: 'This item is read-only.',
  locked: 'Unlock this item before changing it.',
  hidden: 'Show this item before changing it.',
  maskPending:
    'A mask is still pending in this viewport. Wait until it is ready, then accept or reject it.',
  changedWhileRunning:
    'This item or its view changed in the meantime, so nothing was applied. Check it and try again.',
  representation:
    'This segmentation cannot take this change here. The viewport may show it in another form, or there may be no memory left for another layer.',
};
const LOAD_FIRST = 'This item is read-only. Load it to make changes.';

const translate = (text: string) => i18n.t(`Messages:${text}`) || text;

/** Tells why an edit was refused. A repeated refusal updates the message on display. */
export function showEditRefusal(
  { uiNotificationService }: Pick<AppTypes.Services, 'uiNotificationService'>,
  reason: Reason,
  message = MESSAGES[reason]
) {
  if (!message) {
    return;
  }
  uiNotificationService.show({
    title: translate('Change unavailable'),
    message: translate(message),
    id: `cornerstone-refused-${reason}`,
    type: 'warning',
    allowDuplicates: false,
  });
}

/**
 * Shows the refusals of every tool, command and Undo. Cornerstone gives them as
 * one event, so a command that gets `false` back adds no message of its own.
 */
export function initEditRefusals(services: AppTypes.Services): () => void {
  const { viewportGridService, customizationService, displaySetService } = services;

  const canLoad = (detail: cstTypes.EventTypes.ChangeRefusedEventDetail) => {
    const viewportId = detail.viewportId ?? viewportGridService.getActiveViewportId();
    const opened = viewportId && viewportGridService.get(viewportId)?.opened;
    return (
      !!opened &&
      opened === detail.collectionId &&
      !viewportGridService.isLocked(viewportId) &&
      canEditOpened({ customizationService }, displaySetService.getDisplaySetByUID(opened))
    );
  };

  const onRefused = ({ detail }: cstTypes.EventTypes.ChangeRefusedEventType) => {
    const { reason } = detail;
    showEditRefusal(
      services,
      reason,
      reason === 'readOnly' && canLoad(detail) ? LOAD_FIRST : undefined
    );
  };

  const { CHANGE_REFUSED } = Enums.Events;
  eventTarget.addEventListener(CHANGE_REFUSED, onRefused);
  return () => eventTarget.removeEventListener(CHANGE_REFUSED, onRefused);
}
