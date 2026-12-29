import React from 'react';
import getSopClassHandlerModule from './getSopClassHandlerModule';
import { id } from './id.js';

const Component = React.lazy(() => {
  return import(/* webpackPrefetch: true */ './viewports/EncapsulatedDocumentViewport');
});

const DocumentViewport = props => {
  return (
    <React.Suspense fallback={<div>Loading...</div>}>
      <Component {...props} />
    </React.Suspense>
  );
};

const dicomPDFExtension = {
  id,
  getViewportModule() {
    return [{ name: 'dicom-pdf', component: DocumentViewport }];
  },
  getSopClassHandlerModule,
};

export default dicomPDFExtension;
export { extensionDicomPdfLog } from './log';
