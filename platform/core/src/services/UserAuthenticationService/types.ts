import type { ReactNode } from 'react';

/** What `userAuthenticationService.getState()` gives. */
export interface UserAuthenticationState {
  /**
   * The signed-in user, or null. The OIDC routes set the oidc-client user,
   * whose `access_token` they send and whose `profile` names an SR observer.
   */
  user: unknown;
  /**
   * Whether a private route needs a user. The OIDC routes enable it. `reset()`
   * keeps it, so signing out never opens a private route.
   */
  enabled: boolean;
}

/** The headers that authorize a request, such as `{ Authorization: 'Bearer …' }`. */
export type AuthorizationHeader = Record<string, string>;

/**
 * What an auth integration lends to `userAuthenticationService`, such as the
 * OIDC routes or a token in the URL.
 */
export interface UserAuthenticationImplementation {
  /** The headers for a request, or undefined to send none. */
  getAuthorizationHeader: () => AuthorizationHeader | undefined;
  /**
   * Called when a private route has no user, for example to start a sign-in.
   * `PrivateRoute` renders what it returns.
   */
  handleUnauthenticated: () => ReactNode | void;
}
