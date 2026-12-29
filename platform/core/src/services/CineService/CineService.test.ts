import CineService from './CineService';

function setup() {
  const service = new CineService();
  const stopClip = jest.fn();
  service.setServiceImplementation({
    playClip: jest.fn(),
    stopClip,
    getSyncedViewports: id => (id === 'pinned' ? [] : [{ viewportId: id === 'a' ? 'b' : 'a' }]),
  });
  return { service, stopClip };
}

it('shares one timer among related panes and leaves independent panes untouched', () => {
  const { service } = setup();
  const before = service.getState();
  service.setCine({ id: 'a', isPlaying: true, frameRate: 12 });
  const playing = service.getState();
  expect(playing.cines.a.owner).toBe('a');
  expect(playing.cines.b.owner).toBe('a');
  expect(playing.cines.pinned).toBeUndefined();
  expect(before.cines).toEqual({});
  service.setCine({ id: 'pinned', isPlaying: true });
  service.setCine({ id: 'b', isPlaying: false });
  expect(service.getState().cines.a.isPlaying).toBe(false);
  expect(service.getState().cines.pinned.isPlaying).toBe(true);
  expect(playing.cines.a.isPlaying).toBe(true);
});

it('does not re-publish the same state, stops clips once and clears mode state', () => {
  const { service, stopClip } = setup();
  const onChange = jest.fn();
  const unsubscribe = service.subscribeToState(onChange);
  const element = document.createElement('div');
  service.setCine({ id: 'a', isPlaying: true });
  service.setCine({ id: 'a', isPlaying: true });
  expect(onChange).toHaveBeenCalledTimes(1);
  service.playClip(element, { framesPerSecond: 24, viewportId: 'a' });
  service.setIsCineEnabled(false);
  service.stopClip(element);
  unsubscribe();
  service.onModeExit();
  expect(onChange).toHaveBeenCalledTimes(2);
  expect(stopClip).toHaveBeenCalledTimes(1);
  expect(service.getState()).toEqual({ isCineEnabled: false, cines: {} });
});

it('stops followers when the owner unmounts', () => {
  const { service } = setup();
  service.setCine({ id: 'a', isPlaying: true });
  service.releaseViewport('a');
  expect(service.getState().cines.a).toBeUndefined();
  expect(service.getState().cines.b.isPlaying).toBe(false);
});
