import { derivedDisplaySets, DisplaySetService } from '@ohif/core';
/**
 * The RTSTRUCT handler against the installed Cornerstone 6 segmentation store
 * and OHIF's SegmentationService. The data source serves the contours inline.
 */
import { cache, metaData } from '@cornerstonejs/core';
import { annotation, collections, segmentation as cstSegmentation } from '@cornerstonejs/tools';

import SegmentationService from '../../cornerstone/src/services/SegmentationService/SegmentationService';
import { extendRTDisplaySet } from './getSopClassHandlerModule';

const FOR = '1.2.3.4.FOR';
const CT_SERIES = '1.2.3.4.ct';
const sopOf = (index: number) => `1.2.3.4.ct.${index + 1}`;
// Local image IDs contain no DICOM identifiers.
const sourceIds = ['ct:0', 'ct:1', 'ct:2'];

function sourceMetadata(type: string, imageId: string) {
  if (typeof imageId !== 'string' || !imageId.startsWith('ct:')) {
    return undefined;
  }
  const index = Number(imageId.split(':')[1]);
  if (type === 'sopCommonModule') {
    return { sopInstanceUID: sopOf(index) };
  }
  if (type === 'imagePlaneModule') {
    return {
      rows: 4,
      columns: 4,
      rowCosines: [1, 0, 0],
      columnCosines: [0, 1, 0],
      imageOrientationPatient: [1, 0, 0, 0, 1, 0],
      imagePositionPatient: [0, 0, index],
      pixelSpacing: [1, 1],
      rowPixelSpacing: 1,
      columnPixelSpacing: 1,
      frameOfReferenceUID: FOR,
    };
  }
  return undefined;
}

const contour = (sliceIndex: number) => ({
  ContourGeometricType: 'CLOSED_PLANAR',
  NumberOfContourPoints: 3,
  ContourData: [0, 0, sliceIndex, 2, 0, sliceIndex, 2, 2, sliceIndex],
  ContourImageSequence: { ReferencedSOPInstanceUID: sopOf(sliceIndex) },
});

/** An RTSTRUCT whose referenced series names no contour image: the contours do. */
function rtInstance(SOPInstanceUID = '1.2.3.4.rt.1') {
  return {
    SOPClassUID: '1.2.840.10008.5.1.4.1.1.481.3',
    SOPInstanceUID,
    SeriesInstanceUID: '1.2.3.4.rt',
    StudyInstanceUID: '1.2.3.4.study',
    SeriesDescription: 'Structures',
    SeriesNumber: 9,
    StructureSetLabel: 'Plan',
    ReferencedFrameOfReferenceSequence: {
      FrameOfReferenceUID: FOR,
      RTReferencedStudySequence: {
        RTReferencedSeriesSequence: { SeriesInstanceUID: CT_SERIES },
      },
    },
    StructureSetROISequence: [
      { ROINumber: 1, ROIName: 'GTV' },
      { ROINumber: 2, ROIName: 'Cord' },
    ],
    ROIContourSequence: [
      { ReferencedROINumber: 1, ROIDisplayColor: [255, 0, 0], ContourSequence: [contour(1)] },
      { ReferencedROINumber: 2, ROIDisplayColor: [0, 255, 0], ContourSequence: contour(2) },
    ],
  };
}

let catalog: AppTypes.DisplaySet[];
let service: SegmentationService;
let servicesManager: AppTypes.ServicesManager;
const extensionManager = {
  getDataSources: () => [dataSource],
  getActiveDataSource: () => [dataSource],
} as unknown as AppTypes.ExtensionManager;
const dataSource = {
  getConfig: () => ({ bulkDataURI: { enabled: true } }),
  retrieve: { bulkDataURI: jest.fn() },
};

const ctPart = (displaySetInstanceUID: string, indices: number[]) =>
  ({
    displaySetInstanceUID,
    SeriesInstanceUID: CT_SERIES,
    StudyInstanceUID: '1.2.3.4.study',
    FrameOfReferenceUID: FOR,
    isReconstructable: true,
    imageIds: indices.map(index => sourceIds[index]),
    instances: indices.map(index => ({
      SOPInstanceUID: sopOf(index),
      SeriesInstanceUID: CT_SERIES,
    })),
  }) as unknown as AppTypes.DisplaySet;

function rtDisplaySet(instance = rtInstance()) {
  const displaySet = {
    displaySetInstanceUID: `rt-ds-${instance.SOPInstanceUID}`,
    instance,
    instances: [instance],
    handler: 'rtStructureSet',
  } as unknown as AppTypes.DisplaySet;
  extendRTDisplaySet(displaySet, { servicesManager, extensionManager });
  catalog.push(displaySet);
  return displaySet;
}

beforeAll(() => {
  metaData.addProvider(sourceMetadata, 10000);
});

beforeEach(() => {
  // A CT series that the split rules made into a scout part and an axial part.
  catalog = [ctPart('ct-scout', [0]), ctPart('ct-axial', [1, 2])];
  servicesManager = {
    services: {
      displaySetService: {
        getActiveDisplaySets: () => catalog,
        getDisplaySetByUID: (uid: string) =>
          catalog.find(displaySet => displaySet.displaySetInstanceUID === uid),
      },
      cornerstoneViewportService: { getCornerstoneViewport: () => undefined },
    },
  } as unknown as AppTypes.ServicesManager;
  service = new SegmentationService({ servicesManager });
  service.onModeEnter();
  (servicesManager.services as Record<string, unknown>).segmentationService = service;
});

afterEach(() => {
  service.removeAllSegmentations();
  service.destroy();
  annotation.state.removeAllAnnotations();
});

describe('RTSTRUCT references', () => {
  it('reads the contour images of the referenced series, else those of the contours', () => {
    const named = derivedDisplaySets.getStructureSetReferences({
      ReferencedFrameOfReferenceSequence: {
        RTReferencedStudySequence: {
          RTReferencedSeriesSequence: {
            SeriesInstanceUID: CT_SERIES,
            ContourImageSequence: [{ ReferencedSOPInstanceUID: sopOf(1) }],
          },
        },
      },
    });
    expect([...named.series.get(CT_SERIES)]).toEqual([sopOf(1)]);

    const fromContours = derivedDisplaySets.getStructureSetReferences(rtInstance(), ['loaded-sop']);
    expect(fromContours.series.get(CT_SERIES).size).toBe(0);
    expect([...fromContours.instances]).toEqual([sopOf(1), sopOf(2), 'loaded-sop']);
  });

  it('names the part of a split series that its contours are drawn on', () => {
    const displaySet = rtDisplaySet();

    expect(displaySet.resolveReferences()).toEqual(['ct-axial']);
    expect(displaySet.referencedDisplaySetInstanceUID).toBe('ct-axial');
    expect(displaySet.isReconstructable).toBe(true);
    expect(displaySet.FrameOfReferenceUID).toBe(FOR);
  });
});

describe('RTSTRUCT load', () => {
  it('loads read-only contours in a collection named after the display set', async () => {
    const displaySet = rtDisplaySet();
    const id = displaySet.displaySetInstanceUID;
    expect(displaySet.isLoaded).toBe(false);

    await displaySet.load({});

    const loaded = cstSegmentation.state.getSegmentation(id);
    expect(loaded.collectionId).toBe(id);
    expect(cstSegmentation.get(id).isReadOnly).toBe(true);
    expect(Object.values(loaded.segments).map(segment => segment.label)).toEqual(['GTV', 'Cord']);
    expect(service.getImport(id)).toMatchObject({
      Modality: 'RTSTRUCT',
      referencedDisplaySetInstanceUID: 'ct-axial',
    });
    expect(displaySet.isLoaded).toBe(true);
    expect(displaySet.firstSegmentedSliceImageId).toBe(sourceIds[1]);
    // The display set is not given load flags or the structure set.
    expect((displaySet as { structureSet?: unknown }).structureSet).toBeUndefined();

    const stored = service.getSegmentation(id);
    await displaySet.load({});
    expect(service.getSegmentation(id)).toBe(stored);
  });

  it('keeps a contourless ROI as an empty segment, decodes bulk and inline coordinates and leaves metadata intact', async () => {
    const instance = rtInstance();
    const bulk = { BulkDataURI: '/contour' };
    const inline = { InlineBinary: btoa(contour(2).ContourData.join('\\')) };
    dataSource.retrieve.bulkDataURI.mockResolvedValueOnce(
      new TextEncoder().encode(contour(1).ContourData.join('\\')).buffer
    );
    Object.assign(instance.ROIContourSequence[0].ContourSequence[0], { ContourData: bulk });
    Object.assign(instance.ROIContourSequence[1].ContourSequence, { ContourData: inline });
    instance.ROIContourSequence.unshift({
      ReferencedROINumber: 3,
    } as (typeof instance.ROIContourSequence)[number]);
    const displaySet = rtDisplaySet(instance);
    await displaySet.load({});
    const id = displaySet.displaySetInstanceUID;
    const imported = service.getSegmentation(id);
    // ROI 3 has no contours: a segment without contours, so a save keeps it.
    expect(Object.keys(imported.segments)).toEqual(['1', '2', '3']);
    expect(
      cstSegmentation.utilities.getAnnotationsUIDMapFromSegmentation(id)?.get(3)?.size ?? 0
    ).toBe(0);
    expect(instance.ROIContourSequence[1].ContourSequence[0].ContourData).toBe(bulk);
    expect(instance.ROIContourSequence[2].ContourSequence).toMatchObject({ ContourData: inline });
    const ids = imported.representationData.Contour.geometryIds;
    expect(ids).toHaveLength(2);
    expect(cache.getGeometry(ids[0])).toBeDefined();
    service.remove(id);
    expect(cache.getGeometry(ids[0])).toBeUndefined();
    expect(cache.getGeometry(ids[1])).toBeUndefined();
  });

  it.each([
    [1, 2, 3],
    [1, 2, 3, 4, 5, 6, 7, NaN, 9],
    [1, 2, 3, 4, 5, 6, 7, '', 9],
  ])('rejects an invalid contour without importing just the remaining ROIs', async (...data) => {
    const instance = rtInstance();
    Object.assign(instance.ROIContourSequence[1].ContourSequence, { ContourData: data });
    const displaySet = rtDisplaySet(instance);
    await expect(displaySet.load({})).rejects.toThrow('ContourData');
    expect(service.getSegmentation(displaySet.displaySetInstanceUID)).toBeUndefined();
    expect(displaySet.isLoaded).toBe(false);
  });

  it('does not lose a contour on bulk data failure and can retry', async () => {
    const instance = rtInstance();
    Object.assign(instance.ROIContourSequence[1].ContourSequence, {
      ContourData: { BulkDataURI: '/contour' },
    });
    dataSource.retrieve.bulkDataURI.mockRejectedValueOnce(new Error('retrieval failed'));
    const displaySet = rtDisplaySet(instance);
    await expect(displaySet.load({})).rejects.toThrow('retrieval failed');
    expect(displaySet.isLoaded).toBe(false);
    dataSource.retrieve.bulkDataURI.mockResolvedValueOnce(
      new TextEncoder().encode(contour(2).ContourData.join('\\')).buffer
    );
    await displaySet.load({});
    expect(displaySet.isLoaded).toBe(true);
  });

  it('adds nothing when the load is aborted, and loads on the next call', async () => {
    const displaySet = rtDisplaySet();
    const controller = new AbortController();
    controller.abort();

    await expect(displaySet.load({ signal: controller.signal })).rejects.toMatchObject({
      name: 'AbortError',
    });
    expect(service.getSegmentation(displaySet.displaySetInstanceUID)).toBeUndefined();

    await displaySet.load({});
    expect(service.getSegmentation(displaySet.displaySetInstanceUID)).toBeDefined();
  });

  it('tells which contours it does not show, and does not promise that the file can be saved', async () => {
    const show = jest.fn();
    Object.assign(servicesManager.services, { uiNotificationService: { show } });
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      // Every contour is shown: nothing to tell.
      await rtDisplaySet().load({});
      expect(show).not.toHaveBeenCalled();

      const instance = rtInstance('1.2.3.4.rt.marker');
      const marker = {
        ContourGeometricType: 'POINT',
        NumberOfContourPoints: 1,
        ContourData: [1, 1, 1],
        ContourImageSequence: { ReferencedSOPInstanceUID: sopOf(1) },
      };
      instance.ROIContourSequence[0].ContourSequence = [contour(1), marker];
      await rtDisplaySet(instance).load({});

      expect(show).toHaveBeenCalledTimes(1);
      expect(show).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'warning',
          message:
            'The RTSTRUCT "Structures" has contours that the viewer cannot show: "GTV" (1 POINT). ' +
            'They are kept, and a successful save of the structure set includes them.',
        })
      );
    } finally {
      warn.mockRestore();
    }
  });

  it.each([
    ['a hole', [0, 6], [2, 4], true],
    ['two islands', [0, 2], [4, 6], false],
  ])(
    'tells at once whether a structure of %s and a marker can be saved, whatever its type says',
    async (_, outer, inner, hasHole) => {
      const show = jest.fn();
      Object.assign(servicesManager.services, { uiNotificationService: { show } });
      const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
      try {
        const ring = ([from, to]: number[]) => ({
          ContourGeometricType: 'CLOSEDPLANAR_XOR',
          NumberOfContourPoints: 4,
          ContourData: [from, from, 1, to, from, 1, to, to, 1, from, to, 1],
          ContourImageSequence: { ReferencedSOPInstanceUID: sopOf(1) },
        });
        const marker = {
          ContourGeometricType: 'POINT',
          NumberOfContourPoints: 1,
          ContourData: [1, 1, 1],
          ContourImageSequence: { ReferencedSOPInstanceUID: sopOf(1) },
        };
        const instance = rtInstance('1.2.3.4.rt.conflict');
        instance.ROIContourSequence[0].ContourSequence = [ring(outer), ring(inner), marker];
        await rtDisplaySet(instance).load({});

        expect(show).toHaveBeenCalledTimes(1);
        const [{ type, message }] = show.mock.calls[0];
        expect(type).toBe('warning');
        expect(message.includes('"GTV" has a hole too')).toBe(hasHole);
        expect(message.includes('cannot be saved or downloaded')).toBe(hasHole);
        expect(message.includes('a successful save of the structure set includes them')).toBe(
          !hasHole
        );
      } finally {
        warn.mockRestore();
      }
    }
  );

  it('refuses contours whose images no display set holds, rather than use another series', async () => {
    catalog = [];
    const displaySet = rtDisplaySet();

    await expect(displaySet.load({})).rejects.toThrow('are not in the viewer');
    expect(service.getSegmentation(displaySet.displaySetInstanceUID)).toBeUndefined();
  });
});

describe('RTSTRUCT release by DisplaySetService', () => {
  let displaySetService: DisplaySetService;

  /** An RTSTRUCT row in the real catalog, as the split rules hand it to the handler. */
  function addRow(instance = rtInstance()) {
    const row = {
      displaySetInstanceUID: `rt-ds-${instance.SOPInstanceUID}`,
      instance,
      instances: [instance],
      handler: 'rtStructureSet',
    } as unknown as AppTypes.DisplaySet;
    extendRTDisplaySet(row, { servicesManager, extensionManager });
    displaySetService.addDisplaySets(row);
    return row;
  }

  /** Another file under the id of `rtInstance()`: the GTV moved and is yellow. */
  function revisedInstance() {
    const revised = rtInstance();
    revised.ROIContourSequence[0].ROIDisplayColor = [255, 255, 0];
    revised.ROIContourSequence[0].ContourSequence[0].ContourData = [1, 1, 1, 3, 1, 1, 3, 3, 1];
    return revised;
  }

  const contourUIDsOf = (segmentationId: string) =>
    [
      ...((cstSegmentation.utilities.getAnnotationsUIDMapFromSegmentation(segmentationId) as Map<
        number,
        Set<string>
      >) ?? new Map<number, Set<string>>()),
    ].flatMap(([, uids]) => [...uids]);
  const geometryIdsOf = (segmentationId: string): string[] =>
    service.getSegmentation(segmentationId).representationData.Contour.geometryIds;

  beforeEach(() => {
    displaySetService = new DisplaySetService();
    // The handler and the segmentation service read this catalog from now on.
    (servicesManager.services as Record<string, unknown>).displaySetService = displaySetService;
    displaySetService.addDisplaySets(...catalog);
  });

  afterEach(() => {
    displaySetService.onModeExit();
  });

  it.each(['opened', 'loaded'])(
    'closes the %s structure set of a removed row, and loads it when the row is back',
    async state => {
      const row = addRow();
      const id = row.displaySetInstanceUID;
      await displaySetService.load(id);
      if (state === 'loaded') {
        service.unlockSegmentation(id);
      }
      const geometryIds = geometryIdsOf(id);

      displaySetService.deleteDisplaySet(id);

      expect(service.getSegmentation(id)).toBeUndefined();
      expect(service.getImport(id)).toBeUndefined();
      expect(collections.get(id)).toBeUndefined();
      geometryIds.forEach(geometryId => expect(cache.getGeometry(geometryId)).toBeUndefined());
      expect(row.isLoaded).toBe(false);

      displaySetService.addDisplaySets(row);
      expect(row.isLoaded).toBe(false);
      await displaySetService.load(id);
      expect(row.isLoaded).toBe(true);
      expect(cstSegmentation.get(id).isReadOnly).toBe(true);
    }
  );

  it('keeps the unsaved changes of a removed row, and gives them to the row of the same instance', async () => {
    const row = addRow();
    const id = row.displaySetInstanceUID;
    await displaySetService.load(id);
    service.unlockSegmentation(id);
    const [uid] = contourUIDsOf(id);
    const contour = annotation.state.getAnnotation(uid);
    contour.data.contour.polyline[0] = [1, 0, 1];
    annotation.state.triggerAnnotationModified(contour);

    displaySetService.deleteDisplaySet(id);

    expect(service.hasUnsavedChanges()).toBe(true);
    expect(contourUIDsOf(id)).toContain(uid);
    // The grid keeps the edits on screen while the row that left says it has them.
    expect(row.isLoaded).toBe(true);

    // The same instance in a new row shows them, without a read of the file.
    const back = addRow();
    expect(back.isLoaded).toBe(true);
    await displaySetService.load(id);
    expect(annotation.state.getAnnotation(uid).data.contour.polyline[0]).toEqual([1, 0, 1]);

    // Deleted by the reader, the row loads the stored contours.
    expect(service.remove(id)).toBe(true);
    expect(back.isLoaded).toBe(false);
    await displaySetService.load(id);
    expect(contourUIDsOf(id)).not.toContain(uid);
    const [stored] = contourUIDsOf(id);
    expect(annotation.state.getAnnotation(stored).data.contour.polyline[0]).toEqual([0, 0, 1]);
    expect(service.hasUnsavedChanges()).toBe(false);
  });

  it('gives a later row under the same id its own structure set, not the one of the row it replaced', async () => {
    const first = addRow();
    const id = first.displaySetInstanceUID;
    await displaySetService.load(id);
    const [geometryId] = geometryIdsOf(id);
    const firstGeometry = cache.getGeometry(geometryId);
    const firstCenter = service.getSegmentation(id).segments[1].cachedStats.center;

    const second = addRow(revisedInstance());

    expect(service.getSegmentation(id)).toBeUndefined();
    expect(cache.getGeometry(geometryId)).toBeUndefined();
    expect(first.isLoaded).toBe(false);
    expect(second.isLoaded).toBe(false);

    await displaySetService.load(id);

    expect(second.isLoaded).toBe(true);
    expect(first.isLoaded).toBe(false);
    const segment = service.getSegmentation(id).segments[1];
    expect(segment.color).toEqual([255, 255, 0]);
    expect(segment.cachedStats.center).not.toEqual(firstCenter);
    expect(cache.getGeometry(geometryId)).not.toBe(firstGeometry);
  });

  it('closes the structure set when the session ends', async () => {
    const row = addRow();
    const id = row.displaySetInstanceUID;
    await displaySetService.load(id);
    const geometryIds = geometryIdsOf(id);

    displaySetService.onModeExit();

    expect(service.getSegmentation(id)).toBeUndefined();
    expect(service.getImport(id)).toBeUndefined();
    geometryIds.forEach(geometryId => expect(cache.getGeometry(geometryId)).toBeUndefined());
  });

  describe('a stale release leaves the data of another owner', () => {
    it('of a row that never loaded', async () => {
      const loaded = addRow();
      const id = loaded.displaySetInstanceUID;
      await displaySetService.load(id);
      const imported = service.getSegmentation(id);
      // A row of another catalog under the same id, which never loaded.
      const other = {
        displaySetInstanceUID: id,
        instance: rtInstance(),
        instances: [rtInstance()],
        handler: 'rtStructureSet',
      } as unknown as AppTypes.DisplaySet;
      extendRTDisplaySet(other, { servicesManager, extensionManager });
      const otherCatalog = new DisplaySetService();
      otherCatalog.addDisplaySets(other);

      otherCatalog.deleteDisplaySet(id);
      otherCatalog.addDisplaySets(other);
      otherCatalog.onModeExit();

      expect(service.getSegmentation(id)).toBe(imported);
      expect(loaded.isLoaded).toBe(true);
      expect(other.isLoaded).toBe(false);
    });

    it('of an older row under the same id', async () => {
      const first = addRow();
      const id = first.displaySetInstanceUID;
      await displaySetService.load(id);
      const second = addRow();
      await displaySetService.load(id);
      const current = service.getSegmentation(id);
      const geometryIds = geometryIdsOf(id);

      first.release();
      // A spread of the current row is another object: not the owner either.
      ({ ...second }).release();

      expect(service.getSegmentation(id)).toBe(current);
      expect(second.isLoaded).toBe(true);
      geometryIds.forEach(geometryId => expect(cache.getGeometry(geometryId)).toBeDefined());
    });

    it('after the segmentation service exited first', async () => {
      const row = addRow();
      const id = row.displaySetInstanceUID;
      await displaySetService.load(id);
      const geometryIds = geometryIdsOf(id);
      const drawn = await service.createContourForDisplaySet(catalog[1], { label: 'Mine' });

      // At mode exit the services exit in reverse order: segmentation first.
      service.destroy();
      displaySetService.onModeExit();

      expect(service.getSegmentation(id)).toBeUndefined();
      expect(service.getImport(id)).toBeUndefined();
      expect(collections.get(id)).toBeUndefined();
      geometryIds.forEach(geometryId => expect(cache.getGeometry(geometryId)).toBeUndefined());
      expect(service.getSegmentation(drawn)).toBeDefined();
    });

    it('after the user closed the structure set', async () => {
      const row = addRow();
      const id = row.displaySetInstanceUID;
      await displaySetService.load(id);
      expect(service.remove(id)).toBe(true);
      const drawn = await service.createContourForDisplaySet(catalog[1], {
        segmentationId: id,
        label: 'Drawn under the same id',
      });

      displaySetService.deleteDisplaySet(id);

      expect(service.getSegmentation(drawn)).toBeDefined();
      expect(service.getSegmentation(drawn).label).toBe('Drawn under the same id');
    });
  });

  /** Nothing of an RTSTRUCT under the id: no segmentation, import or contours. */
  function expectNothingLoaded(id: string) {
    expect(service.getSegmentation(id)).toBeUndefined();
    expect(service.getImport(id)).toBeUndefined();
    expect(cache.getGeometry(`${id}:GTV:segmentIndex-1`)).toBeUndefined();
    expect(cache.getGeometry(`${id}:Cord:segmentIndex-2`)).toBeUndefined();
  }

  describe('a direct load, which has no signal from the catalog', () => {
    it.each<[string, (id: string) => void]>([
      ['is removed', id => displaySetService.deleteDisplaySet(id)],
      [
        'leaves with the session',
        () => {
          // The next session shows the same images.
          displaySetService.onModeExit();
          displaySetService.addDisplaySets(...catalog);
        },
      ],
    ])(
      'stops when its row %s while the contours are read, and the row loads when it is back',
      async (_, leave) => {
        const row = addRow();
        const id = row.displaySetInstanceUID;
        const rows = [...displaySetService.getActiveDisplaySets()];
        const onProgress = jest.fn();

        const load = row.load({ onProgress });
        leave(id);

        await expect(load).rejects.toMatchObject({ name: 'AbortError' });
        expect(onProgress).not.toHaveBeenCalled();
        expectNothingLoaded(id);
        expect(row.isLoaded).toBe(false);
        displaySetService.addDisplaySets(...rows);
        await displaySetService.load(id);
        expect(row.isLoaded).toBe(true);
      }
    );

    it('adds nothing when another row takes the id, which then loads its own contours', async () => {
      const first = addRow();
      const id = first.displaySetInstanceUID;
      const added = jest.fn();
      service.subscribe(service.EVENTS.SEGMENTATION_ADDED, added);
      let second: AppTypes.DisplaySet | undefined;

      // The first progress report comes once the contours are read, before
      // they would be added.
      const load = first.load({
        onProgress: ({ fraction }) => fraction !== 1 && (second ??= addRow(revisedInstance())),
      });

      await expect(load).rejects.toMatchObject({ name: 'AbortError' });
      expect(added).not.toHaveBeenCalled();
      expectNothingLoaded(id);
      await displaySetService.load(id);
      expect(second.isLoaded).toBe(true);
      expect(first.isLoaded).toBe(false);
      expect(service.getSegmentation(id).segments[1].color).toEqual([255, 255, 0]);
    });

    it('adds nothing when a listener of the addition removes its row', async () => {
      const row = addRow();
      const id = row.displaySetInstanceUID;
      // Removing the row during the notification must release the new import immediately.
      const { unsubscribe } = service.subscribe(service.EVENTS.SEGMENTATION_ADDED, () =>
        displaySetService.deleteDisplaySet(id)
      );

      await expect(row.load({})).rejects.toMatchObject({ name: 'AbortError' });
      unsubscribe();

      expectNothingLoaded(id);
    });

    it('of a row that left the catalog is refused before it fetches anything', async () => {
      const instance = rtInstance();
      Object.assign(instance.ROIContourSequence[1].ContourSequence, {
        ContourData: { BulkDataURI: '/contour' },
      });
      const row = addRow(instance);
      const id = row.displaySetInstanceUID;
      displaySetService.deleteDisplaySet(id);
      dataSource.retrieve.bulkDataURI.mockClear();

      await expect(row.load({})).rejects.toMatchObject({ name: 'AbortError' });

      expect(dataSource.retrieve.bulkDataURI).not.toHaveBeenCalled();
      expectNothingLoaded(id);
    });

    it('loads the row that its handler extended only: a spread copy or a detached load cannot load into the row that holds the id', async () => {
      const first = addRow();
      const id = first.displaySetInstanceUID;
      const { load } = first;
      // A spread takes the id. Its fields are values read from `first`, and
      // its functions are those of `first`: it is not a display set of its own.
      const copy = { ...first } as AppTypes.DisplaySet;
      displaySetService.addDisplaySets(copy);

      await expect(copy.load({})).rejects.toMatchObject({ name: 'AbortError' });
      await expect(load({})).rejects.toMatchObject({ name: 'AbortError' });
      expectNothingLoaded(id);

      // A row that the handler extended takes the id and loads its own contours.
      const second = addRow(revisedInstance());
      await expect(load({})).rejects.toMatchObject({ name: 'AbortError' });
      await second.load({});
      expect(second.isLoaded).toBe(true);
      expect(service.getSegmentation(id).segments[1].color).toEqual([255, 255, 0]);
    });
  });
});
