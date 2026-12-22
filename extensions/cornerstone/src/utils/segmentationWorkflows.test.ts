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
  persistActiveSegmentation,
  removeFromPane,
  showInPane,
} from './segmentationPanes';
import { loadFindings } from './loadFindings';
import { discardCopy, editCopy } from './segmentationWorkingCopies';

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
    const pane = this.grid.getAssignment(viewportId);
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
  displaySet.load = () => service.createSegmentationForSEGDisplaySet(displaySet);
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
    expect(grid.getAssignment('axial').display.editing).toBe(false);
  });

  it('shows read-only in the panes of its source when the open shares it', async () => {
    const segId = await openSeg({ share: 'compatible' });
    expect(service.getViewportIdsWithSegmentation(segId)).toEqual(['axial', 'sagittal']);
    expect(grid.getAssignment('sagittal').display.editing).toBeUndefined();
  });
});

describe('Load', () => {
  const load = (options: Parameters<typeof loadFindings>[2] = {}) =>
    loadFindings(services as never, jest.fn(), options);

  it('makes an editable copy the segmentation of every pane that it fits', async () => {
    const segId = await openSeg();
    await expect(load()).resolves.toEqual({ status: 'loaded', editable: true });

    const [copy] = service.getWorkingCopies();
    for (const viewportId of ['axial', 'sagittal']) {
      expect(grid.getAssignment(viewportId).display).toMatchObject({
        collections: { [copy.id]: 'edit' },
        activeSegmentationId: copy.id,
        editing: true,
      });
      expect(grid.getAssignment(viewportId).display.collections[segId]).not.toBe('view');
      expect(grid.getReview(viewportId)).toBeUndefined();
    }
    expect(service.getViewportIdsWithSegmentation(copy.id)).toEqual(['axial', 'sagittal']);
    // The stored object is as it was, and there is nothing left to close.
    expect(segmentation.get(segId).isReadOnly).toBe(true);
    expect(grid.closeReview('axial')).toBe(false);
  });

  it('keeps the stored segmentation, locked, where the mode turns editing off', async () => {
    customizations['panelSegmentation.disableEditing'] = true;
    const segId = await openSeg();
    await expect(load()).resolves.toEqual({ status: 'loaded', editable: false });

    expect(service.getWorkingCopies()).toEqual([]);
    expect(service.getViewportIdsWithSegmentation(segId)).toEqual(['axial', 'sagittal']);
    expect(segmentation.get(segId).isReadOnly).toBe(true);
    for (const viewportId of ['axial', 'sagittal']) {
      expect(grid.getReview(viewportId)).toBeUndefined();
      expect(grid.getAssignment(viewportId)).toEqual({
        viewportId,
        source: 'ct-1',
        display: { collections: { default: 'edit', [segId]: 'view' } },
      });
    }
    expect(grid.getAssignment('other').display).toBeUndefined();

    // Nothing is left to load, from the pane or from the panel.
    await expect(load()).resolves.toMatchObject({ status: 'rejected' });
    expect(grid.isReviewed('axial', segId)).toBe(false);
  });

  it.each(['ct-1', 'ct-2'])(
    'keeps the stored segmentation, locked, in a pane of %s that is view-only by itself',
    async source => {
      await grid.setAssignments([{ viewportId: 'axial', source, display: { editing: false } }]);
      const segId = await openSeg();
      await expect(load()).resolves.toEqual({ status: 'loaded', editable: false });
      expect(grid.getAssignment('axial')).toEqual({
        viewportId: 'axial',
        source: 'ct-1',
        display: { editing: false, collections: { default: 'edit', [segId]: 'view' } },
      });
      expect(service.getWorkingCopies()).toEqual([]);
      expect(segmentation.get(segId).isReadOnly).toBe(true);
      // Not through the edit command either.
      await expect(editCopy(services as never, { segmentationId: segId })).resolves.toMatchObject({
        status: 'rejected',
      });
      expect(service.getWorkingCopies()).toEqual([]);

      // The pane beside it can load and edit, and does not unlock this one.
      await grid.open('sagittal', segId);
      await expect(load({ viewportId: 'sagittal' })).resolves.toEqual({
        status: 'loaded',
        editable: true,
      });
      const [copy] = service.getWorkingCopies();
      expect(grid.getAssignment('sagittal').display).toMatchObject({
        editing: true,
        activeSegmentationId: copy.id,
      });
      expect(grid.getAssignment('axial').display.editing).toBe(false);
      expect(grid.getAssignment('axial').display.activeSegmentationId).toBeUndefined();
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
    expect(['axial', 'sagittal'].map(id => grid.getReview(id))).toEqual([segId, segId]);

    await expect(load({ viewportId: 'axial' })).resolves.toEqual({
      status: 'loaded',
      editable: true,
    });
    const [copy] = service.getWorkingCopies();
    expect(grid.getAssignment('axial').display).toMatchObject({
      editing: true,
      activeSegmentationId: copy.id,
    });
    // It shows the loaded findings in place of the stored ones.
    expect(grid.getReview('sagittal')).toBeUndefined();
    expect(grid.isLocked('sagittal')).toBe(true);
    expect(grid.getAssignment('sagittal')).toEqual({
      viewportId: 'sagittal',
      source: 'ct-1',
      display: {
        editing: false,
        collections: { default: 'edit', [segId]: 'hide', [copy.id]: 'edit' },
      },
    });
    expect(service.getActiveSegmentation('sagittal')).toBeNull();
  });

  it('leaves the edit target, the review and the removal of other panes alone', async () => {
    const mine = await service.createLabelmapForDisplaySet(displaySets.get('ct-1') as never, {
      segmentationId: 'mine',
    });
    persistActiveSegmentation(grid, 'sagittal', mine);
    service.setActiveSegmentation('sagittal', mine);
    const segId = await openSeg();
    await load();
    const [copy] = service.getWorkingCopies();
    expect(service.getActiveSegmentation('axial').segmentationId).toBe(copy.id);
    expect(service.getActiveSegmentation('sagittal').segmentationId).toBe(mine);
    expect(grid.getAssignment('sagittal').display).toMatchObject({
      activeSegmentationId: mine,
      collections: { [copy.id]: 'edit' },
    });

    // A second review of the stored object, beside the loaded one.
    await grid.open('sagittal', segId);
    const review = grid.getAssignment('sagittal');
    await grid.open('axial', segId);
    await expect(load()).resolves.toMatchObject({ status: 'loaded' });
    expect(service.getWorkingCopies()).toEqual([copy]);
    expect(grid.getAssignment('sagittal')).toEqual(review);
    expect(grid.getReview('sagittal')).toBe(segId);
  });

  it('keeps the review usable when the copy is refused or the pane closes first', async () => {
    const segId = await openSeg();
    const review = grid.getAssignment('axial');
    const create = jest
      .spyOn(service, 'createWorkingCopy')
      .mockRejectedValueOnce(new Error('refused'));
    await expect(load()).rejects.toThrow('refused');
    expect(grid.getAssignment('axial')).toEqual(review);
    expect(grid.getReview('axial')).toBe(segId);

    const loading = load();
    grid.closeReview('axial');
    await expect(loading).resolves.toEqual({ status: 'aborted' });
    expect(service.getWorkingCopies()).toEqual([]);
    expect(grid.getAssignment('axial')).toEqual({ viewportId: 'axial', source: 'ct-1' });
    create.mockRestore();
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
    const loadReport = () => loadFindings(services as never, editReport, { viewportId: 'axial' });
    await expect(loadReport()).resolves.toEqual({ status: 'loaded', editable: true });
    expect(editReport).toHaveBeenCalledWith({
      viewportId: 'axial',
      displaySetInstanceUID: 'report',
    });
    editReport.mockRejectedValueOnce(new Error('no findings'));
    await expect(loadReport()).rejects.toThrow('no findings');
    expect(grid.getReview('axial')).toBe('report');

    editReport.mockClear();
    report.canEdit.mockReturnValue(false);
    await expect(loadReport()).resolves.toEqual({ status: 'loaded', editable: false });
    expect(editReport).not.toHaveBeenCalled();
    expect(grid.getAssignment('sagittal').display.collections.report).toBe('view');
  });
});

describe('Edit a copy', () => {
  it('edits a copy across the same source without drawing the original twice', async () => {
    const segId = await openSeg();

    const result = await editCopy(services as never, { segmentationId: segId });

    expect(result.status).toBe('created');
    if (result.status !== 'created') {
      return;
    }
    const copyId = result.id;
    expect(result.viewportIds).toEqual(['axial', 'sagittal']);
    for (const viewportId of ['axial', 'sagittal']) {
      const { display } = grid.getAssignment(viewportId);
      expect(display.collections).toMatchObject({
        [copyId]: 'edit',
        default: 'edit',
      });
      expect(display.collections[segId]).not.toBe('view');
      expect(display.activeSegmentationId).toBe(copyId);
      expect(display.editing).toBe(true);
      expect(service.getActiveSegmentation(viewportId).segmentationId).toBe(copyId);
    }
    // A pane on another series is left alone.
    expect(grid.getAssignment('other').display?.collections?.[copyId]).toBeUndefined();

    // Panes made later on the same source show the copy too.
    expect(grid.getCollectionShares()).toContainEqual(
      expect.objectContaining({ collectionId: copyId, displaySetId: segId, access: 'edit' })
    );

    // The original is never unlocked.
    expect(segmentation.get(segId).isReadOnly).toBe(true);
    expect(segmentation.get(copyId).isReadOnly).toBe(false);
    expect(service.getWorkingCopy(copyId)).toMatchObject({
      dirty: false,
      provenance: { sourceId: segId, displaySetInstanceUID: segId },
    });
    expect(findEditableInPane(service, 'axial')).toBe(copyId);
  });

  it('edits every plane derived from one review and returns the copy to its originating pane', async () => {
    const original = await openSeg();
    await grid.open('sagittal', original);
    const layout = grid.captureLayout();
    const pane = layout.viewports.get('axial');
    const ids = ['review-axial', 'review-sagittal', 'review-coronal'];
    grid.setLayout({
      numRows: 1,
      numCols: 3,
      isHangingProtocolLayout: true,
      findOrCreateViewport: i => ({
        viewportOptions: { viewportId: ids[i] },
        displaySetInstanceUIDs: ['ct-1'],
      }),
      origins: new Map(ids.map(id => [id, { pane, keepAddedLayers: false }])),
    });
    for (const id of ids) {
      expect(grid.getAssignment(id).display.editing).toBe(false);
    }
    const result = await editCopy(services as never, {
      segmentationId: original,
      viewportId: ids[0],
    });
    if (result.status !== 'created') {
      throw new Error('no copy');
    }
    expect(result.viewportIds).toEqual(ids);
    for (const id of ids) {
      expect(grid.getAssignment(id).display).toMatchObject({
        editing: true,
        activeSegmentationId: result.id,
        collections: { [original]: 'hide', [result.id]: 'edit' },
      });
    }

    grid.restoreLayout(layout);
    expect(grid.getAssignment('axial').display).toMatchObject({
      editing: true,
      activeSegmentationId: result.id,
      collections: { [original]: 'hide', [result.id]: 'edit' },
    });
    expect(grid.getAssignment('sagittal').display).toEqual({
      editing: false,
      collections: { default: 'edit', [original]: 'view' },
    });
    await grid.open('axial', original);
    expect(grid.getAssignment('axial').display).toEqual(grid.getAssignment('sagittal').display);
  });

  it('keeps a second review pane on the original and drops the edit target on reopen', async () => {
    const segId = await openSeg();
    await grid.open('sagittal', segId);
    const result = await editCopy(services as never, { segmentationId: segId });
    if (result.status !== 'created') {
      throw new Error('no copy');
    }
    expect(result.viewportIds).toEqual(['axial']);
    expect(grid.getAssignment('sagittal').display).toEqual({
      collections: { default: 'edit', [segId]: 'view' },
      editing: false,
    });
    await grid.open('axial', segId);
    expect(grid.getAssignment('axial').display).toEqual(grid.getAssignment('sagittal').display);
    expect(service.getWorkingCopy(result.id)).toBeDefined();
  });

  it('resumes a copy only for the matching DICOM instance under a reused segmentation id', async () => {
    const id = await openSeg();
    const edit = () => editCopy(services as never, { segmentationId: id });
    const first = await edit();
    expect(first.status).toBe('created');
    if (first.status !== 'created') {
      throw new Error('no copy');
    }
    expect(await edit()).toMatchObject({ status: 'resumed', id: first.id });
    expect(service.remove(id)).toBe(true);
    addSegDisplaySet(id);
    displaySets.get(id).SOPInstanceUID = 'new-sop';
    await grid.open('axial', id);
    const second = await edit();
    expect(second.status).toBe('created');
    if (second.status !== 'created') {
      throw new Error('no second copy');
    }
    expect(second.id).not.toBe(first.id);
    expect(service.getWorkingCopy(second.id).provenance.SOPInstanceUID).toBe('new-sop');
    expect(service.getWorkingCopy(first.id).provenance.SOPInstanceUID).toBe(id + '-sop');
    expect(await edit()).toMatchObject({ status: 'resumed', id: second.id });
  });

  it('aborts when a new row replaces the requested display set before its references resolve', async () => {
    const id = await openSeg();
    const editing = editCopy(services as never, { displaySetInstanceUID: id });
    displaySets.set(id, { ...displaySets.get(id), SOPInstanceUID: 'new-sop' });
    expect(await editing).toEqual({ status: 'aborted' });
    expect(service.getWorkingCopies()).toHaveLength(0);
  });

  it('refuses an original that is not loaded', async () => {
    const result = await editCopy(services as never, { segmentationId: 'missing' });
    expect(result.status).toBe('rejected');
  });

  it('discards a copy everywhere, and the pane that opened the original reviews it again', async () => {
    const segId = await openSeg();
    const result = await editCopy(services as never, { segmentationId: segId });
    if (result.status !== 'created') {
      throw new Error('no copy');
    }
    const copyId = result.id;

    expect(discardCopy(services as never, copyId)).toBe(true);

    expect(service.getSegmentation(copyId)).toBeUndefined();
    expect(service.getWorkingCopy(copyId)).toBeUndefined();
    expect(grid.getCollectionShares().map(share => share.collectionId)).not.toContain(copyId);
    for (const viewportId of ['axial', 'sagittal']) {
      const { display } = grid.getAssignment(viewportId);
      expect(display?.collections?.[copyId]).toBeUndefined();
      expect(display?.activeSegmentationId).toBeUndefined();
    }
    expect(grid.getReview('axial')).toBe(segId);
    expect(grid.getAssignment('sagittal').display?.collections?.[segId]).toBeUndefined();
    // The original stays loaded and read-only.
    expect(segmentation.get(segId).isReadOnly).toBe(true);
  });
});

describe('Remove from Viewport', () => {
  it('hides an import in one pane only, keeps its data, and shows it again', async () => {
    const segId = await openSeg({ share: 'compatible' });
    service.setActiveSegmentation('axial', segId);

    expect(removeFromPane(services as never, 'axial', segId)).toBe(true);

    expect(grid.getAssignment('axial').display.collections[segId]).toBe('hide');
    // The pane reviewed this SEG: the review ends with it.
    expect(grid.getAssignment('axial').opened).toBeUndefined();
    expect(grid.getAssignment('axial').display.editing).toBeUndefined();
    expect(isRemovedFromPane(service, grid.getAssignment('axial'), segId)).toBe(true);
    expect(isRemovedFromPane(service, grid.getAssignment('sagittal'), segId)).toBe(false);
    expect(service.getViewportIdsWithSegmentation(segId)).toContain('sagittal');
    expect(service.getSegmentation(segId)).toBeDefined();
    expect(service.getActiveSegmentation('axial')).toBeNull();

    expect(showInPane(services as never, 'axial', segId)).toBe(true);
    expect(grid.getAssignment('axial').display.collections[segId]).toBe('view');
  });

  it('excludes a segmentation made from scratch from one pane, in its assignment, and shows it again', async () => {
    const scratchId = await service.createLabelmapForDisplaySet(displaySets.get('ct-1') as never, {
      segmentationId: 'scratch',
    });
    service.setActiveSegmentation('axial', scratchId);
    persistActiveSegmentation(grid, 'axial', scratchId);
    await flush();

    removeFromPane(services as never, 'axial', scratchId);

    const axial = grid.getAssignment('axial');
    expect(axial.display.scope).toEqual({ exclude: [{ segmentationId: scratchId }] });
    expect(axial.display.activeSegmentationId).toBeUndefined();
    expect(service.getViewportIdsWithSegmentation(scratchId)).toEqual(['sagittal']);
    // The default collection stays in the pane: other drawings are untouched.
    expect(axial.display.collections?.default).not.toBe('hide');

    showInPane(services as never, 'axial', scratchId);
    expect(grid.getAssignment('axial').display?.scope).toBeUndefined();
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
    expect(grid.getAssignment('axial').display.activeSegmentationId).toBe(second);
  });
});

describe('what panes keep', () => {
  it('keeps the edit target of a pane in its assignment', async () => {
    const id = await service.createLabelmapForDisplaySet(displaySets.get('ct-1') as never, {
      segmentationId: 'kept',
    });

    expect(persistActiveSegmentation(grid, 'sagittal', id)).toBe(true);
    expect(grid.getAssignment('sagittal').display.activeSegmentationId).toBe(id);
    expect(persistActiveSegmentation(grid, 'sagittal', id)).toBe(false);
    expect(grid.getAssignment('axial').display?.activeSegmentationId).toBeUndefined();
  });

  it('forgets a segmentation that is gone in every pane', async () => {
    const id = await service.createLabelmapForDisplaySet(displaySets.get('ct-1') as never, {
      segmentationId: 'gone',
    });
    persistActiveSegmentation(grid, 'axial', id);
    removeFromPane(services as never, 'sagittal', id);

    forgetInPanes(grid, { segmentationId: id });

    expect(grid.getAssignment('axial').display?.activeSegmentationId).toBeUndefined();
    expect(grid.getAssignment('sagittal').display?.scope).toBeUndefined();
  });
});

describe('returning to a review and its working copy', () => {
  it('resumes the original copy after reopening the SEG, even on a double click', async () => {
    const segId = await openSeg();
    const edit = () => editCopy(services as never, { segmentationId: segId });
    const results = await Promise.all([edit(), edit()]);
    const first = results[0];
    if (first.status !== 'created') {
      throw new Error('no copy');
    }
    expect(service.getWorkingCopies({ sourceId: segId })).toHaveLength(1);
    await grid.open('axial', segId);
    expect(grid.getAssignment('axial').display.collections[first.id]).toBeUndefined();
    const resume = await edit();
    expect(resume).toMatchObject({ status: 'resumed', id: first.id });
    expect(service.getWorkingCopies({ sourceId: segId })).toHaveLength(1);
    expect(grid.getAssignment('axial').display.activeSegmentationId).toBe(first.id);
    expect(grid.getAssignment('axial').display.collections[segId]).not.toBe('view');
    expect(grid.getAssignment('sagittal').display.collections[first.id]).toBe('edit');
  });

  describe('that was saved', () => {
    let original: string;
    let saved: string;
    let copyId: string;
    const load = () => loadFindings(services as never, jest.fn(), { viewportId: 'axial' });
    const drawnIn = (viewportId: string) =>
      Object.entries(grid.getAssignment(viewportId).display?.collections ?? {})
        .filter(([id, access]) => id !== 'default' && access !== 'hide')
        .map(([id]) => id);
    const identityOf = (id: string) => {
      const { dataSourceName, StudyInstanceUID, SeriesInstanceUID, SOPInstanceUID } =
        displaySets.get(id);
      return { dataSourceName, StudyInstanceUID, SeriesInstanceUID, SOPInstanceUID };
    };

    beforeEach(async () => {
      original = await openSeg();
      await load();
      [{ id: copyId }] = service.getWorkingCopies();
      saved = addSegDisplaySet('seg-saved');
      service.beginWorkingCopySave(copyId)(identityOf(saved) as never);
    });

    it('shows the saved revision or the copy, and resumes the copy for either version', async () => {
      const fromMenu = { add: true, source: 'ct-1', view: {} };
      for (const id of [saved, original]) {
        const editing = grid.getAssignment('axial').display;
        for (const options of [undefined, fromMenu]) {
          await grid.open('axial', id, options);
          expect(['axial', 'sagittal'].map(drawnIn)).toEqual([[id], [copyId]]);
          grid.closeReview('axial');
          expect(grid.getAssignment('axial').display).toEqual(editing);
        }
        await grid.open('axial', id);
        await expect(load()).resolves.toEqual({ status: 'loaded', editable: true });
        expect(service.getWorkingCopies().map(copy => copy.id)).toEqual([copyId]);
        expect(['axial', 'sagittal'].map(drawnIn)).toEqual([[copyId], [copyId]]);
        expect(grid.getAssignment('axial').display.activeSegmentationId).toBe(copyId);
      }
    });

    it.each(['another SEG under its id', 'the same instance in another archive'])(
      'keeps %s apart from the copy',
      async other => {
        let id = saved;
        if (other === 'another SEG under its id') {
          Object.assign(displaySets.get(id), { SOPInstanceUID: 'other-sop' });
        } else {
          id = addSegDisplaySet('seg-elsewhere');
          Object.assign(displaySets.get(id), identityOf(saved), { dataSourceName: 'archive-2' });
        }
        // Findings that are not the copy's own are compared with it in one pane.
        await grid.open('axial', id);
        expect(drawnIn('axial').sort()).toEqual([copyId, id].sort());
        await load();
        expect(service.getWorkingCopies().map(copy => copy.provenance.sourceId)).toEqual([
          original,
          id,
        ]);
      }
    );

    it('shows the copy again in place of the version that the pane reviews', async () => {
      removeFromPane(services as never, 'axial', copyId);
      await grid.open('axial', saved);
      expect(showInPane(services as never, 'axial', copyId)).toBe(true);
      expect(drawnIn('axial')).toEqual([copyId]);
      expect(grid.getReview('axial')).toBeUndefined();
      // An extension can invoke Add to Viewport directly, bypassing the menu.
      expect(showInPane(services as never, 'axial', saved)).toBe(false);
      expect(drawnIn('axial')).toEqual([copyId]);
    });
  });

  it('does not draw both versions when a different tool enables editing in a review', async () => {
    const segId = await openSeg();
    const copy = await editCopy(services as never, { segmentationId: segId });
    if (copy.status !== 'created') {
      throw new Error('no copy');
    }
    await grid.open('axial', segId);
    grid.setDisplays([
      { viewportId: 'axial', display: { ...grid.getAssignment('axial').display, editing: true } },
    ]);
    const { collections } = grid.getAssignment('axial').display;
    expect(collections[segId]).toBe('view');
    expect(collections[copy.id]).toBeUndefined();
  });

  it('restores ordinary editing when the source series replaces a review', async () => {
    await openSeg();
    await grid.open('axial', 'ct-1');
    const pane = grid.getAssignment('axial');
    expect(pane.opened).toBeUndefined();
    expect(pane.display?.editing).not.toBe(false);
  });

  it('restores shared originals in a hidden sibling and in layouts saved before discard', async () => {
    const segId = await openSeg({ share: 'compatible' });
    const copy = await editCopy(services as never, { segmentationId: segId });
    if (copy.status !== 'created') {
      throw new Error('no copy');
    }
    const previous = grid.getLayoutState();
    grid.toggleOneUp();
    expect(discardCopy(services as never, copy.id)).toBe(true);
    grid.toggleOneUp();
    for (const layout of [grid.getLayoutState(), previous]) {
      grid.restoreLayout(layout);
      for (const id of ['axial', 'sagittal']) {
        const { display } = grid.getAssignment(id);
        expect(display.collections[segId]).toBe('view');
        expect(display.collections[copy.id]).toBeUndefined();
        expect(display.activeSegmentationId).toBeUndefined();
      }
      expect(grid.getAssignment('axial').display.editing).toBe(false);
      expect(grid.getAssignment('sagittal').display.editing).not.toBe(false);
    }
  });
});
