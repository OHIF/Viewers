/**
 * The findings of a report row over the life of the row, in the real display
 * set service: the split rules and the SR handler make the rows, the real
 * Cornerstone 6 annotation store keeps the findings, the real measurement
 * service lists them, and the viewports are those of the real grid service. No
 * viewport is mounted.
 */
import { eventTarget, metaData, utilities as csUtils } from '@cornerstonejs/core';
import { annotation, collections, Enums as ToolsEnums } from '@cornerstonejs/tools';
import { DisplaySetService, MeasurementService, ViewportGridService } from '@ohif/core';
import { Enums } from '@ohif/extension-cornerstone';

import { createCornerstoneMeasurementProvider } from '../../../cornerstone/src/utils/measurementServiceMappings/cornerstoneMeasurementProvider';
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
jest.mock('@ohif/ui-next', () => ({ DiscardChanges: () => null }));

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
  const measurementService = new MeasurementService();
  const source = measurementService.createSource(
    Enums.CORNERSTONE_3D_TOOLS_SOURCE_NAME,
    Enums.CORNERSTONE_3D_TOOLS_SOURCE_VERSION
  );
  measurementService.addMapping(source, 'Length', () => ({ toolName: 'Length' }));
  const disconnect = measurementService.connectSource(
    source,
    createCornerstoneMeasurementProvider()
  );
  const servicesManager: Record<string, any> = {
    services: {
      customizationService: { getCustomization: (): unknown => undefined },
      measurementService,
      uiNotificationService: { show: jest.fn() },
    },
  };
  const displaySetService = new DisplaySetService({ servicesManager } as never);
  servicesManager.services.displaySetService = displaySetService;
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
    disconnect,
    displaySetService,
    extensionManager,
    findingsIn,
    handlerRow,
    measurementService,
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
    context.disconnect();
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

  it('of a row that a replacement replaces leave the store, and the replacement loads its own', async () => {
    const { displaySetService, session, findingsIn } = context;
    const sr = await loadedReport([lengthGroup({ tuid: 'a', sop: 'sop-1' })]);
    const id = sr.displaySetInstanceUID;
    const [original] = findingsIn(id);
    const replacement: Row = { ...sr };

    displaySetService.addDisplaySets(replacement as never);

    // No event names the replaced row: its release unloads its findings.
    expect(annotation.state.getAnnotation(original)).toBeUndefined();
    expect(collections.get(id)).toBeUndefined();
    expect(session.getCollectionId(id)).toBeUndefined();
    // The replacement does not show the findings that the row had loaded.
    expect(replacement).toMatchObject({ isLoaded: false, measurements: [] });
    expect(replacement.canEdit()).toBe(false);
    expect(sr.isLoaded).toBe(false);

    await expect(displaySetService.load(id)).resolves.toBe(replacement);
    const [own] = findingsIn(id);
    expect(own).not.toBe(original);
    expect(replacement.measurements).toEqual([
      expect.objectContaining({ annotationUID: own, status: 'shown' }),
    ]);
    expect(replacement.canEdit()).toBe(true);

    // A late or repeated teardown of the old row leaves the new one loaded.
    sr.release();
    sr.release();
    await expect(sr.load({})).rejects.toThrow('left the catalog');
    expect(findingsIn(id)).toEqual([own]);
    expect(session.isLoaded(replacement as never)).toBe(true);
    expect(replacement.isLoaded).toBe(true);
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

  it('stay with their edits once unlocked, whatever becomes of the row', async () => {
    const { displaySetService, findingsIn, handlerRow, session } = context;
    const sr = await loadedReport([
      lengthGroup({ tuid: 'a', sop: 'sop-1' }),
      lengthGroup({ tuid: 'b', sop: 'sop-2' }),
    ]);
    const id = sr.displaySetInstanceUID;
    const findings = findingsIn(id);
    session.unlock(sr as never);
    annotation.state.updateAnnotationData(findings[0], { label: 'Edited' });
    const expectEdits = () => {
      expect(findingsIn(id)).toEqual(findings);
      expect(annotation.state.getAnnotation(findings[0]).data.label).toBe('Edited');
      expect(session.hasUnsavedChanges(id)).toBe(true);
    };

    // Another row of the same report takes them over.
    const next: Row = { ...sr };
    displaySetService.addDisplaySets(next as never);
    expect(next.isLoaded).toBe(true);
    expect(session.getUnlockedReport(id)).toBe(next);
    await displaySetService.load(id);
    expectEdits();

    // Another report does not. It says why, and loads once they are gone.
    const other = handlerRow(id, measurementReport([lengthGroup({ tuid: 'z', sop: 'sop-2' })]));
    displaySetService.addDisplaySets(other as never);
    await expect(displaySetService.load(id)).rejects.toThrow('still edits another report');
    expectEdits();

    displaySetService.deleteDisplaySet(id);
    displaySetService.onModeExit();
    expectEdits();
  });

  it('pending in the row that holds the id are placed as their images arrive late', async () => {
    const { displaySetService, findingsIn, session } = context;
    const sr = await loadedReport([
      lengthGroup({ tuid: 'a', sop: 'sop-1' }),
      lengthGroup({ tuid: 'c', sop: 'sop-3' }),
      lengthGroup({ tuid: 'd', sop: 'sop-4' }),
    ]);
    const id = sr.displaySetInstanceUID;
    const replacement: Row = { ...sr };
    displaySetService.addDisplaySets(replacement as never);
    await displaySetService.load(id);
    expect(replacement.measurements.map(finding => finding.status)).toEqual([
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
    expect(replacement.measurements[1]).toMatchObject({
      status: 'shown',
      displaySetInstanceUID: late.displaySetInstanceUID,
    });

    // An image that arrives late in a series grows its display set: no row is added.
    added.mockClear();
    const ct = displaySetService.getDisplaySetForSOPInstanceUID('sop-1');
    context.arrive([ctImage('sop-1'), ctImage('sop-2'), ctImage('sop-4')]);
    unsubscribe();
    expect(added).not.toHaveBeenCalled();
    expect(replacement.measurements[2]).toMatchObject({
      status: 'shown',
      displaySetInstanceUID: ct.displaySetInstanceUID,
      imageId: imageIdIn('ct-series', 'sop-4'),
    });

    // One placement for each arrival: the report it changed brings no images.
    expect(scans).toHaveBeenCalledTimes(2);
    // Every finding has one annotation, and the replaced row placed nothing.
    expect(findingsIn(id).sort()).toEqual(
      replacement.measurements.map(f => f.annotationUID).sort()
    );
    expect(sr.measurements).toEqual([]);
  });

  describe('loaded in a viewport', () => {
    let report: Row;
    let id: string;
    let findings: string[];

    /** Two viewports with the series that the report measures. The left one loads it. */
    beforeEach(async () => {
      const { actions, arrive, displaySetService, findingsIn, viewportGridService } = context;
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
      report = await loadedReport([
        lengthGroup({ tuid: 'a', sop: 'sop-1' }),
        lengthGroup({ tuid: 'c', sop: 'sop-3' }),
      ]);
      id = report.displaySetInstanceUID;
      findings = findingsIn(id);
      await viewportGridService.open('left', id);
      expect(reportsIn('left')).toEqual({ [id]: 'view' });
      expect(reportsIn('right')).toEqual({});
      await actions.editStructuredReport({ displaySetInstanceUID: id, viewportId: 'left' });
    });

    /** Stores the report in an archive that confirms the instance and delivers it. */
    async function save(name: string): Promise<Row> {
      const instance = measurementReport([lengthGroup({ tuid: 'a', sop: 'sop-1' })], {
        imageId: `dicomweb:${name}`,
      });
      jest.spyOn(context.actions, 'storeMeasurements').mockImplementationOnce(async () => {
        context.arrive([instance]);
        return { kind: 'stored', instance };
      });
      const { displaySetInstanceUID } = await context.actions.saveStructuredReport({
        displaySetInstanceUID: id,
        dataSource: 'dicomweb',
      });
      return context.displaySetService.getDisplaySetByUID(displaySetInstanceUID);
    }

    /** The reports that a viewport draws, with its access to each. */
    function reportsIn(viewportId: string) {
      const { display } = context.viewportGridService.get(viewportId);
      return Object.fromEntries(
        Object.entries(display?.collections ?? {}).filter(
          ([key, access]) => key !== 'default' && access !== 'hide'
        )
      );
    }

    /** The report shows once in both viewports, and the left one draws to it. */
    function expectLoaded() {
      const { viewportGridService, findingsIn } = context;
      expect(findingsIn(id)).toEqual(findings);
      expect(viewportGridService.get('left')).toMatchObject({
        display: { drawTo: id, editing: true },
      });
      for (const viewportId of ['left', 'right']) {
        expect(viewportGridService.get(viewportId).opened).toBeUndefined();
        expect(reportsIn(viewportId)).toEqual({ [id]: 'edit' });
      }
    }

    it('are the same ones, editable in every viewport that they fit', () => {
      expectLoaded();
      expect(context.viewportGridService.get('right').display?.drawTo).toBeUndefined();
      findings.forEach(uid => expect(annotation.get(uid).isReadOnly).toBe(false));
    });

    it('answer to the measurement panel, and to undo, as every measurement does', () => {
      const { measurementService, session } = context;
      const history = csUtils.HistoryMemo.DefaultHistoryMemo;
      const listed = () => measurementService.getMeasurements(row => row.collectionId === id);
      const [uid] = findings;
      expect(listed().map(row => [row.uid, row.isReadOnly])).toEqual(findings.map(f => [f, false]));

      for (const act of [
        () => measurementService.update(uid, { label: 'Renamed' }),
        () => measurementService.remove(uid),
        () => measurementService.clearMeasurements(row => row.collectionId === id).length > 0,
      ]) {
        expect(act()).toBe(true);
        expect(session.hasUnsavedChanges()).toBe(true);
        history.undo();
        expect(session.hasUnsavedChanges()).toBe(false);
        // The store puts a finding back at the end.
        expect(listed().map(row => row.uid)).toEqual(expect.arrayContaining(findings));
      }
    });

    it('do not answer to it while the report is only open', async () => {
      const { actions, measurementService, viewportGridService } = context;
      await actions.deleteStructuredReport({ displaySetInstanceUID: id });
      await viewportGridService.open('left', id);
      const [uid] = context.findingsIn(id);
      expect(measurementService.getMeasurement(uid).isReadOnly).toBe(true);
      expect(measurementService.update(uid, { label: 'Renamed' })).toBe(false);
      expect(measurementService.remove(uid)).toBe(false);
    });

    it('show once, with their edits, when any version of the report opens again', async () => {
      const { displaySetService, findingsIn, session, viewportGridService } = context;
      const label = 'Edited';
      annotation.state.updateAnnotationData(findings[0], { label });
      const versions = [report, await save('first'), await save('second')];
      expect(session.hasUnsavedChanges()).toBe(false);
      annotation.state.updateAnnotationData(findings[1], { label });

      const { source } = viewportGridService.get('left');
      for (const { displaySetInstanceUID } of versions) {
        for (const options of [{}, { add: true, source, view: {} }]) {
          const result = await viewportGridService.open('left', displaySetInstanceUID, options);
          expect(result.status).toBe('opened');
          expectLoaded();
        }
      }
      // No version was read again.
      for (const { displaySetInstanceUID } of versions.slice(1)) {
        expect(displaySetService.getDisplaySetByUID(displaySetInstanceUID).isLoaded).toBe(false);
        expect(findingsIn(displaySetInstanceUID)).toEqual([]);
      }
      expect(annotation.state.getAnnotation(findings[1]).data.label).toBe(label);
      expect(session.hasUnsavedChanges()).toBe(true);
    });

    it('are edited from the other viewport once the report opens there', async () => {
      const { viewportGridService } = context;
      await viewportGridService.open('right', id);
      expect(viewportGridService.get('right').display).toMatchObject({
        drawTo: id,
        editing: true,
      });
      expectLoaded();
    });

    it('do not stand for the same instance of another archive', async () => {
      const { displaySetService, findingsIn, viewportGridService } = context;
      const { instance } = await save('first');
      const from = { dataSourceName: 'archive-2' };
      displaySetService.makeDisplaySets([ctImage('sop-1')], from);
      const [other] = displaySetService.makeDisplaySets([{ ...instance }], from) as Row[];

      await viewportGridService.open('left', other.displaySetInstanceUID);

      expect(viewportGridService.get('left').opened).toBe(other.displaySetInstanceUID);
      expect(findingsIn(other.displaySetInstanceUID)).toHaveLength(1);
      expect(findingsIn(id)).toEqual(findings);
    });

    it('leave a viewport view-only that is so by itself', async () => {
      const { actions, viewportGridService } = context;
      await actions.deleteStructuredReport({ displaySetInstanceUID: id });
      viewportGridService.update('right', { display: { editing: false } });
      await viewportGridService.open('right', id);
      await expect(
        actions.editStructuredReport({ displaySetInstanceUID: id, viewportId: 'right' })
      ).rejects.toThrow('view-only');

      viewportGridService.close('right');
      await actions.editStructuredReport({ displaySetInstanceUID: id, viewportId: 'left' });
      expect(viewportGridService.isLocked('right')).toBe(true);
      expect(viewportGridService.get('right').display).toMatchObject({ editing: false });
      expect(viewportGridService.get('right').display.drawTo).toBeUndefined();
    });

    it('stay in their viewports, and are saved, when the row leaves the catalog', async () => {
      const { displaySetService, session } = context;
      annotation.state.updateAnnotationData(findings[0], { label: 'Edited' });

      displaySetService.deleteDisplaySet(id);

      expectLoaded();
      const store = jest.spyOn(context.actions, 'storeMeasurements');
      const version = await save('first');
      expect(store.mock.calls[0][0]).toMatchObject({
        collectionId: id,
        sourceInstance: report.instance,
        options: { predecessorImageId: 'dicomweb:sr-predecessor' },
      });
      expect(session.hasUnsavedChanges()).toBe(false);
      expect(version.predecessorImageId).toBe('dicomweb:first');
      // The version that it was saved as still opens it.
      await context.viewportGridService.open('left', version.displaySetInstanceUID);
      expectLoaded();
    });

    it('go when the reader deletes the report, also from layouts restored later', async () => {
      const { actions, findingsIn, viewportGridService } = context;
      const editing = viewportGridService.captureLayout();

      await actions.deleteStructuredReport({ displaySetInstanceUID: id });

      for (const restore of [() => undefined, () => viewportGridService.restoreLayout(editing)]) {
        restore();
        await flush();
        for (const viewportId of ['left', 'right']) {
          expect(reportsIn(viewportId)).toEqual({});
          expect(viewportGridService.get(viewportId).display?.drawTo).toBeUndefined();
        }
        expect(findingsIn(id)).toEqual([]);
      }

      // The row opens the stored report again, to read and in this viewport alone.
      await viewportGridService.open('left', id);
      expect(viewportGridService.get('left')).toMatchObject({
        opened: id,
        display: { editing: false },
      });
      expect([reportsIn('left'), reportsIn('right')]).toEqual([{ [id]: 'view' }, {}]);
      expect(findingsIn(id)).toHaveLength(2);
      findingsIn(id).forEach(uid => expect(annotation.get(uid).isReadOnly).toBe(true));
    });

    it('open as stored after the reader deleted each of them', async () => {
      const { findingsIn, session, viewportGridService } = context;
      findings.forEach(uid => annotation.state.removeAnnotation(uid));
      // Nothing comes back by itself: a new drawing can take their place.
      viewportGridService.update('right', { display: { editing: true } });
      await flush();
      expect(findingsIn(id)).toEqual([]);
      expect(viewportGridService.get('left').display.drawTo).toBe(id);

      await viewportGridService.open('left', id);

      expect(viewportGridService.get('left').opened).toBe(id);
      expect(reportsIn('left')).toEqual({ [id]: 'view' });
      expect(findingsIn(id)).toHaveLength(2);
      expect(session.getUnlockedReport(id)).toBeUndefined();
      expect(session.hasUnsavedChanges()).toBe(false);
    });
  });
});
