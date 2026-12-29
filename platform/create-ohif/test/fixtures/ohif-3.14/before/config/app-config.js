/** @type {AppTypes.Config} */
window.config = {
  routerBasename: null,
  extensions: [],
  modes: [],
  customizationService: ['@ohif/extension-default.customizationModule.metadataDisplaySet'],
  showStudyList: true,
  useCPURendering: false,
  genericViewports: {
    enabled: false,
    viewportRendering: 'webgl',
  },
  strictZSpacingForVolumeViewport: true,
  defaultDataSourceName: 'dicomweb',
  dataSources: [],
};
