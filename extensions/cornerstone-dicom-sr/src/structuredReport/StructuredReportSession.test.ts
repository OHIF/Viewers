/**
 * The session against the real Cornerstone 6 annotation store and the real
 * SR adapters. Only the OHIF services are stand-ins; no viewport is mounted.
 */
import { metaData } from '@cornerstonejs/core';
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
    // A saved copy writes the finding again as the report stored it.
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
});
