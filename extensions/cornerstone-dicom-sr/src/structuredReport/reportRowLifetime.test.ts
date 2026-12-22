/**
 * The findings of a report row over the life of the row, in the real display
 * set service: the split rules and the SR handler make the rows, the real
 * Cornerstone 6 annotation store keeps the findings, and the working copies
 * and the panes are those of the real segmentation and grid services. No
 * viewport is mounted.
 */
import { eventTarget, metaData } from '@cornerstonejs/core';
import { annotation, collections, Enums as ToolsEnums } from '@cornerstonejs/tools';
import { DisplaySetService, ViewportGridService } from '@ohif/core';

import SegmentationService from '../../../cornerstone/src/services/SegmentationService/SegmentationService';
import { discardCopy } from '../../../cornerstone/src/utils/segmentationWorkingCopies';
import commandsModule from '../commandsModule';
import getSopClassHandlerModule from '../getSopClassHandlerModule';
import { getStructuredReportSession } from './sessions';
import {
  CT_SOP_CLASS,
  FRAME_OF_REFERENCE,
  imageMetadataProvider,
  lengthGroup,
  measurementReport,
} from './__tests__/reportFixtures';

jest.mock('@ohif/i18n', () => ({ __esModule: true, default: { t: (key: string) => key } }));

metaData.addProvider(imageMetadataProvider, 10000);

const SR_HANDLER_ID = '@ohif/extension-cornerstone-dicom-sr.sopClassHandlerModule.dicom-sr';

const imageIdIn = (series: string, sop: string) =>
  `wadors:https://host/studies/study-1/series/${series}/instances/${sop}/frames/1`;

/** A CT image as a data source gives it. */
const ctImage = (sop: string, series = 'ct-series') => {
  const index = Number(sop.replace('sop-', ''));
  return {
    StudyInstanceUID: 'study-1',
    SeriesInstanceUID: series,
    SOPInstanceUID: sop,
    SOPClassUID: CT_SOP_CLASS,
    Modality: 'CT',
    SeriesNumber: 1,
    InstanceNumber: index,
    Rows: 16,
    Columns: 16,
    FrameOfReferenceUID: FRAME_OF_REFERENCE,
    ImageOrientationPatient: [1, 0, 0, 0, 1, 0],
    ImagePositionPatient: [0, 0, index],
    imageId: imageIdIn(series, sop),
  };
};

const flush = () => new Promise(resolve => setTimeout(resolve, 0));

function deferred<T>() {
  let resolve: (value: T) => void;
  const promise = new Promise<T>(settle => {
    resolve = settle;
  });
  return { promise, resolve };
}

type Row = Record<string, any>;

function setup() {
  const dataSource = { retrieve: { bulkDataURI: jest.fn() } };
  const handlers: Record<string, unknown> = {};
  const extensionManager = {
    getModuleEntry: (id: string) => handlers[id],
    getDataSources: () => [dataSource],
    getActiveDataSource: () => [dataSource],
  };
  const servicesManager: Record<string, any> = {
    services: {
      customizationService: { getCustomization: (): unknown => undefined },
      measurementService: { getSourceMappings: () => [{ annotationType: 'Length' }] },
    },
  };
  const displaySetService = new DisplaySetService({ servicesManager } as never);
  servicesManager.services.displaySetService = displaySetService;
  const segmentationService = new SegmentationService({ servicesManager } as never);
  segmentationService.onModeEnter();
  servicesManager.services.segmentationService = segmentationService;
  const viewportGridService = new ViewportGridService({ servicesManager } as never);
  viewportGridService.onModeEnter();
  servicesManager.services.viewportGridService = viewportGridService;

  const [srHandler] = getSopClassHandlerModule({ servicesManager, extensionManager } as never);
  handlers[SR_HANDLER_ID] = srHandler;
  displaySetService.init(extensionManager, [SR_HANDLER_ID]);
  const session = getStructuredReportSession(servicesManager as never, extensionManager as never);
  session.start();
  const { actions } = commandsModule({
    servicesManager,
    extensionManager,
    commandsManager: { runCommand: jest.fn() },
  } as never);

  /** The rows that the split rules make of instances, as a data source delivers them. */
  const arrive = (instances: Row[]): Row[] =>
    (displaySetService.makeDisplaySets(instances, { dataSourceName: 'dicomweb' }) ?? []) as Row[];
  /** A row of a report made by the SR handler, under an id of the caller. */
  const handlerRow = (displaySetInstanceUID: string, report: Row): Row => {
    const row: Row = { displaySetInstanceUID, instances: [report], dataSourceName: 'dicomweb' };
    srHandler.extendDisplaySet(row as never, { servicesManager, extensionManager } as never);
    return row;
  };
  const findingsIn = (collectionId: string) =>
    annotation.state.getAnnotations({ collectionId }).map(record => record.annotationUID);

  return {
    actions,
    arrive,
    dataSource,
    displaySetService,
    extensionManager,
    findingsIn,
    handlerRow,
    segmentationService,
    session,
    viewportGridService,
  };
}

describe('the findings of a report row', () => {
  let context: ReturnType<typeof setup>;

  beforeEach(() => {
    context = setup();
    context.arrive([ctImage('sop-1'), ctImage('sop-2')]);
  });

  afterEach(() => {
    context.session.end();
    context.viewportGridService.onModeExit();
    context.displaySetService.onModeExit();
    context.segmentationService.destroy();
    annotation.state.removeAllAnnotations();
  });

  /** A loaded report row of the catalog, made by the split rules and the SR handler. */
  async function loadedReport(groups: unknown[]) {
    const [row] = context.arrive([measurementReport(groups)]);
    await context.displaySetService.load(row.displaySetInstanceUID);
    return row;
  }

  it('leave the store when the catalog deletes the row, and load again when it comes back', async () => {
    const { displaySetService, session, findingsIn } = context;
    const sr = await loadedReport([
      lengthGroup({ tuid: 'a', sop: 'sop-1' }),
      lengthGroup({ tuid: 'b', sop: 'sop-2' }),
    ]);
    const id = sr.displaySetInstanceUID;
    const loaded = findingsIn(id);
    expect(loaded).toHaveLength(2);
    expect(sr.measurements.map(finding => finding.status)).toEqual(['shown', 'shown']);
    const removed = jest.fn();
    eventTarget.addEventListener(ToolsEnums.Events.COLLECTION_REMOVED, removed);

    try {
      displaySetService.deleteDisplaySet(id);
    } finally {
      eventTarget.removeEventListener(ToolsEnums.Events.COLLECTION_REMOVED, removed);
    }

    expect(collections.get(id)).toBeUndefined();
    loaded.forEach(uid => expect(annotation.state.getAnnotation(uid)).toBeUndefined());
    expect(removed).toHaveBeenCalledTimes(1);
    expect(removed.mock.calls[0][0].detail).toMatchObject({ collectionId: id });
    expect(removed.mock.calls[0][0].detail.annotationUIDs.sort()).toEqual([...loaded].sort());
    expect(sr).toMatchObject({ isLoaded: false, measurements: [], referencedImages: [] });
    expect(session.getCollectionId(id)).toBeUndefined();

    displaySetService.addDisplaySets(sr as never);
    await expect(displaySetService.load(id)).resolves.toBe(sr);
    expect(findingsIn(id)).toHaveLength(2);
    expect(sr.measurements.map(finding => finding.status)).toEqual(['shown', 'shown']);
  });

  it('of a row that a copy replaces leave the store, and the copy loads its own', async () => {
    const { displaySetService, session, findingsIn } = context;
    const sr = await loadedReport([lengthGroup({ tuid: 'a', sop: 'sop-1' })]);
    const id = sr.displaySetInstanceUID;
    const [original] = findingsIn(id);
    const copy: Row = { ...sr };

    displaySetService.addDisplaySets(copy as never);

    // No event names the replaced row: its release unloads its findings.
    expect(annotation.state.getAnnotation(original)).toBeUndefined();
    expect(collections.get(id)).toBeUndefined();
    expect(session.getCollectionId(id)).toBeUndefined();
    // The copy does not show the findings that the row had loaded.
    expect(copy).toMatchObject({ isLoaded: false, measurements: [] });
    expect(copy.canEdit()).toBe(false);
    expect(sr.isLoaded).toBe(false);

    await expect(displaySetService.load(id)).resolves.toBe(copy);
    const [own] = findingsIn(id);
    expect(own).not.toBe(original);
    expect(copy.measurements).toEqual([
      expect.objectContaining({ annotationUID: own, status: 'shown' }),
    ]);
    expect(copy.canEdit()).toBe(true);

    // A late or repeated teardown of the old row leaves the new one loaded.
    sr.release();
    sr.release();
    await expect(sr.load({})).rejects.toThrow('left the catalog');
    expect(findingsIn(id)).toEqual([own]);
    expect(session.isLoaded(copy as never)).toBe(true);
    expect(copy.isLoaded).toBe(true);
    expect(sr.measurements).toEqual([]);
  });

  it('of a load that ends after its row was replaced do not reach the new row', async () => {
    const { displaySetService, dataSource, findingsIn, handlerRow } = context;
    const bulk = deferred<ArrayBuffer>();
    dataSource.retrieve.bulkDataURI.mockReturnValue(bulk.promise);
    const [sr] = context.arrive([
      measurementReport([lengthGroup({ tuid: 'a', sop: 'sop-1', points: { BulkDataURI: 'b/1' } })]),
    ]);
    const id = sr.displaySetInstanceUID;
    const loading = displaySetService.load(id);
    loading.catch(() => undefined);
    await flush();

    const next = handlerRow(id, measurementReport([lengthGroup({ tuid: 'b', sop: 'sop-2' })]));
    displaySetService.addDisplaySets(next as never);
    await expect(loading).rejects.toMatchObject({ name: 'AbortError' });
    await displaySetService.load(id);
    const owned = findingsIn(id);
    expect(owned).toHaveLength(1);

    bulk.resolve(new Float32Array([2, 2, 8, 2]).buffer);
    await flush();

    expect(findingsIn(id)).toEqual(owned);
    expect(next.measurements[0]).toMatchObject({
      annotationUID: owned[0],
      imageId: imageIdIn('ct-series', 'sop-2'),
    });
    expect(sr).toMatchObject({ isLoaded: false, measurements: [] });
  });

  it('stay when the same row is updated or added again', async () => {
    const { displaySetService, findingsIn } = context;
    const sr = await loadedReport([lengthGroup({ tuid: 'a', sop: 'sop-1' })]);
    const id = sr.displaySetInstanceUID;
    const loaded = findingsIn(id);

    displaySetService.notifyDisplaySetUpdated(id, 'metadata');
    displaySetService.addDisplaySets(sr as never);

    expect(findingsIn(id)).toEqual(loaded);
    expect(sr.isLoaded).toBe(true);
  });

  it('of every report leave the store when the catalog ends, and load in the next one', async () => {
    const { displaySetService, extensionManager, findingsIn, session } = context;
    const first = await loadedReport([lengthGroup({ tuid: 'a', sop: 'sop-1' })]);
    const second = await loadedReport([lengthGroup({ tuid: 'b', sop: 'sop-2' })]);
    const ct = displaySetService.getDisplaySetForSOPInstanceUID('sop-1');

    displaySetService.onModeExit();

    for (const sr of [first, second]) {
      expect(collections.get(sr.displaySetInstanceUID)).toBeUndefined();
      expect(session.getCollectionId(sr.displaySetInstanceUID)).toBeUndefined();
      expect(sr.isLoaded).toBe(false);
    }

    // A mode that keeps its display sets adds them to the next catalog.
    displaySetService.init(extensionManager, [SR_HANDLER_ID]);
    displaySetService.addDisplaySets(ct, first as never);
    await displaySetService.load(first.displaySetInstanceUID);
    expect(findingsIn(first.displaySetInstanceUID)).toHaveLength(1);
    expect(first.measurements[0]).toMatchObject({
      status: 'shown',
      displaySetInstanceUID: ct.displaySetInstanceUID,
    });
  });

  it('leave the working copy of the report and its unsaved edits as they are', async () => {
    const { actions, displaySetService, segmentationService, findingsIn } = context;
    const sr = await loadedReport([
      lengthGroup({ tuid: 'a', sop: 'sop-1' }),
      lengthGroup({ tuid: 'b', sop: 'sop-2' }),
    ]);
    const id = sr.displaySetInstanceUID;
    const { workingCopyId, collectionId } = await actions.editStructuredReport({
      displaySetInstanceUID: id,
    });
    const edits = findingsIn(collectionId);
    annotation.state.updateAnnotationData(edits[0], { label: 'Edited' });
    expect(segmentationService.getWorkingCopy(workingCopyId).dirty).toBe(true);

    displaySetService.addDisplaySets({ ...sr } as never);
    displaySetService.deleteDisplaySet(id);
    displaySetService.onModeExit();

    expect(collections.get(id)).toBeUndefined();
    expect(segmentationService.getWorkingCopy(workingCopyId)).toMatchObject({
      dirty: true,
      collectionId,
    });
    expect(findingsIn(collectionId)).toEqual(edits);
    expect(annotation.state.getAnnotation(edits[0]).data.label).toBe('Edited');
  });

  it('resume a working copy only for the report that the row shows', async () => {
    const { actions, displaySetService, handlerRow, segmentationService } = context;
    const sr = await loadedReport([lengthGroup({ tuid: 'a', sop: 'sop-1' })]);
    const id = sr.displaySetInstanceUID;
    const first = await actions.editStructuredReport({ displaySetInstanceUID: id });

    const other = handlerRow(id, measurementReport([lengthGroup({ tuid: 'b', sop: 'sop-2' })]));
    displaySetService.addDisplaySets(other as never);
    const second = await actions.editStructuredReport({ displaySetInstanceUID: id });

    expect(second.workingCopyId).not.toBe(first.workingCopyId);
    expect(segmentationService.getWorkingCopy(second.workingCopyId).provenance).toMatchObject({
      sourceId: id,
      SOPInstanceUID: other.SOPInstanceUID,
    });
    expect(segmentationService.getWorkingCopy(first.workingCopyId).provenance).toMatchObject({
      sourceId: id,
      SOPInstanceUID: sr.SOPInstanceUID,
    });

    // The report comes back: its copy is resumed.
    displaySetService.addDisplaySets(sr as never);
    const again = await actions.editStructuredReport({ displaySetInstanceUID: id });
    expect(again.workingCopyId).toBe(first.workingCopyId);
  });

  it('of a working copy are saved with its report loaded again, never with another report', async () => {
    const { actions, displaySetService, handlerRow } = context;
    const sr = await loadedReport([lengthGroup({ tuid: 'a', sop: 'sop-1' })]);
    const id = sr.displaySetInstanceUID;
    const { workingCopyId } = await actions.editStructuredReport({ displaySetInstanceUID: id });
    const store = jest.spyOn(actions, 'storeMeasurements').mockResolvedValue({ kind: 'download' });

    // Another report holds the id, then no row does: the copy has no report to revise.
    const other = handlerRow(
      id,
      measurementReport([lengthGroup({ tuid: 'b', sop: 'sop-2' })], {
        imageId: 'dicomweb:other-report',
      })
    );
    displaySetService.addDisplaySets(other as never);
    await expect(
      actions.saveStructuredReportCopy({ workingCopyId, dataSource: 'download' })
    ).rejects.toThrow('Reload the original report');
    displaySetService.deleteDisplaySet(id);
    await expect(
      actions.saveStructuredReportCopy({ workingCopyId, dataSource: 'download' })
    ).rejects.toThrow('Reload the original report');
    expect(store).not.toHaveBeenCalled();

    // The data source delivers the report again: the split rules give it a new id.
    const [again] = context.arrive([{ ...sr.instance }]);
    expect(again.displaySetInstanceUID).not.toBe(id);
    await actions.saveStructuredReportCopy({ workingCopyId, dataSource: 'download' });
    expect(store).toHaveBeenCalledTimes(1);
    expect(store.mock.calls[0][0]).toMatchObject({
      sourceInstance: again.instance,
      options: { predecessorImageId: 'dicomweb:sr-predecessor' },
    });
  });

  it('pending in the row that holds the id are placed as their images arrive late', async () => {
    const { displaySetService, findingsIn, session } = context;
    const sr = await loadedReport([
      lengthGroup({ tuid: 'a', sop: 'sop-1' }),
      lengthGroup({ tuid: 'c', sop: 'sop-3' }),
      lengthGroup({ tuid: 'd', sop: 'sop-4' }),
    ]);
    const id = sr.displaySetInstanceUID;
    const copy: Row = { ...sr };
    displaySetService.addDisplaySets(copy as never);
    await displaySetService.load(id);
    expect(copy.measurements.map(finding => finding.status)).toEqual([
      'shown',
      'pending',
      'pending',
    ]);
    const added = jest.fn();
    const { unsubscribe } = displaySetService.subscribe(
      displaySetService.EVENTS.DISPLAY_SETS_ADDED,
      added
    );
    const scans = jest.spyOn(session, 'placePendingFindings');

    // A series that arrives late is a new display set.
    const [late] = context.arrive([ctImage('sop-3', 'ct-late')]);
    expect(copy.measurements[1]).toMatchObject({
      status: 'shown',
      displaySetInstanceUID: late.displaySetInstanceUID,
    });

    // An image that arrives late in a series grows its display set: no row is added.
    added.mockClear();
    const ct = displaySetService.getDisplaySetForSOPInstanceUID('sop-1');
    context.arrive([ctImage('sop-1'), ctImage('sop-2'), ctImage('sop-4')]);
    unsubscribe();
    expect(added).not.toHaveBeenCalled();
    expect(copy.measurements[2]).toMatchObject({
      status: 'shown',
      displaySetInstanceUID: ct.displaySetInstanceUID,
      imageId: imageIdIn('ct-series', 'sop-4'),
    });

    // One placement for each arrival: the report it changed brings no images.
    expect(scans).toHaveBeenCalledTimes(2);
    // Every finding has one annotation, and the replaced row placed nothing.
    expect(findingsIn(id).sort()).toEqual(copy.measurements.map(f => f.annotationUID).sort());
    expect(sr.measurements).toEqual([]);
  });

  describe('saved revisions of a working copy', () => {
    let original: Row;
    let copy: { workingCopyId: string; collectionId: string };
    let store: jest.SpyInstance;

    /** Two panes with the series that the report measures. The left one edits its copy. */
    beforeEach(async () => {
      const { actions, arrive, displaySetService, viewportGridService } = context;
      arrive([ctImage('sop-3', 'ct-late')]);
      viewportGridService.setLayout({
        numRows: 1,
        numCols: 2,
        findOrCreateViewport: position => ({
          viewportOptions: { viewportId: ['left', 'right'][position], viewportType: 'planar' },
          displaySetInstanceUIDs: [
            displaySetService.getDisplaySetForSOPInstanceUID(['sop-1', 'sop-3'][position])
              .displaySetInstanceUID,
          ],
        }),
      });
      original = await loadedReport([
        lengthGroup({ tuid: 'a', sop: 'sop-1' }),
        lengthGroup({ tuid: 'c', sop: 'sop-3' }),
      ]);
      store = jest.spyOn(actions, 'storeMeasurements');
      copy = await openAndLoad(original);
    });

    /** Opens a report in the left pane, then loads it, as the badge of the pane does. */
    async function openAndLoad({ displaySetInstanceUID }: Row) {
      await context.viewportGridService.open('left', displaySetInstanceUID);
      return context.actions.editStructuredReport({ displaySetInstanceUID, viewportId: 'left' });
    }

    /** Saves the copy to an archive that confirms the instance and delivers it. */
    async function save(name: string, whileStoring?: () => void): Promise<Row> {
      const instance = measurementReport([lengthGroup({ tuid: 'a', sop: 'sop-1' })], {
        imageId: `dicomweb:${name}`,
      });
      store.mockImplementationOnce(async () => {
        whileStoring?.();
        context.arrive([instance]);
        return { kind: 'stored', instance };
      });
      const { displaySetInstanceUID } = await context.actions.saveStructuredReportCopy({
        workingCopyId: copy.workingCopyId,
        dataSource: 'dicomweb',
      });
      return context.displaySetService.getDisplaySetByUID(displaySetInstanceUID);
    }

    /** The reports and the copies that a pane draws. */
    function drawnIn(viewportId: string) {
      const { display } = context.viewportGridService.getAssignment(viewportId);
      return Object.entries(display?.collections ?? {})
        .filter(([id, access]) => id !== 'default' && access !== 'hide')
        .map(([id]) => id);
    }

    it('reviews the saved revision alone and resumes edits made during the save', async () => {
      const { findingsIn, segmentationService, viewportGridService } = context;
      const { collectionId, workingCopyId } = copy;
      const [edited] = findingsIn(collectionId);
      const label = 'Edited during the save';
      const saved = await save('first', () =>
        annotation.state.updateAnnotationData(edited, { label })
      );

      await viewportGridService.open('left', saved.displaySetInstanceUID);
      expect(drawnIn('left')).toEqual([saved.displaySetInstanceUID]);
      expect(drawnIn('right')).toEqual([collectionId]);

      viewportGridService.closeReview('left');
      expect(drawnIn('left')).toEqual([collectionId]);
      expect(viewportGridService.getAssignment('left').display).toMatchObject({
        editing: true,
        drawTo: collectionId,
      });

      expect(await openAndLoad(saved)).toMatchObject({ workingCopyId });
      expect(segmentationService.getWorkingCopies()).toEqual([
        expect.objectContaining({ id: workingCopyId, dirty: true }),
      ]);
      expect(annotation.state.getAnnotation(edited).data.label).toBe(label);
      expect(['left', 'right'].map(drawnIn)).toEqual([[collectionId], [collectionId]]);
    });

    it('lists findings once when the overlay menu adds a version of the edited report', async () => {
      const { viewportGridService } = context;
      const saved = await save('first');
      const { source, display } = viewportGridService.getAssignment('left');
      for (const { displaySetInstanceUID: id } of [original, saved]) {
        await viewportGridService.open('left', id, { add: true, source, view: {} });
        expect(drawnIn('left')).toEqual([id]);
        expect(drawnIn('right')).toEqual([copy.collectionId]);
        viewportGridService.closeReview('left');
        expect(viewportGridService.getAssignment('left').display).toEqual(display);
      }
    });

    it('reuses one copy for all revisions and saves against its latest predecessor', async () => {
      const { viewportGridService } = context;
      const first = await save('first');
      const second = await save('second');
      expect(store.mock.calls.map(([{ options }]) => options.predecessorImageId)).toEqual([
        'dicomweb:sr-predecessor',
        'dicomweb:first',
      ]);
      for (const report of [first, original, second]) {
        await viewportGridService.open('left', report.displaySetInstanceUID);
        expect(drawnIn('left')).toEqual([report.displaySetInstanceUID]);
        expect((await openAndLoad(report)).workingCopyId).toBe(copy.workingCopyId);
        expect(['left', 'right'].map(drawnIn)).toEqual([[copy.collectionId], [copy.collectionId]]);
      }
    });

    it.each(['another report under its id', 'the same instance in another archive'])(
      'keeps a separate copy for %s',
      async other => {
        const { displaySetService, handlerRow, segmentationService, viewportGridService } = context;
        const saved = await save('first');
        const id = saved.displaySetInstanceUID;
        let report: Row;
        if (other === 'another report under its id') {
          report = handlerRow(id, measurementReport([lengthGroup({ tuid: 'z', sop: 'sop-1' })]));
          displaySetService.addDisplaySets(report as never);
          await viewportGridService.open('left', id);
          expect(drawnIn('left')).toEqual([copy.collectionId, id]);
        } else {
          const from = { dataSourceName: 'archive-2' };
          displaySetService.makeDisplaySets([ctImage('sop-1')], from);
          [report] = displaySetService.makeDisplaySets([{ ...saved.instance }], from) as Row[];
        }

        const { workingCopyId } = await openAndLoad(report);
        expect(workingCopyId).not.toBe(copy.workingCopyId);
        expect(segmentationService.getWorkingCopy(workingCopyId).provenance).toMatchObject({
          displaySetInstanceUID: report.displaySetInstanceUID,
          SOPInstanceUID: report.SOPInstanceUID,
        });
      }
    );

    it('returns to the saved revision on discard, including in restored layouts', async () => {
      const { segmentationService, viewportGridService } = context;
      const saved = await save('first');
      const id = saved.displaySetInstanceUID;
      await openAndLoad(saved);
      const editing = viewportGridService.captureLayout();

      discardCopy({ segmentationService, viewportGridService } as never, copy.workingCopyId);
      for (const restore of [() => undefined, () => viewportGridService.restoreLayout(editing)]) {
        restore();
        const { opened, display } = viewportGridService.getAssignment('left');
        expect(opened).toBe(id);
        expect(display).toEqual({
          collections: { default: 'edit', [id]: 'view' },
          editing: false,
        });
        expect(drawnIn('right')).toEqual([]);
      }
      expect((await openAndLoad(saved)).workingCopyId).not.toBe(copy.workingCopyId);
    });
  });
});
