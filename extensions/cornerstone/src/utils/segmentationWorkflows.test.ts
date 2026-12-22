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
};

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
  services = { viewportGridService: grid, segmentationService: service, displaySetService };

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

async function openSeg() {
  const segId = addSegDisplaySet();
  const result = await grid.open('axial', segId);
  expect(result.status).toBe('opened');
  return segId;
}

describe('a loaded SEG in the grid', () => {
  it('shows read-only in the panes of its source, and in no other', async () => {
    const segId = await openSeg();

    expect(service.getViewportIdsWithSegmentation(segId)).toEqual(['axial', 'sagittal']);
    expect(segmentation.get(segId).isReadOnly).toBe(true);
    // The opened pane is a review: it does not edit.
    expect(grid.getAssignment('axial').display.editing).toBe(false);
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

  it('discards a copy everywhere and restores a read-only review of the original', async () => {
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
      expect(display.collections?.[copyId]).toBeUndefined();
      expect(display.activeSegmentationId).toBeUndefined();
      expect(display.collections[segId]).toBe('view');
    }
    // The original stays loaded and read-only.
    expect(segmentation.get(segId).isReadOnly).toBe(true);
  });
});

describe('Remove from Viewport', () => {
  it('hides an import in one pane only, keeps its data, and shows it again', async () => {
    const segId = await openSeg();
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
    const segId = await openSeg();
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
