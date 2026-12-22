/**
 * The report commands against the real Cornerstone 6 annotation store and the
 * real working copies of the segmentation service. The grid, the catalog and
 * the store function are stand-ins; no viewport is mounted.
 */
import { metaData } from '@cornerstonejs/core';
import { annotation, collections } from '@cornerstonejs/tools';

import { discardCopy } from '../../cornerstone/src/utils/segmentationWorkingCopies';
import SegmentationService from '../../cornerstone/src/services/SegmentationService/SegmentationService';
import commandsModule from './commandsModule';
import { extendStructuredReportDisplaySet } from './getSopClassHandlerModule';
import {
  ctDisplaySet,
  imageMetadataProvider,
  lengthGroup,
  measurementReport,
  pointGroup,
} from './structuredReport/__tests__/reportFixtures';

jest.mock('@ohif/i18n', () => ({ __esModule: true, default: { t: (key: string) => key } }));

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
  const shares: Record<string, any>[] = [
    { collectionId: 'sr-1', displaySetId: 'sr-1', sourceDisplaySetIds: ['ct'], access: 'view' },
  ];
  const viewportGridService = {
    getAssignment: () => assignment,
    getReviewViewportIds: (id: string) => [id],
    isLocked: () => viewOnly,
    setDisplays: jest.fn(([next]) => {
      assignment = { ...assignment, display: next.display };
    }),
    getCollectionShares: () => shares,
    shareCollection: jest.fn(share => shares.push(share)),
    forgetCollection: jest.fn(),
    getState: () => ({ viewports: new Map([['vp', { viewportId: 'vp', assignment }]]) }),
    open: jest.fn(async () => ({ status: 'opened' })),
  };
  const viewport = { setViewReference: jest.fn(), render: jest.fn() };
  const servicesManager: Record<string, any> = {
    services: {
      displaySetService,
      viewportGridService,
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
  const segmentationService = new SegmentationService({ servicesManager } as never);
  segmentationService.onModeEnter();
  servicesManager.services.segmentationService = segmentationService;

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
    sr,
    storeFn,
    viewport,
    segmentationService,
    displaySetService,
    viewportGridService,
    getAssignment: () => assignment,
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

describe('report commands', () => {
  let context: ReturnType<typeof setup>;

  beforeEach(() => {
    mockGenerateReport.mockReset();
    mockGenerateReport.mockImplementation(() => ({ ...storedReport }));
  });

  afterEach(() => {
    context?.segmentationService.destroy();
    annotation.state.removeAllAnnotations();
  });

  it('edits a copy of the report in the pane, and leaves the report as it is', async () => {
    context = setup();
    const { actions, segmentationService, viewportGridService, getAssignment } = context;

    const result = await actions.editStructuredReport({
      displaySetInstanceUID: 'sr-1',
      viewportId: 'vp',
    });

    const copy = segmentationService.getWorkingCopy(result.workingCopyId);
    expect(copy).toMatchObject({
      kind: 'annotation',
      dirty: false,
      provenance: {
        sourceId: 'sr-1',
        displaySetInstanceUID: 'sr-1',
        SOPInstanceUID: context.sr.SOPInstanceUID,
      },
    });
    expect(result).toMatchObject({
      StudyInstanceUID: 'study-1',
      SeriesInstanceUIDs: ['ct-series'],
    });

    const originals = annotation.state.getAnnotations({ collectionId: 'sr-1' });
    const copies = annotation.state.getAnnotations({ collectionId: copy.collectionId });
    expect(copies).toHaveLength(originals.length);
    originals.forEach(original => {
      expect(annotation.get(original.annotationUID).isReadOnly).toBe(true);
      expect(copies.map(record => record.annotationUID)).not.toContain(original.annotationUID);
    });
    copies.forEach(record => expect(annotation.get(record.annotationUID).isReadOnly).toBe(false));

    expect(getAssignment().display).toEqual({
      collections: { 'sr-1': 'hide', [copy.collectionId]: 'edit' },
      drawTo: copy.collectionId,
      editing: true,
    });
    expect(viewportGridService.shareCollection).toHaveBeenCalledWith({
      collectionId: copy.collectionId,
      replaces: 'sr-1',
      isCopyOf: expect.any(Function),
      displaySetId: 'sr-1',
      sourceDisplaySetIds: ['ct'],
      access: 'edit',
    });

    // Editing again uses the same copy.
    const again = await actions.editStructuredReport({ displaySetInstanceUID: 'sr-1' });
    expect(again.workingCopyId).toBe(result.workingCopyId);
  });

  it('opens the report in a pane that did not open it, then edits the copy there', async () => {
    context = setup();
    const { actions, viewportGridService, getAssignment } = context;
    viewportGridService.open.mockImplementationOnce(async () => {
      Object.assign(getAssignment(), { opened: 'sr-1' });
      return { status: 'opened' };
    });
    Object.assign(getAssignment(), { opened: undefined, display: undefined });

    const { collectionId } = await actions.editStructuredReport({
      displaySetInstanceUID: 'sr-1',
      viewportId: 'vp',
    });

    expect(viewportGridService.open).toHaveBeenCalledWith('vp', 'sr-1');
    expect(getAssignment().display).toMatchObject({
      collections: { [collectionId]: 'edit' },
      drawTo: collectionId,
      editing: true,
    });
  });

  it('resumes a copy even when all its findings have been deleted', async () => {
    context = setup();
    const { actions } = context;
    const first = await actions.editStructuredReport({ displaySetInstanceUID: 'sr-1' });
    annotation.state.removeAnnotations({ collectionId: first.collectionId });

    const second = await actions.editStructuredReport({ displaySetInstanceUID: 'sr-1' });

    expect(second.workingCopyId).toBe(first.workingCopyId);
    expect(annotation.state.getAnnotations({ collectionId: second.collectionId })).toHaveLength(0);
  });

  it.each([
    [{ family_name: 'Editor', given_name: 'Eve' }, 'Editor^Eve'],
    [{ name: 'Editor Name' }, 'Editor Name'],
    [{ sub: 'account_1', email: 'private@example.invalid' }, undefined],
  ])('uses only the authenticated editor name as observer (%j)', async (profile, expected) => {
    context = setup({ profile });
    const { workingCopyId } = await context.actions.editStructuredReport({
      displaySetInstanceUID: 'sr-1',
    });
    context.storeFn.mockResolvedValue({ kind: 'download' });
    await context.actions.saveStructuredReportCopy({ workingCopyId, dataSource: 'download' });
    expect(mockGenerateReport.mock.calls[0][1].PersonName).toBe(expected);
    await context.actions.saveStructuredReportCopy({
      workingCopyId,
      dataSource: 'download',
      options: { PersonName: 'Configured^Observer' },
    });
    expect(mockGenerateReport.mock.calls[1][1].PersonName).toBe('Configured^Observer');
  });

  it('does not edit when editing is turned off', async () => {
    context = setup({ disableEditing: true });
    await expect(
      context.actions.editStructuredReport({ displaySetInstanceUID: 'sr-1', viewportId: 'vp' })
    ).rejects.toThrow('turned off');
  });

  it('does not edit in a pane that is view-only by itself', async () => {
    context = setup({ viewOnly: true });
    const { actions, segmentationService, getAssignment } = context;
    const before = getAssignment();
    await expect(
      actions.editStructuredReport({ displaySetInstanceUID: 'sr-1', viewportId: 'vp' })
    ).rejects.toThrow('view-only');
    expect(segmentationService.getWorkingCopies()).toEqual([]);
    expect(getAssignment()).toBe(before);
  });

  it('gives no edit to a plane of the review that is view-only by itself', async () => {
    context = setup();
    const { actions, getAssignment } = context;
    const grid = context.viewportGridService as Record<string, any>;
    const plane = { ...getAssignment(), viewportId: 'plane' };
    grid.getReviewViewportIds = () => ['vp', 'plane'];
    grid.getAssignment = (id: string) => (id === 'plane' ? plane : getAssignment());
    grid.isLocked = (id: string) => id === 'plane';
    grid.setCollectionAccess = jest.fn();
    const { collectionId } = await actions.editStructuredReport({
      displaySetInstanceUID: 'sr-1',
      viewportId: 'vp',
    });
    const collections = { 'sr-1': 'hide', [collectionId]: 'edit' };
    expect(grid.setDisplays).toHaveBeenCalledTimes(1);
    expect(grid.setDisplays).toHaveBeenCalledWith([
      { viewportId: 'vp', display: { collections, drawTo: collectionId, editing: true } },
    ]);
    // The review ends there, and the share of the copy shows it.
    expect(grid.setCollectionAccess).toHaveBeenCalledTimes(1);
    expect(grid.setCollectionAccess).toHaveBeenCalledWith('plane', 'sr-1', 'hide');
  });

  it('saves the complete copy, hidden findings included, as a revision of the report', async () => {
    context = setup();
    const { actions, storeFn, segmentationService, displaySetService } = context;
    const { workingCopyId, collectionId } = await actions.editStructuredReport({
      displaySetInstanceUID: 'sr-1',
      viewportId: 'vp',
    });
    const [hidden] = annotation.state.getAnnotations({ collectionId });
    expect(annotation.get(hidden.annotationUID).display.setVisible(false)).toBe(true);
    expect(annotation.get(hidden.annotationUID).display.visible).toBe(false);
    storeFn.mockResolvedValue({ kind: 'stored', instance: storedReport });
    displaySetService.getDisplaySetForSOPInstanceUID.mockReturnValue({
      displaySetInstanceUID: 'sr-new',
      StudyInstanceUID: storedReport.StudyInstanceUID,
      SeriesInstanceUID: storedReport.SeriesInstanceUID,
      SOPInstanceUID: storedReport.SOPInstanceUID,
      predecessorImageId: 'wadors:new-sop',
    });

    const result = await actions.saveStructuredReportCopy({
      workingCopyId,
      dataSource: 'dicomweb',
    });

    const [annotations, options] = mockGenerateReport.mock.calls[0];
    expect(annotations.map(record => record.annotationUID).sort()).toEqual(
      annotation.state
        .getAnnotations({ collectionId })
        .map(record => record.annotationUID)
        .sort()
    );
    expect(annotations).toHaveLength(3);
    expect(options.predecessorImageId).toBe('dicomweb:sr-predecessor');
    expect(mockGenerateReport.mock.calls[0][3]).toBe(context.sr.instance);
    expect(result).toEqual({
      receipt: { kind: 'stored', instance: storedReport },
      displaySetInstanceUID: 'sr-new',
    });
    expect(segmentationService.getWorkingCopy(workingCopyId)).toMatchObject({
      dirty: false,
      saved: {
        SOPInstanceUID: 'new-sop',
        SeriesInstanceUID: 'sr-series',
        StudyInstanceUID: 'study-1',
      },
    });

    // The next save follows the instance it stored.
    await actions.saveStructuredReportCopy({ workingCopyId, dataSource: 'dicomweb' });
    expect(mockGenerateReport.mock.calls[1][1].predecessorImageId).toBe('wadors:new-sop');
  });

  it('keeps the copy unsaved for a local export, an unconfirmed store and a failure', async () => {
    context = setup();
    const { actions, storeFn, segmentationService, displaySetService } = context;
    const { workingCopyId, collectionId } = await actions.editStructuredReport({
      displaySetInstanceUID: 'sr-1',
      viewportId: 'vp',
    });
    const [record] = annotation.state.getAnnotations({ collectionId });
    annotation.state.updateAnnotationData(record.annotationUID, { label: 'Edited' });
    expect(segmentationService.getWorkingCopy(workingCopyId).dirty).toBe(true);

    storeFn.mockResolvedValueOnce({ kind: 'download' });
    await expect(
      actions.saveStructuredReportCopy({ workingCopyId, dataSource: 'download' })
    ).resolves.toEqual({ receipt: { kind: 'download' } });

    storeFn.mockResolvedValueOnce({ kind: 'stored', instance: storedReport });
    displaySetService.getDisplaySetForSOPInstanceUID.mockReturnValueOnce(undefined);
    await expect(
      actions.saveStructuredReportCopy({ workingCopyId, dataSource: 'dicomweb' })
    ).rejects.toThrow('stays unsaved');

    storeFn.mockRejectedValueOnce(new Error('503 from the archive'));
    await expect(
      actions.saveStructuredReportCopy({ workingCopyId, dataSource: 'dicomweb' })
    ).rejects.toThrow('503 from the archive');

    expect(segmentationService.getWorkingCopy(workingCopyId)).toMatchObject({ dirty: true });
    expect(segmentationService.getWorkingCopy(workingCopyId).saved).toBeUndefined();
  });

  it('saves a copy from its report loaded again under another id, never from another report', async () => {
    context = setup();
    const { actions, catalog, reportRow, sr, storeFn } = context;
    const { workingCopyId } = await actions.editStructuredReport({
      displaySetInstanceUID: 'sr-1',
      viewportId: 'vp',
    });
    storeFn.mockResolvedValue({ kind: 'download' });

    // Another report of the series holds the id of the copy's report.
    const other = reportRow(
      'sr-1',
      measurementReport([lengthGroup({ tuid: 'tuid-9', sop: 'sop-1' })], {
        imageId: 'dicomweb:other-report',
      })
    );
    catalog.splice(catalog.indexOf(sr), 1, other);
    await expect(
      actions.saveStructuredReportCopy({ workingCopyId, dataSource: 'download' })
    ).rejects.toThrow('Reload the original report');
    expect(storeFn).not.toHaveBeenCalled();

    // The report itself is loaded again, under another id.
    const reloaded = reportRow('sr-2', { ...sr.instance });
    catalog.push(reloaded);
    await expect(
      actions.saveStructuredReportCopy({ workingCopyId, dataSource: 'download' })
    ).resolves.toEqual({ receipt: { kind: 'download' } });
    const [, options, , sourceInstance] = mockGenerateReport.mock.calls[0];
    expect(sourceInstance).toBe(reloaded.instance);
    expect(options.predecessorImageId).toBe('dicomweb:sr-predecessor');
  });

  it.each([
    ['of another study', { StudyInstanceUID: 'study-2' }],
    ['of another series', { SeriesInstanceUID: 'sr-series-2' }],
    ['without its report content', { ContentSequence: undefined }],
  ])('refuses to save a copy from a row of its SOP instance %s', async (_, change) => {
    context = setup();
    const { actions, catalog, displaySetService, reportRow, sr, storeFn } = context;
    const { workingCopyId } = await actions.editStructuredReport({ displaySetInstanceUID: 'sr-1' });
    const row = reportRow('sr-2', { ...sr.instance, ...change });
    catalog.splice(catalog.indexOf(sr), 1, row);
    displaySetService.getDisplaySetForSOPInstanceUID.mockReturnValue(row);

    await expect(
      actions.saveStructuredReportCopy({ workingCopyId, dataSource: 'download' })
    ).rejects.toThrow('Reload the original report');
    expect(storeFn).not.toHaveBeenCalled();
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

  it('discards a copy, and the pane reviews the report again', async () => {
    context = setup();
    const { actions, segmentationService, viewportGridService } = context;
    const { workingCopyId, collectionId } = await actions.editStructuredReport({
      displaySetInstanceUID: 'sr-1',
      viewportId: 'vp',
    });

    expect(discardCopy({ segmentationService, viewportGridService } as never, workingCopyId)).toBe(
      true
    );

    expect(viewportGridService.forgetCollection).toHaveBeenCalledWith(collectionId, 'sr-1');
    expect(segmentationService.getWorkingCopy(workingCopyId)).toBeUndefined();
    expect(collections.get(collectionId)).toBeUndefined();
    expect(annotation.state.getAnnotations({ collectionId: 'sr-1' })).toHaveLength(3);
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
