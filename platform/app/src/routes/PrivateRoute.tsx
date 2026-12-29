import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react';
import { useUserAuthentication } from '@ohif/ui-next';

/** Starts a sign-in, for example, and returns what the route shows meanwhile. */
type HandleUnauthenticated = () => ReactNode | void;

type PrivateRouteProps = {
  children: ReactNode;
  handleUnauthenticated: HandleUnauthenticated;
};

/**
 * Shows `children` while the viewer has a user or needs none, and otherwise
 * what `handleUnauthenticated` returns. It calls `handleUnauthenticated` once
 * each time the route finds no user, on its first render or after a reset,
 * and only after that render commits: the call starts a sign-in, so a render
 * that React repeats or discards never starts another.
 */
export function PrivateRoute({ children, handleUnauthenticated }: PrivateRouteProps) {
  const [{ user, enabled }] = useUserAuthentication();

  if (enabled && !user) {
    // A new one mounts each time the route loses its user.
    return <SignIn handleUnauthenticated={handleUnauthenticated} />;
  }

  return children;
}

/** One sign-in, showing what `handleUnauthenticated` returned. */
function SignIn({ handleUnauthenticated }: Pick<PrivateRouteProps, 'handleUnauthenticated'>) {
  const [signIn] = useState(createSignIn);
  const shown = useSyncExternalStore(signIn.subscribe, signIn.getShown, signIn.getShown);

  useEffect(() => {
    signIn.start(handleUnauthenticated);
  }, [signIn, handleUnauthenticated]);

  return shown;
}

/**
 * Calls `handleUnauthenticated` the first time it starts and never again, not
 * for a new callback nor when React runs the effect again. The call is made in
 * an effect, which must not set state synchronously, so what it returned is
 * kept here and read with `useSyncExternalStore`.
 */
function createSignIn() {
  let started = false;
  let shown: ReactNode = null;
  const listeners = new Set<() => void>();

  return {
    getShown: (): ReactNode => shown,
    subscribe: (notify: () => void) => {
      listeners.add(notify);
      return () => {
        listeners.delete(notify);
      };
    },
    start: (handleUnauthenticated: HandleUnauthenticated) => {
      if (started) {
        return;
      }
      started = true;
      const result = handleUnauthenticated();
      shown = typeof result === 'undefined' ? null : result;
      listeners.forEach(notify => notify());
    },
  };
}

export default PrivateRoute;
