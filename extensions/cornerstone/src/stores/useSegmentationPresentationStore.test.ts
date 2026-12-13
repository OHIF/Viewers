import { useSegmentationPresentationStore as store } from './useSegmentationPresentationStore';

const presentation = 'segmentationPresentationId';
const getId = store.getState().getPresentationId;
const servicesManager = {
  services: {
    displaySetService: {
      getDisplaySetByUID: (uid: string) => ({
        isOverlayDisplaySet: uid === 'mask',
        displaySetInstanceUID: uid,
      }),
    },
  },
} as unknown as AppTypes.ServicesManager;

function pane(viewportId: string, orientation = 'axial', ids = ['series']) {
  return {
    viewportId,
    viewportOptions: { orientation, viewportType: 'volume', presentationIds: {} },
    displaySetInstanceUIDs: ids,
  } as AppTypes.ViewportGrid.Viewport;
}

afterEach(() => store.getState().clearSegmentationPresentationStore());

it('keeps duplicate axial panes distinct, including an in-place layout update', () => {
  const left = pane('left');
  const right = pane('right');
  const viewports = new Map<string, AppTypes.ViewportGrid.Viewport>();
  const key = (viewport: AppTypes.ViewportGrid.Viewport) =>
    getId(presentation, { viewport, viewports, servicesManager });
  const a = key(left);
  left.viewportOptions.presentationIds[presentation] = a;
  viewports.set('left', left);
  const b = key(right);
  right.viewportOptions.presentationIds[presentation] = b;
  viewports.set('right', right);
  expect(key(left)).toBe(a);
  expect(key(right)).toBe(b);
  expect(a).not.toBe(b);
  expect(key(pane('left', 'sagittal'))).not.toBe(a);
  expect(key(pane('left', 'axial', ['series', 'mask']))).toBe(a);
  expect(key(pane('left', 'axial', ['mask']))).not.toBe(a);
  viewports.clear();
  expect(key(pane('new-id'))).toBe(a);
});

it('keeps only the latest state for a pane, including an explicit reset', () => {
  const { setSegmentationPresentation: set } = store.getState();
  set('a', { activeSegmentationId: 'mask', renderInactiveSegmentations: false });
  set('b', { renderInactiveSegmentations: true });
  set('a', {});
  expect(store.getState().segmentationPresentationStore).toEqual({
    a: {},
    b: { renderInactiveSegmentations: true },
  });
});

it('drops overrides for deleted data before the ID can be reused', () => {
  const { setSegmentationPresentation: set, forgetSegmentation } = store.getState();
  const safe = { target: { segmentationId: 'another' }, visible: false };
  for (const key of ['a', 'b'])
    set(key, {
      activeSegmentationId: 'mask',
      overrides: [
        { target: { segmentationId: 'mask' }, visible: false },
        { target: { segmentationId: 'mask', segmentIndex: 1 }, style: { color: [1, 2, 3] } },
        { target: { collectionId: 'mask' }, visible: false },
        safe,
      ],
    });
  forgetSegmentation('mask');
  for (const value of Object.values(store.getState().segmentationPresentationStore)) {
    expect(value.activeSegmentationId).toBeUndefined();
    expect(value.overrides).toEqual([safe]);
  }
});
