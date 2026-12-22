type LayerTarget = {
  viewportId?: string;
  displaySetInstanceUID: string;
  replace?: string;
};

/** Layers and findings belong to the pane whose menu adds or removes them. */
export function layerCommands({
  viewportGridService: grid,
  displaySetService,
  customizationService,
  uiNotificationService,
}: AppTypes.Services) {
  function removeDisplaySetLayer({
    viewportId = grid.getActiveViewportId(),
    displaySetInstanceUID: id,
  }: LayerTarget) {
    const pane = grid.getAssignment(viewportId);
    if (!pane || !id || id === pane.source) {
      return;
    }
    if (grid.getOpenRole(id) === 'collection') {
      grid.setCollectionAccess(viewportId, id, 'hide');
      return;
    }
    if (!pane.layers?.some(layer => layer.displaySetId === id)) {
      return;
    }
    return grid.setAssignments([
      {
        ...pane,
        opened: pane.opened === id ? undefined : pane.opened,
        layers: pane.layers.filter(layer => layer.displaySetId !== id),
      },
    ]);
  }

  async function addDisplaySetAsLayer({
    viewportId = grid.getActiveViewportId(),
    displaySetInstanceUID: id,
    replace,
  }: LayerTarget) {
    const pane = grid.getAssignment(viewportId);
    const displaySet = displaySetService.getDisplaySetByUID(id);
    if (!pane || !displaySet || id === pane.source || replace === id) {
      return;
    }

    const role = grid.getOpenRole(id);
    if (role !== 'source') {
      // A derived object can require reference resolution or a background
      // load. Leave its predecessor visible until this request succeeds.
      const result = await grid.open(viewportId, id, {
        // The menu adds to what the pane shows, and keeps its view. Only a
        // thumbnail open takes the place of other findings and navigates to
        // the first image that contains one.
        add: true,
        source: pane.source,
        view: pane.view ?? {},
      });
      if (result.status === 'rejected') {
        uiNotificationService.show({
          title: 'Unable to add layer',
          message: result.reason,
          type: 'error',
        });
      }
      if (replace && result.status === 'opened' && grid.getAssignment(viewportId)?.opened === id) {
        await removeDisplaySetLayer({ viewportId, displaySetInstanceUID: replace });
      }
      return result;
    }

    if (
      !grid.isEligible(id, pane.source) ||
      pane.layers?.some(layer => layer.displaySetId === id)
    ) {
      return;
    }
    const defaults = customizationService.getCustomization(
      'cornerstone.modalityOverlayDefaultColorMaps'
    );
    const settings = defaults?.defaultSettings?.[displaySet.Modality];
    const newLayer = {
      displaySetId: id,
      appearance: {
        colormap: { name: settings?.colormap ?? 'hsv' },
        opacity: settings?.opacity ?? 0.5,
      },
    };
    const layers = pane.layers ?? [];
    if (replace && !layers.some(layer => layer.displaySetId === replace)) {
      return;
    }
    await grid.setAssignments([
      {
        ...pane,
        opened: replace && pane.opened === replace ? undefined : pane.opened,
        layers: replace
          ? layers.map(layer => (layer.displaySetId === replace ? newLayer : layer))
          : [...layers, newLayer],
      },
    ]);
  }

  return { addDisplaySetAsLayer, removeDisplaySetLayer };
}
