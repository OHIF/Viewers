import { CommandsManager } from '../classes/CommandsManager';
import { MultiMonitorService } from './MultiMonitorService';

const screenAPI = window as Window & {
  multimonitor?: unknown;
  getScreenDetails?: ReturnType<typeof jest.fn>;
  commandsManager?: unknown;
};
const manager = Object.assign(new CommandsManager(), { runAsync: jest.fn() });
const setup = (screenNumber = 0) => {
  window.history.replaceState({}, '', '/viewer?multimonitor=split&screenNumber=' + screenNumber);
  const service = new MultiMonitorService(
    [
      {
        test: ({ multimonitor }) => multimonitor === 'split',
        screens: [
          { id: 'current', screen: null, location: { width: 0.5 } },
          { id: 'right', screen: 1, location: { width: 0.5, left: 0.5 } },
        ],
      },
    ],
    manager
  );
  service.setBasePath();
  return service;
};
const existingManager = screenAPI.commandsManager;
const originalName = window.name;

afterEach(() => {
  delete screenAPI.multimonitor;
  delete screenAPI.getScreenDetails;
  screenAPI.commandsManager = existingManager;
  window.name = originalName;
  window.history.replaceState({}, '', '/');
  jest.restoreAllMocks();
});

it('leaves the viewer commands manager alone and does not open a window without a matching layout', async () => {
  screenAPI.commandsManager = manager;
  window.history.replaceState({}, '', '/viewer?launchAll');
  const open = jest.spyOn(window, 'open').mockReturnValue(null);
  const service = new MultiMonitorService(undefined, manager);
  expect(screenAPI.commandsManager).toBe(manager);
  expect(service.numberOfScreens).toBe(1);
  expect(service.isMultimonitor).toBe(false);
  service.onModeEnter();
  expect(await service.launchWindow('study')).toBeUndefined();
  expect(open).not.toHaveBeenCalled();
});

function openedWindow() {
  const child = {
    location: { href: 'about:blank' },
    document: { readyState: 'complete' },
    multimonitor: { commandsManager: manager },
  };
  const open = jest.spyOn(window, 'open').mockReturnValue(child as unknown as Window);
  return { open, child };
}

it.each([
  [false, 1],
  [true, 1],
  [false, -1],
] as const)(
  'launches on the current screen when screen details are unavailable (denied %s, delta %s)',
  async (denied, delta) => {
    if (denied) {
      screenAPI.getScreenDetails = jest.fn().mockRejectedValue(new Error('denied'));
    }
    const { open, child } = openedWindow();
    const service = setup();
    expect(await service.launchWindow('example', delta)).toBe(child);
    expect(open).toHaveBeenLastCalledWith(
      expect.stringContaining('multimonitor=split&screenNumber=1#StudyInstanceUIDs=example'),
      'right',
      expect.stringContaining('screenX=')
    );
    await service.run(delta, 'jump', { index: 4 });
    expect(manager.runAsync).toHaveBeenCalledWith('jump', { index: 4 });
  }
);

it.each([
  [0, 1, 'right', 'screenX=-900,screenY=12,width=900,height=1200,'],
  [1, 0, 'current', 'screenX=20,screenY=40,width=800,height=900,'],
])(
  'uses the requested screen or current screen for a split window starting at %i',
  async (from, to, id, features) => {
    const { open } = openedWindow();
    screenAPI.getScreenDetails = jest.fn().mockResolvedValue({
      screens: [
        { width: 200, height: 200 },
        { width: 1800, height: 1200, availLeft: -1800, availTop: 12 },
      ],
      currentScreen: { width: 1600, height: 900, availLeft: 20, availTop: 40 },
    });
    await setup(from).getWindow(to);
    expect(open).toHaveBeenLastCalledWith(expect.any(String), id, features);
  }
);
