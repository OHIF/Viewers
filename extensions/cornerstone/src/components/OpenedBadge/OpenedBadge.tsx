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
 * Load shares this SEG, RTSTRUCT or SR with compatible viewports.
 * Close restores what this viewport showed before it opened.
 */
export default function OpenedBadge({ viewportId }: { viewportId: string }) {
  const { commandsManager, servicesManager } = useSystem();
  const { viewportGridService: grid, displaySetService: catalog } = servicesManager.services;
  const { t } = useTranslation('Common');
  const [loading, setLoading] = useState(false);
  const pending = useSyncExternalStore(
    notify => grid.subscribe(grid.EVENTS.LOAD_STATE_CHANGED, notify).unsubscribe,
    () => grid.getLoadState(viewportId)
  );
  const id = useSyncExternalStore(grid.subscribeToState, () => grid.get(viewportId)?.opened);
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
      commandsManager.run('loadOpened', { viewportId, displaySetInstanceUID: id })
    ).finally(() => setLoading(false));
  }

  const readOnly = t('Read only');
  return (
    <div
      data-cy={`OpenedBadge-${viewportId}`}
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
        data-cy="load-opened"
        title={t('Load')}
        className="text-primary ml-1 h-6 truncate hover:underline disabled:opacity-50"
        disabled={loading}
        onClick={load}
      >
        {t('Load')}
      </button>
      <button
        type="button"
        data-cy="close-opened"
        title={t('Close')}
        aria-label={t('Close')}
        className="text-primary hover:bg-primary/25 h-6 w-6 shrink-0 rounded"
        onClick={() => grid.close(viewportId)}
      >
        <Icons.Close />
      </button>
    </div>
  );
}
