import { HangingProtocolService, ViewportGridService } from '@ohif/core';
import hpMN from './hpMNGrid';
import { mpr } from '../../../cornerstone/src/hps/mpr';

import { main3D } from '../../../cornerstone/src/hps/main3D';
import tmtvProtocols from '../../../tmtv/src/getHangingProtocolModule';
import dynamicProtocols from '../../../cornerstone-dynamic-volume/src/getHangingProtocolModule';

const tmtv = tmtvProtocols()[0].protocol;
const dynamic = dynamicProtocols()[0].protocol;
const study = { StudyInstanceUID: 'study', ModalitiesInStudy: ['CT', 'PT', 'SEG'] };

function image(number: number, modality = 'CT') {
  return {
    StudyInstanceUID: study.StudyInstanceUID,
    displaySetInstanceUID: modality + number,
    SeriesInstanceUID: 'series' + number,
    FrameOfReferenceUID: 'frame' + number,
    SeriesNumber: number,
    Modality: modality,
    numImageFrames: 20,
    isReconstructable: true,
    images: [{}],
  };
}

function setup(initial = hpMN.id, includeReport = false) {
  const seg = {
    StudyInstanceUID: study.StudyInstanceUID,
    displaySetInstanceUID: 'seg',
    SeriesInstanceUID: 'seg-series',
    SeriesNumber: 10,
    Modality: 'SEG',
    referencedDisplaySetInstanceUID: 'CT1',
    FrameOfReferenceUID: 'frame1',
  };
  const catalog = [1, 2, 3, 4].map(n => image(n));
  const pet = { ...image(5, 'PT'), SeriesDescription: 'PET Corrected' };
  const report = {
    StudyInstanceUID: study.StudyInstanceUID,
    displaySetInstanceUID: 'sr',
    SeriesInstanceUID: 'sr-series',
    SeriesNumber: 11,
    Modality: 'SR',
    isImagingMeasurementReport: true,
    isLoaded: true,
    referencedDisplaySetInstanceUIDs: ['CT1', 'CT2'],
  };
  const rows = [...catalog, pet, seg, ...(includeReport ? [report] : [])];
  const displaySetService = {
    getDisplaySets: () => [...rows],
    getDisplaySetByUID: (id: string) => rows.find(ds => ds.displaySetInstanceUID === id),
    getActiveDisplaySets: () => rows,
    load: jest.fn(async (_id: string) => {}),
    resolveReferences: async (id: string) =>
      id === 'sr' ? ['CT1', 'CT2'] : id === 'seg' ? ['CT1'] : [],
  };
  const services = {
    displaySetService,
    customizationService: { hasCustomization: () => false, getCustomization: () => undefined },
    viewportGridService: undefined,
    hangingProtocolService: undefined,
  };
  const manager = { services } as unknown as AppTypes.ServicesManager;
  const grid = new ViewportGridService({ servicesManager: manager });
  services.viewportGridService = grid;
  const protocols = new HangingProtocolService({ run: jest.fn() } as never, manager);
  services.hangingProtocolService = protocols;
  for (const protocol of [hpMN, mpr, main3D, tmtv, dynamic]) {
    protocols.addProtocol(protocol.id, JSON.parse(JSON.stringify(protocol)));
  }
  protocols.run({ studies: [study], activeStudy: study } as never, initial);
  const panes = () => Array.from(grid.getState().viewports.values());
  const at = (index: number) => panes()[index].viewportId;
  const assignment = (index: number) => grid.getAssignment(at(index));
  return { grid, protocols, at, assignment, panes, pet, displaySetService };
}

async function reviewAndEdit() {
  const context = setup();
  const { grid, at, assignment } = context;
  await grid.open(at(1), 'CT1');
  await grid.open(at(1), 'seg');
  grid.shareCollection({
    collectionId: 'copy',
    displaySetId: 'seg',
    replaces: 'seg',
    sourceDisplaySetIds: ['CT1'],
    access: 'edit',
  });
  grid.setDisplays([
    {
      viewportId: at(0),
      display: {
        ...assignment(0).display,
        collections: { default: 'edit', copy: 'edit' },
        drawTo: 'copy',
        activeSegmentationId: 'copy',
        editing: true,
      },
    },
  ]);
  return context;
}

function expectSeparateViews({ assignment }: ReturnType<typeof setup>) {
  expect(assignment(0)).toMatchObject({
    source: 'CT1',
    display: {
      editing: true,
      drawTo: 'copy',
      activeSegmentationId: 'copy',
      collections: { copy: 'edit' },
    },
  });
  expect(assignment(1)).toMatchObject({
    source: 'CT1',
    opened: 'seg',
    display: { editing: false, collections: { seg: 'view' } },
  });
  expect(assignment(1).display.collections.copy).toBeUndefined();
}

describe('protocol navigation with the real grid and split display set roles', () => {
  it('keeps a read-only review distinct from another cell editing the same series across stages', async () => {
    const context = await reviewAndEdit();
    expectSeparateViews(context);
    expect(context.protocols.changeStage(1)).toBe(true);
    expectSeparateViews(context);
    expect(context.protocols.changeStage(-1)).toBe(true);
    expectSeparateViews(context);
  });

  it('returns to both the original and its edit target after MPR', async () => {
    const context = await reviewAndEdit();
    context.grid.setActiveViewportId(context.at(0));
    context.protocols.setProtocol(mpr.id, { restoreCachedLayout: false });
    context.protocols.setProtocol(hpMN.id);
    expectSeparateViews(context);
  });

  it('never restores a discarded copy from a hidden protocol stage', async () => {
    const { grid, protocols, assignment } = await reviewAndEdit();
    protocols.setProtocol(mpr.id);
    grid.forgetCollection('copy', 'seg');
    protocols.setProtocol(hpMN.id);
    for (const index of [0, 1]) {
      const { display } = assignment(index);
      expect(display?.collections?.copy).toBeUndefined();
      expect(display?.drawTo).toBeUndefined();
      expect(display?.activeSegmentationId).toBeUndefined();
    }
    expect(assignment(1)).toMatchObject({
      opened: 'seg',
      display: { editing: false, collections: { seg: 'view' } },
    });
  });

  it('does not apply a source preset to a manually added layer', () => {
    const { grid, protocols, assignment, panes, at } = setup();
    grid.setAssignments([{ ...assignment(0), layers: [{ displaySetId: 'PT5' }] }]);
    grid.setActiveViewportId(at(0));
    protocols.setProtocol(mpr.id);
    expect(panes().map(p => p.displaySetInstanceUIDs)).toEqual([['CT1'], ['CT1'], ['CT1']]);
    protocols.setProtocol(hpMN.id);
    expect(assignment(0).layers).toEqual([{ displaySetId: 'PT5' }]);
  });

  it('preserves a review through an active-series MPR, including its read-only policy', async () => {
    const { grid, at, protocols, panes } = await reviewAndEdit();
    grid.setActiveViewportId(at(1));
    protocols.toggleProtocol(mpr.id);
    expect(panes()).toHaveLength(3);
    for (const { assignment } of panes()) {
      expect(assignment).toMatchObject({
        source: 'CT1',
        opened: 'seg',
        display: { editing: false, collections: { seg: 'view' } },
      });
      expect(assignment.display.collections.copy).toBeUndefined();
    }
  });

  it('opens the active series when toggling to MPR with no prior visit', () => {
    const { grid, at, assignment, protocols, panes } = setup();
    const active = assignment(2).source;
    expect(active).toBe('CT3');
    grid.setActiveViewportId(at(2));
    protocols.toggleProtocol(mpr.id);
    expect(panes().map(p => p.assignment?.source)).toEqual([active, active, active]);
  });

  it('keeps manually added layers when returning to a stage, including their appearance', () => {
    const { grid, protocols, assignment } = setup();
    const layers = [
      { displaySetId: 'PT5', appearance: { colormap: { name: 'hsv' }, opacity: 0.5 } },
    ];
    grid.setAssignments([{ ...assignment(1), layers }]);
    protocols.changeStage(1);
    protocols.changeStage(-1);
    expect(assignment(1).layers).toEqual(layers);
  });

  it('keeps hidden cells from a smaller custom layout through an intervening protocol', async () => {
    const { grid, at, protocols, assignment } = setup();
    await grid.open(at(3), 'CT1');
    grid.resizeLayout({
      numRows: 1,
      numCols: 1,
      createViewport: protocols.createViewportMatcher(),
    });
    protocols.setProtocol(mpr.id);
    protocols.setProtocol(hpMN.id);
    expect(grid.getState().viewports.size).toBe(1);
    grid.resizeLayout({
      numRows: 2,
      numCols: 2,
      createViewport: protocols.createViewportMatcher(),
    });
    expect(assignment(3).source).toBe('CT1');
  });
});

describe('per-pane state with repeated selectors', () => {
  function edit(grid: ViewportGridService, viewportId: string) {
    grid.shareCollection({
      collectionId: 'copy',
      displaySetId: 'seg',
      replaces: 'seg',
      sourceDisplaySetIds: ['CT1'],
      access: 'edit',
    });
    const { display } = grid.getAssignment(viewportId);
    grid.setDisplays([
      {
        viewportId,
        display: {
          ...display,
          collections: { ...display?.collections, seg: 'hide', copy: 'edit' },
          drawTo: 'copy',
          activeSegmentationId: 'copy',
          editing: true,
        },
      },
    ]);
  }

  it('carries independent hidden panes of a one-up layout into the next TMTV stage', async () => {
    const { grid, protocols } = setup(tmtv.id);
    expect((await grid.open('ctAXIAL', 'seg')).status).toBe('opened');
    edit(grid, 'ctSAGITTAL');
    grid.setActiveViewportId('fusionAXIAL');
    grid.toggleOneUp();
    expect(grid.getState().viewports.size).toBe(1);
    protocols.setProtocol(tmtv.id, { stageIndex: 2 });
    expect(grid.getAssignment('ctAXIAL')).toMatchObject({
      opened: 'seg',
      display: { editing: false, collections: { seg: 'view' } },
    });
    expect(grid.getAssignment('ctAXIAL').display.collections.copy).toBeUndefined();
    expect(grid.getAssignment('ctSAGITTAL').display).toMatchObject({
      editing: true,
      drawTo: 'copy',
    });
  });

  it('never restores an older editing target over a newer read-only TMTV review', async () => {
    const { grid, protocols } = setup(tmtv.id);
    edit(grid, 'ctAXIAL');
    expect(protocols.changeStage(1)).toBe(true);
    expect((await grid.open('ctAXIAL', 'seg')).status).toBe('opened');
    expect(protocols.changeStage(-1)).toBe(true);
    expect(grid.getAssignment('ctAXIAL')).toMatchObject({
      opened: 'seg',
      display: { editing: false, collections: { seg: 'view' } },
    });
    expect(grid.getAssignment('ctAXIAL').display.drawTo).toBeUndefined();
  });

  it('carries the 4D edit target into kinetic analysis via registration', () => {
    const { grid, protocols, at } = setup(dynamic.id);
    const stage = (stageId: string) => protocols.setProtocol(dynamic.id, { stageId });
    stage('registration');
    stage('roiQuantification');
    const viewportId = at(0);
    const { display } = grid.getAssignment(viewportId);
    grid.setDisplays([
      { viewportId, display: { ...display, activeSegmentationId: 'roi', editing: true } },
    ]);
    stage('registration');
    stage('kineticAnalysis');
    expect(grid.getAssignment(viewportId).display.activeSegmentationId).toBe('roi');
  });

  it('keeps a hidden collection private to the 3D cell on return from MPR', () => {
    const { grid, protocols, panes } = setup();
    protocols.setProtocol(main3D.id, { restoreCachedLayout: false });
    grid.shareCollection({
      collectionId: 'seg',
      displaySetId: 'seg',
      sourceDisplaySetIds: ['CT1'],
    });
    const cell = panes().find(p => p.viewportOptions.viewportType === 'volume3d');
    grid.setCollectionAccess(cell.viewportId, 'seg', 'hide');
    const axial = panes().find(p => p.viewportOptions.orientation === 'axial');
    grid.setActiveViewportId(axial.viewportId);
    protocols.toggleProtocol(mpr.id);
    grid.setActiveViewportId('mpr-axial');
    protocols.toggleProtocol(mpr.id);
    expect(grid.getAssignment(cell.viewportId).display.collections.seg).toBe('hide');
    expect(grid.getAssignment(axial.viewportId).display.collections.seg).toBe('view');
  });

  it.each([mpr.id, main3D.id])(
    'leaves a pending layer behind when entering %s from the active source',
    async protocolId => {
      const { grid, protocols, at, panes, assignment, pet, displaySetService } = setup();
      Object.assign(pet, { load: jest.fn(), isLoaded: false });
      let finish: () => void;
      displaySetService.load.mockImplementation(
        () =>
          new Promise<void>(resolve => {
            finish = resolve;
          })
      );
      await grid.setAssignments([{ ...assignment(0), layers: [{ displaySetId: 'PT5' }] }]);
      grid.setActiveViewportId(at(0));
      expect(grid.getPaneLoadState(at(0)).status).toBe('loading');
      protocols.setProtocol(protocolId);
      Object.assign(pet, { isLoaded: true });
      finish();
      await new Promise(resolve => setTimeout(resolve, 0));
      for (const pane of panes()) {
        expect(pane.assignment?.layers?.map(layer => layer.displaySetId) ?? []).not.toContain(
          'PT5'
        );
      }
    }
  );
});

describe('the lifetime of an open review', () => {
  it('keeps the edit while any projection edits but drops it when all projections hide the copy', async () => {
    const { grid, protocols, at, assignment, panes } = await reviewAndEdit();
    grid.setActiveViewportId(at(1));
    const snapshot = grid.captureLayout();
    protocols.toggleProtocol(mpr.id);
    grid.setDisplays(
      panes().map(({ viewportId }) => ({
        viewportId,
        display: {
          collections: { seg: 'hide', copy: 'edit' },
          editing: true,
          drawTo: 'copy',
          activeSegmentationId: 'copy',
        },
      }))
    );
    const projection = grid.captureLayout();
    grid.setCollectionAccess(at(0), 'copy', 'hide');
    grid.restoreLayout(snapshot);
    expect(assignment(1).display.activeSegmentationId).toBe('copy');
    grid.restoreLayout(projection);
    for (const pane of panes()) {
      grid.setCollectionAccess(pane.viewportId, 'copy', 'hide');
    }
    grid.restoreLayout(snapshot);
    expect(assignment(1)).toMatchObject({
      opened: 'seg',
      display: { editing: false, collections: { seg: 'view' } },
    });
    expect(assignment(1).display.activeSegmentationId).toBeUndefined();
  });
  it('restores an edit made in MPR after a detour to another source and drops it on discard', async () => {
    const { grid, protocols, at, assignment, panes } = await reviewAndEdit();
    grid.setActiveViewportId(at(1));
    protocols.toggleProtocol(mpr.id);
    grid.setDisplays(
      panes().map(({ viewportId }) => ({
        viewportId,
        display: {
          collections: { seg: 'hide', copy: 'edit' },
          editing: true,
          drawTo: 'copy',
          activeSegmentationId: 'copy',
        },
      }))
    );
    await grid.open(at(0), 'CT4');
    expect(panes().every(({ assignment }) => assignment.source === 'CT4')).toBe(true);
    protocols.toggleProtocol(mpr.id);
    expect(assignment(1)).toMatchObject({
      source: 'CT1',
      opened: 'seg',
      display: {
        collections: { seg: 'hide', copy: 'edit' },
        editing: true,
        drawTo: 'copy',
        activeSegmentationId: 'copy',
      },
    });
    const snapshot = grid.captureLayout();
    grid.forgetCollection('copy', 'seg');
    grid.restoreLayout(snapshot);
    expect(assignment(1)).toMatchObject({
      opened: 'seg',
      display: { collections: { seg: 'view' }, editing: false },
    });
    expect(assignment(1).display.drawTo).toBeUndefined();
    expect(assignment(1).display.activeSegmentationId).toBeUndefined();
  });

  it.each([false, true])(
    'ends the linked review when the reader opens its source (one up %s)',
    async oneUp => {
      const { grid, protocols, at, assignment, panes } = await reviewAndEdit();
      await grid.open(at(0), 'seg');
      grid.setActiveViewportId(at(1));
      protocols.toggleProtocol(mpr.id);
      grid.setActiveViewportId(at(0));
      if (oneUp) grid.toggleOneUp();
      await grid.open(at(0), 'CT1');
      if (oneUp) grid.toggleOneUp();
      for (const { assignment: current } of panes()) {
        expect(current.opened).toBeUndefined();
        expect(current.display?.editing).not.toBe(false);
      }
      protocols.toggleProtocol(mpr.id);
      expect(assignment(1).opened).toBeUndefined();
      expect(assignment(1).display?.editing).not.toBe(false);
      expect(assignment(0)).toMatchObject({ opened: 'seg', display: { editing: false } });
    }
  );
});

describe('closing a review across protocols', () => {
  async function reviewOfAnotherSeries() {
    const context = setup();
    const { grid, at, assignment } = context;
    grid.setActiveViewportId(at(1));
    const before = assignment(1);
    expect(before.source).not.toBe('CT1');
    await grid.open(at(1), 'seg');
    expect(assignment(1)).toMatchObject({ source: 'CT1', opened: 'seg' });
    return { ...context, before, others: [0, 2, 3].map(assignment) };
  }

  it('returns the pane to its series after an MPR of the review and back', async () => {
    const { grid, protocols, at, assignment, before, others } = await reviewOfAnotherSeries();
    protocols.toggleProtocol(mpr.id);
    protocols.toggleProtocol(mpr.id);
    expect(assignment(1)).toMatchObject({ source: 'CT1', opened: 'seg' });
    grid.closeReview(at(1));
    expect(assignment(1)).toEqual(before);
    expect([0, 2, 3].map(assignment)).toEqual(others);
  });

  it('returns the pane to its series when the review was closed in the MPR', async () => {
    const { grid, protocols, at, assignment, panes, before, others } =
      await reviewOfAnotherSeries();
    protocols.toggleProtocol(mpr.id);
    expect(panes().map(pane => grid.getReview(pane.viewportId))).toEqual(['seg', 'seg', 'seg']);
    grid.closeReview(at(2));
    for (const pane of panes()) {
      expect(pane.assignment).toMatchObject({ source: 'CT1' });
      expect(pane.assignment.opened).toBeUndefined();
      expect(pane.assignment.display?.collections?.seg).toBeUndefined();
    }
    protocols.toggleProtocol(mpr.id);
    expect(assignment(1)).toEqual(before);
    expect([0, 2, 3].map(assignment)).toEqual(others);
  });

  it('keeps the findings loaded in the MPR when the reader leaves it', async () => {
    const { grid, protocols, at, assignment, panes } = await reviewOfAnotherSeries();
    protocols.toggleProtocol(mpr.id);
    grid.keepReview(at(0));
    protocols.toggleProtocol(mpr.id);
    // The pane stays on the images of the findings, and so do the panes that fit.
    expect(assignment(1)).toMatchObject({
      source: 'CT1',
      display: { collections: { seg: 'view' } },
    });
    expect(grid.getReview(at(1))).toBeUndefined();
    for (const { assignment: pane } of panes()) {
      expect(pane.display?.collections?.seg).toBe(pane.source === 'CT1' ? 'view' : undefined);
    }
  });

  it('returns all planes of an MPR whose series the findings are not on', async () => {
    const { grid, protocols, at, panes } = setup();
    grid.setActiveViewportId(at(1));
    protocols.toggleProtocol(mpr.id);
    const before = panes().map(pane => pane.assignment);
    await grid.open(at(0), 'seg');
    expect(panes().map(pane => pane.assignment.source)).toEqual(['CT1', 'CT1', 'CT1']);
    expect(panes().map(pane => grid.getReview(pane.viewportId))).toEqual([
      'seg',
      undefined,
      undefined,
    ]);
    grid.closeReview(at(0));
    expect(panes().map(pane => pane.assignment)).toEqual(before);
  });
});

describe('report findings across linked MPR panes', () => {
  const view = { initialViewReference: { displaySetId: 'CT2', referencedImageId: 'ct2:7' } };
  async function mprReview(independent = false) {
    const context = setup(hpMN.id, true);
    const { grid, at, protocols } = context;
    grid.setActiveViewportId(at(0));
    await grid.open(at(0), 'sr', { source: 'CT1' });
    protocols.toggleProtocol(mpr.id);
    if (independent) {
      await grid.open(at(1), 'sr', { source: 'CT1' });
    }
    grid.shareCollection({
      collectionId: 'copy',
      replaces: 'sr',
      displaySetId: 'sr',
      sourceDisplaySetIds: ['CT1', 'CT2'],
      access: 'edit',
    });
    grid.setDisplays(
      grid.getReviewViewportIds(at(0)).map(viewportId => ({
        viewportId,
        display: { collections: { sr: 'hide', copy: 'edit' }, editing: true, drawTo: 'copy' },
      }))
    );
    return context;
  }

  it('keeps the report and pen on every projection and the view reference on the target', async () => {
    const { grid, at, panes } = await mprReview();
    const review = grid.getViewportState(at(0)).reviewId;
    expect(review).toBeDefined();
    expect(grid.getReviewViewportIds(at(0))).toHaveLength(3);
    await grid.open(at(0), 'CT2', { view, collectionId: 'copy' });
    for (const pane of panes()) {
      expect(pane.reviewId).toBe(review);
      expect(pane.assignment).toMatchObject({
        opened: 'sr',
        source: 'CT2',
        display: { collections: { sr: 'hide', copy: 'edit' }, editing: true, drawTo: 'copy' },
      });
      if (pane.viewportId === at(0)) {
        expect(pane.assignment.view).toMatchObject(view);
      } else {
        expect(pane.assignment.view?.initialViewReference).toBeUndefined();
      }
    }
  });

  it('honors pane visibility when the review follows a finding onto a different series', async () => {
    const { grid, at, assignment } = await mprReview();
    grid.setCollectionAccess(at(1), 'copy', 'hide');
    grid.setCollectionAccess(at(2), 'default', 'hide');
    const scope = { annotation: { dimensionGroup: 'same' as const } };
    grid.setDisplays([{ viewportId: at(2), display: { ...assignment(2).display, scope } }]);
    await grid.open(at(0), 'CT2', { view, collectionId: 'copy' });
    expect(assignment(1).display.collections.copy).toBe('hide');
    expect(assignment(1).display.drawTo).toBeUndefined();
    expect(assignment(2).display).toMatchObject({
      collections: { default: 'hide' },
      scope,
      drawTo: 'copy',
    });
  });

  it('keeps all planes independent when the reader uses the original report arrows', async () => {
    const { grid, at, assignment } = await mprReview(true);
    const review = grid.getViewportState(at(1)).reviewId;
    await grid.open(at(1), 'sr', { view, source: 'CT2' });
    expect(grid.getViewportState(at(1)).reviewId).toBe(review);
    expect(assignment(1)).toMatchObject({
      source: 'CT2',
      display: { editing: false, collections: { sr: 'view' } },
    });
    expect(assignment(1).display.collections.copy).toBeUndefined();
    for (const i of [0, 2]) {
      expect(assignment(i)).toMatchObject({
        opened: 'sr',
        source: 'CT2',
        display: { editing: true, drawTo: 'copy' },
      });
    }
  });

  it.each([
    ['copy', 0],
    ['sr', 1],
  ] as const)(
    'keeps the independent review separate on a jump in %s',
    async (collectionId, index) => {
      const { grid, at, assignment } = await mprReview(true);
      const editor = grid.getViewportState(at(0)).reviewId;
      const reader = grid.getViewportState(at(1)).reviewId;
      expect(editor).not.toBe(reader);
      await grid.open(at(index), 'CT2', { view, collectionId });
      expect(grid.getViewportState(at(1)).reviewId).toBe(reader);
      expect(assignment(1)).toMatchObject({
        opened: 'sr',
        source: 'CT2',
        display: { editing: false, collections: { sr: 'view' } },
      });
      expect(assignment(1).display.collections.copy).toBeUndefined();
      expect(assignment(1).display.drawTo).toBeUndefined();
      for (const i of [0, 2]) {
        expect(grid.getViewportState(at(i)).reviewId).toBe(editor);
        expect(assignment(i)).toMatchObject({
          opened: 'sr',
          source: 'CT2',
          display: { editing: true, drawTo: 'copy' },
        });
      }
    }
  );
});
