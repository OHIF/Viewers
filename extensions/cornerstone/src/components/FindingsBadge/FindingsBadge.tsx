import React, { useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { useCustomization, useSystem } from '@ohif/core';
import { useViewportGrid, Icons } from '@ohif/ui-next';

/** The collection explicitly opened in a pane. Other panes sharing its
 * findings keep their own editing controls and navigation.
 */
export default function FindingsBadge({ viewportId }: { viewportId: string }) {
  const { commandsManager, servicesManager } = useSystem();
  const {
    viewportGridService: grid,
    displaySetService: catalog,
    uiNotificationService,
    segmentationService,
  } = servicesManager.services;
  const [{ viewports }] = useViewportGrid();
  const { t } = useTranslation('Common');
  const disableSegmentEditing = useCustomization<boolean>('panelSegmentation.disableEditing');
  const disableReportEditing = useCustomization<boolean>('panelMeasurement.disableEditing');
  const [copying, setCopying] = useState(false);
  const load = useSyncExternalStore(
    notify => grid.subscribe(grid.EVENTS.PANE_LOAD_STATE_CHANGED, notify).unsubscribe,
    () => grid.getPaneLoadState(viewportId)
  );
  const pane = viewports.get(viewportId)?.assignment;
  const id = pane?.opened;
  if (!id || !pane.display?.collections?.[id] || load?.displaySetId === id) {
    return null;
  }
  const original = catalog.getDisplaySetByUID(id);
  if (!original?.isLoaded) {
    return null;
  }
  const { Modality: modality } = original;
  const isReport = modality === 'SR';
  const target = isReport ? pane.display.drawTo : pane.display.activeSegmentationId;
  const copy = target && segmentationService.getWorkingCopy(target);
  const editing = pane.display.editing !== false && copy?.provenance.sourceCollectionId === id;
  if (pane.display.collections[id] === 'hide' && !editing) {
    return null;
  }
  const canCopy =
    !editing &&
    (isReport
      ? !disableReportEditing && original.canEdit?.()
      : !disableSegmentEditing && (modality === 'SEG' || modality === 'RTSTRUCT'));

  async function edit() {
    setCopying(true);
    const command = isReport ? 'editStructuredReport' : 'editCopy';
    const target = isReport ? { displaySetInstanceUID: id } : { segmentationId: id };
    try {
      await commandsManager.runCommand(command, { viewportId, ...target });
    } catch (error) {
      uiNotificationService.show({
        title: t('Edit a copy'),
        message: error instanceof Error ? error.message : String(error),
        type: 'error',
      });
    }
    setCopying(false);
  }

  return (
    <div
      data-cy={`FindingsBadge-${viewportId}`}
      title={original.SeriesDescription || original.label}
      className="finding-badge bg-popover text-foreground flex h-6 items-center gap-1 rounded px-2 text-sm"
    >
      <Icons.ByName
        name={editing ? 'pencil' : 'status-locked'}
        className="h-4 w-4"
      />
      <span className="whitespace-nowrap">
        {modality}
        <span className="finding-badge-detail">
          {' '}
          · {editing ? t('Editing copy') : t('Read only')}
        </span>
      </span>
      {canCopy && (
        <button
          type="button"
          data-cy="edit-finding-copy"
          title={t('Edit a copy')}
          className="text-primary ml-1 hover:underline disabled:opacity-50"
          disabled={copying}
          onClick={edit}
        >
          <Icons.Copy className="finding-badge-copy h-4 w-4" />
          <span className="finding-badge-detail">{t('Edit a copy')}</span>
        </button>
      )}
    </div>
  );
}
