import { id } from './id';
import commandsModule from './commandsModule';
import getPanelModule from './getPanelModule';
import getHangingProtocolModule from './getHangingProtocolModule';
import { cancelDynamicPlayback } from './utils/dynamicPlayback';
import { cancelSegmentationsChart } from './utils/segmentationsChart';

/**
 * You can remove any of the following modules if you don't need them.
 */
const dynamicVolumeExtension = {
  /**
   * Only required property. Should be a unique value across all extensions.
   * You ID can be anything you want, but it should be unique.
   */
  id,

  /**
   * A chart or a playback of the exiting viewer that waits for its 4D series
   * to load does not start; those of another viewer go on.
   *
   * The images computed from the 4D series and the charts of the segmentations
   * are rows of the catalog of their viewer: its display set service ends the
   * session after this, and calls the `release` of each row, which frees the
   * volume and the images of a computed image. The rows of another viewer
   * stay.
   *
   * The extension leaves the size of the Cornerstone cache to the application
   * (`maxCacheSize` of the app config): a 4D PET of 40 dimension groups of
   * 235 slices of 112 x 112 takes 460 MB of it.
   */
  onModeExit: ({ servicesManager }: withAppTypes) => {
    cancelDynamicPlayback(servicesManager);
    cancelSegmentationsChart(servicesManager);
  },
  /**
   * PanelModule should provide a list of panels that will be available in OHIF
   * for Modes to consume and render. Each panel is defined by a {name,
   * iconName, iconLabel, label, component} object. Example of a panel module
   * is the StudyBrowserPanel that is provided by the default extension in OHIF.
   */
  getPanelModule,
  /**
   * ViewportModule should provide a list of viewports that will be available in OHIF
   * for Modes to consume and use in the viewports. Each viewport is defined by
   * {name, component} object. Example of a viewport module is the CornerstoneViewport
   * that is provided by the Cornerstone extension in OHIF.
   */
  getHangingProtocolModule,
  /**
   * CommandsModule should provide a list of commands that will be available in OHIF
   * for Modes to consume and use in the viewports. Each command is defined by
   * an object of { actions, definitions, defaultContext } where actions is an
   * object of functions, definitions is an object of available commands, their
   * options, and defaultContext is the default context for the command to run against.
   */
  getCommandsModule: ({ servicesManager, commandsManager, extensionManager }) => {
    return commandsModule({
      servicesManager,
      commandsManager,
      extensionManager,
    });
  },
};

export { dynamicVolumeExtension as default };
export { extensionCornerstoneDynamicVolumeLog } from './log';
