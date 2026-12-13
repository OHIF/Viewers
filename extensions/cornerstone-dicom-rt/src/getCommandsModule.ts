import type { Types } from '@ohif/core';

const commandsModule = ({ commandsManager }: Types.Extensions.ExtensionParams) => {
  const actions = {
    hydrateRTSDisplaySet: ({ displaySet, viewportId }) => {
      if (displaySet.Modality !== 'RTSTRUCT') {
        throw new Error('Display set is not an RTSTRUCT');
      }

      return commandsManager.runCommand('hydrateSecondaryDisplaySet', { displaySet, viewportId });
    },
  };

  const definitions = {
    hydrateRTSDisplaySet: {
      commandFn: actions.hydrateRTSDisplaySet,
      storeContexts: [],
      options: {},
    },
  };

  return {
    actions,
    definitions,
    defaultContext: 'cornerstone-dicom-rt',
  };
};

export default commandsModule;
