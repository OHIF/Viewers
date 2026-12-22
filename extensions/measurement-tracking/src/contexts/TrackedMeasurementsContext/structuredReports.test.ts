import {
  getReportTarget,
  getDisplayedReportFilter,
  withLoadedReportSeries,
  isDrawing,
  trackedEditableFilter,
} from './structuredReports';

describe('structured reports in tracking', () => {
  const report = { StudyInstanceUID: 'study', isImagingMeasurementReport: true };
  const catalog = {
    sr: report,
    loaded: report,
    a: { SeriesInstanceUID: 'ct' },
    b: { SeriesInstanceUID: 'pt' },
  };
  const servicesWith = ({
    rows = catalog as Record<string, unknown>,
    shares = [{ collectionId: 'loaded', sourceDisplaySetIds: ['a', 'b'] }],
  } = {}) =>
    ({
      services: {
        viewportGridService: { getCollectionShares: () => shares },
        displaySetService: { getDisplaySetByUID: id => rows[id] },
        structuredReportService: {
          getUnlockedReport: id => (id === 'loaded' ? report : undefined),
        },
      },
    }) as never;
  const services = servicesWith();

  it('never starts a session for a report that is open and not loaded', () => {
    const view = { editing: false, collections: { sr: 'view' } };
    expect(getReportTarget(services, { source: 'a', opened: 'sr', display: view })).toBeUndefined();
    expect(getReportTarget(services, { source: 'a', display: { drawTo: 'default' } })).toBe(
      undefined
    );
    // A collection that is no report is no target either.
    expect(getReportTarget(services, { source: 'a', display: { drawTo: 'other' } })).toBe(
      undefined
    );
  });

  it('lists the findings of the stored reports that the pane shows, and of no other', () => {
    const { services: all } = services as { services: AppTypes.Services };
    const filterOf = (collections?: Record<string, string>) =>
      getDisplayedReportFilter(all, collections && { source: 'a', display: { collections } });
    const isShown = filterOf({ default: 'edit', sr: 'view', a: 'view' });
    expect(isShown({ collectionId: 'sr' })).toBe(true);
    expect(isShown({ collectionId: 'a' })).toBe(false);
    expect(isShown({ collectionId: 'default' })).toBe(false);
    expect(filterOf({ sr: 'hide' })({ collectionId: 'sr' })).toBe(false);
    expect(filterOf()({ collectionId: 'sr' })).toBe(false);
  });

  it('lists and tracks a loaded report on a peer series without changing its edit target', () => {
    const { services: all } = services as { services: AppTypes.Services };
    const peer: AppTypes.ViewportGrid.PaneAssignment = {
      viewportId: 'peer',
      source: 'b',
      display: { collections: { default: 'edit', loaded: 'edit' } },
    };
    const panes = new Map([['peer', { assignment: peer }]]);
    expect(withLoadedReportSeries(all, panes, ['ct'])).toEqual(['pt', 'ct']);
    expect(getDisplayedReportFilter(all, peer)({ collectionId: 'loaded' })).toBe(true);
    expect(getDisplayedReportFilter(all, peer)({ collectionId: 'sr' })).toBe(false);
    expect(getReportTarget(services, peer)).toBeUndefined();
    peer.display.collections.loaded = 'hide';
    expect(withLoadedReportSeries(all, panes, ['ct'])).toEqual(['ct']);
    expect(getDisplayedReportFilter(all, peer)({ collectionId: 'loaded' })).toBe(false);
  });

  it('tracks a loaded report across the series referenced by its findings', () => {
    const target = getReportTarget(services, { source: 'a', display: { drawTo: 'loaded' } });
    expect(target).toMatchObject({ id: 'loaded', study: 'study', series: ['ct', 'pt'] });
    expect(target.filter({ collectionId: 'loaded' })).toBe(true);
    expect(target.filter({ collectionId: 'sr' })).toBe(false);
    expect(target.filter({ collectionId: 'default' })).toBe(false);
  });

  it('keeps tracking a loaded report when the catalog no longer holds it', () => {
    const editor = { source: 'a', display: { drawTo: 'loaded', collections: { loaded: 'edit' } } };
    const target = getReportTarget(servicesWith({ rows: { a: catalog.a }, shares: [] }), editor);
    expect(target).toMatchObject({ id: 'loaded', study: 'study', series: ['ct'] });
  });

  it('keeps reports, loaded or not, out of untrack, clear and save for new drawings', () => {
    expect(isDrawing({ collectionId: 'default' })).toBe(true);
    expect(isDrawing({ collectionId: 'sr', isReadOnly: true })).toBe(false);
    expect(isDrawing({ collectionId: 'loaded' })).toBe(false);
    expect(isDrawing(undefined)).toBe(false);
  });

  it('saves only the editable measurements of the tracked study and series', () => {
    const filter = trackedEditableFilter({ trackedStudy: 'study-1', trackedSeries: ['ct'] });
    const measurement = (overrides: Record<string, unknown>) => ({
      isReadOnly: false,
      referenceStudyUID: 'study-1',
      referenceSeriesUID: 'ct',
      ...overrides,
    });

    expect(filter(measurement({}))).toBe(true);
    // A report open for review: it would be saved twice.
    expect(filter(measurement({ isReadOnly: true }))).toBe(false);
    expect(filter(measurement({ referenceSeriesUID: 'mr' }))).toBe(false);
    expect(filter(measurement({ referenceStudyUID: 'study-2' }))).toBe(false);
  });
});
