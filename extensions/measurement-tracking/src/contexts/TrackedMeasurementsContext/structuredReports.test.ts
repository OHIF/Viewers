import {
  getReportTarget,
  getDisplayedReportFilter,
  withLoadedReportSeries,
  isDrawing,
  trackedEditableFilter,
} from './structuredReports';

describe('structured reports in tracking', () => {
  const identity = {
    StudyInstanceUID: 'study',
    SeriesInstanceUID: 'sr-series',
    SOPInstanceUID: 'sr-sop',
  };
  const copy = {
    id: 'copy',
    kind: 'annotation',
    collectionId: 'copy',
    provenance: { sourceId: 'sr', displaySetInstanceUID: 'sr', ...identity },
  };
  const catalog = {
    sr: {
      ...identity,
      isImagingMeasurementReport: true,
      measurements: [{ displaySetInstanceUID: 'a' }, { displaySetInstanceUID: 'b' }],
    },
    a: { SeriesInstanceUID: 'ct' },
    b: { SeriesInstanceUID: 'pt' },
  };
  const servicesWith = ({
    rows = catalog as Record<string, unknown>,
    shares = [{ collectionId: 'copy', sourceDisplaySetIds: ['a', 'b'] }],
    workingCopy = copy as unknown,
  } = {}) =>
    ({
      services: {
        viewportGridService: { getCollectionShares: () => shares },
        displaySetService: { getDisplaySetByUID: id => rows[id] },
        segmentationService: { getWorkingCopy: id => (id === 'copy' ? workingCopy : undefined) },
      },
    }) as never;
  const services = servicesWith();
  // A pane that edits the copy after the grid dropped the report it opened and its share.
  const editor = { source: 'a', display: { drawTo: 'copy', collections: { copy: 'edit' } } };

  it('never starts a session for a report open for review', () => {
    expect(
      getReportTarget(services, { source: 'a', opened: 'sr', display: { editing: false } })
    ).toBeUndefined();
    expect(
      getReportTarget(services, { source: 'a', display: { drawTo: 'default' } })
    ).toBeUndefined();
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

  it('lists and tracks a loaded copy on a peer series without changing its edit target', () => {
    const { services: all } = services as { services: AppTypes.Services };
    const peer: AppTypes.ViewportGrid.PaneAssignment = {
      viewportId: 'peer',
      source: 'b',
      display: { collections: { default: 'edit', copy: 'edit' } },
    };
    const panes = new Map([['peer', { assignment: peer }]]);
    expect(withLoadedReportSeries(all, panes, ['ct'])).toEqual(['pt', 'ct']);
    expect(getDisplayedReportFilter(all, peer)({ collectionId: 'copy' })).toBe(true);
    expect(getDisplayedReportFilter(all, peer)({ collectionId: 'sr' })).toBe(false);
    expect(getReportTarget(services, peer)).toBeUndefined();
    peer.display.collections.copy = 'hide';
    expect(withLoadedReportSeries(all, panes, ['ct'])).toEqual(['ct']);
    expect(getDisplayedReportFilter(all, peer)({ collectionId: 'copy' })).toBe(false);
  });

  it('tracks the editable copy across the series referenced by its findings', () => {
    const report = getReportTarget(services, { source: 'a', display: { drawTo: 'copy' } });
    expect(report.series).toEqual(['ct', 'pt']);
    expect(report.study).toBe('study');
    expect(report.filter({ collectionId: 'copy' })).toBe(true);
    expect(report.filter({ collectionId: 'sr' })).toBe(false);
    expect(report.filter({ collectionId: 'default' })).toBe(false);
  });

  it('keeps tracking the copy with its own study when the catalog no longer holds its report', () => {
    const target = getReportTarget(servicesWith({ rows: { a: catalog.a }, shares: [] }), editor);
    expect(target).toMatchObject({ copy, study: 'study', series: ['ct'] });
    expect(target.filter({ collectionId: 'copy' })).toBe(true);
    expect(target.filter({ collectionId: 'sr' })).toBe(false);
  });

  it('takes nothing from another report that holds the id of the copy’s report', () => {
    const other = { ...catalog.sr, StudyInstanceUID: 'study-2', SOPInstanceUID: 'other-sop' };
    const target = getReportTarget(
      servicesWith({ rows: { ...catalog, sr: other }, shares: [] }),
      editor
    );
    expect(target).toMatchObject({ copy, study: 'study', series: ['ct'] });
  });

  it('tracks no copy without the study, series and SOP instance of its report', () => {
    for (const missing of ['StudyInstanceUID', 'SeriesInstanceUID', 'SOPInstanceUID']) {
      const provenance = { ...copy.provenance, [missing]: undefined };
      expect(
        getReportTarget(servicesWith({ workingCopy: { ...copy, provenance } }), editor)
      ).toBeUndefined();
    }
    const segmentationCopy = { ...copy, kind: 'segmentation' };
    expect(
      getReportTarget(servicesWith({ workingCopy: segmentationCopy }), editor)
    ).toBeUndefined();
  });

  it('keeps imported reports and their copies out of untrack, clear and save for new drawings', () => {
    expect(isDrawing({ collectionId: 'default' })).toBe(true);
    expect(isDrawing({ collectionId: 'sr', isReadOnly: true })).toBe(false);
    expect(isDrawing({ collectionId: 'copy' })).toBe(false);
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
