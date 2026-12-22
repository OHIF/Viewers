import React, { useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@ohif/ui-next';

/** The engine may reject a mount while the previous scene remains on screen. */
export default function ViewportMountStatus({
  viewportId,
  service,
}: {
  viewportId: string;
  service: AppTypes.CornerstoneViewportService;
}) {
  const { t } = useTranslation('ViewportGrid');
  const status = useSyncExternalStore(
    notify => service.subscribe(service.EVENTS.VIEWPORT_STATE_CHANGED, notify).unsubscribe,
    () => service.getViewportState(viewportId)?.status
  );

  if (status === 'requested') {
    return (
      <span
        className="pointer-events-none absolute left-1/2 top-1/2 z-10 -translate-x-1/2 rounded bg-black/70 px-3 py-1 text-sm text-white"
        role="status"
      >
        {t('Loading images', 'Loading images…')}
      </span>
    );
  }
  if (status !== 'failed') {
    return null;
  }
  return (
    <div
      className="bg-black/85 absolute inset-x-2 top-1/2 z-10 flex items-center justify-center gap-2 rounded p-2 text-sm text-white"
      data-cy="viewport-mount-error"
      role="alert"
    >
      {t('Could not display the requested images', 'Could not display the requested images.')}
      <Button
        size="sm"
        onClick={() => service.retryViewportAssignment(viewportId)}
      >
        {t('Retry')}
      </Button>
    </div>
  );
}
