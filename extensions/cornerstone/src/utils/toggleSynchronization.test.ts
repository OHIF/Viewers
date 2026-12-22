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
  const update = jest.fn((viewportId, { syncGroups }) => {
    panes.get(viewportId).viewportOptions.syncGroups = syncGroups;
  });
  const services = {
    viewportGridService: { getState: () => ({ viewports: panes }), update },
    displaySetService: { getDisplaySetByUID: id => sets[id] },
  } as unknown as AppTypes.Services;
  return { services, update, panes };
}

describe('layout synchronization', () => {
  it('joins unmounted planar panes by source modality and preserves other group types', () => {
    const { services, update } = makeGrid();
    toggleSynchronization(services, { type: 'voi' });
    const voi = { type: 'voi', id: 'VOI_SYNC', groupBy: 'modality' };
    expect(update.mock.calls).toEqual([
      ['a', { syncGroups: ['zoomPan', voi] }],
      ['b', { syncGroups: [voi] }],
      ['c', { syncGroups: [voi] }],
    ]);
    update.mockClear();
    toggleSynchronization(services, { type: 'voi' });
    expect(update.mock.calls).toEqual([
      ['a', { syncGroups: ['zoomPan'] }],
      ['b', { syncGroups: [] }],
      ['c', { syncGroups: [] }],
    ]);
  });

  it('handles a partial membership and leaves unrelated groups intact', () => {
    const { services, update } = makeGrid();
    const type = 'imageSlice';
    toggleSynchronization(services, { type, viewportIds: ['b'], syncId: 'compare' });
    expect(update.mock.calls).toEqual([['b', { syncGroups: [{ type, id: 'compare' }] }]]);
    update.mockClear();
    toggleSynchronization(services, { type, syncId: 'compare', viewportIds: ['a', 'b'] });
    expect(update.mock.calls).toEqual([
      ['a', { syncGroups: ['zoomPan'] }],
      ['b', { syncGroups: [] }],
    ]);
  });

  it('ignores empty grids, absent sources and specialized panes', () => {
    const { services, update, panes } = makeGrid();
    toggleSynchronization(services, {
      type: 'imageSlice',
      viewportIds: ['missing', 'd', 'video', 'empty'],
    });
    panes.clear();
    toggleSynchronization(services, { type: 'voi' });
    expect(update).not.toHaveBeenCalled();
  });
});
