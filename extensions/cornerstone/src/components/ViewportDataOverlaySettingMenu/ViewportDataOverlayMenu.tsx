import React, { useState } from 'react';
import {
  Button,
  Icons,
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Switch,
} from '@ohif/ui-next';
import { useSystem } from '@ohif/core';
import { useTranslation } from 'react-i18next';
import SelectItemWithModality from '../SelectItemWithModality';
import { useViewportRendering } from '../../hooks/useViewportRendering';
import { useLayerChoices } from './useLayerChoices';
import { canEditOpened } from '../../utils/loadOpened';

type LayerRowProps = {
  current?: AppTypes.DisplaySet;
  choices: AppTypes.DisplaySet[];
  collection: boolean;
  onSelect: (id: string) => void;
  onLoad?: () => void;
  onRemove: () => void;
};

function LayerRow({ current, choices, collection, onSelect, onLoad, onRemove }: LayerRowProps) {
  const { t } = useTranslation();
  const label = current?.label?.toUpperCase();
  const Icon = collection ? Icons.LayerSegmentation : Icons.LayerForeground;
  const placeholder = collection
    ? t('Common:SELECT A SEGMENTATION')
    : t('Common:SELECT A FOREGROUND');
  return (
    <div className="mb-1 flex items-center">
      <Icon className="text-muted-foreground mr-1 h-6 w-6 flex-shrink-0" />
      <Select
        value={current?.displaySetInstanceUID ?? ''}
        onValueChange={onSelect}
      >
        <SelectTrigger className="flex-1">
          <SelectValue
            data-cy={collection && current ? `overlay-ds-select-value-${label}` : undefined}
            placeholder={placeholder}
          >
            {label}
          </SelectValue>
        </SelectTrigger>
        <SelectContent>
          {(current ? [current, ...choices] : choices).map(item => (
            <SelectItem
              key={item.displaySetInstanceUID}
              value={item.displaySetInstanceUID}
              className="pr-2"
            >
              <SelectItemWithModality
                displaySet={item}
                dataCY={!current && collection ? item.label : undefined}
              />
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="icon"
            className="ml-2 flex-shrink-0"
            dataCY={collection && current ? `overlay-ds-more-button-${label}` : undefined}
          >
            <Icons.More className="h-4 w-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start">
          {onLoad && <DropdownMenuItem onClick={onLoad}>{t('Common:Load')}</DropdownMenuItem>}
          <DropdownMenuItem
            data-cy={collection && current ? `overlay-ds-remove-button-${label}` : undefined}
            onClick={onRemove}
          >
            {current ? t('Common:Remove') : t('Common:Cancel')}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

export default function ViewportDataOverlayMenu({ viewportId }: { viewportId: string }) {
  const { commandsManager, servicesManager } = useSystem();
  const { viewportGridService } = servicesManager.services;
  const { t } = useTranslation();
  const [pending, setPending] = useState<'foreground' | 'collection'>();
  const { toggleColorbar, hasColorbar } = useViewportRendering(viewportId);
  const {
    backgroundDisplaySet,
    potentialOverlayDisplaySets,
    potentialForegroundDisplaySets,
    potentialBackgroundDisplaySets,
    overlayDisplaySets,
    foregroundDisplaySets,
  } = useLayerChoices(viewportId);

  function renderRows(collection: boolean) {
    const kind = collection ? 'collection' : 'foreground';
    const choices = collection ? potentialOverlayDisplaySets : potentialForegroundDisplaySets;
    const selected = collection ? overlayDisplaySets : foregroundDisplaySets;
    const rows = pending === kind ? [...selected, undefined] : selected;
    return rows.map(current => {
      const id = current?.displaySetInstanceUID;
      // A report loaded in a view-only viewport is shared, with no open
      // badge. Offer Load on that report in an editable viewport.
      const canLoad =
        current?.Modality === 'SR' &&
        !viewportGridService.isLocked(viewportId) &&
        viewportGridService
          .getCollectionShares()
          .some(share => share.collectionId === id && share.access === 'view') &&
        canEditOpened(servicesManager.services, current);
      return (
        <LayerRow
          key={id ?? kind}
          current={current}
          choices={choices}
          collection={collection}
          onSelect={displaySetInstanceUID => {
            commandsManager.runCommand('addDisplaySetAsLayer', {
              viewportId,
              displaySetInstanceUID,
              replace: id,
            });
            setPending(undefined);
          }}
          onLoad={
            canLoad
              ? () => commandsManager.run('loadOpened', { viewportId, displaySetInstanceUID: id })
              : undefined
          }
          onRemove={() => {
            if (id) {
              commandsManager.runCommand('removeDisplaySetLayer', {
                viewportId,
                displaySetInstanceUID: id,
              });
            } else {
              setPending(undefined);
            }
          }}
        />
      );
    });
  }

  return (
    <div
      className="bg-popover flex h-full w-[275px] flex-col rounded-md p-1.5"
      data-cy={`viewport-data-overlay-menu-${viewportId}`}
    >
      <div className="flex">
        <Button
          variant="ghost"
          className="text-primary flex items-center p-1"
          onClick={() => setPending('foreground')}
          disabled={!potentialForegroundDisplaySets.length}
        >
          <Icons.Plus className="h-4 w-4" />
          {t('Common:Foreground')}
        </Button>
        <Button
          variant="ghost"
          className="text-primary ml-2 flex items-center"
          disabled={!potentialOverlayDisplaySets.length}
          onClick={() => setPending('collection')}
          dataCY={`AddSegmentationDataOverlay-${viewportId}`}
        >
          <Icons.Plus className="h-4 w-4" />
          {t('Common:Segmentation')}
        </Button>
      </div>
      <div className="my-2 ml-1">{renderRows(true)}</div>
      <div className="ml-1">{renderRows(false)}</div>
      <div className="my-1 flex items-center px-1">
        <Icons.LayerBackground className="text-muted-foreground mr-1 h-6 w-6 flex-shrink-0" />
        <Select
          value={backgroundDisplaySet?.displaySetInstanceUID}
          onValueChange={id => viewportGridService.open(viewportId, id)}
        >
          <SelectTrigger
            className="flex-1"
            data-cy={`overlay-background-ds-select-${viewportId}`}
          >
            <SelectValue>
              {(
                backgroundDisplaySet?.SeriesDescription ||
                backgroundDisplaySet?.label ||
                'background'
              ).toUpperCase()}
            </SelectValue>
          </SelectTrigger>
          <SelectContent>
            {potentialBackgroundDisplaySets.map(displaySet => (
              <SelectItem
                key={displaySet.displaySetInstanceUID}
                value={displaySet.displaySetInstanceUID}
                className="pr-2"
              >
                <SelectItemWithModality displaySet={displaySet} />
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      {foregroundDisplaySets.length > 0 && (
        <label className="text-muted-foreground mt-1 ml-7 flex cursor-pointer items-center text-sm">
          <Switch
            className="mr-2"
            checked={hasColorbar}
            onCheckedChange={() => toggleColorbar()}
          />
          {t('Tools:Colorbar')}
        </label>
      )}
    </div>
  );
}
