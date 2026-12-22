/**
 * A SEG, an RTSTRUCT or an SR from its open to its end: it belongs to the pane
 * that opened it, closing it returns the pane to what it showed before, and
 * loading it makes the same object an ordinary one of the viewer.
 */
import ViewportGridService from './ViewportGridService';

const flush = () => new Promise(resolve => setTimeout(resolve, 0));

const HANDLERS = {
  image: 'image',
  seg: 'segmentation',
  rt: 'rtStructureSet',
  sr: 'structuredReport',
  pmap: 'parametricMap',
};

const image = (id: string, frame: string) => ({
  displaySetInstanceUID: id,
  Modality: 'CT',
  SOPClassHandlerId: 'image',
  FrameOfReferenceUID: frame,
  isReconstructable: true,
});

const findings = (id: string, handler: 'seg' | 'rt' | 'sr' | 'pmap') => ({
  displaySetInstanceUID: id,
  Modality: { seg: 'SEG', rt: 'RTSTRUCT', sr: 'SR', pmap: 'PMAP' }[handler],
  SOPClassHandlerId: handler,
  isImagingMeasurementReport: handler === 'sr',
  isLoaded: true,
  load: () => Promise.resolve(),
});

/** What each object references. `other` is a series that no finding is on. */
const REFERENCES: Record<string, string[]> = {
  seg: ['ct'],
  seg2: ['ct'],
  rt: ['ct'],
  segOfMr: ['mr'],
  sr: ['ct', 'mr'],
  map: ['other'],
  ctMap: ['ct'],
};

const PLANES = ['axial', 'sagittal', 'coronal'];

function setup() {
  const displaySets = new Map<string, Record<string, unknown>>(
    [
      image('ct', 'frame'),
      // Another reconstruction in the frame of `ct`, as the AC256 of the PET/CT phantom.
      image('ac', 'frame'),
      image('mr', 'frame-mr'),
      image('other', 'frame-other'),
      findings('seg', 'seg'),
      findings('seg2', 'seg'),
      findings('segOfMr', 'seg'),
      findings('rt', 'rt'),
      findings('sr', 'sr'),
      findings('map', 'pmap'),
      findings('ctMap', 'pmap'),
    ].map(row => [row.displaySetInstanceUID, row])
  );
  const loads = new Map<string, { signal: AbortSignal; finish: () => void; fail: () => void }>();
  let removed: (event: { displaySetInstanceUIDs: string[] }) => void;
  const displaySetService = {
    EVENTS: { DISPLAY_SETS_REMOVED: 'removed', DISPLAY_SETS_ADDED: 'added' },
    subscribe: (event: string, callback: typeof removed) => {
      if (event === 'removed') {
        removed = callback;
      }
      return { unsubscribe: () => undefined };
    },
    extensionManager: {
      getModuleEntry: (id: string) => ({ handlerNames: [HANDLERS[id]] }),
    },
    getDisplaySetByUID: (id: string) => displaySets.get(id),
    resolveReferences: async (id: string) => REFERENCES[id] ?? [],
    load: jest.fn(
      (id: string, { signal }: { signal: AbortSignal }) =>
        new Promise<void>((resolve, reject) => {
          loads.set(id, {
            signal,
            finish: () => {
              displaySets.get(id).isLoaded = true;
              resolve();
            },
            fail: () => reject(new Error('decode failed')),
          });
        })
    ),
  };
  const hangingProtocolService = {
    // An MPR shows one series in its three planes. Other panes are on their own.
    getViewportsRequireUpdate: (viewportId: string, id: string, isProtocol: boolean) =>
      (isProtocol && PLANES.includes(viewportId) ? PLANES : [viewportId]).map(each => ({
        viewportId: each,
        displaySetInstanceUIDs: [id],
      })),
  };
  const service = new ViewportGridService({
    servicesManager: {
      services: { displaySetService, hangingProtocolService },
    } as unknown as AppTypes.ServicesManager,
  });
  service.onModeEnter();
  return {
    service,
    displaySets,
    displaySetService,
    loads,
    unload: (id: string) => Object.assign(displaySets.get(id), { isLoaded: false }),
    /** The catalog releases the data of the rows that it drops. */
    remove: (...ids: string[]) => {
      ids.forEach(id => {
        Object.assign(displaySets.get(id), { isLoaded: false });
        displaySets.delete(id);
      });
      removed({ displaySetInstanceUIDs: ids });
    },
    /** A row with unsaved edits keeps its data when it leaves the catalog. */
    removeEdited: (id: string) => {
      displaySets.delete(id);
      removed({ displaySetInstanceUIDs: [id] });
    },
  };
}

type Service = ViewportGridService;

function layout(
  service: Service,
  panes: Record<string, string[]>,
  isHangingProtocolLayout = false
) {
  const ids = Object.keys(panes);
  service.setLayout({
    numRows: 1,
    numCols: ids.length,
    isHangingProtocolLayout,
    findOrCreateViewport: position => ({
      viewportOptions: { viewportId: ids[position], viewportType: 'planar' },
      displaySetInstanceUIDs: panes[ids[position]],
    }),
  });
}

/** What the pane shows by itself, as the host and Cornerstone get it. */
const shown = (service: Service, id: string) => {
  const { assignment, displaySetInstanceUIDs, displaySetOptions, viewportOptions } =
    service.getViewportState(id);
  return { assignment, displaySetInstanceUIDs, displaySetOptions, viewportOptions };
};

const collectionsOf = (service: Service, id: string) =>
  Object.keys(service.get(id).display?.collections ?? {}).filter(
    each => each !== 'default' && service.get(id).display.collections[each] !== 'hide'
  );

/** What the Load of a SEG that the reader can edit does in the grid. */
const loadToEdit = (service: Service, viewportId: string, id: string) =>
  service.keepReview(viewportId, id, { access: 'edit', activeSegmentationId: id });

describe('closing a review', () => {
  it('returns to another series with its layers, findings policy, plane and options', async () => {
    const { service } = setup();
    layout(service, { left: ['ct'], right: ['ct'] });
    await service.open('left', 'other');
    service.update('left', {
      syncGroups: ['pan'],
      layers: [{ displaySetId: 'map', appearance: { opacity: 0.3 } }],
      view: { orientation: 'sagittal' },
      display: { collections: { mine: 'edit' }, drawTo: 'mine', scope: { default: {} } },
    });
    const before = shown(service, 'left');
    const right = service.get('right');

    await service.open('left', 'seg');
    expect(service.get('left')).toMatchObject({ source: 'ct', opened: 'seg' });
    expect(service.get('left').layers).toBeUndefined();

    expect(service.close('left')).toBe(true);
    expect(shown(service, 'left')).toEqual(before);
    expect(service.get('left').layers).toEqual(before.assignment.layers);
    expect(service.getViewportState('left').reviewId).toBeUndefined();
    expect(service.get('left')?.opened).toBeUndefined();
    expect(service.get('right')).toBe(right);
    expect(service.close('left')).toBe(false);
  });

  it('returns to the slice that the reader left when the images stay the same', async () => {
    const { service, unload, loads, displaySets } = setup();
    let slice = 60;
    const read = jest.fn((viewportId: string, displaySetId: string) => ({
      initialViewReference: { viewportId, displaySetId, sliceIndex: slice },
    }));
    service.setViewReader(read as never);
    layout(service, { left: ['ct'], right: ['ct'] });
    unload('seg');
    displaySets.get('seg').getInitialView = () => ({ initialImageIdIndex: 14 });

    const opening = service.open('left', 'seg');
    await flush();
    // The reader reads on until the findings are there.
    slice = 72;
    loads.get('seg').finish();
    await opening;
    expect(service.get('left').view).toEqual({ initialImageIdIndex: 14 });

    slice = 15;
    service.close('left');
    expect(service.get('left')).toEqual({
      viewportId: 'left',
      source: 'ct',
      view: { initialViewReference: { viewportId: 'left', displaySetId: 'ct', sliceIndex: 72 } },
    });
    expect(service.get('right')).toEqual({ viewportId: 'right', source: 'ct' });
  });

  it('returns to the slice of the open when the reader scrolled through the review', async () => {
    const { service } = setup();
    let slice = 60;
    service.setViewReader(() => ({ initialViewReference: { sliceIndex: slice } }) as never);
    layout(service, { left: ['ct'] });
    await service.open('left', 'seg');
    slice = 75;
    service.close('left');
    expect(service.get('left').view).toEqual({
      initialViewReference: { sliceIndex: 60 },
    });
  });

  it('keeps the images when the pane has nothing to return to', async () => {
    const { service } = setup();
    // An empty pane, and a pane that the layout opened with the findings.
    layout(service, { empty: [], listed: ['seg'] });
    await service.open('empty', 'seg');
    await flush();
    for (const id of ['empty', 'listed']) {
      expect(service.get(id)?.opened).toBe('seg');
      service.close(id);
      expect(service.get(id)).toEqual({ viewportId: id, source: 'ct' });
    }

    // Closing goes past the findings that the layout opened, too.
    layout(service, { listed: ['seg'] });
    await flush();
    await service.open('listed', 'rt');
    service.close('listed');
    expect(service.get('listed')).toEqual({ viewportId: 'listed', source: 'ct' });
  });

  it('returns with the presentation that the pane had', async () => {
    const { service } = setup();
    let count = 0;
    service.addPresentationIdProvider('positionPresentationId', () => `position-${count++}`);
    layout(service, { left: ['other'] });
    const ids = () => service.getViewportState('left').viewportOptions.presentationIds;
    const before = ids();
    await service.open('left', 'seg');
    expect(ids()).not.toEqual(before);
    service.close('left');
    expect(ids()).toEqual(before);
  });

  it.each([
    ['on the same images', ['seg', 'rt', 'seg2']],
    ['on other images', ['seg', 'segOfMr', 'rt']],
    ['of the same object', ['seg', 'seg', 'seg']],
  ])('returns past every review that took the place of another %s', async (_, ids) => {
    const { service } = setup();
    layout(service, { left: ['other'], right: ['ct'] });
    const before = shown(service, 'left');
    for (const id of ids) {
      await service.open('left', id);
      // One review at a time: what it replaced is no longer drawn.
      expect(collectionsOf(service, 'left')).toEqual([id]);
    }
    service.close('left');
    expect(shown(service, 'left')).toEqual(before);
    // And again, from the start.
    await service.open('left', ids[0]);
    expect(service.get('left')?.opened).toBe(ids[0]);
    service.close('left');
    expect(shown(service, 'left')).toEqual(before);
  });

  it('takes findings from the overlay menu off one at a time, last first', async () => {
    const { service } = setup();
    layout(service, { left: ['ct'], right: ['ct'] });
    const before = shown(service, 'left');
    await service.open('left', 'seg', { source: 'ct', view: {}, add: true });
    const one = shown(service, 'left');
    await service.open('left', 'rt', { source: 'ct', view: {}, add: true });
    expect(collectionsOf(service, 'left')).toEqual(['seg', 'rt']);
    expect(service.get('left').display.editing).toBeUndefined();
    expect(collectionsOf(service, 'right')).toEqual([]);

    service.close('left');
    expect(shown(service, 'left')).toEqual(one);
    expect(service.get('left')?.opened).toBe('seg');
    service.close('left');
    expect(shown(service, 'left')).toEqual(before);
  });

  it('skips findings that the reader removed from under the ones it closes', async () => {
    const { service } = setup();
    layout(service, { left: ['ct'] });
    await service.open('left', 'seg', { source: 'ct', view: {}, add: true });
    await service.open('left', 'rt', { source: 'ct', view: {}, add: true });
    service.setCollectionAccess('left', 'seg', 'hide');
    service.close('left');
    expect(service.get('left')?.opened).toBeUndefined();
    expect(collectionsOf(service, 'left')).toEqual([]);
  });

  it('goes on with the findings below the ones that the reader removes', async () => {
    const { service } = setup();
    layout(service, { left: ['other'] });
    const before = shown(service, 'left');
    await service.open('left', 'seg');
    await service.open('left', 'rt', { source: 'ct', view: {}, add: true });
    service.setCollectionAccess('left', 'rt', 'hide');
    expect(service.get('left')?.opened).toBe('seg');
    expect(service.get('left').display.editing).toBe(false);
    service.close('left');
    expect(shown(service, 'left')).toEqual(before);
  });

  it('returns past a review that the reader removed from under added findings', async () => {
    const { service } = setup();
    layout(service, { left: ['other'] });
    const before = shown(service, 'left');
    await service.open('left', 'seg');
    await service.open('left', 'rt', { source: 'ct', view: {}, add: true });
    service.setCollectionAccess('left', 'seg', 'hide');
    service.close('left');
    expect(shown(service, 'left')).toEqual(before);
  });

  it('keeps the review below findings that were closed in another layout', async () => {
    const { service } = setup();
    layout(service, { left: ['other'] });
    await service.open('left', 'seg');
    await service.open('left', 'rt', { source: 'ct', view: {}, add: true });
    const saved = service.captureLayout();
    service.close('left');
    const below = service.get('left');
    service.restoreLayout(saved);
    expect(service.get('left')).toEqual(below);
    expect(service.get('left')?.opened).toBe('seg');
  });

  it('leaves the images alone when the reader opens their series', async () => {
    const { service } = setup();
    layout(service, { left: ['ct'] });
    await service.open('left', 'seg');
    await service.open('left', 'rt', { source: 'ct', view: {}, add: true });
    await service.open('left', 'ct');
    expect(service.get('left')).toEqual({ viewportId: 'left', source: 'ct' });
  });

  it('leaves findings added over a review before the review itself', async () => {
    const { service } = setup();
    layout(service, { left: ['other'] });
    const before = shown(service, 'left');
    await service.open('left', 'seg');
    await service.open('left', 'rt', { source: 'ct', view: {}, add: true });
    service.close('left');
    expect(service.get('left')).toMatchObject({
      source: 'ct',
      opened: 'seg',
      display: { editing: false },
    });
    service.close('left');
    expect(shown(service, 'left')).toEqual(before);
  });

  it('returns to the findings that the pane had from the overlay menu', async () => {
    const { service } = setup();
    layout(service, { left: ['ct'] });
    await service.open('left', 'seg', { source: 'ct', view: {}, add: true });
    const before = shown(service, 'left');
    await service.open('left', 'segOfMr');
    service.close('left');
    expect(shown(service, 'left')).toEqual(before);
    expect(service.get('left')?.opened).toBe('seg');
  });

  it('returns to the loaded findings that the pane edits, with their pen', async () => {
    const { service } = setup();
    layout(service, { left: ['ct'], right: ['ct'] });
    await service.open('left', 'seg');
    loadToEdit(service, 'left', 'seg');
    const before = shown(service, 'left');
    expect(before.assignment.display).toMatchObject({
      editing: true,
      activeSegmentationId: 'seg',
      collections: { seg: 'edit' },
    });
    // Findings on the same images, and on other ones.
    for (const id of ['rt', 'segOfMr']) {
      await service.open('left', id);
      expect(service.get('left').display).toMatchObject({ editing: false });
      expect(service.get('left').display.activeSegmentationId).toBeUndefined();
      service.close('left');
      expect(shown(service, 'left')).toEqual(before);
    }
  });

  it('returns to loaded findings with the ones that were added over them', async () => {
    const { service } = setup();
    layout(service, { left: ['ct'] });
    await service.open('left', 'seg');
    loadToEdit(service, 'left', 'seg');
    const loaded = shown(service, 'left');
    await service.open('left', 'rt', { source: 'ct', view: {}, add: true });
    const added = shown(service, 'left');
    expect(added.assignment.display).toMatchObject({ editing: true, activeSegmentationId: 'seg' });
    // A thumbnail takes the place of neither.
    await service.open('left', 'segOfMr');
    service.close('left');
    expect(shown(service, 'left')).toEqual(added);
    service.close('left');
    expect(shown(service, 'left')).toEqual(loaded);
    expect(service.close('left')).toBe(false);
  });

  it('keeps what is still open under or over findings that another pane loads', async () => {
    const { service } = setup();
    layout(service, { left: ['ct'], right: ['ct'] });
    await service.open('left', 'seg');
    await service.open('left', 'rt', { source: 'ct', view: {}, add: true });
    await service.open('right', 'seg');
    loadToEdit(service, 'right', 'seg');
    expect(service.get('left')).toMatchObject({
      opened: 'rt',
      display: { collections: { seg: 'edit', rt: 'view' }, editing: false },
    });

    // The SEG is no longer open there: one close is enough.
    service.close('left');
    expect(service.get('left').opened).toBeUndefined();
    expect(collectionsOf(service, 'left')).toEqual(['seg']);
  });

  it.each(['left', 'right'])(
    'stays on the images of findings that were loaded under the ones it closes (from %s)',
    async loader => {
      const { service } = setup();
      layout(service, { left: ['other'], right: ['ct'] });
      await service.open('left', 'seg');
      await service.open('left', 'rt', { source: 'ct', view: {}, add: true });
      const saved = service.captureLayout();
      await service.open('right', 'seg');
      loadToEdit(service, loader, 'seg');
      expect(service.get('left')).toMatchObject({ source: 'ct', opened: 'rt' });

      // Findings on other images take the place of neither.
      const before = shown(service, 'left');
      await service.open('left', 'segOfMr');
      service.close('left');
      expect(shown(service, 'left')).toEqual(before);

      service.close('left');
      const closed = service.get('left');
      expect(closed).toMatchObject({ source: 'ct', display: { collections: { seg: 'edit' } } });
      expect(closed.opened).toBeUndefined();
      service.restoreLayout(saved);
      expect(service.get('left').source).toBe('ct');
      expect(service.get('left').opened).toBeUndefined();
      expect(collectionsOf(service, 'left')).toEqual(['seg']);
    }
  );

  it('returns past findings that were loaded, and then left out of the pane', async () => {
    const { service } = setup();
    layout(service, { left: ['other'] });
    await service.open('left', 'seg');
    await service.open('left', 'rt', { source: 'ct', view: {}, add: true });
    loadToEdit(service, 'left', 'seg');
    service.setCollectionAccess('left', 'seg', 'hide');
    service.close('left');
    expect(service.get('left')).toEqual({ viewportId: 'left', source: 'other' });
  });

  it('keeps every plane on the images of findings that were loaded under the ones it closes', async () => {
    const { service } = setup();
    layout(service, Object.fromEntries(PLANES.map(plane => [plane, ['other']])), true);
    await service.open('axial', 'seg');
    await service.open('axial', 'rt', { source: 'ct', view: {}, add: true });
    service.keepReview('axial', 'seg');
    service.close('axial');
    expect(PLANES.map(plane => service.get(plane).source)).toEqual(['ct', 'ct', 'ct']);
    expect(PLANES.map(plane => collectionsOf(service, plane))).toEqual([['seg'], ['seg'], ['seg']]);
  });

  it('does not leave the images of findings that were loaded', async () => {
    const { service } = setup();
    layout(service, { left: ['other'] });
    await service.open('left', 'seg');
    loadToEdit(service, 'left', 'seg');
    await service.open('left', 'rt', { source: 'ct', view: {}, add: true });
    service.setCollectionAccess('left', 'seg', 'hide');
    service.close('left');
    expect(service.get('left').source).toBe('ct');
    expect(service.get('left')?.opened).toBeUndefined();
  });

  it('does not return to loaded findings that were deleted in the meantime', async () => {
    const { service } = setup();
    layout(service, { left: ['ct'] });
    await service.open('left', 'seg');
    loadToEdit(service, 'left', 'seg');
    await service.open('left', 'rt');
    service.forgetCollection('seg');
    service.close('left');
    expect(service.get('left')).toEqual({ viewportId: 'left', source: 'ct' });
  });

  it('stops a load that has not finished, which never brings the review back', async () => {
    const { service, unload, loads } = setup();
    layout(service, { left: ['other'], right: ['ct'] });
    const before = shown(service, 'left');
    unload('seg');
    const opening = service.open('left', 'seg');
    await flush();
    service.close('left');
    await expect(opening).resolves.toEqual({ status: 'aborted' });
    expect(loads.get('seg').signal.aborted).toBe(true);
    loads.get('seg').finish();
    await flush();
    expect(shown(service, 'left')).toEqual(before);
    expect(service.getLoadState('left')).toBeUndefined();
  });

  it('leaves an independent review of the same object, and its load, alone', async () => {
    const { service, unload, loads } = setup();
    layout(service, { left: ['other'], right: ['ct'] });
    unload('seg');
    const left = service.open('left', 'seg');
    const right = service.open('right', 'seg');
    await flush();
    const review = service.get('right');
    service.close('left');
    await left;
    expect(loads.get('seg').signal.aborted).toBe(false);
    loads.get('seg').finish();
    await expect(right).resolves.toMatchObject({ status: 'opened' });
    expect(service.get('right')).toEqual(review);
    expect(service.get('right')?.opened).toBe('seg');
  });

  it('returns the pane when the reader dismisses findings that did not load', async () => {
    const { service, unload, loads } = setup();
    layout(service, { left: ['other'] });
    const before = shown(service, 'left');
    unload('seg');
    const opening = service.open('left', 'seg');
    await flush();
    loads.get('seg').fail();
    await expect(opening).resolves.toMatchObject({ status: 'failed' });
    service.cancel('left');
    expect(shown(service, 'left')).toEqual(before);
    expect(service.getLoadState('left')).toBeUndefined();
  });

  it('returns to the first series after the review moved between the images of a report', async () => {
    const { service } = setup();
    layout(service, { left: ['other'], right: ['ct'] });
    const before = shown(service, 'left');
    await service.open('left', 'sr', { source: 'ct' });
    const { reviewId } = service.getViewportState('left');
    const view = { initialViewReference: { referencedImageId: 'mr:7' } };
    // The arrows of the report, then a click on a row of the measurement panel.
    await service.open('left', 'sr', { source: 'mr', view });
    expect(service.get('left')).toMatchObject({ source: 'mr', opened: 'sr', view });
    await service.open('left', 'ct', { collectionId: 'sr', view });
    expect(service.get('left')).toMatchObject({ source: 'ct', opened: 'sr', view });
    expect(service.getViewportState('left').reviewId).toBe(reviewId);
    service.close('left');
    expect(shown(service, 'left')).toEqual(before);
  });

  it('keeps the images when the earlier series left the study, and drops a removed layer', async () => {
    const { service, remove } = setup();
    layout(service, { left: ['other', 'map'], right: ['mr'] });
    await service.open('left', 'seg');
    await service.open('right', 'seg');
    remove('map', 'mr');
    service.close('left');
    service.close('right');
    expect(service.get('left')).toEqual({ viewportId: 'left', source: 'other' });
    expect(service.get('right')).toEqual({ viewportId: 'right', source: 'ct' });
  });

  it('keeps findings that an open shared by choice in the other panes', async () => {
    const { service } = setup();
    layout(service, { left: ['ct'], right: ['ct'], far: ['mr'] });
    await service.open('left', 'seg', { share: 'compatible' });
    const right = service.get('right');
    expect(collectionsOf(service, 'right')).toEqual(['seg']);
    // The panel offers to load them there too. Only the pane that opened them has the badge.
    expect(service.isReviewed('right', 'seg')).toBe(true);
    expect(service.get('right')?.opened).toBeUndefined();
    service.close('left');
    expect(collectionsOf(service, 'left')).toEqual([]);
    expect(service.get('left')?.opened).toBeUndefined();
    expect(service.get('right')).toEqual(right);
    // A pane that showed them before its own review shows them again.
    await service.open('right', 'seg');
    expect(service.get('right').opened).toBe('seg');
    service.close('right');
    expect(service.get('right')).toEqual(right);
  });
});

describe('closing a review across the panes of a protocol', () => {
  const mpr = (id: string) => Object.fromEntries(PLANES.map(plane => [plane, [id]]));
  const sources = (service: Service) => PLANES.map(plane => service.get(plane)?.source);

  it('returns every plane that the review moved to its images', async () => {
    const { service } = setup();
    layout(service, mpr('other'), true);
    service.update('coronal', { layers: [{ displaySetId: 'map' }] });
    const before = PLANES.map(plane => shown(service, plane));
    await service.open('axial', 'seg');
    expect(sources(service)).toEqual(['ct', 'ct', 'ct']);
    // Only the plane that opened the findings shows them.
    expect(PLANES.map(plane => collectionsOf(service, plane))).toEqual([['seg'], [], []]);
    // Another review on the same images moves no plane, and still returns them.
    await service.open('axial', 'rt');
    service.close('axial');
    expect(PLANES.map(plane => shown(service, plane))).toEqual(before);
    // One on other images moves them once more, and returns them to the first ones.
    await service.open('axial', 'seg');
    await service.open('axial', 'segOfMr');
    expect(sources(service)).toEqual(['mr', 'mr', 'mr']);
    service.close('axial');
    expect(PLANES.map(plane => shown(service, plane))).toEqual(before);
  });

  it('ends every projection when the reader opens the images in one of them', async () => {
    const { service } = setup();
    layout(service, { left: ['ct'] });
    await service.open('left', 'seg');
    const pane = service.captureLayout().viewports.get('left');
    const ids = ['one', 'two'];
    service.setLayout({
      numRows: 1,
      numCols: 2,
      isHangingProtocolLayout: true,
      findOrCreateViewport: position => ({
        viewportOptions: { viewportId: ids[position], viewportType: 'planar' },
        displaySetInstanceUIDs: ['ct'],
      }),
      origins: new Map(ids.map(id => [id, { pane, keepAddedLayers: false }])),
    });
    expect(ids.map(id => service.get(id)?.opened)).toEqual(['seg', 'seg']);
    await service.open('one', 'ct');
    for (const id of ids) {
      expect(service.get(id)).toEqual({ viewportId: id, source: 'ct' });
    }
  });

  it('leaves a plane that the reader has used since', async () => {
    const { service } = setup();
    layout(service, mpr('other'), true);
    await service.open('axial', 'seg');
    await service.open('sagittal', 'rt');
    service.update('coronal', { display: { activeSegmentationId: 'mine' } });
    service.close('axial');
    expect(sources(service)).toEqual(['other', 'ct', 'ct']);
    expect(service.get('sagittal')?.opened).toBe('rt');
    expect(service.get('coronal').display.activeSegmentationId).toBe('mine');
  });

  it('closes every projection of one review, and returns the pane it came from', async () => {
    const { service } = setup();
    layout(service, { left: ['other'], right: ['ct'] });
    const before = shown(service, 'left');
    await service.open('left', 'seg');
    await service.open('right', 'seg');
    const saved = service.captureLayout();
    const pane = saved.viewports.get('left');
    service.setLayout({
      numRows: 1,
      numCols: 3,
      isHangingProtocolLayout: true,
      findOrCreateViewport: position => ({
        viewportOptions: { viewportId: PLANES[position], viewportType: 'planar' },
        displaySetInstanceUIDs: ['ct'],
      }),
      origins: new Map(PLANES.map(id => [id, { pane, keepAddedLayers: false }])),
    });
    expect(PLANES.map(plane => service.get(plane)?.opened)).toEqual(['seg', 'seg', 'seg']);
    service.close('sagittal');
    for (const plane of PLANES) {
      expect(service.get(plane)).toMatchObject({ source: 'ct' });
      expect(service.get(plane).opened).toBeUndefined();
      expect(collectionsOf(service, plane)).toEqual([]);
    }
    service.restoreLayout(saved);
    expect(service.get('left')).toEqual(before.assignment);
    // The other pane had opened the object on its own.
    expect(service.get('right')?.opened).toBe('seg');
  });

  it('returns the pane after one-up, a resize and a layout that was restored', async () => {
    const { service } = setup();
    layout(service, { left: ['other'], right: ['ct'] });
    const before = service.get('left');
    await service.open('left', 'seg');
    service.toggleOneUp();
    service.toggleOneUp();
    service.restoreLayout(service.captureLayout());
    service.resizeLayout({ numRows: 1, numCols: 1 });
    service.close('left');
    expect(service.get('left')).toEqual(before);
    service.resizeLayout({ numRows: 1, numCols: 2 });
    expect(service.get('left')).toEqual(before);
    expect(service.get('right').source).toBe('ct');
  });

  it('returns the pane of a one-up and the planes that it hides', async () => {
    const { service } = setup();
    layout(service, mpr('other'), true);
    service.setActiveViewportId('axial');
    service.toggleOneUp();
    await service.open('axial', 'seg');
    service.close('axial');
    expect(service.get('axial').source).toBe('other');
    service.toggleOneUp();
    expect(sources(service)).toEqual(['other', 'other', 'other']);
  });

  it('keeps the images in a cell that another protocol uses for another kind of viewport', async () => {
    const { service } = setup();
    layout(service, { left: ['other'] }, true);
    await service.open('left', 'seg');
    service.setLayout({
      numRows: 1,
      numCols: 1,
      isHangingProtocolLayout: true,
      findOrCreateViewport: () => ({
        viewportOptions: { viewportId: 'left', viewportType: 'volume3d' },
        displaySetInstanceUIDs: ['ct'],
      }),
    });
    service.close('left');
    expect(service.get('left')).toEqual({ viewportId: 'left', source: 'ct' });
    expect(service.getViewportState('left').viewportOptions.viewportType).toBe('volume3d');
  });
});

describe('a pane that is view-only by itself', () => {
  async function lockedPane(source = 'ct') {
    const context = setup();
    const { service } = context;
    layout(service, { left: [source], right: ['ct'] });
    service.update('left', { display: { editing: false } });
    expect(service.isLocked('left')).toBe(true);
    return { ...context, before: shown(service, 'left') };
  }

  /** Each way in which a review ends, and the images that the pane has then. */
  const ends: [string, (context: Awaited<ReturnType<typeof lockedPane>>) => unknown][] = [
    ['is closed', ({ service }) => service.close('left')],
    ['is loaded', ({ service }) => service.keepReview('left')],
    ['is removed', ({ service }) => service.setCollectionAccess('left', 'seg', 'hide')],
    ['leaves the study', ({ remove }) => remove('seg')],
    ['gives way to its images', ({ service }) => service.open('left', 'ct')],
  ];

  it.each(ends)('stays view-only when a review on the same images %s', async (_, end) => {
    const context = await lockedPane();
    const { service, before } = context;
    await service.open('left', 'seg');
    expect(service.isLocked('left')).toBe(true);
    const saved = service.captureLayout();
    await end(context);
    expect(service.get('left')?.opened).toBeUndefined();
    expect(service.get('left').display.editing).toBe(false);
    expect(service.isLocked('left')).toBe(true);
    // Nothing locks the pane beside it.
    expect(service.get('right').display?.editing).toBeUndefined();

    service.restoreLayout(saved);
    expect(service.get('left').source).toBe('ct');
    expect(service.isLocked('left')).toBe(true);
    if (service.close('left')) {
      expect(shown(service, 'left').assignment).toEqual(before.assignment);
    }
  });

  it.each(ends.slice(0, 4))('stays view-only when a review on other images %s', async (_, end) => {
    const context = await lockedPane('other');
    const { service } = context;
    await service.open('left', 'seg');
    await end(context);
    expect(service.get('left').display.editing).toBe(false);
  });

  it('stays view-only through reviews that take the place of others or are added over them', async () => {
    const { service, before } = await lockedPane();
    await service.open('left', 'seg');
    await service.open('left', 'segOfMr');
    await service.open('left', 'rt');
    await service.open('left', 'seg2', { source: 'ct', view: {}, add: true });
    expect(service.isLocked('left')).toBe(true);
    service.keepReview('left');
    expect(service.get('left')).toMatchObject({
      opened: 'rt',
      display: { editing: false },
    });
    service.close('left');
    expect(service.get('left').display).toEqual({
      editing: false,
      collections: { default: 'edit', seg2: 'view' },
    });
    service.forgetCollection('seg2');
    expect(service.get('left')).toEqual(before.assignment);
  });

  it('keeps the lock with findings from the overlay menu, and counts them as its own', async () => {
    const { service, before } = await lockedPane();
    await service.open('left', 'seg', { source: 'ct', view: {}, add: true });
    const overlay = shown(service, 'left');
    expect(overlay.assignment.display.editing).toBe(false);
    // A thumbnail opens over them, and closing it returns to them.
    await service.open('left', 'rt');
    service.close('left');
    expect(shown(service, 'left')).toEqual(overlay);
    service.close('left');
    expect(shown(service, 'left')).toEqual(before);
  });

  it('stays view-only in the projections of its review and in the planes that it moves', async () => {
    const { service } = setup();
    layout(service, { axial: ['other'], sagittal: ['other'], coronal: ['other'] }, true);
    for (const plane of ['axial', 'sagittal']) {
      service.update(plane, { display: { editing: false } });
    }
    const before = PLANES.map(plane => service.get(plane));
    await service.open('axial', 'seg');
    const saved = service.captureLayout();
    service.keepReview('axial');
    const isEditable = () => PLANES.map(plane => service.get(plane).display.editing);
    expect(isEditable()).toEqual([false, false, undefined]);
    service.restoreLayout(saved);
    expect(isEditable()).toEqual([false, false, undefined]);

    await service.open('axial', 'segOfMr');
    service.close('axial');
    expect(PLANES.map(plane => service.get(plane).source)).toEqual(['ct', 'ct', 'ct']);
    expect(service.isLocked('axial')).toBe(true);
    expect(before.map(pane => pane.source)).toEqual(['other', 'other', 'other']);
  });

  it('is not what a review makes of an ordinary pane', async () => {
    const { service } = setup();
    layout(service, { left: ['ct'], right: ['other'] });
    for (const [id, findings] of [
      ['left', 'seg'],
      ['right', 'rt'],
    ]) {
      await service.open(id, findings);
      expect(service.get(id).display.editing).toBe(false);
      expect(service.isLocked(id)).toBe(false);
      service.keepReview(id);
      expect(service.get(id).display.editing).toBeUndefined();
      expect(service.isLocked(id)).toBe(false);
    }
  });
});

describe('panes that a protocol makes view-only', () => {
  /** A protocol whose first plane can be edited and whose other planes cannot. */
  function applyProtocol(service: Service, from: string, saved = service.captureLayout()) {
    const pane = saved.viewports.get(from);
    service.setLayout({
      numRows: 1,
      numCols: 3,
      isHangingProtocolLayout: true,
      findOrCreateViewport: position => ({
        viewportOptions: {
          viewportId: PLANES[position],
          viewportType: 'planar',
          ...(position > 0 && { display: { editing: false } }),
        },
        displaySetInstanceUIDs: ['ct'],
      }),
      origins: new Map(PLANES.map(id => [id, { pane, keepAddedLayers: false }])),
    });
  }
  const editing = (service: Service) => PLANES.map(plane => service.get(plane).display?.editing);

  it('keeps the current protocol lock when Close restores images to a reused pane id', async () => {
    const { service } = setup();
    layout(service, { sagittal: ['other'] });
    await service.open('sagittal', 'rt');
    const original = service.captureLayout();
    applyProtocol(service, 'sagittal');
    expect(service.isLocked('sagittal')).toBe(true);
    const saved = service.captureLayout();

    service.close('axial');
    const checkReturn = () => {
      expect(service.get('sagittal')?.opened).toBeUndefined();
      expect(service.get('sagittal').source).toBe('other');
      expect(service.getViewportState('sagittal').viewportOptions.display?.editing).toBe(false);
      expect(service.isLocked('sagittal')).toBe(true);
      expect(service.isLocked('axial')).toBe(false);
    };
    checkReturn();
    service.restoreLayout(saved);
    checkReturn();
    applyProtocol(service, 'sagittal', original);
    checkReturn();
  });

  it('keeps a layout lock in a plain grid through series and display changes', async () => {
    const { service } = setup();
    service.setLayout({
      numRows: 1,
      numCols: 1,
      findOrCreateViewport: () => ({
        viewportOptions: { viewportId: 'left', display: { editing: false } },
        displaySetInstanceUIDs: ['other'],
      }),
    });
    await service.open('left', 'ct');
    expect(service.get('left').source).toBe('ct');
    expect(service.isLocked('left')).toBe(true);

    service.update('left', { display: { collections: { default: 'edit' }, editing: true } });
    expect(service.isLocked('left')).toBe(true);
    await service.open('left', 'seg');
    expect(service.isLocked('left')).toBe(true);
    service.keepReview('left');
    expect(service.isLocked('left')).toBe(true);

    // A different layout can reuse the same id for an editable pane.
    layout(service, { left: ['mr'] });
    expect(service.isLocked('left')).toBe(false);
  });

  it.each([
    ['closed', (service: Service) => service.close('axial')],
    ['closed from a view-only plane', (service: Service) => service.close('coronal')],
    ['loaded', (service: Service) => service.keepReview('sagittal')],
    ['replaced by its images', (service: Service) => service.open('axial', 'ct')],
    [
      'removed',
      (service: Service) => PLANES.forEach(p => service.setCollectionAccess(p, 'seg', 'hide')),
    ],
  ])('stay so when a review of an ordinary pane is projected into them and %s', async (_, end) => {
    const { service } = setup();
    layout(service, { left: ['ct'] });
    await service.open('left', 'seg');
    applyProtocol(service, 'left');
    expect(PLANES.map(plane => service.get(plane)?.opened)).toEqual(['seg', 'seg', 'seg']);
    expect(PLANES.map(plane => service.isLocked(plane))).toEqual([false, true, true]);
    await end(service);
    expect(PLANES.map(plane => service.get(plane)?.opened)).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
    expect(editing(service)).toEqual([undefined, false, false]);
  });

  it.each([
    ['loaded', ['seg'], true, (service: Service) => loadToEdit(service, 'left', 'seg')],
    ['loaded read-only', ['seg'], undefined, (service: Service) => service.keepReview('left')],
    ['closed', [], undefined, (service: Service) => service.close('left')],
  ])('stay so when the findings are %s in another layout', async (_, findings, edits, end) => {
    const { service } = setup();
    layout(service, { left: ['ct'] });
    await service.open('left', 'seg');
    const before = service.captureLayout();
    applyProtocol(service, 'left');
    const protocol = service.captureLayout();
    service.restoreLayout(before);
    end(service);
    // The layout as it was saved, and the protocol again from the pane as it was saved.
    for (const reach of [
      () => service.restoreLayout(protocol),
      () => applyProtocol(service, 'left', before),
    ]) {
      reach();
      for (const [index, plane] of PLANES.entries()) {
        const { display } = service.get(plane);
        expect(service.get(plane)?.opened).toBeUndefined();
        expect(collectionsOf(service, plane)).toEqual(findings);
        // Only the first plane can have the pen.
        expect(display?.editing).toBe(index ? false : edits);
        expect(display?.activeSegmentationId).toBe(index || !edits ? undefined : 'seg');
      }
    }
  });
});

describe('loading what a pane has open', () => {
  const seg = { access: 'edit', activeSegmentationId: 'seg' } as const;

  it('shows it read-only in every pane that it fits, now and later', async () => {
    const { service, displaySets } = setup();
    layout(service, { left: ['other'], right: ['ct'], fit: ['ac'], far: ['mr'] });
    // The frame of reference decides for images that the findings do not name.
    Object.assign(displaySets.get('seg'), {
      FrameOfReferenceUID: 'frame',
      isReconstructable: true,
    });
    await service.open('left', 'seg');
    expect(service.isReviewed('left', 'seg')).toBe(true);

    expect(service.keepReview('left')).toBe(true);
    const kept = { display: { collections: { default: 'edit', seg: 'view' } } };
    // The pane keeps the images, and is no longer view-only.
    expect(service.get('left')).toEqual({ viewportId: 'left', source: 'ct', ...kept });
    expect(service.get('right')).toEqual({ viewportId: 'right', source: 'ct', ...kept });
    expect(service.get('fit')).toEqual({ viewportId: 'fit', source: 'ac', ...kept });
    expect(service.get('far')).toEqual({ viewportId: 'far', source: 'mr' });
    expect(service.isReviewed('left', 'seg')).toBe(false);
    // Nothing is open, and there is nothing to load where it does not show.
    expect(service.close('left')).toBe(false);
    expect(service.keepReview('left')).toBe(false);
    expect(service.keepReview('far', 'seg')).toBe(false);
    expect(service.keepReview('left', 'default')).toBe(false);

    layout(service, { later: ['ct'] });
    expect(service.get('later')).toEqual({ viewportId: 'later', source: 'ct', ...kept });
  });

  it('lets the pane and the free panes on the same images edit a segmentation', async () => {
    const { service } = setup();
    const ids = ['left', 'free', 'opened', 'busy', 'hidden', 'reading', 'locked'];
    layout(service, { ...Object.fromEntries(ids.map(id => [id, ['ct']])), far: ['mr'] });
    service.update('busy', { display: { activeSegmentationId: 'mine' } });
    service.setCollectionAccess('hidden', 'seg', 'hide');
    service.update('locked', { display: { editing: false } });
    await service.open('reading', 'rt');
    await service.open('opened', 'seg');
    await service.open('left', 'seg');

    expect(service.keepReview('left', 'seg', seg)).toBe(true);
    for (const id of ['left', 'free', 'opened']) {
      expect(service.get(id)).toEqual({
        viewportId: id,
        source: 'ct',
        display: {
          collections: { default: 'edit', seg: 'edit' },
          activeSegmentationId: 'seg',
          editing: true,
        },
      });
    }
    // These keep what they do. They only show it.
    expect(service.get('busy').display).toEqual({
      collections: { default: 'edit', seg: 'edit' },
      activeSegmentationId: 'mine',
    });
    expect(service.get('hidden').display).toEqual({
      collections: { default: 'edit', seg: 'hide' },
    });
    expect(service.get('reading')).toMatchObject({
      opened: 'rt',
      display: { collections: { rt: 'view', seg: 'edit' }, editing: false },
    });
    expect(service.get('locked').display).toEqual({
      collections: { default: 'edit', seg: 'view' },
      editing: false,
    });
    for (const id of ['reading', 'locked']) {
      expect(service.get(id).display.activeSegmentationId).toBeUndefined();
    }
    expect(service.get('far').display).toBeUndefined();
  });

  it('sends new drawings to a report only where it was opened', async () => {
    const { service } = setup();
    layout(service, { left: ['ct'], right: ['ct'] });
    await service.open('left', 'sr', { source: 'ct' });
    service.keepReview('left', 'sr', { access: 'edit', drawTo: 'sr' });
    expect(service.get('left').display).toEqual({
      collections: { default: 'edit', sr: 'edit' },
      drawTo: 'sr',
      editing: true,
    });
    expect(service.get('right').display).toEqual({ collections: { default: 'edit', sr: 'edit' } });
  });

  it('can turn a read-only load into an editable one, and never the other way', async () => {
    const { service } = setup();
    layout(service, { left: ['ct'], right: ['ct'] });
    const access = () => ['left', 'right'].map(id => service.get(id).display.collections.seg);
    await service.open('left', 'seg');
    service.keepReview('left');
    expect(access()).toEqual(['view', 'view']);
    expect(service.keepReview('right', 'seg', seg)).toBe(true);
    expect(access()).toEqual(['edit', 'edit']);
    expect(service.keepReview('left', 'seg')).toBe(true);
    expect(access()).toEqual(['edit', 'edit']);
    layout(service, { later: ['ct'] });
    expect(service.get('later').display.collections.seg).toBe('edit');
  });

  it('ends the open in its projections and in older layouts', async () => {
    const { service } = setup();
    layout(service, { left: ['other'], right: ['mr'] });
    await service.open('left', 'seg');
    const saved = service.captureLayout();
    service.toggleOneUp();
    service.keepReview('left');
    service.restoreLayout(saved);
    expect(service.get('left')).toEqual({
      viewportId: 'left',
      source: 'ct',
      display: { collections: { default: 'edit', seg: 'view' } },
    });
    expect(collectionsOf(service, 'right')).toEqual([]);
  });

  it('does not lock again in a layout that lists it, or that was saved before the load', async () => {
    const { service } = setup();
    layout(service, { listed: ['ct', 'seg'], left: ['mr'] });
    expect(service.isReviewed('listed', 'seg')).toBe(true);
    const saved = service.captureLayout();
    await service.open('left', 'seg');
    loadToEdit(service, 'left', 'seg');
    const access = () => service.get('listed').display.collections.seg;
    expect(access()).toBe('edit');

    service.restoreLayout(saved);
    expect(access()).toBe('edit');
    expect(service.isReviewed('listed', 'seg')).toBe(false);
    layout(service, { listed: ['ct', 'seg'] });
    expect(access()).toBe('edit');
    service.update('listed', { display: { editing: false } });
    expect(access()).toBe('view');
    service.update('listed', { display: { editing: undefined } });
    expect(access()).toBe('edit');

    // A choice for this pane, made since the load, stays.
    service.setCollectionAccess('listed', 'seg', 'view');
    service.restoreLayout(service.captureLayout());
    expect(access()).toBe('view');
  });

  it('loads one of several findings and leaves the others open', async () => {
    const { service } = setup();
    layout(service, { left: ['ct'], right: ['ct'] });
    await service.open('left', 'seg', { source: 'ct', view: {}, add: true });
    await service.open('left', 'rt', { source: 'ct', view: {}, add: true });
    // From the panel, the findings under the ones that the pane opened last.
    expect(service.keepReview('left', 'seg')).toBe(true);
    expect(service.get('left')?.opened).toBe('rt');
    expect(service.isReviewed('left', 'seg')).toBe(false);
    expect(collectionsOf(service, 'right')).toEqual(['seg']);
    service.close('left');
    expect(service.get('left')?.opened).toBeUndefined();
    expect(collectionsOf(service, 'left')).toEqual(['seg']);
  });
});

describe('opening a row that is loaded', () => {
  /** `right` loaded the SEG, or the report, to edit it. `left` is on another series. */
  async function loaded(id: 'seg' | 'sr' = 'seg', left = 'other') {
    const context = setup();
    const { service, displaySetService, loads, unload } = context;
    layout(service, { left: [left], right: ['ct'] });
    unload(id);
    const opening = service.open('right', id, { source: 'ct' });
    await flush();
    loads.get(id).finish();
    await opening;
    const target = id === 'sr' ? { drawTo: id } : { activeSegmentationId: id };
    service.keepReview('right', id, { access: 'edit', ...target });
    expect(displaySetService.load).toHaveBeenCalledTimes(1);
    const display = {
      collections: { default: 'edit', [id]: 'edit' },
      editing: true,
      ...target,
    };
    return { ...context, display };
  }

  it.each(['seg', 'sr'] as const)(
    'shows the loaded %s with its edits, and does not read or lock it again',
    async id => {
      const { service, displaySetService, display } = await loaded(id);
      const right = service.get('right');
      await expect(service.open('left', id, { source: 'ct' })).resolves.toMatchObject({
        status: 'opened',
      });
      // It is edited there as in the pane that loaded it.
      expect(service.get('left')).toEqual({ viewportId: 'left', source: 'ct', display });
      expect(service.get('right')).toBe(right);
      expect(service.isReviewed('left', id)).toBe(false);
      expect(service.close('left')).toBe(false);
      expect(displaySetService.load).toHaveBeenCalledTimes(1);
    }
  );

  it('brings it back into a pane that left it out, and takes the place of what is open there', async () => {
    const { service, display } = await loaded('seg', 'ct');
    service.setCollectionAccess('left', 'seg', 'hide');
    expect(collectionsOf(service, 'left')).toEqual([]);
    await service.open('left', 'seg');
    expect(service.get('left').display).toEqual(display);

    await service.open('left', 'rt');
    expect(service.get('left')).toMatchObject({ opened: 'rt', display: { editing: false } });
    await service.open('left', 'seg');
    expect(service.get('left')).toEqual({ viewportId: 'left', source: 'ct', display });
  });

  it('only shows it when the overlay menu adds it', async () => {
    const { service } = await loaded('sr', 'ct');
    await service.open('left', 'rt');
    service.setCollectionAccess('left', 'sr', 'hide');
    await service.open('left', 'sr', { source: 'ct', view: {}, add: true });
    expect(service.get('left')).toEqual({
      viewportId: 'left',
      opened: 'rt',
      source: 'ct',
      display: { collections: { default: 'edit', rt: 'view', sr: 'edit' }, editing: false },
    });
  });

  it('gives no edit to a view-only pane', async () => {
    const { service } = await loaded();
    service.update('left', { display: { editing: false } });
    await service.open('left', 'seg');
    expect(service.get('left')).toEqual({
      viewportId: 'left',
      source: 'ct',
      display: { collections: { default: 'edit', seg: 'view' }, editing: false },
    });
    expect(service.isLocked('left')).toBe(true);
    expect(service.isReviewed('left', 'seg')).toBe(false);
  });

  it('shows it without the edit for as long as a pane is view-only', async () => {
    const { service, display } = await loaded();
    const access = (id: string) => service.get(id).display.collections.seg;
    service.update('right', { display: { editing: false } });
    expect(access('right')).toBe('view');
    service.update('right', { display: { editing: true } });
    expect(service.get('right').display).toEqual(display);

    // A layout that makes the pane view-only, reached from the pane that edits it.
    const pane = service.captureLayout().viewports.get('right');
    const editable = service.captureLayout();
    service.setLayout({
      numRows: 1,
      numCols: 2,
      isHangingProtocolLayout: true,
      findOrCreateViewport: position => ({
        viewportOptions: {
          viewportId: PLANES[position],
          ...(position && { display: { editing: false } }),
        },
        displaySetInstanceUIDs: ['ct'],
      }),
      origins: new Map(PLANES.map(id => [id, { pane, keepAddedLayers: false }])),
    });
    expect([access('axial'), access('sagittal')]).toEqual(['edit', 'view']);
    const locked = service.captureLayout();
    service.restoreLayout(editable);
    expect(access('right')).toBe('edit');
    service.restoreLayout(locked);
    expect([access('axial'), access('sagittal')]).toEqual(['edit', 'view']);
  });

  it('goes to its first finding, unless the caller names the view', async () => {
    const { service, displaySets } = await loaded('seg', 'ct');
    displaySets.get('seg').getInitialView = () => ({ initialImageIdIndex: 14 });
    await service.open('left', 'seg', { view: { initialImageIdIndex: 3 } });
    expect(service.get('left').view).toEqual({ initialImageIdIndex: 3 });
    await service.open('left', 'seg');
    expect(service.get('left').view).toEqual({ initialImageIdIndex: 14 });
    expect(service.get('right').view).toBeUndefined();
  });

  it('shows the loaded one for the row of a version that it was saved as', async () => {
    const { service, displaySets, displaySetService, display } = await loaded();
    const resolveOpen = jest.fn((): string | undefined => 'seg');
    displaySets.set('saved', { ...findings('saved', 'seg'), isLoaded: false, resolveOpen });
    REFERENCES.saved = ['ct'];
    await service.open('left', 'saved');
    expect(service.get('left')).toEqual({ viewportId: 'left', source: 'ct', display });
    expect(displaySetService.load).toHaveBeenCalledTimes(1);

    // Once the loaded one is gone, the row stands for itself.
    service.forgetCollection('seg');
    resolveOpen.mockReturnValue(undefined);
    void service.open('left', 'saved');
    await flush();
    expect(service.get('left').opened).toBe('saved');
    expect(displaySetService.load).toHaveBeenLastCalledWith('saved', expect.anything());
  });

  it.each([
    ['told to', true],
    ['not told to', false],
  ])('opens the row as stored after the loaded one was deleted (grid %s)', async (_, told) => {
    const { service, displaySetService, unload } = await loaded();
    const saved = service.captureLayout();
    if (told) {
      service.forgetCollection('seg');
      expect(service.get('right')).toEqual({ viewportId: 'right', source: 'ct' });
      service.restoreLayout(saved);
      expect(service.get('right')).toEqual({ viewportId: 'right', source: 'ct' });
      expect(service.getCollectionShares()).toEqual([]);
    }
    unload('seg');
    // A change of the grid does not bring the deleted one back by itself.
    service.update('right', { view: { orientation: 'axial' } });
    await flush();
    expect(displaySetService.load).toHaveBeenCalledTimes(1);

    void service.open('left', 'seg');
    await flush();
    expect(displaySetService.load).toHaveBeenCalledTimes(2);
    expect(service.get('left')).toEqual({
      viewportId: 'left',
      opened: 'seg',
      source: 'ct',
      display: { collections: { default: 'edit', seg: 'view' }, editing: false },
    });
    expect(collectionsOf(service, 'right')).toEqual([]);
  });

  it('keeps unsaved edits where they show when their row leaves the study', async () => {
    const { service, removeEdited, display } = await loaded('seg', 'ct');
    const saved = service.captureLayout();
    removeEdited('seg');
    expect(service.get('right').display).toEqual(display);
    expect(collectionsOf(service, 'left')).toEqual(['seg']);
    layout(service, { later: ['ct'] });
    expect(collectionsOf(service, 'later')).toEqual(['seg']);
    service.restoreLayout(saved);
    expect(service.get('right').display).toEqual(display);

    service.forgetCollection('seg');
    expect(['left', 'right'].map(id => collectionsOf(service, id))).toEqual([[], []]);
  });

  it('forgets it when its row leaves the study with its data', async () => {
    const { service, remove } = await loaded('seg', 'ct');
    remove('seg');
    expect(service.get('left')).toEqual({ viewportId: 'left', source: 'ct' });
    expect(service.get('right')).toEqual({ viewportId: 'right', source: 'ct' });
    expect(service.getCollectionShares()).toEqual([]);
  });

  it('opens it from the row of a saved version after its own row left the study', async () => {
    const { service, displaySets, removeEdited, display } = await loaded();
    displaySets.set('saved', { ...findings('saved', 'seg'), resolveOpen: () => 'seg' });
    removeEdited('seg');
    await expect(service.open('left', 'saved')).resolves.toMatchObject({ status: 'opened' });
    expect(service.get('left')).toEqual({ viewportId: 'left', source: 'ct', display });
  });

  it('shows a loaded report on a series that arrived after the load', async () => {
    const all = REFERENCES.sr;
    REFERENCES.sr = ['ct'];
    try {
      const { service, display } = await loaded('sr', 'mr');
      expect(collectionsOf(service, 'left')).toEqual([]);
      REFERENCES.sr = all;
      await service.open('left', 'sr', { source: 'mr' });
      expect(service.get('left')).toEqual({ viewportId: 'left', source: 'mr', display });
    } finally {
      REFERENCES.sr = all;
    }
  });

  it('keeps the drawings of a report going to it when the pane moves to its other images', async () => {
    const { service, display } = await loaded('sr');
    const view = { initialViewReference: { referencedImageId: 'mr:7' } };
    // A row of the measurement panel, then the arrows of the report.
    await service.open('right', 'mr', { collectionId: 'sr', view });
    expect(service.get('right')).toEqual({ viewportId: 'right', source: 'mr', view, display });
    await service.open('right', 'sr', { source: 'ct', view });
    expect(service.get('right')).toEqual({ viewportId: 'right', source: 'ct', view, display });
    // Another series on its own is another place to draw.
    await service.open('right', 'mr');
    expect(service.get('right').display).toEqual({ collections: { default: 'edit', sr: 'edit' } });
  });
});

describe('opening the row of a segmentation that was drawn in the viewer and saved', () => {
  /** `drawn` is in the default collection. The archive row `saved` was stored from it. */
  function setupDrawn(panes: Record<string, string[]>) {
    const context = setup();
    const { service, displaySets } = context;
    REFERENCES.saved = ['ct'];
    displaySets.set('saved', {
      ...findings('saved', 'seg'),
      isLoaded: false,
      resolveOpen: () => ({ segmentationId: 'drawn' }),
    });
    layout(service, panes);
    return context;
  }

  it('shows the one in the viewer, selects it, and does not read the file', async () => {
    const { service, displaySetService } = setupDrawn({ left: ['other'], right: ['ct'] });
    const right = service.get('right');
    await expect(service.open('left', 'saved')).resolves.toMatchObject({ status: 'opened' });
    expect(service.get('left')).toEqual({
      viewportId: 'left',
      source: 'ct',
      display: { activeSegmentationId: 'drawn', editing: true },
    });
    expect(service.get('right')).toBe(right);
    expect(service.getLoadState('left')).toBeUndefined();
    expect(service.close('left')).toBe(false);
    expect(displaySetService.load).not.toHaveBeenCalled();
  });

  it('brings it back into a pane that left it out, in place of what is open there', async () => {
    const { service } = setupDrawn({ left: ['ct'] });
    const kept = { segmentationId: 'another' };
    service.update('left', {
      display: {
        collections: { default: 'hide' },
        scope: { exclude: [{ segmentationId: 'drawn' }, kept] },
      },
    });
    await service.open('left', 'rt');
    await service.open('left', 'saved');
    expect(service.get('left')).toEqual({
      viewportId: 'left',
      source: 'ct',
      display: {
        collections: { default: 'edit' },
        scope: { exclude: [kept] },
        activeSegmentationId: 'drawn',
        editing: true,
      },
    });
  });

  it('only shows it when the overlay menu adds it, and in a view-only pane', async () => {
    const { service } = setupDrawn({ left: ['ct'], locked: ['ct'] });
    service.update('locked', { display: { editing: false, collections: { default: 'hide' } } });
    await service.open('left', 'saved', { source: 'ct', view: {}, add: true });
    await service.open('locked', 'saved');
    expect(service.get('left')).toEqual({ viewportId: 'left', source: 'ct' });
    expect(service.get('locked').display).toEqual({
      editing: false,
      collections: { default: 'view' },
    });
  });

  it('still opens as the one in the viewer after the viewport asked which series', async () => {
    const { service, displaySetService } = setupDrawn({ left: ['other'] });
    REFERENCES.saved = ['ct', 'mr'];
    await expect(service.open('left', 'saved')).resolves.toMatchObject({ status: 'ambiguous' });
    await expect(service.chooseSource('left', 'mr')).resolves.toMatchObject({ status: 'opened' });
    expect(service.get('left')).toEqual({
      viewportId: 'left',
      source: 'mr',
      display: { activeSegmentationId: 'drawn', editing: true },
    });
    expect(displaySetService.load).not.toHaveBeenCalled();
  });
});

describe('what `opened` means', () => {
  it('never names a parametric map, which leaves what is open alone', async () => {
    const { service } = setup();
    layout(service, { left: ['ct'], right: ['ct'] });
    await service.open('right', 'ctMap');
    expect(service.get('right')).toEqual({
      viewportId: 'right',
      source: 'ct',
      layers: [{ displaySetId: 'ctMap' }],
    });
    expect(service.close('right')).toBe(false);

    await service.open('left', 'seg');
    await service.open('left', 'ctMap');
    expect(service.get('left')).toMatchObject({
      opened: 'seg',
      layers: [{ displaySetId: 'ctMap' }],
      display: { collections: { seg: 'view' }, editing: false },
    });
    expect(service.close('left')).toBe(true);
    expect(service.get('left')).toEqual({ viewportId: 'left', source: 'ct' });
  });

  it.each([
    ['hides it', { seg: 'hide' }],
    ['leaves it out', { default: 'edit' }],
  ] as const)('ends when an update of the collections %s', async (_, collections) => {
    const { service } = setup();
    layout(service, { left: ['ct'] });
    await service.open('left', 'seg');
    service.update('left', { display: { collections } });
    expect(service.get('left').opened).toBeUndefined();
    expect(service.get('left').display?.editing).toBeUndefined();
    expect(service.close('left')).toBe(false);
  });
});
