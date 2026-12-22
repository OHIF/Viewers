/**
 * The session against the real Cornerstone 6 annotation store and the real
 * SR adapters. Only the OHIF services are stand-ins; no viewport is mounted.
 */
import { metaData, utilities as csUtils } from '@cornerstonejs/core';
import { annotation, collections } from '@cornerstonejs/tools';

import type { StructuredReportSession } from './StructuredReportSession';
import { getStructuredReportSession } from './sessions';
import { extendStructuredReportDisplaySet } from '../getSopClassHandlerModule';
import {
  ctDisplaySet,
  imageIdOf,
  imageMetadataProvider,
  lengthGroup,
  measurementReport,
  point3DGroup,
  pointGroup,
  volumeGroup,
  FRAME_OF_REFERENCE,
} from './__tests__/reportFixtures';

jest.mock('@ohif/i18n', () => ({ __esModule: true, default: { t: (key: string) => key } }));

metaData.addProvider(imageMetadataProvider, 10000);

type Listener = (event: Record<string, unknown>) => void;

function createServices(catalog: Record<string, any>[]) {
  const listeners = new Map<string, Set<Listener>>();
  const displaySetService = {
    EVENTS: {
      DISPLAY_SETS_ADDED: 'added',
      DISPLAY_SETS_REMOVED: 'removed',
      DISPLAY_SET_UPDATED: 'invalidated',
    },
    subscribe: (event: string, listener: Listener) => {
      const set = listeners.get(event) ?? new Set();
      set.add(listener);
      listeners.set(event, set);
      return { unsubscribe: () => set.delete(listener) };
    },
    emit: (event: string, payload: Record<string, unknown>) =>
      listeners.get(event)?.forEach(listener => listener(payload)),
    getActiveDisplaySets: () => catalog,
    getDisplaySetByUID: (id: string) => catalog.find(ds => ds.displaySetInstanceUID === id),
    notifyDisplaySetUpdated: jest.fn(),
  };
  const bulkDataURI = jest.fn();
  const dataSource = { retrieve: { bulkDataURI } };
  const servicesManager = {
    services: {
      displaySetService,
      measurementService: {
        getSourceMappings: () => [{ annotationType: 'Length' }],
      },
      customizationService: { getCustomization: (_id: string): unknown => undefined },
      viewportGridService: { forgetCollection: jest.fn() },
    },
  };
  const extensionManager = {
    getDataSources: () => [dataSource],
    getActiveDataSource: () => [dataSource],
  };
  return { servicesManager, extensionManager, displaySetService, bulkDataURI, listeners };
}

function reportDisplaySet(id: string, groups: unknown[], services, overrides = {}) {
  const instance = measurementReport(groups, overrides);
  const displaySet: Record<string, any> = {
    displaySetInstanceUID: id,
    instances: [instance],
    dataSourceName: 'dicomweb',
  };
  extendStructuredReportDisplaySet(displaySet as never, services as never);
  return displaySet;
}

describe('StructuredReportSession', () => {
  let catalog: Record<string, any>[];
  let services: ReturnType<typeof createServices>;
  let session: StructuredReportSession;

  beforeEach(() => {
    catalog = [ctDisplaySet('ct', ['sop-1', 'sop-2'])];
    services = createServices(catalog);
    session = getStructuredReportSession(
      services.servicesManager as never,
      services.extensionManager as never
    );
    session.start();
  });

  afterEach(() => {
    session.end();
    annotation.state.removeAllAnnotations();
  });

  function loadReport(id: string, groups: unknown[], overrides = {}) {
    const displaySet = reportDisplaySet(id, groups, services, overrides);
    catalog.push(displaySet);
    return displaySet;
  }

  it('loads the findings, read-only, into a collection whose id is the display set id', async () => {
    const sr = loadReport('sr-1', [
      lengthGroup({ tuid: 'tuid-length', sop: 'sop-1' }),
      pointGroup({ tuid: 'tuid-point', sop: 'sop-2' }),
      volumeGroup({ tuid: 'tuid-volume' }),
      lengthGroup({ tuid: 'tuid-later', sop: 'sop-9' }),
      point3DGroup({ tuid: 'tuid-3d' }),
    ]);

    await sr.load({});

    expect(sr.isLoaded).toBe(true);
    expect(collections.get('sr-1')).toBeDefined();
    const records = annotation.state.getAnnotations({ collectionId: 'sr-1' });
    // Every finding has an annotation, the ones that show nowhere included.
    expect(records).toHaveLength(5);
    records.forEach(record => expect(annotation.get(record.annotationUID).isReadOnly).toBe(true));
    expect(sr.measurements.map(finding => finding.status)).toEqual([
      'shown',
      'shown',
      'unrenderable',
      'pending',
      'shown',
    ]);
    // The annotation UIDs are the viewer's own, never the tracking UIDs.
    expect(records.map(record => record.annotationUID)).not.toContain('tuid-length');
    // A report reads as one: its findings are dashed.
    expect(collections.get('sr-1').display.getStyle()).toMatchObject({ lineDash: '4,4' });
  });

  it('keeps the reported length and places the Length on its source display set', async () => {
    const sr = loadReport('sr-1', [
      lengthGroup({ tuid: 'tuid-length', sop: 'sop-1', value: [31.456] }),
    ]);

    await sr.load({});

    const [finding] = sr.measurements;
    expect(finding).toMatchObject({
      status: 'shown',
      isNative: true,
      displaySetInstanceUID: 'ct',
      imageId: imageIdOf('sop-1'),
      FrameOfReferenceUID: FRAME_OF_REFERENCE,
    });
    const record = annotation.state.getAnnotation(finding.annotationUID);
    expect(record.metadata).toMatchObject({
      toolName: 'Length',
      displaySetId: 'ct',
      referencedImageId: imageIdOf('sop-1'),
    });
    expect(record.invalidated).toBe(false);
    expect(record.data.cachedStats[`imageId:${imageIdOf('sop-1')}`]).toMatchObject({
      length: 31.456,
      unit: 'mm',
    });
    expect(record.data.TrackingUniqueIdentifier).toBe('tuid-length');
    expect(record.predecessorImageId).toBe('dicomweb:sr-predecessor');
  });

  it('does not invent a length that the report does not give', async () => {
    const sr = loadReport('sr-1', [lengthGroup({ tuid: 'tuid-length', sop: 'sop-1', value: [] })]);

    await sr.load({});

    const record = annotation.state.getAnnotation(sr.measurements[0].annotationUID);
    const stats = record.data.cachedStats[`imageId:${imageIdOf('sop-1')}`] ?? {};
    expect(stats.length).toBeUndefined();
    expect(sr.measurements[0].reportedValues).toEqual([
      expect.objectContaining({ name: 'Length', values: [] }),
    ]);
  });

  it('shows a finding that no tool reads as the report draws it, with its values', async () => {
    const sr: Record<string, any> = loadReport('sr-1', [
      pointGroup({ tuid: 'tuid-point', sop: 'sop-2' }),
    ]);

    await sr.load({});

    const [finding] = sr.measurements;
    expect(finding).toMatchObject({ status: 'shown', isNative: false });
    const record = annotation.state.getAnnotation(finding.annotationUID);
    expect(record.metadata.toolName).toBe('DICOMSRDisplay');
    expect(record.data.renderableData).toMatchObject({ POINT: expect.any(Array) });
    expect(record.data.renderableData).toHaveProperty('POINT.length', 1);
    expect(record.data.labels).toContainEqual({ label: 'Finding', value: 'Nodule' });
    // Its finding is the report's code, which an edit can change.
    expect(record.data.finding).toMatchObject({
      CodeValue: '1234',
      CodingSchemeDesignator: '99VENDOR',
    });
    // A save writes the finding again as the report stored it.
    expect(record.data.storedFinding).toHaveProperty(
      'measurementGroups',
      finding.measurementGroups
    );
    expect(record.data.storedFinding).toMatchObject({
      report: {
        SOPInstanceUID: sr.instance.SOPInstanceUID,
        StudyInstanceUID: 'study-1',
      },
    });
  });

  it('keeps on every annotation the finding as the report stored it', async () => {
    const sr = loadReport('sr-1', [
      lengthGroup({ tuid: 'tuid-length', sop: 'sop-1' }),
      volumeGroup({ tuid: 'tuid-volume' }),
      lengthGroup({ tuid: 'tuid-later', sop: 'sop-9' }),
    ]);

    await sr.load({});

    sr.measurements.forEach(finding => {
      const record = annotation.state.getAnnotation(finding.annotationUID);
      expect(record.data.storedFinding).toHaveProperty(
        'measurementGroups',
        finding.measurementGroups
      );
      expect(record.data.storedFinding).toHaveProperty('fingerprint', expect.anything());
    });
  });

  it('applies the onBeforeSRImport customization to what the adapters read', async () => {
    const onBeforeSRImport = jest.fn(({ storedMeasurementByAnnotationType }) => {
      storedMeasurementByAnnotationType.Length[0].annotation.data.label = 'Imported';
      return storedMeasurementByAnnotationType;
    });
    const getCustomization = jest.fn((id: string) =>
      id === 'onBeforeSRImport' ? onBeforeSRImport : undefined
    );
    services.servicesManager.services.customizationService.getCustomization = getCustomization;
    const sr = loadReport('sr-1', [lengthGroup({ tuid: 'tuid-length', sop: 'sop-1' })]);

    await sr.load({});

    expect(onBeforeSRImport).toHaveBeenCalledWith(expect.objectContaining({ displaySet: sr }));
    expect(annotation.state.getAnnotation(sr.measurements[0].annotationUID).data.label).toBe(
      'Imported'
    );
    expect(getCustomization).not.toHaveBeenCalledWith('onBeforeSRHydration');
  });

  it('does not load a report with a finding that the store keeps no annotation of', async () => {
    const sr = loadReport('sr-1', [
      lengthGroup({ tuid: 'tuid-length', sop: 'sop-1' }),
      volumeGroup({ tuid: 'tuid-volume' }),
    ]);
    const addAnnotations = jest
      .spyOn(annotation.state, 'addAnnotations')
      .mockImplementation(() => []);

    try {
      await expect(sr.load({})).rejects.toThrow('cannot keep these findings: 0');
    } finally {
      addAnnotations.mockRestore();
    }
    expect(collections.get('sr-1')).toBeUndefined();
    expect(sr.isLoaded).toBe(false);
  });

  it('keeps a value without geometry, with its reported text', async () => {
    const sr = loadReport('sr-1', [volumeGroup({ tuid: 'tuid-volume' })]);

    await sr.load({});

    const [finding] = sr.measurements;
    expect(finding.status).toBe('unrenderable');
    expect(finding.labels).toEqual([{ label: 'Volume', value: '0.0012 mm3' }]);
    expect(annotation.state.getAnnotation(finding.annotationUID)).toBeDefined();
  });

  it('places a 3D finding on its frame of reference only', async () => {
    const sr = loadReport('sr-1', [point3DGroup({ tuid: 'tuid-3d' })]);

    await sr.load({});

    const record = annotation.state.getAnnotation(sr.measurements[0].annotationUID);
    expect(record.metadata.FrameOfReferenceUID).toBe(FRAME_OF_REFERENCE);
    expect(record.metadata.displaySetId).toBeUndefined();
    expect(record.metadata.referencedImageId).toBeUndefined();
  });

  it('loads two reports with the same tracking UID into two collections', async () => {
    const first = loadReport('sr-1', [lengthGroup({ tuid: 'tuid-shared', sop: 'sop-1' })]);
    const second = loadReport('sr-2', [lengthGroup({ tuid: 'tuid-shared', sop: 'sop-1' })]);

    await first.load({});
    await second.load({});

    const [a] = annotation.state.getAnnotations({ collectionId: 'sr-1' });
    const [b] = annotation.state.getAnnotations({ collectionId: 'sr-2' });
    expect(a.annotationUID).not.toBe(b.annotationUID);
    expect(a.data.TrackingUniqueIdentifier).toBe(b.data.TrackingUniqueIdentifier);
  });

  it('keeps each group without a tracking UID as a finding of its own', async () => {
    const sr = loadReport('sr-1', [lengthGroup({ sop: 'sop-1' }), lengthGroup({ sop: 'sop-2' })]);

    await sr.load({});

    expect(sr.measurements).toHaveLength(2);
    expect(sr.measurements.map(finding => finding.TrackingUniqueIdentifier)).toEqual([
      undefined,
      undefined,
    ]);
  });

  it('does not take an invalid frame number for frame 1', async () => {
    const sr = loadReport('sr-1', [
      lengthGroup({ tuid: 'tuid-length', sop: 'sop-1', frames: ['abc'] }),
    ]);

    await sr.load({});

    expect(sr.measurements[0]).toMatchObject({
      status: 'unrenderable',
      reason: expect.stringContaining('frame number'),
    });
  });

  it('places a pending finding when its images arrive', async () => {
    const sr = loadReport('sr-1', [lengthGroup({ tuid: 'tuid-later', sop: 'sop-9' })]);
    await sr.load({});
    const placeholder = sr.measurements[0].annotationUID;
    expect(sr.measurements[0].status).toBe('pending');

    const late = ctDisplaySet('ct-late', ['sop-9']);
    catalog.push(late);
    services.displaySetService.emit('added', { displaySetsAdded: [late] });

    expect(sr.measurements[0]).toMatchObject({ status: 'shown', displaySetInstanceUID: 'ct-late' });
    expect(annotation.state.getAnnotation(placeholder)).toBeUndefined();
    const records = annotation.state.getAnnotations({ collectionId: 'sr-1' });
    expect(records).toHaveLength(1);
    expect(records[0].metadata.toolName).toBe('Length');
  });

  it('keeps the placeholder of a pending finding that the store refuses to place', async () => {
    const sr = loadReport('sr-1', [lengthGroup({ tuid: 'tuid-later', sop: 'sop-9' })]);
    await sr.load({});
    const placeholder = sr.measurements[0].annotationUID;
    const addAnnotations = jest
      .spyOn(annotation.state, 'addAnnotations')
      .mockImplementation(() => []);

    try {
      const late = ctDisplaySet('ct-late', ['sop-9']);
      catalog.push(late);
      services.displaySetService.emit('added', { displaySetsAdded: [late] });
    } finally {
      addAnnotations.mockRestore();
    }

    expect(sr.measurements[0]).toMatchObject({ status: 'pending', annotationUID: placeholder });
    expect(annotation.state.getAnnotations({ collectionId: 'sr-1' })).toHaveLength(1);
  });

  it('names the display sets its findings reference before it loads', () => {
    catalog.push(ctDisplaySet('ct-other', ['sop-5']));
    const sr = loadReport('sr-1', [
      lengthGroup({ tuid: 'a', sop: 'sop-2' }),
      lengthGroup({ tuid: 'b', sop: 'sop-404' }),
    ]);

    expect(sr.resolveReferences()).toEqual(['ct']);
  });

  it('retrieves bulk data points, and stops when the signal aborts', async () => {
    const sr = loadReport('sr-1', [
      lengthGroup({ tuid: 'tuid-bulk', sop: 'sop-1', points: { BulkDataURI: 'bulk/1' } }),
    ]);
    const controller = new AbortController();
    services.bulkDataURI.mockImplementation(async () => {
      controller.abort();
      return new Float32Array([2, 2, 8, 2]).buffer;
    });

    await expect(sr.load({ signal: controller.signal })).rejects.toMatchObject({
      name: 'AbortError',
    });
    expect(collections.get('sr-1')).toBeUndefined();
    expect(sr.isLoaded).toBe(false);

    services.bulkDataURI.mockResolvedValue(new Float32Array([2, 2, 8, 2]).buffer);
    const progress = jest.fn();
    await sr.load({ onProgress: progress });
    expect(sr.measurements[0].status).toBe('shown');
    expect(progress).toHaveBeenLastCalledWith({ loaded: 1, total: 1 });
  });

  it('unloads the findings when the report leaves the catalog or the route ends', async () => {
    const first = loadReport('sr-1', [lengthGroup({ tuid: 'a', sop: 'sop-1' })]);
    const second = loadReport('sr-2', [lengthGroup({ tuid: 'b', sop: 'sop-1' })]);
    await first.load({});
    await second.load({});

    // A removal event names an id; only the release of the row unloads.
    services.displaySetService.emit('removed', { displaySetInstanceUIDs: ['sr-1'] });
    expect(collections.get('sr-1')).toBeDefined();
    catalog.splice(catalog.indexOf(first), 1);
    first.release();
    expect(collections.get('sr-1')).toBeUndefined();
    expect(first).toMatchObject({ isLoaded: false, measurements: [], referencedImages: [] });
    expect(collections.get('sr-2')).toBeDefined();

    session.end();
    expect(collections.get('sr-2')).toBeUndefined();
    expect(second.isLoaded).toBe(false);
  });

  it('does not release a report that the catalog still holds', async () => {
    const sr = loadReport('sr-1', [lengthGroup({ tuid: 'a', sop: 'sop-1' })]);
    await sr.load({});

    sr.release();

    expect(collections.get('sr-1')).toBeDefined();
    expect(sr.isLoaded).toBe(true);
  });

  it('places a pending finding when the display set of its image grows', async () => {
    const sr = loadReport('sr-1', [lengthGroup({ tuid: 'tuid-later', sop: 'sop-9' })]);
    await sr.load({});
    expect(sr.measurements[0].status).toBe('pending');

    const [ct] = catalog;
    ct.imageIds = [...ct.imageIds, imageIdOf('sop-9')];
    services.displaySetService.emit('invalidated', { displaySetInstanceUID: 'ct' });

    expect(sr.measurements[0]).toMatchObject({ status: 'shown', displaySetInstanceUID: 'ct' });
    expect(services.displaySetService.notifyDisplaySetUpdated).toHaveBeenCalledWith(
      'sr-1',
      'metadata'
    );
  });

  it('loads a report again after its collection was unloaded elsewhere', async () => {
    const sr = loadReport('sr-1', [lengthGroup({ tuid: 'a', sop: 'sop-1' })]);
    await sr.load({});
    const { unload } = jest.requireActual('@cornerstonejs/tools');
    unload({ collectionId: 'sr-1' });

    await sr.load({});

    expect(annotation.state.getAnnotations({ collectionId: 'sr-1' })).toHaveLength(1);
  });

  it('loads nothing for a report without measurements', async () => {
    const sr = loadReport('sr-text', [], {
      ConceptNameCodeSequence: { CodeValue: '18748-4', CodingSchemeDesignator: 'LN' },
    });

    expect(sr.isImagingMeasurementReport).toBe(false);
    await sr.load({});
    expect(sr.measurements).toEqual([]);
    expect(collections.get('sr-text')).toBeUndefined();
    expect(sr.resolveReferences()).toBeUndefined();
  });

  describe('loaded for editing', () => {
    const history = csUtils.HistoryMemo.DefaultHistoryMemo;
    const recordHistory = true;
    const annotationsOf = (collectionId: string) =>
      annotation.state.getAnnotations({ collectionId });
    const uidsOf = (collectionId: string) => annotationsOf(collectionId).map(a => a.annotationUID);
    const labelOf = (uid: string) => annotation.state.getAnnotation(uid)?.data.label;
    const rename = (uid: string, label: string) =>
      annotation.state.updateAnnotationData(uid, { label }, { recordHistory });

    let sr: Record<string, any>;
    let first: string;

    beforeEach(async () => {
      history.clear?.();
      sr = loadReport('sr-1', [
        lengthGroup({ tuid: 'a', sop: 'sop-1' }),
        pointGroup({ tuid: 'b', sop: 'sop-2' }),
      ]);
      await sr.load({});
      [first] = uidsOf('sr-1');
    });

    /** Another row that shows the same stored report. */
    const rowOf = (instance: Record<string, unknown>, id: string) => {
      const row: Record<string, any> = {
        displaySetInstanceUID: id,
        instances: [instance],
        dataSourceName: 'dicomweb',
      };
      extendStructuredReportDisplaySet(row as never, services as never);
      return row;
    };

    it('makes the same annotations measurements of the viewer', () => {
      const uids = uidsOf('sr-1');
      expect(session.getUnlockedReport('sr-1')).toBeUndefined();

      session.unlock(sr as never);

      expect(uidsOf('sr-1')).toEqual(uids);
      uids.forEach(uid => expect(annotation.get(uid).isReadOnly).toBe(false));
      expect(collections.get('sr-1').display.getStyle()).not.toHaveProperty('lineDash', '4,4');
      expect(session.getUnlockedReport('sr-1')).toBe(sr);
      expect(session.hasUnsavedChanges()).toBe(false);

      // Load again is no new start: the edit is still unsaved.
      rename(first, 'Edited');
      session.unlock(sr as never);
      expect(session.hasUnsavedChanges()).toBe(true);
    });

    it('unlocks nothing that is not loaded', () => {
      const other = loadReport('sr-2', [lengthGroup({ tuid: 'c', sop: 'sop-1' })]);
      expect(() => session.unlock(other as never)).toThrow('sr-2 is not loaded');
      expect(() => session.beginSave('sr-1')).toThrow('no loaded report sr-1');
      expect(session.delete('sr-1')).toBe(false);
      expect(uidsOf('sr-1')).toHaveLength(2);
    });

    it.each([
      ['a new label', () => rename(first, 'Edited')],
      [
        'a moved handle',
        () => {
          const { handles } = annotation.state.getAnnotation(first).data;
          const points = [handles.points[0], [9, 9, 1]];
          annotation.state.updateAnnotationData(
            first,
            { handles: { ...handles, points } } as never,
            { recordHistory }
          );
        },
      ],
      [
        'a new finding code',
        () =>
          annotation.state.updateAnnotationData(
            first,
            { finding: { CodeValue: '1', CodingSchemeDesignator: '99T', text: 'Cyst' } } as never,
            { recordHistory }
          ),
      ],
      ['a deletion', () => annotation.state.removeAnnotation(first, { recordHistory })],
      [
        'a drawing that joins it',
        () => {
          const drawn = csUtils.deepClone(annotation.state.getAnnotation(first));
          drawn.annotationUID = 'drawn';
          annotation.state.addAnnotations([drawn] as never, {
            collectionId: 'sr-1',
            recordHistory,
          });
        },
      ],
    ])('has unsaved changes after %s, and none after its undo', (_name, change) => {
      session.unlock(sr as never);

      change();
      expect(session.hasUnsavedChanges()).toBe(true);
      expect(session.hasUnsavedChanges('sr-1')).toBe(true);
      expect(session.hasUnsavedChanges('sr-2')).toBe(false);

      history.undo();
      expect(session.hasUnsavedChanges()).toBe(false);
      history.redo();
      expect(session.hasUnsavedChanges()).toBe(true);
    });

    it('takes no measured value, eye or selection of the viewer for an edit', () => {
      session.unlock(sr as never);
      const stats = { [`imageId:${imageIdOf('sop-1')}`]: { length: 1, unit: 'px' } };
      annotation.state.updateAnnotationData(first, { cachedStats: stats } as never);
      annotation.get(first).display.setVisible(false);
      annotation.selection.setAnnotationSelected(first, true);
      expect(session.hasUnsavedChanges()).toBe(false);
    });

    it('is saved by a confirmed store alone, up to what the store wrote', () => {
      session.unlock(sr as never);
      rename(first, 'One');
      expect(session.getPredecessorImageId('sr-1')).toBe('dicomweb:sr-predecessor');

      // A save that nobody confirms, as a download or a failure, saves nothing.
      session.beginSave('sr-1');
      expect(session.hasUnsavedChanges()).toBe(true);

      const confirmFirst = session.beginSave('sr-1');
      rename(first, 'Two');
      confirmFirst({ predecessorImageId: 'dicomweb:first' } as never);
      expect(session.hasUnsavedChanges()).toBe(true);
      expect(session.getPredecessorImageId('sr-1')).toBe('dicomweb:first');

      // The receipt of an earlier save that comes late changes nothing.
      const confirmLate = session.beginSave('sr-1');
      rename(first, 'Three');
      const confirmLast = session.beginSave('sr-1');
      confirmLast({ predecessorImageId: 'dicomweb:last' } as never);
      confirmLate({ predecessorImageId: 'dicomweb:late' } as never);
      expect(session.hasUnsavedChanges()).toBe(false);
      expect(session.getPredecessorImageId('sr-1')).toBe('dicomweb:last');

      // The archive holds the last name now: undoing it is a change.
      history.undo();
      expect(labelOf(first)).toBe('Two');
      expect(session.hasUnsavedChanges()).toBe(true);
    });

    it('keeps its edits when it loads again and when its row leaves the catalog', async () => {
      session.unlock(sr as never);
      const uids = uidsOf('sr-1');
      rename(first, 'Edited');

      await sr.load({});
      catalog.splice(catalog.indexOf(sr), 1);
      sr.release();

      expect(uidsOf('sr-1')).toEqual(uids);
      expect(labelOf(first)).toBe('Edited');
      // The grid keeps showing a row that is still loaded.
      expect(sr.isLoaded).toBe(true);
      expect(session.hasUnsavedChanges()).toBe(true);

      // Another report under the same id cannot take their place.
      const other = rowOf(measurementReport([lengthGroup({ tuid: 'z', sop: 'sop-1' })]), 'sr-1');
      catalog.push(other);
      await expect(other.load({})).rejects.toThrow('still edits another report');
      expect(other.isLoaded).toBe(false);
      expect(other.canEdit()).toBe(false);
      catalog.pop();

      // The same report comes back in another row, which takes them over.
      const again = rowOf(sr.instance, 'sr-1');
      catalog.push(again);
      await again.load({});
      expect(again).toMatchObject({ isLoaded: true, measurements: sr.measurements });
      expect(session.getUnlockedReport('sr-1')).toBe(again);
      expect(uidsOf('sr-1')).toEqual(uids);
      expect(session.hasUnsavedChanges()).toBe(true);
    });

    it('goes to a row that takes the place of its own', () => {
      session.unlock(sr as never);
      rename(first, 'Edited');
      const next = { ...sr };
      catalog.splice(catalog.indexOf(sr), 1, next);
      sr.release();
      expect(session.isLoaded(next as never)).toBe(true);
      expect(next.measurements).toBe(sr.measurements);
      expect(labelOf(first)).toBe('Edited');
    });

    it('names only the findings that are left, and stays editable without any', () => {
      session.unlock(sr as never);
      const [length, point] = sr.measurements;
      const ct = { displaySetInstanceUID: 'ct' };
      expect(sr.getInitialView(ct)).toEqual({ initialViewReference: length.viewReference });

      annotation.state.removeAnnotation(first, { recordHistory });
      expect(session.getFindings(sr as never)).toEqual([point]);
      expect(sr.getInitialView(ct)).toEqual({ initialViewReference: point.viewReference });
      // The only finding of a tool is gone. New ones can take its place.
      expect(sr.canEdit()).toBe(true);
    });

    it('opens in place of the report that it came from and of each version it was saved as', () => {
      const version = rowOf(measurementReport([]), 'sr-2');
      const elsewhere = { ...version, dataSourceName: 'archive-2' };
      const { forgetCollection } = services.servicesManager.services.viewportGridService;
      catalog.push(version, elsewhere);
      expect(sr.resolveOpen()).toBe('sr-1');
      expect(version.resolveOpen()).toBe('sr-2');

      session.unlock(sr as never);
      session.beginSave('sr-1')(version as never);
      expect(sr.resolveOpen()).toBe('sr-1');
      expect(version.resolveOpen()).toBe('sr-1');
      expect(session.resolveOpen({ ...elsewhere, displaySetInstanceUID: 'sr-3' } as never)).toBe(
        'sr-3'
      );
      expect(forgetCollection).not.toHaveBeenCalled();
    });

    it('ends when it opens again with nothing left in it, and the stored report loads', async () => {
      session.unlock(sr as never);
      const { forgetCollection } = services.servicesManager.services.viewportGridService;
      uidsOf('sr-1').forEach(uid => annotation.state.removeAnnotation(uid, { recordHistory }));
      // Until then it is still there: an undo brings a finding back.
      expect(session.hasUnsavedChanges()).toBe(true);
      expect(session.getUnlockedReport('sr-1')).toBe(sr);

      expect(sr.resolveOpen()).toBe('sr-1');

      expect(forgetCollection.mock.calls).toEqual([['sr-1']]);
      expect(session.getUnlockedReport('sr-1')).toBeUndefined();
      expect(sr.isLoaded).toBe(false);
      await sr.load({});
      expect(uidsOf('sr-1')).toHaveLength(2);
      uidsOf('sr-1').forEach(uid => expect(annotation.get(uid).isReadOnly).toBe(true));
      expect(session.hasUnsavedChanges()).toBe(false);
      // The undo of the deletions belongs to the report that ended.
      history.undo();
      expect(uidsOf('sr-1')).toHaveLength(2);
    });

    it('leaves with its edits when the reader deletes it and when the route ends', async () => {
      session.unlock(sr as never);
      rename(first, 'Edited');
      expect(session.delete('sr-1')).toBe(true);
      expect(collections.get('sr-1')).toBeUndefined();
      expect(sr).toMatchObject({ isLoaded: false, measurements: [] });
      expect(session.hasUnsavedChanges()).toBe(false);

      await sr.load({});
      expect(annotationsOf('sr-1').map(record => record.data.label)).not.toContain('Edited');
      session.unlock(sr as never);
      rename(uidsOf('sr-1')[0], 'Edited');
      session.end();
      expect(collections.get('sr-1')).toBeUndefined();
      expect(session.hasUnsavedChanges()).toBe(false);
    });

    describe('with a finding whose images arrive late', () => {
      let late: Record<string, any>;
      let placeholder: string;
      const imagesArrive = () => {
        const images = ctDisplaySet('ct-late', ['sop-9']);
        catalog.push(images);
        services.displaySetService.emit('added', { displaySetsAdded: [images] });
      };

      beforeEach(async () => {
        late = loadReport('sr-late', [lengthGroup({ tuid: 'late', sop: 'sop-9' })]);
        await late.load({});
        session.unlock(late as never);
        [placeholder] = uidsOf('sr-late');
      });

      it('places it editable, which is no change of the report', () => {
        imagesArrive();
        const [placed] = uidsOf('sr-late');
        expect(placed).not.toBe(placeholder);
        expect(late.measurements[0]).toMatchObject({ status: 'shown', annotationUID: placed });
        expect(annotation.get(placed).isReadOnly).toBe(false);
        expect(session.hasUnsavedChanges()).toBe(false);
      });

      it('keeps the name that the reader gave it, unsaved or saved', () => {
        rename(placeholder, 'Named early');
        imagesArrive();
        const [placed] = uidsOf('sr-late');
        expect(labelOf(placed)).toBe('Named early');
        expect(annotation.state.getAnnotation(placed).metadata.toolName).toBe('Length');
        expect(session.hasUnsavedChanges()).toBe(true);
      });

      it('takes a saved name for a saved one', () => {
        rename(placeholder, 'Named early');
        session.beginSave('sr-late')({} as never);
        imagesArrive();
        expect(labelOf(uidsOf('sr-late')[0])).toBe('Named early');
        expect(session.hasUnsavedChanges()).toBe(false);
      });

      it('does not bring back a deleted one, except by undo', () => {
        annotation.state.removeAnnotation(placeholder, { recordHistory });
        imagesArrive();
        expect(uidsOf('sr-late')).toEqual([]);

        history.undo();
        expect(uidsOf('sr-late')).toEqual([placeholder]);
        services.displaySetService.emit('added', { displaySetsAdded: [] });
        expect(late.measurements[0].status).toBe('shown');
        expect(uidsOf('sr-late')).toEqual([late.measurements[0].annotationUID]);
        expect(session.hasUnsavedChanges()).toBe(false);
      });
    });
  });
});
