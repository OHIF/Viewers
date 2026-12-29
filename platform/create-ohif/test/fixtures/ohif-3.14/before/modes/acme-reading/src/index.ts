import { id, ohif, dicomRT } from './ids';
import initToolGroups from './initToolGroups';
import toolbarButtons from './toolbarButtons';

const tracked = {
  measurements: '@ohif/extension-measurement-tracking.panelModule.trackedMeasurements',
  thumbnailList: '@ohif/extension-measurement-tracking.panelModule.seriesList',
  viewport: '@ohif/extension-measurement-tracking.viewportModule.cornerstone-tracked',
};

const dicomsr = {
  sopClassHandler: '@ohif/extension-cornerstone-dicom-sr.sopClassHandlerModule.dicom-sr',
  viewport: '@ohif/extension-cornerstone-dicom-sr.viewportModule.dicom-sr',
};

const dicomSeg = {
  sopClassHandler: '@ohif/extension-cornerstone-dicom-seg.sopClassHandlerModule.dicom-seg',
  viewport: '@ohif/extension-cornerstone-dicom-seg.viewportModule.dicom-seg',
};

function modeFactory() {
  return {
    id,
    routeName: 'reading',
    displayName: 'Reading',
    onModeEnter: ({ servicesManager, extensionManager, commandsManager }: withAppTypes) => {
      const { toolbarService, toolGroupService } = servicesManager.services;
      initToolGroups({ extensionManager, toolGroupService, commandsManager });
      toolbarService.register(toolbarButtons);
      toolbarService.updateSection(toolbarService.sections.viewportActionMenu.topRight, [
        'modalityLoadBadge',
        'trackingStatus',
      ]);
    },
    routes: [
      {
        path: 'reading',
        layoutTemplate: () => ({
          id: ohif.layout,
          props: {
            leftPanels: [tracked.thumbnailList],
            rightPanels: [tracked.measurements],
            viewports: [
              // Images, and the measurements drawn on them.
              {
                namespace: tracked.viewport,
                displaySetsToDisplay: [ohif.sopClassHandler],
              },
              {
                namespace: dicomsr.viewport,
                displaySetsToDisplay: [dicomsr.sopClassHandler],
              },
              {
                namespace: dicomSeg.viewport,
                displaySetsToDisplay: [dicomSeg.sopClassHandler],
              },
              {
                namespace: dicomRT.viewport,
                displaySetsToDisplay: [dicomRT.sopClassHandler],
              },
            ],
          },
        }),
      },
    ],
    extensions: {
      '@ohif/extension-default': '^3.14.0',
      '@ohif/extension-cornerstone': '^3.14.0',
      '@ohif/extension-measurement-tracking': '^3.14.0',
    },
    hangingProtocol: ['@acme/fusion', 'default'],
    sopClassHandlers: [
      dicomSeg.sopClassHandler,
      dicomRT.sopClassHandler,
      ohif.sopClassHandler,
      dicomsr.sopClassHandler,
    ],
  };
}

export default { id, modeFactory };
