function initDefaultToolGroup(extensionManager, toolGroupService, toolGroupId) {
  const utilityModule = extensionManager.getModuleEntry(
    '@ohif/extension-cornerstone.utilityModule.tools'
  );
  const { toolNames, Enums } = utilityModule.exports;

  toolGroupService.createToolGroupAndAddTools(toolGroupId, {
    active: [
      {
        toolName: toolNames.WindowLevel,
        bindings: [{ mouseButton: Enums.MouseBindings.Primary }],
      },
    ],
  });
}

function initMPRToolGroup(extensionManager, toolGroupService, commandsManager) {
  const utilityModule = extensionManager.getModuleEntry(
    '@ohif/extension-cornerstone.utilityModule.tools'
  );
  const { toolNames } = utilityModule.exports;

  toolGroupService.createToolGroupAndAddTools('mpr', {
    disabled: [
      {
        toolName: toolNames.Crosshairs,
        configuration: {
          viewportIndicators: true,
          getReferenceLineColor: utilityModule.exports.getReferenceLineColor,
        },
      },
    ],
  });
}

function initToolGroups({ extensionManager, toolGroupService, commandsManager }) {
  initDefaultToolGroup(extensionManager, toolGroupService, 'default');
  initMPRToolGroup(extensionManager, toolGroupService, commandsManager);
}

export default initToolGroups;
