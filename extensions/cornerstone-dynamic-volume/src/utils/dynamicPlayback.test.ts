import CineService from '@ohif/core/src/services/CineService/CineService';

import {
  createDynamicVolume,
  deliverDimensionGroup,
  removeVolume,
} from '../__tests__/dynamicVolumeFixture';
import { cancelDynamicPlayback, playDynamicVolumeWhenLoaded } from './dynamicPlayback';

const VOLUME_ID = 'cornerstoneStreamingDynamicImageVolume:playback';

const pt4d = {
  displaySetInstanceUID: 'pt4d',
  isDynamicVolume: true,
  volumeId: VOLUME_ID,
} as unknown as AppTypes.DisplaySet;

/** The services of the viewers of a test. */
const viewers: AppTypes.ServicesManager[] = [];

/** A viewer, with its panes: the 4D series in ptAxial, a CT in ctAxial. */
function createViewer() {
  const cineService = new CineService();
  const grid = {
    activeViewportId: 'ptAxial',
    viewports: new Map([
      ['ptAxial', { viewportId: 'ptAxial', content: { viewportId: 'ptAxial', source: 'pt4d' } }],
      ['ctAxial', { viewportId: 'ctAxial', content: { viewportId: 'ctAxial', source: 'ct' } }],
    ]),
  };
  const viewportGridService = {
    getActiveViewportId: () => grid.activeViewportId,
    getState: () => grid,
  };
  const servicesManager = {
    services: { cineService, viewportGridService },
  } as unknown as AppTypes.ServicesManager;
  viewers.push(servicesManager);
  const play = () =>
    playDynamicVolumeWhenLoaded({ servicesManager, displaySet: pt4d, frameRate: 24 });
  const playback = () => cineService.getState().cines.ptAxial;
  return { servicesManager, cineService, grid, play, playback };
}

/** A viewer of the 4D series, of which the groups given have loaded. */
function setup({ loaded = [1] as number[], missing = {} as Record<number, number[]> } = {}) {
  const volume = createDynamicVolume({ volumeId: VOLUME_ID, numDimensionGroups: 3, missing });
  loaded.forEach(group => deliverDimensionGroup(volume, group));
  const loadRest = () =>
    [1, 2, 3]
      .filter(group => !volume.isDimensionGroupLoaded(group))
      .forEach(group => deliverDimensionGroup(volume, group));
  return { volume, loadRest, ...createViewer() };
}

afterEach(() => {
  viewers.splice(0).forEach(servicesManager => cancelDynamicPlayback(servicesManager));
  removeVolume(VOLUME_ID);
});

describe('the playback of a 4D series once it has loaded', () => {
  it('starts when the last dimension group loads, and not before', async () => {
    const { play, loadRest, playback, volume } = setup();
    const played = play();
    await Promise.resolve();
    expect(playback()).toBeUndefined();
    expect(volume.dimensionGroupNumber).toBe(1);

    loadRest();
    await expect(played).resolves.toBe(true);
    expect(playback()).toMatchObject({ isPlaying: true, frameRate: 24 });
  });

  it('holds the selected time point when groups arrive out of order', async () => {
    const { play, volume, playback } = setup({ loaded: [] });
    const played = play();
    expect(volume.dimensionGroupNumber).toBe(1);

    deliverDimensionGroup(volume, 3);
    expect(volume.dimensionGroupNumber).toBe(1);
    deliverDimensionGroup(volume, 2);
    expect(volume.dimensionGroupNumber).toBe(1);

    deliverDimensionGroup(volume, 1);
    await expect(played).resolves.toBe(true);
    expect(playback()).toMatchObject({ isPlaying: true });
  });

  it('keeps a selection made before the playback request', async () => {
    const { play, volume, loadRest } = setup({ loaded: [3] });
    volume.dimensionGroupNumber = 2;
    const played = play();
    expect(volume.dimensionGroupNumber).toBe(2);
    loadRest();
    await expect(played).resolves.toBe(true);
  });

  it('keeps the dimension group that the user showed before any loaded', async () => {
    const { play, volume, loadRest, playback } = setup({ loaded: [] });
    const played = play();
    volume.dimensionGroupNumber = 2;
    deliverDimensionGroup(volume, 3);
    expect(volume.dimensionGroupNumber).toBe(2);
    loadRest();
    await expect(played).resolves.toBe(false);
    expect(playback()).toBeUndefined();
  });

  it('settles without waiting for more frames if Cornerstone cancels the load', async () => {
    const { play, volume, playback } = setup();
    const played = play();
    volume.cancelLoading();
    await expect(played).resolves.toBe(false);
    expect(playback()).toBeUndefined();
  });

  it('starts at once for a series that has loaded', async () => {
    const { play, playback } = setup({ loaded: [1, 2, 3] });
    await expect(play()).resolves.toBe(true);
    expect(playback()).toMatchObject({ isPlaying: true });
  });

  it('plays an uneven series, whose groups show without the slices that they do not have', async () => {
    const { play, playback } = setup({ loaded: [1, 2, 3], missing: { 2: [1] } });
    await expect(play()).resolves.toBe(true);
    expect(playback()).toMatchObject({ isPlaying: true });
  });

  it('leaves the playback to the user who played or paused during the load', async () => {
    const { play, loadRest, playback, cineService } = setup();
    const played = play();
    cineService.setCine({ id: 'ptAxial', isPlaying: true, frameRate: 10 });
    cineService.setCine({ id: 'ptAxial', isPlaying: false });
    loadRest();
    await expect(played).resolves.toBe(false);
    expect(playback()).toMatchObject({ isPlaying: false, frameRate: 10 });
  });

  it('leaves the dimension group that the user showed during the load', async () => {
    const { play, loadRest, playback, volume } = setup();
    const played = play();
    volume.dimensionGroupNumber = 2;
    loadRest();
    await expect(played).resolves.toBe(false);
    expect(playback()).toBeUndefined();
    expect(volume.dimensionGroupNumber).toBe(2);
  });

  it('does not start when the active pane no longer shows the series, or after the mode exits', async () => {
    const first = setup();
    const notShown = first.play();
    first.grid.activeViewportId = 'ctAxial';
    first.loadRest();
    await expect(notShown).resolves.toBe(false);
    expect(first.cineService.getState().cines).toEqual({});
    removeVolume(VOLUME_ID);

    const second = setup();
    const exited = second.play();
    cancelDynamicPlayback(second.servicesManager);
    await expect(exited).resolves.toBe(false);
    expect(second.playback()).toBeUndefined();
  });

  it('goes on when another viewer of the series exits', async () => {
    const staying = setup();
    const exiting = createViewer();
    const played = staying.play();
    const exited = exiting.play();

    cancelDynamicPlayback(exiting.servicesManager);
    await expect(exited).resolves.toBe(false);
    staying.loadRest();

    await expect(played).resolves.toBe(true);
    expect(staying.playback()).toMatchObject({ isPlaying: true, frameRate: 24 });
    expect(exiting.playback()).toBeUndefined();
  });
});
