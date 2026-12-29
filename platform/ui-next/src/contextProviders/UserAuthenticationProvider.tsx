import React, { createContext, useContext, useSyncExternalStore, type ReactNode } from 'react';
import type { UserAuthenticationService } from '@ohif/core';

type UserAuthenticationState = ReturnType<UserAuthenticationService['getState']>;

/** The service methods `useUserAuthentication()` gives, bound to the service. */
type UserAuthenticationApi = Pick<
  UserAuthenticationService,
  | 'getState'
  | 'setUser'
  | 'getUser'
  | 'getAuthorizationHeader'
  | 'handleUnauthenticated'
  | 'reset'
  | 'set'
>;

/** `[state, api]`. Outside a provider: no user, private routes open, no api. */
type UserAuthenticationContextValue = [UserAuthenticationState, UserAuthenticationApi | null];

const DEFAULT_STATE: UserAuthenticationState = {
  user: null,
  enabled: false,
};

export const UserAuthenticationContext = createContext<UserAuthenticationContextValue>([
  DEFAULT_STATE,
  null,
]);

/**
 * Gives the service's user and `enabled` to the tree. The state lives in the
 * service, which every api call changes at once, so a caller reads the new
 * state before the next render, and a remounted provider keeps it. The
 * provider lends the service nothing.
 */
export function UserAuthenticationProvider({
  children,
  service,
}: {
  children: ReactNode;
  service: UserAuthenticationService;
}) {
  const state = useSyncExternalStore(service.subscribeToState, service.getState, service.getState);

  const api: UserAuthenticationApi = {
    getState: service.getState,
    setUser: service.setUser,
    getUser: service.getUser,
    getAuthorizationHeader: service.getAuthorizationHeader,
    handleUnauthenticated: service.handleUnauthenticated,
    reset: service.reset,
    set: service.set,
  };

  return (
    <UserAuthenticationContext.Provider value={[state, api]}>
      {children}
    </UserAuthenticationContext.Provider>
  );
}

export default UserAuthenticationProvider;

const UserAuthenticationConsumer = UserAuthenticationContext.Consumer;
export { UserAuthenticationConsumer };

export const useUserAuthentication = () => useContext(UserAuthenticationContext);
