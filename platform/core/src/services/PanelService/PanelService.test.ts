import PanelService from './PanelService';

const id = 'review.panelModule.findings';

function createPanelService() {
  const entry = { id, name: 'findings', component: () => null };
  const manager = {
    getModuleEntry: (key: string) => (key === id ? entry : undefined),
    getModulesByType: jest.fn((type: string) =>
      type === 'panelModule' ? [{ module: [entry] }] : []
    ),
  };
  const service = new PanelService(manager as unknown as AppTypes.ExtensionManager);
  return { entry, manager, service };
}

it('opens a registered panel by id without enumerating other modules', () => {
  const { service, entry, manager } = createPanelService();
  expect(service.getPanelData(id)).toMatchObject({ id, content: entry.component });
  expect(manager.getModulesByType).not.toHaveBeenCalled();
});

it('uses the public panel registry to suggest a similar id', () => {
  const { service, manager } = createPanelService();
  expect(() => service.getPanelData('review.panelModule.finding')).toThrow('Did you mean: ' + id);
  expect(manager.getModulesByType).toHaveBeenCalledWith('panelModule');
});
