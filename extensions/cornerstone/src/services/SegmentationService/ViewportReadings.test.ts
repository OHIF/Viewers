import { display, segmentation } from '@cornerstonejs/tools';
import type { Types } from '@cornerstonejs/core';
import { ViewportReadings, paneCollections } from './ViewportReadings';

const data = (id: string, Modality: string, options: object = {}) =>
  ({
    displaySetInstanceUID: id,
    Modality,
    FrameOfReferenceUID: 'frame',
    isReconstructable: true,
    ...options,
  }) as AppTypes.DisplaySet;
const ct = data('ct', 'CT');
const pt = data('pt', 'PT');
const stack = data('stack', 'CT', { isReconstructable: false });
const alt = data('other', 'CT', { FrameOfReferenceUID: 'other' });
const seg = data('A', 'SEG', { isOverlayDisplaySet: true, referencedDisplaySetInstanceUID: 'ct' });
const rt = data('B', 'RTSTRUCT', {
  isOverlayDisplaySet: true,
  referencedDisplaySetInstanceUID: 'pt',
});
const sr = data('sr', 'SR', {
  instance: { SOPInstanceUID: 'revision-2' },
  referencedDisplaySetInstanceUID: 'ct',
});
const own = data('drawn', 'SEG', { isOverlayDisplaySet: true, madeInClient: true });
const registry = new Map(
  [ct, pt, stack, alt, seg, rt, sr, own].map(ds => [ds.displaySetInstanceUID, ds])
);
const customization = jest.fn();
const services = {
  displaySetService: { getDisplaySetByUID: (id: string) => registry.get(id) },
  customizationService: { getCustomization: customization },
} as unknown as AppTypes.Services;
const page = { default: 'edit', A: 'edit', B: 'view' } as const;
let readings: ViewportReadings;

beforeEach(() => {
  customization.mockReset();
  readings = new ViewportReadings({ services } as AppTypes.ServicesManager);
});
afterEach(() => {
  readings.clear();
  segmentation.removeAllSegmentations();
});

describe('the pane policy', () => {
  const collections = (displaySets: AppTypes.DisplaySet[], viewportType = 'stack') =>
    paneCollections({ displaySets, viewportType }, page, services) ?? page;

  it('shows a SEG or RTSTRUCT alone even when another pane is editing it', () => {
    expect(collections([seg])).toEqual({ A: 'view' });
    expect(collections([rt])).toEqual({ B: 'view' });
  });
  it('keeps all accepted reads read-only in a report pane and adds that revision only', () => {
    expect(collections([sr])).toEqual({
      default: 'view',
      A: 'view',
      B: 'view',
      'revision-2': 'view',
    });
  });
  it('keeps the original cross-series and frame checks', () => {
    expect(collections([ct])).toEqual(page);
    expect(collections([pt])).toEqual(page);
    expect(collections([alt])).toEqual({ default: 'edit' });
    expect(collections([stack])).toEqual({ default: 'edit' });
    const single = data('single', 'SEG', {
      isReconstructable: false,
      referencedDisplaySetInstanceUID: 'stack',
    });
    registry.set('single', single);
    const map = { default: 'edit', single: 'edit' } as const;
    expect(paneCollections({ displaySets: [stack] }, map, services) ?? map).toEqual(map);
    expect(paneCollections({ displaySets: [ct] }, map, services)).toEqual({ default: 'edit' });
  });
  it('allows explicit additions to a pane type excluded by the site', () => {
    customization.mockReturnValue(['volume']);
    expect(collections([ct], 'orthographic')).toEqual(page);
    expect(collections([ct], 'volume3d')).toEqual({ default: 'edit' });
    expect(collections([ct, seg], 'volume3d')).toEqual({ default: 'edit', A: 'edit' });
  });
  it('shares only explicit menu overlays with linked, compatible panes without remounting them', () => {
    function open(id: string, ds: AppTypes.DisplaySet, group?: string, independent = false) {
      const viewport = pane(id);
      readings.mount(viewport, {
        displaySets: [ds],
        overlayGroupId: group,
        display: independent ? { collections: { team: 'edit' } } : undefined,
      });
      return display.forViewport(viewport);
    }
    const other = open('other', pt, 'grid');
    const axial = open('axial', ct, 'grid');
    const separate = open('separate', ct, 'dynamic');
    const unlinked = open('unlinked', ct);
    const otherFrame = open('alt', alt, 'grid');
    const nonVolume = open('stack', stack, 'grid');
    const reader = open('reader', ct, 'grid', true);
    const read = open('read', rt, 'grid');
    const report = open('report', sr, 'grid');
    const projection = pane('sagittal');
    readings.mount(projection, { displaySets: [ct, seg], overlayGroupId: 'grid' });
    expect(axial.collections).toEqual({ default: 'edit', A: 'edit' });
    expect(other.collections).toEqual(axial.collections);
    for (const view of [separate, unlinked, otherFrame, nonVolume, reader, read, report]) {
      expect(view.collections).not.toHaveProperty('A');
    }
    const third = open('later', pt, 'grid');
    expect(third.collections).toEqual(other.collections);
    readings.release('sagittal');
    expect(axial.collections).toEqual({ default: 'edit' });
    expect(other.collections).toEqual(axial.collections);
    expect(third.collections).toEqual(axial.collections);
  });

  it('keeps an explicitly added SEG local and leaves a user-created mask in default', () => {
    expect(paneCollections({ displaySets: [ct, seg] }, { default: 'edit' }, services)).toEqual({
      default: 'edit',
      A: 'edit',
    });
    expect(paneCollections({ displaySets: [ct, own] }, { default: 'edit' }, services)).toBeNull();
  });
  it('respects protocol collections during automatic placement', () => {
    expect(
      paneCollections(
        { displaySets: [ct, seg], display: { collections: { team: 'edit' } } },
        page,
        services
      )
    ).toEqual({ team: 'edit' });
  });
});

function pane(id: string) {
  return {
    id,
    renderingEngineId: 'ohif',
    type: 'planar',
    getFrameOfReferenceUID: () => 'frame',
    getViewReference: () => ({ FrameOfReferenceUID: 'frame' }),
    getDisplaySets: () => [{ displaySetId: 'ct' }],
  } as unknown as Types.IViewport;
}

it('accepts on the page with no pane, then recomputes every pane and dismisses immediately', () => {
  const left = pane('left');
  const right = pane('right');
  readings.accept(seg);
  readings.mount(left, { displaySets: [ct] });
  readings.mount(right, { displaySets: [rt] });
  const l = display.forViewport(left),
    r = display.forViewport(right);
  expect(l.collections).toEqual({ default: 'edit', A: 'edit' });
  expect(r.collections).toEqual({ B: 'view' });
  expect(r.check('create').allowed).toBe(false);
  readings.accept(rt);
  expect(l.collections).toEqual({ default: 'edit', A: 'edit', B: 'edit' });
  expect(r.collections).toEqual({ B: 'view' });
  readings.mount(right, { displaySets: [pt] });
  expect(r.drawTo).toBe('default');
  readings.dismiss(seg);
  expect(l.collections).toEqual({ default: 'edit', B: 'edit' });
  expect(r.collections).toEqual(l.collections);
  expect(seg.isHydrated).toBe(false);
  readings.dismiss(own);
  expect(display.collections.default).toBe('edit');
});

it('chooses a newly requested overlay even if the old mask is already loaded', () => {
  const viewport = pane('vp');
  const view = display.forViewport(viewport);
  readings.mount(viewport, { displaySets: [ct, seg] });
  for (const segmentationId of ['A', 'B']) {
    segmentation.addSegmentations([
      {
        segmentationId,
        collectionId: segmentationId,
        segments: { 1: {} },
        source: { FrameOfReferenceUID: 'frame', displaySetId: 'ct' },
        representation: { type: 'Labelmap' as never, data: { imageIds: [] } },
      },
    ]);
  }
  expect(view.activeSegmentationId).toBe('A');
  readings.showLayer('vp', 'B');
  const { collections, drawTo, ...saved } = view.snapshot();
  expect(saved.activeSegmentationId).toBe('B');
  // The newly chosen read cannot be used from the old image configuration yet.
  expect(view.activeSegmentationId).toBe('A');
  readings.mount(viewport, { displaySets: [ct, seg, rt] }, saved);
  expect(view.activeSegmentationId).toBe('B');
  view.update({ activeSegmentationId: 'A' });
  readings.mount(viewport, { displaySets: [ct, seg, rt] }, { activeSegmentationId: 'A' });
  expect(view.activeSegmentationId).toBe('A');
});

it('keeps a hidden row active and protects a signed read without creating a user lock', () => {
  customization.mockImplementation(key => key === 'panelSegmentation.disableEditing');
  const viewport = pane('vp');
  readings.mount(viewport, { displaySets: [ct] });
  const view = display.forViewport(viewport);
  const target = { segmentationId: 'A' };
  segmentation.addSegmentations([
    {
      ...target,
      collectionId: 'A',
      segments: { 1: {} },
      source: { FrameOfReferenceUID: 'frame', displaySetId: 'ct' },
      representation: { type: 'Labelmap' as never, data: { imageIds: [] } },
    },
  ]);
  expect(view.list('segmentation')).toHaveLength(0);
  readings.accept(seg);
  expect(view.activeSegmentationId).toBe('A');
  expect(view.inspect(target)).toMatchObject({ readOnly: true, locked: false, visible: true });
  readings.removeLayer('vp', seg, false);
  expect(view.activeSegmentationId).toBe('A');
  expect(view.list('segmentation')).toMatchObject([{ eye: false, eligible: true }]);
  readings.showLayer('vp', 'A');
  expect(view.inspect(target).visible).toBe(true);
  readings.dismiss(seg);
  expect(view.list('segmentation')).toHaveLength(0);
});
it.each([seg, rt])('can unload and reload a protected $Modality without permitting edits', ds => {
  customization.mockImplementation(key => key === 'panelSegmentation.disableEditing');
  const segmentationId = ds.displaySetInstanceUID;
  const target = { segmentationId };
  const add = () =>
    segmentation.addSegmentations([
      {
        ...target,
        collectionId: segmentationId,
        segments: { 1: {} },
        representation: { type: 'Labelmap' as never, data: { imageIds: [] } },
      },
    ]);

  add();
  readings.accept(ds);
  expect(display.check('delete', target)).toEqual({ allowed: false, reason: 'readOnly' });
  expect(segmentation.removeSegmentation(segmentationId)).toBe(false);
  expect(readings.canUnload(segmentationId)).toBe(true);
  expect(readings.unload(segmentationId)).toBe(true);
  expect(display.inspect(target)).toBeUndefined();
  expect(readings.canUnload(segmentationId)).toBe(false);
  add();
  expect(display.inspect(target).readOnly).toBe(false);
  readings.accept(ds);
  expect(display.inspect(target).readOnly).toBe(true);
});

it('does not treat a separate application restriction as a disposable import', () => {
  customization.mockImplementation(key => key === 'panelSegmentation.disableEditing');
  const target = { segmentationId: 'A' };
  const add = () =>
    segmentation.addSegmentations([
      {
        ...target,
        collectionId: 'A',
        segments: { 1: {} },
        representation: { type: 'Labelmap' as never, data: { imageIds: [] } },
      },
    ]);
  add();
  readings.accept(seg);
  display.unload({ collectionId: 'A' });
  add();
  display.setReadOnly({ collectionId: 'A' }, true);
  readings.accept(seg);
  expect(readings.canUnload('A')).toBe(false);
  expect(readings.unload('A')).toBe(false);
  readings.clear();
  expect(display.inspect(target).readOnly).toBe(true);
  display.unload({ collectionId: 'A' });
});

it('chooses a surface for an ordinary 3D pane without changing the planar source, eye or data', () => {
  const planar = pane('axial');
  const volume = { ...pane('rendered'), type: 'volume3d' } as Types.IViewport;
  const target = { segmentationId: 'A' };
  segmentation.addSegmentations([
    {
      ...target,
      collectionId: 'A',
      segments: { 1: {} },
      source: { FrameOfReferenceUID: 'frame', displaySetId: 'ct' },
      representation: { type: 'Labelmap' as never, data: { imageIds: [] } },
    },
  ]);
  const mask = segmentation.state.getSegmentation('A');
  readings.accept(seg);
  readings.mount(planar, { displaySets: [ct] });
  readings.mount(volume, { displaySets: [ct, seg] });
  const axial = display.forViewport(planar);
  const rendered = display.forViewport(volume);
  expect(rendered.inspect(target)).toMatchObject({ representation: 'Surface', eligible: true });
  expect(axial.inspect(target)).toMatchObject({ representation: 'Labelmap', visible: true });
  rendered.setVisible(target, false);
  expect(axial.inspect(target).eye).toBe(true);
  expect(segmentation.state.getSegmentation('A')).toBe(mask);
  readings.release('rendered');
  expect(axial.list('segmentation')).toHaveLength(1);
});

it('uses a protocol labelmap in a 3D pane and restores a saved choice for the same pane', () => {
  const mip = { ...pane('mip'), type: 'volume3d' } as Types.IViewport;
  const view = display.forViewport(mip);
  const reading = { displaySets: [ct], display: { representation: 'Labelmap' as const } };
  readings.mount(mip, reading);
  expect(view.snapshot().representation).toBe('Labelmap');
  readings.mount(mip, reading, { representation: 'Surface' });
  expect(view.snapshot().representation).toBe('Surface');
  readings.mount(mip, { displaySets: [ct] });
  expect(view.snapshot().representation).toBe('Surface');
});

it('cannot unload a collection that also contains a different reading', () => {
  customization.mockImplementation(key => key === 'panelSegmentation.disableEditing');
  segmentation.addSegmentations(
    ['A', 'another'].map(segmentationId => ({
      segmentationId,
      collectionId: 'A',
      representation: { type: 'Labelmap' as never, data: { imageIds: [] } },
    }))
  );
  readings.accept(seg);
  expect(readings.canUnload('A')).toBe(false);
  expect(readings.unload('A')).toBe(false);
  expect(display.list('segmentation')).toHaveLength(2);
});
