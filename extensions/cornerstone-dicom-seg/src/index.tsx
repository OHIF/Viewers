import { id } from './id';
import React from 'react';

import getSopClassHandlerModule from './getSopClassHandlerModule';
import getHangingProtocolModule from './getHangingProtocolModule';
import getCommandsModule from './commandsModule';
import getCustomizationModule from './getCustomizationModule';
import { getToolbarModule } from './getToolbarModule';

// The same viewport handles a scan, an isolated read, and a layered scan.
const OHIFCornerstoneViewport = React.lazy(async () => ({
  default: (await import('@ohif/extension-cornerstone')).OHIFCornerstoneViewport,
}));

/**
 * You can remove any of the following modules if you don't need them.
 */
const extension = {
  /**
   * Only required property. Should be a unique value across all extensions.
   * You ID can be anything you want, but it should be unique.
   */
  id,
  getCommandsModule,
  getCustomizationModule,
  getToolbarModule,
  getViewportModule({ servicesManager, extensionManager, commandsManager }) {
    function Viewport(props) {
      return (
        <React.Suspense fallback={<div>Loading...</div>}>
          <OHIFCornerstoneViewport
            {...props}
            servicesManager={servicesManager}
            extensionManager={extensionManager}
            commandsManager={commandsManager}
          />
        </React.Suspense>
      );
    }

    return [{ name: 'dicom-seg', component: Viewport }];
  },
  /**
   * SopClassHandlerModule should provide a list of sop class handlers that will be
   * available in OHIF for Modes to consume and use to create displaySets from Series.
   * Each sop class handler is defined by a { name, sopClassUids, getDisplaySetsFromSeries}.
   * Examples include the default sop class handler provided by the default extension
   */
  getSopClassHandlerModule,
  getHangingProtocolModule,
};

export default extension;
