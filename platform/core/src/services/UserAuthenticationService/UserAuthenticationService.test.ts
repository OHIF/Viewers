import React from 'react';
import { act, render, screen } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import UserAuthenticationService from './UserAuthenticationService';
import ServicesManager from '../ServicesManager';
import ExtensionManager from '../../extensions/ExtensionManager';
import CommandsManager from '../../classes/CommandsManager';
import {
  UserAuthenticationProvider,
  useUserAuthentication,
} from '../../../../ui-next/src/contextProviders/UserAuthenticationProvider';
import PrivateRoute from '../../../../app/src/routes/PrivateRoute';
import SignoutCallbackComponent from '../../../../app/src/routes/SignoutCallbackComponent';
import OpenIdConnectRoutes from '../../../../app/src/utils/OpenIdConnectRoutes';
import NextClient from '../../../../app/src/utils/nextOIDCClient';
import { updateAuthServiceAndCleanUrl } from '../../../../app/src/routes/Mode/updateAuthServiceAndCleanUrl';

// PrivateRoute reads the hook from the ui-next root.
jest.mock(
  '@ohif/ui-next',
  () => jest.requireActual('../../../../ui-next/src/contextProviders/UserAuthenticationProvider'),
  { virtual: true }
);
// The OIDC routes get a fake identity provider: nothing leaves the test.
jest.mock('../../../../app/src/utils/nextOIDCClient', () => ({
  __esModule: true,
  default: jest.fn(),
}));
jest.mock('../../../../app/src/utils/legacyOIDCClient', () => ({
  __esModule: true,
  default: jest.fn(),
}));

const h = React.createElement;

// A data router builds a fetch Request for every navigation, and jsdom has
// none. These routes have no loaders, so the router reads only the address,
// the method and the abort signal.
class NavigationRequest {
  readonly url: string;
  readonly method: string;
  readonly signal?: AbortSignal;
  constructor(input: string | URL, init: { method?: string; signal?: AbortSignal } = {}) {
    this.url = String(input);
    this.method = init.method ?? 'GET';
    this.signal = init.signal;
  }
}
globalThis.Request ??= NavigationRequest as unknown as typeof Request;

const reader = { access_token: 'fake-access-token', profile: { name: 'Reader One' } };
const otherReader = { access_token: 'fake-other-token', profile: { name: 'Reader Two' } };

let warn: jest.SpyInstance;

beforeEach(() => {
  warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  warn.mockRestore();
  sessionStorage.clear();
  localStorage.clear();
  window.history.replaceState(null, '', '/');
});

/** A promise the test settles, such as a redirect callback the identity provider answers. */
function deferred<T>() {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>(settle => {
    resolve = settle;
  });
  return { promise, resolve };
}

/** Where the OIDC routes return after a sign-in. */
function storedRedirect() {
  return JSON.parse(sessionStorage.getItem('ohif-redirect-to') ?? 'null');
}

/** The OIDC routes' header: the bearer token of the service's current user. */
function bindOidcHeader(service: UserAuthenticationService) {
  return service.setServiceImplementation({
    getAuthorizationHeader: () => {
      const user = service.getUser() as typeof reader | null;
      return user ? { Authorization: `Bearer ${user.access_token}` } : undefined;
    },
  });
}

describe('UserAuthenticationService', () => {
  let service: UserAuthenticationService;

  beforeEach(() => {
    service = new UserAuthenticationService();
  });

  it('starts with no user and private routes open', () => {
    expect(service.getState()).toEqual({ user: null, enabled: false });
    expect(service.getUser()).toBeNull();
    expect(service.getAuthorizationHeader()).toBeUndefined();
  });

  it('gives every change to the next read, and keeps the state object until a change', () => {
    const notify = jest.fn();
    service.subscribeToState(notify);
    const initial = service.getState();
    expect(service.getState()).toBe(initial);

    service.setUser(reader);
    expect(service.getUser()).toBe(reader);
    service.set({ enabled: true });
    expect(service.getState()).toEqual({ user: reader, enabled: true });
    service.setUser(otherReader);
    expect(service.getState()).toEqual({ user: otherReader, enabled: true });
    expect(notify).toHaveBeenCalledTimes(3);
    expect(service.getState()).not.toBe(initial);
    expect(service.getState()).toBe(service.getState());
  });

  it('signs the user out at once and keeps enabled, the bindings and its subscribers', () => {
    const notify = jest.fn();
    service.subscribeToState(notify);
    bindOidcHeader(service);
    const signIn = jest.fn(() => null);
    service.setServiceImplementation({ handleUnauthenticated: signIn });
    service.set({ enabled: true });
    service.setUser(reader);
    expect(service.getAuthorizationHeader()).toEqual({ Authorization: 'Bearer fake-access-token' });

    service.reset();
    expect(service.getState()).toEqual({ user: null, enabled: true });
    expect(service.getUser()).toBeNull();
    expect(service.getAuthorizationHeader()).toBeUndefined();
    expect(service.handleUnauthenticated()).toBeNull();
    expect(signIn).toHaveBeenCalledTimes(1);

    service.setUser(otherReader);
    expect(notify).toHaveBeenCalledTimes(4);
    expect(service.getAuthorizationHeader()).toEqual({ Authorization: 'Bearer fake-other-token' });
  });

  it('warns and renders nothing while no integration handles a missing user', () => {
    expect(service.handleUnauthenticated()).toBeUndefined();
    expect(warn.mock.calls).toEqual([['_handleUnauthenticated() NOT IMPLEMENTED']]);
  });

  it('takes partial bindings: the URL token header, then the OIDC routes, member by member', () => {
    window.history.replaceState(null, '', '/viewer?StudyInstanceUIDs=1.2.3&token=fake-url-token');
    updateAuthServiceAndCleanUrl(
      'fake-url-token',
      { search: '?StudyInstanceUIDs=1.2.3&token=fake-url-token', hash: '' },
      service
    );
    expect(service.getAuthorizationHeader()).toEqual({ Authorization: 'Bearer fake-url-token' });
    expect(window.location.search).toBe('?StudyInstanceUIDs=1.2.3');
    expect(service.handleUnauthenticated()).toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(1);

    const signIn = jest.fn(() => null);
    service.setServiceImplementation({ handleUnauthenticated: signIn });
    expect(service.getAuthorizationHeader()).toEqual({ Authorization: 'Bearer fake-url-token' });

    const releaseOidc = bindOidcHeader(service);
    service.setUser(reader);
    expect(service.getAuthorizationHeader()).toEqual({ Authorization: 'Bearer fake-access-token' });
    expect(service.handleUnauthenticated()).toBeNull();
    expect(signIn).toHaveBeenCalledTimes(1);

    // A user reset leaves the integration's bindings as they are.
    service.reset();
    expect(service.getAuthorizationHeader()).toBeUndefined();
    releaseOidc();
    expect(service.getAuthorizationHeader()).toBeUndefined();
  });

  it('keeps a newer binding when an older one is released', () => {
    const older = { getAuthorizationHeader: () => ({ Authorization: 'Bearer older' }) };
    const newer = { getAuthorizationHeader: () => ({ Authorization: 'Bearer newer' }) };
    const releaseOlder = service.setServiceImplementation(older);
    const releaseNewer = service.setServiceImplementation(newer);
    releaseOlder();
    expect(service.getAuthorizationHeader()).toEqual({ Authorization: 'Bearer newer' });
    releaseNewer();
    releaseNewer();
    expect(service.getAuthorizationHeader()).toBeUndefined();
  });

  it('works through kept references, reset included', () => {
    const {
      getState,
      setUser,
      getUser,
      set,
      reset,
      getAuthorizationHeader,
      handleUnauthenticated,
      setServiceImplementation,
      subscribeToState,
    } = service;
    const notify = jest.fn();
    const unsubscribe = subscribeToState(notify);
    setServiceImplementation({ getAuthorizationHeader: () => ({ Authorization: 'Bearer kept' }) });
    set({ enabled: true });
    setUser(reader);
    expect(getUser()).toBe(reader);
    reset();
    unsubscribe();
    unsubscribe();
    setUser(otherReader);
    expect(getState()).toEqual({ user: otherReader, enabled: true });
    expect(getAuthorizationHeader()).toEqual({ Authorization: 'Bearer kept' });
    expect(handleUnauthenticated()).toBeUndefined();
    expect(notify).toHaveBeenCalledTimes(3);
  });

  it('keeps each viewer apart: state, bindings and subscribers', () => {
    const other = new UserAuthenticationService();
    const notifyOther = jest.fn();
    other.subscribeToState(notifyOther);
    other.set({ enabled: true });
    other.setUser(otherReader);
    other.setServiceImplementation({
      getAuthorizationHeader: () => ({ Authorization: 'Bearer b' }),
    });
    notifyOther.mockClear();

    service.set({ enabled: true });
    service.setUser(reader);
    bindOidcHeader(service);
    service.reset();

    expect(service.getState()).toEqual({ user: null, enabled: true });
    expect(other.getState()).toEqual({ user: otherReader, enabled: true });
    expect(other.getAuthorizationHeader()).toEqual({ Authorization: 'Bearer b' });
    expect(service.getAuthorizationHeader()).toBeUndefined();
    expect(notifyOther).not.toHaveBeenCalled();
  });

  it('keeps the user, enabled and bindings across mode exits and entries', () => {
    const commandsManager = new CommandsManager();
    const servicesManager = new ServicesManager(commandsManager);
    const extensionManager = new ExtensionManager({
      commandsManager,
      servicesManager,
      serviceProvidersManager: null,
      hotkeysManager: null,
      appConfig: {},
    });
    servicesManager.setExtensionManager(extensionManager);
    const exited = jest.fn();
    servicesManager.registerServices([
      UserAuthenticationService.REGISTRATION,
      { name: 'exitProbe', create: () => ({ onModeExit: exited }) },
    ]);
    const auth = servicesManager.services.userAuthenticationService;
    expect(servicesManager.services['UserAuthenticationService']).toBe(auth);
    auth.set({ enabled: true });
    auth.setUser(reader);
    bindOidcHeader(auth);

    extensionManager.onModeEnter();
    extensionManager.onModeExit();
    extensionManager.onModeEnter();

    expect(exited).toHaveBeenCalledTimes(1);
    expect(auth.getState()).toEqual({ user: reader, enabled: true });
    expect(auth.getAuthorizationHeader()).toEqual({ Authorization: 'Bearer fake-access-token' });
  });
});

/** Shows what useUserAuthentication() gives, and keeps the api. */
function probe() {
  const seen: { state?: ReturnType<typeof useUserAuthentication>[0]; api?: unknown } = {};
  function Probe() {
    const [state, api] = useUserAuthentication();
    seen.state = state;
    seen.api = api;
    return h('output', null, state.user ? (state.user as typeof reader).profile.name : 'nobody');
  }
  return { seen, Probe };
}

/** A route behind PrivateRoute, as createRoutes builds it. */
function guarded(service: UserAuthenticationService, text: string) {
  return h(PrivateRoute, {
    key: text,
    handleUnauthenticated: () => service.handleUnauthenticated(),
    children: h('p', null, text),
  });
}

describe('UserAuthenticationProvider', () => {
  it('gives [state, api] as a tuple, the api being the service methods', () => {
    const service = new UserAuthenticationService();
    const { seen, Probe } = probe();
    render(h(UserAuthenticationProvider, { service, children: h(Probe) }));
    expect(seen.state).toBe(service.getState());
    expect(seen.api).toEqual({
      getState: service.getState,
      setUser: service.setUser,
      getUser: service.getUser,
      getAuthorizationHeader: service.getAuthorizationHeader,
      handleUnauthenticated: service.handleUnauthenticated,
      reset: service.reset,
      set: service.set,
    });
  });

  it('lets a caller read its own change at once, through detached api methods', () => {
    const service = new UserAuthenticationService();
    bindOidcHeader(service);
    const { seen, Probe } = probe();
    render(h(UserAuthenticationProvider, { service, children: h(Probe) }));
    const { setUser, getUser, getState, getAuthorizationHeader, reset, set } =
      seen.api as ReturnType<typeof useUserAuthentication>[1];

    act(() => {
      set({ enabled: true });
      setUser(reader);
      expect(getUser()).toBe(reader);
      expect(getAuthorizationHeader()).toEqual({ Authorization: 'Bearer fake-access-token' });
    });
    expect(screen.getByRole('status').textContent).toBe('Reader One');

    act(() => {
      reset();
      expect(getState()).toEqual({ user: null, enabled: true });
      expect(getAuthorizationHeader()).toBeUndefined();
    });
    expect(screen.getByRole('status').textContent).toBe('nobody');
  });

  it('keeps the state across a rerender and a remount, and lends the service nothing', () => {
    const service = new UserAuthenticationService();
    bindOidcHeader(service);
    const lend = jest.spyOn(service, 'setServiceImplementation');
    const { Probe } = probe();
    const tree = (key: string) =>
      h(UserAuthenticationProvider, {
        key,
        service,
        children: [h(Probe, { key: 'probe' }), guarded(service, 'study')],
      });

    const { rerender, unmount } = render(tree('first'));
    act(() => {
      service.set({ enabled: true });
      service.setUser(reader);
    });
    rerender(tree('first'));
    expect(screen.getByText('study')).toBeTruthy();

    rerender(tree('remounted'));
    expect(screen.getByRole('status').textContent).toBe('Reader One');
    expect(screen.getByText('study')).toBeTruthy();
    unmount();

    render(tree('again'));
    expect(screen.getByText('study')).toBeTruthy();
    expect(lend).not.toHaveBeenCalled();
    expect(service.getAuthorizationHeader()).toEqual({ Authorization: 'Bearer fake-access-token' });
  });

  it('guards a private route once a child enables it on mount, and a reset never opens it', () => {
    const service = new UserAuthenticationService();
    const signIn = jest.fn(() => h('p', null, 'signing in'));
    function EnablesOnMount() {
      React.useEffect(() => {
        service.set({ enabled: true });
        service.setServiceImplementation({ handleUnauthenticated: signIn });
      }, []);
      return null;
    }
    render(
      h(UserAuthenticationProvider, {
        service,
        children: [
          h(EnablesOnMount, { key: 'oidc' }),
          h('div', { key: 'route' }, guarded(service, 'study')),
        ],
      })
    );
    expect(screen.queryByText('study')).toBeNull();
    expect(screen.getByText('signing in')).toBeTruthy();
    expect(signIn).toHaveBeenCalledTimes(1);

    act(() => service.setUser(reader));
    expect(screen.getByText('study')).toBeTruthy();

    act(() => service.reset());
    expect(screen.queryByText('study')).toBeNull();
    expect(screen.getByText('signing in')).toBeTruthy();
    expect(signIn).toHaveBeenCalledTimes(2);
    expect(service.getState()).toEqual({ user: null, enabled: true });
  });

  it('keeps two viewers apart', () => {
    const left = new UserAuthenticationService();
    const right = new UserAuthenticationService();
    left.set({ enabled: true });
    right.set({ enabled: true });
    left.setServiceImplementation({ handleUnauthenticated: () => h('p', null, 'left sign-in') });
    right.setServiceImplementation({ handleUnauthenticated: () => h('p', null, 'right sign-in') });
    render(
      h('div', null, [
        h(UserAuthenticationProvider, {
          key: 'left',
          service: left,
          children: guarded(left, 'left study'),
        }),
        h(UserAuthenticationProvider, {
          key: 'right',
          service: right,
          children: guarded(right, 'right study'),
        }),
      ])
    );
    expect(screen.getByText('left sign-in')).toBeTruthy();
    expect(screen.getByText('right sign-in')).toBeTruthy();

    act(() => left.setUser(reader));
    expect(screen.getByText('left study')).toBeTruthy();
    expect(screen.getByText('right sign-in')).toBeTruthy();
    expect(right.getUser()).toBeNull();

    act(() => {
      right.setUser(otherReader);
      left.reset();
    });
    expect(screen.getByText('left sign-in')).toBeTruthy();
    expect(screen.getByText('right study')).toBeTruthy();
  });

  it('gives the default state as a tuple outside a provider', () => {
    const { seen, Probe } = probe();
    render(
      h('div', null, [
        h(Probe, { key: 'probe' }),
        h('div', { key: 'route' }, guarded(new UserAuthenticationService(), 'open')),
      ])
    );
    expect(seen.state).toEqual({ user: null, enabled: false });
    expect(seen.api).toBeNull();
    expect(screen.getByText('open')).toBeTruthy();
  });
});

describe('PrivateRoute', () => {
  /** A viewer whose private routes need a user, with a fake sign-in bound. */
  function needsSignIn(prompt: React.ReactNode = h('p', null, 'signing in')) {
    const service = new UserAuthenticationService();
    const signIn = jest.fn((): React.ReactNode => prompt);
    service.setServiceImplementation({ handleUnauthenticated: signIn });
    service.set({ enabled: true });
    return { service, signIn };
  }

  it('starts the sign-in after the render commits, never while rendering', () => {
    const { service, signIn } = needsSignIn();
    const log: string[] = [];
    signIn.mockImplementation(() => {
      log.push('sign-in');
      return h('p', null, 'signing in');
    });
    function RendersAfterTheRoute() {
      log.push('render');
      return null;
    }
    render(
      h(UserAuthenticationProvider, {
        service,
        children: [guarded(service, 'study'), h(RendersAfterTheRoute, { key: 'after' })],
      })
    );
    expect(log).toEqual(['render', 'sign-in']);
    expect(screen.getByText('signing in')).toBeTruthy();
  });

  it('starts one sign-in each time the user is missing: not again on a rerender, again after a reset', () => {
    const { service, signIn } = needsSignIn();
    // Each tree passes a new callback, as a parent that rerenders would.
    const tree = () =>
      h(UserAuthenticationProvider, { service, children: guarded(service, 'study') });
    const { rerender } = render(tree());
    rerender(tree());
    act(() => service.set({ enabled: true }));
    expect(signIn).toHaveBeenCalledTimes(1);
    expect(screen.getByText('signing in')).toBeTruthy();

    act(() => service.setUser(reader));
    rerender(tree());
    expect(screen.getByText('study')).toBeTruthy();
    expect(signIn).toHaveBeenCalledTimes(1);

    act(() => service.reset());
    expect(screen.queryByText('study')).toBeNull();
    expect(screen.getByText('signing in')).toBeTruthy();
    expect(signIn).toHaveBeenCalledTimes(2);

    rerender(tree());
    expect(signIn).toHaveBeenCalledTimes(2);
  });

  it('never renders the protected content without a user, and shows nothing for a sign-in that returns nothing', () => {
    const { service, signIn } = needsSignIn(null);
    const users: unknown[] = [];
    function Study() {
      const [{ user }] = useUserAuthentication();
      users.push(user);
      return h('p', null, 'study');
    }
    const { container } = render(
      h(UserAuthenticationProvider, {
        service,
        children: h(PrivateRoute, {
          handleUnauthenticated: () => service.handleUnauthenticated(),
          children: h(Study),
        }),
      })
    );
    expect(container.innerHTML).toBe('');

    act(() => service.setUser(reader));
    act(() => service.reset());
    expect(container.innerHTML).toBe('');
    act(() => service.setUser(otherReader));

    expect(screen.getByText('study')).toBeTruthy();
    expect(users).toContain(reader);
    expect(users).toContain(otherReader);
    expect(users).not.toContain(null);
    expect(signIn).toHaveBeenCalledTimes(2);
  });
});

describe('OpenIdConnectRoutes with the service', () => {
  const authority = 'https://idp.invalid';

  /** A fake identity provider with the parts the OIDC routes use. */
  function fakeUserManager() {
    const loaded = new Set<(user: unknown) => void>();
    return {
      settings: {
        redirect_uri: 'http://localhost/callback',
        silent_redirect_uri: 'http://localhost/silent-refresh.html',
        post_logout_redirect_uri: 'http://localhost/signed-out',
      },
      events: {
        addUserLoaded: (handler: (user: unknown) => void) => loaded.add(handler),
        removeUserLoaded: (handler: (user: unknown) => void) => loaded.delete(handler),
      },
      signinRedirect: jest.fn((_args?: unknown) => Promise.resolve()),
      signoutRedirect: jest.fn((_args?: unknown) => Promise.resolve()),
      removeUser: jest.fn(() => Promise.resolve()),
      signinRedirectCallback: jest.fn((): Promise<unknown> => Promise.resolve(reader)),
      signoutRedirectCallback: jest.fn((): Promise<unknown> => Promise.resolve({})),
      load: (user: unknown) => loaded.forEach(handler => handler(user)),
      /** The user-loaded handlers the routes left on this manager. */
      handlers: () => loaded.size,
    };
  }

  type OidcConfig = Array<Record<string, string>>;

  const oidcConfig = (): OidcConfig => [
    { authority, client_id: 'viewer', redirect_uri: '/callback', response_type: 'code' },
  ];

  const OidcContext = React.createContext<OidcConfig>([]);

  /** App's root route element mounts the outlet once OIDC is ready. */
  function AppRoot({ service }: { service: UserAuthenticationService }) {
    const oidc = React.useContext(OidcContext);
    return h(OpenIdConnectRoutes, {
      oidc,
      routerBasename: '/',
      userAuthenticationService: service,
    });
  }

  /**
   * The viewer as App builds it: the providers around one data router, whose
   * root renders the OIDC routes beside a private /viewer and public pages.
   * `tree(config)` passes another OIDC configuration.
   */
  function viewer(service: UserAuthenticationService, path: string, content?: React.ReactNode) {
    const router = createMemoryRouter(
      [
        {
          element: h(AppRoot, { service }),
          children: [
            {
              path: '/viewer',
              element: h(PrivateRoute, {
                handleUnauthenticated: () => service.handleUnauthenticated(),
                children: content ?? h('p', null, 'study'),
              }),
            },
            { path: '*', element: h('p', null, 'public page') },
          ],
        },
      ],
      { initialEntries: [path] }
    );
    const config = oidcConfig();
    const tree = (oidc: OidcConfig = config) =>
      h(UserAuthenticationProvider, {
        service,
        children: h(OidcContext.Provider, { value: oidc, children: h(RouterProvider, { router }) }),
      });
    return { router, tree };
  }

  beforeEach(() => {
    (NextClient as jest.Mock).mockReset();
  });

  it('never mounts a private viewer before the identity provider is ready and a user arrives', () => {
    const service = new UserAuthenticationService();
    const manager = fakeUserManager();
    (NextClient as jest.Mock).mockReturnValue(manager);
    const openStudy = jest.fn();
    function Study() {
      React.useEffect(() => {
        openStudy(service.getAuthorizationHeader());
      }, []);
      return null;
    }
    const { tree } = viewer(service, '/viewer', h(Study));
    render(tree());

    expect(openStudy).not.toHaveBeenCalled();
    expect(manager.signinRedirect).toHaveBeenCalledTimes(1);
    act(() => manager.load(reader));
    expect(openStudy).toHaveBeenCalledTimes(1);
    expect(openStudy).toHaveBeenCalledWith({ Authorization: 'Bearer fake-access-token' });
  });

  it('keeps the sign-out notice for other tabs on a direct visit to /logout', () => {
    const manager = fakeUserManager();
    (NextClient as jest.Mock).mockReturnValue(manager);
    const { tree } = viewer(new UserAuthenticationService(), '/logout');
    render(tree());
    expect(manager.signoutRedirect).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem('signoutEvent')).toBe('true');
  });

  it('signs in to guard the route, sends the loaded user token, and a reset signs in again and keeps the route guarded', () => {
    const service = new UserAuthenticationService();
    const manager = fakeUserManager();
    (NextClient as jest.Mock).mockReturnValue(manager);
    const { tree } = viewer(service, '/viewer?StudyInstanceUIDs=1.2.3');
    const { rerender } = render(tree());
    expect(service.getState()).toEqual({ user: null, enabled: true });
    expect(manager.signinRedirect).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('study')).toBeNull();
    expect(service.getAuthorizationHeader()).toBeUndefined();
    expect(storedRedirect()).toEqual({ pathname: '/viewer', search: '?StudyInstanceUIDs=1.2.3' });

    act(() => manager.load(reader));
    expect(screen.getByText('study')).toBeTruthy();
    expect(service.getAuthorizationHeader()).toEqual({ Authorization: 'Bearer fake-access-token' });

    act(() => {
      service.reset();
      expect(service.getAuthorizationHeader()).toBeUndefined();
    });
    expect(screen.queryByText('study')).toBeNull();
    expect(service.getState()).toEqual({ user: null, enabled: true });
    expect(manager.signinRedirect).toHaveBeenCalledTimes(2);

    rerender(tree());
    expect(manager.signinRedirect).toHaveBeenCalledTimes(2);
    expect(NextClient).toHaveBeenCalledTimes(1);
  });

  it('ignores sign-in answers from a route the viewer has already left', async () => {
    const service = new UserAuthenticationService();
    const manager = fakeUserManager();
    const signedIn = deferred<unknown>();
    manager.signinRedirectCallback.mockReturnValue(signedIn.promise);
    (NextClient as jest.Mock).mockReturnValue(manager);
    sessionStorage.setItem('ohif-redirect-to', JSON.stringify({ pathname: '/viewer' }));
    const { tree, router } = viewer(service, '/callback?code=old');
    const { unmount } = render(tree());
    unmount();
    await act(async () => signedIn.resolve(reader));
    expect(service.getUser()).toBeNull();
    expect(router.state.location.pathname).toBe('/callback');
  });

  it.each([
    null,
    'incomplete',
    JSON.stringify({ pathname: '//elsewhere.invalid' }),
    JSON.stringify({ pathname: '/callback' }),
  ])('finishes sign-in at the study list when the saved page is not usable (%p)', async stored => {
    const manager = fakeUserManager();
    (NextClient as jest.Mock).mockReturnValue(manager);
    if (stored) sessionStorage.setItem('ohif-redirect-to', stored);
    const service = new UserAuthenticationService();
    const { tree, router } = viewer(service, '/callback?code=complete');
    render(tree());
    await act(async () => {});
    expect(router.state.location.pathname).toBe('/');
    expect(service.getUser()).toBe(reader);
    expect(manager.signinRedirectCallback).toHaveBeenCalledTimes(1);
  });

  it('reports a rejected sign-in without showing the provider response or opening a private page', async () => {
    const manager = fakeUserManager();
    manager.signinRedirectCallback.mockImplementation(async () => {
      throw new Error('private provider response');
    });
    (NextClient as jest.Mock).mockReturnValue(manager);
    const service = new UserAuthenticationService();
    const { tree, router } = viewer(service, '/callback?code=error');
    render(tree());
    await act(async () => {});
    expect(screen.getByRole('alert').textContent).toContain('Sign-in failed');
    expect(document.body.textContent).not.toContain('private provider response');
    expect(router.state.location.pathname).toBe('/callback');
    expect(service.getUser()).toBeNull();
  });

  it('finishes the sign-in at the callback and returns to the stored page without another sign-in', async () => {
    sessionStorage.setItem(
      'ohif-redirect-to',
      JSON.stringify({ pathname: '/viewer', search: '?StudyInstanceUIDs=1.2.3' })
    );
    const service = new UserAuthenticationService();
    const manager = fakeUserManager();
    const signedIn = deferred<unknown>();
    manager.signinRedirectCallback.mockReturnValue(signedIn.promise);
    (NextClient as jest.Mock).mockReturnValue(manager);
    const { router, tree } = viewer(service, '/callback?code=fake-code&state=fake-state');
    render(tree());
    expect(manager.signinRedirectCallback).toHaveBeenCalledTimes(1);
    expect(storedRedirect()).toEqual({ pathname: '/viewer', search: '?StudyInstanceUIDs=1.2.3' });

    // The manager can emit userLoaded before its redirect promise settles.
    act(() => manager.load(reader));
    expect(manager.signinRedirectCallback).toHaveBeenCalledTimes(1);
    await act(async () => signedIn.resolve(reader));
    expect(router.state.historyAction).toBe('REPLACE');
    expect(router.state.location).toMatchObject({
      pathname: '/viewer',
      search: '?StudyInstanceUIDs=1.2.3',
    });
    expect(screen.getByText('study')).toBeTruthy();
    expect(service.getAuthorizationHeader()).toEqual({ Authorization: 'Bearer fake-access-token' });
    expect(manager.signinRedirect).not.toHaveBeenCalled();
    expect(manager.signinRedirectCallback).toHaveBeenCalledTimes(1);
  });

  it('starts one sign-in at /login from the configured issuer, with its login hint and the path of its target', async () => {
    const service = new UserAuthenticationService();
    const manager = fakeUserManager();
    (NextClient as jest.Mock).mockReturnValue(manager);
    const query = new URLSearchParams({
      iss: authority,
      login_hint: 'reader-one',
      target_link_uri: 'https://elsewhere.invalid/viewer?StudyInstanceUIDs=1.2.3',
    });
    const { router, tree } = viewer(service, `/login?${query}`);
    const { rerender } = render(tree());
    await act(async () => {});
    rerender(tree());
    // The same address again, as a rerender of the page would show it.
    await act(() => router.navigate(`/login?${query}`));

    expect(manager.removeUser).toHaveBeenCalledTimes(1);
    // Only the target's path is kept, so the sign-in returns to this viewer.
    expect(storedRedirect()).toEqual({ pathname: '/viewer' });
    expect(manager.signinRedirect.mock.calls).toEqual([[{ login_hint: 'reader-one' }]]);
  });

  it('refuses a /login from another issuer', async () => {
    const error = jest.spyOn(console, 'error').mockImplementation(() => {});
    const service = new UserAuthenticationService();
    const manager = fakeUserManager();
    (NextClient as jest.Mock).mockReturnValue(manager);
    const { tree } = viewer(service, `/login?iss=${encodeURIComponent('https://other.invalid')}`);
    render(tree());
    await act(async () => {});

    expect(error.mock.calls).toEqual([['iss of /login does not match the oidc authority']]);
    expect(manager.removeUser).not.toHaveBeenCalled();
    expect(manager.signinRedirect).not.toHaveBeenCalled();
    error.mockRestore();
  });

  it('signs out once at /logout, to a same-origin page only, and tells the other tabs', async () => {
    const service = new UserAuthenticationService();
    const manager = fakeUserManager();
    (NextClient as jest.Mock).mockReturnValue(manager);
    const { router, tree } = viewer(service, '/viewer?StudyInstanceUIDs=1.2.3');
    const { rerender } = render(tree());
    act(() => manager.load(reader));

    const back = 'http://localhost/viewer?StudyInstanceUIDs=1.2.3';
    await act(() => router.navigate(`/logout?redirect_uri=${encodeURIComponent(back)}`));
    rerender(tree());
    await act(() => router.navigate(`/logout?redirect_uri=${encodeURIComponent(back)}`));
    expect(localStorage.getItem('signoutEvent')).toBe('true');
    expect(manager.signoutRedirect.mock.calls).toEqual([[{ post_logout_redirect_uri: back }]]);

    const elsewhere = encodeURIComponent('https://elsewhere.invalid/');
    await act(() => router.navigate(`/logout?redirect_uri=${elsewhere}`));
    expect(manager.signoutRedirect).toHaveBeenCalledTimes(2);
    expect(manager.signoutRedirect).toHaveBeenLastCalledWith({
      post_logout_redirect_uri: undefined,
    });
  });

  it('follows a sign-out in another tab', async () => {
    const service = new UserAuthenticationService();
    const manager = fakeUserManager();
    (NextClient as jest.Mock).mockReturnValue(manager);
    const { router, tree } = viewer(service, '/viewer?StudyInstanceUIDs=1.2.3');
    render(tree());
    act(() => manager.load(reader));

    // The other tab's sign-out wrote the flag; this tab hears of the write.
    localStorage.setItem('signoutEvent', 'true');
    await act(async () => {
      window.dispatchEvent(new StorageEvent('storage', { key: 'signoutEvent', newValue: 'true' }));
    });
    expect(router.state.location.pathname).toBe('/logout');
    expect(manager.signoutRedirect.mock.calls).toEqual([
      [{ post_logout_redirect_uri: 'http://localhost/' }],
    ]);
  });

  it('finishes a sign-out at the post-logout page and stays there', async () => {
    const service = new UserAuthenticationService();
    const manager = fakeUserManager();
    const signedOut = deferred<unknown>();
    manager.signoutRedirectCallback.mockReturnValue(signedOut.promise);
    (NextClient as jest.Mock).mockReturnValue(manager);
    const { router, tree } = viewer(service, '/signed-out?state=fake-state');
    render(tree());
    expect(manager.signoutRedirectCallback).toHaveBeenCalledTimes(1);

    await act(async () => signedOut.resolve({}));
    expect(router.state.location).toMatchObject({
      pathname: '/signed-out',
      search: '?state=fake-state',
    });
    expect(router.state.historyAction).toBe('POP');
    expect(manager.signinRedirect).not.toHaveBeenCalled();
  });

  it('moves its bindings and user handler to a new user manager, and releases both when it unmounts', () => {
    const service = new UserAuthenticationService();
    const first = fakeUserManager();
    const second = fakeUserManager();
    (NextClient as jest.Mock).mockReturnValueOnce(first).mockReturnValueOnce(second);
    const { tree } = viewer(service, '/local');
    const { rerender, unmount } = render(tree());
    expect(first.handlers()).toBe(1);

    rerender(tree(oidcConfig()));
    expect(NextClient).toHaveBeenCalledTimes(2);
    expect(first.handlers()).toBe(0);
    expect(second.handlers()).toBe(1);
    act(() => first.load(otherReader));
    expect(service.getUser()).toBeNull();
    act(() => second.load(reader));
    expect(service.getAuthorizationHeader()).toEqual({ Authorization: 'Bearer fake-access-token' });
    expect(service.handleUnauthenticated()).toBeNull();
    expect(second.signinRedirect).toHaveBeenCalledTimes(1);
    expect(first.signinRedirect).not.toHaveBeenCalled();

    unmount();
    expect(second.handlers()).toBe(0);
    expect(service.getAuthorizationHeader()).toBeUndefined();
    expect(service.handleUnauthenticated()).toBeUndefined();
    expect(warn).toHaveBeenLastCalledWith('_handleUnauthenticated() NOT IMPLEMENTED');
    expect(second.signinRedirect).toHaveBeenCalledTimes(1);
    // Unmounting keeps the sign-in requirement: a reset still closes the routes.
    expect(service.getState()).toEqual({ user: reader, enabled: true });
  });
});

describe('SignoutCallbackComponent', () => {
  /** The post-logout page alone, under a catch-all route. */
  function signOutPage(path: string) {
    const signedOut = deferred<unknown>();
    const userManager = { signoutRedirectCallback: jest.fn(() => signedOut.promise) };
    const router = createMemoryRouter(
      [{ path: '*', element: h(SignoutCallbackComponent, { userManager }) }],
      { initialEntries: [path] }
    );
    const view = render(h(RouterProvider, { router }));
    return { router, userManager, signedOut, unmount: view.unmount };
  }

  it('returns to the stored page with its query once the sign-out completes', async () => {
    sessionStorage.setItem(
      'ohif-redirect-to',
      JSON.stringify({ pathname: '/viewer', search: '?StudyInstanceUIDs=1.2.3' })
    );
    const { router, userManager, signedOut } = signOutPage('/signed-out?state=fake-state');
    expect(router.state.location.pathname).toBe('/signed-out');

    await act(async () => signedOut.resolve({}));
    expect(router.state.location).toMatchObject({
      pathname: '/viewer',
      search: '?StudyInstanceUIDs=1.2.3',
    });
    expect(userManager.signoutRedirectCallback).toHaveBeenCalledTimes(1);
  });

  it('stays without a stored page, and once it has unmounted', async () => {
    const unstored = signOutPage('/signed-out');
    await act(async () => unstored.signedOut.resolve({}));
    expect(unstored.router.state.location.pathname).toBe('/signed-out');
    unstored.unmount();

    sessionStorage.setItem('ohif-redirect-to', JSON.stringify({ pathname: '/viewer', search: '' }));
    const left = signOutPage('/signed-out');
    left.unmount();
    await act(async () => left.signedOut.resolve({}));
    expect(left.router.state.location.pathname).toBe('/signed-out');
  });
});
