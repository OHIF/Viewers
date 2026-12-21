import { PubSubService } from '../_shared/pubSubServiceInterface';
import isAuthorizationAllowed, {
  AppAuthorizationConfig,
  AuthorizationRequest,
} from '../../utils/isAuthorizationAllowed';

class UserAuthenticationService extends PubSubService {
  public static readonly EVENTS = {};

  public static REGISTRATION = {
    name: 'userAuthenticationService',
    altName: 'UserAuthenticationService',
    create: ({ configuration = {} }) => {
      return new UserAuthenticationService(configuration);
    },
  };

  serviceImplementation = {
    _getState: () => console.warn('getState() NOT IMPLEMENTED'),
    _setUser: () => console.warn('_setUser() NOT IMPLEMENTED'),
    _getUser: () => console.warn('_getUser() NOT IMPLEMENTED'),
    _getAuthorizationHeader: () => {}, // TODO: Implement this method
    _handleUnauthenticated: () => console.warn('_handleUnauthenticated() NOT IMPLEMENTED'),
    _reset: () => console.warn('reset() NOT IMPLEMENTED'),
    _set: () => console.warn('set() NOT IMPLEMENTED'),
  };

  /**
   * The authorization settings of the app configuration. They are copied when the service is
   * created, so a later change of the app configuration does not change them.
   */
  private readonly authorizationConfig: Readonly<AppAuthorizationConfig>;

  constructor(configuration: AppAuthorizationConfig = {}) {
    super(UserAuthenticationService.EVENTS);
    this.serviceImplementation = {
      ...this.serviceImplementation,
    };
    const { allowAuthorization, dangerouslySendAuthorizationHeaderHosts: hosts } = configuration;
    this.authorizationConfig = Object.freeze({
      allowAuthorization,
      dangerouslySendAuthorizationHeaderHosts: Array.isArray(hosts)
        ? Object.freeze([...hosts])
        : hosts,
    });
  }

  public getState() {
    return this.serviceImplementation._getState();
  }

  public setUser(user) {
    return this.serviceImplementation._setUser(user);
  }

  public getUser() {
    return this.serviceImplementation._getUser();
  }

  /**
   * Gets the authorization header.
   *
   * With a request, the header is returned only when the app configuration and the settings of
   * the data source allow it for that request (see `utils.isAuthorizationAllowed`). The request
   * also goes to the implementation, which can choose the header for it.
   *
   * Without a request, the header is not filtered.
   */
  public getAuthorizationHeader(request?: AuthorizationRequest) {
    if (request && !isAuthorizationAllowed(request, this.authorizationConfig)) {
      return undefined;
    }
    return this.serviceImplementation._getAuthorizationHeader(request);
  }

  public handleUnauthenticated() {
    return this.serviceImplementation._handleUnauthenticated();
  }

  public reset() {
    return this.serviceImplementation._reset();
  }

  public set(state) {
    return this.serviceImplementation._set(state);
  }

  public setServiceImplementation({
    getState: getStateImplementation,
    setUser: setUserImplementation,
    getUser: getUserImplementation,
    getAuthorizationHeader: getAuthorizationHeaderImplementation,
    handleUnauthenticated: handleUnauthenticatedImplementation,
    reset: resetImplementation,
    set: setImplementation,
  }) {
    if (getStateImplementation) {
      this.serviceImplementation._getState = getStateImplementation;
    }
    if (setUserImplementation) {
      this.serviceImplementation._setUser = setUserImplementation;
    }
    if (getUserImplementation) {
      this.serviceImplementation._getUser = getUserImplementation;
    }
    if (getAuthorizationHeaderImplementation) {
      this.serviceImplementation._getAuthorizationHeader = getAuthorizationHeaderImplementation;
    }
    if (handleUnauthenticatedImplementation) {
      this.serviceImplementation._handleUnauthenticated = handleUnauthenticatedImplementation;
    }
    if (resetImplementation) {
      this.serviceImplementation._reset = resetImplementation;
    }
    if (setImplementation) {
      this.serviceImplementation._set = setImplementation;
    }
  }
}

export default UserAuthenticationService;
