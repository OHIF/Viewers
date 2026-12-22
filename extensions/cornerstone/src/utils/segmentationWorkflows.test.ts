/**
 * The pane workflows of segmentations against the real grid service, the real
 * segmentation service and the real Cornerstone 6 stores. No viewport mounts
 * in jsdom, so what a pane lists comes from a small model of what the
 * viewport service applies: the pane's collections and scope exclusions.
 */
import { imageLoader, metaData, type Types as csTypes } from '@cornerstonejs/core';
import { annotation, segmentation } from '@cornerstonejs/tools';

import ViewportGridService from '../../../../platform/core/src/services/ViewportGridService/ViewportGridService';
import SegmentationService from '../services/SegmentationService/SegmentationService';
import {
  findEditableInPane,
  forgetInPanes,
  isRemovedFromPane,
  removeFromPane,
  showInPane,
} from './segmentationPanes';
import { loadOpened } from './loadOpened';

const FRAME_OF_REFERENCE = 'FOR-1';
const refs = ['ref:0', 'ref:1', 'ref:2'];

function planeProvider(type: string, imageId: string) {
  if (typeof imageId !== 'string' || !imageId.startsWith('ref:')) {
    return undefined;
  }
  const index = Number(imageId.split(':')[1]);
  switch (type) {
    case 'imagePlaneModule':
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
        sliceThickness: 1,
        frameOfReferenceUID: FRAME_OF_REFERENCE,
      };
    case 'imagePixelModule':
      return {
        bitsAllocated: 16,
        bitsStored: 16,
        highBit: 15,
        samplesPerPixel: 1,
        pixelRepresentation: 0,
        photometricInterpretation: 'MONOCHROME2',
      };
    case 'instance':
      return { SOPInstanceUID: `sop-${index}` };
    default:
      return undefined;
  }
}

const HANDLERS = {
  image: { handlerNames: ['image'] },
  seg: { handlerNames: ['segmentation'] },
};

type Pane = AppTypes.ViewportGrid.PaneAssignment;

/** What the viewport service makes Cornerstone list in a pane. */
class PaneModelSegmentationService extends SegmentationService {
  grid: ViewportGridService;
  private readonly active = new Map<string, string | undefined>();
  private readonly excluded = new Map<string, Set<string>>();

  private paneExcludes(viewportId: string, pane: Pane) {
    const persisted = (
      (pane.display?.scope as { exclude?: { segmentationId: string }[] })?.exclude ?? []
    ).map(target => target.segmentationId);
    return new Set([...persisted, ...(this.excluded.get(viewportId) ?? [])]);
  }

  private listed(viewportId: string) {
    const pane = this.grid.get(viewportId);
    if (!pane) {
      return [];
    }
    const collections = pane.display?.collections ?? { default: 'edit' };
    const excluded = this.paneExcludes(viewportId, pane);
    return this.getSegmentations()
      .filter(item => {
        const access = collections[item.collectionId ?? 'default'];
        const onSource = !item.source?.displaySetId || item.source.displaySetId === pane.source;
        return !!access && onSource && !excluded.has(item.segmentationId);
      })
      .map(item => ({ item, access: collections[item.collectionId ?? 'default'] }));
  }

  getSegmentationRepresentations(viewportId: string) {
    return this.listed(viewportId).map(({ item, access }) => ({
      id: `${item.segmentationId}-${viewportId}`,
      viewportId,
      segmentationId: item.segmentationId,
      type: 'Labelmap',
      label: item.label,
      active: this.active.get(viewportId) === item.segmentationId,
      eye: access !== 'hide',
      visible: access !== 'hide',
      mode: access === 'edit' ? 'edit' : 'view',
      readOnly: !!segmentation.get(item.segmentationId)?.isReadOnly,
      locked: false,
      segments: {},
    })) as never;
  }

  getViewportIdsWithSegmentation = (segmentationId: string) =>
    (Array.from(this.grid.getState().viewports.keys()) as string[]).filter(viewportId =>
      this.listed(viewportId).some(({ item }) => item.segmentationId === segmentationId)
    );

  getActiveSegmentation(viewportId: string) {
    const id = this.active.get(viewportId);
    return (id && this.getSegmentation(id)) || null;
  }

  setActiveSegmentation(viewportId: string, segmentationId: string | undefined) {
    this.active.set(viewportId, segmentationId);
    this.grid.update(viewportId, { display: { activeSegmentationId: segmentationId } });
    return true;
  }

  removeRepresentationsFromViewport(viewportId: string, { segmentationId }) {
    const set = this.excluded.get(viewportId) ?? new Set<string>();
    set.add(segmentationId);
    this.excluded.set(viewportId, set);
  }

  async addSegmentationRepresentation(viewportId: string, { segmentationId }) {
    this.excluded.get(viewportId)?.delete(segmentationId);
  }
}

function labelGroup(values: number[][]): csTypes.IImage[] {
  const frames = imageLoader.createAndCacheDerivedLabelmapImages(refs);
  frames.forEach((frame, index) => {
    (frame.voxelManager.getWritableScalarData() as Uint8Array).set(values[index] ?? []);
  });
  return frames;
}

let service: PaneModelSegmentationService;
let grid: ViewportGridService;
let displaySets: Map<string, Record<string, unknown>>;
let services: {
  viewportGridService: ViewportGridService;
  segmentationService: PaneModelSegmentationService;
  displaySetService: unknown;
  customizationService: unknown;
};
let customizations: Record<string, unknown>;

beforeAll(() => {
  metaData.addProvider(planeProvider, 10000);
});

beforeEach(async () => {
  displaySets = new Map<string, Record<string, unknown>>([
    [
      'ct-1',
      {
        displaySetInstanceUID: 'ct-1',
        Modality: 'CT',
        SOPClassHandlerId: 'image',
        FrameOfReferenceUID: FRAME_OF_REFERENCE,
        isReconstructable: true,
        imageIds: refs,
        SeriesNumber: 1,
      },
    ],
    [
      'ct-2',
      {
        displaySetInstanceUID: 'ct-2',
        Modality: 'CT',
        SOPClassHandlerId: 'image',
        FrameOfReferenceUID: 'FOR-2',
        isReconstructable: true,
      },
    ],
  ]);
  const displaySetService = {
    extensionManager: { getModuleEntry: (id: string) => HANDLERS[id] },
    getDisplaySetByUID: (id: string) => displaySets.get(id),
    getDisplaySetsForSeries: () => [],
    resolveReferences: async (id: string) => {
      const reference = displaySets.get(id)?.referencedDisplaySetInstanceUID as string;
      return reference ? [reference] : [];
    },
    // The catalog loads a display set once, through its loader.
    load: async (id: string) => {
      const displaySet = displaySets.get(id);
      if (displaySet && !displaySet.isLoaded && typeof displaySet.load === 'function') {
        await (displaySet.load as () => Promise<unknown>)();
      }
    },
  };
  const servicesManager = {
    services: {
      displaySetService,
      hangingProtocolService: {
        getViewportsRequireUpdate: (viewportId: string, displaySetInstanceUID: string) => [
          { viewportId, displaySetInstanceUIDs: [displaySetInstanceUID] },
        ],
      },
      customizationService: { getCustomization: () => undefined },
      cornerstoneViewportService: { getCornerstoneViewport: () => undefined },
    },
  } as unknown as AppTypes.ServicesManager;
  grid = new ViewportGridService({ servicesManager });
  service = new PaneModelSegmentationService({ servicesManager });
  service.grid = grid;
  service.onModeEnter();
  customizations = {};
  services = {
    viewportGridService: grid,
    segmentationService: service,
    displaySetService,
    customizationService: { getCustomization: (id: string) => customizations[id] },
  };

  // An MPR on ct-1 and a pane on another series.
  await grid.setLayout({
    numRows: 1,
    numCols: 3,
    isHangingProtocolLayout: true,
    findOrCreateViewport: (position: number) => ({
      viewportOptions: { viewportId: ['axial', 'sagittal', 'other'][position] },
      displaySetInstanceUIDs: [position === 2 ? 'ct-2' : 'ct-1'],
    }),
  });
  grid.setActiveViewportId('axial');
});

afterEach(() => {
  service.removeAllSegmentations();
  service.destroy();
  annotation.state.removeAllAnnotations();
});

const flush = () => new Promise(resolve => setTimeout(resolve, 0));

/** A SEG that loads into the service as a read-only import when the grid loads it. */
function addSegDisplaySet(id = 'seg-ds') {
  const displaySet: Record<string, unknown> = {
    displaySetInstanceUID: id,
    Modality: 'SEG',
    SOPClassHandlerId: 'seg',
    referencedDisplaySetInstanceUID: 'ct-1',
    FrameOfReferenceUID: FRAME_OF_REFERENCE,
    SeriesDescription: 'Organs',
    SeriesNumber: 2,
    dataSourceName: 'archive',
    SOPInstanceUID: `${id}-sop`,
    SeriesInstanceUID: `${id}-series`,
    StudyInstanceUID: 'study-1',
    get isLoaded() {
      return !!service.getImport(id);
    },
    labelMapImages: [
      labelGroup([
        [1, 0, 2],
        [0, 2],
      ]),
    ],
    segMetadata: {
      data: [
        null,
        { SegmentNumber: 1, SegmentLabel: 'Liver', rgba: [200, 0, 0, 255] },
        { SegmentNumber: 2, SegmentLabel: 'Kidney', rgba: [0, 200, 0, 255] },
      ],
    },
  };
  displaySet.load = jest.fn(() => service.createSegmentationForSEGDisplaySet(displaySet));
  displaySets.set(id, displaySet);
  return id;
}

async function openSeg(options: AppTypes.ViewportGrid.OpenOptions = {}) {
  const segId = addSegDisplaySet();
  const result = await grid.open('axial', segId, options);
  expect(result.status).toBe('opened');
  return segId;
}

describe('a SEG opened in the grid', () => {
  it('shows read-only in the pane that opened it, and in no other', async () => {
    const segId = await openSeg();

    expect(service.getViewportIdsWithSegmentation(segId)).toEqual(['axial']);
    expect(segmentation.get(segId).isReadOnly).toBe(true);
    // The opened pane is a review: it does not edit.
    expect(grid.get('axial').display.editing).toBe(false);
  });

  it('shows read-only in the panes of its source when the open shares it', async () => {
    const segId = await openSeg({ share: 'compatible' });
    expect(service.getViewportIdsWithSegmentation(segId)).toEqual(['axial', 'sagittal']);
    expect(grid.get('sagittal').display.editing).toBeUndefined();
  });
});

describe('Load', () => {
  const load = (options: Parameters<typeof loadOpened>[2] = {}) =>
    loadOpened(services as never, jest.fn(), options);

  it('unlocks the very same native record and shares it only with compatible viewports', async () => {
    const id = await openSeg();
    const before = service.getSegmentation(id);
    const frameIds = before.representationData.Labelmap.imageIds;
    await expect(load()).resolves.toEqual({ status: 'loaded', editable: true });
    expect(service.getSegmentation(id).representationData.Labelmap.imageIds).toEqual(frameIds);
    expect(service.getSegmentations().map(row => row.segmentationId)).toEqual([id]);
    expect(segmentation.get(id).isReadOnly).toBe(false);
    expect(grid.get('axial').display.activeSegmentationId).toBe(id);
    for (const viewportId of ['axial', 'sagittal']) {
      const current = grid.get(viewportId);
      expect(current.display.collections[id]).toBe('edit');
      expect(current.display.editing).not.toBe(false);
      expect(current.opened).toBeUndefined();
      expect(findEditableInPane(service, viewportId)).toBe(id);
    }
    expect(service.getViewportIdsWithSegmentation(id)).toEqual(['axial', 'sagittal']);
    expect(grid.close('axial')).toBe(false);
  });

  it('reopens an edited row without fetching it again, including simultaneous opens', async () => {
    const id = await openSeg();
    await load();
    segmentation.updateSegmentations([{ segmentationId: id, payload: { label: 'Edited' } }]);
    const opens = await Promise.all(
      ['axial', 'sagittal'].map(viewportId => grid.open(viewportId, id))
    );
    expect(opens.map(result => result.status)).toEqual(['opened', 'opened']);
    expect(displaySets.get(id).load).toHaveBeenCalledTimes(1);
    expect(service.getSegmentation(id).label).toBe('Edited');
    expect(segmentation.get(id).isReadOnly).toBe(false);
    expect(grid.get('sagittal').opened).toBeUndefined();
    expect(grid.get('axial').opened).toBeUndefined();
    expect(grid.get('sagittal').display.collections[id]).toBe('edit');
  });

  it('keeps the stored segmentation, locked, where the mode turns editing off', async () => {
    customizations['panelSegmentation.disableEditing'] = true;
    const segId = await openSeg();
    await expect(load()).resolves.toEqual({ status: 'loaded', editable: false });

    expect(service.getViewportIdsWithSegmentation(segId)).toEqual(['axial', 'sagittal']);
    expect(segmentation.get(segId).isReadOnly).toBe(true);
    for (const viewportId of ['axial', 'sagittal']) {
      expect(grid.get(viewportId)?.opened).toBeUndefined();
      expect(grid.get(viewportId)).toEqual({
        viewportId,
        source: 'ct-1',
        display: { collections: { default: 'edit', [segId]: 'view' } },
      });
    }
    expect(grid.get('other').display).toBeUndefined();

    // Nothing is left to load, from the pane or from the panel.
    await expect(load()).resolves.toMatchObject({ status: 'rejected' });
    expect(grid.isReviewed('axial', segId)).toBe(false);
  });

  it.each(['ct-1', 'ct-2'])(
    'keeps the stored segmentation, locked, in a pane of %s that is view-only by itself',
    async source => {
      await grid.open('axial', source);
      grid.update('axial', { display: { editing: false } });
      const segId = await openSeg();
      await expect(load()).resolves.toEqual({ status: 'loaded', editable: false });
      expect(grid.get('axial')).toEqual({
        viewportId: 'axial',
        source: 'ct-1',
        display: { editing: false, collections: { default: 'edit', [segId]: 'view' } },
      });
      expect(segmentation.get(segId).isReadOnly).toBe(true);
      // A second request from this locked viewport still cannot unlock the record.
      await load({ viewportId: 'axial', segmentationId: segId });
      expect(segmentation.get(segId).isReadOnly).toBe(true);

      // A different viewport can unlock the same object, leaving this one view-only.
      await grid.open('sagittal', segId);
      await expect(load({ viewportId: 'sagittal', segmentationId: segId })).resolves.toEqual({
        status: 'loaded',
        editable: true,
      });
      expect(segmentation.get(segId).isReadOnly).toBe(false);
      expect(grid.get('sagittal').display.activeSegmentationId).toBe(segId);
      expect(grid.get('axial').display.editing).toBe(false);
      expect(grid.get('axial').display.activeSegmentationId).toBeUndefined();
    }
  );

  it('gives no edit to a plane of the review that its protocol makes view-only', async () => {
    const segId = await openSeg();
    const origin = { pane: grid.captureLayout().viewports.get('axial'), keepAddedLayers: false };
    await grid.setLayout({
      numRows: 1,
      numCols: 2,
      isHangingProtocolLayout: true,
      findOrCreateViewport: (position: number) => ({
        viewportOptions: [
          { viewportId: 'axial' },
          { viewportId: 'sagittal', display: { editing: false } },
        ][position],
        displaySetInstanceUIDs: ['ct-1'],
      }),
      origins: new Map([
        ['axial', origin],
        ['sagittal', origin],
      ]),
    });
    expect(['axial', 'sagittal'].map(id => grid.get(id)?.opened)).toEqual([segId, segId]);

    await expect(load({ viewportId: 'axial' })).resolves.toEqual({
      status: 'loaded',
      editable: true,
    });
    expect(grid.get('axial').display).toMatchObject({
      editing: true,
      activeSegmentationId: segId,
    });
    const sibling = grid.get('sagittal');
    expect(sibling.opened).toBeUndefined();
    expect(grid.isLocked('sagittal')).toBe(true);
    expect(sibling.display.collections[segId]).toBe('view');
    expect(sibling.display.activeSegmentationId).toBeUndefined();
    expect(service.getActiveSegmentation('sagittal')).toBeNull();
  });

  it('leaves the edit target, the review and the removal of other panes alone', async () => {
    const mine = await service.createLabelmapForDisplaySet(displaySets.get('ct-1') as never, {
      segmentationId: 'mine',
    });
    service.setActiveSegmentation('sagittal', mine);
    const segId = await openSeg();
    await load();
    expect(grid.get('axial').display.activeSegmentationId).toBe(segId);
    expect(service.getActiveSegmentation('sagittal').segmentationId).toBe(mine);
    expect(grid.get('sagittal').display).toMatchObject({
      activeSegmentationId: mine,
      collections: { [segId]: 'edit' },
    });

    // Reopening elsewhere must not change the editing target of the other viewport.
    await grid.open('axial', segId);
    expect(grid.get('sagittal').display.activeSegmentationId).toBe(mine);
    expect(grid.get('sagittal').opened).toBeUndefined();
  });

  it('leaves the record open on refusal and rejects a stale Load after Close', async () => {
    const segId = await openSeg();
    const unlock = jest.spyOn(service, 'unlockSegmentation').mockReturnValueOnce(false);
    await expect(load()).resolves.toMatchObject({ status: 'rejected' });
    expect(grid.get('axial').opened).toBe(segId);
    expect(segmentation.get(segId).isReadOnly).toBe(true);
    grid.close('axial');
    await expect(load({ segmentationId: segId })).resolves.toMatchObject({ status: 'rejected' });
    expect(unlock).toHaveBeenCalledTimes(1);
    expect(segmentation.get(segId).isReadOnly).toBe(true);
  });

  it('loads a report through its own command, and keeps one that nobody can edit', async () => {
    const report = {
      displaySetInstanceUID: 'report',
      Modality: 'SR',
      isImagingMeasurementReport: true,
      isLoaded: true,
      load: async () => undefined,
      referencedDisplaySetInstanceUID: 'ct-1',
      canEdit: jest.fn(() => true),
    };
    displaySets.set('report', report);
    await grid.open('axial', 'report');
    const editReport = jest.fn();
    const loadReport = () => loadOpened(services as never, editReport, { viewportId: 'axial' });
    await expect(loadReport()).resolves.toEqual({ status: 'loaded', editable: true });
    expect(editReport).toHaveBeenCalledWith({
      viewportId: 'axial',
      displaySetInstanceUID: 'report',
    });
    editReport.mockRejectedValueOnce(new Error('no findings'));
    await expect(loadReport()).rejects.toThrow('no findings');
    expect(grid.get('axial')?.opened).toBe('report');

    editReport.mockClear();
    report.canEdit.mockReturnValue(false);
    await expect(loadReport()).resolves.toEqual({ status: 'loaded', editable: false });
    expect(editReport).not.toHaveBeenCalled();
    expect(grid.get('sagittal').display.collections.report).toBe('view');
  });
});

describe('Opening a loaded segmentation', () => {
  it('keeps a single editable record after a layout change and return', async () => {
    const segId = await openSeg();
    const previous = grid.captureLayout();
    grid.toggleOneUp();
    await loadOpened(services as never, jest.fn(), { viewportId: 'axial' });
    grid.toggleOneUp();
    for (const layout of [grid.captureLayout(), previous]) {
      grid.restoreLayout(layout);
      for (const id of ['axial', 'sagittal']) {
        expect(grid.get(id).display.collections[segId]).toBe('edit');
        expect(grid.get(id).opened).toBeUndefined();
      }
      expect(grid.get('axial').display.activeSegmentationId).toBe(segId);
    }
    expect(displaySets.get(segId).load).toHaveBeenCalledTimes(1);
  });

  it('keeps an explicit hide on a sibling while loading and restores editing when shown', async () => {
    const segId = await openSeg({ share: 'compatible' });
    removeFromPane(services as never, 'sagittal', segId);
    await loadOpened(services as never, jest.fn());
    expect(grid.get('sagittal').display.collections[segId]).toBe('hide');
    expect(showInPane(services as never, 'sagittal', segId)).toBe(true);
    expect(grid.get('sagittal').display.collections[segId]).toBe('edit');
    expect(displaySets.get(segId).load).toHaveBeenCalledTimes(1);
  });

  it('restores ordinary editing when the source series replaces a review', async () => {
    await openSeg();
    await grid.open('axial', 'ct-1');
    const pane = grid.get('axial');
    expect(pane.opened).toBeUndefined();
    expect(pane.display?.editing).not.toBe(false);
  });
});

describe('Remove from Viewport', () => {
  it('hides an import in one pane only, keeps its data, and shows it again', async () => {
    const segId = await openSeg({ share: 'compatible' });
    service.setActiveSegmentation('axial', segId);

    expect(removeFromPane(services as never, 'axial', segId)).toBe(true);

    expect(grid.get('axial').display.collections[segId]).toBe('hide');
    // The pane reviewed this SEG: the review ends with it.
    expect(grid.get('axial').opened).toBeUndefined();
    expect(grid.get('axial').display.editing).toBeUndefined();
    expect(isRemovedFromPane(service, grid.get('axial'), segId)).toBe(true);
    expect(isRemovedFromPane(service, grid.get('sagittal'), segId)).toBe(false);
    expect(service.getViewportIdsWithSegmentation(segId)).toContain('sagittal');
    expect(service.getSegmentation(segId)).toBeDefined();
    expect(service.getActiveSegmentation('axial')).toBeNull();

    expect(showInPane(services as never, 'axial', segId)).toBe(true);
    expect(grid.get('axial').display.collections[segId]).toBe('view');
  });

  it('excludes a segmentation made from scratch from one pane, in its assignment, and shows it again', async () => {
    const scratchId = await service.createLabelmapForDisplaySet(displaySets.get('ct-1') as never, {
      segmentationId: 'scratch',
    });
    service.setActiveSegmentation('axial', scratchId);
    await flush();

    removeFromPane(services as never, 'axial', scratchId);

    const axial = grid.get('axial');
    expect(axial.display.scope).toEqual({ exclude: [{ segmentationId: scratchId }] });
    expect(axial.display.activeSegmentationId).toBeUndefined();
    expect(service.getViewportIdsWithSegmentation(scratchId)).toEqual(['sagittal']);
    // The default collection stays in the pane: other drawings are untouched.
    expect(axial.display.collections?.default).not.toBe('hide');

    showInPane(services as never, 'axial', scratchId);
    expect(grid.get('axial').display?.scope).toBeUndefined();
    expect(service.getViewportIdsWithSegmentation(scratchId)).toEqual(['axial', 'sagittal']);
  });

  it('hands the edit target to another editable segmentation of the pane', async () => {
    const first = await service.createLabelmapForDisplaySet(displaySets.get('ct-1') as never, {
      segmentationId: 'first',
    });
    const second = await service.createLabelmapForDisplaySet(displaySets.get('ct-1') as never, {
      segmentationId: 'second',
    });
    service.setActiveSegmentation('axial', first);

    removeFromPane(services as never, 'axial', first);

    expect(service.getActiveSegmentation('axial').segmentationId).toBe(second);
    expect(grid.get('axial').display.activeSegmentationId).toBe(second);
  });
});

describe('what panes keep', () => {
  it('forgets a segmentation that is gone in every pane', async () => {
    const id = await service.createLabelmapForDisplaySet(displaySets.get('ct-1') as never, {
      segmentationId: 'gone',
    });
    removeFromPane(services as never, 'sagittal', id);

    service.setActiveSegmentation('axial', id);
    forgetInPanes(grid, id);

    expect(grid.get('axial').display?.activeSegmentationId).toBeUndefined();
    expect(grid.get('sagittal').display?.scope).toBeUndefined();
  });
});
