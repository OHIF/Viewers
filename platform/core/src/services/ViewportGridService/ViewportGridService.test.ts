import ViewportGridService, { isEligibleByMetadata } from './ViewportGridService';
import DisplaySetService from '../DisplaySetService';

type Deferred<T = void> = {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (error: Error) => void;
};

function deferred<T = void>(): Deferred<T> {
  let resolve: (value: T) => void;
  let reject: (error: Error) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const flush = () => new Promise(resolve => setTimeout(resolve, 0));

const HANDLERS = {
  image: { handlerNames: ['image'] },
  seg: { handlerNames: ['segmentation'] },
  rt: { handlerNames: ['rtStructureSet'] },
  sr: { handlerNames: ['structuredReport'] },
  pmap: { handlerNames: ['parametricMap'] },
};

function createDisplaySets() {
  return new Map<string, Record<string, unknown>>([
    [
      'ct1',
      {
        displaySetInstanceUID: 'ct1',
        SeriesInstanceUID: 's-ct1',
        Modality: 'CT',
        SOPClassHandlerId: 'image',
        FrameOfReferenceUID: 'for1',
        isReconstructable: true,
      },
    ],
    [
      'ct2',
      {
        displaySetInstanceUID: 'ct2',
        SeriesInstanceUID: 's-ct2',
        Modality: 'CT',
        SOPClassHandlerId: 'image',
        FrameOfReferenceUID: 'for2',
        isReconstructable: true,
      },
    ],
    [
      'pt1',
      {
        displaySetInstanceUID: 'pt1',
        Modality: 'PT',
        SOPClassHandlerId: 'image',
        FrameOfReferenceUID: 'for1',
        isReconstructable: true,
      },
    ],
    [
      'seg1',
      {
        displaySetInstanceUID: 'seg1',
        Modality: 'SEG',
        SOPClassHandlerId: 'seg',
        referencedDisplaySetInstanceUID: 'ct1',
        FrameOfReferenceUID: 'for1',
        isReconstructable: true,
        isLoaded: false,
        load: () => Promise.resolve(),
      },
    ],
    [
      'pmap1',
      {
        displaySetInstanceUID: 'pmap1',
        Modality: 'PMAP',
        SOPClassHandlerId: 'pmap',
        referencedDisplaySetInstanceUID: 'ct1',
        isLoaded: false,
        load: () => Promise.resolve(),
      },
    ],
    [
      'srText',
      {
        displaySetInstanceUID: 'srText',
        Modality: 'SR',
        SOPClassHandlerId: 'sr',
        isImagingMeasurementReport: false,
      },
    ],
    [
      'srMeasurements',
      {
        displaySetInstanceUID: 'srMeasurements',
        Modality: 'SR',
        SOPClassHandlerId: 'sr',
        isImagingMeasurementReport: true,
        isLoaded: false,
        load: () => Promise.resolve(),
      },
    ],
  ]);
}

function setup({ references = {}, customizations = {} } = {}) {
  const displaySets = createDisplaySets();
  const loads = new Map<string, Deferred>();
  const signals = new Map<string, AbortSignal>();
  const progress = new Map<string, (value: number | { loaded: number; total: number }) => void>();

  let removed: (event: { displaySetInstanceUIDs: string[] }) => void;
  const unsubscribe = jest.fn(() => {
    removed = undefined;
  });
  const displaySetService = {
    EVENTS: { DISPLAY_SETS_REMOVED: 'removed', DISPLAY_SETS_ADDED: 'added' },
    subscribe: jest.fn((event, callback) => {
      if (event === 'removed') {
        removed = callback;
      }
      return { unsubscribe };
    }),
    extensionManager: { getModuleEntry: id => HANDLERS[id] },
    getDisplaySetByUID: id => displaySets.get(id),
    getDisplaySetsForSeries: () => [],
    resolveReferences: jest.fn(async id => references[id] ?? []),
    load: jest.fn((id, { signal, onProgress }) => {
      const load = deferred();
      loads.set(id, load);
      signals.set(id, signal);
      progress.set(id, onProgress);
      return load.promise.then(() => {
        displaySets.get(id).isLoaded = true;
      });
    }),
  };
  const hangingProtocolService = {
    getViewportsRequireUpdate: jest.fn((viewportId, displaySetInstanceUID) => [
      { viewportId, displaySetInstanceUIDs: [displaySetInstanceUID] },
    ]),
  };
  const cineService = {
    getState: () => ({ cines: { left: { isPlaying: true, frameRate: 10 } } }),
    setCine: jest.fn(),
  };
  const customizationService = {
    getCustomization: jest.fn(id => customizations[id]),
  };
  const servicesManager = {
    services: { displaySetService, hangingProtocolService, cineService, customizationService },
  };
  const service = new ViewportGridService({
    servicesManager: servicesManager as unknown as AppTypes.ServicesManager,
  });
  service.onModeEnter();
  return {
    service,
    remove: (...ids: string[]) => {
      ids.forEach(id => displaySets.delete(id));
      removed?.({ displaySetInstanceUIDs: ids });
    },
    unsubscribe,
    displaySets,
    displaySetService,
    hangingProtocolService,
    cineService,
    loads,
    signals,
    progress,
  };
}

/** A 1x2 layout: `left` and `right`, both on ct1 unless given. */
function layout(
  service: ViewportGridService,
  left = ['ct1'],
  right = ['ct1'],
  onReady?: () => void
) {
  return service.setLayout({
    numRows: 1,
    numCols: 2,
    onReady,
    isHangingProtocolLayout: true,
    findOrCreateViewport: position => ({
      viewportOptions: { viewportId: position === 0 ? 'left' : 'right', viewportType: 'planar' },
      displaySetInstanceUIDs: position === 0 ? left : right,
    }),
  });
}

describe('ViewportGridService', () => {
  describe('obsolete opens', () => {
    it.each(['cancel', 'remove', 'replace', 'exit'])(
      'settles an unresolved source choice immediately on %s',
      async reason => {
        const { service, displaySetService, remove } = setup();
        const references = deferred<string[]>();
        displaySetService.resolveReferences.mockImplementationOnce(() => references.promise);
        layout(service);
        const opened = service.open('left', 'seg1');
        expect(service.getPaneLoadState('left')?.status).toBe('resolving');
        if (reason === 'cancel') service.cancel('left');
        if (reason === 'remove') remove('seg1');
        if (reason === 'replace') await service.open('left', 'ct2');
        if (reason === 'exit') service.onModeExit();

        // The handler may never settle. The caller must be released independently.
        const outcome = await Promise.race([opened, flush().then(() => 'pending')]);
        references.resolve(['ct1']);
        await flush();
        expect(outcome).toEqual({ status: 'aborted' });
        expect(service.getPaneLoadState('left')).toBeUndefined();
        expect(service.getAssignment('left')?.opened).toBeUndefined();
        expect(displaySetService.load).not.toHaveBeenCalled();
      }
    );

    it('cancels a pending map without letting a late completion mount it', async () => {
      const { service, signals, loads } = setup({ references: { pmap1: ['ct1'] } });
      layout(service);
      const opening = service.open('left', 'pmap1');
      await flush();
      service.cancel('left');
      await expect(opening).resolves.toEqual({ status: 'aborted' });
      expect(signals.get('pmap1')?.aborted).toBe(true);
      loads.get('pmap1').resolve();
      await flush();
      expect(service.getAssignment('left')).toEqual({ viewportId: 'left', source: 'ct1' });
      expect(service.getPaneLoadState('left')).toBeUndefined();
    });

    it('cancels a review in only the selected pane while a second pane needs the same object', async () => {
      const { service, signals, loads } = setup({ references: { seg1: ['ct1'] } });
      layout(service);
      const first = service.open('left', 'seg1');
      const second = service.open('right', 'seg1');
      await flush();
      service.cancel('left');
      await expect(first).resolves.toEqual({ status: 'aborted' });
      expect(signals.get('seg1')?.aborted).toBe(false);
      loads.get('seg1').resolve();
      await expect(second).resolves.toMatchObject({ status: 'opened' });
      expect(service.getAssignment('left').opened).toBeUndefined();
      expect(service.getAssignment('left').display?.collections?.seg1).not.toBe('view');
      expect(service.getAssignment('right')).toMatchObject({
        source: 'ct1',
        opened: 'seg1',
        display: { editing: false },
      });
    });

    it('withdraws an unfinished share of an open when its last review is cancelled', async () => {
      const { service, signals } = setup({ references: { seg1: ['ct1'] } });
      layout(service);
      const opening = service.open('left', 'seg1', { share: 'compatible' });
      await flush();
      expect(service.getPaneLoadState('right')?.status).toBe('loading');
      service.cancel('left');
      await expect(opening).resolves.toEqual({ status: 'aborted' });
      expect(service.getPaneLoadState('right')).toBeUndefined();
      expect(service.getCollectionShares()).toEqual([]);
      expect(signals.get('seg1').aborted).toBe(true);
    });

    it('keeps an independent share and lets another pane retry a failed review', async () => {
      const { service, loads } = setup({ references: { seg1: ['ct1'] } });
      layout(service);
      service.shareCollection({
        collectionId: 'seg1',
        displaySetId: 'seg1',
        sourceDisplaySetIds: ['ct1'],
      });
      const opening = service.open('left', 'seg1');
      await flush();
      loads.get('seg1').reject(new Error('decode failed'));
      await expect(opening).resolves.toMatchObject({ status: 'failed' });
      service.cancel('left');
      expect(service.getPaneLoadState('left')).toBeUndefined();
      expect(service.getPaneLoadState('right')?.status).toBe('failed');
      expect(service.getCollectionShares().map(share => share.collectionId)).toEqual(['seg1']);
      await service.retry('right');
      await flush();
      expect(service.getPaneLoadState('right')?.status).toBe('loading');
      expect(service.getPaneLoadState('left')).toBeUndefined();
      service.onModeExit();
    });
  });

  describe('layout readiness', () => {
    it('keeps the callback when a ready listener updates the display in place', () => {
      const { service } = setup();
      const ready = jest.fn();
      const listener = jest.fn(() => service.setCollectionAccess('left', 'default', 'view'));
      service.subscribe(service.EVENTS.VIEWPORTS_READY, listener);
      layout(service, ['ct1'], [], ready);
      service.markViewportReady('left', service.getAssignment('left'));
      expect(listener).toHaveBeenCalledTimes(1);
      expect(ready).toHaveBeenCalledTimes(1);
    });

    it('skips the old callback when a ready listener replaces the layout', () => {
      const { service } = setup();
      const ready = jest.fn();
      const next = jest.fn();
      const { unsubscribe } = service.subscribe(service.EVENTS.VIEWPORTS_READY, () => {
        unsubscribe();
        layout(service, ['ct2'], [], next);
      });
      layout(service, ['ct1'], [], ready);
      service.markViewportReady('left', service.getAssignment('left'));
      expect(ready).not.toHaveBeenCalled();
      service.markViewportReady('left', service.getAssignment('left'));
      expect(next).toHaveBeenCalledTimes(1);
    });

    it('drops deferred notifications before listeners in the next mode can receive them', async () => {
      const { service } = setup();
      layout(service, ['ct1'], ['pt1']);
      service.setActiveViewportId('right');
      service.setCollectionAccess('left', 'default', 'view');
      service.onModeExit();
      service.onModeEnter();
      const listener = jest.fn();
      for (const event of [
        service.EVENTS.GRID_STATE_CHANGED,
        service.EVENTS.LAYOUT_CHANGED,
        service.EVENTS.ACTIVE_VIEWPORT_ID_CHANGED,
      ]) {
        service.subscribe(event, listener);
      }
      await flush();
      expect(listener).not.toHaveBeenCalled();
    });

    it('never pairs replaced layout dimensions with the current grid', async () => {
      const { service } = setup();
      const publish = jest.fn();
      service.subscribe(service.EVENTS.LAYOUT_CHANGED, publish);
      layout(service);
      service.setLayout({ numRows: 2, numCols: 1 });
      await flush();
      expect(publish).toHaveBeenCalledTimes(1);
      expect(publish).toHaveBeenCalledWith(expect.objectContaining({ numRows: 2, numCols: 1 }));
    });

    it('uses the current assignments even when a new layout reuses ids and sources', async () => {
      const { service } = setup();
      const cancelled = jest.fn();
      const ready = jest.fn();
      const published = jest.fn();
      service.subscribe(service.EVENTS.VIEWPORTS_READY, published);
      await layout(service, ['ct1'], ['pt1'], cancelled);
      const stale = service.getAssignment('right');
      service.markViewportReady('left', service.getAssignment('left'));

      await layout(service, ['ct1'], ['pt1'], ready);
      service.markViewportReady('left', service.getAssignment('left'));
      service.markViewportReady('right', stale);
      expect(service.getGridViewportsReady()).toBe(false);
      expect(ready).not.toHaveBeenCalled();
      expect(published).not.toHaveBeenCalled();

      service.markViewportReady('right', service.getAssignment('right'));
      service.markViewportReady('right', service.getAssignment('right'));
      expect(service.getGridViewportsReady()).toBe(true);
      expect(ready).toHaveBeenCalledTimes(1);
      expect(published).toHaveBeenCalledTimes(1);
      expect(cancelled).not.toHaveBeenCalled();
    });

    it('ignores empty panes and drops a pending callback when the mode exits', async () => {
      const { service } = setup();
      const ready = jest.fn();
      await layout(service, ['ct1'], [], ready);
      service.markViewportReady('left', service.getAssignment('left'));
      expect(ready).toHaveBeenCalledTimes(1);

      await layout(service, ['ct1'], [], ready);
      const old = service.getAssignment('left');
      service.onModeExit();
      service.markViewportReady('left', old);
      expect(ready).toHaveBeenCalledTimes(1);
    });

    it('waits for the requested scalar layer to mount over its source', async () => {
      const { service, loads } = setup({ references: { pmap1: ['ct1'] } });
      const ready = jest.fn();
      await layout(service, ['ct1', 'pmap1'], [], ready);
      await flush();
      const pending = service.getAssignment('left');
      service.markViewportReady('left', pending);
      expect(ready).not.toHaveBeenCalled();
      loads.get('pmap1').resolve();
      await flush();
      service.markViewportReady('left', pending);
      expect(ready).not.toHaveBeenCalled();
      service.markViewportReady('left', service.getAssignment('left'));
      expect(ready).toHaveBeenCalledTimes(1);
    });
  });

  it('applies the scope and editing policy of a protocol when the pane is built', async () => {
    const { service } = setup();
    const display: AppTypes.ViewportGrid.PaneDisplay = {
      scope: { annotation: { ohifEligible: true, dimensionGroup: 'same' } },
      editing: false,
    };
    await service.setLayout({
      numRows: 1,
      numCols: 1,
      isHangingProtocolLayout: true,
      findOrCreateViewport: () => ({
        viewportOptions: { viewportId: 'pt', viewportType: 'planar', display },
        displaySetInstanceUIDs: ['pt1'],
      }),
    });
    expect(service.getAssignment('pt').display).toEqual(display);
  });

  describe('layout and protocol assignments', () => {
    it('keeps the acquired plane by default and applies an explicit orientation per pane', async () => {
      const { service } = setup();
      await service.setLayout({
        numRows: 1,
        numCols: 2,
        isHangingProtocolLayout: true,
        findOrCreateViewport: position =>
          position === 0
            ? {
                viewportOptions: {
                  viewportId: 'left',
                  viewportType: 'planar',
                  orientation: 'sagittal',
                },
                displaySetInstanceUIDs: ['ct1', 'pt1'],
                displaySetOptions: [{ id: 'ct' }, { id: 'pt', options: { colormap: 'hsv' } }],
              }
            : {
                viewportOptions: {
                  viewportId: 'right',
                  viewportType: 'planar',
                },
                displaySetInstanceUIDs: ['ct2'],
              },
      });

      const left = service.getViewportState('left');
      expect(left.viewportOptions.viewportType).toBe('planar');
      expect(left.assignment).toEqual({
        viewportId: 'left',
        source: 'ct1',
        layers: [{ displaySetId: 'pt1' }],
        view: { orientation: 'sagittal' },
      });
      expect(left.displaySetInstanceUIDs).toEqual(['ct1', 'pt1']);
      expect(left.displaySetOptions).toEqual([
        { id: 'ct' },
        { id: 'pt', options: { colormap: 'hsv' } },
      ]);

      const right = service.getViewportState('right');
      expect(right.viewportOptions.viewportType).toBe('planar');
      expect(right.viewportOptions.orientation).toBeUndefined();
      expect(right.assignment).toEqual({ viewportId: 'right', source: 'ct2' });
    });

    it('reads its state synchronously after a change, and tells its subscribers', async () => {
      const { service } = setup();
      const listener = jest.fn();
      service.subscribeToState(listener);
      await layout(service);
      await service.open('right', 'ct2');
      expect(service.getState().viewports.get('right').displaySetInstanceUIDs).toEqual(['ct2']);
      expect(listener).toHaveBeenCalled();
    });

    it('shows a SEG listed with a series as a read-only collection of the pane, and loads it', async () => {
      const { service, displaySetService, loads } = setup();
      await layout(service, ['ct1', 'seg1']);
      expect(service.getAssignment('left')).toEqual({
        viewportId: 'left',
        source: 'ct1',
        display: { collections: { default: 'edit', seg1: 'view' } },
      });
      expect(service.getViewportState('left').displaySetInstanceUIDs).toEqual(['ct1']);
      await flush();
      expect(displaySetService.load).toHaveBeenCalledWith('seg1', expect.anything());
      expect(service.getPaneLoadState('left')).toMatchObject({
        status: 'loading',
        displaySetId: 'seg1',
      });
      loads.get('seg1').resolve();
      await flush();
      expect(service.getPaneLoadState('left')).toBeUndefined();
    });

    it('opens a SEG that a layout lists alone, without waiting for its load', async () => {
      const { service, loads } = setup({ references: { seg1: ['ct1'] } });
      await layout(service, ['ct2'], ['seg1']);
      await flush();
      expect(service.getAssignment('right')).toMatchObject({ source: 'ct1', opened: 'seg1' });
      expect(service.getPaneLoadState('right')).toMatchObject({ status: 'loading' });
      loads.get('seg1').resolve();
      await flush();
      expect(service.getPaneLoadState('right')).toBeUndefined();
    });

    it('resolves multiple findings together before committing a layout and preserves layer options', async () => {
      const { service, loads, displaySetService, hangingProtocolService } = setup({
        references: { seg1: ['ct1', 'ct2'], pmap1: ['ct1'] },
      });
      const ready = jest.fn();
      const pending = deferred<string[]>();
      displaySetService.resolveReferences.mockImplementationOnce(() => pending.promise);
      const mapOptions = { id: 'map', options: { opacity: 0.6 } };
      await service.setLayout({
        numRows: 1,
        numCols: 2,
        onReady: ready,
        findOrCreateViewport: position =>
          position === 0
            ? { viewportId: 'left', displaySetInstanceUIDs: ['ct2'] }
            : {
                viewportId: 'right',
                displaySetInstanceUIDs: ['seg1', 'pmap1'],
                displaySetOptions: [{}, mapOptions],
              },
      });
      service.markViewportReady('left', service.getAssignment('left'));
      expect(ready).not.toHaveBeenCalled();
      pending.resolve(['ct1', 'ct2']);
      await flush();
      expect(hangingProtocolService.getViewportsRequireUpdate).not.toHaveBeenCalled();
      expect(service.getAssignment('right')).toMatchObject({
        source: 'ct1',
        opened: 'seg1',
        layers: [{ displaySetId: 'pmap1' }],
        display: { editing: false, collections: { seg1: 'view' } },
      });
      expect([...loads.keys()].sort()).toEqual(['pmap1', 'seg1']);
      loads.get('pmap1').resolve();
      loads.get('seg1').resolve();
      await flush();
      expect(service.getViewportState('right').displaySetOptions).toEqual([{}, mapOptions]);
      service.markViewportReady('right', service.getAssignment('right'));
      expect(ready).toHaveBeenCalledTimes(1);
    });

    it('does not attach late findings to a replacement layout with the same pane ids', async () => {
      const { service, displaySetService, loads } = setup();
      const pending = deferred<string[]>();
      displaySetService.resolveReferences.mockImplementationOnce(() => pending.promise);
      await layout(service, ['seg1', 'pmap1']);
      await layout(service, ['ct2']);
      pending.resolve(['ct1']);
      await flush();
      expect(service.getAssignment('left')).toEqual({ viewportId: 'left', source: 'ct2' });
      expect(loads.size).toBe(0);
    });

    it('restores the current review assignment without putting copies on other panes', async () => {
      const { service } = setup();
      await layout(service);
      const original = service.getState();
      service.toggleOneUp();
      expect([...service.getState().viewports.keys()]).toEqual(['left']);
      expect(service.getViewportState('left').width).toBe(1);
      const display = { collections: { copy: 'edit' as const }, drawTo: 'copy' };
      service.setDisplays([{ viewportId: 'left', display }]);
      expect(service.getLayoutState().viewports.get('left').width).toBe(0.5);
      const restored = jest.fn();
      service.toggleOneUp(restored);
      expect(restored).not.toHaveBeenCalled();
      expect(service.getState().layout).toEqual(original.layout);
      expect(service.getAssignment('left').display).toMatchObject(display);
      expect(service.getAssignment('right').display).toBeUndefined();
      service.markViewportReady('left', service.getAssignment('left'));
      service.markViewportReady('right', service.getAssignment('right'));
      expect(restored).toHaveBeenCalledTimes(1);
    });

    it('updates linked panes during one-up without mounting them or matching twice', async () => {
      const { service, hangingProtocolService } = setup();
      await layout(service);
      service.toggleOneUp();
      hangingProtocolService.getViewportsRequireUpdate.mockReturnValueOnce([
        { viewportId: 'left', displaySetInstanceUIDs: ['ct2'] },
        { viewportId: 'right', displaySetInstanceUIDs: ['ct2'] },
      ]);
      await service.open('left', 'ct2');
      expect(service.getAssignment('right')).toBeUndefined();
      expect(service.getLayoutState().viewports.get('right').assignment.source).toBe('ct2');
      service.toggleOneUp();
      expect(service.getAssignment('left').source).toBe('ct2');
      expect(service.getAssignment('right').source).toBe('ct2');
      expect(hangingProtocolService.getViewportsRequireUpdate).toHaveBeenCalledTimes(1);
    });

    it('forgets a one-up when the mode exits or a new layout replaces it', async () => {
      const { service } = setup();
      await layout(service);
      service.toggleOneUp();
      service.setLayout({
        numRows: 1,
        numCols: 1,
        findOrCreateViewport: () => ({
          viewportId: 'right',
          displaySetInstanceUIDs: ['ct2'],
        }),
      });
      service.toggleOneUp();
      expect([...service.getState().viewports.keys()]).toEqual(['right']);
      await layout(service);
      service.toggleOneUp();
      service.onModeExit();
      service.toggleOneUp();
      expect(service.getLayoutState()).toBe(service.getState());
      expect(service.getAssignment('left')).toBeUndefined();
    });

    it('stops the cine of a pane whose display sets change', async () => {
      const { service, cineService } = setup();
      await layout(service);
      await service.open('left', 'ct2');
      expect(cineService.setCine).toHaveBeenCalledWith({
        id: 'left',
        frameRate: 10,
        isPlaying: false,
      });
    });

    it('keeps the assignment of a pane that keeps its viewport id and display sets (one-up)', async () => {
      const { service } = setup({ references: { seg1: ['ct1'] } });
      await layout(service);
      const opening = service.open('left', 'seg1');
      await flush();
      const before = service.getAssignment('left');

      await service.setLayout({
        numRows: 1,
        numCols: 1,
        isHangingProtocolLayout: true,
        findOrCreateViewport: () => ({
          viewportOptions: { viewportId: 'left', viewportType: 'planar' },
          displaySetInstanceUIDs: ['ct1'],
        }),
      });
      expect(service.getAssignment('left')).toEqual(before);
      expect(service.getAssignment('left').display.editing).toBe(false);
      // The layout ends the open; the load goes on for the pane.
      await expect(opening).resolves.toEqual({ status: 'aborted' });
      expect(service.getPaneLoadState('left')).toMatchObject({ status: 'loading' });
    });
  });

  describe('resizing the grid', () => {
    it('keeps focus on the retained editor even when the first pane has the same series', () => {
      const { service } = setup();
      layout(service);
      service.setActiveViewportId('right');
      service.resizeLayout({ numRows: 2, numCols: 2 });
      expect(service.getActiveViewportId()).toBe('right');
      service.toggleOneUp();
      service.resizeLayout({ numRows: 1, numCols: 2 });
      expect(service.getActiveViewportId()).toBe('right');
    });

    it('keeps an empty pane addressable when the last nonempty pane leaves the grid', () => {
      const { service } = setup();
      layout(service, [], ['ct1']);
      service.setActiveViewportId('right');
      service.resizeLayout({ numRows: 1, numCols: 1 });
      expect(service.getActiveViewportId()).toBe('left');
    });

    it('accounts for a later row before asking a matcher to fill the first row', () => {
      const { service } = setup();
      service.setLayout({
        numRows: 2,
        numCols: 1,
        findOrCreateViewport: row => ({
          viewportId: row ? 'bottom' : 'top',
          displaySetInstanceUIDs: row ? ['ct2'] : ['ct1'],
        }),
      });
      const createViewport = jest
        .fn()
        .mockReturnValueOnce({ displaySetInstanceUIDs: ['pt1'] })
        .mockReturnValue({});
      service.resizeLayout({ numRows: 2, numCols: 2, createViewport });
      expect(createViewport.mock.calls).toEqual([[['ct1', 'ct2']], [['ct1', 'ct2', 'pt1']]]);
    });

    it('reserves returning panes before matching new cells, once per display set', () => {
      const { service } = setup();
      layout(service, ['ct1'], ['ct1']);
      service.resizeLayout({
        numRows: 2,
        numCols: 1,
        createViewport: () => ({ displaySetInstanceUIDs: ['ct2'] }),
      });
      const createViewport = jest.fn(() => ({ displaySetInstanceUIDs: ['pt1'] }));
      service.resizeLayout({ numRows: 2, numCols: 2, createViewport });
      expect(createViewport).toHaveBeenCalledTimes(1);
      expect(createViewport).toHaveBeenCalledWith(['ct1', 'ct2']);
      expect(service.getViewportState('right').positionId).toBe('1-0');
      expect(
        [...service.getState().viewports.values()].map(pane => pane.assignment.source)
      ).toEqual(['ct1', 'ct1', 'ct2', 'pt1']);
    });

    it('matches against the current choice including one-up edits and each newly filled cell', async () => {
      const { service } = setup();
      layout(service, ['ct1'], ['ct2']);
      service.toggleOneUp();
      await service.open('left', 'pt1');
      const createViewport = jest
        .fn()
        .mockReturnValueOnce({ displaySetInstanceUIDs: ['ct1'] })
        .mockReturnValue({});
      service.resizeLayout({ numRows: 2, numCols: 2, createViewport });
      expect(createViewport.mock.calls).toEqual([[['pt1', 'ct2']], [['pt1', 'ct2', 'ct1']]]);
      expect(service.getState().viewports.size).toBe(4);
      expect(service.getLayoutState()).toBe(service.getState());
    });

    it('keeps the visible open alive and releases the hidden pane', async () => {
      const { service, loads, signals } = setup({ references: { seg1: ['ct1'], pmap1: ['ct2'] } });
      layout(service, ['ct1'], ['ct2']);
      const opening = service.open('left', 'seg1');
      const hidden = service.open('right', 'pmap1');
      await flush();
      service.resizeLayout({ numRows: 1, numCols: 1 });
      expect(signals.get('seg1').aborted).toBe(false);
      expect(signals.get('pmap1').aborted).toBe(true);
      loads.get('seg1').resolve();
      await expect(opening).resolves.toMatchObject({ status: 'opened' });
      await hidden;
      service.resizeLayout({ numRows: 1, numCols: 2 });
      expect(service.getAssignment('left')).toMatchObject({ source: 'ct1', opened: 'seg1' });
      expect(service.getAssignment('right').source).toBe('ct2');
    });

    it('does not restore a discarded working copy or removed source from a hidden cell', async () => {
      const { service, displaySets, remove } = setup();
      displaySets.get('srMeasurements').isLoaded = true;
      layout(service, ['ct2'], ['ct1']);
      await service.setAssignments([
        {
          viewportId: 'right',
          source: 'ct1',
          opened: 'srMeasurements',
          display: {
            editing: true,
            drawTo: 'srCopy',
            collections: { srMeasurements: 'hide', srCopy: 'edit' },
          },
        },
      ]);
      const shrink = () => service.resizeLayout({ numRows: 1, numCols: 1 });
      const grow = () => service.resizeLayout({ numRows: 1, numCols: 2 });
      shrink();
      grow();
      expect(service.getAssignment('right').display.drawTo).toBe('srCopy');
      shrink();
      service.forgetCollection('srCopy', 'srMeasurements');
      grow();
      expect(service.getAssignment('right').display).toEqual({
        collections: { default: 'edit', srMeasurements: 'view' },
        editing: false,
      });
      shrink();
      remove('ct1');
      grow();
      expect(service.getAssignment('right')).toBeUndefined();
    });

    it.each(['set', 'restore', 'exit'] as const)(
      'forgets hidden cells on layout replacement (%s)',
      action => {
        const { service } = setup();
        layout(service, ['ct1'], ['ct2']);
        service.resizeLayout({ numRows: 1, numCols: 1 });
        if (action === 'exit') {
          service.onModeExit();
          service.onModeEnter();
        } else if (action === 'restore') {
          service.restoreLayout(service.getState());
        } else {
          service.setLayout({ numRows: 1, numCols: 1 });
        }
        service.resizeLayout({ numRows: 1, numCols: 2 });
        expect(service.getViewportState('right')).toBeUndefined();
        expect(service.getState().viewports.size).toBe(2);
      }
    );
  });

  describe('open', () => {
    it('shows the first loaded finding only in the requesting pane', async () => {
      const { service, displaySets, loads } = setup({ references: { seg1: ['ct1'] } });
      await layout(service);
      const getInitialView = jest.fn(() => ({ initialImageIdIndex: 14 }));
      displaySets.get('seg1').getInitialView = getInitialView;
      const opening = service.open('left', 'seg1');
      await flush();
      expect(getInitialView).not.toHaveBeenCalled();
      loads.get('seg1').resolve();
      await expect(opening).resolves.toMatchObject({ status: 'opened' });
      expect(getInitialView).toHaveBeenCalledWith(displaySets.get('ct1'));
      expect(service.getAssignment('left').view.initialImageIdIndex).toBe(14);
      expect(service.getAssignment('right').view?.initialImageIdIndex).toBeUndefined();
      await service.open('left', 'seg1', { view: { initialImageIdIndex: 0 } });
      expect(service.getAssignment('left').view.initialImageIdIndex).toBe(0);
      expect(getInitialView).toHaveBeenCalledTimes(1);
    });

    it('opens a series in the pane through the hanging protocol', async () => {
      const { service, hangingProtocolService } = setup();
      await layout(service);
      hangingProtocolService.getViewportsRequireUpdate.mockImplementationOnce(() => [
        {
          viewportId: 'left',
          displaySetInstanceUIDs: ['ct2'],
          viewportOptions: { orientation: 'axial' },
        },
        {
          viewportId: 'right',
          displaySetInstanceUIDs: ['ct2'],
          viewportOptions: { orientation: 'coronal' },
        },
      ]);

      const result = await service.open('left', 'ct2');

      expect(result.status).toBe('opened');
      expect(hangingProtocolService.getViewportsRequireUpdate).toHaveBeenCalledWith(
        'left',
        'ct2',
        true
      );
      expect(service.getAssignment('left')).toEqual({
        viewportId: 'left',
        source: 'ct2',
        view: { orientation: 'axial' },
      });
      expect(service.getAssignment('right')).toEqual({
        viewportId: 'right',
        source: 'ct2',
        view: { orientation: 'coronal' },
      });
    });

    it('rejects a series that the protocol pane does not take', async () => {
      const { service, hangingProtocolService } = setup();
      await layout(service);
      hangingProtocolService.getViewportsRequireUpdate.mockImplementationOnce(() => {
        throw new Error('does not satisfy the required seriesMatching criteria');
      });
      const result = await service.open('left', 'ct2');
      expect(result).toMatchObject({ status: 'rejected', code: 'MISMATCH' });
      expect(service.getAssignment('left').source).toBe('ct1');
    });

    it('opens a SEG as a read-only review on its source, in the opened pane alone', async () => {
      const { service, loads } = setup({ references: { seg1: ['ct1'] } });
      await layout(service, ['ct2'], ['ct1']);
      const right = service.getAssignment('right');

      const opening = service.open('left', 'seg1');
      await flush();
      expect(service.getAssignment('left')).toEqual({
        viewportId: 'left',
        opened: 'seg1',
        source: 'ct1',
        display: { collections: { default: 'edit', seg1: 'view' }, editing: false },
      });
      expect(service.getReview('left')).toBe('seg1');
      expect(service.getPaneLoadState('left')).toMatchObject({ status: 'loading' });

      // The pane beside it draws the same series, and shows and waits for nothing.
      expect(service.getAssignment('right')).toBe(right);
      expect(service.getReview('right')).toBeUndefined();
      expect(service.getPaneLoadState('right')).toBeUndefined();
      expect(service.getCollectionShares()).toEqual([]);

      loads.get('seg1').resolve();
      await expect(opening).resolves.toMatchObject({ status: 'opened' });
      expect(service.getAssignment('right')).toBe(right);
    });

    it("shares a review with the compatible panes with share: 'compatible'", async () => {
      const { service, loads, signals } = setup({ references: { seg1: ['ct1'] } });
      await layout(service, ['ct2'], ['ct1']);

      const opening = service.open('left', 'seg1', { share: 'compatible' });
      await flush();

      // The pane shows the series that the SEG references.
      expect(service.getAssignment('left')).toEqual({
        viewportId: 'left',
        opened: 'seg1',
        source: 'ct1',
        display: { collections: { default: 'edit', seg1: 'view' }, editing: false },
      });
      // A pane on the same series shows it too, and keeps its editing.
      expect(service.getAssignment('right').display).toEqual({
        collections: { default: 'edit', seg1: 'view' },
      });
      expect(service.getPaneLoadState('left')).toMatchObject({
        status: 'loading',
        displaySetId: 'seg1',
      });
      // Both panes depend on the single decode, so both show its progress.
      expect(service.getPaneLoadState('right')).toMatchObject({
        status: 'loading',
        displaySetId: 'seg1',
      });
      expect(signals.get('seg1').aborted).toBe(false);

      loads.get('seg1').resolve();
      await expect(opening).resolves.toMatchObject({ status: 'opened' });
      expect(service.getPaneLoadState('left')).toBeUndefined();
    });

    it('releases only the pane that hides a pending review, then stops the unused load', async () => {
      const { service, signals, displaySetService } = setup({ references: { seg1: ['ct1'] } });
      await layout(service);
      const opening = service.open('left', 'seg1', { share: 'compatible' });
      await flush();
      service.setCollectionAccess('left', 'seg1', 'hide');
      await expect(opening).resolves.toMatchObject({ status: 'aborted' });
      expect(service.getAssignment('left').opened).toBeUndefined();
      expect(service.getAssignment('left').display.editing).toBeUndefined();
      expect(service.getPaneLoadState('left')).toBeUndefined();
      expect(signals.get('seg1').aborted).toBe(false);
      service.setCollectionAccess('right', 'seg1', 'hide');
      expect(signals.get('seg1').aborted).toBe(true);
      service.setCollectionAccess('right', 'seg1', 'view');
      await flush();
      expect(displaySetService.load).toHaveBeenCalledTimes(2);
      service.onModeExit();
    });

    it('loads again after the native collection has been unloaded', async () => {
      const { service, displaySets, loads, displaySetService } = setup({
        references: { seg1: ['ct1'] },
      });
      await layout(service);
      const first = service.open('left', 'seg1');
      await flush();
      loads.get('seg1').resolve();
      await first;
      displaySets.get('seg1').isLoaded = false;
      const next = service.open('left', 'seg1');
      await flush();
      expect(displaySetService.load).toHaveBeenCalledTimes(2);
      loads.get('seg1').resolve();
      await expect(next).resolves.toMatchObject({ status: 'opened' });
    });

    it('follows a unique image reference before other reconstructions of the same frame', async () => {
      const { service, displaySets, loads } = setup({ references: { seg1: ['ct1'] } });
      // Another series in the frame of the SEG that reconstructs.
      displaySets.set('ct3', {
        displaySetInstanceUID: 'ct3',
        Modality: 'CT',
        SOPClassHandlerId: 'image',
        FrameOfReferenceUID: 'for1',
        isReconstructable: true,
      });
      await layout(service, ['ct3'], ['ct2']);
      const opening = service.open('left', 'seg1');
      await flush();
      expect(service.getAssignment('left').source).toBe('ct1');
      // ct2 is in another frame of reference.
      expect(service.getAssignment('right').display).toBeUndefined();
      loads.get('seg1').resolve();
      await opening;
    });

    it('keeps a compatible background when adding an overlay explicitly', async () => {
      const { service, loads } = setup({ references: { seg1: ['ct1'] } });
      await layout(service, ['pt1'], ['ct1']);
      const opening = service.open('left', 'seg1', { source: 'pt1', view: {}, add: true });
      await flush();
      expect(service.getAssignment('left').source).toBe('pt1');
      loads.get('seg1').resolve();
      await opening;
      expect(service.getAssignment('right').display).toBeUndefined();
    });

    it.each(['pane', 'compatible'] as const)(
      'shows an opened collection in a pane made later only when it is shared (%s)',
      async share => {
        const { service, loads } = setup({ references: { seg1: ['ct1'] } });
        await layout(service, ['ct1'], ['ct2']);
        const opening = service.open('left', 'seg1', { share });
        await flush();
        loads.get('seg1').resolve();
        await opening;

        // An assignment that a pane gets later, and a pane that a layout makes.
        await service.open('right', 'ct1');
        const expected =
          share === 'pane' ? undefined : { collections: { default: 'edit', seg1: 'view' } };
        expect(service.getAssignment('right').display).toEqual(expected);
        await service.setLayout({
          numRows: 1,
          numCols: 1,
          findOrCreateViewport: () => ({
            viewportOptions: { viewportId: 'later' },
            displaySetInstanceUIDs: ['ct1'],
          }),
        });
        expect(service.getAssignment('later').display).toEqual(expected);
      }
    );

    it('opens a collection for editing in its pane alone', async () => {
      const { service, loads } = setup({ references: { seg1: ['ct1'] } });
      await layout(service);
      const opening = service.open('left', 'seg1', {
        access: 'edit',
        editing: true,
      });
      await flush();
      expect(service.getAssignment('left').display).toEqual({
        collections: { default: 'edit', seg1: 'edit' },
        editing: true,
      });
      expect(service.getAssignment('right').display).toBeUndefined();
      expect(service.getCollectionShares()).toEqual([]);
      loads.get('seg1').resolve();
      await opening;
    });

    it('does not choose among several referenced series', async () => {
      const { service, loads } = setup({ references: { seg1: ['ct1', 'ct2'] } });
      service.servicesManager.services.displaySetService.getDisplaySetByUID(
        'ct2'
      ).FrameOfReferenceUID = 'for1';
      // A pane on a third series in no frame of the SEG.
      await layout(service, ['pt1'], ['pt1']);
      const displaySet =
        service.servicesManager.services.displaySetService.getDisplaySetByUID('pt1');
      displaySet.FrameOfReferenceUID = 'for9';

      const result = await service.open('left', 'seg1');
      expect(result).toEqual({ status: 'ambiguous', candidates: ['ct1', 'ct2'] });
      expect(service.getPaneLoadState('left')).toMatchObject({
        status: 'ambiguous',
        displaySetId: 'seg1',
        candidates: ['ct1', 'ct2'],
      });
      expect(service.getAssignment('left').source).toBe('pt1');

      const choosing = service.chooseSource('left', 'ct2');
      await flush();
      expect(service.getAssignment('left')).toMatchObject({ source: 'ct2', opened: 'seg1' });
      loads.get('seg1').resolve();
      await expect(choosing).resolves.toMatchObject({ status: 'opened' });
      expect(service.getPaneLoadState('left')).toBeUndefined();
    });

    it('rejects a SEG whose series is not in the study', async () => {
      const { service } = setup({ references: { seg1: [] } });
      await layout(service, ['ct2'], ['ct2']);
      await expect(service.open('left', 'seg1')).resolves.toMatchObject({
        status: 'rejected',
        code: 'NO_SOURCE',
      });
    });

    it('opens a parametric map as a layer that mounts once it loaded', async () => {
      const { service, loads, progress } = setup({ references: { pmap1: ['ct1'] } });
      await layout(service);
      const opening = service.open('left', 'pmap1');
      await flush();

      expect(service.getAssignment('left')).toEqual({
        viewportId: 'left',
        opened: 'pmap1',
        source: 'ct1',
        layers: [{ displaySetId: 'pmap1' }],
      });
      expect(service.getViewportState('left').displaySetInstanceUIDs).toEqual(['ct1']);

      progress.get('pmap1')(0.25);
      expect(service.getPaneLoadState('left')).toEqual({
        viewportId: 'left',
        displaySetId: 'pmap1',
        status: 'loading',
        progress: 0.25,
      });
      // The display set service reports what it loaded of the total.
      progress.get('pmap1')({ loaded: 3, total: 4 });
      expect(service.getPaneLoadState('left').progress).toBe(0.75);

      loads.get('pmap1').resolve();
      await expect(opening).resolves.toMatchObject({ status: 'opened' });
      expect(service.getViewportState('left').displaySetInstanceUIDs).toEqual(['ct1', 'pmap1']);
      expect(service.getPaneLoadState('left')).toBeUndefined();
    });

    it('shows a text SR in its own viewport and a measurement SR on its series', async () => {
      const { service, loads } = setup({ references: { srMeasurements: ['ct2'] } });
      await layout(service);
      await expect(service.open('left', 'srText')).resolves.toMatchObject({ status: 'opened' });
      expect(service.getAssignment('left')).toEqual({ viewportId: 'left', source: 'srText' });

      const opening = service.open('right', 'srMeasurements');
      await flush();
      expect(service.getAssignment('right')).toMatchObject({
        source: 'ct2',
        opened: 'srMeasurements',
        display: { collections: { default: 'edit', srMeasurements: 'view' }, editing: false },
      });
      loads.get('srMeasurements').resolve();
      await opening;
    });

    it('stops the load that no pane waits for any more', async () => {
      const { service, signals } = setup({ references: { pmap1: ['ct1'] } });
      await layout(service);
      const opening = service.open('left', 'pmap1');
      await flush();
      expect(signals.get('pmap1').aborted).toBe(false);

      await service.open('left', 'ct2');
      expect(signals.get('pmap1').aborted).toBe(true);
      await expect(opening).resolves.toEqual({ status: 'aborted' });
      expect(service.getPaneLoadState('left')).toBeUndefined();
    });

    it('reports a failed load in the pane, and loads again on retry', async () => {
      const { service, loads } = setup({ references: { seg1: ['ct1'] } });
      await layout(service);
      const opening = service.open('left', 'seg1');
      await flush();
      loads.get('seg1').reject(new Error('network down'));
      await expect(opening).resolves.toMatchObject({ status: 'failed' });
      expect(service.getPaneLoadState('left')).toEqual({
        viewportId: 'left',
        displaySetId: 'seg1',
        status: 'failed',
        error: { message: 'network down' },
      });

      const retrying = service.retry('left');
      await flush();
      expect(service.getPaneLoadState('left')).toMatchObject({ status: 'loading' });
      loads.get('seg1').resolve();
      await expect(retrying).resolves.toMatchObject({ status: 'opened' });
      expect(service.getPaneLoadState('left')).toBeUndefined();
    });

    it('dismisses a failed load: the pane keeps its source', async () => {
      const { service, loads } = setup({ references: { pmap1: ['ct1'] } });
      await layout(service);
      const opening = service.open('left', 'pmap1');
      await flush();
      loads.get('pmap1').reject(new Error('bad map'));
      await opening;

      service.cancel('left');
      expect(service.getAssignment('left')).toEqual({ viewportId: 'left', source: 'ct1' });
      expect(service.getPaneLoadState('left')).toBeUndefined();
    });
  });

  describe('setAssignments and sharing', () => {
    it('sets panes, with the orientation of the view as the orientation of the pane', async () => {
      const { service } = setup();
      await layout(service);
      await service.setAssignments([
        {
          viewportId: 'left',
          opened: 'seg1',
          source: 'ct1',
          view: { orientation: 'axial' },
          display: { collections: { seg1: 'view' }, editing: false },
        },
        {
          viewportId: 'right',
          source: 'ct1',
          view: { orientation: 'sagittal' },
          display: {
            collections: { seg1: 'view', working: 'edit' },
            drawTo: 'working',
            activeSegmentationId: 'working-seg',
          },
        },
      ]);
      expect(service.getViewportState('left').viewportOptions.orientation).toBe('axial');
      expect(service.getAssignment('right')).toEqual({
        viewportId: 'right',
        source: 'ct1',
        view: { orientation: 'sagittal' },
        display: {
          collections: { default: 'edit', seg1: 'view', working: 'edit' },
          drawTo: 'working',
          activeSegmentationId: 'working-seg',
        },
      });
    });

    it('mounts the source once when an entry of it sets its appearance', async () => {
      const { service } = setup();
      await layout(service);
      const appearance = { voiRange: { lower: -160, upper: 240 } };
      await service.setAssignments([
        {
          viewportId: 'left',
          source: 'ct1',
          layers: [{ displaySetId: 'ct1', appearance }, { displaySetId: 'pt1' }],
        },
      ]);
      expect(service.getViewportState('left').displaySetInstanceUIDs).toEqual(['ct1', 'pt1']);
      expect(service.getAssignment('left').layers).toEqual([
        { displaySetId: 'ct1', appearance },
        { displaySetId: 'pt1' },
      ]);
    });

    it('throws for a pane that is not in the grid', async () => {
      const { service } = setup();
      await layout(service);
      await expect(service.setAssignments([{ viewportId: 'nope', source: 'ct1' }])).rejects.toThrow(
        /nope/
      );
    });

    it('shares loaded SR findings by the frames of their source series without changing review', async () => {
      const { service } = setup({ references: { srMeasurements: ['ct1'] } });
      await layout(service, ['ct1'], ['pt1']);
      expect(service.isEligible('srMeasurements', 'pt1', ['ct1'])).toBe(false);
      service.shareCollection({
        collectionId: 'copy',
        displaySetId: 'srMeasurements',
        sourceDisplaySetIds: ['ct1'],
        access: 'edit',
      });
      expect(service.isCollectionShared('copy')).toBe(true);
      expect(service.getAssignment('left').display.collections.copy).toBe('edit');
      expect(service.getAssignment('right').display.collections.copy).toBe('edit');
      expect(service.getAssignment('right').display.drawTo).toBeUndefined();
      await service.setAssignments([{ viewportId: 'right', source: 'ct2' }]);
      expect(service.getAssignment('right').display?.collections?.copy).toBeUndefined();
      await service.setAssignments([{ viewportId: 'right', source: 'pt1' }]);
      expect(service.getAssignment('right').display.collections.copy).toBe('edit');
      service.unshareCollection('copy');
      expect(service.isCollectionShared('copy')).toBe(false);
      expect(service.getAssignment('right').display?.collections?.copy).toBeUndefined();
    });

    it.each(['localizer', 'different archive', 'custom rule'])(
      'keeps shared SR findings out of an ineligible pane (%s)',
      async reason => {
        const { service, displaySets } = setup({
          customizations: {
            'viewportGrid.isEligible': ({ sourceDisplaySet }) =>
              reason === 'custom rule' && sourceDisplaySet.Modality === 'PT' ? false : undefined,
          },
        });
        if (reason === 'localizer') {
          displaySets.get('pt1').isReconstructable = false;
        }
        if (reason === 'different archive') {
          displaySets.get('ct1').dataSourceName = 'a';
          displaySets.get('pt1').dataSourceName = 'b';
        }
        await layout(service, ['ct1'], ['pt1']);
        service.shareCollection({
          collectionId: 'srMeasurements',
          displaySetId: 'srMeasurements',
          sourceDisplaySetIds: ['ct1'],
        });
        expect(service.getAssignment('left').display.collections.srMeasurements).toBe('view');
        expect(service.getAssignment('right').display?.collections?.srMeasurements).toBeUndefined();
      }
    );

    it('takes back a share from the panes, and not the entries of a caller', async () => {
      const { service } = setup();
      await layout(service);
      service.shareCollection({
        collectionId: 'seg1',
        displaySetId: 'seg1',
        sourceDisplaySetIds: ['ct1'],
      });
      expect(service.getAssignment('left').display).toEqual({
        collections: { default: 'edit', seg1: 'view' },
      });

      // A caller passes back what it read: the shared entries stay the grid's.
      await service.setAssignments([
        { ...service.getAssignment('left'), view: { orientation: 'axial' } },
      ]);
      service.setCollectionAccess('right', 'seg1', 'hide');
      expect(service.getAssignment('right').display).toEqual({
        collections: { default: 'edit', seg1: 'hide' },
      });
      expect(
        ViewportGridService.getCornerstoneDisplay(service.getAssignment('right').display)
      ).toEqual({
        collections: { default: 'edit' },
      });

      service.unshareCollection('seg1');
      expect(service.getAssignment('left').display).toBeUndefined();
      expect(service.getAssignment('right').display).toEqual({
        collections: { default: 'edit', seg1: 'hide' },
      });
    });

    it('updates display policy without cancelling a pending open', async () => {
      const { service, signals, loads } = setup({ references: { seg1: ['ct1'] } });
      await layout(service);
      const opening = service.open('left', 'seg1');
      await flush();
      service.setDisplays([
        {
          viewportId: 'left',
          display: {
            ...service.getAssignment('left').display,
            scope: { annotation: { dimensionGroup: 'same' } },
          },
        },
      ]);
      expect(signals.get('seg1').aborted).toBe(false);
      loads.get('seg1').resolve();
      await expect(opening).resolves.toMatchObject({ status: 'opened' });
      expect(service.getAssignment('left').display.scope).toEqual({
        annotation: { dimensionGroup: 'same' },
      });
    });

    it('keeps sync membership in the layout and does not interrupt an open', async () => {
      const { service, loads, signals } = setup({ references: { seg1: ['ct1'] } });
      await layout(service);
      const opening = service.open('left', 'seg1');
      await flush();
      const syncGroups = [{ type: 'imageSlice', id: 'compare' }];
      service.setSyncGroups([{ viewportId: 'left', syncGroups }]);
      expect(signals.get('seg1').aborted).toBe(false);
      expect(service.getAssignment('left').opened).toBe('seg1');
      loads.get('seg1').resolve();
      await expect(opening).resolves.toMatchObject({ status: 'opened' });
      const stored = service.getState();
      service.setSyncGroups([{ viewportId: 'left', syncGroups: [] }]);
      service.restoreLayout(stored);
      expect(service.getState().viewports.get('left').viewportOptions.syncGroups).toEqual(
        syncGroups
      );
    });

    it('keeps synchronization when a manual layout replaces its first series', async () => {
      const { service } = setup();
      await service.setLayout({
        numRows: 1,
        numCols: 2,
        isHangingProtocolLayout: false,
        findOrCreateViewport: position => ({
          viewportOptions: { viewportId: position === 0 ? 'left' : 'right' },
          displaySetInstanceUIDs: ['ct1'],
        }),
      });
      const syncGroups = [{ type: 'imageSlice', id: 'compare' }];
      service.setSyncGroups([{ viewportId: 'left', syncGroups }]);
      await service.open('left', 'ct2');
      const pane = service.getState().viewports.get('left');
      expect(pane.assignment.source).toBe('ct2');
      expect(pane.viewportOptions.syncGroups).toEqual(syncGroups);
    });

    it('gives a stored layout the sharing of now', async () => {
      const { service } = setup();
      await layout(service);
      const stored = service.getState();
      service.shareCollection({
        collectionId: 'seg1',
        displaySetId: 'seg1',
        sourceDisplaySetIds: ['ct1'],
      });
      await layout(service, ['ct2'], ['ct2']);

      service.restoreLayout(stored);
      expect(service.getAssignment('left').display).toEqual({
        collections: { default: 'edit', seg1: 'view' },
      });
    });

    it('does not use explicit references to bypass a conflicting data source or spatial frame', async () => {
      const { service, displaySets, displaySetService } = setup({
        references: { seg1: ['ct1', 'ct2'] },
      });
      displaySets.get('seg1').dataSourceName = 'archive';
      displaySets.get('ct1').dataSourceName = 'local';
      await layout(service);
      expect(await service.open('left', 'seg1')).toMatchObject({
        status: 'rejected',
        code: 'NO_SOURCE',
      });
      expect(await service.open('right', 'seg1', { source: 'ct2' })).toMatchObject({
        status: 'rejected',
        code: 'NOT_ELIGIBLE',
      });
      expect(displaySetService.load).not.toHaveBeenCalled();
    });

    it('uses the eligibility of the customization', async () => {
      const isEligible = jest.fn(({ sourceDisplaySet }) =>
        sourceDisplaySet.displaySetInstanceUID === 'ct2' ? true : undefined
      );
      const { service } = setup({ customizations: { 'viewportGrid.isEligible': isEligible } });
      expect(service.isEligible('seg1', 'ct2')).toBe(true);
      expect(service.isEligible('seg1', 'ct1')).toBe(true);
      expect(service.isEligible('seg1', 'pt1')).toBe(true);
      expect(service.isEligible('pmap1', 'ct2')).toBe(true);
      expect(isEligible).toHaveBeenCalled();
    });

    it('takes the role of a handler name from the customization', () => {
      const { service } = setup({
        customizations: { 'viewportGrid.openRoles': { parametricMap: 'source' } },
      });
      expect(service.getOpenRole('pmap1')).toBe('source');
      expect(service.getOpenRole('seg1')).toBe('collection');
      expect(service.getOpenRole('srText')).toBe('source');
      expect(service.getOpenRole('srMeasurements')).toBe('collection');
      expect(service.getOpenRole('ct1')).toBe('source');
    });
  });

  it('computes the presentation ids of a pane that changes', async () => {
    const { service } = setup();
    const provider = jest.fn(() => 'presentation');
    service.addPresentationIdProvider('positionPresentationId', provider);
    await layout(service);
    expect(service.getViewportState('left').viewportOptions.presentationIds).toEqual({
      positionPresentationId: 'presentation',
    });
    provider.mockClear();
    await service.open('left', 'ct2');
    expect(provider).toHaveBeenCalledWith(
      'positionPresentationId',
      expect.objectContaining({ isUpdatingSameViewport: false })
    );
  });

  it('resets to one empty pane, without shares, at mode exit', async () => {
    const { service } = setup();
    await layout(service);
    service.shareCollection({
      collectionId: 'seg1',
      displaySetId: 'seg1',
      sourceDisplaySetIds: ['ct1'],
    });
    service.onModeExit();
    expect(Array.from(service.getState().viewports.keys())).toEqual(['default']);
    expect(service.getCollectionShares()).toEqual([]);
  });
});

describe('ViewportGridService pane lifetime', () => {
  it('keeps a series choice when one-up hides a pending pane and reopens it on layout restore', async () => {
    const { service, loads, displaySetService } = setup({
      references: { srMeasurements: ['ct1', 'ct2'] },
    });
    layout(service, ['ct1'], ['srMeasurements']);
    await flush();
    const choice = { status: 'ambiguous', candidates: ['ct1', 'ct2'] };
    expect(service.getPaneLoadState('right')).toMatchObject(choice);
    service.toggleOneUp();
    expect(service.getViewportState('right')).toBeUndefined();
    expect(service.getPaneLoadState('right')).toBeUndefined();
    service.toggleOneUp();
    expect(service.getPaneLoadState('right')).toMatchObject(choice);
    expect(displaySetService.resolveReferences).toHaveBeenCalledTimes(1);
    const saved = service.getLayoutState();
    layout(service, ['ct2'], []);
    service.restoreLayout(saved);
    await flush();
    expect(service.getPaneLoadState('right')).toMatchObject(choice);
    const opened = service.chooseSource('right', 'ct2');
    await flush();
    loads.get('srMeasurements').resolve();
    await expect(opened).resolves.toMatchObject({ status: 'opened' });
    expect(service.getAssignment('right')).toMatchObject({
      source: 'ct2',
      opened: 'srMeasurements',
    });
  });

  it('uses a navigation target only on the initial mount, including across one-up', async () => {
    const { service } = setup();
    layout(service, ['ct1'], ['ct2']);
    const view = {
      initialViewReference: { referencedImageId: 'image:3' },
      orientation: 'axial' as const,
    };
    await service.setAssignments([{ viewportId: 'right', source: 'ct2', view }]);
    service.toggleOneUp();
    service.toggleOneUp();
    expect(service.getAssignment('right').view).toMatchObject(view);
    service.markViewportReady('right', service.getAssignment('right'));
    const ready = service.getLayoutState();
    service.toggleOneUp();
    service.toggleOneUp();
    expect(service.getAssignment('right').view).toEqual({ orientation: 'axial' });
    expect(ready.viewports.get('right').assignment.view).toMatchObject(view);
  });

  it('can finish resolving and loading a hidden protocol pane without losing the first finding', async () => {
    const { service, displaySetService, loads, displaySets, signals } = setup();
    const resolution = deferred<string[]>();
    displaySetService.resolveReferences.mockImplementationOnce(() => resolution.promise);
    displaySets.get('seg1').getInitialView = () => ({ initialImageIdIndex: 7 });
    const ready = jest.fn();
    layout(service, ['ct2'], ['seg1'], ready);
    service.toggleOneUp();
    service.markViewportReady('left', service.getAssignment('left'));
    expect(service.getGridViewportsReady()).toBe(true);
    resolution.resolve(['ct1']);
    await flush();
    expect(service.getLayoutState().viewports.get('right').assignment?.source).toBe('ct1');
    expect(signals.get('seg1')?.aborted).toBe(false);
    loads.get('seg1').resolve();
    await flush();
    const restored = jest.fn();
    service.toggleOneUp(restored);
    expect(service.getAssignment('right')).toMatchObject({
      source: 'ct1',
      opened: 'seg1',
      view: { initialImageIdIndex: 7 },
    });
    expect(displaySetService.load).toHaveBeenCalledTimes(1);
    service.markViewportReady('right', service.getAssignment('right'));
    service.markViewportReady('left', service.getAssignment('left'));
    expect(ready).toHaveBeenCalledTimes(1);
    expect(restored).toHaveBeenCalledTimes(1);
  });

  it('keeps a loading hidden PMAP alive, then mounts its layer at the saved opacity', async () => {
    const { service, displaySetService, loads, signals } = setup();
    layout(service, ['ct2'], ['ct1']);
    const appearance = { opacity: 0.3 };
    const opened = service.open('right', 'pmap1', { appearance });
    await flush();
    service.toggleOneUp();
    expect(signals.get('pmap1').aborted).toBe(false);
    loads.get('pmap1').resolve();
    await expect(opened).resolves.toMatchObject({
      status: 'opened',
      assignments: [{ source: 'ct1' }],
    });
    service.toggleOneUp();
    expect(service.getViewportState('right').displaySetInstanceUIDs).toEqual(['ct1', 'pmap1']);
    expect(service.getAssignment('right').layers).toEqual([{ displaySetId: 'pmap1', appearance }]);
    expect(displaySetService.load).toHaveBeenCalledTimes(1);
  });

  it('runs the readiness callback once on dismissal of a failed layer without another image event', async () => {
    const { service, loads } = setup();
    const ready = jest.fn();
    const published = jest.fn();
    service.subscribe(service.EVENTS.VIEWPORTS_READY, published);
    layout(service, ['ct1', 'pmap1'], [], ready);
    await flush();
    service.markViewportReady('left', service.getAssignment('left'));
    loads.get('pmap1').reject(new Error('decode failed'));
    await flush();
    expect(ready).not.toHaveBeenCalled();
    service.cancel('left');
    expect(service.getGridViewportsReady()).toBe(true);
    expect(ready).toHaveBeenCalledTimes(1);
    service.markViewportReady('left', service.getAssignment('left'));
    expect(published).toHaveBeenCalledTimes(1);
  });

  it('a dismissed unresolved pane stays empty on restore and does not keep the other pane waiting', async () => {
    const { service } = setup();
    const ready = jest.fn();
    layout(service, ['ct1'], ['srMeasurements'], ready);
    await flush();
    service.markViewportReady('left', service.getAssignment('left'));
    expect(ready).not.toHaveBeenCalled();
    expect(service.getPaneLoadState('right')?.status).toBe('failed');
    service.cancel('right');
    expect(ready).toHaveBeenCalledTimes(1);
    service.restoreLayout(service.getLayoutState());
    await flush();
    expect(service.getPaneLoadState('right')).toBeUndefined();
    expect(service.getAssignment('right')).toBeUndefined();
  });

  it('a rejected source drop leaves the earlier series choice available', async () => {
    const { service, hangingProtocolService } = setup({
      references: { srMeasurements: ['ct1', 'ct2'] },
    });
    layout(service, ['ct1'], ['srMeasurements']);
    await flush();
    hangingProtocolService.getViewportsRequireUpdate.mockImplementationOnce(() => {
      throw new Error('mismatch');
    });
    await expect(service.open('right', 'pt1')).resolves.toMatchObject({
      status: 'rejected',
      code: 'MISMATCH',
    });
    expect(service.getPaneLoadState('right')).toMatchObject({ status: 'ambiguous' });
  });
});

describe('ViewportGridService catalog removals', () => {
  it.each(['replace', 'remove and re-add'])(
    'does not display a new owner of the same ID in a mounted or saved pane on %s',
    reason => {
      const { service } = setup();
      const catalog = new DisplaySetService();
      service.servicesManager.services.displaySetService = catalog;
      service.onModeEnter();
      const ct = {
        displaySetInstanceUID: 'ct1',
        StudyInstanceUID: 'first',
        instances: [],
        imageId: 'image:first',
      };
      const other = {
        displaySetInstanceUID: 'other',
        StudyInstanceUID: 'first',
        instances: [],
        imageId: 'image:other',
      };
      const next = { ...ct, StudyInstanceUID: 'next', imageId: 'image:next' };
      try {
        catalog.addDisplaySets(ct, other);
        layout(service, ['ct1'], ['other']);
        const saved = service.captureLayout();
        catalog.addDisplaySets(ct);
        expect(service.getAssignment('left')?.source).toBe('ct1');
        if (reason !== 'replace') {
          catalog.deleteDisplaySet('ct1');
        }
        catalog.addDisplaySets(next);
        expect(service.getAssignment('left')).toBeUndefined();
        expect(service.getAssignment('right')?.source).toBe('other');
        // A new assignment explicitly picks the new series. A cached layout
        // from the previous study must not inherit that choice.
        layout(service, ['ct1'], ['other']);
        expect(service.getAssignment('left')?.source).toBe('ct1');
        const fresh = service.captureLayout();
        service.restoreLayout(saved);
        expect(service.getAssignment('left')).toBeUndefined();
        expect(service.getAssignment('right')?.source).toBe('other');
        service.restoreLayout(fresh);
        expect(service.getAssignment('left')?.source).toBe('ct1');
      } finally {
        service.onModeExit();
        catalog.onModeExit();
      }
    }
  );

  it('does not bring a removed layer into an old hidden cell when a new layer uses its id', () => {
    const { service, displaySets, remove } = setup();
    const map = displaySets.get('pmap1');
    map.isLoaded = true;
    layout(service, ['ct1'], ['ct1', 'pmap1']);
    service.resizeLayout({ numRows: 1, numCols: 1 });
    remove('pmap1');
    displaySets.set('pmap1', { ...map, SeriesInstanceUID: 'replacement' });
    service.resizeLayout({ numRows: 1, numCols: 2 });
    expect(service.getViewportState('right').displaySetInstanceUIDs).toEqual(['ct1']);
  });

  it('clears mounted and hidden layers and never restores a deleted layer from a previous layout', async () => {
    const { service, displaySets, remove } = setup();
    displaySets.get('pmap1').isLoaded = true;
    layout(service, ['ct1', 'pmap1'], ['ct1', 'pmap1']);
    const saved = service.getLayoutState();
    service.toggleOneUp();
    remove('pmap1');
    expect(service.getViewportState('left').displaySetInstanceUIDs).toEqual(['ct1']);
    expect(service.getLayoutState().viewports.get('right').assignment?.layers).toBeUndefined();
    service.toggleOneUp();
    expect(service.getAssignment('right')).toEqual({ viewportId: 'right', source: 'ct1' });
    service.restoreLayout(saved);
    expect(service.getAssignment('left').layers).toBeUndefined();
    expect(service.getViewportState('right').displaySetInstanceUIDs).toEqual(['ct1']);
  });

  it('drops the entire source assignment, not just the first id, on source removal', () => {
    const { service, remove } = setup();
    layout(service, ['ct1', 'pt1'], ['ct2']);
    service.toggleOneUp();
    remove('ct1');
    expect(service.getAssignment('left')).toBeUndefined();
    expect(service.getViewportState('left').displaySetInstanceUIDs).toEqual([]);
    service.toggleOneUp();
    expect(service.getAssignment('left')).toBeUndefined();
    expect(service.getAssignment('right').source).toBe('ct2');
  });

  it.each([
    ['seg1', 'activeSegmentationId'],
    ['srMeasurements', 'drawTo'],
  ])(
    'keeps the editor of %s if its original leaves, without sharing the edit with a replacement',
    async (original, target) => {
      const { service, displaySets, remove } = setup({ references: { [original]: ['ct1'] } });
      const row = displaySets.get(original);
      row.isLoaded = true;
      layout(service);
      expect((await service.open('left', original)).status).toBe('opened');
      service.shareCollection({
        collectionId: 'revision',
        replaces: original,
        displaySetId: original,
        sourceDisplaySetIds: ['ct1'],
        access: 'edit',
      });
      service.setDisplays([
        {
          viewportId: 'left',
          display: {
            editing: true,
            [target]: 'revision',
            collections: { [original]: 'hide', revision: 'edit' },
          },
        },
      ]);
      const snapshot = service.captureLayout();
      const checkEditor = () => {
        const pane = service.getAssignment('left');
        expect(pane.opened).toBeUndefined();
        expect(pane.display).toMatchObject({
          editing: true,
          [target]: 'revision',
          collections: { revision: 'edit' },
        });
        expect(pane.display.collections[original]).toBeUndefined();
        expect(service.getAssignment('right').display?.collections?.revision).toBeUndefined();
        expect(service.getCollectionShares()).toEqual([]);
      };

      remove(original);
      checkEditor();
      displaySets.set(original, { ...row, SOPInstanceUID: 'other-instance' });
      service.restoreLayout(snapshot);
      checkEditor();
      // A pane-only review must not install a fresh share for this ID.
      expect((await service.open('left', original, { share: 'pane' })).status).toBe('opened');
      const review = service.getAssignment('left').display;
      expect(review.collections[original]).toBe('view');
      expect(review.collections.revision).toBeUndefined();
      expect(review[target]).toBeUndefined();
      expect(review.editing).toBe(false);

      service.restoreLayout(snapshot);
      service.forgetCollection('revision', original);
      expect(service.getAssignment('left').display?.collections?.[original]).toBeUndefined();
      expect(service.getAssignment('left').display?.[target]).toBeUndefined();
      expect(service.getAssignment('left').display?.editing).toBeUndefined();
    }
  );

  it('removes shares and explicit display references, preserving unrelated collections', async () => {
    const { service, displaySets, remove } = setup();
    displaySets.get('seg1').isLoaded = true;
    layout(service);
    await service.open('left', 'seg1');
    service.shareCollection({
      collectionId: 'alias',
      displaySetId: 'seg1',
      sourceDisplaySetIds: ['ct1'],
    });
    service.setDisplays([
      {
        viewportId: 'left',
        display: {
          collections: { seg1: 'view', alias: 'view', personal: 'edit' },
          drawTo: 'alias',
          activeSegmentationId: 'seg1',
          editing: false,
          scope: { default: { subject: 'same' } },
        },
      },
    ]);
    remove('seg1');
    expect(service.getAssignment('left').opened).toBeUndefined();
    expect(service.getAssignment('left').display).toEqual({
      collections: { personal: 'edit', default: 'edit' },
      scope: { default: { subject: 'same' } },
    });
    expect(service.getAssignment('right').display).toBeUndefined();
    expect(service.getCollectionShares()).toEqual([]);
  });

  it('aborts a loading map instead of letting it remount after removal', async () => {
    const { service, remove, signals, loads } = setup();
    layout(service);
    const opening = service.open('left', 'pmap1');
    await flush();
    remove('pmap1');
    expect(signals.get('pmap1').aborted).toBe(true);
    await expect(opening).resolves.toEqual({ status: 'aborted' });
    loads.get('pmap1').reject(new Error('already deleted'));
    await flush();
    expect(service.getAssignment('left')).toEqual({ viewportId: 'left', source: 'ct1' });
    expect(service.getPaneLoadState('left')).toBeUndefined();
  });

  it('removes an unresolved finding and detaches the listener on exit', async () => {
    const { service, remove, unsubscribe, displaySetService, loads } = setup();
    const pending = deferred<string[]>();
    displaySetService.resolveReferences.mockImplementationOnce(() => pending.promise);
    const ready = jest.fn();
    layout(service, ['ct1'], ['seg1'], ready);
    service.markViewportReady('left', service.getAssignment('left'));
    remove('seg1');
    pending.resolve(['ct1']);
    await flush();
    expect(loads.size).toBe(0);
    expect(service.getPaneLoadState('right')).toBeUndefined();
    expect(ready).toHaveBeenCalledTimes(1);
    service.onModeExit();
    expect(unsubscribe).toHaveBeenCalledTimes(2);
  });
});

it('returns a report editor to review when a discarded collection had the pen', async () => {
  const { service, displaySets } = setup();
  displaySets.get('srMeasurements').isLoaded = true;
  layout(service);
  await service.setAssignments([
    {
      viewportId: 'left',
      source: 'ct1',
      opened: 'srMeasurements',
      display: {
        editing: true,
        drawTo: 'srCopy',
        collections: { srMeasurements: 'hide', srCopy: 'edit' },
      },
    },
  ]);
  const previous = service.getLayoutState();
  service.forgetCollection('srCopy', 'srMeasurements');
  const review = { collections: { default: 'edit', srMeasurements: 'view' }, editing: false };
  expect(service.getAssignment('left').display).toEqual(review);
  service.restoreLayout(previous);
  expect(service.getAssignment('left').display).toEqual(review);
});

describe('navigating between image series of a report copy', () => {
  async function editor() {
    const { service, displaySets } = setup({ references: { srMeasurements: ['ct1', 'ct2'] } });
    displaySets.get('srMeasurements').isLoaded = true;
    layout(service);
    await service.open('left', 'srMeasurements', { source: 'ct1' });
    service.shareCollection({
      collectionId: 'revision',
      replaces: 'srMeasurements',
      displaySetId: 'srMeasurements',
      sourceDisplaySetIds: ['ct1', 'ct2'],
      access: 'edit',
    });
    service.setDisplays([
      {
        viewportId: 'left',
        display: {
          editing: true,
          drawTo: 'revision',
          collections: { srMeasurements: 'hide', revision: 'edit' },
        },
      },
    ]);
    return service;
  }

  const view = { initialViewReference: { referencedImageId: 'ct:2' } };
  it('keeps the pen in that report when moving to a referenced series', async () => {
    const service = await editor();
    await service.open('left', 'ct2', { view, collectionId: 'revision' });
    expect(service.getAssignment('left')).toMatchObject({
      source: 'ct2',
      opened: 'srMeasurements',
      view,
      display: {
        editing: true,
        drawTo: 'revision',
        collections: { srMeasurements: 'hide', revision: 'edit' },
      },
    });
    expect(service.getAssignment('right').display?.drawTo).toBeUndefined();
  });

  it('keeps the stored finding in its own review while a linked working copy is shared', async () => {
    const service = await editor();
    await service.open('right', 'srMeasurements', { source: 'ct1' });
    const review = service.getViewportState('right').reviewId;
    await service.open('right', 'ct2', { view, collectionId: 'srMeasurements' });
    expect(service.getViewportState('right').reviewId).toBe(review);
    const target = service.getAssignment('right');
    expect(target).toMatchObject({
      source: 'ct2',
      opened: 'srMeasurements',
      display: {
        editing: false,
        collections: { srMeasurements: 'view' },
      },
    });
    expect(target.display.drawTo).toBeUndefined();
    expect(target.display.collections.revision).toBeUndefined();
    expect(service.getAssignment('left').display.drawTo).toBe('revision');
  });
  it.each([
    ['ct2', 'default'],
    ['pt1', 'revision'],
  ])('does not transfer the pen to %s for a measurement in %s', async (id, collectionId) => {
    const service = await editor();
    await service.open('left', id, { view, collectionId });
    const pane = service.getAssignment('left');
    expect(pane.source).toBe(id);
    expect(pane.opened).toBeUndefined();
    expect(pane.display?.drawTo).toBeUndefined();
  });
});

describe('a working copy of stored findings', () => {
  const reportCopy = {
    replaces: 'srMeasurements',
    displaySetId: 'srMeasurements',
    // The report that the copy was saved as.
    isCopyOf: ({ displaySetInstanceUID }) => displaySetInstanceUID === 'srSaved',
  };

  function setupCopy(copy: Partial<Parameters<ViewportGridService['shareCollection']>[0]>) {
    const references = ['ct1', 'ct2'];
    const { service, displaySets } = setup({
      references: { seg1: ['ct1'], srMeasurements: references, srSaved: references },
    });
    const saved = { ...displaySets.get('srMeasurements'), displaySetInstanceUID: 'srSaved' };
    displaySets.set('srSaved', saved);
    ['seg1', 'srMeasurements', 'srSaved'].forEach(id => (displaySets.get(id).isLoaded = true));
    layout(service);
    service.shareCollection({
      collectionId: 'copy',
      displaySetId: copy.replaces,
      sourceDisplaySetIds: references,
      access: 'edit',
      ...copy,
    });
    return service;
  }

  it('keeps the edit target across navigation and layout changes until hidden', async () => {
    const service = setupCopy(reportCopy);
    await service.open('left', 'srSaved', { source: 'ct1' });
    const reviewing = service.captureLayout();
    const display = {
      collections: { srSaved: 'hide', copy: 'edit' },
      drawTo: 'copy',
      editing: true,
    } as const;
    service.setDisplays([{ viewportId: 'left', display }]);

    const view = { initialViewReference: { referencedImageId: 'ct:2' } };
    await service.open('left', 'ct2', { view, collectionId: 'copy' });
    expect(service.getAssignment('left')).toMatchObject({
      source: 'ct2',
      opened: 'srSaved',
      display,
    });

    service.restoreLayout(reviewing);
    expect(service.getAssignment('left')).toMatchObject({
      source: 'ct1',
      opened: 'srSaved',
      display,
    });

    service.setCollectionAccess('left', 'copy', 'hide');
    expect(service.getAssignment('left').opened).toBeUndefined();
    expect(service.getAssignment('left').display.drawTo).toBeUndefined();
  });

  it.each([
    ['its original', 'seg1', { replaces: 'seg1' }],
    ['a report that it was saved as', 'srSaved', reportCopy],
  ])('is not drawn beside %s that a view-only pane keeps', async (_, kept, copy) => {
    const service = setupCopy(copy);
    service.setDisplays([{ viewportId: 'right', display: { editing: false } }]);
    await service.open('right', kept, { source: 'ct1' });
    expect(service.getAssignment('right').display.collections).toEqual({
      default: 'edit',
      [kept]: 'view',
    });

    expect(service.keepReview('right')).toBe(true);
    expect(service.isCollectionShared(kept)).toBe(true);
    for (const id of ['left', 'right']) {
      expect(service.getAssignment(id).display.collections).toEqual({
        default: 'edit',
        copy: 'edit',
      });
    }
    expect(service.isLocked('right')).toBe(true);
  });
});

it('keeps reference access within the selected merged study', () => {
  const sourceDisplaySet = {
    displaySetInstanceUID: 'mr',
    StudyInstanceUID: 'study',
    dataSourceName: 'images',
    mergedDataSourceName: 'together',
  } as AppTypes.DisplaySet;
  const canShow = (group: string | undefined, study = 'study') =>
    isEligibleByMetadata({
      sourceDisplaySet,
      displaySet: {
        displaySetInstanceUID: 'map',
        StudyInstanceUID: study,
        dataSourceName: 'maps',
        mergedDataSourceName: group,
      } as AppTypes.DisplaySet,
      references: ['mr'],
    });
  expect(canShow('together')).toBe(true);
  expect(canShow('separate')).toBe(false);
  expect(canShow(undefined)).toBe(false);
  expect(canShow('together', 'another')).toBe(false);
});
