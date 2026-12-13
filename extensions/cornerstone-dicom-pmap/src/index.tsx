import { id } from './id';
import React from 'react';
import getSopClassHandlerModule from './getSopClassHandlerModule';

const OHIFCornerstoneViewport = React.lazy(async () => ({
  default: (await import('@ohif/extension-cornerstone')).OHIFCornerstoneViewport,
}));

const extension = {
  id,
  getViewportModule({ servicesManager, extensionManager, commandsManager }) {
    function Viewport(props) {
      return (
        <React.Suspense fallback={<div>Loading...</div>}>
          <OHIFCornerstoneViewport
            {...props}
            servicesManager={servicesManager}
            commandsManager={commandsManager}
            extensionManager={extensionManager}
          />
        </React.Suspense>
      );
    }
    return [{ name: 'dicom-pmap', component: Viewport }];
  },
  getSopClassHandlerModule,
};

export default extension;
