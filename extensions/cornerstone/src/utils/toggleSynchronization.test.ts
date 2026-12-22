import { toggleSynchronization } from './toggleSynchronization';

function makeGrid() {
  const sets = {
    ct: { Modality: 'CT' },
    pt: { Modality: 'PT' },
    video: { Modality: 'US', viewportType: 'video' },
  };
  const panes = new Map();
  const add = (viewportId, source, viewportOptions = {}, layers = []) =>
    panes.set(viewportId, {
      viewportId,
      viewportOptions,
      assignment: source && { viewportId, source, layers },
    });
  add('a', 'ct', { syncGroups: ['zoomPan'] });
  add('b', 'pt');
  add('c', 'ct', {}, [{ displaySetId: 'pt' }]);
  add('d', 'ct', { viewportType: 'volume3d' });
  add('video', 'video');
  add('empty', undefined);
  const setSyncGroups = jest.fn(changes => {
    for (const { viewportId, syncGroups } of changes) {
      panes.get(viewportId).viewportOptions.syncGroups = syncGroups;
    }
  });
  const services = {
    viewportGridService: { getState: () => ({ viewports: panes }), setSyncGroups },
    displaySetService: { getDisplaySetByUID: id => sets[id] },
  } as unknown as AppTypes.Services;
  return { services, setSyncGroups, panes };
}

describe('layout synchronization', () => {
  it('joins unmounted planar panes by source modality and preserves other group types', () => {
    const { services, setSyncGroups } = makeGrid();
    toggleSynchronization(services, { type: 'voi' });
    const ct = { type: 'voi', id: 'VOI_SYNC', groupBy: 'modality' };
    expect(setSyncGroups).toHaveBeenCalledWith([
      { viewportId: 'a', syncGroups: ['zoomPan', ct] },
      { viewportId: 'b', syncGroups: [{ type: 'voi', id: 'VOI_SYNC', groupBy: 'modality' }] },
      { viewportId: 'c', syncGroups: [ct] },
    ]);
    toggleSynchronization(services, { type: 'voi' });
    expect(setSyncGroups).toHaveBeenLastCalledWith([
      { viewportId: 'a', syncGroups: ['zoomPan'] },
      { viewportId: 'b', syncGroups: [] },
      { viewportId: 'c', syncGroups: [] },
    ]);
  });

  it('handles a partial membership and leaves unrelated groups intact', () => {
    const { services, setSyncGroups } = makeGrid();
    const type = 'imageSlice';
    toggleSynchronization(services, { type, viewportIds: ['b'], syncId: 'compare' });
    expect(setSyncGroups).toHaveBeenCalledWith([
      { viewportId: 'b', syncGroups: [{ type, id: 'compare' }] },
    ]);
    toggleSynchronization(services, { type, syncId: 'compare', viewportIds: ['a', 'b'] });
    expect(setSyncGroups).toHaveBeenLastCalledWith([
      { viewportId: 'a', syncGroups: ['zoomPan'] },
      { viewportId: 'b', syncGroups: [] },
    ]);
  });

  it('ignores empty grids, absent sources and specialized panes', () => {
    const { services, setSyncGroups, panes } = makeGrid();
    toggleSynchronization(services, {
      type: 'imageSlice',
      viewportIds: ['missing', 'd', 'video', 'empty'],
    });
    panes.clear();
    toggleSynchronization(services, { type: 'voi' });
    expect(setSyncGroups).not.toHaveBeenCalled();
  });
});
