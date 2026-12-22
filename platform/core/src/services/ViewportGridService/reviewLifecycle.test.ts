/**
 * A read-only review from its open to its end: it belongs to the pane that
 * opened it, closing it returns the pane to what it showed before, and keeping
 * it makes its findings ordinary, still read-only findings of the viewer.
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
const REFERENCES = {
  seg: ['ct'],
  seg2: ['ct'],
  rt: ['ct'],
  segOfMr: ['mr'],
  sr: ['ct', 'mr'],
  map: ['other'],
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
    remove: (...ids: string[]) => {
      ids.forEach(id => displaySets.delete(id));
      removed({ displaySetInstanceUIDs: ids });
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
  Object.keys(service.getAssignment(id).display?.collections ?? {}).filter(
    each => each !== 'default' && service.getAssignment(id).display.collections[each] !== 'hide'
  );

const copyOf = (original: string) => ({
  collectionId: 'copy',
  displaySetId: original,
  replaces: original,
  sourceDisplaySetIds: ['ct'],
  access: 'edit' as const,
});

/** What the Load of an editable SEG does to its pane. */
function editCopy(service: Service, viewportId: string, original: string) {
  service.shareCollection(copyOf(original));
  service.setDisplays(
    service.getReviewViewportIds(viewportId).map(id => ({
      viewportId: id,
      display: {
        ...service.getAssignment(id).display,
        collections: { [original]: 'hide' as const, copy: 'edit' as const },
        activeSegmentationId: 'copy',
        editing: true,
      },
    }))
  );
}

describe('closing a review', () => {
  it('returns to another series with its layers, findings policy, plane and options', async () => {
    const { service } = setup();
    layout(service, { left: ['ct'], right: ['ct'] });
    service.setSyncGroups([{ viewportId: 'left', syncGroups: ['pan'] }]);
    await service.setAssignments([
      {
        viewportId: 'left',
        source: 'other',
        layers: [{ displaySetId: 'map', appearance: { opacity: 0.3 } }],
        view: { orientation: 'sagittal' },
        display: { collections: { mine: 'edit' }, drawTo: 'mine', scope: { default: {} } },
      },
    ]);
    const before = shown(service, 'left');
    const right = service.getAssignment('right');

    await service.open('left', 'seg');
    expect(service.getAssignment('left')).toMatchObject({ source: 'ct', opened: 'seg' });
    expect(service.getAssignment('left').layers).toBeUndefined();

    expect(service.closeReview('left')).toBe(true);
    expect(shown(service, 'left')).toEqual(before);
    expect(service.getAssignment('left').layers).toEqual(before.assignment.layers);
    expect(service.getViewportState('left').reviewId).toBeUndefined();
    expect(service.getReview('left')).toBeUndefined();
    expect(service.getAssignment('right')).toBe(right);
    expect(service.closeReview('left')).toBe(false);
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
    expect(service.getAssignment('left').view).toEqual({ initialImageIdIndex: 14 });

    slice = 15;
    service.closeReview('left');
    expect(service.getAssignment('left')).toEqual({
      viewportId: 'left',
      source: 'ct',
      view: { initialViewReference: { viewportId: 'left', displaySetId: 'ct', sliceIndex: 72 } },
    });
    expect(service.getAssignment('right')).toEqual({ viewportId: 'right', source: 'ct' });
  });

  it('returns to the slice of the open when the reader scrolled through the review', async () => {
    const { service } = setup();
    let slice = 60;
    service.setViewReader(() => ({ initialViewReference: { sliceIndex: slice } }) as never);
    layout(service, { left: ['ct'] });
    await service.open('left', 'seg');
    slice = 75;
    service.closeReview('left');
    expect(service.getAssignment('left').view).toEqual({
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
      expect(service.getReview(id)).toBe('seg');
      service.closeReview(id);
      expect(service.getAssignment(id)).toEqual({ viewportId: id, source: 'ct' });
    }

    // Closing goes past the findings that the layout opened, too.
    layout(service, { listed: ['seg'] });
    await flush();
    await service.open('listed', 'rt');
    service.closeReview('listed');
    expect(service.getAssignment('listed')).toEqual({ viewportId: 'listed', source: 'ct' });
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
    service.closeReview('left');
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
    service.closeReview('left');
    expect(shown(service, 'left')).toEqual(before);
    // And again, from the start.
    await service.open('left', ids[0]);
    expect(service.getReview('left')).toBe(ids[0]);
    service.closeReview('left');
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
    expect(service.getAssignment('left').display.editing).toBeUndefined();
    expect(collectionsOf(service, 'right')).toEqual([]);

    service.closeReview('left');
    expect(shown(service, 'left')).toEqual(one);
    expect(service.getReview('left')).toBe('seg');
    service.closeReview('left');
    expect(shown(service, 'left')).toEqual(before);
  });

  it('skips findings that the reader removed from under the ones it closes', async () => {
    const { service } = setup();
    layout(service, { left: ['ct'] });
    await service.open('left', 'seg', { source: 'ct', view: {}, add: true });
    await service.open('left', 'rt', { source: 'ct', view: {}, add: true });
    service.setCollectionAccess('left', 'seg', 'hide');
    service.closeReview('left');
    expect(service.getReview('left')).toBeUndefined();
    expect(collectionsOf(service, 'left')).toEqual([]);
  });

  it('goes on with the findings below the ones that the reader removes', async () => {
    const { service } = setup();
    layout(service, { left: ['other'] });
    const before = shown(service, 'left');
    await service.open('left', 'seg');
    await service.open('left', 'rt', { source: 'ct', view: {}, add: true });
    service.setCollectionAccess('left', 'rt', 'hide');
    expect(service.getReview('left')).toBe('seg');
    expect(service.getAssignment('left').display.editing).toBe(false);
    service.closeReview('left');
    expect(shown(service, 'left')).toEqual(before);
  });

  it('returns past a review that the reader removed from under added findings', async () => {
    const { service } = setup();
    layout(service, { left: ['other'] });
    const before = shown(service, 'left');
    await service.open('left', 'seg');
    await service.open('left', 'rt', { source: 'ct', view: {}, add: true });
    service.setCollectionAccess('left', 'seg', 'hide');
    service.closeReview('left');
    expect(shown(service, 'left')).toEqual(before);
  });

  it('keeps the review below findings that were closed in another layout', async () => {
    const { service } = setup();
    layout(service, { left: ['other'] });
    await service.open('left', 'seg');
    await service.open('left', 'rt', { source: 'ct', view: {}, add: true });
    const saved = service.captureLayout();
    service.closeReview('left');
    const below = service.getAssignment('left');
    service.restoreLayout(saved);
    expect(service.getAssignment('left')).toEqual(below);
    expect(service.getReview('left')).toBe('seg');
  });

  it('leaves the images alone when the reader opens their series', async () => {
    const { service } = setup();
    layout(service, { left: ['ct'] });
    await service.open('left', 'seg');
    await service.open('left', 'rt', { source: 'ct', view: {}, add: true });
    await service.open('left', 'ct');
    expect(service.getAssignment('left')).toEqual({ viewportId: 'left', source: 'ct' });
  });

  it('leaves findings added over a review before the review itself', async () => {
    const { service } = setup();
    layout(service, { left: ['other'] });
    const before = shown(service, 'left');
    await service.open('left', 'seg');
    await service.open('left', 'rt', { source: 'ct', view: {}, add: true });
    service.closeReview('left');
    expect(service.getAssignment('left')).toMatchObject({
      source: 'ct',
      opened: 'seg',
      display: { editing: false },
    });
    service.closeReview('left');
    expect(shown(service, 'left')).toEqual(before);
  });

  it('returns to the findings that the pane had from the overlay menu', async () => {
    const { service } = setup();
    layout(service, { left: ['ct'] });
    await service.open('left', 'seg', { source: 'ct', view: {}, add: true });
    const before = shown(service, 'left');
    await service.open('left', 'segOfMr');
    service.closeReview('left');
    expect(shown(service, 'left')).toEqual(before);
    expect(service.getReview('left')).toBe('seg');
  });

  it('returns to the loaded findings that the pane edits, with their pen', async () => {
    const { service } = setup();
    layout(service, { left: ['ct'], right: ['ct'] });
    await service.open('left', 'seg');
    editCopy(service, 'left', 'seg');
    const { reviewId } = service.getViewportState('left');
    const before = shown(service, 'left');
    // The stored original, and findings on other images.
    for (const id of ['seg', 'segOfMr']) {
      await service.open('left', id);
      expect(service.getAssignment('left').display.activeSegmentationId).toBeUndefined();
      service.closeReview('left');
      expect(shown(service, 'left')).toEqual(before);
      expect(service.getViewportState('left').reviewId).toBe(reviewId);
    }
  });

  it('returns to loaded findings with the ones that were added over them', async () => {
    const { service } = setup();
    layout(service, { left: ['ct'] });
    await service.open('left', 'seg');
    editCopy(service, 'left', 'seg');
    const { reviewId } = service.getViewportState('left');
    const loaded = shown(service, 'left');
    await service.open('left', 'rt', { source: 'ct', view: {}, add: true });
    const added = shown(service, 'left');
    expect(added.assignment.display).toMatchObject({ editing: true, activeSegmentationId: 'copy' });
    // A thumbnail takes the place of neither.
    await service.open('left', 'segOfMr');
    service.closeReview('left');
    expect(shown(service, 'left')).toEqual(added);
    service.closeReview('left');
    expect(shown(service, 'left')).toEqual(loaded);
    expect(service.getViewportState('left').reviewId).toBe(reviewId);
  });

  it('reviews the original from the overlay menu in place of its loaded copy', async () => {
    const { service } = setup();
    layout(service, { left: ['ct'], right: ['ct'] });
    await service.open('left', 'seg');
    editCopy(service, 'left', 'seg');
    await service.open('left', 'rt', { source: 'ct', view: {}, add: true });
    const before = shown(service, 'left');

    await service.open('left', 'seg', { source: 'ct', view: {}, add: true });
    expect(collectionsOf(service, 'left').sort()).toEqual(['rt', 'seg']);
    expect(collectionsOf(service, 'right')).toEqual(['copy']);
    expect(service.getReview('left')).toBe('seg');
    expect(service.getAssignment('left').display).toMatchObject({ editing: false });
    expect(service.getAssignment('left').display.activeSegmentationId).toBeUndefined();

    service.closeReview('left');
    expect(shown(service, 'left')).toEqual(before);
  });

  it('keeps a copy that another pane loads out of a review under added findings', async () => {
    const { service } = setup();
    layout(service, { left: ['ct'], right: ['ct'] });
    await service.open('left', 'seg');
    await service.open('left', 'rt', { source: 'ct', view: {}, add: true });
    await service.open('right', 'seg');
    editCopy(service, 'right', 'seg');
    expect(collectionsOf(service, 'left')).toEqual(['seg', 'rt']);

    // The copy comes once the pane has closed the original.
    service.closeReview('left');
    expect(collectionsOf(service, 'left')).toEqual(['seg']);
    service.closeReview('left');
    expect(collectionsOf(service, 'left')).toEqual(['copy']);
  });

  it('does not leave the images of findings that were loaded', async () => {
    const { service } = setup();
    layout(service, { left: ['other'] });
    await service.open('left', 'seg');
    editCopy(service, 'left', 'seg');
    await service.open('left', 'rt', { source: 'ct', view: {}, add: true });
    service.setCollectionAccess('left', 'copy', 'hide');
    service.closeReview('left');
    expect(service.getAssignment('left').source).toBe('ct');
    expect(service.getReview('left')).toBeUndefined();
  });

  it('does not return to a review when the loaded copy was discarded in the meantime', async () => {
    const { service } = setup();
    layout(service, { left: ['ct'] });
    await service.open('left', 'seg');
    editCopy(service, 'left', 'seg');
    await service.open('left', 'rt');
    service.forgetCollection('copy', 'seg');
    service.closeReview('left');
    expect(service.getAssignment('left')).toEqual({ viewportId: 'left', source: 'ct' });
  });

  it('stops a load that has not finished, which never brings the review back', async () => {
    const { service, unload, loads } = setup();
    layout(service, { left: ['other'], right: ['ct'] });
    const before = shown(service, 'left');
    unload('seg');
    const opening = service.open('left', 'seg');
    await flush();
    service.closeReview('left');
    await expect(opening).resolves.toEqual({ status: 'aborted' });
    expect(loads.get('seg').signal.aborted).toBe(true);
    loads.get('seg').finish();
    await flush();
    expect(shown(service, 'left')).toEqual(before);
    expect(service.getPaneLoadState('left')).toBeUndefined();
  });

  it('leaves an independent review of the same object, and its load, alone', async () => {
    const { service, unload, loads } = setup();
    layout(service, { left: ['other'], right: ['ct'] });
    unload('seg');
    const left = service.open('left', 'seg');
    const right = service.open('right', 'seg');
    await flush();
    const review = service.getAssignment('right');
    service.closeReview('left');
    await left;
    expect(loads.get('seg').signal.aborted).toBe(false);
    loads.get('seg').finish();
    await expect(right).resolves.toMatchObject({ status: 'opened' });
    expect(service.getAssignment('right')).toEqual(review);
    expect(service.getReview('right')).toBe('seg');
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
    expect(service.getPaneLoadState('left')).toBeUndefined();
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
    expect(service.getAssignment('left')).toMatchObject({ source: 'mr', opened: 'sr', view });
    await service.open('left', 'ct', { collectionId: 'sr', view });
    expect(service.getAssignment('left')).toMatchObject({ source: 'ct', opened: 'sr', view });
    expect(service.getViewportState('left').reviewId).toBe(reviewId);
    service.closeReview('left');
    expect(shown(service, 'left')).toEqual(before);
  });

  it('keeps the images when the earlier series left the study, and drops a removed layer', async () => {
    const { service, remove } = setup();
    layout(service, { left: ['other', 'map'], right: ['mr'] });
    await service.open('left', 'seg');
    await service.open('right', 'seg');
    remove('map', 'mr');
    service.closeReview('left');
    service.closeReview('right');
    expect(service.getAssignment('left')).toEqual({ viewportId: 'left', source: 'other' });
    expect(service.getAssignment('right')).toEqual({ viewportId: 'right', source: 'ct' });
  });

  it('keeps findings that an open shared by choice in the other panes', async () => {
    const { service } = setup();
    layout(service, { left: ['ct'], right: ['ct'], far: ['mr'] });
    await service.open('left', 'seg', { share: 'compatible' });
    const right = service.getAssignment('right');
    expect(collectionsOf(service, 'right')).toEqual(['seg']);
    // The panel offers to load them there too. Only the pane that opened them has the badge.
    expect(service.isReviewed('right', 'seg')).toBe(true);
    expect(service.getReview('right')).toBeUndefined();
    service.closeReview('left');
    expect(collectionsOf(service, 'left')).toEqual([]);
    expect(service.getReview('left')).toBeUndefined();
    expect(service.getAssignment('right')).toEqual(right);
    // A pane that showed them before its own review shows them again.
    await service.open('right', 'seg');
    service.closeReview('right');
    expect(service.getAssignment('right')).toEqual(right);
  });
});

describe('closing a review across the panes of a protocol', () => {
  const mpr = (id: string) => Object.fromEntries(PLANES.map(plane => [plane, [id]]));
  const sources = (service: Service) => PLANES.map(plane => service.getAssignment(plane)?.source);

  it('returns every plane that the review moved to its images', async () => {
    const { service } = setup();
    layout(service, mpr('other'), true);
    await service.setAssignments([
      { viewportId: 'coronal', source: 'other', layers: [{ displaySetId: 'map' }] },
    ]);
    const before = PLANES.map(plane => shown(service, plane));
    await service.open('axial', 'seg');
    expect(sources(service)).toEqual(['ct', 'ct', 'ct']);
    // Only the plane that opened the findings shows them.
    expect(PLANES.map(plane => collectionsOf(service, plane))).toEqual([['seg'], [], []]);
    // Another review on the same images moves no plane, and still returns them.
    await service.open('axial', 'rt');
    service.closeReview('axial');
    expect(PLANES.map(plane => shown(service, plane))).toEqual(before);
    // One on other images moves them once more, and returns them to the first ones.
    await service.open('axial', 'seg');
    await service.open('axial', 'segOfMr');
    expect(sources(service)).toEqual(['mr', 'mr', 'mr']);
    service.closeReview('axial');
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
    expect(ids.map(id => service.getReview(id))).toEqual(['seg', 'seg']);
    await service.open('one', 'ct');
    for (const id of ids) {
      expect(service.getAssignment(id)).toEqual({ viewportId: id, source: 'ct' });
    }
  });

  it('leaves a plane that the reader has used since', async () => {
    const { service } = setup();
    layout(service, mpr('other'), true);
    await service.open('axial', 'seg');
    await service.open('sagittal', 'rt');
    service.setDisplays([{ viewportId: 'coronal', display: { activeSegmentationId: 'mine' } }]);
    service.closeReview('axial');
    expect(sources(service)).toEqual(['other', 'ct', 'ct']);
    expect(service.getReview('sagittal')).toBe('rt');
    expect(service.getAssignment('coronal').display.activeSegmentationId).toBe('mine');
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
    expect(PLANES.map(plane => service.getReview(plane))).toEqual(['seg', 'seg', 'seg']);
    service.closeReview('sagittal');
    for (const plane of PLANES) {
      expect(service.getAssignment(plane)).toMatchObject({ source: 'ct' });
      expect(service.getAssignment(plane).opened).toBeUndefined();
      expect(collectionsOf(service, plane)).toEqual([]);
    }
    service.restoreLayout(saved);
    expect(service.getAssignment('left')).toEqual(before.assignment);
    // The other pane had opened the object on its own.
    expect(service.getReview('right')).toBe('seg');
  });

  it('returns the pane after one-up, a resize and a layout that was restored', async () => {
    const { service } = setup();
    layout(service, { left: ['other'], right: ['ct'] });
    const before = service.getAssignment('left');
    await service.open('left', 'seg');
    service.toggleOneUp();
    service.toggleOneUp();
    service.restoreLayout(service.captureLayout());
    service.resizeLayout({ numRows: 1, numCols: 1 });
    service.closeReview('left');
    expect(service.getAssignment('left')).toEqual(before);
    service.resizeLayout({ numRows: 1, numCols: 2 });
    expect(service.getAssignment('left')).toEqual(before);
    expect(service.getAssignment('right').source).toBe('ct');
  });

  it('returns the pane of a one-up and the planes that it hides', async () => {
    const { service } = setup();
    layout(service, mpr('other'), true);
    service.setActiveViewportId('axial');
    service.toggleOneUp();
    await service.open('axial', 'seg');
    service.closeReview('axial');
    expect(service.getAssignment('axial').source).toBe('other');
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
    service.closeReview('left');
    expect(service.getAssignment('left')).toEqual({ viewportId: 'left', source: 'ct' });
    expect(service.getViewportState('left').viewportOptions.viewportType).toBe('volume3d');
  });
});

describe('a pane that is view-only by itself', () => {
  async function lockedPane(source = 'ct') {
    const context = setup();
    const { service } = context;
    layout(service, { left: ['ct'], right: ['ct'] });
    await service.setAssignments([{ viewportId: 'left', source, display: { editing: false } }]);
    expect(service.isLocked('left')).toBe(true);
    return { ...context, before: shown(service, 'left') };
  }

  /** Each way in which a review ends, and the images that the pane has then. */
  const ends: [string, (context: Awaited<ReturnType<typeof lockedPane>>) => unknown][] = [
    ['is closed', ({ service }) => service.closeReview('left')],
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
    expect(service.getReview('left')).toBeUndefined();
    expect(service.getAssignment('left').display.editing).toBe(false);
    expect(service.isLocked('left')).toBe(true);
    // Nothing locks the pane beside it.
    expect(service.getAssignment('right').display?.editing).toBeUndefined();

    service.restoreLayout(saved);
    expect(service.getAssignment('left').source).toBe('ct');
    expect(service.isLocked('left')).toBe(true);
    if (service.closeReview('left')) {
      expect(shown(service, 'left').assignment).toEqual(before.assignment);
    }
  });

  it.each(ends.slice(0, 4))('stays view-only when a review on other images %s', async (_, end) => {
    const context = await lockedPane('other');
    const { service } = context;
    await service.open('left', 'seg');
    await end(context);
    expect(service.getAssignment('left').display.editing).toBe(false);
  });

  it('stays view-only through reviews that take the place of others or are added over them', async () => {
    const { service, before } = await lockedPane();
    await service.open('left', 'seg');
    await service.open('left', 'segOfMr');
    await service.open('left', 'rt');
    await service.open('left', 'seg2', { source: 'ct', view: {}, add: true });
    expect(service.isLocked('left')).toBe(true);
    service.keepReview('left');
    expect(service.getAssignment('left')).toMatchObject({
      opened: 'rt',
      display: { editing: false },
    });
    service.closeReview('left');
    expect(service.getAssignment('left').display).toEqual({
      editing: false,
      collections: { default: 'edit', seg2: 'view' },
    });
    service.unshareCollection('seg2');
    expect(service.getAssignment('left')).toEqual(before.assignment);
  });

  it('keeps the lock with findings from the overlay menu, and counts them as its own', async () => {
    const { service, before } = await lockedPane();
    await service.open('left', 'seg', { source: 'ct', view: {}, add: true });
    const overlay = shown(service, 'left');
    expect(overlay.assignment.display.editing).toBe(false);
    // A thumbnail opens over them, and closing it returns to them.
    await service.open('left', 'rt');
    service.closeReview('left');
    expect(shown(service, 'left')).toEqual(overlay);
    service.closeReview('left');
    expect(shown(service, 'left')).toEqual(before);
  });

  it('stays view-only in the projections of its review and in the planes that it moves', async () => {
    const { service } = setup();
    layout(service, { axial: ['other'], sagittal: ['other'], coronal: ['other'] }, true);
    await service.setAssignments(
      ['axial', 'sagittal'].map(viewportId => ({
        viewportId,
        source: 'other',
        display: { editing: false },
      }))
    );
    const before = PLANES.map(plane => service.getAssignment(plane));
    await service.open('axial', 'seg');
    const saved = service.captureLayout();
    service.keepReview('axial');
    const isEditable = () => PLANES.map(plane => service.getAssignment(plane).display.editing);
    expect(isEditable()).toEqual([false, false, undefined]);
    service.restoreLayout(saved);
    expect(isEditable()).toEqual([false, false, undefined]);

    await service.open('axial', 'segOfMr');
    service.closeReview('axial');
    expect(PLANES.map(plane => service.getAssignment(plane).source)).toEqual(['ct', 'ct', 'ct']);
    expect(service.isLocked('axial')).toBe(true);
    expect(before.map(pane => pane.source)).toEqual(['other', 'other', 'other']);
  });

  it('is not what a review makes of an ordinary pane', async () => {
    const { service } = setup();
    layout(service, { left: ['ct'], right: ['other'] });
    for (const id of ['left', 'right']) {
      await service.open(id, 'seg');
      expect(service.getAssignment(id).display.editing).toBe(false);
      expect(service.isLocked(id)).toBe(false);
      service.keepReview(id);
      expect(service.getAssignment(id).display.editing).toBeUndefined();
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
  const editing = (service: Service) =>
    PLANES.map(plane => service.getAssignment(plane).display?.editing);

  it('keeps the current protocol lock when Close restores images to a reused pane id', async () => {
    const { service } = setup();
    layout(service, { sagittal: ['other'] });
    await service.open('sagittal', 'rt');
    const original = service.captureLayout();
    applyProtocol(service, 'sagittal');
    expect(service.isLocked('sagittal')).toBe(true);
    const saved = service.captureLayout();

    service.closeReview('axial');
    const checkReturn = () => {
      expect(service.getReview('sagittal')).toBeUndefined();
      expect(service.getAssignment('sagittal').source).toBe('other');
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
    expect(service.getAssignment('left').source).toBe('ct');
    expect(service.isLocked('left')).toBe(true);

    service.setDisplays([{ viewportId: 'left', display: { collections: { default: 'edit' } } }]);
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
    ['closed', (service: Service) => service.closeReview('axial')],
    ['closed from a view-only plane', (service: Service) => service.closeReview('coronal')],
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
    expect(PLANES.map(plane => service.getReview(plane))).toEqual(['seg', 'seg', 'seg']);
    expect(PLANES.map(plane => service.isLocked(plane))).toEqual([false, true, true]);
    await end(service);
    expect(PLANES.map(plane => service.getReview(plane))).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
    expect(editing(service)).toEqual([undefined, false, false]);
  });

  it.each([
    ['loaded', ['copy'], true, (service: Service) => editCopy(service, 'left', 'seg')],
    ['kept', ['seg'], undefined, (service: Service) => service.keepReview('left')],
    ['closed', [], undefined, (service: Service) => service.closeReview('left')],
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
        const { display } = service.getAssignment(plane);
        expect(service.getReview(plane)).toBeUndefined();
        expect(collectionsOf(service, plane)).toEqual(findings);
        // Only the first plane can have the pen.
        expect(display?.editing).toBe(index ? false : edits);
        expect(display?.activeSegmentationId).toBe(index || !edits ? undefined : 'copy');
      }
    }
  });
});

describe('keeping the findings of a review', () => {
  it('shows them read-only in every pane that they fit, now and later, without a review', async () => {
    const { service } = setup();
    layout(service, { left: ['other'], right: ['ct'], fit: ['ac'], far: ['mr'] });
    // The frame of reference decides for images that the findings do not name.
    const seg = service.servicesManager.services.displaySetService.getDisplaySetByUID('seg');
    Object.assign(seg, { FrameOfReferenceUID: 'frame', isReconstructable: true });
    await service.open('left', 'seg');
    expect(service.isReviewed('left', 'seg')).toBe(true);

    expect(service.keepReview('left')).toBe(true);
    const kept = { display: { collections: { default: 'edit', seg: 'view' } } };
    // The pane keeps the images, and is no longer view-only.
    expect(service.getAssignment('left')).toEqual({ viewportId: 'left', source: 'ct', ...kept });
    expect(service.getAssignment('right')).toEqual({ viewportId: 'right', source: 'ct', ...kept });
    expect(service.getAssignment('fit')).toEqual({ viewportId: 'fit', source: 'ac', ...kept });
    expect(service.getAssignment('far')).toEqual({ viewportId: 'far', source: 'mr' });
    expect(service.getReview('left')).toBeUndefined();
    expect(service.isReviewed('left', 'seg')).toBe(false);
    expect(service.keepReview('far')).toBe(false);

    // The reader opens the stored object again: closing that returns here.
    const before = shown(service, 'left');
    await service.open('left', 'seg');
    expect(service.getReview('left')).toBe('seg');
    service.closeReview('left');
    expect(shown(service, 'left')).toEqual(before);
    expect(service.closeReview('left')).toBe(false);

    layout(service, { later: ['ct'] });
    expect(service.getAssignment('later')).toEqual({ viewportId: 'later', source: 'ct', ...kept });
  });

  it('ends the review in its projections and in older layouts', async () => {
    const { service } = setup();
    layout(service, { left: ['other'], right: ['mr'] });
    await service.open('left', 'seg');
    const saved = service.captureLayout();
    service.toggleOneUp();
    service.keepReview('left');
    service.restoreLayout(saved);
    expect(service.getReview('left')).toBeUndefined();
    expect(service.getAssignment('left')).toMatchObject({
      source: 'ct',
      display: { collections: { seg: 'view' } },
    });
    expect(service.getAssignment('left').display.editing).toBeUndefined();
    expect(collectionsOf(service, 'right')).toEqual([]);
  });

  it('keeps one of several findings and goes on with the review of the others', async () => {
    const { service } = setup();
    layout(service, { left: ['ct'], right: ['ct'] });
    await service.open('left', 'seg', { source: 'ct', view: {}, add: true });
    await service.open('left', 'rt', { source: 'ct', view: {}, add: true });
    // From the panel, the findings under the ones that the pane opened last.
    expect(service.keepReview('left', 'seg')).toBe(true);
    expect(service.getReview('left')).toBe('rt');
    expect(service.isReviewed('left', 'seg')).toBe(false);
    expect(collectionsOf(service, 'right')).toEqual(['seg']);
    service.closeReview('left');
    expect(service.getReview('left')).toBeUndefined();
    expect(collectionsOf(service, 'left')).toEqual(['seg']);
  });

  it('forgets the findings when their display set leaves the study', async () => {
    const { service, remove } = setup();
    layout(service, { left: ['ct'], right: ['ct'] });
    await service.open('left', 'seg');
    service.keepReview('left');
    remove('seg');
    expect(service.getAssignment('left')).toEqual({ viewportId: 'left', source: 'ct' });
    expect(service.getAssignment('right')).toEqual({ viewportId: 'right', source: 'ct' });
    expect(service.getCollectionShares()).toEqual([]);
  });
});
