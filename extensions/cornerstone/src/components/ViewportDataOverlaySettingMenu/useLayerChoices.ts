import { useEffect, useState } from 'react';
import { useSystem } from '@ohif/core';
import { useViewportGrid } from '@ohif/ui-next';

type Choice = {
  displaySet: AppTypes.DisplaySet;
  role: 'source' | 'collection' | 'layer';
  eligible: boolean;
};

/** Resolve split-series references only while the menu is open. */
export function useLayerChoices(viewportId: string) {
  const { servicesManager } = useSystem();
  const { displaySetService: catalog, viewportGridService: grid } = servicesManager.services;
  const [{ viewports }] = useViewportGrid();
  const pane = viewports.get(viewportId)?.assignment;
  const source = pane?.source;
  const [choices, setChoices] = useState<{ source: string; items: Choice[] }>();
  useEffect(() => {
    if (!source) {
      return;
    }
    let current: AbortController;
    async function update() {
      current?.abort();
      const request = new AbortController();
      current = request;
      const items = await Promise.all(
        catalog
          .getActiveDisplaySets()
          .filter(ds => !ds.unsupported && ds.displaySetInstanceUID !== source)
          .map(async displaySet => {
            const id = displaySet.displaySetInstanceUID;
            const role = grid.getOpenRole(id);
            let eligible = grid.isEligible(id, source);
            if (!eligible && role !== 'source') {
              try {
                const references = await catalog.resolveReferences(id);
                eligible = grid.isEligible(id, source, references);
              } catch {
                // The study can close, or a reference can arrive in a later series.
              }
            }
            return { displaySet, role, eligible };
          })
      );
      if (!request.signal.aborted) {
        setChoices({ source, items });
      }
    }
    const events = [catalog.EVENTS.DISPLAY_SETS_ADDED, catalog.EVENTS.DISPLAY_SETS_CHANGED];
    const subscriptions = events.map(event => catalog.subscribe(event, update));
    update();
    return () => {
      current?.abort();
      subscriptions.forEach(subscription => subscription.unsubscribe());
    };
  }, [catalog, grid, source]);

  const lookup = (id: string) => catalog.getDisplaySetByUID(id);
  const foregroundDisplaySets = (pane?.layers ?? [])
    .filter(layer => layer.displaySetId !== source)
    .map(layer => lookup(layer.displaySetId))
    .filter(Boolean);
  const overlayDisplaySets = Object.entries(pane?.display?.collections ?? {})
    .filter(([, access]) => access !== 'hide')
    .map(([id]) => lookup(id))
    .filter(Boolean);
  const selected = new Set(
    [...foregroundDisplaySets, ...overlayDisplaySets].map(ds => ds.displaySetInstanceUID)
  );
  const available =
    choices && choices.source === source
      ? choices.items.filter(({ displaySet }) => !selected.has(displaySet.displaySetInstanceUID))
      : [];
  return {
    backgroundDisplaySet: source && lookup(source),
    foregroundDisplaySets,
    overlayDisplaySets,
    potentialOverlayDisplaySets: available
      .filter(row => row.eligible && row.role === 'collection')
      .map(row => row.displaySet),
    potentialForegroundDisplaySets: available
      .filter(row => row.eligible && row.role !== 'collection')
      .map(row => row.displaySet),
    potentialBackgroundDisplaySets: available
      .filter(row => row.role === 'source' && row.displaySet.imageIds?.length)
      .map(row => row.displaySet),
  };
}
