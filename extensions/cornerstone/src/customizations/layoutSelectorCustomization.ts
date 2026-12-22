export default {
  'layoutSelector.advancedPresetGenerator': ({
    servicesManager,
  }: {
    servicesManager: AppTypes.ServicesManager;
  }) => {
    const { hangingProtocolService, viewportGridService, displaySetService } =
      servicesManager.services;
    const viewportId = viewportGridService.getActiveViewportId();
    const source = viewportId && viewportGridService.getAssignment(viewportId)?.source;
    const displaySet = source && displaySetService.getDisplaySetByUID(source);
    if (!displaySet) {
      return [];
    }

    // Offer registered presets even when the mode limits automatic matching.
    // Review panes already name their source in the grid assignment.
    return Array.from(hangingProtocolService.protocols.values())
      .filter(
        (protocol): protocol is AppTypes.HangingProtocol.Protocol =>
          typeof protocol !== 'function' && !!protocol.isPreset
      )
      .map(protocol => {
        const selectors = Object.values(protocol.displaySetSelectors ?? {});
        return {
          icon: protocol.icon,
          title: protocol.name,
          commandOptions: { protocolId: protocol.id },
          disabled:
            selectors.length > 0 &&
            !hangingProtocolService.areRequiredSelectorsValid(selectors, displaySet),
        };
      });
  },
  'layoutSelector.commonPresets': [
    {
      icon: 'layout-common-1x1',
      commandOptions: {
        numRows: 1,
        numCols: 1,
      },
    },
    {
      icon: 'layout-common-1x2',
      commandOptions: {
        numRows: 1,
        numCols: 2,
      },
    },
    {
      icon: 'layout-common-2x2',
      commandOptions: {
        numRows: 2,
        numCols: 2,
      },
    },
    {
      icon: 'layout-common-2x3',
      commandOptions: {
        numRows: 2,
        numCols: 3,
      },
    },
  ],
};
