jest.mock('@ohif/app', () => ({ history: {} }), { virtual: true });
jest.mock('../Actions/createReportStore', () => ({ createReportStore: jest.fn() }));
jest.mock('../CustomizableContextMenu', () => ({ ContextMenuController: class {} }));
jest.mock('../DicomTagBrowser/DicomTagBrowser', () => ({ __esModule: true, default: () => null }));
jest.mock('../Panels/requestDisplaySetCreationForStudy', () => ({
  __esModule: true,
  default: jest.fn(),
}));
jest.mock('../utils/promptSaveReport', () => ({ __esModule: true, default: jest.fn() }));

import { HangingProtocolService, ViewportGridService } from '@ohif/core';
import commandsModule from '../commandsModule';
import getHangingProtocolModule from '../getHangingProtocolModule';
import hpMN from './hpMNGrid';
import { mpr } from '../../../cornerstone/src/hps/mpr';

import { main3D } from '../../../cornerstone/src/hps/main3D';
import tmtvProtocols from '../../../tmtv/src/getHangingProtocolModule';
import dynamicProtocols from '../../../cornerstone-dynamic-volume/src/getHangingProtocolModule';

const defaultProtocol = getHangingProtocolModule().find(
  ({ protocol }) => protocol.id === 'default'
).protocol;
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
    isLoaded: true,
    load: async () => undefined,
  };
  // Another object on the same series.
  const rt = {
    ...seg,
    displaySetInstanceUID: 'rt',
    SeriesInstanceUID: 'rt-series',
    SeriesNumber: 12,
    Modality: 'RTSTRUCT',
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
  const rows = [...catalog, pet, seg, rt, ...(includeReport ? [report] : [])];
  const displaySetService = {
    getDisplaySets: () => [...rows],
    getDisplaySetByUID: (id: string) => rows.find(ds => ds.displaySetInstanceUID === id),
    getActiveDisplaySets: () => rows,
    load: jest.fn(async (_id: string) => {}),
    resolveReferences: async (id: string) =>
      id === 'sr' ? ['CT1', 'CT2'] : ['seg', 'rt'].includes(id) ? ['CT1'] : [],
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
  for (const protocol of [defaultProtocol, hpMN, mpr, main3D, tmtv, dynamic]) {
    protocols.addProtocol(protocol.id, JSON.parse(JSON.stringify(protocol)));
  }
  protocols.run({ studies: [study], activeStudy: study } as never, initial);
  const panes = () => Array.from(grid.getState().viewports.values());
  const at = (index: number) => panes()[index].viewportId;
  const assignment = (index: number) => grid.get(at(index));
  return { grid, protocols, at, assignment, panes, pet, displaySetService, manager };
}

const segToEdit = { access: 'edit', activeSegmentationId: 'seg' } as const;
const edited = { editing: true, activeSegmentationId: 'seg', collections: { seg: 'edit' } };

/** The first pane edits the loaded SEG, and the second one has the RTSTRUCT open on the same series. */
async function editBesideOpen() {
  const context = setup();
  const { grid, at } = context;
  await grid.open(at(1), 'CT1');
  await grid.open(at(1), 'rt');
  await grid.open(at(0), 'seg');
  grid.keepReview(at(0), 'seg', segToEdit);
  return context;
}

function expectSeparateViews({ assignment }: ReturnType<typeof setup>) {
  expect(assignment(0)).toMatchObject({ source: 'CT1', display: edited });
  expect(assignment(0).opened).toBeUndefined();
  expect(assignment(1)).toMatchObject({
    source: 'CT1',
    opened: 'rt',
    display: { editing: false, collections: { rt: 'view' } },
  });
  expect(assignment(1).display.activeSegmentationId).toBeUndefined();
  expect(assignment(0).display.collections.rt).toBeUndefined();
}

describe('protocol navigation with the real grid and split display set roles', () => {
  it('keeps what is open in one cell apart from another cell editing the same series across stages', async () => {
    const context = await editBesideOpen();
    expectSeparateViews(context);
    expect(context.protocols.changeStage(1)).toBe(true);
    expectSeparateViews(context);
    expect(context.protocols.changeStage(-1)).toBe(true);
    expectSeparateViews(context);
  });

  it('returns to both what is open and the edit target after MPR', async () => {
    const context = await editBesideOpen();
    context.grid.setActiveViewportId(context.at(0));
    context.protocols.setProtocol(mpr.id, { restoreCachedLayout: false });
    context.protocols.setProtocol(hpMN.id);
    expectSeparateViews(context);
  });

  it('never restores a deleted segmentation from a hidden protocol stage', async () => {
    const { grid, protocols, assignment } = await editBesideOpen();
    protocols.setProtocol(mpr.id);
    grid.forgetCollection('seg');
    protocols.setProtocol(hpMN.id);
    expect(assignment(0)).toEqual({ viewportId: assignment(0).viewportId, source: 'CT1' });
    expect(assignment(1)).toMatchObject({
      opened: 'rt',
      display: { editing: false, collections: { rt: 'view' } },
    });
    expect(assignment(1).display.collections.seg).toBeUndefined();
  });

  it('does not apply a source preset to a manually added layer', () => {
    const { grid, protocols, assignment, panes, at } = setup();
    grid.update(at(0), { layers: [{ displaySetId: 'PT5' }] });
    grid.setActiveViewportId(at(0));
    protocols.setProtocol(mpr.id);
    expect(panes().map(p => p.displaySetInstanceUIDs)).toEqual([['CT1'], ['CT1'], ['CT1']]);
    protocols.setProtocol(hpMN.id);
    expect(assignment(0).layers).toEqual([{ displaySetId: 'PT5' }]);
  });

  it('keeps an object open through an active-series MPR, read-only', async () => {
    const { grid, at, protocols, panes } = await editBesideOpen();
    grid.setActiveViewportId(at(1));
    protocols.toggleProtocol(mpr.id);
    expect(panes()).toHaveLength(3);
    for (const { assignment } of panes()) {
      expect(assignment).toMatchObject({
        source: 'CT1',
        opened: 'rt',
        display: { editing: false, collections: { rt: 'view' } },
      });
      expect(assignment.display.activeSegmentationId).toBeUndefined();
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
    const { grid, protocols, assignment, at } = setup();
    const layers = [
      { displaySetId: 'PT5', appearance: { colormap: { name: 'hsv' }, opacity: 0.5 } },
    ];
    grid.update(at(1), { layers });
    protocols.changeStage(1);
    protocols.changeStage(-1);
    expect(assignment(1).layers).toEqual(layers);
  });

  it('keeps hidden cells from a smaller custom layout through an intervening protocol', async () => {
    const { grid, at, protocols, assignment } = setup();
    await grid.open(at(3), 'CT1');
    grid.resizeLayout({ numRows: 1, numCols: 1 });
    protocols.setProtocol(mpr.id);
    protocols.setProtocol(hpMN.id);
    expect(grid.getState().viewports.size).toBe(1);
    grid.resizeLayout({ numRows: 2, numCols: 2 });
    expect(assignment(3).source).toBe('CT1');
  });

  it('fills the new cells of a resize from the default protocol, or from the active one', () => {
    const { grid, protocols, panes } = setup();
    const sources = () => panes().map(pane => pane.assignment?.source);
    expect(sources()).toEqual(['CT1', 'CT2', 'CT3', 'CT4']);
    grid.resizeLayout({ numRows: 2, numCols: 3 });
    // Four series are shown already: the next one fills the first new cell.
    expect(sources()).toEqual(['CT1', 'CT2', 'PT5', 'CT3', 'CT4', undefined]);
    expect(protocols.getState().protocolId).toBe(hpMN.id);

    // The active protocol has no template for new cells, and leaves them empty.
    protocols.setProtocol(mpr.id);
    grid.resizeLayout({ numRows: 1, numCols: 4, isHangingProtocolLayout: true });
    expect(panes()).toHaveLength(4);
    expect(sources()[3]).toBeUndefined();
    expect(grid.getState().isHangingProtocolLayout).toBe(true);
  });
});

describe('per-pane state with repeated selectors', () => {
  it('carries independent hidden panes of a one-up layout into the next TMTV stage', async () => {
    const { grid, protocols } = setup(tmtv.id);
    expect((await grid.open('ctSAGITTAL', 'seg')).status).toBe('opened');
    grid.keepReview('ctSAGITTAL', 'seg', segToEdit);
    expect((await grid.open('ctAXIAL', 'rt')).status).toBe('opened');
    grid.setActiveViewportId('fusionAXIAL');
    grid.toggleOneUp();
    expect(grid.getState().viewports.size).toBe(1);
    protocols.setProtocol(tmtv.id, { stageIndex: 2 });
    expect(grid.get('ctAXIAL')).toMatchObject({
      opened: 'rt',
      display: { editing: false, collections: { rt: 'view' } },
    });
    expect(grid.get('ctAXIAL').display.activeSegmentationId).toBeUndefined();
    expect(grid.get('ctSAGITTAL').display).toMatchObject(edited);
    expect(grid.get('ctSAGITTAL').display.collections.rt).toBeUndefined();
  });

  it('never restores an older editing target over what a TMTV pane opened since', async () => {
    const { grid, protocols } = setup(tmtv.id);
    await grid.open('ctAXIAL', 'seg');
    grid.keepReview('ctAXIAL', 'seg', segToEdit);
    expect(protocols.changeStage(1)).toBe(true);
    expect((await grid.open('ctAXIAL', 'rt')).status).toBe('opened');
    expect(protocols.changeStage(-1)).toBe(true);
    expect(grid.get('ctAXIAL')).toMatchObject({
      opened: 'rt',
      display: { editing: false, collections: { rt: 'view' } },
    });
    expect(grid.get('ctAXIAL').display.activeSegmentationId).toBeUndefined();
  });

  it('carries the 4D edit target into kinetic analysis via registration', () => {
    const { grid, protocols, at } = setup(dynamic.id);
    const stage = (stageId: string) => protocols.setProtocol(dynamic.id, { stageId });
    stage('registration');
    stage('roiQuantification');
    const viewportId = at(0);
    grid.update(viewportId, { display: { activeSegmentationId: 'roi', editing: true } });
    stage('registration');
    stage('kineticAnalysis');
    expect(grid.get(viewportId).display.activeSegmentationId).toBe('roi');
  });

  it('keeps a hidden collection private to the 3D cell on return from MPR', async () => {
    const { grid, protocols, panes } = setup();
    protocols.setProtocol(main3D.id, { restoreCachedLayout: false });
    const cell = panes().find(p => p.viewportOptions.viewportType === 'volume3d');
    const axial = panes().find(p => p.viewportOptions.orientation === 'axial');
    await grid.open(axial.viewportId, 'seg');
    grid.keepReview(axial.viewportId, 'seg');
    grid.setCollectionAccess(cell.viewportId, 'seg', 'hide');
    grid.setActiveViewportId(axial.viewportId);
    protocols.toggleProtocol(mpr.id);
    grid.setActiveViewportId('mpr-axial');
    protocols.toggleProtocol(mpr.id);
    expect(grid.get(cell.viewportId).display.collections.seg).toBe('hide');
    expect(grid.get(axial.viewportId).display.collections.seg).toBe('view');
  });

  it.each([mpr.id, main3D.id])(
    'leaves a pending layer behind when entering %s from the active source',
    async protocolId => {
      const { grid, protocols, at, panes, pet, displaySetService } = setup();
      Object.assign(pet, { load: jest.fn(), isLoaded: false });
      let finish: () => void;
      displaySetService.load.mockImplementation(
        () =>
          new Promise<void>(resolve => {
            finish = resolve;
          })
      );
      grid.update(at(0), { layers: [{ displaySetId: 'PT5' }] });
      grid.setActiveViewportId(at(0));
      expect(grid.getLoadState(at(0)).status).toBe('loading');
      await new Promise(resolve => setTimeout(resolve, 0));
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

describe('stepping through the series', () => {
  /** The rows of the study browser: a map and two objects on the first series, and another series. */
  function setupSteps() {
    const context = setup();
    const { grid, at, displaySetService, manager } = context;
    const row = displaySetService.getDisplaySetByUID;
    const map = {
      ...row('seg'),
      displaySetInstanceUID: 'map',
      SeriesInstanceUID: 'map-series',
      Modality: 'PMAP',
    };
    const ids = ['CT1', 'map', 'seg', 'rt', 'CT2'];
    displaySetService.getDisplaySetByUID = id => (id === 'map' ? map : row(id)) as never;
    displaySetService.getActiveDisplaySets = () =>
      ids.map(id => displaySetService.getDisplaySetByUID(id));
    displaySetService.resolveReferences = async () => ['CT1'];
    grid.setActiveViewportId(at(0));
    const { actions } = commandsModule({
      servicesManager: manager,
      commandsManager: {},
      extensionManager: {},
    } as never);
    /** What the viewport shows, by how it shows it, after each step. */
    const walk = async (direction: 1 | -1, count: number) => {
      const steps: string[] = [];
      for (let i = 0; i < count; i++) {
        await actions.updateViewportDisplaySet({ direction });
        const { source, opened, layers = [], display } = grid.get(at(0));
        const loaded = display?.collections?.seg === 'edit' ? '+seg' : '';
        steps.push([source, ...layers.map(l => l.displaySetId), opened].filter(Boolean) + loaded);
      }
      return steps;
    };
    return { ...context, walk };
  }

  it('passes a map and what it opens over the same images, in both directions', async () => {
    const { walk } = setupSteps();
    expect(await walk(1, 4)).toEqual(['CT1,map', 'CT1,map,seg', 'CT1,map,rt', 'CT2']);
    expect(await walk(-1, 4)).toEqual(['CT1,rt', 'CT1,seg', 'CT1,map,seg', 'CT1']);
  });

  it('passes a loaded segmentation, which is not `opened`', async () => {
    const { grid, at, walk } = setupSteps();
    await grid.open(at(0), 'seg');
    grid.keepReview(at(0), 'seg', segToEdit);
    expect(await walk(1, 4)).toEqual(['CT1,map+seg', 'CT1,map+seg', 'CT1,map,rt+seg', 'CT2']);
    expect(await walk(-1, 4)).toEqual(['CT1,rt+seg', 'CT1+seg', 'CT1,map+seg', 'CT1+seg']);
  });

  it('goes on from what the reader opened since the last step', async () => {
    const { grid, at, walk } = setupSteps();
    expect(await walk(1, 1)).toEqual(['CT1,map']);
    await grid.open(at(0), 'rt');
    expect(await walk(1, 1)).toEqual(['CT2']);
    await grid.open(at(0), 'CT1');
    expect(await walk(1, 1)).toEqual(['CT1,map']);
  });

  it('goes on from a map that is still loading', async () => {
    const { grid, at, displaySetService, walk } = setupSteps();
    Object.assign(displaySetService.getDisplaySetByUID('map'), { isLoaded: false });
    displaySetService.load.mockImplementation(() => new Promise(() => undefined));
    void walk(1, 1);
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(grid.getLoadState(at(0))).toMatchObject({ status: 'loading', displaySetId: 'map' });
    void walk(1, 1);
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(grid.get(at(0)).opened).toBe('seg');
  });
});

describe('the lifetime of an open object', () => {
  /** The SEG is open in the second cell, and in the MPR of that cell. */
  async function openInMpr() {
    const context = setup();
    const { grid, protocols, at } = context;
    await grid.open(at(1), 'CT1');
    await grid.open(at(1), 'seg');
    grid.setActiveViewportId(at(1));
    const snapshot = grid.captureLayout();
    protocols.toggleProtocol(mpr.id);
    return { ...context, snapshot };
  }

  it('restores an edit made in MPR where it was opened, after a detour to another source, until it is deleted', async () => {
    const { grid, protocols, at, assignment, panes, snapshot } = await openInMpr();
    grid.keepReview(at(0), 'seg', segToEdit);
    for (const pane of panes()) {
      expect(pane.assignment).toMatchObject({ source: 'CT1', display: edited });
    }
    await grid.open(at(0), 'CT4');
    expect(panes().every(({ assignment }) => assignment.source === 'CT4')).toBe(true);
    protocols.toggleProtocol(mpr.id);
    expect(assignment(1)).toMatchObject({ source: 'CT1', display: edited });
    expect(assignment(1).opened).toBeUndefined();

    const editing = grid.captureLayout();
    grid.forgetCollection('seg');
    for (const layout of [editing, snapshot]) {
      grid.restoreLayout(layout);
      expect(assignment(1)).toEqual({ viewportId: at(1), source: 'CT1' });
    }
  });

  it('hides a loaded one in the planes that leave it out, and not in the layout that opened it', async () => {
    const { grid, at, assignment, panes, snapshot } = await openInMpr();
    grid.keepReview(at(0), 'seg', segToEdit);
    for (const { viewportId } of panes().slice(1)) {
      grid.setCollectionAccess(viewportId, 'seg', 'hide');
    }
    const mprLayout = grid.captureLayout();
    grid.restoreLayout(snapshot);
    expect(assignment(1)).toMatchObject({ source: 'CT1', display: edited });
    grid.restoreLayout(mprLayout);
    expect(panes().map(pane => pane.assignment.display.collections.seg)).toEqual([
      'edit',
      'hide',
      'hide',
    ]);
    expect(panes().map(pane => pane.assignment.display.activeSegmentationId)).toEqual([
      'seg',
      undefined,
      undefined,
    ]);
  });

  it.each([false, true])(
    'closes the linked planes when the reader opens their source (one up %s)',
    async oneUp => {
      const { grid, protocols, at, assignment, panes } = setup();
      await grid.open(at(1), 'CT1');
      await grid.open(at(1), 'seg');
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

describe('closing across protocols', () => {
  async function openOnAnotherSeries() {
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
    const { grid, protocols, at, assignment, before, others } = await openOnAnotherSeries();
    protocols.toggleProtocol(mpr.id);
    protocols.toggleProtocol(mpr.id);
    expect(assignment(1)).toMatchObject({ source: 'CT1', opened: 'seg' });
    grid.close(at(1));
    expect(assignment(1)).toEqual(before);
    expect([0, 2, 3].map(assignment)).toEqual(others);
  });

  it('returns the pane to its series when the review was closed in the MPR', async () => {
    const { grid, protocols, at, assignment, panes, before, others } = await openOnAnotherSeries();
    protocols.toggleProtocol(mpr.id);
    expect(panes().map(pane => grid.get(pane.viewportId)?.opened)).toEqual(['seg', 'seg', 'seg']);
    grid.close(at(2));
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
    const { grid, protocols, at, assignment, panes } = await openOnAnotherSeries();
    protocols.toggleProtocol(mpr.id);
    grid.keepReview(at(0));
    protocols.toggleProtocol(mpr.id);
    // The pane stays on the images of the findings, and so do the panes that fit.
    expect(assignment(1)).toMatchObject({
      source: 'CT1',
      display: { collections: { seg: 'view' } },
    });
    expect(grid.get(at(1))?.opened).toBeUndefined();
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
    expect(panes().map(pane => grid.get(pane.viewportId)?.opened)).toEqual([
      'seg',
      undefined,
      undefined,
    ]);
    grid.close(at(0));
    expect(panes().map(pane => pane.assignment)).toEqual(before);
  });
});

describe('report findings across linked MPR panes', () => {
  const view = { initialViewReference: { displaySetId: 'CT2', referencedImageId: 'ct2:7' } };
  const drawn = { collections: { sr: 'edit' }, editing: true, drawTo: 'sr' };

  /** The report is open in the three planes, and `load` loads it to be edited there. */
  async function mprReport({ load = true } = {}) {
    const context = setup(hpMN.id, true);
    const { grid, at, protocols } = context;
    grid.setActiveViewportId(at(0));
    await grid.open(at(0), 'sr', { source: 'CT1' });
    protocols.toggleProtocol(mpr.id);
    if (load) {
      grid.keepReview(at(0), 'sr', { access: 'edit', drawTo: 'sr' });
    }
    return context;
  }

  it('keeps the drawings of every plane going to it, and the view reference on the target', async () => {
    const { grid, at, panes } = await mprReport();
    await grid.open(at(0), 'CT2', { view, collectionId: 'sr' });
    for (const pane of panes()) {
      expect(pane.assignment).toMatchObject({ source: 'CT2', display: drawn });
      expect(pane.assignment.opened).toBeUndefined();
      if (pane.viewportId === at(0)) {
        expect(pane.assignment.view).toMatchObject(view);
      } else {
        expect(pane.assignment.view?.initialViewReference).toBeUndefined();
      }
    }
  });

  it('honors pane visibility when the planes follow a finding onto a different series', async () => {
    const { grid, at, assignment } = await mprReport();
    grid.setCollectionAccess(at(1), 'sr', 'hide');
    grid.setCollectionAccess(at(2), 'default', 'hide');
    const scope = { annotation: { dimensionGroup: 'same' as const } };
    grid.update(at(2), { display: { scope } });
    await grid.open(at(0), 'CT2', { view, collectionId: 'sr' });
    expect(assignment(1).display?.drawTo).toBeUndefined();
    expect(assignment(2).display).toMatchObject({
      collections: { default: 'hide', sr: 'edit' },
      scope,
      drawTo: 'sr',
    });
  });

  it.each(['CT2', 'sr'])(
    'moves the planes of a report that is only open, still read-only, with %s',
    async id => {
      const { grid, at, panes } = await mprReport({ load: false });
      const { reviewId } = grid.getViewportState(at(1));
      expect(reviewId).toBeDefined();
      // A row of the measurement panel, or the arrows of the report.
      await grid.open(
        at(1),
        id,
        id === 'sr' ? { view, source: 'CT2' } : { view, collectionId: 'sr' }
      );
      for (const pane of panes()) {
        expect(pane.reviewId).toBe(reviewId);
        expect(pane.assignment).toMatchObject({
          opened: 'sr',
          source: 'CT2',
          display: { editing: false, collections: { sr: 'view' } },
        });
        expect(pane.assignment.display.drawTo).toBeUndefined();
      }
    }
  );

  it('moves the planes of a loaded report with its arrows', async () => {
    const { grid, at, panes } = await mprReport();
    await grid.open(at(1), 'sr', { view, source: 'CT2' });
    for (const pane of panes()) {
      expect(pane.assignment).toMatchObject({ source: 'CT2', display: drawn });
      expect(pane.assignment.opened).toBeUndefined();
    }
  });
});
