type LayerTarget = {
  viewportId?: string;
  displaySetInstanceUID: string;
  replace?: string;
};

/** The overlay menu of a viewport adds and removes layers and segmentations in that viewport alone. */
export function layerCommands({
  viewportGridService: grid,
  displaySetService,
  customizationService,
}: AppTypes.Services) {
  function removeDisplaySetLayer({
    viewportId = grid.getActiveViewportId(),
    displaySetInstanceUID: id,
  }: LayerTarget) {
    const shown = grid.get(viewportId);
    if (!shown || !id || id === shown.source) {
      return;
    }
    if (grid.getOpenRole(id) === 'collection') {
      grid.setCollectionAccess(viewportId, id, 'hide');
    } else if (shown.layers?.some(layer => layer.displaySetId === id)) {
      grid.update(viewportId, { layers: shown.layers.filter(layer => layer.displaySetId !== id) });
    }
  }

  async function addDisplaySetAsLayer({
    viewportId = grid.getActiveViewportId(),
    displaySetInstanceUID: id,
    replace,
  }: LayerTarget) {
    const shown = grid.get(viewportId);
    const displaySet = displaySetService.getDisplaySetByUID(id);
    if (!shown || !displaySet || id === shown.source || replace === id) {
      return;
    }

    if (grid.getOpenRole(id) !== 'source') {
      // A derived object can require reference resolution or a background
      // load. Leave its predecessor visible until this request succeeds.
      const result = await grid.open(viewportId, id, {
        // The menu adds to what the viewport shows, and keeps its view. Only a
        // thumbnail open takes the place of what is open there and navigates to
        // the first image that contains a segment or a finding.
        add: true,
        source: shown.source,
        view: shown.view ?? {},
      });
      // A saved revision can resolve to the very overlay it would replace.
      // Hiding that collection would hide the successful open too.
      if (replace && result.status === 'opened' && displaySet.resolveOpen?.() !== replace) {
        removeDisplaySetLayer({ viewportId, displaySetInstanceUID: replace });
      }
      return result;
    }

    const layers = shown.layers ?? [];
    if (
      !grid.isEligible(id, shown.source) ||
      layers.some(layer => layer.displaySetId === id) ||
      (replace && !layers.some(layer => layer.displaySetId === replace))
    ) {
      return;
    }
    const defaults = customizationService.getCustomization(
      'cornerstone.modalityOverlayDefaultColorMaps'
    );
    const settings = defaults?.defaultSettings?.[displaySet.Modality];
    const added = {
      displaySetId: id,
      appearance: {
        colormap: { name: settings?.colormap ?? 'hsv' },
        opacity: settings?.opacity ?? 0.5,
      },
    };
    grid.update(viewportId, {
      layers: replace
        ? layers.map(layer => (layer.displaySetId === replace ? added : layer))
        : [...layers, added],
    });
  }

  return { addDisplaySetAsLayer, removeDisplaySetLayer };
}
