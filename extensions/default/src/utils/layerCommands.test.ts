import { layerCommands } from './layerCommands';

function setup(resolveOpen?: () => string) {
  let shown: AppTypes.ViewportGrid.ViewportContent = {
    viewportId: 'a',
    source: 'ct',
    view: { orientation: 'coronal' },
    layers: [{ displaySetId: 'pt' }, { displaySetId: 'dose' }],
    display: { collections: { default: 'edit', loaded: 'edit' }, drawTo: 'loaded' },
  };
  const grid = {
    getActiveViewportId: () => 'a',
    get: () => shown,
    getOpenRole: id =>
      ['loaded', 'seg'].includes(id) ? 'collection' : id === 'map' ? 'layer' : 'source',
    setCollectionAccess: jest.fn(),
    isEligible: id => id !== 'unrelated',
    open: jest.fn(async () => ({ status: 'opened' })),
    update: jest.fn((_viewportId, changes) => {
      shown = { ...shown, ...changes };
    }),
  };
  const uiNotificationService = { show: jest.fn() };
  const actions = layerCommands({
    viewportGridService: grid,
    customizationService: {
      getCustomization: () => ({ defaultSettings: { PT: { colormap: 'Hot', opacity: 0 } } }),
    },
    displaySetService: {
      getDisplaySetByUID: id => ({ displaySetInstanceUID: id, Modality: 'PT', resolveOpen }),
    },
    uiNotificationService,
  } as never);
  return { actions, grid, uiNotificationService };
}

const added = { displaySetId: 'new', appearance: { colormap: { name: 'Hot' }, opacity: 0 } };

it('changes only the layers of the viewport, in their order', async () => {
  const { actions, grid } = setup();
  await actions.addDisplaySetAsLayer({ displaySetInstanceUID: 'new', replace: 'pt' });
  await actions.addDisplaySetAsLayer({ displaySetInstanceUID: 'pt' });
  actions.removeDisplaySetLayer({ displaySetInstanceUID: 'dose' });
  const pt = { ...added, displaySetId: 'pt' };
  expect(grid.update.mock.calls).toEqual([
    ['a', { layers: [added, { displaySetId: 'dose' }] }],
    ['a', { layers: [added, { displaySetId: 'dose' }, pt] }],
    ['a', { layers: [added, pt] }],
  ]);
  expect(grid.open).not.toHaveBeenCalled();
});

it('cannot remove the source, change an unrelated source or replace a stale menu row', async () => {
  const { actions, grid } = setup();
  actions.removeDisplaySetLayer({ displaySetInstanceUID: 'ct' });
  actions.removeDisplaySetLayer({ displaySetInstanceUID: 'obsolete' });
  await actions.addDisplaySetAsLayer({ displaySetInstanceUID: 'unrelated' });
  await actions.addDisplaySetAsLayer({ displaySetInstanceUID: 'pt' });
  await actions.addDisplaySetAsLayer({ displaySetInstanceUID: 'new', replace: 'obsolete' });
  expect(grid.update).not.toHaveBeenCalled();
  expect(grid.setCollectionAccess).not.toHaveBeenCalled();
});

it.each(['seg', 'map'])(
  'adds a %s to the viewport alone without navigating, and hides the predecessor there after success',
  async id => {
    const { actions, grid } = setup();
    await actions.addDisplaySetAsLayer({ displaySetInstanceUID: id, replace: 'loaded' });
    expect(grid.open).toHaveBeenCalledWith('a', id, {
      add: true,
      source: 'ct',
      view: { orientation: 'coronal' },
    });
    expect(grid.setCollectionAccess.mock.calls).toEqual([['a', 'loaded', 'hide']]);
    expect(grid.update).not.toHaveBeenCalled();
  }
);

it('keeps the loaded overlay when the replacement is another revision of it', async () => {
  const { actions, grid } = setup(() => 'loaded');
  await actions.addDisplaySetAsLayer({ displaySetInstanceUID: 'seg', replace: 'loaded' });
  expect(grid.setCollectionAccess).not.toHaveBeenCalled();
  expect(grid.update).not.toHaveBeenCalled();
});

it('never removes the previous finding if the load fails or another open wins, and leaves the message to the grid', async () => {
  const { actions, grid, uiNotificationService } = setup();
  for (const status of ['failed', 'aborted', 'rejected', 'ambiguous']) {
    grid.open.mockResolvedValueOnce({ status });
    await actions.addDisplaySetAsLayer({ displaySetInstanceUID: 'seg', replace: 'loaded' });
  }
  expect(grid.setCollectionAccess).not.toHaveBeenCalled();
  expect(uiNotificationService.show).not.toHaveBeenCalled();
});
