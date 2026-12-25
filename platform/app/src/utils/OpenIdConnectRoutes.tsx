import React, { useEffect, useEffectEvent, useMemo } from 'react';
import { useUserAuthentication } from '@ohif/ui-next';
import { Outlet, Route, Routes, useLocation, useNavigate } from 'react-router';
import CallbackPage from '../routes/CallbackPage';
import SignoutCallbackComponent from '../routes/SignoutCallbackComponent';
import LegacyClient from './legacyOIDCClient';
import NextClient from './nextOIDCClient';
import { readViewerRedirect, sanitizeSameOriginRedirect } from './sanitizeRedirect';

function _isAbsoluteUrl(url) {
  return url.includes('http://') || url.includes('https://');
}

function _makeAbsoluteIfNecessary(url, base_url) {
  if (_isAbsoluteUrl(url)) {
    return url;
  }

  /*
   * Make sure base_url and url are not duplicating slashes.
   */
  if (base_url[base_url.length - 1] === '/') {
    base_url = base_url.slice(0, base_url.length - 1);
  }

  return base_url + url;
}

const initUserManager = (oidc, routerBasename) => {
  if (!oidc || !oidc.length) {
    return;
  }

  const firstOpenIdClient = oidc[0];
  const { protocol, host } = window.location;
  const baseUri = `${protocol}//${host}${routerBasename}`;

  const redirect_uri = firstOpenIdClient.redirect_uri || '/callback';
  const silent_redirect_uri = firstOpenIdClient.silent_redirect_uri || '/silent-refresh.html';
  const post_logout_redirect_uri = firstOpenIdClient.post_logout_redirect_uri || '/';

  const openIdConnectConfiguration = Object.assign({}, firstOpenIdClient, {
    redirect_uri: _makeAbsoluteIfNecessary(redirect_uri, baseUri),
    silent_redirect_uri: _makeAbsoluteIfNecessary(silent_redirect_uri, baseUri),
    post_logout_redirect_uri: _makeAbsoluteIfNecessary(post_logout_redirect_uri, baseUri),
  });

  const client = firstOpenIdClient.response_type === 'code' ? NextClient : LegacyClient;

  return client(openIdConnectConfiguration);
};

// Signing out and signing in leave the page, so the two pages below start them
// in an effect: once per address, never while rendering.

function LogoutComponent({ userManager }) {
  const { search } = useLocation();

  useEffect(() => {
    localStorage.setItem('signoutEvent', 'true');
    const query = new URLSearchParams(search);
    userManager.signoutRedirect({
      post_logout_redirect_uri: sanitizeSameOriginRedirect(
        query.get('redirect_uri'),
        window.location.origin
      ),
    });
  }, [userManager, search]);

  return null;
}

/** A sign-in the identity provider starts (OpenID Connect third-party initiated login). */
function LoginComponent({ userManager, oidcAuthority }) {
  const { search } = useLocation();

  useEffect(() => {
    const queryParams = new URLSearchParams(search);
    const iss = queryParams.get('iss');
    const loginHint = queryParams.get('login_hint');
    const targetLinkUri = queryParams.get('target_link_uri');
    if (iss !== oidcAuthority) {
      console.error('iss of /login does not match the oidc authority');
      return;
    }

    let current = true;
    userManager.removeUser().then(() => {
      // The page was left meanwhile: no sign-in for an address no longer shown.
      if (!current) {
        return;
      }
      // Only the target's path: the sign-in returns to this viewer.
      const pathname =
        targetLinkUri !== null ? new URL(targetLinkUri, window.location.origin).pathname : '/';
      sessionStorage.setItem('ohif-redirect-to', JSON.stringify({ pathname }));

      if (loginHint !== null) {
        userManager.signinRedirect({ login_hint: loginHint });
      } else {
        userManager.signinRedirect();
      }
    });

    return () => {
      current = false;
    };
  }, [userManager, oidcAuthority, search]);

  return null;
}

function OpenIdConnectRoutes({ oidc, routerBasename, userAuthenticationService }) {
  const [{ enabled }] = useUserAuthentication();
  const userManager = useMemo(() => initUserManager(oidc, routerBasename), [oidc, routerBasename]);
  const navigate = useNavigate();
  const { pathname, search } = useLocation();

  //for multi-tab logout
  const followSignout = useEffectEvent(() => {
    navigate(`/logout?redirect_uri=${encodeURIComponent(window.location.href)}`);
  });

  useEffect(() => {
    localStorage.removeItem('signoutEvent');
    const storageEventListener = () => {
      const signOutEvent = localStorage.getItem('signoutEvent');
      if (signOutEvent) {
        followSignout();
      }
    };

    window.addEventListener('storage', storageEventListener);

    return () => {
      window.removeEventListener('storage', storageEventListener);
    };
  }, []);

  // Lends the service this user manager's request header and sign-in, then
  // makes private routes need a user. The release gives both back when the
  // routes unmount or the user manager changes, so the service never keeps an
  // old user manager. `enabled` stays set: leaving never opens a private route.
  useEffect(() => {
    const release = userAuthenticationService.setServiceImplementation({
      getAuthorizationHeader: () => {
        const user = userAuthenticationService.getUser();

        // if the user is null return early, next time
        // we hit this function we will have a user
        if (!user) {
          return;
        }

        return {
          Authorization: `Bearer ${user.access_token}`,
        };
      },
      handleUnauthenticated: () => {
        // Note: Don't await the redirect. If you make this component async it
        // causes a react error before redirect as it returns a promise of a component rather than a component.
        userManager.signinRedirect();

        // return null because this is used in a react component
        return null;
      },
    });
    userAuthenticationService.set({ enabled: true });

    return release;
  }, [userAuthenticationService, userManager]);

  useEffect(() => {
    const userLoadedHandler = user => {
      userAuthenticationService.setUser(user);
    };

    userManager.events.addUserLoaded(userLoadedHandler);

    // Cleanup on unmount or for a new user manager.
    return () => {
      userManager.events.removeUserLoaded(userLoadedHandler);
    };
  }, [userAuthenticationService, userManager]);

  const oidcAuthority = oidc[0].authority;

  const settings = userManager.settings;
  // The legacy manager may expose these under the underscored names.
  const redirectURI =
    '_redirect_uri' in settings && typeof settings._redirect_uri === 'string'
      ? settings._redirect_uri
      : settings.redirect_uri;
  const postLogoutRedirectURI =
    '_post_logout_redirect_uri' in settings &&
    typeof settings._post_logout_redirect_uri === 'string'
      ? settings._post_logout_redirect_uri
      : settings.post_logout_redirect_uri;

  const redirect_uri = new URL(redirectURI).pathname.replace(
    routerBasename !== '/' ? routerBasename : '',
    ''
  );
  const post_logout_redirect_uri = new URL(postLogoutRedirectURI).pathname;

  // Where a sign-in returns to: every page but the sign-in callback itself.
  useEffect(() => {
    if (pathname !== redirect_uri) {
      sessionStorage.setItem('ohif-redirect-to', JSON.stringify({ pathname, search }));
    }
  }, [pathname, search, redirect_uri]);

  // No child route may start loading a study before the service has installed
  // the sign-in and header callbacks. The provider publishes enabled after
  // that binding, so a private route is guarded from its very first render.
  if (!enabled) {
    return null;
  }

  return (
    <>
      <Routes>
        <Route
          path={post_logout_redirect_uri}
          element={<SignoutCallbackComponent userManager={userManager} />}
        />
        <Route
          path={redirect_uri}
          element={
            <CallbackPage
              userManager={userManager}
              onRedirectSuccess={user => {
                const stored = readViewerRedirect();
                const target =
                  stored && stored.pathname !== redirect_uri ? stored : { pathname: '/' };
                userAuthenticationService.setUser(user);
                navigate(target, { replace: true });
              }}
            />
          }
        />
        <Route
          path="/login"
          element={
            <LoginComponent
              userManager={userManager}
              oidcAuthority={oidcAuthority}
            />
          }
        />
        <Route
          path="/logout"
          element={<LogoutComponent userManager={userManager} />}
        />
      </Routes>
      <Outlet />
    </>
  );
}

export default OpenIdConnectRoutes;
