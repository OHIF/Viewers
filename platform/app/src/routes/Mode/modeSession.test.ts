import { defaultRouteInit } from './defaultRouteInit';
import { enterRoute, prepareRoute, type RouteEntry, type PreparedRoute } from './modeSession';

jest.mock('@ohif/core', () => ({
  ExtensionManager: { MODULE_TYPES: { CONTEXT: 'contextModule' } },
  utils: { getSplitParam: (key, query) => query.getAll(key) },
}));
// The viewer build generates pluginImports.js. Unit tests run before that build.
jest.mock('../../pluginImports', () => ({ __esModule: true, default: async () => [] }), {
  virtual: true,
});
jest.mock('../../runtimeExtensionLoader', () => ({
  surfaceRuntimeExtensionFailures: jest.fn(),
  recordRegistrationError: jest.fn(),
}));
jest.mock('./defaultRouteInit', () => ({ defaultRouteInit: jest.fn() }));

function pending<T>() {
  let resolve: (value: T) => void;
  const promise = new Promise<T>(fulfill => {
    resolve = fulfill;
  });
  return { promise, finish: (value: T) => resolve(value) };
}

function setup() {
  const dataSource = {
    initialize: jest.fn(),
    getStudyInstanceUIDs: jest.fn(() => ['study']),
  };
  const layout = { id: 'layout', props: {} };
  const entry = {
    mode: {
      id: 'mode',
      routeName: 'viewer',
      extensions: {},
      routes: [{ layoutTemplate: jest.fn(() => layout) }],
      onModeEnter: jest.fn(),
      onModeExit: jest.fn(),
      onSetupRouteComplete: jest.fn(),
      validateModeEntry: jest.fn(),
    },
    extensionManager: {
      getActiveDataSourceOrNull: () => dataSource,
      getModuleEntry: () => ({ component: () => null }),
      getModulesByType: () => [],
      onModeEnter: jest.fn(),
      onModeExit: jest.fn(),
    },
    servicesManager: {
      services: {
        customizationService: {
          init: jest.fn(),
          setCustomizations: jest.fn(),
          getCustomization: jest.fn(),
          getValue: jest.fn(),
          applyModeCustomizations: jest.fn(),
        },
        hangingProtocolService: { getProtocolById: jest.fn(), setActiveProtocolIds: jest.fn() },
        displaySetService: { init: jest.fn() },
        panelService: { reset: jest.fn(), addPanels: jest.fn(), PanelPosition: {} },
      },
    },
    hotkeysManager: { setDefaultHotKeys: jest.fn(), destroy: jest.fn() },
    query: new URLSearchParams(),
    lowerCaseSearchParams: new URLSearchParams(),
    navigate: jest.fn(),
  } as unknown as RouteEntry;
  const prepared = { studyInstanceUIDs: ['study'], dataSource, layout } as unknown as PreparedRoute;
  return { entry, prepared, dataSource };
}

beforeEach(() => {
  (defaultRouteInit as jest.Mock).mockReset().mockResolvedValue([]);
});

it('discards the old layout when the data source finishes initializing after exit', async () => {
  const { entry, dataSource } = setup();
  const controller = new AbortController();
  const started = pending<void>();
  const old = pending<void>();
  dataSource.initialize.mockImplementation(() => {
    started.finish();
    return old.promise;
  });
  const first = prepareRoute(entry, controller.signal);
  await started.promise;
  controller.abort();
  const next = setup();
  await expect(prepareRoute(next.entry, new AbortController().signal)).resolves.toMatchObject({
    studyInstanceUIDs: ['study'],
  });
  old.finish();
  await expect(first).resolves.toBeUndefined();
  expect(dataSource.getStudyInstanceUIDs).not.toHaveBeenCalled();
  expect(entry.servicesManager.services.panelService.reset).not.toHaveBeenCalled();
});

it('releases a late custom subscription and never starts the departed study', async () => {
  const { entry, prepared } = setup();
  const init = pending<(() => void)[]>();
  const dispose = jest.fn();
  const reportError = jest.fn();
  entry.mode.routes[0].init = () => init.promise;
  const exit = enterRoute(entry, prepared, reportError);
  expect(entry.mode.onModeEnter).toHaveBeenCalledTimes(1);
  exit();
  init.finish([dispose]);
  await init.promise;
  expect(dispose).toHaveBeenCalledTimes(1);
  expect(defaultRouteInit).not.toHaveBeenCalled();
  expect(entry.mode.validateModeEntry).not.toHaveBeenCalled();
  expect(entry.mode.onSetupRouteComplete).not.toHaveBeenCalled();
  expect(reportError).not.toHaveBeenCalled();
});

it('cancels validation navigation, aborts outstanding metadata and keeps both cleanup lists', async () => {
  const { entry, prepared } = setup();
  const validate = pending<Parameters<typeof entry.mode.validateModeEntry>[0]>();
  const metadata = pending<(() => void)[]>();
  const defaultDispose = jest.fn();
  const customDispose = jest.fn();
  entry.mode.validateModeEntry = validation => validate.finish(validation);
  entry.mode.routes[0].init = () => [customDispose];
  (defaultRouteInit as jest.Mock).mockReturnValueOnce(metadata.promise);
  const exit = enterRoute(entry, prepared, jest.fn());
  const validation = await validate.promise;
  expect(validation.signal.aborted).toBe(false);
  exit();
  expect(validation.signal.aborted).toBe(true);
  expect((defaultRouteInit as jest.Mock).mock.calls[0][0].signal).toBe(validation.signal);
  validation.navigate('/notfoundstudy');
  expect(entry.navigate).not.toHaveBeenCalled();
  expect(customDispose).toHaveBeenCalledTimes(1);
  metadata.finish([defaultDispose]);
  await metadata.promise;
  expect(defaultDispose).toHaveBeenCalledTimes(1);
  expect(entry.mode.onSetupRouteComplete).not.toHaveBeenCalled();
});

it('only completes a live route and cleans up both hooks on exit', async () => {
  const { entry, prepared } = setup();
  const ready = pending<void>();
  const customDispose = jest.fn();
  const defaultDispose = jest.fn();
  entry.mode.onSetupRouteComplete = () => ready.finish();
  entry.mode.routes[0].init = () => [customDispose];
  (defaultRouteInit as jest.Mock).mockResolvedValueOnce([defaultDispose]);
  const exit = enterRoute(entry, prepared, jest.fn());
  await ready.promise;
  expect(customDispose).not.toHaveBeenCalled();
  expect(defaultDispose).not.toHaveBeenCalled();
  exit();
  expect(customDispose).toHaveBeenCalledTimes(1);
  expect(defaultDispose).toHaveBeenCalledTimes(1);
  expect(entry.extensionManager.onModeExit).toHaveBeenCalledTimes(1);
});
