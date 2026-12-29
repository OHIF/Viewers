import {
  cache,
  displaySetRegistry,
  PlanarViewport,
  StreamingDynamicImageVolume,
  type Types as CoreTypes,
} from '@cornerstonejs/core';
import { context } from '@cornerstonejs/tools';
import {
  createMeasurementNavigator,
  frameMeasurement,
  viewReferenceOf,
} from './measurementNavigation';

jest.mock('@cornerstonejs/tools', () => ({ context: { forViewport: jest.fn() } }));

type Listener = (event: { viewportId: string }) => void;

/** A grid and a viewport service that commit only when the test says so. */
function createViewer({
  panes = { left: 'planar', right: 'planar' } as Record<string, string>,
  activeViewportId = 'left',
  sources = {} as Record<string, string>,
} = {}) {
  const listeners = new Map<string, Set<Listener>>();
  const subscribe = (event: string, listener: Listener) => {
    const set = listeners.get(event) ?? new Set();
    set.add(listener);
    listeners.set(event, set);
    return { unsubscribe: () => set.delete(listener) };
  };
  const emit = (event: string, payload) => listeners.get(event)?.forEach(fn => fn(payload));

  const assignments = new Map<string, AppTypes.ViewportGrid.ViewportContent>(
    Object.entries(sources).map(([viewportId, source]) => [viewportId, { viewportId, source }])
  );
  const states = new Map<string, any>();
  const viewports = new Map<string, any>();
  const opens: Array<[string, string, any]> = [];

  const makeViewport = (viewportId: string, viewable: (reference) => boolean) => {
    const viewport = {
      id: viewportId,
      isReferenceViewable: jest.fn(viewable),
      setViewReference: jest.fn(),
      render: jest.fn(),
    };
    viewports.set(viewportId, viewport);
    return viewport;
  };

  const viewportGridService = {
    EVENTS: { GRID_STATE_CHANGED: 'grid' },
    subscribe,
    getActiveViewportId: () => activeViewportId,
    isCollectionShared: (id: string) => id === 'loaded',
    getState: () => ({
      viewports: new Map(Object.keys(panes).map(id => [id, { viewportId: id }])),
    }),
    getViewportState: (viewportId: string) => ({
      viewportOptions: { viewportType: panes[viewportId] },
    }),
    get: (viewportId: string) => assignments.get(viewportId),
    update: jest.fn((viewportId: string, patch: object) => {
      assignments.set(viewportId, { ...assignments.get(viewportId), ...patch });
    }),
    open: jest.fn(async (viewportId: string, displaySetId: string, options) => {
      opens.push([viewportId, displaySetId, options]);
      assignments.set(viewportId, { viewportId, source: displaySetId, view: options.view });
      emit('grid', {});
      return { status: 'opened', assignments: [assignments.get(viewportId)] };
    }),
  };

  const cornerstoneViewportService = {
    EVENTS: { RENDER_STATE_CHANGED: 'state', VIEWPORT_DATA_CHANGED: 'data' },
    subscribe,
    findNavigationCompatibleViewportId: jest.fn(() => null),
    getCornerstoneViewport: (viewportId: string) => viewports.get(viewportId) ?? null,
    getRenderState: (viewportId: string) => states.get(viewportId),
  };

  /** The pane's host asked for its content, and Cornerstone did as `status` says. */
  const commit = (viewportId: string, source: string, status = 'committed') => {
    states.set(viewportId, {
      viewportId,
      status,
      requested: { viewportId, source },
      committed: status === 'failed' ? undefined : { displaySetIds: [source] },
    });
    emit('state', { viewportId });
  };

  return {
    services: { viewportGridService, cornerstoneViewportService } as never,
    viewportGridService,
    cornerstoneViewportService,
    assignments,
    opens,
    makeViewport,
    commit,
    emit,
  };
}

const flush = () => new Promise(resolve => setTimeout(resolve, 0));

const reference: CoreTypes.ViewReference = {
  FrameOfReferenceUID: 'FOR-1',
  referencedImageId: 'ref:5',
  viewPlaneNormal: [0, 0, 1],
};

describe('frameMeasurement', () => {
  const createPane = () => ({
    worldToCanvas: ([x, y]) => [y, x],
    element: { clientWidth: 500, clientHeight: 400 },
    getScale: () => [4, 2],
    setViewState: jest.fn(),
  });

  it('keeps the zoom and anchor for a visible finding', () => {
    const pane = createPane();
    frameMeasurement(pane as never, [[200, 250, 3]]);
    expect(pane.setViewState).not.toHaveBeenCalled();
  });

  it('centers a clipped finding and preserves the pixel aspect ratio', () => {
    const pane = createPane();
    frameMeasurement(pane as never, [
      [-100, 250, 3],
      [300, 250, 3],
    ]);
    expect(pane.setViewState).toHaveBeenCalledWith({
      anchorWorld: [100, 250, 3],
      anchorCanvas: [0.5, 0.5],
      scale: [2, 1],
    });
  });
});

describe('viewReferenceOf', () => {
  it('keeps the view reference of annotation metadata as a plain copy', () => {
    const metadata = {
      toolName: 'Length',
      segmentColor: [1, 2, 3],
      referencedImageId: 'ref:1',
      viewPlaneNormal: [0, 0, 1],
      viewUp: null,
      dimensionGroupNumber: 10,
    };
    const copy = viewReferenceOf(metadata);

    expect(copy).toEqual({
      referencedImageId: 'ref:1',
      viewPlaneNormal: [0, 0, 1],
      dimensionGroupNumber: 10,
    });
    expect(copy.viewPlaneNormal).not.toBe(metadata.viewPlaneNormal);
    expect(viewReferenceOf(undefined)).toBeUndefined();
    expect(viewReferenceOf({ toolName: 'Length' })).toBeUndefined();
  });
});

describe('createMeasurementNavigator', () => {
  it('jumps through a shared finding by world position without transferring the CT index to PET', async () => {
    const viewer = createViewer({ sources: { left: 'pet', right: 'ct' } });
    const pet = viewer.makeViewport('left', () => true);
    const ct = viewer.makeViewport('right', () => true);
    viewer.cornerstoneViewportService.findNavigationCompatibleViewportId.mockReturnValue('right');
    const inspect = jest.fn(() => ({ visible: true, wouldDraw: false }));
    jest.mocked(context.forViewport).mockReturnValue({ inspect } as never);
    const navigator = createMeasurementNavigator(viewer.services);
    const target = {
      ...reference,
      displaySetId: 'ct',
      sliceIndex: 47,
      planeRestriction: { FrameOfReferenceUID: 'FOR-1', point: [1, 2, 3] as CoreTypes.Point3 },
    };
    const jump = () =>
      navigator.navigate({ reference: target, collectionId: 'loaded', annotationUID: 'length' });
    await expect(jump()).resolves.toEqual({ status: 'navigated', viewportId: 'left' });
    expect(inspect).toHaveBeenCalledWith({ annotationUID: 'length' });
    expect(pet.setViewReference).toHaveBeenCalledWith({
      FrameOfReferenceUID: 'FOR-1',
      cameraFocalPoint: [1, 2, 3],
      planeRestriction: target.planeRestriction,
      viewPlaneNormal: target.viewPlaneNormal,
    });
    expect(ct.setViewReference).not.toHaveBeenCalled();
    // When the peer pane excludes the finding, prefer the original CT.
    inspect.mockReturnValue({ visible: false, wouldDraw: false });
    await expect(jump()).resolves.toEqual({ status: 'navigated', viewportId: 'right' });
    expect(ct.setViewReference).toHaveBeenCalledWith(target);
    expect(pet.setViewReference).toHaveBeenCalledTimes(1);
    expect(viewer.opens).toEqual([]);
  });

  it('turns a pane that can navigate to the measurement, opening nothing', async () => {
    const viewer = createViewer();
    const right = viewer.makeViewport('right', () => true);
    viewer.cornerstoneViewportService.findNavigationCompatibleViewportId.mockReturnValue('right');
    const navigator = createMeasurementNavigator(viewer.services);

    await expect(navigator.navigate({ reference, displaySetId: 'ct-1' })).resolves.toEqual({
      status: 'navigated',
      viewportId: 'right',
    });
    expect(
      viewer.cornerstoneViewportService.findNavigationCompatibleViewportId
    ).toHaveBeenCalledWith('left', reference);
    expect(right.setViewReference).toHaveBeenCalledWith(reference);
    expect(right.render).toHaveBeenCalled();
    expect(viewer.viewportGridService.open).not.toHaveBeenCalled();
  });

  it('opens the display set at the measurement and waits for its commit', async () => {
    const viewer = createViewer();
    const navigator = createMeasurementNavigator(viewer.services);

    const navigation = navigator.navigate({ reference, displaySetId: 'ct-1' });
    await flush();
    expect(viewer.opens).toEqual([['left', 'ct-1', { view: { initialViewReference: reference } }]]);

    // The viewport still reports its previous request: the host of the pane
    // has not applied the new content yet. The navigation waits.
    viewer.commit('left', 'pet-1', 'rendered');
    let settled = false;
    navigation.then(() => (settled = true));
    await flush();
    expect(settled).toBe(false);

    viewer.commit('left', 'ct-1');
    await expect(navigation).resolves.toEqual({ status: 'opened', viewportId: 'left' });
  });

  it('turns to the measurement once the pane committed its display set', async () => {
    const viewer = createViewer();
    const navigator = createMeasurementNavigator(viewer.services);

    const navigation = navigator.navigate({ reference, displaySetId: 'ct-1' });
    await flush();
    const left = viewer.makeViewport('left', () => true);
    viewer.commit('left', 'ct-1', 'requested');
    await flush();
    expect(left.setViewReference).not.toHaveBeenCalled();

    viewer.commit('left', 'ct-1', 'rendered');
    await expect(navigation).resolves.toEqual({ status: 'opened', viewportId: 'left' });
    expect(left.setViewReference).toHaveBeenCalledWith(reference);
  });

  /** A planar viewport of a CT that shows `plane` and turns to the plane of a reference. */
  function planarPane(viewportId: string, plane: unknown) {
    const viewState = { orientation: plane };
    const viewport = Object.assign(Object.create(PlanarViewport.prototype), {
      isReferenceViewable: jest.fn(() => true),
      setViewReference: jest.fn(({ viewPlaneNormal, viewUp }) => {
        if (viewPlaneNormal) {
          viewState.orientation = { viewPlaneNormal, viewUp };
        }
      }),
      getViewState: () => viewState,
      getSourceDisplaySetId: () => 'ct-1',
      render: jest.fn(),
    });
    Object.defineProperty(viewport, 'id', { value: viewportId });
    return viewport;
  }

  it('gives the grid the plane that a jump turned a pane to, so the menu can turn it back', async () => {
    const viewer = createViewer({ sources: { left: 'ct-1' } });
    viewer.assignments.set('left', {
      viewportId: 'left',
      source: 'ct-1',
      view: { orientation: 'axial', initialImageIdIndex: 3 },
    } as never);
    const left = planarPane('left', 'axial');
    viewer.cornerstoneViewportService.findNavigationCompatibleViewportId.mockReturnValue('left');
    viewer.cornerstoneViewportService.getCornerstoneViewport = () => left;
    const sagittal: CoreTypes.ViewReference = {
      ...reference,
      viewPlaneNormal: [1, 0, 0],
      viewUp: [0, 0, 1],
    };

    await expect(
      createMeasurementNavigator(viewer.services).navigate({ reference: sagittal })
    ).resolves.toEqual({ status: 'navigated', viewportId: 'left' });

    expect(left.setViewReference).toHaveBeenCalledWith(sagittal);
    expect(viewer.viewportGridService.update).toHaveBeenCalledWith('left', {
      view: { orientation: { viewPlaneNormal: [1, 0, 0], viewUp: [0, 0, 1] } },
    });
  });

  it('leaves the grid alone for a jump within the plane of the pane', async () => {
    const viewer = createViewer({ sources: { left: 'ct-1' } });
    // The grid names the plane, the viewport has it as vectors.
    viewer.assignments.set('left', {
      viewportId: 'left',
      source: 'ct-1',
      view: { orientation: 'axial_reformat' },
    } as never);
    const left = planarPane('left', { viewPlaneNormal: [0, 0, -1], viewUp: [0, -1, 0] });
    left.setViewReference.mockImplementation(() => undefined);
    viewer.cornerstoneViewportService.findNavigationCompatibleViewportId.mockReturnValue('left');
    viewer.cornerstoneViewportService.getCornerstoneViewport = () => left;

    await createMeasurementNavigator(viewer.services).navigate({ reference });
    expect(left.setViewReference).toHaveBeenCalledWith(reference);
    expect(viewer.viewportGridService.update).not.toHaveBeenCalled();
  });

  it('gives a waiting navigation up for a newer one', async () => {
    const viewer = createViewer();
    const navigator = createMeasurementNavigator(viewer.services);
    const left = viewer.makeViewport('left', () => true);

    const first = navigator.navigate({ reference, displaySetId: 'ct-1' });
    await flush();
    const second = navigator.navigate({ reference, displaySetId: 'mr-1' });

    await expect(first).resolves.toEqual({ status: 'superseded' });
    await flush();
    viewer.commit('left', 'mr-1');
    await expect(second).resolves.toEqual({ status: 'opened', viewportId: 'left' });
    expect(left.setViewReference).toHaveBeenCalledTimes(1);
  });

  it('leaves its pane alone once a newer navigation went to another pane', async () => {
    const viewer = createViewer();
    const navigator = createMeasurementNavigator(viewer.services);
    const left = viewer.makeViewport('left', () => true);
    const right = viewer.makeViewport('right', () => true);

    const first = navigator.navigate({ reference, displaySetId: 'ct-1' });
    await flush();
    viewer.cornerstoneViewportService.findNavigationCompatibleViewportId.mockReturnValue('right');
    await expect(navigator.navigate({ reference, displaySetId: 'mr-1' })).resolves.toEqual({
      status: 'navigated',
      viewportId: 'right',
    });

    // The older open still commits in its pane, but turns nothing there.
    viewer.commit('left', 'ct-1');
    await expect(first).resolves.toEqual({ status: 'superseded' });
    expect(left.setViewReference).not.toHaveBeenCalled();
    expect(right.setViewReference).toHaveBeenCalledTimes(1);
  });

  it('gives up when the pane is given something else while it waits', async () => {
    const viewer = createViewer();
    const navigator = createMeasurementNavigator(viewer.services);
    const left = viewer.makeViewport('left', () => true);

    const navigation = navigator.navigate({ reference, displaySetId: 'ct-1' });
    await flush();
    viewer.assignments.set('left', { viewportId: 'left', source: 'us-1' });
    viewer.emit('grid', {});

    await expect(navigation).resolves.toEqual({ status: 'superseded' });
    viewer.commit('left', 'ct-1');
    expect(left.setViewReference).not.toHaveBeenCalled();
  });

  it('reports a mount that failed', async () => {
    const viewer = createViewer();
    const navigator = createMeasurementNavigator(viewer.services);

    const navigation = navigator.navigate({ reference, displaySetId: 'ct-1' });
    await flush();
    viewer.commit('left', 'ct-1', 'failed');

    await expect(navigation).resolves.toEqual({ status: 'failed', reason: 'mount' });
  });

  it('opens in a pane that already has the display set, and never in a 3D pane', async () => {
    const showing = createViewer({ sources: { right: 'ct-1' } });
    createMeasurementNavigator(showing.services).navigate({ reference, displaySetId: 'ct-1' });
    await flush();
    expect(showing.opens[0][0]).toBe('right');

    const threeD = createViewer({ panes: { left: 'volume3d', right: 'planar' } });
    createMeasurementNavigator(threeD.services).navigate({ reference, displaySetId: 'ct-1' });
    await flush();
    expect(threeD.opens[0][0]).toBe('right');
  });

  it('fails without a reference or a display set to open', async () => {
    const viewer = createViewer();
    const navigator = createMeasurementNavigator(viewer.services);

    await expect(
      navigator.navigate({ reference: undefined, displaySetId: 'ct-1' })
    ).resolves.toEqual({
      status: 'failed',
      reason: 'noReference',
    });
    await expect(navigator.navigate({ reference })).resolves.toEqual({
      status: 'failed',
      reason: 'noDisplaySet',
    });
  });

  it('gives up after the timeout', async () => {
    jest.useFakeTimers();
    try {
      const viewer = createViewer();
      const navigator = createMeasurementNavigator(viewer.services, { timeoutMs: 1000 });
      const navigation = navigator.navigate({ reference, displaySetId: 'ct-1' });
      await jest.advanceTimersByTimeAsync(999);
      let settled = false;
      navigation.then(() => (settled = true));
      await jest.advanceTimersByTimeAsync(0);
      expect(settled).toBe(false);
      await jest.advanceTimersByTimeAsync(1);
      await expect(navigation).resolves.toEqual({ status: 'superseded' });
    } finally {
      jest.useRealTimers();
    }
  });
});

it('jumps inside the report editor when an independent read-only pane also has that source', async () => {
  const viewer = createViewer({ sources: { left: 'ct-2', right: 'ct-1' } });
  const editor: AppTypes.ViewportGrid.ViewportContent = {
    viewportId: 'left',
    source: 'ct-2',
    display: {
      editing: true,
      drawTo: 'loaded-report',
      collections: { sr: 'hide', 'loaded-report': 'edit' },
    },
  };
  viewer.assignments.set('left', editor);
  viewer.makeViewport('right', () => true);
  viewer.cornerstoneViewportService.findNavigationCompatibleViewportId.mockReturnValue('right');
  const navigator = createMeasurementNavigator(viewer.services);
  const navigation = navigator.navigate({
    reference,
    displaySetId: 'ct-1',
    collectionId: 'loaded-report',
  });
  await flush();
  expect(viewer.opens).toEqual([
    ['left', 'ct-1', { view: { initialViewReference: reference }, collectionId: 'loaded-report' }],
  ]);
  viewer.commit('left', 'ct-1');
  await expect(navigation).resolves.toEqual({ status: 'opened', viewportId: 'left' });
});

it('keeps a stored finding in the active review even if another report already shows that series', async () => {
  const viewer = createViewer({ sources: { left: 'ct-2', right: 'ct-1' } });
  viewer.assignments.set('left', {
    viewportId: 'left',
    source: 'ct-2',
    opened: 'sr',
    display: { editing: false, collections: { sr: 'view' } },
  });
  viewer.assignments.set('right', {
    viewportId: 'right',
    source: 'ct-1',
    display: {
      editing: true,
      drawTo: 'loaded-report',
      collections: { sr: 'hide', 'loaded-report': 'edit' },
    },
  });
  viewer.makeViewport('right', () => true);
  viewer.cornerstoneViewportService.findNavigationCompatibleViewportId.mockReturnValue('right');
  const navigator = createMeasurementNavigator(viewer.services);
  const navigation = navigator.navigate({ reference, displaySetId: 'ct-1', collectionId: 'sr' });
  await flush();
  expect(viewer.opens).toEqual([
    ['left', 'ct-1', { view: { initialViewReference: reference }, collectionId: 'sr' }],
  ]);
  viewer.commit('left', 'ct-1');
  await expect(navigation).resolves.toEqual({ status: 'opened', viewportId: 'left' });
});

it('does not replace a separate read-only review with a hidden report when a panel lists both', async () => {
  const viewer = createViewer({
    sources: { left: 'ct-1', right: 'ct-2', free: 'ct-4' },
    panes: { left: 'planar', right: 'planar', free: 'planar' },
  });
  viewer.assignments.set('left', {
    viewportId: 'left',
    source: 'ct-1',
    opened: 'sr',
    display: { editing: false, collections: { sr: 'view' } },
  });
  viewer.assignments.set('right', {
    viewportId: 'right',
    source: 'ct-2',
    display: {
      editing: true,
      drawTo: 'loaded-report',
      collections: { sr: 'hide', 'loaded-report': 'edit' },
    },
  });
  viewer.makeViewport('left', () => true);
  viewer.cornerstoneViewportService.findNavigationCompatibleViewportId.mockReturnValue('left');
  const navigator = createMeasurementNavigator(viewer.services);
  const navigation = navigator.navigate({
    reference,
    displaySetId: 'ct-1',
    collectionId: 'loaded-report',
  });
  await flush();
  expect(viewer.opens).toEqual([
    ['free', 'ct-1', { view: { initialViewReference: reference }, collectionId: 'loaded-report' }],
  ]);
  viewer.commit('free', 'ct-1');
  await expect(navigation).resolves.toEqual({ status: 'opened', viewportId: 'free' });
});

describe('a finding of a sagittal T1 that lies on an image of an axial T2', () => {
  // The bidirectional of a mask that was drawn on the T2, measured in a viewport of the T1.
  const finding: CoreTypes.ViewReference = {
    FrameOfReferenceUID: 'FOR-1',
    displaySetId: 't1',
    referencedImageId: 't2:3',
    viewPlaneNormal: [0, 0, -1],
    viewUp: [0, -1, 0],
  };
  const points = [
    [4, 5, 15],
    [9, 5, 15],
  ];
  const plane = {
    FrameOfReferenceUID: 'FOR-1',
    displaySetId: 't1',
    viewPlaneNormal: [0, 0, -1],
    viewUp: [0, -1, 0],
    cameraFocalPoint: [4, 5, 15],
  };
  const jump = (viewer: ReturnType<typeof createViewer>) =>
    createMeasurementNavigator(viewer.services).navigate({
      reference: finding,
      displaySetId: 't1',
      points,
    });
  /** As Cornerstone, a viewport refuses an image that its series does not have. */
  const shows =
    (series: string) =>
    ({ referencedImageId: imageId }: CoreTypes.ViewReference) =>
      !imageId || imageId.startsWith(`${series}:`);
  const createStudy = (seriesOf: Record<string, string>) => {
    const viewer = createViewer({ sources: seriesOf });
    const viewports = Object.entries(seriesOf).map(([id, series]) =>
      viewer.makeViewport(id, shows(series))
    );
    viewer.cornerstoneViewportService.findNavigationCompatibleViewportId.mockImplementation(
      ((_active: string, reference: CoreTypes.ViewReference) =>
        viewports.find(viewport => viewport.isReferenceViewable(reference))?.id ?? null) as never
    );
    return { viewer, viewports };
  };

  beforeEach(() => {
    displaySetRegistry.add('t1', { imageIds: ['t1:0', 't1:1'], volumeId: 't1-volume' });
  });
  afterEach(() => {
    displaySetRegistry.remove('t1');
  });

  it('takes a viewport of the T1 to its plane, and opens nothing', async () => {
    const { viewer, viewports } = createStudy({ left: 't1' });
    await expect(jump(viewer)).resolves.toEqual({ status: 'navigated', viewportId: 'left' });
    expect(viewports[0].setViewReference.mock.calls).toEqual([[plane]]);
    expect(viewer.opens).toEqual([]);
  });

  it('takes a viewport that has the image to that image', async () => {
    const { viewer, viewports } = createStudy({ left: 't2' });
    await expect(jump(viewer)).resolves.toEqual({ status: 'navigated', viewportId: 'left' });
    expect(viewports[0].setViewReference.mock.calls).toEqual([[finding]]);
  });

  it('opens the T1 at its plane when no viewport shows either', async () => {
    const viewer = createViewer();
    void jump(viewer);
    await flush();
    expect(viewer.opens).toEqual([['left', 't1', { view: { initialViewReference: plane } }]]);
  });
});

describe('a finding of a 4D series that a CT pane draws as a layer', () => {
  const image = (group: number) => `pet:7:${group}`;
  const finding = (group: number): CoreTypes.ViewReference => ({
    ...reference,
    displaySetId: 'pet',
    dimensionGroupNumber: group,
    referencedImageId: image(group),
  });
  const series = (volumeId: string, dimensionGroupNumber: number) =>
    Object.create(StreamingDynamicImageVolume.prototype, {
      volumeId: { value: volumeId },
      numDimensionGroups: { value: 3 },
      dimensionGroupNumber: { value: dimensionGroupNumber },
      getDimensionGroupImageIds: {
        value: (group: number) => (group <= 3 ? [image(group)] : []),
      },
    });
  // Another 4D layer lies below, at another dimension group than the PET.
  const volumes = {
    'other-volume': series('other-volume', 3),
    'pet-volume': series('pet-volume', 2),
  };

  beforeEach(() => {
    displaySetRegistry.add('pet', { imageIds: [1, 2, 3].map(image), volumeId: 'pet-volume' });
    jest.spyOn(cache, 'getVolume').mockImplementation(id => volumes[id]);
  });
  afterEach(() => {
    displaySetRegistry.remove('pet');
    (cache.getVolume as jest.Mock).mockRestore();
  });

  /** The reference that a jump gives the pane, which is pinned to a group or follows the series. */
  async function jumpTo(target: CoreTypes.ViewReference, pin?: number) {
    const viewer = createViewer();
    const pane = Object.assign(Object.create(PlanarViewport.prototype), {
      setViewReference: jest.fn(),
      getVolumeIds: () => ['ct-volume', ...Object.keys(volumes)],
      getViewState: () => ({ dimensionGroupNumber: pin }),
      getCurrentMode: () => 'volume',
      render: jest.fn(),
    });
    viewer.cornerstoneViewportService.findNavigationCompatibleViewportId.mockReturnValue('left');
    viewer.cornerstoneViewportService.getCornerstoneViewport = () => pane;
    const before = JSON.stringify(target);
    await createMeasurementNavigator(viewer.services).navigate({ reference: target });
    expect(JSON.stringify(target)).toBe(before);
    expect(pane.setViewReference).toHaveBeenCalledTimes(1);
    return pane.setViewReference.mock.calls[0][0];
  }

  it.each([
    ['follows the series', undefined, 2],
    ['is pinned', 3, 3],
  ])('names no group for a pane that %s and shows it', async (_, pin, group) => {
    const { dimensionGroupNumber: _shown, ...inAnyGroup } = finding(group);
    expect(await jumpTo(finding(group), pin)).toEqual(inAnyGroup);
  });

  it.each([
    ['of a pane that follows the series', undefined, finding(3)],
    ['of a pane that is pinned to another', 1, finding(2)],
    ['for a finding without an image', undefined, { ...finding(3), referencedImageId: undefined }],
  ])('names the volume of the layer %s', async (_, pin, target) => {
    expect(await jumpTo(target, pin)).toEqual({ ...target, volumeId: 'pet-volume' });
  });

  it.each([
    ['an image of another group', { ...finding(3), referencedImageId: image(1) }],
    ['an image of another group, on display', { ...finding(2), referencedImageId: image(1) }],
    ['a group that the series does not have', { ...finding(4), referencedImageId: undefined }],
    ['another series', { ...finding(2), displaySetId: 'another' }],
    ['another volume', { ...finding(2), volumeId: 'other-volume' }],
    ['no group', { ...finding(3), dimensionGroupNumber: undefined }],
  ])('leaves a finding with %s as it is', async (_, target) => {
    expect(await jumpTo(target)).toEqual(target);
  });
});
