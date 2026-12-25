import type React from 'react';
import type { To, NavigateOptions, Location, NavigateFunction } from 'react-router';
import { utils, ExtensionManager, type HotkeysManager } from '@ohif/core';
import type ViewportGrid from '../../components/ViewportGrid';
import loadModules from '../../pluginImports';
import {
  recordRegistrationError,
  surfaceRuntimeExtensionFailures,
} from '../../runtimeExtensionLoader';
import { defaultRouteInit, type StudyDataSource } from './defaultRouteInit';
import { updateAuthServiceAndCleanUrl } from './updateAuthServiceAndCleanUrl';

const { getSplitParam } = utils;

/**
 * The properties that the mode route gives to the `validateModeEntry` hook of a
 * mode, and to the default hook below.
 *
 * `navigate` does nothing after the user leaves the route.
 */
export type ValidateModeEntryProps = {
  studyInstanceUIDs?: string[];
  dataSource: ActiveDataSource;
  navigate: (to: To, options?: NavigateOptions) => void;
  servicesManager: AppTypes.ServicesManager;
  extensionManager: AppTypes.ExtensionManager;
  commandsManager: AppTypes.CommandsManager;
  appConfig: AppTypes.Config;
  query: URLSearchParams;
  signal?: AbortSignal;
};

/**
 * The default `validateModeEntry` hook. It checks that every study in the URL
 * exists in the data source, and it navigates to `/notfoundstudy` when a study
 * is absent or when the query fails.
 *
 * This check moved here from PanelStudyBrowser.tsx so that the check runs in
 * all modes. A mode that does not load its data by StudyInstanceUID replaces
 * this check with its own `validateModeEntry` - see `ModeRoute` below.
 *
 * @param props.studyInstanceUIDs the studies that the URL asks for
 * @param props.dataSource the active data source
 * @param props.navigate navigates away, and does nothing after an unmount
 */
async function validateStudies({
  studyInstanceUIDs,
  dataSource,
  navigate,
  signal,
}: ValidateModeEntryProps) {
  if (!studyInstanceUIDs?.length || !dataSource) {
    return;
  }

  for (const studyInstanceUID of studyInstanceUIDs) {
    if (signal?.aborted) {
      return;
    }
    try {
      const qidoForStudyUID = await dataSource.query.studies.search({
        studyInstanceUid: studyInstanceUID,
      });

      if (!qidoForStudyUID?.length) {
        console.warn('Study not found:', studyInstanceUID);
        navigate('/notfoundstudy');
        return;
      }
    } catch (error) {
      if (signal?.aborted) {
        return;
      }
      console.error('Error validating study:', studyInstanceUID, error);
      navigate('/notfoundstudy');
      return;
    }
  }
}

type ActiveDataSource = StudyDataSource & {
  initialize: (options: { params: object; query: URLSearchParams }) => Promise<unknown>;
  getStudyInstanceUIDs: (options: { params: object; query: URLSearchParams }) => string[];
  query: { studies: { search: (options: { studyInstanceUid: string }) => Promise<unknown[]> } };
};

type Managers = Pick<
  ValidateModeEntryProps,
  'servicesManager' | 'extensionManager' | 'commandsManager'
>;
type ViewerLayout = {
  id: string;
  props: {
    leftPanels?: string[];
    rightPanels?: string[];
    [key: string]: unknown;
  };
};

type ModeInit = Managers & { appConfig: AppTypes.Config };
type EntryHook = (
  options: Managers & {
    hotkeysManager: HotkeysManager;
    studyInstanceUIDs: string[];
    dataSource: ActiveDataSource;
    filters: Record<string, string[]>;
    signal: AbortSignal;
  },
  protocolId?: string | string[],
  stageIndex?: number
) => void | (() => void)[] | Promise<void | (() => void)[]>;

export type ViewerMode = {
  id: string;
  routeName: string;
  extensions: Record<string, string>;
  sopClassHandlers: string[];
  hangingProtocol?: string | string[];
  toolbarButtons?: unknown[];
  toolbarSections?: unknown[];
  toolGroupAdditions?: object;
  modeCustomizations?: string | Record<string, unknown>;
  onModeInit?: (options: ModeInit & { query: URLSearchParams }) => void;
  onModeEnter?: (options: ModeInit) => void;
  onModeExit?: (options: ModeInit) => void;
  onSetupRouteComplete?: (options: Managers) => void;
  validateModeEntry?: (options: ValidateModeEntryProps) => unknown;
  routes: {
    layoutTemplate: (options: {
      location: Location;
      servicesManager: AppTypes.ServicesManager;
      studyInstanceUIDs: string[];
    }) => ViewerLayout | Promise<ViewerLayout>;
    init?: EntryHook;
  }[];
};

export type ModeRouteProps = Managers & {
  mode: ViewerMode;
  hotkeysManager: HotkeysManager;
  dataSourceName?: string;
};

export type RouteEntry = ModeRouteProps & {
  location: Location;
  params: object;
  query: URLSearchParams;
  lowerCaseSearchParams: URLSearchParams;
  appConfig: AppTypes.Config;
  navigate: NavigateFunction;
};

type LayoutComponent = React.ComponentType<
  {
    ViewportGridComp: typeof ViewportGrid;
  } & Record<string, unknown>
>;

export type PreparedRoute = {
  dataSource: ActiveDataSource;
  studyInstanceUIDs: string[];
  layout: ViewerLayout;
  providers: React.ComponentType[];
  layoutComponent: LayoutComponent;
};

export async function prepareRoute(
  entry: RouteEntry,
  signal: AbortSignal
): Promise<PreparedRoute | undefined> {
  const {
    mode,
    location,
    params,
    query,
    lowerCaseSearchParams,
    extensionManager,
    servicesManager,
    commandsManager,
    dataSourceName,
    appConfig,
  } = entry;
  const { customizationService, userAuthenticationService, uiNotificationService, panelService } =
    servicesManager.services;
  mode.onModeInit?.({ servicesManager, extensionManager, commandsManager, appConfig, query });
  const token = lowerCaseSearchParams.get('token');
  if (token) {
    updateAuthServiceAndCleanUrl(token, location, userAuthenticationService);
  }
  if (dataSourceName !== undefined) {
    extensionManager.setActiveDataSource(dataSourceName);
  }

  try {
    const loadedExtensions = await loadModules(Object.keys(mode.extensions));
    for (const extension of loadedExtensions) {
      if (signal.aborted) {
        return;
      }
      if (!extension || extensionManager.getRegisteredExtensionIds().includes(extension.id)) {
        continue;
      }
      try {
        await extensionManager.registerExtension(extension);
      } catch (error) {
        console.error('OHIF extension failed to register', extension.id, error);
        recordRegistrationError(extension.id, error, 'extension');
      }
    }
  } finally {
    if (!signal.aborted) {
      surfaceRuntimeExtensionFailures(uiNotificationService);
    }
  }
  if (signal.aborted) {
    return;
  }
  customizationService.init(extensionManager);
  const dataSource: ActiveDataSource = extensionManager.getActiveDataSourceOrNull();
  if (!dataSource) {
    throw new Error('No active data source for this viewer.');
  }
  await dataSource.initialize({ params, query });
  if (signal.aborted) {
    return;
  }
  const studyInstanceUIDs = dataSource.getStudyInstanceUIDs({ params, query });
  if (!studyInstanceUIDs?.length) {
    return;
  }
  const layout = await mode.routes[0].layoutTemplate({
    location,
    servicesManager,
    studyInstanceUIDs,
  });
  if (signal.aborted) {
    return;
  }
  const { leftPanels = [], rightPanels = [] } = layout.props;
  panelService.reset();
  panelService.addPanels(panelService.PanelPosition.Left, leftPanels, {});
  panelService.addPanels(panelService.PanelPosition.Right, rightPanels, {});
  const layoutModule = extensionManager.getModuleEntry(layout.id) as { component: LayoutComponent };
  const contexts = extensionManager.getModulesByType(ExtensionManager.MODULE_TYPES.CONTEXT) ?? [];
  const providers = contexts.flatMap(({ module }) => module.map(context => context.provider));
  return {
    layout,
    layoutComponent: layoutModule.component,
    providers,
    studyInstanceUIDs,
    dataSource,
  };
}

export function enterRoute(
  entry: RouteEntry,
  prepared: PreparedRoute,
  onError: (error: Error) => void
) {
  const {
    mode,
    servicesManager,
    extensionManager,
    commandsManager,
    appConfig,
    query,
    lowerCaseSearchParams,
    hotkeysManager,
    navigate,
  } = entry;
  const { studyInstanceUIDs, dataSource, layout } = prepared;
  const { displaySetService, hangingProtocolService, customizationService, panelService } =
    servicesManager.services;
  const { sopClassHandlers, hangingProtocol } = mode;
  const route = mode.routes[0];
  const runTimeHangingProtocolId = lowerCaseSearchParams.get('hangingprotocolid');
  const runTimeStageId = lowerCaseSearchParams.get('stageid');
  const controller = new AbortController();
  const { signal } = controller;
  const unsubscriptions: (() => void)[] = [];
  const addCleanup = (subscriptions: void | (() => void)[]) => {
    if (Array.isArray(subscriptions)) {
      if (signal.aborted) {
        subscriptions.forEach(unsubscribe => unsubscribe());
      } else {
        unsubscriptions.push(...subscriptions);
      }
    }
  };
  const navigateIfMounted = (to: To, options?: NavigateOptions) => {
    if (!signal.aborted) {
      navigate(to, options);
    }
  };

  const startModeEntryValidation = () => {
    // `mode.validateModeEntry` replaces the default study check. The hook can
    // be an async function, and the hook can navigate away on its own.
    const validateModeEntry = mode?.validateModeEntry ?? validateStudies;

    // `Promise.resolve` starts the chain, so a hook that throws before the
    // hook returns its promise also gives a rejection, and no rejection
    // stays unhandled.
    Promise.resolve()
      .then(
        () =>
          !signal.aborted &&
          validateModeEntry({
            signal,
            studyInstanceUIDs,
            dataSource,
            navigate: navigateIfMounted,
            servicesManager,
            extensionManager,
            commandsManager,
            appConfig,
            query,
          })
      )
      .catch(e => {
        console.warn('mode entry validation failure', e);
      });
  };

  const setupRouteInit = async () => {
    // TODO: For some reason this is running before the Providers
    // are calling setServiceImplementation
    displaySetService.init(extensionManager, sopClassHandlers);

    extensionManager.onModeEnter();

    // `extensionManager.onModeEnter` resets the customization mode scope via
    // `customizationService.onModeEnter`; the mode scope is then layered
    // bottom-up so the final value of every key is decided by scope
    // precedence (global > mode > default) and application order alone:
    //   1. the mode's own values — its layout panel lists, seeded as the
    //      standard `leftPanels` / `rightPanels` customizations;
    //      its toolbar/tool-group composition, seeded as the plain
    //      `toolbarButtons` / `toolbarSections` / `toolGroupAdditions`
    //      customizations (resolved to concrete definitions later, when the
    //      mode's `onModeEnter` registers the toolbar); and its
    //      `modeCustomizations` block (declared as data on the mode
    //      instance, usually as a customization name registered at default
    //      scope when the mode loaded, so bootstrap/global customizations
    //      can modify the block itself before it is applied);
    //   2. the app config / URL `mode` phase blocks — the general (`*`)
    //      block first, then any block keyed by this mode's id / routeName.
    const { leftPanels = [], rightPanels = [] } = layout.props;
    customizationService.setCustomizations({
      leftPanels,
      rightPanels,
      toolbarButtons: mode.toolbarButtons ?? [],
      toolbarSections: mode.toolbarSections ?? [],
      toolGroupAdditions: mode.toolGroupAdditions ?? {},
    });

    const modeCustomizations =
      typeof mode.modeCustomizations === 'string'
        ? customizationService.getValue<Record<string, unknown>>(mode.modeCustomizations)
        : mode.modeCustomizations;
    if (modeCustomizations) {
      customizationService.setCustomizations(modeCustomizations);
    }
    customizationService.applyModeCustomizations([mode.id, mode.routeName]);

    // Re-apply panels only when customizations changed the lists. When they
    // match the layout, the panels registered in retrieveLayoutData are left
    // in place so ViewerLayout's ResizablePanelsHook keeps the correct sizes
    // from its one-time initial expand.
    const resolvedLeftPanels = customizationService.getValue<string[]>('leftPanels') ?? [];
    const resolvedRightPanels = customizationService.getValue<string[]>('rightPanels') ?? [];
    const panelsChanged =
      JSON.stringify(resolvedLeftPanels) !== JSON.stringify(leftPanels) ||
      JSON.stringify(resolvedRightPanels) !== JSON.stringify(rightPanels);

    if (panelsChanged) {
      panelService.reset();
      panelService.addPanels(panelService.PanelPosition.Left, resolvedLeftPanels, {});
      panelService.addPanels(panelService.PanelPosition.Right, resolvedRightPanels, {});
    }

    // use the URL hangingProtocolId if it exists, otherwise use the one
    // defined in the mode configuration
    const hangingProtocolIdToUse = hangingProtocolService.getProtocolById(runTimeHangingProtocolId)
      ? runTimeHangingProtocolId
      : hangingProtocol;

    // Determine the index of the stageId if the hangingProtocolIdToUse is defined
    const stageIndex =
      runTimeStageId && !Array.isArray(hangingProtocolIdToUse)
        ? hangingProtocolService.getStageIndex(hangingProtocolIdToUse, {
            stageId: runTimeStageId,
          })
        : -1;
    // With no stage, or an unknown stage, the protocol opens its first applicable stage
    const stageIndexToUse = stageIndex >= 0 ? stageIndex : undefined;

    // Sets the active hanging protocols - if hangingProtocol is undefined,
    // resets to default.  Done before the onModeEnter to allow the onModeEnter
    // to perform custom hanging protocol actions
    hangingProtocolService.setActiveProtocolIds(hangingProtocolIdToUse);

    mode.onModeEnter?.({
      servicesManager,
      extensionManager,
      commandsManager,
      appConfig,
    });

    // Move hotkeys setup here, after onModeEnter
    const hotkeys = customizationService.getCustomization('ohif.hotkeyBindings');
    hotkeysManager.setDefaultHotKeys(hotkeys);

    /**
     * The next line should get all the query parameters provided by the URL
     * - except the StudyInstanceUIDs - and create an object called filters
     * used to filtering the study as the user wants otherwise it will return
     * a empty object.
     *
     * Example:
     * const filters = {
     *   seriesInstanceUID: 1.2.276.0.7230010.3.1.3.1791068887.5412.1620253993.114611
     * }
     */

    const filters: Record<string, string[]> = {};
    for (const key of query.keys()) {
      const lower = key.toLowerCase();
      const name =
        lower === 'seriesinstanceuids' || lower === 'seriesinstanceuid' ? 'seriesInstanceUID' : key;
      filters[name] = getSplitParam(lower, query);
    }

    if (route.init) {
      addCleanup(
        await route.init(
          {
            servicesManager,
            extensionManager,
            commandsManager,
            hotkeysManager,
            studyInstanceUIDs,
            dataSource,
            filters,
            signal,
          },
          hangingProtocolIdToUse,
          stageIndexToUse
        )
      );
      if (signal.aborted) {
        return;
      }
    }
    startModeEntryValidation();
    addCleanup(
      await defaultRouteInit(
        { servicesManager, studyInstanceUIDs, dataSource, filters, signal },
        hangingProtocolIdToUse,
        stageIndexToUse
      )
    );
    if (!signal.aborted) {
      mode.onSetupRouteComplete?.({ servicesManager, extensionManager, commandsManager });
    }
  };

  setupRouteInit().catch(error => {
    if (!signal.aborted) {
      onError(error);
    }
  });

  return () => {
    // Give the mode the last chance to persist its state while the services
    // are live. Stop pending work and subscriptions before extensions exit.
    try {
      mode.onModeExit?.({ servicesManager, extensionManager, commandsManager, appConfig });
    } catch (error) {
      console.warn('Mode exit failed', error);
    }
    controller.abort();
    hotkeysManager.destroy();
    for (const unsubscribe of unsubscriptions) {
      try {
        unsubscribe();
      } catch (error) {
        console.warn('Could not remove a route subscription', error);
      }
    }
    extensionManager.onModeExit();
  };
}
