import React, { useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { useSystem } from '@ohif/core';
import { Icons } from '@ohif/ui-next';

/** Enter and Space press the focused button. Elsewhere in the viewer they are hotkeys. */
function keepButtonKeys(event: React.KeyboardEvent) {
  if (event.key === 'Enter' || event.key === ' ') {
    event.stopPropagation();
  }
}

/**
 * The findings that a pane opened for review: they are read-only, and only in
 * this pane. Load makes them findings of the viewer, and Close returns the pane
 * to what it showed before. Either ends the review, and the badge with it.
 */
export default function FindingsBadge({ viewportId }: { viewportId: string }) {
  const { commandsManager, servicesManager } = useSystem();
  const { viewportGridService: grid, displaySetService: catalog } = servicesManager.services;
  const { t } = useTranslation('Common');
  const [loading, setLoading] = useState(false);
  const pending = useSyncExternalStore(
    notify => grid.subscribe(grid.EVENTS.PANE_LOAD_STATE_CHANGED, notify).unsubscribe,
    () => grid.getPaneLoadState(viewportId)
  );
  const id = useSyncExternalStore(grid.subscribeToState, () => grid.getReview(viewportId));
  if (!id || pending?.displaySetId === id) {
    return null;
  }
  const findings = catalog.getDisplaySetByUID(id);
  if (!findings?.isLoaded) {
    return null;
  }

  function load() {
    setLoading(true);
    // The command reports failures and leaves the review open for a retry.
    return Promise.resolve(
      commandsManager.run('loadFindings', { viewportId, displaySetInstanceUID: id })
    ).finally(() => setLoading(false));
  }

  const readOnly = t('Read only');
  return (
    <div
      data-cy={`FindingsBadge-${viewportId}`}
      role="group"
      aria-label={`${findings.Modality} · ${readOnly}`}
      title={findings.SeriesDescription || findings.label}
      className="finding-badge bg-popover text-foreground flex h-6 items-center gap-1 rounded pl-2 text-sm"
      onKeyDown={keepButtonKeys}
    >
      <Icons.ByName
        name="status-locked"
        className="h-4 w-4 shrink-0"
      />
      <span
        className="finding-badge-label whitespace-nowrap"
        aria-hidden="true"
      >
        {findings.Modality}
        <span className="finding-badge-detail"> · {readOnly}</span>
      </span>
      <button
        type="button"
        data-cy="load-findings"
        title={t('Load')}
        className="text-primary ml-1 h-6 truncate hover:underline disabled:opacity-50"
        disabled={loading}
        onClick={load}
      >
        {t('Load')}
      </button>
      <button
        type="button"
        data-cy="close-findings"
        title={t('Close')}
        aria-label={t('Close')}
        className="text-primary hover:bg-primary/25 h-6 w-6 shrink-0 rounded"
        onClick={() => grid.closeReview(viewportId)}
      >
        <Icons.Close />
      </button>
    </div>
  );
}
