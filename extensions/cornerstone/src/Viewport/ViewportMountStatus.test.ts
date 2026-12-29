import { createElement } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { PubSubService } from '@ohif/core';
import { EVENTS } from '@cornerstonejs/core';
import i18n from '@ohif/i18n';

import ViewportMountStatus from './ViewportMountStatus';

jest.mock('@ohif/core', () => ({
  PubSubService: jest.requireActual(
    '../../../../platform/core/src/services/_shared/pubSubServiceInterface'
  ).PubSubService,
}));
jest.mock('@ohif/ui-next', () => ({
  Button: ({ onClick, children }) =>
    jest.requireActual('react').createElement('button', { onClick }, children),
}));

const VIDEO_FAILED =
  'Could not display the requested video frame. The previous frame is still shown.';

class Service extends PubSubService {
  status = 'rendered';
  missingImages?: 'some' | 'all';
  retryMount = jest.fn();
  retryImages = jest.fn();
  constructor() {
    super({ RENDER_STATE_CHANGED: 'renderStateChanged' });
  }
  getRenderState = () => ({ status: this.status, missingImages: this.missingImages });
  setStatus(status: string) {
    this.status = status;
    this._broadcastEvent(this.EVENTS.RENDER_STATE_CHANGED, {});
  }
}

function pane() {
  const service = new Service();
  const element = document.createElement('div');
  const mountVideo = () => {
    const video = document.createElement('video');
    element.replaceChildren(video);
    return video;
  };
  const failVideo = (video: HTMLVideoElement) =>
    act(() => {
      Object.defineProperty(video, 'error', { value: { code: 3 }, configurable: true });
      video.dispatchEvent(new Event('error'));
    });
  const view = render(
    createElement(ViewportMountStatus, {
      viewportId: 'pane',
      element,
      service: service as never,
    })
  );
  return { service, element, mountVideo, failVideo, view };
}

beforeAll(() => i18n.initializing);
afterEach(async () => void (await act(() => i18n.changeLanguage('en-US'))));

it('reports a video that stopped once, and drops the report with the video', () => {
  const { service, element, mountVideo, failVideo } = pane();
  const video = mountVideo();
  expect(screen.queryByRole('alert')).toBeNull();

  failVideo(video);
  failVideo(video);
  expect(screen.getAllByRole('alert')).toHaveLength(1);
  expect(screen.getByRole('alert').textContent).toContain(VIDEO_FAILED);

  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  expect(service.retryMount.mock.calls).toEqual([['pane']]);

  // The new mount reports for itself, also while the failed element is still there.
  act(() => service.setStatus('requested'));
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.getByRole('status').textContent).toBe('Loading images…');

  mountVideo();
  act(() => service.setStatus('rendered'));
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.queryByRole('status')).toBeNull();

  // Another caller can replace the content without a request of the pane.
  failVideo(element.querySelector('video'));
  expect(screen.getAllByRole('alert')).toHaveLength(1);
  act(() => {
    element.replaceChildren();
    element.dispatchEvent(new Event(EVENTS.DISPLAY_SETS_CHANGED));
  });
  expect(screen.queryByRole('alert')).toBeNull();
});

it('leaves a failed mount to its own report and retry', () => {
  const { service, mountVideo, failVideo } = pane();
  service.status = 'failed';
  failVideo(mountVideo());
  expect(screen.getAllByRole('alert')).toHaveLength(1);
  expect(screen.getByRole('alert').textContent).toContain(
    'Could not display the requested images.'
  );
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  expect(service.retryMount.mock.calls).toEqual([['pane']]);
});

it('translates the report of a video', async () => {
  const { mountVideo, failVideo } = pane();
  failVideo(mountVideo());
  await act(() => i18n.changeLanguage('test-LNG'));
  expect(screen.getByRole('alert').textContent).toContain(`Test ${VIDEO_FAILED}`);
  expect(screen.getByRole('button').textContent).toBe('Test Retry');
  // A language without the text shows the English one.
  await act(() => i18n.changeLanguage('fr'));
  expect(screen.getByRole('alert').textContent).toContain(VIDEO_FAILED);
  expect(screen.getByRole('button').textContent).toBe('Retry');
});

it('gives missing images a message and a retry of their own, after a failed mount or video', async () => {
  const { service, mountVideo, failVideo } = pane();
  service.missingImages = 'some';
  act(() => service.setStatus('rendered'));
  expect(screen.getByRole('alert').textContent).toContain('Some images are not loaded.');
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  expect(service.retryImages.mock.calls).toEqual([['pane']]);
  expect(service.retryMount).not.toHaveBeenCalled();

  service.missingImages = 'all';
  act(() => service.setStatus('rendered'));
  await act(() => i18n.changeLanguage('test-LNG'));
  expect(screen.getByRole('alert').textContent).toBe('Test The images are not loaded.Test Retry');
  await act(() => i18n.changeLanguage('en-US'));

  // The content that a pane waits for, or did not get, comes first.
  act(() => service.setStatus('requested'));
  expect(screen.queryByRole('alert')).toBeNull();
  act(() => service.setStatus('failed'));
  expect(screen.getByRole('alert').textContent).toContain(
    'Could not display the requested images.'
  );
  act(() => service.setStatus('rendered'));
  failVideo(mountVideo());
  expect(screen.getByRole('alert').textContent).toContain(VIDEO_FAILED);
});

it('stops listening to the pane when it unmounts', () => {
  const { element, view } = pane();
  const remove = jest.spyOn(element, 'removeEventListener');
  view.unmount();
  expect(remove.mock.calls.map(([type]) => type)).toEqual(
    expect.arrayContaining(['error', EVENTS.DISPLAY_SETS_CHANGED])
  );
});
