/**
 * Videos that mount again, with the real viewport service and the published video
 * viewport of Cornerstone. Only the media element, which jsdom does not implement, is
 * simulated. The test loads each video when it wants.
 */
import { createElement } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import {
  Enums,
  VideoViewport,
  displaySetRegistry,
  metaData,
  utilities,
  type Types,
} from '@cornerstonejs/core';
import CornerstoneViewportService from '../services/ViewportService/CornerstoneViewportService';
import type { RenderStateChangedEvent } from '../services/ViewportService/types';
import { observeSlice } from './Overlays/sliceState';
import ViewportMountStatus from './ViewportMountStatus';

jest.mock('@ohif/ui-next', () => ({
  Button: ({ onClick, children }) =>
    jest.requireActual('react').createElement('button', { onClick }, children),
}));
jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
// The findings policy of a pane is not part of this.
jest.mock('@cornerstonejs/tools', () => ({
  ...jest.requireActual('@cornerstonejs/tools'),
  batch: (change: () => void) => {
    change();
    return { ok: true, changed: true };
  },
  context: {
    forViewport: () => ({
      configure: () => true,
      scope: { reset: () => undefined, configure: () => undefined, exclude: () => undefined },
    }),
  },
}));
// The engine needs WebGL. It only makes and keeps the viewports here.
jest.mock('@cornerstonejs/core', () => {
  const actual = jest.requireActual('@cornerstonejs/core');
  class Engine {
    static current: Engine;
    id: string;
    hasBeenDestroyed = false;
    viewports = new Map();
    constructor(id: string) {
      this.id = id;
      Engine.current = this;
    }
    enableElement({ viewportId, ...input }) {
      const viewport = new actual.VideoViewport({
        ...input,
        id: viewportId,
        renderingEngineId: this.id,
      });
      this.viewports.set(viewportId, viewport);
    }
    disableElement(id: string) {
      this.viewports.get(id).destroy();
      this.viewports.delete(id);
    }
    getViewport = (id: string) => this.viewports.get(id);
    resize = () => undefined;
    destroy = () => (this.hasBeenDestroyed = true);
  }
  return { ...actual, RenderingEngine: Engine, getRenderingEngine: () => Engine.current };
});

const FPS = 8;
const FRAMES = 16;

/** What a browser does with a video, as far as Cornerstone reads it. */
type Media = {
  time: number;
  readyState: number;
  paused: boolean;
  seeking: boolean;
  /** Seeks wait until the test ends them. */
  held: boolean;
  error: { code: number; message: string } | null;
};
const medias = new WeakMap<HTMLMediaElement, Media>();
const mediaOf = (element: HTMLMediaElement) => {
  if (!medias.has(element)) {
    medias.set(element, {
      time: 0,
      readyState: 0,
      paused: true,
      seeking: false,
      held: false,
      error: null,
    });
  }
  return medias.get(element);
};
const fire = (element: HTMLMediaElement, type: string) => element.dispatchEvent(new Event(type));
const endSeek = (element: HTMLMediaElement) => {
  const media = mediaOf(element);
  if (media.seeking) {
    media.seeking = false;
    fire(element, 'seeked');
  }
};

beforeAll(() => {
  jest.useFakeTimers();
  // Each failed video is logged.
  utilities.logger.coreLog.getLogger('RenderingEngine', 'VideoViewport').setLevel('silent');
  const read = (key: keyof Media) => ({
    configurable: true,
    get() {
      return mediaOf(this)[key];
    },
  });
  Object.defineProperties(HTMLMediaElement.prototype, {
    readyState: read('readyState'),
    paused: read('paused'),
    seeking: read('seeking'),
    error: read('error'),
    duration: { configurable: true, get: () => FRAMES / FPS },
    currentTime: {
      configurable: true,
      get() {
        return mediaOf(this).time;
      },
      set(this: HTMLMediaElement, seconds: number) {
        const media = mediaOf(this);
        media.time = seconds;
        // After an error a browser starts no seek, and reports none.
        if (media.error || !media.readyState) {
          return;
        }
        media.seeking = true;
        fire(this, 'seeking');
        if (!media.held) {
          setTimeout(() => endSeek(this), 0);
        }
      },
    },
    load: { configurable: true, value: () => undefined },
    play: {
      configurable: true,
      async value(this: HTMLMediaElement) {
        mediaOf(this).paused = false;
        fire(this, 'play');
      },
    },
    pause: {
      configurable: true,
      value(this: HTMLMediaElement) {
        if (!mediaOf(this).paused) {
          mediaOf(this).paused = true;
          fire(this, 'pause');
        }
      },
    },
  });
  Object.defineProperties(HTMLVideoElement.prototype, {
    videoWidth: { configurable: true, get: () => 64 },
    videoHeight: { configurable: true, get: () => 48 },
  });
  Object.defineProperties(HTMLElement.prototype, {
    clientWidth: { configurable: true, get: () => 640 },
    clientHeight: { configurable: true, get: () => 480 },
  });
});

afterAll(() => jest.useRealTimers());

/** What the metadata of the videos says. A test can change it, as a reload can. */
let info: { numberOfFrames: number; url: string };
const provider = (type: string, imageId: string) => {
  const { MetadataModules } = Enums;
  switch (typeof imageId === 'string' && imageId.startsWith('wadors:test-video') && type) {
    case MetadataModules.IMAGE_URL:
      return { rendered: info.url };
    case MetadataModules.CINE:
      return { cineRate: FPS, numberOfFrames: info.numberOfFrames };
    case MetadataModules.IMAGE_PLANE:
      return { rows: 48, columns: 64, usingDefaultValues: true };
    case MetadataModules.GENERAL_SERIES:
      return { modality: 'ES' };
  }
};

type Service = InstanceType<typeof CornerstoneViewportService>;
const sources = ['video', 'other video', 'video 1', 'video 2', 'video 3'];
/** Only the clock is a stand-in, for `waitFor` too, so a wait takes no time. */
const wait = (ms = 0) => act(async () => void (await jest.advanceTimersByTimeAsync(ms)));
/** Lets the viewport finish what it was asked for, such as a seek. */
const finish = (work: () => Promise<unknown>) =>
  act(async () => {
    const done = work();
    await jest.advanceTimersByTimeAsync(50);
    await done;
  });

beforeEach(() => {
  info = { numberOfFrames: FRAMES, url: 'https://test/video/rendered' };
  metaData.addProvider(provider, 20000);
  for (const id of sources) {
    displaySetRegistry.add(id, {
      imageId: `wadors:test-video/${id.replace(' ', '-')}/frames/1`,
    } as never);
  }
});
let service: Service;
afterEach(() => {
  act(() => service.destroy());
  metaData.removeProvider(provider);
  sources.forEach(id => displaySetRegistry.remove(id));
});

async function setup() {
  const update: { listener?: (event: unknown) => void } = {};
  service = new CornerstoneViewportService({
    services: {
      viewportGridService: { getState: () => ({}) },
      displaySetService: {
        getDisplaySetByUID: (id: string) => ({
          displaySetInstanceUID: id,
          viewportType: 'video',
          Modality: 'ES',
        }),
        requireRegisteredDisplaySet: (id: string) => {
          if (!displaySetRegistry.has(id)) {
            throw new Error(`${id} is not registered`);
          }
        },
        subscribe: (_event: string, listener: (event: unknown) => void) => {
          update.listener = listener;
          return { unsubscribe: () => undefined };
        },
        EVENTS: { DISPLAY_SET_UPDATED: 'updated' },
      },
    },
  } as never);
  const elements = {} as Record<string, HTMLDivElement>;
  const viewport = (id: string) => {
    const found = service.getCornerstoneViewport(id) as Types.IViewport;
    if (!(found instanceof VideoViewport)) {
      throw new Error(`${id} has no video viewport`);
    }
    return found;
  };
  const media = (id: string) => elements[id].querySelector('video');
  /** The frame on display, counted from 1 as a reader does. */
  const shown = (id: string) => Number(viewport(id).getCurrentImageId().split('/').pop());
  const open = (id: string, source: string) => {
    const content = { viewportId: id, source, layers: [] };
    const viewportOptions = { viewportId: id, viewportType: 'video' };
    act(() => void service.mount(id, { content, viewportOptions } as never));
  };
  const attach = (id: string) => {
    elements[id] = document.createElement('div');
    act(() => service.attachElement(id, elements[id]));
  };
  /** The video of a pane arrives, and the pane settles on its frame. */
  const load = async (id: string) => {
    await wait();
    expect(service.getRenderState(id)).toMatchObject({ status: 'requested' });
    mediaOf(media(id)).readyState = 2;
    act(() => void fire(media(id), 'loadedmetadata'));
    await waitFor(() => expect(service.getRenderState(id).status).not.toBe('requested'));
    await waitFor(() => expect(mediaOf(media(id)).seeking).toBe(false));
  };
  /** The server refuses the video that a pane waits for. */
  const refuse = async (id: string) => {
    await wait();
    expect(service.getRenderState(id)).toMatchObject({ status: 'requested' });
    act(() => void fire(media(id), 'error'));
    await waitFor(() => expect(service.getRenderState(id).status).toBe('failed'));
  };
  const goTo = async (id: string, frame: number) => {
    await finish(() => viewport(id).setFrameNumber(frame));
    expect(shown(id)).toBe(frame);
  };
  const playAt = async (id: string, frame: number) => {
    await goTo(id, frame);
    await finish(() => viewport(id).play());
    expect(viewport(id).isPlaying()).toBe(true);
  };
  /** The browser gives up on the video of a pane while it seeks another frame. */
  const fail = (id: string) =>
    act(() => {
      const element = media(id);
      Object.assign(mediaOf(element), { error: { code: 3, message: '' }, held: true });
      fire(element, 'error');
    });
  /** The metadata of the video changed: every pane that shows it mounts it again. */
  const reload = () =>
    act(() => update.listener({ displaySetInstanceUID: 'video', change: 'reload' }));

  for (const id of ['left', 'right']) {
    attach(id);
    open(id, 'video');
    await load(id);
  }
  render(
    createElement(ViewportMountStatus, { viewportId: 'left', element: elements.left, service })
  );
  const retry = () => fireEvent.click(screen.getByRole('button'));
  return { viewport, media, shown, open, attach, load, refuse, goTo, playAt, fail, reload, retry };
}

describe('retry of a video that stopped', () => {
  it('mounts its own pane alone, and leaves the frame, request and playback of the other', async () => {
    const { viewport, media, shown, goTo, playAt, fail, retry, load } = await setup();
    await goTo('left', 7);
    await playAt('right', 12);
    const other = media('right');
    const state = service.getRenderState('right');
    const remounted = jest.spyOn(viewport('right'), 'setDisplaySets');
    const changed: string[] = [];
    service.subscribe(
      service.EVENTS.RENDER_STATE_CHANGED,
      ({ viewportId }: RenderStateChangedEvent) => changed.push(viewportId)
    );

    fail('left');
    retry();
    await load('left');

    expect(shown('left')).toBe(7);
    expect(media('left').error).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(remounted).not.toHaveBeenCalled();
    expect(media('right')).toBe(other);
    expect(service.getRenderState('right')).toEqual(state);
    expect(new Set(changed)).toEqual(new Set(['left']));
    expect(viewport('right').isPlaying()).toBe(true);
    expect(shown('right')).toBe(12);
  });

  it('returns to the picture on display, not to the frame of the jump that failed', async () => {
    const { viewport, media, shown, goTo, fail, retry, load } = await setup();
    await goTo('left', 7);
    mediaOf(media('left')).held = true;
    act(() => void viewport('left').setFrameNumber(14));
    fail('left');
    expect(viewport('left').getFrameNumber()).toBe(14);
    expect(shown('left')).toBe(7);

    retry();
    await load('left');
    expect(shown('left')).toBe(7);
  });

  it('returns to the frame where playback stopped, not to the start of the played range', async () => {
    const { viewport, shown, playAt, fail, retry, load } = await setup();
    await playAt('left', 7);
    fail('left');
    expect(viewport('left').getViewReference().sliceIndex).toBe(0);

    retry();
    await load('left');
    expect(shown('left')).toBe(7);
  });

  it('counts frames when a scroll step is several frames', async () => {
    const { viewport, shown, goTo, fail, retry, load } = await setup();
    const scrollStep = { value: 4, unit: Enums.VideoEnums.SpeedUnit.FRAME };
    viewport('left').setViewState({ scrollStep });
    await goTo('left', 9);
    expect(viewport('left').getSliceIndex()).toBe(2);
    fail('left');
    retry();
    await load('left');
    expect(shown('left')).toBe(9);
    expect(viewport('left').getSliceIndex()).toBe(2);
  });

  it('keeps the zoom and the window of the pane', async () => {
    const { viewport, goTo, fail, retry, load } = await setup();
    await goTo('left', 7);
    viewport('left').setZoom(2);
    viewport('left').setDisplaySetAppearance('video', { voiRange: { lower: 20, upper: 90 } });
    fail('left');
    retry();
    await load('left');
    expect(viewport('left').getZoom()).toBeCloseTo(2);
    expect(viewport('left').getDisplaySetAppearance('video')).toMatchObject({
      voiRange: { lower: 20, upper: 90 },
    });
  });

  it('does nothing for a video that works or already mounts again', async () => {
    const { viewport, shown, playAt, fail, load } = await setup();
    await playAt('left', 7);
    const { requestId } = service.getRenderState('left');
    expect(service.retryMount('left')).toBeUndefined();
    expect(service.getRenderState('left').requestId).toBe(requestId);
    expect(viewport('left').isPlaying()).toBe(true);
    expect(shown('left')).toBe(7);

    fail('left');
    act(() => void service.retryMount('left'));
    expect(service.retryMount('left')).toBeUndefined();
    expect(service.getRenderState('left').requestId).toBe(requestId + 1);
    await load('left');
    expect(shown('left')).toBe(7);
  });

  it('does not move a series that the pane opened after its retry', async () => {
    const { shown, goTo, fail, retry, open, load } = await setup();
    await goTo('left', 7);
    fail('left');
    retry();
    await load('left');
    open('left', 'other video');
    await load('left');
    expect(service.getRenderState('left').committed.sourceDisplaySetId).toBe('other video');
    expect(shown('left')).toBe(1);
  });

  it('does not move a series that replaced the retry', async () => {
    const { media, shown, goTo, fail, retry, open, load } = await setup();
    await goTo('left', 7);
    fail('left');
    retry();
    await wait();
    const late = media('left');
    open('left', 'other video');
    await wait();
    // The video of the retry arrives after all.
    mediaOf(late).readyState = 2;
    fire(late, 'loadedmetadata');
    await load('left');
    expect(service.getRenderState('left').committed.sourceDisplaySetId).toBe('other video');
    expect(shown('left')).toBe(1);
  });

  it('does not move a pane that was attached again, even at the same request number', async () => {
    const { media, shown, goTo, fail, retry, open, attach, load } = await setup();
    await goTo('left', 7);
    fail('left');
    retry();
    await wait();
    const late = media('left');
    const retried = service.getRenderState('left').requestId;
    act(() => service.detachElement('left'));
    attach('left');
    for (let request = 1; request <= retried; request++) {
      open('left', `video ${request}`);
    }
    mediaOf(late).readyState = 2;
    fire(late, 'loadedmetadata');
    await load('left');
    expect(service.getRenderState('left').committed.requestId).toBe(retried);
    expect(shown('left')).toBe(1);
  });
});

describe('retry of a video whose retry failed', () => {
  /** The left pane stopped at frame 7, zoomed in, and the server refused its retry. */
  async function setupRefused() {
    const scene = await setup();
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    await scene.goTo('left', 7);
    scene.viewport('left').setZoom(2);
    scene.fail('left');
    scene.retry();
    await scene.refuse('left');
    expect(scene.media('left')).toBeNull();
    return scene;
  }
  afterEach(() => jest.restoreAllMocks());

  it('returns to the frame once the server is back, however often it refused', async () => {
    const { viewport, shown, load, refuse, retry } = await setupRefused();
    retry();
    await refuse('left');
    retry();
    await load('left');
    expect(shown('left')).toBe(7);
    expect(viewport('left').getZoom()).toBeCloseTo(2);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('starts at the first frame when the video no longer has the frame', async () => {
    const { shown, load, retry } = await setupRefused();
    info.numberOfFrames = 5;
    retry();
    await load('left');
    expect(shown('left')).toBe(1);
  });

  it('gives the frame to no other series, also when that one fails first', async () => {
    const { shown, open, load, refuse, retry } = await setupRefused();
    open('left', 'other video');
    await refuse('left');
    retry();
    await load('left');
    expect(service.getRenderState('left').committed.sourceDisplaySetId).toBe('other video');
    expect(shown('left')).toBe(1);
    // The reader opens the first video afresh.
    open('left', 'video');
    await load('left');
    expect(shown('left')).toBe(1);
  });

  it('gives the view to no other series whose request failed before it could mount', async () => {
    const { viewport, shown, open, load, retry } = await setupRefused();
    jest.spyOn(service as never, 'applyDisplay' as never).mockImplementationOnce((() => {
      throw new Error('no policy');
    }) as never);
    open('left', 'other video');
    expect(service.getRenderState('left').status).toBe('failed');
    retry();
    await load('left');
    expect(service.getRenderState('left').committed.sourceDisplaySetId).toBe('other video');
    expect(shown('left')).toBe(1);
    expect(viewport('left').getZoom()).toBeCloseTo(1);
  });

  it('gives the frame to no pane that was attached again, nor to the other pane', async () => {
    const { shown, open, attach, load } = await setupRefused();
    act(() => service.detachElement('left'));
    attach('left');
    open('left', 'video');
    await load('left');
    expect(shown('left')).toBe(1);
    expect(shown('right')).toBe(1);
  });
});

describe('reload of the metadata of a video', () => {
  it('returns each pane to its own frame when that pane mounts, and leaves a later step alone', async () => {
    const { shown, goTo, playAt, reload, load } = await setup();
    await goTo('left', 7);
    await playAt('right', 12);
    reload();
    await load('left');
    expect(shown('left')).toBe(7);

    // The reader steps on while the other pane still loads.
    await goTo('left', 8);
    expect(service.getRenderState('right').status).toBe('requested');
    await load('right');
    expect(shown('right')).toBe(12);
    expect(shown('left')).toBe(8);
  });

  it('returns to the frame also when the media has a new URL', async () => {
    const { media, shown, goTo, reload, load } = await setup();
    await goTo('left', 7);
    info.url = 'blob:https://test/renewed';
    reload();
    await load('left');
    expect(media('left').src).toBe(info.url);
    expect(shown('left')).toBe(7);
  });

  it('starts at the first frame when the video no longer has the frame', async () => {
    const { shown, goTo, reload, load } = await setup();
    await goTo('left', 7);
    info.numberOfFrames = 5;
    reload();
    await load('left');
    expect(shown('left')).toBe(1);
  });
});

it('gives the overlay scroll steps, and searches the frames only during a seek', async () => {
  const { viewport, media, goTo, playAt } = await setup();
  const video = viewport('left');
  video.setViewState({ scrollStep: { value: 4, unit: Enums.VideoEnums.SpeedUnit.FRAME } });
  await goTo('left', 5);
  const store = observeSlice(video);
  const stop = store.subscribe(() => undefined);
  const search = jest.spyOn(video.getImageIds(), 'indexOf');
  expect(store.getSnapshot()).toMatchObject({ sliceIndex: 1, requestedIndex: 1 });

  await playAt('left', 9);
  search.mockClear();
  mediaOf(media('left')).time = 12.5 / FPS;
  await waitFor(() =>
    expect(store.getSnapshot()).toMatchObject({
      sliceIndex: 3,
      requestedIndex: 3,
      numberOfSlices: 4,
    })
  );
  expect(search).not.toHaveBeenCalled();
  stop();

  video.pause();
  await waitFor(() => expect(mediaOf(media('left')).seeking).toBe(false));
  mediaOf(media('left')).held = true;
  void video.setFrameNumber(5);
  // The picture is still that of frame 13.
  expect(observeSlice(video).getSnapshot()).toMatchObject({ sliceIndex: 3, requestedIndex: 1 });
});
