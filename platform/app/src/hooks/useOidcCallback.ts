import { useEffect, useEffectEvent, useRef } from 'react';

/**
 * An OIDC callback consumes a single response. Reuse the pending operation when
 * React replays an effect. Leaving the route detaches both continuations.
 */
export function useOidcCallback<T extends 'signinRedirectCallback' | 'signoutRedirectCallback'>(
  manager: Record<T, () => Promise<unknown>>,
  method: T,
  onSuccess: (result: unknown) => void,
  onFailure: () => void
) {
  const succeed = useEffectEvent(onSuccess);
  const fail = useEffectEvent(onFailure);
  const pending = useRef<{ manager: typeof manager; method: T; response: Promise<unknown> }>(null);

  useEffect(() => {
    let current = true;
    if (pending.current?.manager !== manager || pending.current.method !== method) {
      const redeem = async () => manager[method]();
      pending.current = { manager, method, response: redeem() };
    }
    pending.current.response
      .then(result => {
        if (current) {
          succeed(result);
        }
      })
      .catch(() => {
        if (current) {
          fail();
        }
      });
    return () => {
      current = false;
    };
  }, [manager, method]);
}
