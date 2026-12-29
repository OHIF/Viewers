// External

import React, { useEffect, useState } from 'react';
import i18n from '@ohif/i18n';
import { I18nextProvider } from 'react-i18next';
import { createBrowserRouter, Outlet, RouterProvider } from 'react-router-dom';

import Compose from './routes/Mode/Compose';
import {
  ExtensionManager,
  CommandsManager,
  HotkeysManager,
  ServiceProvidersManager,
  SystemContextProvider,
  ViewportElementsProvider,
} from '@ohif/core';
import {
  ThemeWrapper as ThemeWrapperNext,
  NotificationProvider,
  ViewportGridProvider,
  DialogProvider,
  CineProvider,
  TooltipProvider,
  Modal as ModalNext,
  ManagedDialog,
  ModalProvider,
  ViewportDialogProvider,
  UserAuthenticationProvider,
} from '@ohif/ui-next';
// Viewer Project
// TODO: Should this influence study list?
import { AppConfigProvider } from '@state';
import createRoutes from './routes';
import appInit from './appInit.js';
import { RenderingConfigError } from './validateRenderingConfig';
import { surfaceRuntimeExtensionFailures } from './runtimeExtensionLoader';
import OpenIdConnectRoutes from './utils/OpenIdConnectRoutes';
import './App.css';

let commandsManager: CommandsManager,
  extensionManager: ExtensionManager,
  servicesManager: AppTypes.ServicesManager,
  serviceProvidersManager: ServiceProvidersManager,
  hotkeysManager: HotkeysManager;

/**
 * The device's maximum 3D texture size, or undefined when WebGL2 is
 * unavailable. A device capability, so it is read once rather than per render.
 */
function getMax3DTextureSize() {
  const canvas = document.createElement('canvas');
  const gl = canvas.getContext('webgl2');
  return gl ? gl.getParameter(gl.MAX_3D_TEXTURE_SIZE) : undefined;
}

// Build the data router once per app lifetime. The mode can then block any
// in-app navigation (including browser history) before disposing its data.
function createAppRouter({
  appConfig,
  servicesManager,
  extensionManager,
  commandsManager,
  hotkeysManager,
}: Awaited<ReturnType<typeof appInit>>) {
  const { routerBasename, modes, dataSources, oidc, showStudyList } = appConfig;
  const routes = createRoutes({
    modes,
    dataSources,
    extensionManager,
    servicesManager,
    commandsManager,
    hotkeysManager,
    showStudyList,
  });
  if (oidc && !Array.isArray(oidc)) {
    throw new Error('The oidc configuration must be an array of providers.');
  }
  const root = oidc?.length ? (
    <OpenIdConnectRoutes
      oidc={oidc}
      routerBasename={routerBasename}
      userAuthenticationService={servicesManager.services.userAuthenticationService}
    />
  ) : (
    <Outlet />
  );
  return createBrowserRouter([{ element: root, children: routes }], { basename: routerBasename });
}

function App({
  config = {
    /**
     * Relative route from domain root that OHIF instance is installed at.
     * For example:
     *
     * Hosted at: https://ohif.org/where-i-host-the/viewer/
     * Value: `/where-i-host-the/viewer/`
     * */
    routerBasename: '/',
    /**
     *
     */
    showLoadingIndicator: true,
    showStudyList: true,
    oidc: [],
    extensions: [],
  },
  defaultExtensions = [],
  defaultModes = [],
}) {
  // Configuration is fixed for the lifetime of the application and its router.
  const [startup] = useState(() => ({ config, defaultExtensions, defaultModes }));
  const [init, setInit] = useState(null);
  const [startupError, setStartupError] = useState<string>();
  useEffect(() => {
    let disposed = false;
    let router: ReturnType<typeof createBrowserRouter>;
    const run = async () => {
      appInit(startup.config, startup.defaultExtensions, startup.defaultModes)
        .then(initialised => {
          if (disposed) {
            return;
          }
          // Published as named exports, so they must be set before the render
          // that mounts children - some of them read these during their own
          // render. Assigning here rather than in App's render body keeps that
          // ordering while leaving render free of side effects.
          commandsManager = initialised.commandsManager;
          extensionManager = initialised.extensionManager;
          servicesManager = initialised.servicesManager;
          serviceProvidersManager = initialised.serviceProvidersManager;
          hotkeysManager = initialised.hotkeysManager;

          initialised.appConfig.max3DTextureSize = getMax3DTextureSize();

          router = createAppRouter(initialised);
          setInit({ ...initialised, router });
        })
        .catch(error => {
          console.error(error);
          if (!disposed) {
            setStartupError(
              error instanceof RenderingConfigError
                ? error.message
                : 'Check the viewer configuration and the browser console for details.'
            );
          }
        });
    };

    run();
    return () => {
      disposed = true;
      router?.dispose();
    };
  }, [startup]);

  // Drain the runtime-extension audit queue once the providers have mounted.
  // React fires effects child-first, so NotificationProvider has already bound
  // the real show() implementation by the time this runs.
  useEffect(() => {
    if (!init) {
      return;
    }
    surfaceRuntimeExtensionFailures(init.servicesManager.services.uiNotificationService);
  }, [init]);

  if (startupError) {
    return (
      <main
        role="alert"
        className="mx-auto max-w-2xl space-y-3 p-8 text-white"
      >
        <h1 className="text-lg font-semibold">The viewer could not start</h1>
        <p>{startupError}</p>
      </main>
    );
  }
  if (!init) {
    return null;
  }

  const appConfigState = init.appConfig;

  const {
    uiDialogService,
    uiModalService,
    uiViewportDialogService,
    viewportGridService,
    cineService,
    userAuthenticationService,
    uiNotificationService,
  } = servicesManager.services;

  type ProviderEntry = [React.ElementType, object?];
  const providers: ProviderEntry[] = [
    [AppConfigProvider, { value: appConfigState }],
    [UserAuthenticationProvider, { service: userAuthenticationService }],
    [I18nextProvider, { i18n }],
    [ThemeWrapperNext],
    [SystemContextProvider, { commandsManager, extensionManager, hotkeysManager, servicesManager }],
    [ViewportElementsProvider],
    [ViewportGridProvider, { service: viewportGridService }],
    [ViewportDialogProvider, { service: uiViewportDialogService }],
    [CineProvider, { service: cineService }],
    [NotificationProvider, { service: uiNotificationService }],
    [TooltipProvider],
    [DialogProvider, { service: uiDialogService, dialog: ManagedDialog }],
    [ModalProvider, { service: uiModalService, modal: ModalNext }],
  ];

  // Providers registered with the ServiceProvidersManager are inserted ahead of
  // the dialog/modal providers: dialog and modal content renders at those
  // providers' own level (as a sibling of their children, not inside the route
  // tree), so any context a registered provider supplies must already be in
  // scope there.
  const providersFromManager = Object.entries(serviceProvidersManager.providers).map<ProviderEntry>(
    ([serviceName, provider]) => [provider, { service: servicesManager.services[serviceName] }]
  );
  if (providersFromManager.length > 0) {
    const dialogIndex = providers.findIndex(([component]) => component === DialogProvider);
    providers.splice(dialogIndex, 0, ...providersFromManager);
  }

  return (
    <Compose components={providers}>
      <RouterProvider router={init.router} />
    </Compose>
  );
}

export default App;

export { commandsManager, extensionManager, servicesManager };
