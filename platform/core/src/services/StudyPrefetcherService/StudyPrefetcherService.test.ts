import { PubSubService } from '../_shared/pubSubServiceInterface';
import ViewportGridService from '../ViewportGridService';
import { StudyPrefetcherService } from './StudyPrefetcherService';

const { EVENTS } = ViewportGridService;

const A = { displaySetInstanceUID: 'A', imageIds: ['a1'] };
const B = { displaySetInstanceUID: 'B', imageIds: ['b1'] };
const C = { displaySetInstanceUID: 'C', imageIds: ['c1', 'c2', 'c3'] };

/**
 * A viewer whose active pane `left` shows A, next to `right` with B. A and B
 * are cached, C is not. The series after the active one is prefetched, one
 * image at a time.
 */
function setup({ enabled = true } = {}) {
  let activeViewportId = 'left';
  let rows = [A, B, C];
  const viewportGridService = Object.assign(new PubSubService(EVENTS), {
    // The grid gives new objects for each state, also when nothing changed.
    getState: () => ({
      activeViewportId,
      viewports: new Map([
        ['left', { displaySetInstanceUIDs: ['A'] }],
        ['right', { displaySetInstanceUIDs: ['B'] }],
      ]),
    }),
  });
  const displaySetService = Object.assign(new PubSubService({ DISPLAY_SETS_CHANGED: 'changed' }), {
    getActiveDisplaySets: () => rows,
  });
  const service = new StudyPrefetcherService({
    servicesManager: { services: { displaySetService, viewportGridService } },
    extensionManager: {
      getActiveDataSource: () => [{ getImageIdsForDisplaySet: ({ imageIds }) => imageIds }],
    },
    configuration: { enabled, displaySetsCount: 1, maxNumPrefetchRequests: 1, order: 'downward' },
  } as never);

  // What the request pool is told, in order: the image of a request, or 'clear'.
  const pool: string[] = [];
  let requests: (() => Promise<unknown>)[] = [];
  service.imageLoadPoolManager = {
    addRequest: (request, _type, { imageId }) => {
      pool.push(imageId as string);
      requests.push(request);
    },
    clearRequestStack: () => {
      pool.push('clear');
      requests = [];
    },
  };
  const finish: Record<string, () => void> = {};
  service.imageLoader = {
    loadAndCacheImage: imageId =>
      new Promise<void>(resolve => {
        finish[imageId] = resolve;
      }),
  };
  service.cache = { isImageCached: imageId => !C.imageIds.includes(imageId) };
  service.imageLoadEventsManager = { addEventListeners: () => [] };

  const send = (event: string, detail = {}) => viewportGridService._broadcastEvent(event, detail);
  service.onModeEnter();
  send(EVENTS.VIEWPORTS_READY);
  return {
    service,
    pool,
    finish,
    send,
    startRequest: () => requests.shift()(),
    setActive: (viewportId: string) => {
      activeViewportId = viewportId;
    },
    refresh: (...next: typeof rows) => {
      rows = next;
      displaySetService._broadcastEvent('changed', rows);
    },
  };
}

it('replaces the queue once for a new active series, however many grid events report it', () => {
  const { pool, setActive, send } = setup();
  expect(pool).toEqual([]);

  setActive('right');
  send(EVENTS.ACTIVE_VIEWPORT_ID_CHANGED, { viewportId: 'right' });
  expect(pool).toEqual(['clear', 'c1']);

  send(EVENTS.GRID_STATE_CHANGED);
  send(EVENTS.LAYOUT_CHANGED);
  send(EVENTS.VIEWPORTS_READY);
  expect(pool).toEqual(['clear', 'c1']);
});

it('replaces the queue once for each display set refresh, also when the active series changed with it', () => {
  const { pool, setActive, refresh } = setup();
  // The active series stays, and C now follows it.
  refresh(A, C, B);
  expect(pool).toEqual(['clear', 'c1']);

  // The refresh arrives before the event of the grid.
  setActive('right');
  refresh(A, B, C);
  expect(pool).toEqual(['clear', 'c1', 'clear', 'c1']);
});

it('leaves the request pool alone while it is disabled', () => {
  const log = jest.spyOn(console, 'log').mockImplementation(() => undefined);
  const { service, pool, setActive, send, refresh } = setup({ enabled: false });
  setActive('right');
  send(EVENTS.ACTIVE_VIEWPORT_ID_CHANGED, { viewportId: 'right' });
  refresh(A, B, C);
  service.onModeExit();
  expect(pool).toEqual([]);
  log.mockRestore();
});

it('requests nothing after the mode exits, for a late image or a later event', async () => {
  const { service, pool, finish, setActive, send, refresh, startRequest } = setup();
  setActive('right');
  send(EVENTS.ACTIVE_VIEWPORT_ID_CHANGED, { viewportId: 'right' });
  pool.length = 0;

  const first = startRequest();
  finish.c1();
  await first;
  expect(pool).toEqual(['c2']);

  const late = startRequest();
  service.onModeExit();
  finish.c2();
  await late;
  setActive('left');
  send(EVENTS.ACTIVE_VIEWPORT_ID_CHANGED, { viewportId: 'left' });
  refresh(A, C, B);
  expect(pool).toEqual(['c2', 'clear']);
});
