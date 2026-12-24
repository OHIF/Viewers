/**
 * The pane lifecycle of CornerstoneViewportService against a fake engine that
 * keeps Cornerstone 6's mount contract: a committed `setDisplaySets` fires
 * DISPLAY_SETS_CHANGED on the element before it resolves, a stopped one
 * resolves without it, a failed one rejects and keeps the previous scene, and
 * a commit starts the source over at its default slice in the plane of its
 * entry, with no window overrides, unless its entries say where. A commit
 * keeps the rest of the view state, the zoom, the pan, the rotation and the
 * flips, also for another source, as Cornerstone 6 keeps them; the framing is
 * a reading of that view state. An `addDisplaySet` waits until the
 * test commits it; a `removeDisplaySet` of its display set or a newer
 * `setDisplaySets` ends it without binding it.
 */
import { ViewportGridService } from '@ohif/core';
import CornerstoneViewportService from './CornerstoneViewportService';
import SyncGroupService from '../SyncGroupService';
import { toggleSynchronization } from '../../utils/toggleSynchronization';
import { usePositionPresentationStore } from '../../stores/usePositionPresentationStore';
import { useLutPresentationStore } from '../../stores/useLutPresentationStore';

type Call = {
  entries: Array<{ displaySetId: string; options: Record<string, unknown> }>;
  commit: () => void;
  stop: () => void;
  fail: (error: Error) => void;
};

type Add = {
  displaySetId: string;
  options: Record<string, unknown>;
  commit: () => void;
  fail: (error: Error) => void;
  end: () => void;
};

jest.mock('@cornerstonejs/core', () => {
  const actual = jest.requireActual('@cornerstonejs/core');
  const log: string[] = [];
  const registry = new Map<string, unknown>();

  class FakeViewport {
    id: string;
    element: HTMLDivElement;
    type: string;
    renderingEngineId: string;
    defaultOptions: { orientation?: string } = {};
    isDestroyed = false;
    calls: Call[] = [];
    adds: Add[] = [];
    mounted: Array<{ displaySetId: string; options: Record<string, unknown> }> = [];
    appearances = new Map<string, Record<string, unknown>>();
    reference: unknown = undefined;
    /** The planar view state: the plane, the scale, the anchors, the rotation, the flips. */
    viewState: Record<string, unknown> = {};
    renders = 0;

    /**
     * The framing the view state gives, with the keys it sets: the zoom is the
     * vertical scale, the pan the canvas anchor off the centre.
     */
    get framing(): Record<string, unknown> {
      const { scale, anchorCanvas, rotation, flipHorizontal, flipVertical, displayArea } = this
        .viewState as Record<string, number[] | undefined>;
      const framing = {
        zoom: scale?.[1],
        pan: anchorCanvas && [anchorCanvas[0] - 0.5, anchorCanvas[1] - 0.5],
        rotation,
        flipHorizontal,
        flipVertical,
        displayArea,
      };
      return Object.fromEntries(Object.entries(framing).filter(([, value]) => value !== undefined));
    }

    constructor(input: { viewportId: string; element: HTMLDivElement; type: string }, engineId) {
      this.id = input.viewportId;
      this.element = input.element;
      this.type = input.type;
      this.renderingEngineId = engineId;
    }

    setDisplaySets(...entries: Call['entries']): Promise<void> {
      log.push(`mount:${this.id}:${entries.map(entry => entry.displaySetId).join('+')}`);
      // A newer setDisplaySets ends the adds that wait.
      [...this.adds].forEach(add => add.end());
      return new Promise<void>((resolve, reject) => {
        this.calls.push({
          entries,
          commit: () => {
            const [source] = entries;
            this.mounted = entries.map(({ displaySetId, options }) => ({
              displaySetId,
              options: { ...options },
            }));
            // The source starts over where its entry says, else at its default
            // slice, in the plane of its entry. The rest of the view state stays.
            this.reference = source?.options?.initialViewReference ?? {
              displaySetId: source?.displaySetId,
              sliceIndex: source?.options?.initialImageIdIndex ?? 0,
            };
            this.viewState = { ...this.viewState, orientation: source?.options?.orientation };
            const group = (this.reference as { dimensionGroupNumber?: number })
              .dimensionGroupNumber;
            if (group !== undefined) {
              this.viewState.dimensionGroupNumber = group;
            }
            this.appearances = new Map();
            for (const { displaySetId, options } of entries) {
              if (options?.appearance) {
                this.appearances.set(displaySetId, { ...(options.appearance as object) });
              }
            }
            this.changed();
            resolve();
          },
          stop: () => resolve(),
          fail: error => reject(error),
        });
      });
    }

    addDisplaySet(displaySetId: string, options: Record<string, unknown>): Promise<void> {
      log.push(`add:${this.id}:${displaySetId}`);
      return new Promise<void>((resolve, reject) => {
        const settle = () => this.adds.splice(this.adds.indexOf(add), 1);
        const add: Add = {
          displaySetId,
          options,
          commit: () => {
            settle();
            const { appearance, ...mountOptions } = options ?? {};
            this.mounted.push({ displaySetId, options: mountOptions });
            if (appearance) {
              this.appearances.set(displaySetId, { ...(appearance as object) });
            }
            this.changed();
            resolve();
          },
          fail: error => {
            settle();
            reject(error);
          },
          end: () => {
            settle();
            resolve();
          },
        };
        this.adds.push(add);
      });
    }

    removeDisplaySet(displaySetId: string) {
      log.push(`remove:${this.id}:${displaySetId}`);
      // A removal ends an add of the display set that waits.
      this.adds.filter(add => add.displaySetId === displaySetId).forEach(add => add.end());
      const before = this.mounted.length;
      this.mounted = this.mounted.filter(entry => entry.displaySetId !== displaySetId);
      this.appearances.delete(displaySetId);
      if (this.mounted.length !== before) {
        this.changed();
      }
    }

    changed() {
      this.element.dispatchEvent(
        new CustomEvent(actual.Enums.Events.DISPLAY_SETS_CHANGED, {
          detail: {
            viewportId: this.id,
            sourceDisplaySetId: this.mounted[0]?.displaySetId,
            displaySets: this.mounted.map(({ displaySetId, options }) => ({
              displaySetId,
              role: options.role,
            })),
          },
        })
      );
    }

    getDisplaySets() {
      return this.mounted.map(entry => ({ ...entry }));
    }
    canRenderOrientation() {
      return true;
    }
    setOrientation(orientation) {
      log.push(`orientation:${this.id}:${orientation}`);
      this.viewState.orientation = orientation;
    }
    isReferenceViewable() {
      return true;
    }
    setViewReference(reference) {
      log.push(`reference:${this.id}`);
      this.reference = reference;
    }
    getViewReference() {
      return this.reference ?? { displaySetId: this.mounted[0]?.displaySetId, sliceIndex: 7 };
    }
    getViewFraming() {
      return this.framing;
    }
    /** A change of the view state by the keys of a framing. */
    setViewFraming(framing: Record<string, unknown>) {
      log.push(`framing:${this.id}`);
      const { zoom, pan, ...rest } = framing as { zoom?: number; pan?: number[] };
      this.viewState = {
        ...this.viewState,
        ...(zoom !== undefined && { scale: [zoom, zoom] }),
        ...(pan !== undefined && {
          anchorWorld: undefined,
          anchorCanvas: [0.5 + pan[0], 0.5 + pan[1]],
        }),
        ...rest,
      };
    }
    getViewState() {
      return this.viewState;
    }
    setViewState(patch) {
      log.push(`view:${this.id}`);
      this.viewState = { ...this.viewState, ...patch };
    }
    getDisplaySetAppearance(displaySetId) {
      return this.appearances.get(displaySetId);
    }
    setDisplaySetAppearance(displaySetId, appearance) {
      log.push(`appearance:${this.id}:${displaySetId}`);
      this.appearances.set(displaySetId, { ...this.appearances.get(displaySetId), ...appearance });
    }
    render() {
      this.renders++;
    }
    destroy() {
      // A destroy stops the calls that still load, as Cornerstone's does.
      this.isDestroyed = true;
      this.calls.forEach(call => call.stop());
      [...this.adds].forEach(add => add.end());
    }
  }

  class FakeEngine {
    static current: FakeEngine | undefined;
    id: string;
    hasBeenDestroyed = false;
    viewports = new Map<string, FakeViewport>();
    enabled: Array<{ viewportId: string; type: string }> = [];
    resize = jest.fn();

    constructor(id: string) {
      this.id = id;
      FakeEngine.current = this;
    }
    enableElement(input) {
      if (this.viewports.has(input.viewportId)) {
        this.disableElement(input.viewportId);
      }
      log.push(`enable:${input.viewportId}:${input.type}`);
      this.enabled.push({ viewportId: input.viewportId, type: input.type });
      this.viewports.set(input.viewportId, new FakeViewport(input, this.id));
    }
    disableElement(viewportId: string) {
      const viewport = this.viewports.get(viewportId);
      if (!viewport) {
        return;
      }
      log.push(`disable:${viewportId}`);
      viewport.destroy();
      this.viewports.delete(viewportId);
    }
    getViewport(viewportId: string) {
      return this.viewports.get(viewportId);
    }
    getViewports() {
      return [...this.viewports.values()];
    }
    destroy() {
      this.hasBeenDestroyed = true;
    }
  }

  return {
    ...actual,
    __esModule: true,
    RenderingEngine: FakeEngine,
    getRenderingEngine: (id: string) =>
      FakeEngine.current?.id === id && !FakeEngine.current.hasBeenDestroyed
        ? FakeEngine.current
        : undefined,
    cache: {
      ...actual.cache,
      getVolumes: () => [],
      getImageLoadObject: () => undefined,
      purgeCache: jest.fn(),
    },
    displaySetRegistry: {
      get: (id: string) => registry.get(id),
      has: (id: string) => registry.has(id),
      add: (id: string, descriptor: unknown) => registry.set(id, descriptor),
    },
    __fakes: { FakeEngine, log, registry },
  };
});

jest.mock('@cornerstonejs/tools', () => {
  const actual = jest.requireActual('@cornerstonejs/tools');
  const { log } = jest.requireMock('@cornerstonejs/core').__fakes;
  const segmentations = new Set<string>();

  const view = viewport => ({
    configure: settings => {
      log.push(`configure:${viewport.id}:${JSON.stringify(settings)}`);
      return true;
    },
    snapshot: () => ({ editing: true }),
    restore: settings => {
      log.push(`restore:${viewport.id}:${JSON.stringify(settings)}`);
      return true;
    },
    scope: {
      reset: () => log.push(`scope.reset:${viewport.id}`),
      configure: rules => log.push(`scope.configure:${viewport.id}:${JSON.stringify(rules)}`),
      exclude: target => log.push(`scope.exclude:${viewport.id}:${JSON.stringify(target)}`),
    },
  });

  return {
    ...actual,
    __esModule: true,
    context: { forViewport: view },
    segmentation: {
      ...actual.segmentation,
      get: (id: string) => (segmentations.has(id) ? { segmentationId: id } : undefined),
    },
    batch: jest.fn(callback => {
      callback();
      return { ok: true, changed: true };
    }),
    utilities: {
      ...actual.utilities,
      stackContextPrefetch: { enable: jest.fn(), disable: jest.fn() },
    },
    __fakes: { segmentations },
  };
});

const core = jest.requireMock('@cornerstonejs/core');
const tools = jest.requireMock('@cornerstonejs/tools');
const { Enums, eventTarget } = core;
const log: string[] = core.__fakes.log;

const flush = () => new Promise(resolve => setTimeout(resolve, 0));

function setup() {
  const displaySets = new Map<string, Record<string, unknown>>();
  const services = {
    toolGroupService: {
      addViewportToToolGroup: jest.fn(),
      removeViewportFromToolGroup: jest.fn(),
    },
    syncGroupService: {
      connectViewport: jest.fn(),
      disconnectViewport: jest.fn(),
      getSynchronizersForViewport: jest.fn(() => []),
      getSynchronizer: jest.fn(),
    },
    viewportGridService: { getState: () => ({ isHangingProtocolLayout: true }) },
    displaySetService: {
      getDisplaySetByUID: (id: string) => displaySets.get(id),
      load: jest.fn<Promise<void>, [string, { signal: AbortSignal }]>(),
      requireRegisteredDisplaySet: jest.fn((id: string) => displaySets.get(id)),
      subscribe: jest.fn((_event: string, _fn: (event: AppTypes.DisplaySetUpdate) => void) => ({
        unsubscribe: jest.fn(),
      })),
      EVENTS: { DISPLAY_SET_UPDATED: 'invalidated' },
    },
  };
  const service = new CornerstoneViewportService({
    services,
  } as unknown as AppTypes.ServicesManager);
  const element = document.createElement('div');
  const dataChanged = jest.fn();
  const stateChanged = jest.fn();
  service.subscribe(service.EVENTS.VIEWPORT_DATA_CHANGED, dataChanged);
  service.subscribe(service.EVENTS.RENDER_STATE_CHANGED, stateChanged);
  service.attachElement('vp', element);

  for (const id of ['ct', 'pt', 'mr']) {
    displaySets.set(id, { displaySetInstanceUID: id, images: [{}, {}, {}] });
  }

  const viewport = () => core.__fakes.FakeEngine.current.getViewport('vp');
  const lastCall = (): Call => viewport().calls[viewport().calls.length - 1];
  const assign = (content: Record<string, unknown>, viewportOptions = {}) =>
    service.mount('vp', {
      content: { viewportId: 'vp', ...content } as never,
      viewportOptions: viewportOptions as never,
    });

  return { service, services, element, dataChanged, stateChanged, viewport, lastCall, assign };
}

beforeEach(() => {
  core.__fakes.FakeEngine.current = undefined;
  log.length = 0;
  tools.__fakes.segmentations.clear();
  usePositionPresentationStore.getState().clearPositionPresentationStore();
  useLutPresentationStore.getState().clearLutPresentationStore();
});

describe('CornerstoneViewportService pane lifecycle', () => {
  it('refreshes the committed display metadata without remounting or resetting a pane', async () => {
    const { service, services, assign, lastCall, stateChanged, dataChanged, viewport } = setup();
    const pending = assign({ source: 'ct', layers: [{ displaySetId: 'pt' }] });
    lastCall().commit();
    await pending;
    const before = service.getRenderState('vp');
    const { displaySetService } = services;
    const invalidate = displaySetService.subscribe.mock.calls[0][1];
    const beforeCalls = viewport().calls.length;
    stateChanged.mockClear();
    dataChanged.mockClear();

    invalidate({ displaySetInstanceUID: 'another-series', change: 'metadata' });
    expect(service.getRenderState('vp').committed).toBe(before.committed);
    expect(stateChanged).not.toHaveBeenCalled();

    for (const displaySetInstanceUID of ['pt', 'ct']) {
      const previous = service.getRenderState('vp').committed;
      invalidate({ displaySetInstanceUID, change: 'metadata' });
      const next = service.getRenderState('vp');
      expect(next).toEqual(before);
      expect(next.committed).not.toBe(previous);
    }
    expect(stateChanged).toHaveBeenCalledTimes(2);
    expect(dataChanged).not.toHaveBeenCalled();
    expect(viewport().calls).toHaveLength(beforeCalls);
  });
  it.each([
    { scale: 1, expected: 1 },
    { scale: 2, expected: 3 },
  ])(
    'keeps fit responsive on resize and preserves manual scale $scale',
    async ({ scale, expected }) => {
      const { service, element, assign, lastCall, viewport } = setup();
      Object.defineProperty(element, 'clientWidth', { value: 100 });
      const pending = assign({ source: 'ct' });
      lastCall().commit();
      await pending;
      const pane = viewport();
      pane.setViewState({ scale: [scale, scale], scaleMode: 'fit' });
      core.__fakes.FakeEngine.current.resize.mockImplementationOnce(() => {
        pane.setViewState({ scale: [scale * 1.5, scale * 1.5] });
      });
      service.resize({ immediate: true });
      expect(pane.getViewState().scale).toEqual([expected, expected]);
    }
  );

  it('centers a reused pane when entering MPR without resetting subsequent edits', async () => {
    const { assign, lastCall, viewport } = setup();
    const first = assign({ source: 'ct' });
    lastCall().commit();
    await first;
    const mpr = { orientation: 'axial', initialImageOptions: { preset: 'middle' } };
    const pending = assign({ source: 'ct' }, mpr);
    expect(lastCall().entries[0].options.orientation).toBe(Enums.OrientationAxis.AXIAL);
    lastCall().commit();
    await pending;
    await assign({ source: 'ct', display: { editing: false } }, mpr);
    expect(viewport().calls).toHaveLength(2);
  });

  it('commits on DISPLAY_SETS_CHANGED and reports the first draw', async () => {
    const { service, assign, lastCall, viewport, dataChanged } = setup();

    const pending = assign({ source: 'ct' });
    expect(service.getRenderState('vp').status).toBe('requested');
    expect(lastCall().entries).toEqual([
      {
        displaySetId: 'ct',
        options: { role: 'source', orientation: Enums.OrientationAxis.ACQUISITION },
      },
    ]);

    lastCall().commit();
    await expect(pending).resolves.toMatchObject({ status: 'committed', requestId: 1 });

    const state = service.getRenderState('vp');
    expect(state.status).toBe('committed');
    expect(state.committed.displaySetIds).toEqual(['ct']);
    expect(dataChanged).toHaveBeenCalledTimes(1);
    expect(dataChanged.mock.calls[0][0]).toMatchObject({
      viewportId: 'vp',
      requestId: 1,
      displaySetIds: ['ct'],
      sourceDisplaySetId: 'ct',
    });

    viewport().element.dispatchEvent(new CustomEvent(Enums.Events.IMAGE_RENDERED));
    expect(service.getRenderState('vp').status).toBe('rendered');
  });

  it('treats a resolve without a commit as cancelled, not committed', async () => {
    const { service, assign, lastCall, dataChanged } = setup();

    const pending = assign({ source: 'ct' });
    lastCall().stop();

    await expect(pending).resolves.toMatchObject({ status: 'cancelled' });
    expect(service.getRenderState('vp').status).toBe('cancelled');
    expect(service.getRenderState('vp').committed).toBeUndefined();
    expect(dataChanged).not.toHaveBeenCalled();
  });

  it.each(['ct', 'pt'])(
    'recovers the %s buffer before binding fusion without restarting its own mount',
    async id => {
      const { services, assign, lastCall, viewport } = setup();
      const catalog = services.displaySetService;
      const row = catalog.getDisplaySetByUID(id);
      Object.assign(row, { load: jest.fn(), isLoaded: false });
      catalog.load.mockImplementation(async displaySetInstanceUID => {
        row.isLoaded = true;
        catalog.subscribe.mock.calls[0][1]({ displaySetInstanceUID, change: 'remount' });
      });
      const pending = assign({ source: 'ct', layers: [{ displaySetId: 'pt' }] });
      expect(catalog.load).toHaveBeenCalledWith(id, { signal: expect.any(AbortSignal) });
      expect(viewport().calls).toHaveLength(0);
      await flush();
      expect(viewport().calls).toHaveLength(1);
      lastCall().commit();
      await expect(pending).resolves.toMatchObject({ status: 'committed', requestId: 1 });
      expect(catalog.load.mock.calls[0][1].signal.aborted).toBe(false);
    }
  );

  it('refuses to bind a replacement layer under the same id while preparing the source', async () => {
    const { services, assign, viewport } = setup();
    const catalog = services.displaySetService;
    catalog.getDisplaySetByUID('ct').load = jest.fn();
    const getRow = catalog.getDisplaySetByUID;
    const replacement = { ...getRow('pt') };
    catalog.load.mockImplementation(async () => {
      catalog.getDisplaySetByUID = id => (id === 'pt' ? replacement : getRow(id));
    });
    const pending = assign({ source: 'ct', layers: [{ displaySetId: 'pt' }] });
    await flush();
    expect(viewport().calls).toHaveLength(0);
    await expect(pending).resolves.toMatchObject({ status: 'failed' });
  });

  it('loads the source through the catalog before mounting it and reuses its registration', async () => {
    const { services, assign, viewport, lastCall } = setup();
    const catalog = services.displaySetService;
    const row = catalog.getDisplaySetByUID('ct');
    Object.assign(row, { load: jest.fn(), isLoaded: false });
    catalog.load.mockImplementation(async () => {
      row.isLoaded = true;
    });
    const pending = assign({ source: 'ct' });
    expect(catalog.load).toHaveBeenCalledWith('ct', { signal: expect.any(AbortSignal) });
    expect(viewport().calls).toHaveLength(0);
    expect(catalog.requireRegisteredDisplaySet).not.toHaveBeenCalled();
    await flush();
    expect(catalog.requireRegisteredDisplaySet).toHaveBeenCalledWith('ct');
    lastCall().commit();
    await expect(pending).resolves.toMatchObject({ status: 'committed' });
    const other = assign({ source: 'mr' });
    lastCall().commit();
    await other;
    const back = assign({ source: 'ct' });
    lastCall().commit();
    await back;
    expect(catalog.load).toHaveBeenCalledTimes(1);
    expect(row.load).not.toHaveBeenCalled();
  });

  it.each(['change', 'detach'])(
    'drops a pending source before a pane %s and ignores late delivery',
    async reason => {
      const { services, service, assign, viewport, lastCall } = setup();
      const catalog = services.displaySetService;
      catalog.getDisplaySetByUID('ct').load = jest.fn();
      let finish: () => void;
      catalog.load.mockImplementation(
        () =>
          new Promise<void>(resolve => {
            finish = resolve;
          })
      );
      const pending = assign({ source: 'ct' });
      const canvas = viewport();
      expect(canvas.calls).toHaveLength(0);
      const signal = catalog.load.mock.calls[0][1].signal;
      if (reason === 'detach') {
        service.detachElement('vp');
      } else {
        const next = assign({ source: 'mr' });
        lastCall().commit();
        await next;
      }
      expect(signal.aborted).toBe(true);
      finish();
      await expect(pending).resolves.toMatchObject({
        status: reason === 'detach' ? 'detached' : 'superseded',
      });
      expect(canvas.calls).toHaveLength(reason === 'detach' ? 0 : 1);
    }
  );

  it('allows retry after a rejected source load without first mounting an unusable source', async () => {
    const { services, service, assign, viewport, lastCall } = setup();
    const catalog = services.displaySetService;
    catalog.getDisplaySetByUID('ct').load = jest.fn();
    const error = new Error('Authorization failed');
    catalog.load.mockRejectedValueOnce(error).mockResolvedValueOnce(undefined);
    const first = assign({ source: 'ct' });
    expect(viewport().calls).toHaveLength(0);
    await expect(first).resolves.toMatchObject({ status: 'failed', error });
    const retry = service.retryMount('vp');
    await flush();
    lastCall().commit();
    await expect(retry).resolves.toMatchObject({ status: 'committed' });
    expect(catalog.load).toHaveBeenCalledTimes(2);
  });

  it('lets the newest request win and ignores the stale resolve of an older one', async () => {
    const { service, assign, viewport, dataChanged } = setup();

    const first = assign({ source: 'ct' });
    const second = assign({ source: 'mr' });
    const [firstCall, secondCall] = viewport().calls;

    // The older call had loaded, so Cornerstone finishes its commit first.
    firstCall.commit();
    await expect(first).resolves.toMatchObject({ status: 'superseded', requestId: 1 });
    expect(service.getRenderState('vp').status).toBe('requested');
    expect(dataChanged).not.toHaveBeenCalled();

    secondCall.commit();
    await expect(second).resolves.toMatchObject({ status: 'committed', requestId: 2 });
    expect(service.getRenderState('vp').committed.displaySetIds).toEqual(['mr']);
    expect(dataChanged).toHaveBeenCalledTimes(1);
    expect(dataChanged.mock.calls[0][0].requestId).toBe(2);
  });

  it('does not take an older commit of the same display sets for the newer request', async () => {
    const { service, assign, viewport } = setup();

    const first = assign({ source: 'ct', view: { orientation: 'axial' } });
    const second = assign({ source: 'ct', view: { orientation: 'sagittal' } });
    const [firstCall, secondCall] = viewport().calls;
    expect(secondCall.entries[0].options.orientation).toBe('sagittal');

    firstCall.commit();
    await flush();
    // Another caller stops the newer call: the pane shows the axial mount.
    secondCall.stop();

    await expect(first).resolves.toMatchObject({ status: 'superseded' });
    await expect(second).resolves.toMatchObject({ status: 'cancelled' });
    expect(service.getRenderState('vp').status).toBe('cancelled');
  });

  it.each(['source', 'layer'])(
    'keeps the previous scene if a %s ID has been reassigned',
    async kind => {
      const { service, services, assign, lastCall, viewport } = setup();
      const current = assign({ source: 'ct' });
      lastCall().commit();
      await current;
      const count = viewport().calls.length;
      services.displaySetService.requireRegisteredDisplaySet.mockImplementation(id => {
        if (id === 'pt') {
          throw new Error('Display set ID in use');
        }
        return services.displaySetService.getDisplaySetByUID(id);
      });
      const request =
        kind === 'source' ? { source: 'pt' } : { source: 'ct', layers: [{ displaySetId: 'pt' }] };
      const pending = assign(request);
      expect(viewport().calls).toHaveLength(count);
      expect(viewport().adds).toHaveLength(0);
      await expect(pending).resolves.toMatchObject({ status: 'failed' });
      expect(service.getRenderState('vp').committed.displaySetIds).toEqual(['ct']);
    }
  );

  it('redraws committed pixels in a source or a layer without remounting or evicting', async () => {
    const { services, assign, lastCall, viewport, dataChanged } = setup();
    const pending = assign({ source: 'ct', layers: [{ displaySetId: 'pt' }] });
    lastCall().commit();
    await pending;
    const update = services.displaySetService.subscribe.mock.calls[0][1];
    const before = viewport().renders;
    const calls = viewport().calls.length;
    dataChanged.mockClear();
    update({ displaySetInstanceUID: 'mr', change: 'pixels' });
    update({ displaySetInstanceUID: 'ct', change: 'metadata' });
    expect(viewport().renders).toBe(before);
    for (const displaySetInstanceUID of ['ct', 'pt']) {
      update({ displaySetInstanceUID, change: 'pixels' });
    }
    expect(viewport().renders).toBe(before + 2);
    expect(viewport().calls).toHaveLength(calls);
    expect(dataChanged).not.toHaveBeenCalled();
  });

  it.each([
    { change: 'remount', madeInClient: false, evictions: 0 },
    { change: 'reload', madeInClient: true, evictions: 0 },
    { change: 'reload', madeInClient: false, evictions: 1 },
  ] as const)(
    'remounts on $change with $evictions eviction(s) when madeInClient is $madeInClient',
    async ({ change, madeInClient, evictions }) => {
      const { services, assign, lastCall, viewport } = setup();
      const first = assign({ source: 'ct' });
      lastCall().commit();
      await first;
      const calls = viewport().calls.length;
      services.displaySetService.getDisplaySetByUID('ct').madeInClient = madeInClient;
      const getVolumes = jest.spyOn(core.cache, 'getVolumes');
      try {
        services.displaySetService.subscribe.mock.calls[0][1]({
          displaySetInstanceUID: 'ct',
          change,
        });
        expect(viewport().calls).toHaveLength(calls + 1);
        expect(getVolumes).toHaveBeenCalledTimes(evictions);
        lastCall().commit();
        await flush();
      } finally {
        getVolumes.mockRestore();
      }
    }
  );

  it('evicts a reloaded series that no pane shows, and mounts nothing', async () => {
    const { services, assign, lastCall, viewport } = setup();
    const first = assign({ source: 'ct' });
    lastCall().commit();
    await first;
    const calls = viewport().calls.length;
    const row = services.displaySetService.getDisplaySetByUID('pt');
    row.imageIds = ['test:hidden-pet'];
    row.volumeId = 'hidden-pet';
    // Decoded before the reload, with the old SUV factor: a prefetch, or a pane that closed.
    const cached = [
      jest.spyOn(core.cache, 'getImageLoadObject').mockReturnValue({}),
      jest.spyOn(core.cache, 'getVolumes').mockReturnValue([{ volumeId: 'hidden-pet' }]),
    ];
    const removeImage = jest.spyOn(core.cache, 'removeImageLoadObject').mockReturnValue(undefined);
    const removeVolume = jest
      .spyOn(core.cache, 'removeVolumeLoadObject')
      .mockReturnValue(undefined);
    const invalidate = services.displaySetService.subscribe.mock.calls[0][1];
    try {
      for (const change of ['metadata', 'remount'] as const) {
        invalidate({ displaySetInstanceUID: 'pt', change });
      }
      await flush();
      expect(removeImage).not.toHaveBeenCalled();
      expect(removeVolume).not.toHaveBeenCalled();

      invalidate({ displaySetInstanceUID: 'pt', change: 'reload' });
      // At once: whoever hears of the reload next reads no old pixels.
      expect(removeVolume).toHaveBeenCalledWith('hidden-pet');
      expect(removeImage).toHaveBeenCalledWith('test:hidden-pet', { force: true });
      await flush();
      expect(viewport().calls).toHaveLength(calls);
    } finally {
      [...cached, removeImage, removeVolume].forEach(spy => spy.mockRestore());
    }
  });

  it('reports a failed reload without evicting the cache of a different owner', async () => {
    const { service, services, assign, lastCall } = setup();
    const first = assign({ source: 'ct' });
    lastCall().commit();
    await first;
    const foreign = { imageIds: ['other'] };
    core.__fakes.registry.set('ct', foreign);
    const getVolumes = jest.spyOn(core.cache, 'getVolumes');
    try {
      services.displaySetService.requireRegisteredDisplaySet.mockImplementation(() => {
        throw new Error('Display set ID in use');
      });
      await expect(service.reloadDisplaySet('ct', { evictCache: true })).resolves.toMatchObject([
        { status: 'failed' },
      ]);
      expect(getVolumes).not.toHaveBeenCalled();
      expect(core.__fakes.registry.get('ct')).toBe(foreign);
    } finally {
      getVolumes.mockRestore();
      core.__fakes.registry.delete('ct');
    }
  });

  it('keeps the previous scene and reports a failed mount', async () => {
    const { service, assign, lastCall } = setup();

    const first = assign({ source: 'ct' });
    lastCall().commit();
    await first;

    const second = assign({ source: 'mr' });
    lastCall().fail(new Error('no imageIds'));

    await expect(second).resolves.toMatchObject({ status: 'failed' });
    const state = service.getRenderState('vp');
    expect(state.status).toBe('failed');
    expect(state.error).toBeInstanceOf(Error);
    expect(state.committed.displaySetIds).toEqual(['ct']);
  });

  it('mounts a source and its layers in one variadic call', async () => {
    const { assign, lastCall } = setup();

    void assign({
      source: 'ct',
      layers: [
        { displaySetId: 'ct', appearance: { voiRange: { lower: -160, upper: 240 } } },
        { displaySetId: 'pt', appearance: { colormap: { name: 'hsv' }, opacity: 0.4 } },
      ],
      view: { orientation: 'AXIAL', initialImageIdIndex: 2 },
    });

    expect(lastCall().entries).toEqual([
      {
        displaySetId: 'ct',
        options: {
          role: 'source',
          orientation: Enums.OrientationAxis.AXIAL,
          initialImageIdIndex: 2,
          appearance: { voiRange: { lower: -160, upper: 240 } },
        },
      },
      {
        displaySetId: 'pt',
        options: { role: 'overlay', appearance: { colormap: { name: 'hsv' }, opacity: 0.4 } },
      },
    ]);
  });

  it('turns a committed pane in place instead of mounting it again', async () => {
    const { service, assign, lastCall, viewport } = setup();

    const first = assign({ source: 'ct', view: { orientation: 'axial' } });
    lastCall().commit();
    await first;
    expect(viewport().defaultOptions.orientation).toBe(Enums.OrientationAxis.AXIAL);
    log.length = 0;

    const turned = await assign({ source: 'ct', view: { orientation: 'sagittal' } });

    expect(turned).toMatchObject({ status: 'committed', requestId: 2 });
    expect(viewport().calls).toHaveLength(1);
    expect(log).toContain('orientation:vp:sagittal');
    expect(viewport().defaultOptions.orientation).toBe(Enums.OrientationAxis.SAGITTAL);
    expect(service.getRenderState('vp').status).toBe('committed');
  });

  it('leaves refused findings uneditable and reports an error before mounting', async () => {
    const { service, assign, viewport, lastCall } = setup();
    const { batch } = jest.requireMock('@cornerstonejs/tools');
    batch.mockReturnValueOnce({ ok: false, reason: 'invalid target' });
    const request = { source: 'ct', display: { editing: false } };
    await expect(assign(request)).resolves.toMatchObject({ status: 'failed' });
    expect(viewport().calls).toHaveLength(0);
    expect(log).toContain('configure:vp:{"editing":false}');
    // The host renders the same request again: the failure stays until a retry.
    await expect(assign(request)).resolves.toMatchObject({ status: 'failed' });
    expect(viewport().calls).toHaveLength(0);
    const retry = service.retryMount('vp');
    lastCall().commit();
    await expect(retry).resolves.toMatchObject({ status: 'committed' });
    expect(log).toContain(
      'scope.configure:vp:{"annotation":{"ohifEligible":"shared","dimensionGroup":"same"},"segmentation":{"ohifEligible":true,"dimensionGroup":"same"}}'
    );
  });

  it('detaches the previous source role before rejoining a group as target only', async () => {
    const { assign, lastCall, services } = setup();
    const sync = services.syncGroupService;
    const group = { type: 'voi', id: 'windows' };
    const initial = assign({ source: 'ct' }, { syncGroups: [group] });
    lastCall().commit();
    await initial;
    const target = { ...group, source: false };
    await assign({ source: 'ct' }, { syncGroups: [target] });
    expect(sync.disconnectViewport).toHaveBeenCalledWith('vp', expect.any(String), 'windows');
    expect(sync.connectViewport).toHaveBeenLastCalledWith('vp', expect.any(String), [target]);
  });

  it('applies a findings policy before the first mount and updates it without a remount', async () => {
    const { assign, lastCall, viewport } = setup();
    const readOnly = {
      collections: { seg: 'view', other: 'hide' },
      scope: { segmentation: { displaySet: 'same' } },
    };

    const first = assign({ source: 'ct', opened: 'seg', display: readOnly });
    const configureIndex = log.findIndex(entry => entry.startsWith('configure:vp:'));
    const mountIndex = log.findIndex(entry => entry.startsWith('mount:vp:'));
    expect(configureIndex).toBeGreaterThanOrEqual(0);
    expect(configureIndex).toBeLessThan(mountIndex);
    expect(log[configureIndex]).toBe('configure:vp:{"collections":{"seg":"view"},"editing":false}');
    expect(log).not.toContain('eye:vp:other:false');
    expect(log).toContain('scope.reset:vp');
    expect(log).toContain(
      'scope.configure:vp:{"annotation":{"ohifEligible":"shared","dimensionGroup":"same"},"segmentation":{"displaySet":"same"}}'
    );

    lastCall().commit();
    await first;
    log.length = 0;

    // The same content again changes nothing.
    await expect(assign({ source: 'ct', opened: 'seg', display: readOnly })).resolves.toMatchObject(
      { status: 'unchanged' }
    );
    expect(log).toEqual([]);

    // Load: the same collection becomes editable, and nothing is mounted again.
    tools.__fakes.segmentations.add('seg');
    const loaded = {
      collections: { seg: 'edit', other: 'view' },
      drawTo: 'seg',
      activeSegmentationId: 'seg',
      scope: readOnly.scope,
    };
    await expect(assign({ source: 'ct', display: loaded })).resolves.toMatchObject({
      status: 'committed',
    });
    expect(log).toEqual([
      'configure:vp:{"collections":{"seg":"edit","other":"view"},"editing":true,"drawTo":"seg"}',
      'configure:vp:{"activeSegmentationId":"seg"}',
    ]);
    expect(viewport().calls).toHaveLength(1);
  });

  it('chooses the edit target only once the segmentation has loaded', async () => {
    const { assign, lastCall } = setup();
    const display = { collections: { working: 'edit' }, activeSegmentationId: 'seg-1' };

    const first = assign({ source: 'ct', display });
    lastCall().commit();
    await first;
    expect(log.some(entry => entry.includes('activeSegmentationId'))).toBe(false);

    tools.__fakes.segmentations.add('seg-1');
    eventTarget.dispatchEvent(
      new CustomEvent(tools.Enums.Events.SEGMENTATION_ADDED, {
        detail: { segmentationId: 'seg-1' },
      })
    );

    expect(log).toContain('configure:vp:{"activeSegmentationId":"seg-1"}');
  });

  it('drops a pending edit target when a newer request arrives', async () => {
    const { assign, lastCall } = setup();

    const first = assign({ source: 'ct', display: { activeSegmentationId: 'seg-1' } });
    lastCall().commit();
    await first;

    const second = assign({ source: 'mr' });
    lastCall().commit();
    await second;

    tools.__fakes.segmentations.add('seg-1');
    eventTarget.dispatchEvent(
      new CustomEvent(tools.Enums.Events.SEGMENTATION_ADDED, {
        detail: { segmentationId: 'seg-1' },
      })
    );

    expect(log.some(entry => entry.includes('activeSegmentationId'))).toBe(false);
  });

  it('enables the element again when the family changes', async () => {
    const { assign, lastCall, viewport } = setup();

    const planar = assign({ source: 'ct' });
    const planarViewport = viewport();
    const threeD = assign({ source: 'ct' }, { viewportType: 'volume3d' });

    expect(planarViewport.isDestroyed).toBe(true);
    expect(viewport().type).toBe(Enums.ViewportType.VOLUME_3D);
    expect(lastCall().entries).toEqual([{ displaySetId: 'ct', options: { role: 'source' } }]);

    lastCall().commit();
    await expect(planar).resolves.toMatchObject({ status: 'superseded' });
    await expect(threeD).resolves.toMatchObject({ status: 'committed' });
  });

  it('keeps tool and sync groups in step with the request', async () => {
    const { assign, lastCall, services } = setup();
    const voi = { type: 'voi', id: 'ctWLSync', source: true, target: true };

    const first = assign({ source: 'ct' }, { toolGroupId: 'mpr', syncGroups: [voi] });
    lastCall().commit();
    await first;

    expect(services.toolGroupService.addViewportToToolGroup).toHaveBeenCalledWith(
      'vp',
      expect.any(String),
      'mpr'
    );
    expect(services.syncGroupService.connectViewport).toHaveBeenCalledWith(
      'vp',
      expect.any(String),
      [voi]
    );

    await assign({ source: 'ct' }, { toolGroupId: 'default', syncGroups: [] });

    expect(services.toolGroupService.removeViewportFromToolGroup).toHaveBeenCalledTimes(1);
    expect(services.toolGroupService.addViewportToToolGroup).toHaveBeenLastCalledWith(
      'vp',
      expect.any(String),
      'default'
    );
    expect(services.syncGroupService.disconnectViewport).toHaveBeenCalledWith(
      'vp',
      expect.any(String),
      'ctWLSync'
    );
  });

  it('tears a pane down and resolves its pending request as detached', async () => {
    const { service, assign, lastCall, services, stateChanged } = setup();

    const first = assign({ source: 'ct' }, { presentationIds: { positionPresentationId: 'p1' } });
    lastCall().commit();
    await first;

    const pending = assign({ source: 'mr' });
    const call = lastCall();
    service.detachElement('vp');
    call.stop();

    await expect(pending).resolves.toMatchObject({ status: 'detached' });
    expect(log).toContain('disable:vp');
    expect(services.toolGroupService.removeViewportFromToolGroup).toHaveBeenCalled();
    expect(services.syncGroupService.disconnectViewport).toHaveBeenCalledWith(
      'vp',
      expect.any(String)
    );
    expect(service.getRenderState('vp')).toBeUndefined();
    expect(stateChanged.mock.calls.at(-1)[0]).toMatchObject({ viewportId: 'vp', status: 'empty' });
  });

  it('restores the kept slice, window and framing when a pane shows its display set again', async () => {
    const { service, assign, lastCall, viewport, element } = setup();
    const presentationIds = { positionPresentationId: 'pos-ct', lutPresentationId: 'lut-ct' };

    const first = assign({ source: 'ct' }, { presentationIds });
    lastCall().commit();
    await first;
    viewport().setDisplaySetAppearance('ct', { voiRange: { lower: 0, upper: 80 } });
    viewport().setViewFraming({ zoom: 2.5 });
    viewport().reference = { displaySetId: 'ct', referencedImageId: 'img-2' };

    service.detachElement('vp');
    service.attachElement('vp', element);

    const again = assign({ source: 'ct' }, { presentationIds });
    expect(lastCall().entries[0].options).toMatchObject({
      initialViewReference: { displaySetId: 'ct', referencedImageId: 'img-2' },
      appearance: { voiRange: { lower: 0, upper: 80 } },
    });

    lastCall().commit();
    await again;
    expect(viewport().framing).toEqual({ zoom: 2.5 });
  });

  it('mounts another plane with the window but not the slab of the plane before, and gives each plane its own slab back', async () => {
    const { service, assign, lastCall, viewport, element } = setup();
    const { MAXIMUM_INTENSITY_BLEND, AVERAGE_INTENSITY_BLEND } = Enums.BlendModes;
    const window = { voiRange: { lower: 0, upper: 80 } };
    const slab = { slabThickness: 200, blendMode: MAXIMUM_INTENSITY_BLEND };
    /** Shows the CT in a new layout, in a plane, and gives what the pane mounts it with. */
    const show = async (plane: string, protocol?: Record<string, unknown>) => {
      service.detachElement('vp');
      service.attachElement('vp', element);
      const layers = protocol && [{ displaySetId: 'ct', appearance: protocol }];
      const mounted = assign(
        { source: 'ct', layers },
        {
          orientation: plane,
          presentationIds: {
            positionPresentationId: `${plane}&ct&0`,
            lutPresentationId: 'default&ct&0',
          },
        }
      );
      const { appearance } = lastCall().entries[0].options;
      lastCall().commit();
      await mounted;
      return appearance;
    };

    await show('coronal');
    viewport().setDisplaySetAppearance('ct', { ...window, ...slab });
    expect(await show('acquisition')).toEqual(window);
    expect(await show('coronal')).toEqual({ ...window, ...slab });

    // A projection that a protocol names is its own, and stays with its plane too.
    const protocol = { slabThickness: 30, blendMode: AVERAGE_INTENSITY_BLEND };
    expect(await show('sagittal', protocol)).toEqual({ ...window, ...protocol });
    expect(await show('acquisition')).toEqual(window);
    expect(await show('sagittal', protocol)).toEqual({ ...window, ...protocol });
  });

  it('follows a change another caller makes on the viewport', async () => {
    const { service, assign, lastCall, viewport, dataChanged } = setup();

    const first = assign({ source: 'ct' });
    lastCall().commit();
    await first;

    viewport().mounted.push({ displaySetId: 'pt', options: { role: 'overlay' } });
    viewport().element.dispatchEvent(
      new CustomEvent(Enums.Events.DISPLAY_SETS_CHANGED, {
        detail: { viewportId: 'vp', sourceDisplaySetId: 'ct' },
      })
    );

    expect(service.getRenderState('vp').committed).toEqual({
      displaySetIds: ['ct', 'pt'],
      sourceDisplaySetId: 'ct',
    });
    expect(dataChanged).toHaveBeenCalledTimes(2);
    expect(dataChanged.mock.calls[1][0].requestId).toBeUndefined();
  });

  it('mounts a failed content again on its retry or for something new, not on every render', async () => {
    const { service, assign, lastCall, viewport, stateChanged } = setup();

    const first = assign({ source: 'ct' });
    lastCall().fail(new Error('not registered yet'));
    await expect(first).resolves.toMatchObject({ status: 'failed', requestId: 1 });

    // Renders of the grid give the same content, a new policy or new groups.
    await expect(assign({ source: 'ct' })).resolves.toMatchObject({
      status: 'failed',
      error: expect.any(Error),
    });
    await expect(assign({ source: 'ct', display: { editing: false } })).resolves.toMatchObject({
      status: 'failed',
    });
    await expect(assign({ source: 'ct' }, { toolGroupId: 'mpr' })).resolves.toMatchObject({
      status: 'failed',
    });
    expect(viewport().calls).toHaveLength(1);
    expect(service.getRenderState('vp')).toMatchObject({ status: 'failed', requestId: 3 });

    // The Retry of the pane mounts its last request again.
    const retry = service.retryMount('vp');
    expect(viewport().calls).toHaveLength(2);
    lastCall().commit();
    await expect(retry).resolves.toMatchObject({ status: 'committed', requestId: 4 });
    expect(stateChanged.mock.calls.at(-1)[0]).toMatchObject({ status: 'committed', requestId: 4 });
    expect(service.retryMount('vp')).toBeUndefined();

    // Another source is a new request: it mounts at once.
    const failed = assign({ source: 'mr' });
    lastCall().fail(new Error('no imageIds'));
    await failed;
    void assign({ source: 'pt' });
    expect(viewport().calls).toHaveLength(4);
  });

  it('joins a pending mount when the same content comes again with a new policy', async () => {
    const { service, assign, lastCall, viewport } = setup();

    const first = assign({ source: 'ct' });
    const second = assign({ source: 'ct', display: { editing: false } });
    expect(viewport().calls).toHaveLength(1);
    expect(log).toContain('configure:vp:{"collections":{"default":"edit"},"editing":false}');

    lastCall().commit();
    await expect(first).resolves.toMatchObject({ status: 'committed', requestId: 1 });
    await expect(second).resolves.toMatchObject({ status: 'committed', requestId: 2 });
    expect(service.getRenderState('vp')).toMatchObject({ status: 'committed', requestId: 2 });
  });

  it('answers a request for a pane without an element as detached', async () => {
    const { service } = setup();

    await expect(
      service.mount('elsewhere', {
        content: { viewportId: 'elsewhere', source: 'ct' },
      })
    ).resolves.toMatchObject({ status: 'detached' });
  });
});

/** The presentation ids that the grid gives a pane of these display sets. */
const ids = (...displaySetIds: string[]) => ({
  presentationIds: {
    positionPresentationId: `acquisition&${displaySetIds[0]}&0`,
    lutPresentationId: ['default', ...displaySetIds, 0].join('&'),
  },
});

const PT = { displaySetId: 'pt', appearance: { colormap: { name: 'hsv' }, opacity: 0.5 } };
const DOSE = { displaySetId: 'dose', appearance: { colormap: { name: 'jet' }, opacity: 0.3 } };

/** A committed CT that the reader scrolled to slice 60, zoomed and windowed. */
async function readingCT() {
  const pane = setup();
  const first = pane.assign({ source: 'ct' }, ids('ct'));
  pane.lastCall().commit();
  await first;
  const cs = pane.viewport();
  cs.setViewReference({ displaySetId: 'ct', sliceIndex: 60 });
  cs.setViewFraming({ zoom: 2.5 });
  cs.setDisplaySetAppearance('ct', { voiRange: { lower: 0, upper: 80 } });
  log.length = 0;
  return { ...pane, cs };
}

const mounts = () => log.filter(entry => entry.startsWith('mount:'));

describe('CornerstoneViewportService layer changes', () => {
  it('prepares a lost layer without starting another request or resetting the source', async () => {
    const { services, assign, cs } = await readingCT();
    const catalog = services.displaySetService;
    const row = catalog.getDisplaySetByUID('pt');
    Object.assign(row, { load: jest.fn(), isLoaded: false });
    catalog.load.mockImplementation(async displaySetInstanceUID => {
      row.isLoaded = true;
      catalog.subscribe.mock.calls[0][1]({ displaySetInstanceUID, change: 'remount' });
    });
    const pending = assign({ source: 'ct', layers: [PT] }, ids('ct', 'pt'));
    expect(cs.adds).toHaveLength(0);
    expect(catalog.load).toHaveBeenCalledWith('pt', { signal: expect.any(AbortSignal) });
    await flush();
    expect(mounts()).toEqual([]);
    expect(cs.adds).toHaveLength(1);
    cs.adds[0].commit();
    await expect(pending).resolves.toMatchObject({ status: 'committed', requestId: 2 });
  });

  it('adds an image layer in place: the slice, the framing and the window stay, also when they change while it loads', async () => {
    const { service, assign, cs, dataChanged } = await readingCT();

    const added = assign({ source: 'ct', layers: [PT] }, ids('ct', 'pt'));
    expect(service.getRenderState('vp').status).toBe('requested');
    expect(cs.adds.map(({ displaySetId, options }) => ({ displaySetId, options }))).toEqual([
      { displaySetId: 'pt', options: { role: 'overlay', appearance: PT.appearance } },
    ]);

    // The reader goes on reading while the layer loads.
    cs.setViewReference({ displaySetId: 'ct', sliceIndex: 61 });
    cs.adds[0].commit();

    await expect(added).resolves.toMatchObject({ status: 'committed', requestId: 2 });
    expect(mounts()).toEqual([]);
    expect(cs.getViewReference()).toEqual({ displaySetId: 'ct', sliceIndex: 61 });
    expect(cs.getViewFraming()).toEqual({ zoom: 2.5 });
    expect(cs.getDisplaySetAppearance('ct')).toEqual({ voiRange: { lower: 0, upper: 80 } });
    expect(service.getRenderState('vp')).toMatchObject({
      status: 'committed',
      committed: { displaySetIds: ['ct', 'pt'], sourceDisplaySetId: 'ct' },
    });
    expect(dataChanged.mock.calls.at(-1)[0]).toMatchObject({
      requestId: 2,
      displaySetIds: ['ct', 'pt'],
    });
  });

  it('removes a layer in place at the slice the reader is on, not the slice of before the layer', async () => {
    const { service, assign, cs } = await readingCT();
    const added = assign({ source: 'ct', layers: [PT] }, ids('ct', 'pt'));
    cs.adds[0].commit();
    await added;
    cs.setViewReference({ displaySetId: 'ct', sliceIndex: 80 });

    await expect(assign({ source: 'ct' }, ids('ct'))).resolves.toMatchObject({
      status: 'committed',
      requestId: 3,
    });
    expect(log).toContain('remove:vp:pt');
    expect(mounts()).toEqual([]);
    expect(cs.getViewReference()).toEqual({ displaySetId: 'ct', sliceIndex: 80 });
    expect(cs.getViewFraming()).toEqual({ zoom: 2.5 });
    expect(service.getRenderState('vp').committed.displaySetIds).toEqual(['ct']);
  });

  it('leaves the pane as it was when a layer fails, and adds it again on its retry only', async () => {
    const { service, assign, cs } = await readingCT();

    const failed = assign({ source: 'ct', layers: [PT] }, ids('ct', 'pt'));
    cs.adds[0].fail(new Error('no volume'));
    await expect(failed).resolves.toMatchObject({ status: 'failed' });
    expect(cs.getDisplaySets().map(entry => entry.displaySetId)).toEqual(['ct']);
    expect(service.getRenderState('vp')).toMatchObject({
      status: 'failed',
      committed: { displaySetIds: ['ct'] },
    });

    // The grid renders the pane again with the same layer.
    await expect(assign({ source: 'ct', layers: [PT] }, ids('ct', 'pt'))).resolves.toMatchObject({
      status: 'failed',
    });
    expect(log.filter(entry => entry.startsWith('add:'))).toHaveLength(1);

    const retry = service.retryMount('vp');
    expect(cs.adds.map(add => add.displaySetId)).toEqual(['pt']);
    cs.adds[0].commit();
    await expect(retry).resolves.toMatchObject({ status: 'committed' });
    expect(cs.getViewReference()).toEqual({ displaySetId: 'ct', sliceIndex: 60 });
    expect(mounts()).toEqual([]);
  });

  it('takes back the layers it added when a later one of the same change fails', async () => {
    const { service, assign, cs, dataChanged } = await readingCT();
    const changes = dataChanged.mock.calls.length;

    const failed = assign({ source: 'ct', layers: [PT, DOSE] }, ids('ct', 'pt', 'dose'));
    cs.adds[0].commit();
    await flush();
    expect(cs.adds.map(add => add.displaySetId)).toEqual(['dose']);
    cs.adds[0].fail(new Error('no volume'));

    await expect(failed).resolves.toMatchObject({ status: 'failed' });
    expect(cs.getDisplaySets().map(entry => entry.displaySetId)).toEqual(['ct']);
    expect(service.getRenderState('vp').committed.displaySetIds).toEqual(['ct']);
    // Nothing of the change was shown as committed.
    expect(dataChanged.mock.calls.length).toBe(changes);
  });

  it('takes back a layer that still loads when a newer request removes or replaces it', async () => {
    const { service, assign, cs } = await readingCT();

    const first = assign({ source: 'ct', layers: [PT] }, ids('ct', 'pt'));
    // The reader takes the layer off before it loaded.
    await expect(assign({ source: 'ct' }, ids('ct'))).resolves.toMatchObject({
      status: 'committed',
      requestId: 3,
    });
    await expect(first).resolves.toMatchObject({ status: 'superseded' });
    expect(cs.adds).toHaveLength(0);
    expect(service.getRenderState('vp').status).toBe('committed');

    // Another layer replaces one that loads: only the newest is added.
    const pt = assign({ source: 'ct', layers: [PT] }, ids('ct', 'pt'));
    const dose = assign({ source: 'ct', layers: [DOSE] }, ids('ct', 'dose'));
    expect(cs.adds.map(add => add.displaySetId)).toEqual(['dose']);
    cs.adds[0].commit();
    await expect(pt).resolves.toMatchObject({ status: 'superseded' });
    await expect(dose).resolves.toMatchObject({ status: 'committed' });
    expect(cs.getDisplaySets().map(entry => entry.displaySetId)).toEqual(['ct', 'dose']);
    expect(cs.getViewReference()).toEqual({ displaySetId: 'ct', sliceIndex: 60 });
    expect(mounts()).toEqual([]);
  });

  it('mounts the source again for a new draw order at the view the reader has, over where the request starts', async () => {
    const view = { initialViewReference: { displaySetId: 'ct', sliceIndex: 10 }, rotation: 90 };
    const pane = setup();
    const first = pane.assign({ source: 'ct', layers: [PT, DOSE], view }, ids('ct', 'pt', 'dose'));
    pane.lastCall().commit();
    await first;
    const cs = pane.viewport();
    expect(cs.viewState.rotation).toBe(90);
    cs.setViewReference({ displaySetId: 'ct', sliceIndex: 42 });
    cs.setViewFraming({ zoom: 3, rotation: 180 });
    cs.setDisplaySetAppearance('ct', { voiRange: { lower: 0, upper: 80 } });
    cs.setDisplaySetAppearance('dose', { opacity: 0.9 });

    // The first layer is replaced in its place, under the second.
    const replaced = pane.assign(
      { source: 'ct', layers: [{ displaySetId: 'mr' }, DOSE], view },
      ids('ct', 'mr', 'dose')
    );
    const call = pane.lastCall();
    expect(call.entries).toEqual([
      {
        displaySetId: 'ct',
        options: {
          role: 'source',
          orientation: Enums.OrientationAxis.ACQUISITION,
          initialViewReference: { displaySetId: 'ct', sliceIndex: 42 },
          appearance: { voiRange: { lower: 0, upper: 80 } },
        },
      },
      { displaySetId: 'mr', options: { role: 'overlay' } },
      {
        displaySetId: 'dose',
        options: { role: 'overlay', appearance: { colormap: { name: 'jet' }, opacity: 0.9 } },
      },
    ]);

    const since = log.length;
    call.commit();
    await expect(replaced).resolves.toMatchObject({ status: 'committed' });
    expect(cs.getViewReference()).toEqual({ displaySetId: 'ct', sliceIndex: 42 });
    expect(cs.getViewFraming()).toEqual({ zoom: 3, rotation: 180 });
    // The rotation the request starts with is not given again, and the view
    // is not started over: the source is the one the pane showed.
    expect(cs.viewState.rotation).toBe(180);
    expect(log.slice(since).filter(entry => entry.startsWith('view:'))).toEqual([]);
  });

  it('carries the looks the pane shows, and gives only a new layer the look kept of it', async () => {
    const { assign, lastCall } = setup();
    const first = assign({ source: 'ct', layers: [PT, DOSE] }, ids('ct', 'pt', 'dose'));
    lastCall().commit();
    await first;

    // An older reading of the new combination kept a window of the CT and a look of the MR.
    const next = ids('ct', 'mr', 'dose');
    useLutPresentationStore.getState().setLutPresentation(next.presentationIds.lutPresentationId, {
      viewportType: Enums.ViewportType.PLANAR,
      properties: { ct: { voiRange: { lower: -1000, upper: 1000 } }, mr: { opacity: 0.25 } },
    } as never);

    void assign({ source: 'ct', layers: [{ displaySetId: 'mr' }, DOSE] }, next);
    expect(
      lastCall().entries.map(({ displaySetId, options }) => [displaySetId, options.appearance])
    ).toEqual([
      ['ct', undefined],
      ['mr', { opacity: 0.25 }],
      ['dose', DOSE.appearance],
    ]);
  });

  it('takes a plane the pane turned to already without turning it again', async () => {
    const { assign, lastCall, viewport } = setup();
    const first = assign({ source: 'ct', view: { orientation: 'axial' } });
    lastCall().commit();
    await first;

    // A measurement jump turned the viewport to a sagittal plane.
    const plane = { viewPlaneNormal: [1, 0, 0], viewUp: [0, 0, 1] };
    viewport().viewState.orientation = plane;
    viewport().setViewReference({ displaySetId: 'ct', sliceIndex: 12 });
    log.length = 0;

    await expect(assign({ source: 'ct', view: { orientation: plane } })).resolves.toMatchObject({
      status: 'committed',
    });
    expect(log.filter(entry => /^(orientation|mount|reference):/.test(entry))).toEqual([]);
    expect(viewport().defaultOptions.orientation).toEqual(plane);
    expect(viewport().getViewReference()).toEqual({ displaySetId: 'ct', sliceIndex: 12 });

    // The axial plane of the menu turns it back.
    await assign({ source: 'ct', view: { orientation: 'axial' } });
    expect(log).toContain('orientation:vp:axial');
  });

  it('keeps nothing of a session it ends: the mode exit cleared the stores before', async () => {
    const { service, assign, lastCall, viewport } = setup();
    const first = assign({ source: 'ct' }, ids('ct'));
    lastCall().commit();
    await first;
    viewport().setViewReference({ displaySetId: 'ct', sliceIndex: 33 });

    // The extensions exit first and clear the stores, then the services exit.
    usePositionPresentationStore.getState().clearPositionPresentationStore();
    useLutPresentationStore.getState().clearLutPresentationStore();
    service.onModeExit();
    // A host that unmounts afterwards finds no pane.
    service.detachElement('vp');

    expect(log).toContain('disable:vp');
    expect(usePositionPresentationStore.getState().positionPresentationStore).toEqual({});
    expect(useLutPresentationStore.getState().lutPresentationStore).toEqual({});
  });
});

/** What the reader gave the CT with the toolbar and the mouse: a turn, a flip, a zoom and a pan. */
const READER_VIEW = {
  rotation: 270,
  flipHorizontal: true,
  scale: [3, 3],
  anchorWorld: [12, -40, 78],
  anchorCanvas: [0.75, 0.25],
};

/** A viewport that shows a series as one that never showed anything would: fitted, centred, neither rotated nor flipped. */
function expectFreshFraming(cs: { viewState: Record<string, unknown> }) {
  expect(cs.viewState).toMatchObject({
    anchorCanvas: [0.5, 0.5],
    scale: [1, 1],
    scaleMode: 'fit',
    rotation: 0,
    flipHorizontal: false,
    flipVertical: false,
  });
  expect(cs.viewState.anchorWorld).toBeUndefined();
  expect(cs.viewState.displayArea).toBeUndefined();
}

const viewWrites = () => log.filter(entry => entry.startsWith('view:'));

describe('CornerstoneViewportService another series in a pane', () => {
  it('opens another series fitted, neither rotated nor flipped, not at the framing the reader gave the one before', async () => {
    const { assign, lastCall, cs } = await readingCT();
    cs.setViewState(READER_VIEW);

    const opened = assign({ source: 'pt' }, ids('pt'));
    // Nothing of the CT goes to the mount: the PT starts at its own slice.
    expect(lastCall().entries).toEqual([
      {
        displaySetId: 'pt',
        options: { role: 'source', orientation: Enums.OrientationAxis.ACQUISITION },
      },
    ]);
    lastCall().commit();

    await expect(opened).resolves.toMatchObject({ status: 'committed' });
    expect(cs.getViewReference()).toEqual({ displaySetId: 'pt', sliceIndex: 0 });
    expectFreshFraming(cs);
    expect(cs.getDisplaySetAppearance('pt')).toBeUndefined();
  });

  it('brings a series back as the reader left it after another series showed in the pane', async () => {
    const { assign, lastCall, cs } = await readingCT();
    cs.setViewState(READER_VIEW);
    const left = cs.getViewFraming();

    const pt = assign({ source: 'pt' }, ids('pt'));
    lastCall().commit();
    await pt;
    log.length = 0;

    const back = assign({ source: 'ct' }, ids('ct'));
    expect(lastCall().entries[0].options).toMatchObject({
      initialViewReference: { displaySetId: 'ct', sliceIndex: 60 },
      appearance: { voiRange: { lower: 0, upper: 80 } },
    });
    lastCall().commit();

    await expect(back).resolves.toMatchObject({ status: 'committed' });
    expect(cs.getViewReference()).toEqual({ displaySetId: 'ct', sliceIndex: 60 });
    expect(cs.getDisplaySetAppearance('ct')).toEqual({ voiRange: { lower: 0, upper: 80 } });
    expect(cs.getViewFraming()).toEqual({ ...left, flipVertical: false });
    // A linked pane must only receive the final saved view.
    expect(log.filter(entry => /^(view|framing):/.test(entry))).toEqual(['framing:vp']);
  });

  it('does not carry a pinned dimension group to another source', async () => {
    const { assign, lastCall, cs } = await readingCT();
    cs.setViewState({ dimensionGroupNumber: 3 });
    const pt = assign({ source: 'pt' }, ids('pt'));
    lastCall().commit();
    await pt;
    expect(cs.getViewState().dimensionGroupNumber).toBeUndefined();
  });

  it.each([true, false])(
    'restores whether a 4D pane is pinned (%s) after switching series',
    async pinned => {
      const { assign, lastCall, cs } = await readingCT();
      // getViewReference gives the group being displayed, including when it
      // follows the shared volume. Only getViewState records an explicit pin.
      const reference = { displaySetId: 'ct', sliceIndex: 60, dimensionGroupNumber: 2 };
      cs.setViewReference(reference);
      cs.setViewState({ dimensionGroupNumber: pinned ? 2 : undefined });
      const pt = assign({ source: 'pt' }, ids('pt'));
      lastCall().commit();
      await pt;
      cs.setViewState({ dimensionGroupNumber: 3 });
      const back = assign({ source: 'ct' }, ids('ct'));
      lastCall().commit();
      await back;
      expect(cs.getViewState().dimensionGroupNumber).toBe(pinned ? 2 : undefined);
      expect(reference.dimensionGroupNumber).toBe(2);
    }
  );

  it('honours an initial 4D reference on a fresh source', async () => {
    const { assign, lastCall, cs } = await readingCT();
    cs.setViewState({ dimensionGroupNumber: 1 });
    const pt = assign(
      {
        source: 'pt',
        view: {
          initialViewReference: { displaySetId: 'pt', sliceIndex: 5, dimensionGroupNumber: 3 },
        },
      },
      ids('pt')
    );
    lastCall().commit();
    await pt;
    expect(cs.getViewState().dimensionGroupNumber).toBe(3);
  });

  it('starts another series where its request says: its slice, plane, rotation, flips and display area', async () => {
    const { assign, lastCall, cs } = await readingCT();
    cs.setViewState(READER_VIEW);
    const reference = { displaySetId: 'mr', sliceIndex: 4 };
    const displayArea = { imageArea: [0.8, 0.8], storeAsInitialCamera: true };

    const opened = assign(
      {
        source: 'mr',
        view: {
          orientation: 'sagittal',
          initialViewReference: reference,
          rotation: 90,
          flipVertical: true,
          displayArea,
        },
      },
      ids('mr')
    );
    expect(lastCall().entries[0].options).toEqual({
      role: 'source',
      orientation: Enums.OrientationAxis.SAGITTAL,
      initialViewReference: reference,
    });
    lastCall().commit();

    await expect(opened).resolves.toMatchObject({ status: 'committed' });
    expect(cs.getViewReference()).toEqual(reference);
    expect(cs.viewState).toMatchObject({
      orientation: Enums.OrientationAxis.SAGITTAL,
      anchorCanvas: [0.5, 0.5],
      scale: [1, 1],
      rotation: 90,
      flipHorizontal: false,
      flipVertical: true,
      displayArea,
    });
    expect(cs.viewState.anchorWorld).toBeUndefined();
  });

  it('opens a fusion of other series fitted, with the looks of its layers', async () => {
    const { assign, lastCall, cs } = await readingCT();
    cs.setViewState(READER_VIEW);

    const fused = assign({ source: 'mr', layers: [PT] }, ids('mr', 'pt'));
    lastCall().commit();

    await expect(fused).resolves.toMatchObject({ status: 'committed' });
    expectFreshFraming(cs);
    expect(cs.getDisplaySetAppearance('pt')).toEqual(PT.appearance);
  });

  it('keeps the framing when the pane mounts the same series again, as entering MPR does', async () => {
    const { assign, lastCall, cs, viewport } = await readingCT();
    cs.setViewState(READER_VIEW);
    log.length = 0;

    const mpr = assign(
      { source: 'ct' },
      {
        presentationIds: { positionPresentationId: 'axial&ct&0', lutPresentationId: 'mpr&ct&0' },
        orientation: 'axial',
        initialImageOptions: { preset: 'middle' },
      }
    );
    expect(viewport().calls).toHaveLength(2);
    lastCall().commit();

    await expect(mpr).resolves.toMatchObject({ status: 'committed' });
    expect(cs.viewState).toMatchObject({
      ...READER_VIEW,
      orientation: Enums.OrientationAxis.AXIAL,
    });
    expect(viewWrites()).toEqual([]);
  });

  it.each([true, false])(
    'only carries a PET window across reloads with the same units (fusion %s)',
    async fusion => {
      const { service, viewport, lastCall, element } = setup();
      const pt = { displaySetInstanceUID: 'pt', Modality: 'PT', imageIds: ['test:pet'] };
      const ct = { displaySetInstanceUID: 'ct', Modality: 'CT', imageIds: ['test:ct'] };
      const options = { voiInverted: true };
      let scale = 0.003;
      const provider = (type: string, imageId: string) =>
        type === 'scalingModule' && imageId === 'test:pet' ? { suvbw: scale } : undefined;
      core.metaData.addProvider(provider, 10000);
      const input = {
        content: { viewportId: 'vp', source: fusion ? 'ct' : 'pt', layers: fusion ? [PT] : [] },
        viewportOptions: ids(fusion ? 'ct' : 'pt'),
        displaySets: (fusion ? [ct, pt] : [pt]) as never,
        displaySetOptions: fusion ? [{}, options] : [options],
      };
      const ptAppearance = () => lastCall().entries[fusion ? 1 : 0].options.appearance;
      const commit = async (done: Promise<unknown>) => {
        lastCall().commit();
        await done;
      };
      try {
        await commit(service.mount('vp', input));
        expect(ptAppearance()).not.toHaveProperty('voiRange');
        const readerWindow = { lower: 1, upper: 13 };
        viewport().setDisplaySetAppearance('pt', { voiRange: readerWindow, opacity: 0.36 });
        if (fusion) {
          viewport().setDisplaySetAppearance('ct', { voiRange: { lower: -150, upper: 250 } });
        }
        scale = 0.004;
        await commit(service.reloadDisplaySet('pt'));
        expect(ptAppearance()).toMatchObject({ voiRange: readerWindow, opacity: 0.36 });
        scale = undefined;
        await commit(service.reloadDisplaySet('pt'));
        expect(ptAppearance()).not.toHaveProperty('voiRange');
        expect(ptAppearance()).toMatchObject({ invert: true, opacity: 0.36 });
        if (fusion) {
          expect(lastCall().entries[0].options.appearance).toMatchObject({
            voiRange: { lower: -150, upper: 250 },
          });
        }
        viewport().setDisplaySetAppearance('pt', { voiRange: { lower: 0, upper: 4600 } });
        service.detachElement('vp');
        scale = 0.002;
        service.attachElement('vp', element);
        await commit(service.mount('vp', input));
        expect(ptAppearance()).not.toHaveProperty('voiRange');
        expect(ptAppearance()).toMatchObject({ invert: true, opacity: 0.36 });
      } finally {
        core.metaData.removeProvider(provider);
      }
    }
  );

  it('keeps the live view of a series whose data changed when the pane mounts it again', async () => {
    const { services, lastCall, cs } = await readingCT();
    cs.setViewState(READER_VIEW);
    const live = cs.getViewFraming();
    const invalidate = services.displaySetService.subscribe.mock.calls[0][1];
    log.length = 0;

    invalidate({ displaySetInstanceUID: 'ct', change: 'reload' });
    expect(lastCall().entries[0]).toMatchObject({
      displaySetId: 'ct',
      options: { initialViewReference: { displaySetId: 'ct', sliceIndex: 60 } },
    });
    lastCall().commit();
    await flush();

    expect(cs.getViewFraming()).toEqual(live);
    expect(viewWrites()).toEqual([]);
  });

  it('starts the newest series at its own view when an older request commits another series first', async () => {
    const { assign, viewport, cs } = await readingCT();
    cs.setViewState(READER_VIEW);

    const mr = assign({ source: 'mr' }, ids('mr'));
    const pt = assign({ source: 'pt' }, ids('pt'));
    const [, mrCall, ptCall] = viewport().calls;
    // The older call had loaded, so Cornerstone finishes its commit first.
    mrCall.commit();
    await expect(mr).resolves.toMatchObject({ status: 'superseded' });
    ptCall.commit();

    await expect(pt).resolves.toMatchObject({ status: 'committed' });
    expectFreshFraming(cs);
  });

  it('brings a series back as the reader left it when an older request for another series commits in between', async () => {
    const { assign, viewport, cs } = await readingCT();
    cs.setViewState(READER_VIEW);
    const left = cs.getViewFraming();

    const mr = assign({ source: 'mr' }, ids('mr'));
    const back = assign({ source: 'ct' }, ids('ct'));
    const [, mrCall, ctCall] = viewport().calls;
    mrCall.commit();
    await expect(mr).resolves.toMatchObject({ status: 'superseded' });
    ctCall.commit();

    await expect(back).resolves.toMatchObject({ status: 'committed' });
    expect(cs.getViewReference()).toEqual({ displaySetId: 'ct', sliceIndex: 60 });
    expect(cs.getViewFraming()).toEqual({ ...left, flipVertical: false });
  });

  it('leaves the view when another series fails to mount, and opens that series fitted on its retry', async () => {
    const { service, assign, lastCall, cs } = await readingCT();
    cs.setViewState(READER_VIEW);

    const failed = assign({ source: 'mr' }, ids('mr'));
    lastCall().fail(new Error('no imageIds'));
    await expect(failed).resolves.toMatchObject({ status: 'failed' });
    expect(cs.viewState).toMatchObject(READER_VIEW);

    const retry = service.retryMount('vp');
    lastCall().commit();
    await expect(retry).resolves.toMatchObject({ status: 'committed' });
    expectFreshFraming(cs);
  });

  it('opens a series fitted in a pane whose series another caller took off, as the viewport keeps its view state', async () => {
    const { assign, lastCall, cs } = await readingCT();
    cs.setViewState(READER_VIEW);
    cs.removeDisplaySet('ct');

    const opened = assign({ source: 'pt' }, ids('pt'));
    lastCall().commit();

    await expect(opened).resolves.toMatchObject({ status: 'committed' });
    expectFreshFraming(cs);
  });

  it('writes no framing for the first series of a viewport, nor for another family than planar', async () => {
    const { assign, lastCall } = setup();
    log.length = 0;

    for (const [source, viewportType] of [
      ['ct', 'planar'],
      ['ct', 'volume3d'],
      ['mr', 'volume3d'],
    ]) {
      const pending = assign({ source }, { viewportType });
      lastCall().commit();
      await expect(pending).resolves.toMatchObject({ status: 'committed' });
    }

    // A 3D viewport fits each new source by itself.
    expect(viewWrites()).toEqual([]);
  });
});

/**
 * The grid, the host and the service together: the real ViewportGridService
 * with the presentation ids of the extension, and a host that requests what
 * each render of the grid gives its pane, as OHIFCornerstoneViewport does.
 */
describe('grid, host and service', () => {
  const HANDLERS = {
    image: { handlerNames: ['image'] },
    pmap: { handlerNames: ['parametricMap'] },
  };
  const images = (prefix: string) =>
    Array.from({ length: 100 }, (_, index) => ({ imageId: `${prefix}:${index}` }));

  function viewer() {
    const displaySets = new Map<string, Record<string, unknown>>([
      [
        'ct',
        {
          displaySetInstanceUID: 'ct',
          Modality: 'CT',
          SOPClassHandlerId: 'image',
          FrameOfReferenceUID: 'for1',
          isReconstructable: true,
          images: images('ct'),
        },
      ],
      [
        'pt',
        {
          displaySetInstanceUID: 'pt',
          Modality: 'PT',
          SOPClassHandlerId: 'image',
          FrameOfReferenceUID: 'for1',
          isReconstructable: true,
          images: images('pt'),
        },
      ],
      [
        'pmap',
        {
          displaySetInstanceUID: 'pmap',
          Modality: 'PMAP',
          SOPClassHandlerId: 'pmap',
          referencedDisplaySetInstanceUID: 'ct',
          FrameOfReferenceUID: 'for1',
          isReconstructable: true,
          isLoaded: false,
          load: () => Promise.resolve(),
        },
      ],
      [
        'seg',
        {
          displaySetInstanceUID: 'seg',
          Modality: 'SEG',
          isLoaded: true,
          load: () => Promise.resolve(),
          getInitialView: () => ({ initialImageIdIndex: 14 }),
        },
      ],
    ]);
    const loads = new Map<string, () => void>();
    const services: Record<string, unknown> = {
      displaySetService: {
        extensionManager: { getModuleEntry: id => HANDLERS[id] },
        getDisplaySetByUID: id => displaySets.get(id),
        requireRegisteredDisplaySet: id => displaySets.get(id),
        resolveReferences: jest.fn(async id => (['pmap', 'seg'].includes(id) ? ['ct'] : [])),
        load: jest.fn(
          (id: string) =>
            new Promise<void>(resolve =>
              loads.set(id, () => {
                displaySets.get(id).isLoaded = true;
                resolve();
              })
            )
        ),
        subscribe: jest.fn(() => ({ unsubscribe: jest.fn() })),
        EVENTS: { DISPLAY_SET_UPDATED: 'invalidated' },
      },
      hangingProtocolService: {
        getViewportsRequireUpdate: (viewportId, displaySetInstanceUID) => [
          { viewportId, displaySetInstanceUIDs: [displaySetInstanceUID] },
        ],
      },
      customizationService: { getCustomization: () => undefined },
      toolGroupService: {
        addViewportToToolGroup: jest.fn(),
        removeViewportFromToolGroup: jest.fn(),
      },
      syncGroupService: {
        connectViewport: jest.fn(),
        disconnectViewport: jest.fn(),
      },
    };
    const grid = new ViewportGridService({ servicesManager: { services } as never });
    services.viewportGridService = grid;
    grid.addPresentationIdProvider(
      'positionPresentationId',
      usePositionPresentationStore.getState().getPresentationId
    );
    grid.addPresentationIdProvider(
      'lutPresentationId',
      useLutPresentationStore.getState().getPresentationId
    );
    const service = new CornerstoneViewportService({ services } as never);
    grid.setViewReader((viewportId, id) => service.getPaneView(viewportId, id));

    /** What the host of a pane asks for on a render of the grid. */
    const render = (viewportId = 'vp') => {
      const pane = grid.getViewportState(viewportId);
      return service.mount(viewportId, {
        content: pane.content,
        displaySets: pane.displaySetInstanceUIDs.map(id => displaySets.get(id)) as never,
        viewportOptions: pane.viewportOptions,
        displaySetOptions: pane.displaySetOptions as never,
      });
    };

    grid.setLayout({
      numRows: 1,
      numCols: 1,
      findOrCreateViewport: () => ({
        viewportOptions: { viewportId: 'vp', viewportType: 'planar' },
        displaySetInstanceUIDs: ['ct'],
      }),
    });
    service.attachElement('vp', document.createElement('div'));
    const cs = () => core.__fakes.FakeEngine.current.getViewport('vp');
    return { grid, service, services, render, loads, cs };
  }

  async function readingCTInGrid() {
    const scene = viewer();
    const first = scene.render();
    scene.cs().calls[0].commit();
    await first;
    scene.cs().setViewReference({ displaySetId: 'ct', sliceIndex: 60 });
    scene.cs().setViewFraming({ zoom: 2 });
    log.length = 0;
    return scene;
  }

  it('keeps the slice the reader is on when the overlay menu adds an image layer and takes it off', async () => {
    const { grid, render, cs } = await readingCTInGrid();
    const position = () =>
      grid.getViewportState('vp').viewportOptions.presentationIds.positionPresentationId;
    const before = position();

    // What layerCommands.addDisplaySetAsLayer does for an image display set.
    grid.update('vp', {
      layers: [{ displaySetId: 'pt', appearance: { colormap: { name: 'hsv' }, opacity: 0.5 } }],
    });
    const added = render();
    cs().adds[0].commit();
    await expect(added).resolves.toMatchObject({ status: 'committed' });
    expect(
      cs()
        .getDisplaySets()
        .map(entry => entry.displaySetId)
    ).toEqual(['ct', 'pt']);
    expect(cs().getViewReference()).toEqual({ displaySetId: 'ct', sliceIndex: 60 });
    expect(position()).toBe(before);

    // Fused, the reader moves on; then removeDisplaySetLayer.
    cs().setViewReference({ displaySetId: 'ct', sliceIndex: 80 });
    grid.update('vp', { layers: [] });
    await expect(render()).resolves.toMatchObject({ status: 'committed' });
    expect(
      cs()
        .getDisplaySets()
        .map(entry => entry.displaySetId)
    ).toEqual(['ct']);
    expect(cs().getViewReference()).toEqual({ displaySetId: 'ct', sliceIndex: 80 });
    expect(cs().getViewFraming()).toEqual({ zoom: 2 });
    expect(mounts()).toEqual([]);
  });

  it('adds a parametric map at the slice the reader is on when its load ends', async () => {
    const { grid, render, loads, cs } = await readingCTInGrid();
    const pane = grid.get('vp');
    const opened = grid.open('vp', 'pmap', {
      share: 'compatible',
      source: pane.source,
      view: pane.view ?? {},
      access: 'view',
      editing: true,
    });
    await flush();
    // Not loaded yet: the pane shows what it showed.
    await expect(render()).resolves.toMatchObject({ status: 'unchanged' });

    cs().setViewReference({ displaySetId: 'ct', sliceIndex: 70 });
    loads.get('pmap')();
    await flush();
    const added = render();
    expect(cs().adds.map(add => add.displaySetId)).toEqual(['pmap']);
    cs().adds[0].commit();
    await expect(added).resolves.toMatchObject({ status: 'committed' });
    await expect(opened).resolves.toMatchObject({ status: 'opened' });
    expect(cs().getViewReference()).toEqual({ displaySetId: 'ct', sliceIndex: 70 });
    expect(mounts()).toEqual([]);
  });

  it('opens a series from its thumbnail fitted, and brings the first one back as the reader left it', async () => {
    const { grid, render, cs } = await readingCTInGrid();
    cs().setViewState({
      rotation: 90,
      flipHorizontal: true,
      anchorWorld: [5, 5, 5],
      anchorCanvas: [0.75, 0.25],
    });
    const left = cs().getViewFraming();

    // A double click on the thumbnail of the PT.
    await expect(grid.open('vp', 'pt')).resolves.toMatchObject({ status: 'opened' });
    const opened = render();
    cs().calls.at(-1).commit();
    await expect(opened).resolves.toMatchObject({ status: 'committed' });
    expect(cs().getViewReference()).toMatchObject({ displaySetId: 'pt' });
    expect(cs().getViewFraming()).toEqual({
      zoom: 1,
      pan: [0, 0],
      rotation: 0,
      flipHorizontal: false,
      flipVertical: false,
    });

    // Then on the thumbnail of the CT.
    await expect(grid.open('vp', 'ct')).resolves.toMatchObject({ status: 'opened' });
    const back = render();
    cs().calls.at(-1).commit();
    await expect(back).resolves.toMatchObject({ status: 'committed' });
    expect(cs().getViewReference()).toEqual({ displaySetId: 'ct', sliceIndex: 60 });
    expect(cs().getViewFraming()).toEqual({ ...left, flipVertical: false });
  });

  it('closes findings on the same images at the slice the reader left, without a mount', async () => {
    const { grid, render, cs } = await readingCTInGrid();
    await grid.open('vp', 'seg');
    await expect(render()).resolves.toMatchObject({ status: 'committed' });
    // The first image that contains a finding.
    expect(cs().getViewReference()).toEqual({ referencedImageId: 'ct:14' });
    cs().setViewReference({ displaySetId: 'ct', sliceIndex: 22 });

    grid.close('vp');
    await expect(render()).resolves.toMatchObject({ status: 'committed' });
    expect(cs().getViewReference()).toEqual({ displaySetId: 'ct', sliceIndex: 60 });
    expect(cs().getViewFraming()).toEqual({ zoom: 2 });
    expect(mounts()).toEqual([]);

    // Findings from the overlay menu do not move the reader, nor does closing them.
    await grid.open('vp', 'seg', { add: true, source: 'ct', view: {} });
    await render();
    cs().setViewReference({ displaySetId: 'ct', sliceIndex: 33 });
    grid.close('vp');
    await render();
    expect(cs().getViewReference()).toEqual({ displaySetId: 'ct', sliceIndex: 33 });
    expect(mounts()).toEqual([]);
  });

  it('closes findings on other images at the slice, framing and window the reader left', async () => {
    const { grid, render, cs } = await readingCTInGrid();
    await grid.open('vp', 'pt');
    const opened = render();
    cs().calls.at(-1).commit();
    await opened;
    cs().setViewReference({ displaySetId: 'pt', sliceIndex: 7 });
    cs().setViewFraming({ zoom: 3 });
    cs().setDisplaySetAppearance('pt', { voiRange: { lower: 0, upper: 9 } });

    await grid.open('vp', 'seg');
    const findings = render();
    cs().calls.at(-1).commit();
    await findings;
    expect(cs().getDisplaySets()[0].displaySetId).toBe('ct');

    grid.close('vp');
    const back = render();
    cs().calls.at(-1).commit();
    await expect(back).resolves.toMatchObject({ status: 'committed' });
    expect(cs().getViewReference()).toEqual({ displaySetId: 'pt', sliceIndex: 7 });
    expect(cs().getViewFraming()).toMatchObject({ zoom: 3 });
    expect(cs().getDisplaySetAppearance('pt')).toEqual({ voiRange: { lower: 0, upper: 9 } });
  });

  it('edits what was open in place once it is loaded, also after a layout change', async () => {
    const { grid, service, render, cs } = await readingCTInGrid();
    await grid.open('vp', 'seg');
    await render();
    expect(grid.get('vp').opened).toBe('seg');
    cs().setViewReference({ displaySetId: 'ct', sliceIndex: 22 });
    log.length = 0;

    // What the loadOpened command asks once Cornerstone unlocked the segmentation.
    tools.__fakes.segmentations.add('seg');
    grid.keepReview('vp', 'seg', { access: 'edit', activeSegmentationId: 'seg' });
    expect(grid.get('vp').opened).toBeUndefined();
    await expect(render()).resolves.toMatchObject({ status: 'committed' });

    const settings = () =>
      Object.assign(
        {},
        ...log
          .filter(entry => entry.startsWith('configure:vp:'))
          .map(entry => JSON.parse(entry.slice('configure:vp:'.length)))
      );
    const editable = {
      collections: { default: 'edit', seg: 'edit' },
      editing: true,
      activeSegmentationId: 'seg',
    };
    expect(settings()).toEqual(editable);
    // The same images at the slice the reader is on.
    expect(cs().getViewReference()).toEqual({ displaySetId: 'ct', sliceIndex: 22 });
    expect(mounts()).toEqual([]);

    service.detachElement('vp');
    log.length = 0;
    service.attachElement('vp', document.createElement('div'));
    const mounted = render();
    cs().calls.at(-1).commit();
    await mounted;
    expect(settings()).toEqual(editable);
  });

  it('keeps the groups that a plugin joined or left through a layout change', async () => {
    const { grid, service, services, render, cs } = viewer();
    const sync = new SyncGroupService({ services } as never);
    Object.assign(services, { syncGroupService: sync, cornerstoneViewportService: service });
    const joined = () => sync.getSynchronizersForViewport('vp').map(({ id }) => id);
    const layout = async (numCols: number) => {
      service.detachElement('vp');
      expect(joined()).toEqual([]);
      grid.resizeLayout({ numRows: 1, numCols, createViewport: () => ({}) });
      service.attachElement('vp', document.createElement('div'));
      const mounted = render();
      cs().calls.at(-1).commit();
      await mounted;
    };
    await layout(1);
    toggleSynchronization(services as never, { type: 'voi' });
    await render();
    expect(joined()).toEqual(['VOI_SYNC_CT']);

    const engineId = service.getRenderingEngine().id;
    const group = { type: 'zoomPan', id: 'mine' };
    sync.addViewportToSyncGroup('vp', engineId, group);
    expect(joined()).toEqual(['VOI_SYNC_CT', 'mine']);
    await layout(2);
    expect(joined()).toEqual(['VOI_SYNC_CT', 'mine']);

    // As the VOI toggle of 3.14 does it, by the id of the synchronizer.
    sync.removeViewportFromSyncGroup('vp', engineId, 'VOI_SYNC_CT');
    expect(joined()).toEqual(['mine']);
    await render();
    await layout(1);
    expect(joined()).toEqual(['mine']);
    expect(grid.getViewportState('vp').viewportOptions.syncGroups).toEqual([group]);
    sync.destroy();
  });

  it('reads the view of a pane only for the series that it shows', async () => {
    const { service, cs } = await readingCTInGrid();
    expect(service.getPaneView('vp', 'pt')).toBeUndefined();
    expect(service.getPaneView('missing', 'ct')).toBeUndefined();
    const view = service.getPaneView('vp', 'ct');
    expect(view).toEqual({ initialViewReference: { displaySetId: 'ct', sliceIndex: 60 } });
    // A copy, which the live view does not change.
    expect(view.initialViewReference).not.toBe(cs().getViewReference());
  });

  it('does not mount a failed pane again on the renders of the grid', async () => {
    const { grid, service, render, cs } = viewer();
    const first = render();
    cs().calls[0].fail(new Error('out of memory'));
    await expect(first).resolves.toMatchObject({ status: 'failed' });

    grid.setActiveViewportId('vp');
    await render();
    grid.update('vp', { display: { editing: false } });
    await expect(render()).resolves.toMatchObject({ status: 'failed' });
    expect(cs().calls).toHaveLength(1);

    const retried = service.retryMount('vp');
    cs().calls[1].commit();
    await expect(retried).resolves.toMatchObject({ status: 'committed' });
  });
});
