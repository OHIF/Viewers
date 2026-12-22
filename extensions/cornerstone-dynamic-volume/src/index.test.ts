// The panels need the React modules of other extensions; these tests do not show them.
jest.mock('./getPanelModule', () => () => []);

import { cache } from '@cornerstonejs/core';
import CineService from '@ohif/core/src/services/CineService/CineService';
import DisplaySetService from '@ohif/core/src/services/DisplaySetService/DisplaySetService';

import {
  createDynamicVolume,
  deliverDimensionGroup,
  removeVolume,
} from './__tests__/dynamicVolumeFixture';
import dynamicVolumeExtension from './index';
import { computeImageFromDimensionGroups } from './utils/computedImages';

const VOLUME_ID = 'cornerstoneStreamingDynamicImageVolume:extension';

const pt4d = {
  displaySetInstanceUID: 'pt4d',
  StudyInstanceUID: 'study',
  isDynamicVolume: true,
  volumeId: VOLUME_ID,
  instances: [],
} as AppTypes.DisplaySet;

/** The display set services of a test; each ends its session after the test. */
const catalogs: DisplaySetService[] = [];

/** A viewer: its services, and the commands of the extension over them. */
function createViewer() {
  const cineService = new CineService();
  const displaySetService = new DisplaySetService();
  displaySetService.addDisplaySets(pt4d);
  catalogs.push(displaySetService);
  const viewportGridService = {
    getActiveViewportId: () => 'ptAxial',
    getState: () => ({
      viewports: new Map([['ptAxial', { viewportId: 'ptAxial', assignment: { source: 'pt4d' } }]]),
    }),
  };
  const servicesManager = {
    services: { cineService, displaySetService, viewportGridService },
  } as unknown as AppTypes.ServicesManager;
  // The extension manager gives the same parameters to each module and hook of the extension.
  const params = { servicesManager, commandsManager: {}, extensionManager: {} } as never;
  const { actions } = dynamicVolumeExtension.getCommandsModule(params);
  const play = () => actions.playDynamicVolumeWhenLoaded({ displaySet: pt4d, frameRate: 24 });
  return { cineService, displaySetService, params, play };
}

afterEach(() => {
  catalogs.splice(0).forEach(displaySetService => displaySetService.onModeExit());
  removeVolume(VOLUME_ID);
});

describe('the 4D extension', () => {
  it('leaves the size of the Cornerstone cache to the application', async () => {
    const maxCacheSize = cache.getMaxCacheSize();
    await (
      dynamicVolumeExtension as { preRegistration?: (params: unknown) => unknown }
    ).preRegistration?.({
      servicesManager: { services: {} },
      commandsManager: {},
      configuration: {},
    });
    expect(cache.getMaxCacheSize()).toBe(maxCacheSize);
  });

  it('cancels at the mode exit of a viewer the playback of that viewer that waits for its 4D series to load, and only that one', async () => {
    const volume = createDynamicVolume({ volumeId: VOLUME_ID, numDimensionGroups: 2 });
    deliverDimensionGroup(volume, 1);
    const exiting = createViewer();
    const staying = createViewer();

    const exited = exiting.play();
    const played = staying.play();
    dynamicVolumeExtension.onModeExit(exiting.params);
    deliverDimensionGroup(volume, 2);

    await expect(exited).resolves.toBe(false);
    expect(exiting.cineService.getState().cines).toEqual({});
    await expect(played).resolves.toBe(true);
    expect(staying.cineService.getState().cines.ptAxial).toMatchObject({ isPlaying: true });
  });

  it('leaves the computed images to the display set service of their viewer, which frees them as its session ends', () => {
    const volume = createDynamicVolume({ volumeId: VOLUME_ID, numDimensionGroups: 2 });
    [1, 2].forEach(group => deliverDimensionGroup(volume, group));
    const exiting = createViewer();
    const staying = createViewer();
    const compute = (displaySetService: DisplaySetService) =>
      computeImageFromDimensionGroups({
        dynamicDisplaySet: pt4d,
        operation: 'SUM',
        dimensionGroupNumbers: [1, 2],
        displaySetService,
      });
    const theirs = compute(exiting.displaySetService);
    const mine = compute(staying.displaySetService);

    // The extension exits first; the services of the viewer follow.
    dynamicVolumeExtension.onModeExit(exiting.params);
    expect(cache.getVolume(theirs.volumeId)).toBeDefined();
    exiting.displaySetService.onModeExit();

    expect(cache.getVolume(theirs.volumeId)).toBeUndefined();
    expect(theirs.imageIds.some(imageId => !!cache.getImage(imageId))).toBe(false);
    expect(cache.getVolume(mine.volumeId)).toBeDefined();
    expect(staying.displaySetService.getDisplaySetByUID(mine.displaySetInstanceUID)).toBe(mine);
  });
});
