import { PubSubService } from '../_shared/pubSubServiceInterface';
import { ServiceImplementation } from '../_shared/ServiceImplementation';
import type {
  AuthorizationHeader,
  UserAuthenticationImplementation,
  UserAuthenticationState,
} from './types';

/**
 * Keeps one viewer's signed-in user and whether private routes need one, and
 * lends the viewer the request headers and the sign-in of its auth
 * integration. The state lives here, not in `UserAuthenticationProvider`: a
 * caller reads a change at once, and the state outlasts mode changes and a
 * remount of the provider.
 */
class UserAuthenticationService extends PubSubService {
  public static readonly EVENTS = {};

  public static REGISTRATION = {
    name: 'userAuthenticationService',
    altName: 'UserAuthenticationService',
    create: (): UserAuthenticationService => new UserAuthenticationService(),
  };

  private state: Readonly<UserAuthenticationState> = { user: null, enabled: false };
  private readonly stateListeners = new Set<{ notify: () => void }>();

  private readonly implementation = new ServiceImplementation<UserAuthenticationImplementation>({
    getAuthorizationHeader: () => undefined,
    handleUnauthenticated: () => {
      console.warn('_handleUnauthenticated() NOT IMPLEMENTED');
    },
  });

  // The methods are bound to this service, so a caller may keep one and call
  // it later. `reset` overrides a method of PubSubService and so stays a
  // method; it is bound here.
  constructor() {
    super(UserAuthenticationService.EVENTS);
    this.reset = this.reset.bind(this);
  }

  /** The state: the same object until the next change. */
  public getState = (): Readonly<UserAuthenticationState> => this.state;

  /**
   * Calls `notify` after each change of `getState()`.
   *
   * @returns Removes this subscription only.
   */
  public subscribeToState = (notify: () => void): (() => void) => {
    const listener = { notify };
    this.stateListeners.add(listener);
    return () => {
      this.stateListeners.delete(listener);
    };
  };

  public getUser = (): unknown => this.state.user;

  public setUser = (user: unknown): void => {
    this.publish({ ...this.state, user });
  };

  /** Merges `state` into the state, such as `{ enabled: true }`. */
  public set = (state: Partial<UserAuthenticationState>): void => {
    this.publish({ ...this.state, ...state });
  };

  /**
   * Signs the user out of this viewer: clears the user and whatever else
   * `set` stored. Keeps `enabled`, so a private route asks for a sign-in again
   * rather than opening, and keeps the integration's bindings.
   */
  public reset(): void {
    this.publish({ user: null, enabled: this.state.enabled });
  }

  /** The bound integration's headers for a request, or undefined. */
  public getAuthorizationHeader = (): AuthorizationHeader | undefined =>
    this.implementation.get('getAuthorizationHeader')();

  /** Runs the bound integration's sign-in and returns what `PrivateRoute` renders. */
  public handleUnauthenticated = (): ReturnType<
    UserAuthenticationImplementation['handleUnauthenticated']
  > => this.implementation.get('handleUnauthenticated')();

  /**
   * Lends the service an auth integration's `getAuthorizationHeader` or
   * `handleUnauthenticated`. Members left unset keep their current binding.
   *
   * @returns Releases this binding. A newer binding stays in place.
   */
  public setServiceImplementation = (
    implementation: Partial<UserAuthenticationImplementation>
  ): (() => void) => this.implementation.bind(implementation);

  private publish(state: Readonly<UserAuthenticationState>): void {
    this.state = state;
    this.stateListeners.forEach(listener => listener.notify());
  }
}

export default UserAuthenticationService;
