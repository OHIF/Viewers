import React from 'react';
import { useBeforeUnload, useBlocker } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DiscardChanges } from '@ohif/ui-next';

/** A mode owns the lifetime of its working copies and tracked measurements,
 * including those in other panes. */
export function UnsavedChangesGuard({
  servicesManager,
}: {
  servicesManager: AppTypes.ServicesManager;
}) {
  const { t } = useTranslation('Common');
  const blocker = useBlocker(() => servicesManager.hasUnsavedChanges());

  // Refresh, tab close and cross-origin navigation use the browser's own prompt.
  useBeforeUnload(event => {
    if (servicesManager.hasUnsavedChanges()) {
      event.preventDefault();
      event.returnValue = true;
    }
  });

  if (blocker.state !== 'blocked') {
    return null;
  }

  return (
    <Dialog
      open
      onOpenChange={open => {
        if (!open) blocker.reset();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t('Leave the viewer?')}</DialogTitle>
        </DialogHeader>
        <DiscardChanges
          message={t('Your unsaved measurements and edits will be lost.')}
          onDecision={discard => (discard ? blocker.proceed() : blocker.reset())}
        />
      </DialogContent>
    </Dialog>
  );
}
