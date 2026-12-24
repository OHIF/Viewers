import { EVENTS, PlanarViewport } from '@cornerstonejs/core';
import { SynchronizerManager } from '@cornerstonejs/tools';
import { createFrameViewSynchronizer } from './frameViewSynchronizer';

const mockPanes: Record<string, PlanarViewport> = {};
jest.mock('@cornerstonejs/core', () => ({
  ...jest.requireActual('@cornerstonejs/core'),
  getRenderingEngine: () => ({ getViewport: (id: string) => mockPanes[id] }),
  getEnabledElement: ({ id }: HTMLElement) => ({ viewportId: id, renderingEngineId: 'engine' }),
}));

const NAMES = ['first', 'second', 'third', 'fourth'];
const SLICES = 10;

/** Until every image of a scroll has arrived. */
const settle = () => new Promise(resolve => setTimeout(resolve));

/**
 * Four panes in a synchronizer of Cornerstone, over a series of ten slices. Other planes, 4D
 * series and what the viewer asks for are in `hps/frameViewLayout.test.ts`, on real viewports.
 * `slices` holds the requested slices. A pane that is not in there has not loaded yet.
 */
function filmstrip(slices: Record<string, number>, series: Record<string, string> = {}) {
  const sync = createFrameViewSynchronizer('strip', {
    cornerstoneViewportService: { getRenderState: () => undefined },
    viewportGridService: { update: () => undefined },
  } as unknown as AppTypes.Services);
  const scrolls: [string, number][] = [];
  const announce = (id: string, cause: string) =>
    mockPanes[id].element.dispatchEvent(new CustomEvent(EVENTS.NEW_IMAGE, { detail: { cause } }));

  /** As in a viewport, the image arrives later, unless another one was asked for meanwhile. */
  const scroll = async (id: string, delta: number) => {
    const slice = (slices[id] += delta);
    await undefined;
    if (slices[id] === slice) {
      announce(id, 'navigation');
    }
  };

  NAMES.forEach((id, viewportIndex) => {
    const pane = Object.create(PlanarViewport.prototype);
    Object.defineProperty(pane, 'isDestroyed', { value: false });
    mockPanes[id] = Object.assign(pane, {
      id,
      element: Object.assign(document.createElement('div'), { id }),
      getSourceDisplaySetId: () => (id in slices ? (series[id] ?? 'ct') : undefined),
      getSliceIndex: () => slices[id],
      getNumberOfSlices: () => (id in slices ? SLICES : 0),
      getCurrentImageId: ({ sliceIndex }) => `${series[id] ?? 'ct'}:${sliceIndex}`,
      isInAcquisitionPlane: () => true,
      scroll: (delta: number) => {
        scrolls.push([id, delta]);
        return scroll(id, delta);
      },
    });
    sync.setOptions(id, { viewportIndex });
    sync.add({ viewportId: id, renderingEngineId: 'engine' });
  });

  return {
    slices,
    scrolls,
    announce,
    /** The pane loads its first image, on this slice. */
    open: (id: string, slice: number) => {
      slices[id] = slice;
      announce(id, 'mount');
    },
    /** The user scrolls the pane. */
    userScrolls: async (id: string, delta: number) => {
      await scroll(id, delta);
      await settle();
    },
  };
}

afterEach(() => SynchronizerManager.destroySynchronizer('strip'));

it('keeps the distance between the panes when one of them scrolls', async () => {
  const { userScrolls, slices } = filmstrip({ first: 0, second: 1, third: 2, fourth: 3 });
  await userScrolls('first', 4);
  expect(slices).toEqual({ first: 4, second: 5, third: 6, fourth: 7 });
  await userScrolls('third', -3);
  expect(slices).toEqual({ first: 1, second: 2, third: 3, fourth: 4 });
  await userScrolls('third', 3);
  expect(slices).toEqual({ first: 4, second: 5, third: 6, fourth: 7 });
});

it('keeps the distance after a scroll beyond the first slice', async () => {
  const { userScrolls, slices } = filmstrip({ first: 0, second: 1, third: 2, fourth: 3 });
  await userScrolls('fourth', -1);
  expect(slices).toEqual({ first: 0, second: 0, third: 1, fourth: 2 });
  await userScrolls('fourth', 1);
  expect(slices).toEqual({ first: 0, second: 1, third: 2, fourth: 3 });
});

it('asks for the latest slice only, once the images of the last scroll have loaded', async () => {
  const { announce, slices, scrolls } = filmstrip({ first: 0, second: 1, third: 2, fourth: 3 });
  [1, 2, 3, 4].forEach(slice => {
    slices.first = slice;
    announce('first', 'navigation');
  });
  await settle();
  expect(slices).toEqual({ first: 4, second: 5, third: 6, fourth: 7 });
  expect(scrolls.filter(([id]) => id === 'second')).toEqual([
    ['second', 1],
    ['second', 3],
  ]);
});

it('does not pull a pane back when the other one gets a sharper copy of its image', async () => {
  // The first pane has scrolled on. The second still loads and sharpens its old slice.
  const { announce, scrolls } = filmstrip({ first: 4, second: 1 });
  announce('second', 'betterStage');
  await settle();
  expect(scrolls).toEqual([]);
});

it('scrolls no pane of a strip that opens in its order', async () => {
  const { open, scrolls } = filmstrip({});
  NAMES.forEach(open);
  await settle();
  expect(scrolls).toEqual([]);
});

it.each([
  ['first', NAMES],
  ['last', ['third', 'second', 'fourth', 'first']],
])('continues from the image of the first pane, which loads %s', async (_, order) => {
  const { open, slices, scrolls } = filmstrip({});
  // The panes open together, before any image of a scroll arrives.
  order.forEach(id => open(id, id === 'first' ? 5 : NAMES.indexOf(id)));
  await settle();
  expect(slices).toEqual({ first: 5, second: 6, third: 7, fourth: 8 });
  expect(scrolls.sort()).toEqual([
    ['fourth', 5],
    ['second', 5],
    ['third', 5],
  ]);
});

it('follows a scroll of the first pane while the other panes open', async () => {
  const { open, userScrolls, slices } = filmstrip({});
  NAMES.forEach((id, place) => open(id, place || 5));
  await userScrolls('first', 1);
  expect(slices).toEqual({ first: 6, second: 7, third: 8, fourth: 9 });
});

it('moves a pane that opens while the others follow a scroll', async () => {
  const { open, userScrolls, slices } = filmstrip({});
  open('first', 5);
  open('second', 1);
  await settle();
  const openTheRest = () => {
    open('third', 2);
    open('fourth', 3);
  };
  // The synchronizer hears of the scroll first. The second pane still loads its next image then.
  mockPanes.first.element.addEventListener(EVENTS.NEW_IMAGE, openTheRest, { once: true });
  await userScrolls('first', 1);
  expect(slices).toEqual({ first: 6, second: 7, third: 8, fourth: 9 });
});

it.each([
  ['rejects', () => Promise.reject(new Error('no image'))],
  [
    'throws',
    () => {
      throw new Error('no image');
    },
  ],
])('hears the reader on a slice where a move of the strip %s', async (_, fail) => {
  const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  const { open, userScrolls, slices } = filmstrip({});
  open('first', 5);
  // One pane fails when it opens, the other one while it follows a scroll and the strip still opens.
  jest.spyOn(mockPanes.second, 'scroll').mockImplementationOnce(fail);
  open('second', 1);
  await settle();
  open('third', 2);
  await settle();
  jest.spyOn(mockPanes.third, 'scroll').mockImplementationOnce(fail);
  await userScrolls('first', 1);
  expect(slices).toEqual({ first: 6, second: 7, third: 7 });
  expect(warn.mock.calls).toEqual([
    [expect.stringContaining('second'), new Error('no image')],
    [expect.stringContaining('third'), new Error('no image')],
  ]);
  warn.mockRestore();

  // The reader takes the third pane to the slice of the failed move, away from the others.
  slices.first = 0;
  slices.second = 1;
  await userScrolls('third', 1);
  expect(slices).toEqual({ first: 6, second: 7, third: 8 });
});

it('keeps the last move of a pane when an older one to the same slice fails', async () => {
  const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  const { announce, open, slices, scrolls } = filmstrip({});
  const failures: (() => void)[] = [];
  open('first', 5);
  jest.spyOn(mockPanes.second, 'scroll').mockImplementation(delta => {
    slices.second += delta;
    return new Promise((_, reject) => failures.push(() => reject(new Error('no image'))));
  });
  // The strip asks the second pane for slices 6, 7 and 6 again. None has arrived.
  open('second', 1);
  [6, 5].forEach(slice => {
    slices.first = slice;
    announce('first', 'navigation');
  });
  failures[0]();
  await settle();
  // The reader has scrolled on in the first pane when the image of the last move arrives.
  slices.first = 8;
  announce('second', 'navigation');
  await settle();
  expect(slices).toEqual({ first: 8, second: 6 });
  expect(scrolls).toEqual([]);
  warn.mockRestore();
});

it('repeats the last slice in the panes beyond the end', async () => {
  const { open, userScrolls, slices } = filmstrip({});
  NAMES.forEach((id, place) => open(id, place || 8));
  await settle();
  expect(slices).toEqual({ first: 8, second: 9, third: 9, fourth: 9 });
  await userScrolls('fourth', -1);
  expect(slices).toEqual({ first: 5, second: 6, third: 7, fourth: 8 });
});

it('leaves a pane with another series alone', async () => {
  const { open, userScrolls, slices } = filmstrip({}, { first: 'pet' });
  NAMES.forEach((id, place) => open(id, place === 1 ? 5 : place));
  await settle();
  expect(slices).toEqual({ first: 0, second: 5, third: 6, fourth: 7 });
  await userScrolls('second', -2);
  expect(slices).toEqual({ first: 0, second: 3, third: 4, fourth: 5 });
});
