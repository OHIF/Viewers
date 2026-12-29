import { useSyncExternalStore } from 'react';
import type { ComponentType } from 'react';

type ServiceComponent<P> = {
  getCustomComponent?: () => ComponentType<P> | null;
  subscribeToCustomComponent?: (notify: () => void) => () => void;
};

const noSubscription = () => () => {};
const noComponent = () => null;

/** Watch the bound component, including late registration and release. */
export function useServiceComponent<P>(service?: ServiceComponent<P> | null) {
  const getComponent = service?.getCustomComponent ?? noComponent;
  return useSyncExternalStore(
    service?.subscribeToCustomComponent ?? noSubscription,
    getComponent,
    getComponent
  );
}
