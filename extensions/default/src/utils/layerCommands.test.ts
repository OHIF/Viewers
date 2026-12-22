import { layerCommands } from './layerCommands';

function setup() {
  let assignment: AppTypes.ViewportGrid.PaneAssignment = {
    viewportId: 'a',
    source: 'ct',
    view: { orientation: 'coronal' },
    layers: [{ displaySetId: 'pt' }, { displaySetId: 'dose' }],
    display: { collections: { default: 'edit', original: 'view', work: 'edit' }, drawTo: 'work' },
  };
  const grid = {
    getActiveViewportId: () => 'a',
    getAssignment: () => assignment,
    getOpenRole: id => (['original', 'seg'].includes(id) ? 'collection' : 'source'),
    setCollectionAccess: jest.fn(),
    unshareCollection: jest.fn(),
    isEligible: id => id !== 'unrelated',
    open: jest.fn(async (_pane, id) => {
      assignment = { ...assignment, opened: id };
      return { status: 'opened' };
    }),
    setAssignments: jest.fn(([pane]) => (assignment = pane)),
  };
  const actions = layerCommands({
    viewportGridService: grid,
    customizationService: {
      getCustomization: () => ({ defaultSettings: { PT: { colormap: 'Hot', opacity: 0 } } }),
    },
    displaySetService: {
      getDisplaySetByUID: id => ({ displaySetInstanceUID: id, Modality: 'PT' }),
    },
    uiNotificationService: { show: jest.fn() },
  } as never);
  return { actions, grid };
}

it('replaces one scalar layer in a single assignment, preserving view, layer order, and the drawing destination', async () => {
  const { actions, grid } = setup();
  const before = grid.getAssignment();
  await actions.addDisplaySetAsLayer({ displaySetInstanceUID: 'new', replace: 'pt' });
  expect(grid.setAssignments).toHaveBeenCalledTimes(1);
  expect(grid.getAssignment()).toEqual({
    ...before,
    layers: [
      { displaySetId: 'new', appearance: { colormap: { name: 'Hot' }, opacity: 0 } },
      { displaySetId: 'dose' },
    ],
  });
});

it('cannot remove the source, change an unrelated source or replace a stale menu row', async () => {
  const { actions, grid } = setup();
  actions.removeDisplaySetLayer({ displaySetInstanceUID: 'ct' });
  await actions.addDisplaySetAsLayer({ displaySetInstanceUID: 'unrelated' });
  await actions.addDisplaySetAsLayer({ displaySetInstanceUID: 'pt' });
  await actions.addDisplaySetAsLayer({ displaySetInstanceUID: 'new', replace: 'obsolete' });
  expect(grid.setAssignments).not.toHaveBeenCalled();
});

it('shares review collections on compatible sources without navigating and hides the predecessor after success', async () => {
  const { actions, grid } = setup();
  await actions.addDisplaySetAsLayer({ displaySetInstanceUID: 'seg', replace: 'original' });
  expect(grid.open).toHaveBeenCalledWith('a', 'seg', {
    source: 'ct',
    share: 'compatible',
    view: { orientation: 'coronal' },
    access: 'view',
    editing: true,
  });
  expect(grid.setCollectionAccess).toHaveBeenCalledWith('a', 'original', 'hide');
  expect(grid.unshareCollection).toHaveBeenCalledWith('original');
  expect(grid.setAssignments).not.toHaveBeenCalled();
});

it('never removes the previous finding if the load fails or another open wins', async () => {
  const { actions, grid } = setup();
  for (const status of ['failed', 'aborted', 'rejected']) {
    grid.open.mockResolvedValueOnce({ status });
    await actions.addDisplaySetAsLayer({ displaySetInstanceUID: 'seg', replace: 'original' });
  }
  expect(grid.setCollectionAccess).not.toHaveBeenCalled();
});
