/**
 * The report commands against the real Cornerstone 6 annotation store. The
 * grid, the catalog and the store function are stand-ins; no viewport is
 * mounted. `reportRowLifetime.test.ts` runs them with the real grid.
 */
import { metaData } from '@cornerstonejs/core';
import { annotation, collections } from '@cornerstonejs/tools';

import commandsModule from './commandsModule';
import { extendStructuredReportDisplaySet } from './getSopClassHandlerModule';
import { getStructuredReportSession } from './structuredReport/sessions';
import {
  ctDisplaySet,
  imageMetadataProvider,
  lengthGroup,
  measurementReport,
  pointGroup,
} from './structuredReport/__tests__/reportFixtures';

jest.mock('@ohif/i18n', () => ({ __esModule: true, default: { t: (key: string) => key } }));
jest.mock('@ohif/ui-next', () => ({ DiscardChanges: () => null }));

const mockGenerateReport = jest.fn();
jest.mock('./utils/generateReport', () => ({
  __esModule: true,
  default: (...args: unknown[]) => mockGenerateReport(...args),
}));

metaData.addProvider(imageMetadataProvider, 10000);

function setup({ disableEditing = false, viewOnly = false, profile = undefined } = {}) {
  const catalog: Record<string, any>[] = [ctDisplaySet('ct', ['sop-1', 'sop-2'])];
  const displaySetService = {
    EVENTS: { DISPLAY_SETS_ADDED: 'added', DISPLAY_SETS_REMOVED: 'removed' },
    subscribe: () => ({ unsubscribe: () => undefined }),
    getActiveDisplaySets: () => catalog,
    getDisplaySetByUID: (id: string) => catalog.find(ds => ds.displaySetInstanceUID === id),
    // The one row that holds an instance, as the display set service finds it.
    getDisplaySetForSOPInstanceUID: jest.fn((sop: string, series?: string) => {
      const holders = catalog.filter(
        ds =>
          (!series || ds.SeriesInstanceUID === series) &&
          ds.instances?.some(item => item.SOPInstanceUID === sop)
      );
      return holders.length === 1 ? holders[0] : undefined;
    }),
    notifyDisplaySetUpdated: jest.fn(),
    load: (id: string) => catalog.find(ds => ds.displaySetInstanceUID === id).load({}),
  };
  let assignment: Record<string, any> = {
    viewportId: 'vp',
    source: 'ct',
    opened: 'sr-1',
    display: { collections: { 'sr-1': 'view' }, editing: false },
  };
  const viewportGridService = {
    getActiveViewportId: () => 'vp',
    get: () => assignment,
    isLocked: () => viewOnly,
    /** The grid ends a review only where the report still shows. */
    keepReview: jest.fn((_viewportId, id, { access, drawTo }) => {
      if (!assignment.display?.collections?.[id]) {
        return false;
      }
      const display = { collections: { [id]: access }, drawTo, editing: true };
      assignment = { ...assignment, opened: undefined, display };
      return true;
    }),
    forgetCollection: jest.fn(),
    open: jest.fn(async (..._args: unknown[]) => ({ status: 'opened' })),
  };
  const uiDialogService = { show: jest.fn(), hide: jest.fn() };
  const viewport = { setViewReference: jest.fn(), render: jest.fn() };
  const servicesManager: Record<string, any> = {
    services: {
      displaySetService,
      viewportGridService,
      uiDialogService,
      cornerstoneViewportService: { getCornerstoneViewport: () => viewport },
      measurementService: {
        getSourceMappings: () => [{ annotationType: 'Length' }],
        getViewportMeasurements: () => [],
      },
      userAuthenticationService: { getUser: () => (profile ? { profile } : undefined) },
      customizationService: {
        getCustomization: (id: string) =>
          id === 'panelMeasurement.disableEditing' ? disableEditing : undefined,
      },
    },
  };
  const storeFn = jest.fn();
  const commandsManager = { runCommand: jest.fn(() => storeFn) };
  const dataSource = { retrieve: { bulkDataURI: jest.fn() } };
  const extensionManager = {
    getDataSources: () => [dataSource],
    getActiveDataSource: () => [dataSource],
  };
  const { actions } = commandsModule({
    servicesManager,
    extensionManager,
    commandsManager,
  } as never);

  /** A row of a report instance made by the SR handler, under the id of the caller. */
  const reportRow = (displaySetInstanceUID: string, instance: Record<string, any>) => {
    const row: Record<string, any> = {
      displaySetInstanceUID,
      dataSourceName: 'dicomweb',
      instances: [instance],
    };
    extendStructuredReportDisplaySet(row as never, { servicesManager, extensionManager } as never);
    return row;
  };
  const sr = reportRow(
    'sr-1',
    measurementReport([
      lengthGroup({ tuid: 'tuid-1', sop: 'sop-1' }),
      lengthGroup({ tuid: 'tuid-2', sop: 'sop-2' }),
      pointGroup({ tuid: 'tuid-3', sop: 'sop-2' }),
    ])
  );
  catalog.push(sr);

  return {
    actions,
    catalog,
    reportRow,
    session: getStructuredReportSession(servicesManager as never, extensionManager as never),
    sr,
    storeFn,
    uiDialogService,
    viewport,
    displaySetService,
    viewportGridService,
    getPane: () => assignment,
  };
}

const storedReport = {
  SOPClassUID: '1.2.840.10008.5.1.4.1.1.88.33',
  StudyInstanceUID: 'study-1',
  SeriesInstanceUID: 'sr-series',
  SOPInstanceUID: 'new-sop',
  ContentSequence: [
    {
      ValueType: 'CONTAINER',
      ConceptNameCodeSequence: [{ CodeValue: '126010', CodingSchemeDesignator: 'DCM' }],
      ContentSequence: [{}],
    },
  ],
};

const uidsOf = (collectionId: string) =>
  annotation.state.getAnnotations({ collectionId }).map(record => record.annotationUID);

describe('report commands', () => {
  let context: ReturnType<typeof setup>;

  beforeEach(() => {
    mockGenerateReport.mockReset();
    mockGenerateReport.mockImplementation(() => ({ ...storedReport }));
  });

  afterEach(() => {
    context?.session.end();
    annotation.state.removeAllAnnotations();
  });

  /** A context whose report the viewport has loaded for editing. */
  async function loaded(options?: Parameters<typeof setup>[0]) {
    context = setup(options);
    await context.actions.editStructuredReport({ displaySetInstanceUID: 'sr-1' });
    return context;
  }

  /** The catalog receives the instance that the archive confirms. */
  function delivers(name: string, whileStoring?: () => void) {
    const instance = measurementReport([], { imageId: `dicomweb:${name}`, SOPInstanceUID: name });
    context.storeFn.mockImplementationOnce(async () => {
      whileStoring?.();
      context.catalog.push(context.reportRow(`sr-${name}`, instance));
      return { kind: 'stored', instance };
    });
    return instance;
  }

  it('loads a report where it is: the same findings, editable in the viewport', async () => {
    context = setup();
    const { actions, displaySetService, session, sr, viewportGridService } = context;
    await displaySetService.load('sr-1');
    const uids = uidsOf('sr-1');

    const result = await actions.editStructuredReport({
      displaySetInstanceUID: 'sr-1',
      viewportId: 'vp',
    });

    expect(result).toEqual({
      collectionId: 'sr-1',
      StudyInstanceUID: 'study-1',
      SeriesInstanceUIDs: ['ct-series'],
    });
    expect(viewportGridService.open).not.toHaveBeenCalled();
    expect(viewportGridService.keepReview.mock.calls).toEqual([
      ['vp', 'sr-1', { access: 'edit', drawTo: 'sr-1' }],
    ]);
    expect(uidsOf('sr-1')).toEqual(uids);
    uids.forEach(uid => expect(annotation.get(uid).isReadOnly).toBe(false));
    expect(session.getUnlockedReport('sr-1')).toBe(sr);
    expect(session.hasUnsavedChanges()).toBe(false);

    // Loading it again keeps the edits.
    annotation.state.updateAnnotationData(uids[0], { label: 'Edited' });
    await actions.editStructuredReport({ displaySetInstanceUID: 'sr-1' });
    expect(uidsOf('sr-1')).toEqual(uids);
    expect(annotation.state.getAnnotation(uids[0]).data.label).toBe('Edited');
  });

  it('opens the report in a viewport that does not show it, then loads it there', async () => {
    context = setup();
    const { actions, viewportGridService, getPane } = context;
    viewportGridService.open.mockImplementationOnce(async () => {
      Object.assign(getPane(), { display: { collections: { 'sr-1': 'view' } } });
      return { status: 'opened' };
    });
    Object.assign(getPane(), { opened: undefined, display: undefined });

    await actions.editStructuredReport({ displaySetInstanceUID: 'sr-1', viewportId: 'vp' });

    expect(viewportGridService.open.mock.calls).toEqual([['vp', 'sr-1']]);
    expect(getPane().display).toMatchObject({ drawTo: 'sr-1', editing: true });
  });

  it.each([
    ['where editing is turned off', { disableEditing: true }, 'turned off'],
    ['in a view-only viewport', { viewOnly: true }, 'view-only'],
  ])('keeps the findings read-only %s', async (_name, options, message) => {
    context = setup(options);
    const { actions, displaySetService, session, viewportGridService } = context;
    await displaySetService.load('sr-1');

    await expect(actions.editStructuredReport({ displaySetInstanceUID: 'sr-1' })).rejects.toThrow(
      message
    );

    uidsOf('sr-1').forEach(uid => expect(annotation.get(uid).isReadOnly).toBe(true));
    expect(session.getUnlockedReport('sr-1')).toBeUndefined();
    expect(viewportGridService.keepReview).not.toHaveBeenCalled();
  });

  it('keeps the findings read-only when the viewport moved on, or cannot open them', async () => {
    context = setup();
    const { actions, session, getPane, viewportGridService } = context;
    Object.assign(getPane(), { display: undefined });
    const edit = () => actions.editStructuredReport({ displaySetInstanceUID: 'sr-1' });

    // The report opened, and another series took the viewport while it loaded.
    await expect(edit()).rejects.toThrow('no longer shows this report');
    viewportGridService.open.mockResolvedValueOnce({ status: 'ambiguous' });
    await expect(edit()).rejects.toThrow('Open the report on its source images');
    viewportGridService.open.mockResolvedValueOnce({ status: 'rejected' });
    await expect(edit()).resolves.toBeNull();

    uidsOf('sr-1').forEach(uid => expect(annotation.get(uid).isReadOnly).toBe(true));
    expect(session.getUnlockedReport('sr-1')).toBeUndefined();
  });

  it.each([
    [{ family_name: 'Editor', given_name: 'Eve' }, 'Editor^Eve'],
    [{ name: 'Editor Name' }, 'Editor Name'],
    [{ sub: 'account_1', email: 'private@example.invalid' }, undefined],
  ])('uses only the authenticated editor name as observer (%j)', async (profile, expected) => {
    const { actions, storeFn } = await loaded({ profile });
    storeFn.mockResolvedValue({ kind: 'download' });
    const report = { displaySetInstanceUID: 'sr-1', dataSource: 'download' };
    await actions.saveStructuredReport(report);
    expect(mockGenerateReport.mock.calls[0][1].PersonName).toBe(expected);
    await actions.saveStructuredReport({
      ...report,
      options: { PersonName: 'Configured^Observer' },
    });
    expect(mockGenerateReport.mock.calls[1][1].PersonName).toBe('Configured^Observer');
  });

  it('saves the whole report, hidden findings included, each time after the last stored one', async () => {
    const { actions, session, sr } = await loaded();
    const [hidden] = uidsOf('sr-1');
    expect(annotation.get(hidden).display.setVisible(false)).toBe(true);
    annotation.state.updateAnnotationData(hidden, { label: 'Edited' });
    const instance = delivers('first');

    const save = () =>
      actions.saveStructuredReport({ displaySetInstanceUID: 'sr-1', dataSource: 'dicomweb' });
    await expect(save()).resolves.toEqual({
      receipt: { kind: 'stored', instance },
      displaySetInstanceUID: 'sr-first',
    });

    const [annotations, options, , sourceInstance] = mockGenerateReport.mock.calls[0];
    expect(annotations.map(record => record.annotationUID)).toEqual(uidsOf('sr-1'));
    expect(annotations).toHaveLength(3);
    expect(options.predecessorImageId).toBe('dicomweb:sr-predecessor');
    expect(sourceInstance).toBe(sr.instance);
    expect(session.hasUnsavedChanges()).toBe(false);
    // The findings stay where they are, and stand for the new version too.
    expect(session.getUnlockedReport('sr-1')).toBe(sr);
    expect(context.catalog.at(-1).resolveOpen()).toBe('sr-1');

    delivers('second');
    await save();
    expect(mockGenerateReport.mock.calls[1][1].predecessorImageId).toBe('dicomweb:first');
    // The dialog can ask for a new series.
    delivers('third');
    await actions.saveStructuredReport({
      displaySetInstanceUID: 'sr-1',
      dataSource: 'dicomweb',
      options: { predecessorImageId: null },
    });
    expect(mockGenerateReport.mock.calls[2][1].predecessorImageId).toBeNull();
  });

  it('writes other measurements into the report, with what the panel says of them', async () => {
    const { actions, storeFn } = await loaded();
    const [finding] = annotation.state.getAnnotations({ collectionId: 'sr-1' });
    annotation.state.addAnnotations([
      { ...JSON.parse(JSON.stringify(finding)), annotationUID: 'drawn', collectionId: undefined },
    ]);
    storeFn.mockResolvedValue({ kind: 'download' });
    // The second one is in the report: it is written once.
    const measurementData = [
      { uid: 'drawn', label: 'From the panel' },
      { uid: finding.annotationUID, label: 'From the panel too' },
    ];

    await actions.saveStructuredReport({
      displaySetInstanceUID: 'sr-1',
      dataSource: 'download',
      measurementData,
    });

    const [annotations, , overrides] = mockGenerateReport.mock.calls[0];
    expect(annotations.map(record => record.annotationUID)).toEqual([...uidsOf('sr-1'), 'drawn']);
    expect(overrides).toEqual(measurementData);
  });

  it('keeps the changes unsaved after a local export, an unconfirmed store and a failure', async () => {
    const { actions, session, storeFn } = await loaded();
    annotation.state.updateAnnotationData(uidsOf('sr-1')[0], { label: 'Edited' });
    const save = (dataSource: string) =>
      actions.saveStructuredReport({ displaySetInstanceUID: 'sr-1', dataSource });

    storeFn.mockResolvedValueOnce({ kind: 'download' });
    await expect(save('download')).resolves.toEqual({ receipt: { kind: 'download' } });
    storeFn.mockResolvedValueOnce({ kind: 'stored', instance: storedReport });
    await expect(save('dicomweb')).rejects.toThrow('stay unsaved');
    storeFn.mockRejectedValueOnce(new Error('503 from the archive'));
    await expect(save('dicomweb')).rejects.toThrow('503 from the archive');

    expect(session.hasUnsavedChanges()).toBe(true);
    expect(session.getPredecessorImageId('sr-1')).toBe('dicomweb:sr-predecessor');
  });

  it('keeps a change unsaved that is made while the report is stored', async () => {
    const { actions, session } = await loaded();
    delivers('first', () => annotation.state.removeAnnotation(uidsOf('sr-1')[0]));

    await actions.saveStructuredReport({ displaySetInstanceUID: 'sr-1', dataSource: 'dicomweb' });
    expect(session.hasUnsavedChanges()).toBe(true);
    expect(session.getPredecessorImageId('sr-1')).toBe('dicomweb:first');
  });

  it('saves a report whose row left the catalog, in the context of the report itself', async () => {
    const { actions, catalog, sr, storeFn } = await loaded();
    catalog.splice(catalog.indexOf(sr), 1);
    sr.release();
    storeFn.mockResolvedValue({ kind: 'download' });

    await actions.saveStructuredReport({ displaySetInstanceUID: 'sr-1', dataSource: 'download' });

    const [annotations, options, , sourceInstance] = mockGenerateReport.mock.calls[0];
    expect(annotations).toHaveLength(3);
    expect(options.predecessorImageId).toBe('dicomweb:sr-predecessor');
    expect(sourceInstance).toBe(sr.instance);
  });

  it('saves nothing for a report that is not loaded for editing', async () => {
    context = setup();
    await context.displaySetService.load('sr-1');
    await expect(
      context.actions.saveStructuredReport({
        displaySetInstanceUID: 'sr-1',
        dataSource: 'dicomweb',
      })
    ).rejects.toThrow('no loaded report sr-1');
    expect(context.storeFn).not.toHaveBeenCalled();
  });

  it('deletes a loaded report, after a question when it has unsaved changes', async () => {
    const { actions, session, sr, uiDialogService, viewportGridService } = await loaded();
    const remove = () => actions.deleteStructuredReport({ displaySetInstanceUID: 'sr-1' });
    const answer = async (choose: (dialog: Record<string, any>) => void) => {
      const result = remove();
      choose(uiDialogService.show.mock.lastCall[0]);
      return result;
    };
    annotation.state.updateAnnotationData(uidsOf('sr-1')[0], { label: 'Edited' });

    await expect(answer(dialog => dialog.contentProps.onDecision(false))).resolves.toBe(false);
    await expect(answer(dialog => dialog.onClose(dialog.id))).resolves.toBe(false);
    expect(uidsOf('sr-1')).toHaveLength(3);
    expect(viewportGridService.forgetCollection).not.toHaveBeenCalled();

    await expect(answer(dialog => dialog.contentProps.onDecision(true))).resolves.toBe(true);
    expect(viewportGridService.forgetCollection.mock.calls).toEqual([['sr-1']]);
    expect(collections.get('sr-1')).toBeUndefined();
    expect(sr.isLoaded).toBe(false);
    expect(session.hasUnsavedChanges()).toBe(false);
    await expect(remove()).resolves.toBe(false);
    expect(uiDialogService.show).toHaveBeenCalledTimes(3);
  });

  it('deletes a loaded report without changes at once, and leaves one that is only open', async () => {
    context = setup();
    const { actions, displaySetService, uiDialogService } = context;
    await displaySetService.load('sr-1');
    const remove = () => actions.deleteStructuredReport({ displaySetInstanceUID: 'sr-1' });
    await expect(remove()).resolves.toBe(false);
    expect(uidsOf('sr-1')).toHaveLength(3);

    await actions.editStructuredReport({ displaySetInstanceUID: 'sr-1' });
    await expect(remove()).resolves.toBe(true);
    expect(uiDialogService.show).not.toHaveBeenCalled();
    expect(collections.get('sr-1')).toBeUndefined();
  });

  it.each([
    {
      ValueType: 'CONTAINER',
      ConceptNameCodeSequence: { CodeValue: '111028', CodingSchemeDesignator: 'DCM' },
      ContentSequence: [{}],
    },
    {
      ValueType: 'CONTAINER',
      ConceptNameCodeSequence: { CodeValue: '126010', CodingSchemeDesignator: '99LOCAL' },
      ContentSequence: [{}],
    },
    { ...storedReport.ContentSequence[0], ContentSequence: [] },
  ])('does not mistake the fifth item for imaging measurements (%j)', async fifth => {
    context = setup();
    const { actions, storeFn } = context;
    await context.displaySetService.load('sr-1');
    mockGenerateReport.mockReturnValueOnce({
      ...storedReport,
      ContentSequence: [{}, {}, {}, {}, fifth],
    });
    await expect(
      actions.storeMeasurements({ collectionId: 'sr-1', dataSource: 'dicomweb' })
    ).rejects.toThrow('no imaging measurements');
    expect(storeFn).not.toHaveBeenCalled();
  });

  it('returns the receipt of the store for measurements of the measurement service', async () => {
    context = setup();
    const { actions, storeFn } = context;
    await context.displaySetService.load('sr-1');
    const [record] = annotation.state.getAnnotations({ collectionId: 'sr-1' });
    storeFn.mockResolvedValue({ kind: 'copyToClipboard' });

    await expect(
      actions.storeMeasurements({
        measurementData: [{ uid: record.annotationUID, label: 'From the panel' }],
        dataSource: 'copyToClipboard',
      })
    ).resolves.toEqual({ kind: 'copyToClipboard' });
    expect(mockGenerateReport.mock.calls[0][2]).toEqual([
      { uid: record.annotationUID, label: 'From the panel' },
    ]);

    await expect(
      actions.storeMeasurements({ measurementData: [{ uid: 'gone' }], dataSource: 'download' })
    ).rejects.toThrow('gone');
  });

  it('steps through the findings of the report that a pane opened', async () => {
    context = setup();
    const { actions, viewport, viewportGridService, sr } = context;
    await context.displaySetService.load('sr-1');

    await expect(
      actions.navigateStructuredReportFinding({ viewportId: 'vp', direction: 1 })
    ).resolves.toBe(0);
    expect(viewport.setViewReference).toHaveBeenLastCalledWith(sr.measurements[0].viewReference);
    expect(annotation.selection.isAnnotationSelected(sr.measurements[0].annotationUID)).toBe(true);
    await expect(
      actions.navigateStructuredReportFinding({ viewportId: 'vp', direction: 1 })
    ).resolves.toBe(1);
    await expect(
      actions.navigateStructuredReportFinding({ viewportId: 'vp', direction: -1 })
    ).resolves.toBe(0);

    // A finding on another display set opens the report there.
    sr.measurements[2] = { ...sr.measurements[2], displaySetInstanceUID: 'ct-other' };
    await expect(
      actions.navigateStructuredReportFinding({ viewportId: 'vp', findingIndex: 2 })
    ).resolves.toBe(2);
    expect(viewportGridService.open).toHaveBeenCalledWith('vp', 'sr-1', {
      source: 'ct-other',
      view: { initialViewReference: sr.measurements[2].viewReference },
    });
  });

  it('steps through the findings that are left in a loaded report', async () => {
    const { actions, viewport, sr } = await loaded();
    const [first, second, third] = sr.measurements;
    annotation.state.removeAnnotation(second.annotationUID);
    const step = () => actions.navigateStructuredReportFinding({ viewportId: 'vp', direction: 1 });

    await expect(step()).resolves.toBe(first.index);
    await expect(step()).resolves.toBe(third.index);
    expect(viewport.setViewReference).toHaveBeenLastCalledWith(third.viewReference);
    await expect(step()).resolves.toBe(first.index);
    await expect(
      actions.navigateStructuredReportFinding({ viewportId: 'vp', findingIndex: second.index })
    ).resolves.toBeUndefined();
  });

  it('steps from the finding already shown when the grid opened the report', async () => {
    context = setup();
    const { actions, viewport, sr } = context;
    await context.displaySetService.load('sr-1');
    Object.assign(viewport, {
      isReferenceViewable: reference => reference === sr.measurements[0].viewReference,
    });
    await expect(
      actions.navigateStructuredReportFinding({ viewportId: 'vp', direction: 1 })
    ).resolves.toBe(1);
    expect(viewport.setViewReference).toHaveBeenLastCalledWith(sr.measurements[1].viewReference);
  });

  it('lets the grid load and place an ordinary report open', async () => {
    context = setup();
    const { actions, viewportGridService } = context;
    await actions.openStructuredReport({ viewportId: 'vp', displaySetInstanceUID: 'sr-1' });
    expect(viewportGridService.open).toHaveBeenCalledWith('vp', 'sr-1');
  });

  it('opens a report on the display set of a chosen finding, at that finding', async () => {
    context = setup();
    const { actions, viewportGridService, sr } = context;

    await context.displaySetService.load('sr-1');
    await actions.openStructuredReport({
      viewportId: 'vp',
      displaySetInstanceUID: 'sr-1',
      findingIndex: 0,
    });

    expect(viewportGridService.open).toHaveBeenCalledWith('vp', 'sr-1', {
      source: 'ct',
      view: { initialViewReference: sr.measurements[0].viewReference },
    });
  });
});
