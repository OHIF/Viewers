import React, { useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@ohif/ui-next';

type ViewportGridPaneStatusProps = {
  viewportId: string;
  servicesManager: AppTypes.ServicesManager;
};

/** A short name of a display set: its modality, series number and description. */
function describeDisplaySet(displaySetService: AppTypes.DisplaySetService, displaySetId: string) {
  const displaySet = displaySetService.getDisplaySetByUID(displaySetId);
  if (!displaySet) {
    return displaySetId;
  }
  const seriesNumber =
    displaySet.SeriesNumber !== undefined && displaySet.SeriesNumber !== null
      ? `#${displaySet.SeriesNumber}`
      : undefined;
  return (
    [displaySet.Modality, seriesNumber, displaySet.SeriesDescription || displaySet.label]
      .filter(Boolean)
      .join(' ') || displaySetId
  );
}

/**
 * The state of what a pane of the viewport grid opens: the display set it
 * resolves or loads, a load that failed (with Retry and Dismiss), and the
 * series to choose from when the opened display set references more than one.
 */
function ViewportGridPaneStatus({ viewportId, servicesManager }: ViewportGridPaneStatusProps) {
  const { t } = useTranslation('ViewportGrid');
  const { viewportGridService, displaySetService } = servicesManager.services;

  const loadState = useSyncExternalStore(
    onChange =>
      viewportGridService.subscribe(viewportGridService.EVENTS.PANE_LOAD_STATE_CHANGED, onChange)
        .unsubscribe,
    () => viewportGridService.getPaneLoadState(viewportId)
  );

  if (!loadState) {
    return null;
  }

  const { status, displaySetId, progress, candidates, error } = loadState;
  const label = describeDisplaySet(displaySetService, displaySetId);

  if (status === 'resolving' || status === 'loading') {
    const percent = typeof progress === 'number' ? ` ${Math.round(progress * 100)}%` : '';
    return (
      <div
        className="pointer-events-none absolute left-1/2 top-8 z-10 max-w-[90%] -translate-x-1/2 truncate rounded bg-black/70 px-2 py-1 text-sm text-white"
        data-cy="viewport-pane-status"
        data-status={status}
        role="status"
      >
        {status === 'resolving'
          ? `${t('Finding the series for', 'Finding the series for')} ${label}`
          : `${t('Loading', 'Loading')} ${label}${percent}`}
      </div>
    );
  }

  if (status === 'failed') {
    return (
      <div
        className="bg-black/85 absolute inset-x-2 top-8 z-10 flex flex-col gap-2 rounded p-2 text-sm text-white"
        data-cy="viewport-pane-status"
        data-status={status}
        role="alert"
      >
        <span>
          {`${label}: ${t('could not be loaded', 'could not be loaded')}`}
          {error?.message ? ` (${error.message})` : ''}
        </span>
        <div className="flex gap-2">
          <Button
            size="sm"
            dataCY="viewport-pane-retry"
            onClick={() => {
              viewportGridService.retry(viewportId);
            }}
          >
            {t('Retry', 'Retry')}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            dataCY="viewport-pane-dismiss"
            onClick={() => viewportGridService.cancel(viewportId)}
          >
            {t('Dismiss', 'Dismiss')}
          </Button>
        </div>
      </div>
    );
  }

  // ambiguous: the opened display set references more than one series.
  return (
    <div
      className="bg-black/85 absolute inset-x-2 top-8 z-10 flex flex-col gap-2 rounded p-2 text-sm text-white"
      data-cy="viewport-pane-status"
      data-status={status}
      role="dialog"
      aria-label={label}
    >
      <span>
        {`${label}: ${t(
          'references more than one series. Show it on',
          'references more than one series. Show it on'
        )}`}
      </span>
      <div className="flex flex-col items-start gap-1">
        {(candidates || []).map(candidateId => (
          <Button
            key={candidateId}
            size="sm"
            variant="outline"
            dataCY="viewport-pane-source"
            onClick={() => {
              viewportGridService.chooseSource(viewportId, candidateId);
            }}
          >
            {describeDisplaySet(displaySetService, candidateId)}
          </Button>
        ))}
      </div>
      <Button
        size="sm"
        variant="ghost"
        dataCY="viewport-pane-cancel"
        onClick={() => viewportGridService.cancel(viewportId)}
      >
        {t('Common:Cancel', 'Cancel')}
      </Button>
    </div>
  );
}

export default ViewportGridPaneStatus;
