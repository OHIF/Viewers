import CineService from './CineService';

it('identifies the playing pane and releases each stopped element', () => {
  const service = new CineService();
  const stopClip = jest.fn();
  service.setServiceImplementation({ playClip: jest.fn(), stopClip, setIsCineEnabled: jest.fn() });
  const events = [];
  service.subscribe(CineService.EVENTS.CINE_STATE_CHANGED, evt => events.push(evt));
  const left = document.createElement('div');
  const right = document.createElement('div');
  service.playClip(left, { viewportId: 'left' });
  service.playClip(right, { viewportId: 'right' });
  service.stopClip(left, {});
  expect(events).toEqual([
    { element: left, isPlaying: true },
    { element: right, isPlaying: true },
    { element: left, isPlaying: false },
  ]);
  service.setViewportCineClosed('left');
  expect(service.isViewportCineClosed('right')).toBe(false);
  service.onModeExit();
  expect(service.isViewportCineClosed('left')).toBe(false);
  expect(stopClip).toHaveBeenCalledTimes(2);
  expect(service.startedClips.size).toBe(0);
});
