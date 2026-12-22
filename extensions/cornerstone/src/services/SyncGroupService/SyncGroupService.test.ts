/** The service over the real Cornerstone synchronizers, and a grid that keeps the groups. */
import { SynchronizerManager } from '@cornerstonejs/tools';

import SyncGroupService from './SyncGroupService';
import { RENDERING_ENGINE_ID } from '../ViewportService/constants';

const ENGINE = RENDERING_ENGINE_ID;
const VOI = { type: 'voi', id: 'VOI_SYNC', groupBy: 'modality' as const };

type Group = AppTypes.ViewportGrid.SyncGroup | string;

function setup(syncGroups?: Group[]) {
  const displaySets = {
    ct: { Modality: 'CT' },
    pt: { Modality: 'PT' },
    video: { Modality: 'US', viewportType: 'video' },
  };
  const panes = new Map<string, Record<string, any>>();
  /** The Cornerstone viewports, by the source that each one was last asked to show. */
  const live = new Map<string, string>();
  const add = (viewportId: string, source: string, viewportOptions = {}, mounted = true) => {
    panes.set(viewportId, { viewportId, viewportOptions, assignment: { viewportId, source } });
    if (mounted) {
      live.set(viewportId, source);
    }
  };
  add('a', 'ct', { syncGroups });
  const update = jest.fn((viewportId: string, { syncGroups }: { syncGroups: Group[] }) => {
    const pane = panes.get(viewportId);
    panes.set(viewportId, {
      ...pane,
      viewportOptions: { ...pane.viewportOptions, syncGroups },
    });
  });
  const service = new SyncGroupService({
    services: {
      cornerstoneViewportService: {
        getCornerstoneViewport: (id: string) =>
          live.has(id) ? { renderingEngineId: ENGINE } : null,
        getRenderState: (id: string) =>
          live.has(id) ? { requested: { source: live.get(id) } } : undefined,
      },
      displaySetService: { getDisplaySetByUID: (id: string) => displaySets[id] },
      viewportGridService: {
        getState: () => ({ viewports: new Map([...panes].filter(([id]) => live.has(id))) }),
        getLayoutState: () => ({ viewports: panes }),
        update,
      },
    },
  } as unknown as AppTypes.ServicesManager);
  /** What the grid keeps for a viewport, which its next mount applies. */
  const kept = (viewportId = 'a') => panes.get(viewportId).viewportOptions.syncGroups;
  /** The synchronizers that a viewport is in now. */
  const joined = (viewportId = 'a') =>
    service.getSynchronizersForViewport(viewportId).map(synchronizer => synchronizer.id);

  return { service, add, live, update, kept, joined };
}

let current: ReturnType<typeof setup>;
const start = (syncGroups?: Group[]) => (current = setup(syncGroups));

afterEach(() => {
  current?.service.destroy();
  SynchronizerManager.destroy();
});

describe('a change of a viewport in the grid lasts', () => {
  it('joins a group now and keeps it with the groups that the viewport had', () => {
    const { service, kept, joined } = start(['zoomPan']);
    const group = { type: 'zoomPan', id: 'compare', source: true, target: true };

    service.addViewportToSyncGroup('a', ENGINE, group);

    expect(joined()).toEqual(['compare']);
    expect(kept()).toEqual(['zoomPan', group]);
  });

  it('takes one group or several, by name or by object, and nothing', () => {
    const { service, kept, joined, update } = start();

    service.addViewportToSyncGroup('a', ENGINE);
    expect(update).not.toHaveBeenCalled();

    service.addViewportToSyncGroup('a', ENGINE, ['zoomPan', { type: 'imageSlice' }]);
    expect(joined()).toEqual(['zoomPan', 'imageSlice']);
    expect(kept()).toEqual(['zoomPan', { type: 'imageSlice' }]);
  });

  it('keeps each viewport its own group when a caller fills one object for all of them', () => {
    const { service, add, kept } = start();
    add('b', 'pt');
    const group = { type: 'voi', id: '' };
    for (const viewportId of ['a', 'b']) {
      group.id = `windows_${viewportId}`;
      service.addViewportToSyncGroup(viewportId, ENGINE, group);
    }
    expect([kept('a'), kept('b')]).toEqual([
      [{ type: 'voi', id: 'windows_a' }],
      [{ type: 'voi', id: 'windows_b' }],
    ]);
  });

  it('leaves one group, and then all of them', () => {
    const { service, kept, joined } = start();
    service.addViewportToSyncGroup('a', ENGINE, ['zoomPan', 'imageSlice', 'cameraPosition']);

    service.removeViewportFromSyncGroup('a', ENGINE, 'imageSlice');
    expect(joined()).toEqual(['zoomPan', 'cameraPosition']);
    expect(kept()).toEqual(['zoomPan', 'cameraPosition']);

    service.removeViewportFromSyncGroup('a', ENGINE);
    expect(joined()).toEqual([]);
    expect(kept()).toEqual([]);
  });

  it('leaves the grid alone when the viewport is not in the group', () => {
    const { service, update } = start(['zoomPan']);
    service.removeViewportFromSyncGroup('a', ENGINE, 'imageSlice');
    expect(update).not.toHaveBeenCalled();
  });

  it('adds up the roles of a group, as its synchronizer does, and takes the last options', () => {
    const { service, kept } = start();
    const group = { type: 'voi', id: 'windows' };
    service.addViewportToSyncGroup('a', ENGINE, { ...group, target: false });
    expect(kept()).toEqual([{ ...group, target: false }]);

    const options = { syncInvertState: false };
    service.addViewportToSyncGroup('a', ENGINE, { ...group, source: false, options });

    const synchronizer = SynchronizerManager.getSynchronizer('windows');
    expect(synchronizer.hasSourceViewport(ENGINE, 'a')).toBe(true);
    expect(synchronizer.hasTargetViewport(ENGINE, 'a')).toBe(true);
    expect(synchronizer.getOptions('a', ENGINE)).toEqual(options);
    expect(kept()).toEqual([{ ...group, source: true, target: true, options }]);
  });

  it('keeps the record of a group that is added again as it is', () => {
    const { service, kept } = start(['zoomPan']);
    service.addViewportToSyncGroup('a', ENGINE, { type: 'zoomPan', source: true, target: true });
    // Another object would make the host leave the group and join it again.
    expect(kept()).toEqual(['zoomPan']);
  });

  it('keeps a group for a viewport that is not mounted yet, and lets the mount join it', () => {
    const { service, add, kept } = start();
    add('later', 'ct', {}, false);
    service.addViewportToSyncGroup('later', ENGINE, 'zoomPan');
    expect(kept('later')).toEqual(['zoomPan']);
    expect(SynchronizerManager.getSynchronizer('zoomPan')).toBeUndefined();
  });

  it('reaches a viewport that a one-up view hides', () => {
    const { service, live, kept } = start(['zoomPan', 'imageSlice']);
    live.delete('a');
    service.removeViewportFromSyncGroup('a', ENGINE, 'zoomPan');
    expect(kept()).toEqual(['imageSlice']);
  });

  it('keeps nothing when Cornerstone refuses the group', () => {
    const { service, kept } = start();
    service.addViewportToSyncGroup('a', ENGINE, { type: 'zoomPan', id: 'mine' });
    expect(() => service.addViewportToSyncGroup('a', ENGINE, { type: 'voi', id: 'mine' })).toThrow(
      /already in use/
    );
    expect(kept()).toEqual([{ type: 'zoomPan', id: 'mine' }]);
  });
});

describe('a group by modality', () => {
  it('leaves by the id of its synchronizer, as the VOI toggle of 3.14 asks', () => {
    const { service, kept, joined } = start([VOI, 'zoomPan']);
    // What the mount of a CT does.
    service.connectViewport('a', ENGINE, [{ ...VOI, id: 'VOI_SYNC_CT' }, 'zoomPan']);

    const [voi] = service.getSynchronizersForViewport('a');
    expect(voi.id).toBe('VOI_SYNC_CT');
    service.removeViewportFromSyncGroup('a', ENGINE, voi.id);

    expect(joined()).toEqual(['zoomPan']);
    expect(kept()).toEqual(['zoomPan']);
  });

  it('leaves by the id that the layout has too', () => {
    const { service, kept, joined } = start([VOI]);
    service.connectViewport('a', ENGINE, [{ ...VOI, id: 'VOI_SYNC_CT' }]);
    service.removeViewportFromSyncGroup('a', ENGINE, 'VOI_SYNC');
    expect(joined()).toEqual([]);
    expect(kept()).toEqual([]);
  });

  it('is not left with a group whose id only starts the same', () => {
    const { service, kept } = start([VOI, { type: 'voi', id: 'VOI_SYNC_mine' }]);
    service.removeViewportFromSyncGroup('a', ENGINE, 'VOI_SYNC_mine');
    expect(kept()).toEqual([VOI]);
  });

  it('uses the source on screen while another series opens', () => {
    const { service, add, live, kept, joined } = start();
    add('b', 'pt', { syncGroups: [VOI] });
    // The grid has the PET already, the viewport is still in the group of the CT.
    live.set('b', 'ct');
    service.connectViewport('b', ENGINE, [{ ...VOI, id: 'VOI_SYNC_CT' }]);

    service.removeViewportFromSyncGroup('b', ENGINE, 'VOI_SYNC_CT');
    expect(joined('b')).toEqual([]);
    expect(kept('b')).toEqual([]);
  });

  it('joins the synchronizer of the modality, and is not kept twice under its id', () => {
    const { service, add, kept, joined } = start();
    service.addViewportToSyncGroup('a', ENGINE, VOI);
    expect(joined()).toEqual(['VOI_SYNC_CT']);
    service.addViewportToSyncGroup('a', ENGINE, { type: 'voi', id: 'VOI_SYNC_CT' });
    expect(kept()).toEqual([VOI]);

    // A viewport that has no window to share stays out until its series changes.
    add('v', 'video');
    service.addViewportToSyncGroup('v', ENGINE, VOI);
    expect(joined('v')).toEqual([]);
    expect(kept('v')).toEqual([VOI]);
  });
});

describe('a viewport that the grid does not have', () => {
  it.each([
    ['a viewport of a plugin', 'popup', ENGINE],
    ['the same id in another rendering engine', 'a', 'pluginEngine'],
  ])('joins and leaves only its synchronizers: %s', (_name, viewportId, engineId) => {
    const { service, update } = start(['zoomPan']);
    service.addViewportToSyncGroup(viewportId, engineId, 'zoomPan');
    const synchronizer = SynchronizerManager.getSynchronizer('zoomPan');
    expect(synchronizer.hasSourceViewport(engineId, viewportId)).toBe(true);

    service.removeViewportFromSyncGroup(viewportId, engineId, 'zoomPan');
    // Its last viewport left, so the synchronizer went.
    expect(SynchronizerManager.getSynchronizer('zoomPan')).toBeUndefined();
    expect(update).not.toHaveBeenCalled();
  });
});

it('connects and disconnects a mounted viewport without a change of what the grid keeps', () => {
  const { service, update, joined } = start(['zoomPan']);
  service.connectViewport('a', ENGINE, ['zoomPan', 'imageSlice']);
  expect(joined()).toEqual(['zoomPan', 'imageSlice']);
  service.disconnectViewport('a', ENGINE, 'zoomPan');
  expect(joined()).toEqual(['imageSlice']);
  service.disconnectViewport('a', ENGINE);
  expect(joined()).toEqual([]);
  expect(update).not.toHaveBeenCalled();
});
