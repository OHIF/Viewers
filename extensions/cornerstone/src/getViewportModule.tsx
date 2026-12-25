import React from 'react';
import type { Types } from '@ohif/core';

const Component = React.lazy(() => {
  return import(/* webpackPrefetch: true */ './Viewport/OHIFCornerstoneViewport');
});

/** The Cornerstone viewport host, loaded with its first use. */
export function OHIFCornerstoneViewport(props) {
  return (
    <React.Suspense fallback={<div>Loading...</div>}>
      <Component {...props} />
    </React.Suspense>
  );
}

/**
 * The extension's one viewport: every display set that Cornerstone draws
 * (images, reformats, fusion, 3D, video, whole slide, ECG, and the images a
 * SEG, an RTSTRUCT or a parametric map refers to) opens in this host.
 */
export default function getViewportModule({
  servicesManager,
  commandsManager,
}: Types.Extensions.ExtensionParams) {
  const ExtendedOHIFCornerstoneViewport = props => {
    const { toolbarService } = servicesManager.services;

    return (
      <OHIFCornerstoneViewport
        {...props}
        toolbarService={toolbarService}
        servicesManager={servicesManager}
        commandsManager={commandsManager}
      />
    );
  };

  return [
    {
      name: 'cornerstone',
      component: ExtendedOHIFCornerstoneViewport,
    },
  ];
}
