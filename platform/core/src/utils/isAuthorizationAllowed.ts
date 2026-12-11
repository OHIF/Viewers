import getSeriesConfiguration from './getSeriesConfiguration';

/**
 * What a request reads or writes. The filter does not use it. It goes to the
 * `getAuthorizationHeader` implementation, which can choose the header for each kind of request.
 */
export type AuthorizationRequestKind =
  | 'qido'
  | 'wado'
  | 'bulkdata'
  | 'frame'
  | 'thumbnail'
  | 'stow'
  | 'reject';

/**
 * The settings that control which requests of a data source get the authorization header.
 * A data source, an entry of its `configurationByAe` and the `authorizationLimit` of a data
 * source can set them.
 */
export type AuthorizationSettings = {
  /**
   * - `false`: the requests do not get the authorization header.
   * - `true`: the requests to any host get the authorization header. This is dangerous.
   * - Not set: only the requests to the allowed hosts get the authorization header.
   */
  allowAuthorization?: boolean;
  /**
   * More hosts that get the authorization header. See `isOnAllowedHost` for the format.
   */
  allowAuthorizationHeaderHosts?: string | readonly string[];
};

export type AuthorizationDataSourceConfig = AuthorizationSettings & {
  qidoRoot?: string;
  wadoRoot?: string;
  stowRoot?: string;
  wadoUriRoot?: string;
  wadoUri?: string;
  configurationByAe?: Record<string, AuthorizationSettings & Record<string, unknown>>;
  /**
   * The settings of a data source whose configuration comes from a URL, such as the DICOMweb
   * proxy, taken from its own static configuration. When this is set, only these settings can
   * allow the authorization header, and the hosts of the roots are not allowed hosts. The
   * configuration from the URL can only turn the header off.
   */
  authorizationLimit?: AuthorizationSettings & {
    configurationByAe?: Record<string, AuthorizationSettings>;
  };
};

/**
 * The authorization settings of the app configuration.
 */
export type AppAuthorizationConfig = {
  /**
   * - `false`: no request gets the authorization header.
   * - `true`: the requests to any host get the authorization header, unless the data source
   *   settings limit them. This is dangerous.
   * - Not set: the data source settings decide.
   */
  allowAuthorization?: boolean;
  /**
   * Hosts that get the authorization header from every data source. See `isOnAllowedHost` for
   * the format.
   */
  dangerouslySendAuthorizationHeaderHosts?: string | readonly string[];
};

export type AuthorizationRequest = {
  /**
   * The URL of the request, the root URL that the request goes to, or the image ID of an image
   * request.
   */
  url: string;
  kind?: AuthorizationRequestKind;
  /** The configuration of the data source that sends the request. */
  dataSourceConfig?: AuthorizationDataSourceConfig;
  /** The RetrieveAETitle of the series. It selects the `configurationByAe` entry. */
  retrieveAETitle?: string | string[];
  StudyInstanceUID?: string;
  SeriesInstanceUID?: string;
  SOPInstanceUID?: string;
  imageId?: string;
};

/** A request of a data source. The data source adds its own configuration. */
export type DataSourceAuthorizationRequest = Omit<AuthorizationRequest, 'dataSourceConfig'>;

/** The image loader schemes that come before the URL in an image ID. */
const IMAGE_ID_SCHEMES = ['wadors:', 'wadouri:', 'dicomweb:'];

const DEFAULT_PORTS = { 'http:': '80', 'https:': '443' };

/** A host name or an IPv6 address in brackets, and an optional port. */
const HOST_ENTRY = /^(\[[^\]]+\]|[^:/[\]]+)(?::(\d+))?$/;

/**
 * Tells if a request can get the authorization header.
 *
 * - The app configuration `allowAuthorization: false` turns the header off for every request.
 * - Any data source level can turn the header off with `allowAuthorization: false`: the data
 *   source, the `configurationByAe` entry of the series, or the `authorizationLimit`.
 * - `allowAuthorization: true` on the data source level that decides sends the header to any
 *   host. The app configuration `allowAuthorization: true` does the same for a data source
 *   that sets neither `allowAuthorization` nor `allowAuthorizationHeaderHosts`.
 * - Otherwise, the header goes only to the allowed hosts: the hosts of the app configuration,
 *   the hosts of the data source level that decides, and the origins of the data source roots.
 *
 * The data source level that decides is the `authorizationLimit` when it is set, otherwise the
 * data source configuration. The `configurationByAe` entry of the series replaces its settings.
 *
 * A request with an invalid URL, or a URL that is not HTTP or HTTPS, never gets the header.
 */
export default function isAuthorizationAllowed(
  request: AuthorizationRequest,
  appConfig: AppAuthorizationConfig = {}
): boolean {
  const url = parseRequestURL(request?.url);
  if (!url || appConfig.allowAuthorization === false) {
    return false;
  }

  const appHosts = toHostList(appConfig.dangerouslySendAuthorizationHeaderHosts);
  const { dataSourceConfig, retrieveAETitle } = request;
  if (!dataSourceConfig) {
    return appConfig.allowAuthorization === true || isOnAllowedHost(url, appHosts);
  }

  const settings = getSeriesConfiguration(dataSourceConfig, retrieveAETitle);
  if (settings.allowAuthorization === false) {
    return false;
  }

  const { authorizationLimit } = dataSourceConfig;
  const decidingSettings = authorizationLimit
    ? getSeriesConfiguration(authorizationLimit, retrieveAETitle)
    : settings;
  if (decidingSettings.allowAuthorization !== undefined) {
    return decidingSettings.allowAuthorization === true;
  }

  const hosts = decidingSettings.allowAuthorizationHeaderHosts;
  if (appConfig.allowAuthorization === true && hosts === undefined) {
    return true;
  }

  return (
    isOnAllowedHost(url, [...appHosts, ...toHostList(hosts)]) ||
    (!authorizationLimit && getRootOrigins(dataSourceConfig).includes(url.origin))
  );
}

/**
 * Tells if the URL is on one of the hosts. A host entry is one of:
 *
 * - `'/'`: the origin of the viewer.
 * - `'host'`: the host on the default port of HTTP or HTTPS.
 * - `'host:port'`: the host on that port.
 *
 * The host name match ignores letter case. An IPv6 address is written in brackets.
 */
export function isOnAllowedHost(url: URL, hosts: readonly string[]): boolean {
  return hosts.some(entry => {
    const host = typeof entry === 'string' ? entry.trim() : '';
    if (host === '/') {
      return url.origin === window.location.origin;
    }
    const match = HOST_ENTRY.exec(host);
    if (!match || url.hostname.toLowerCase() !== match[1].toLowerCase()) {
      return false;
    }
    return match[2] ? (url.port || DEFAULT_PORTS[url.protocol]) === match[2] : url.port === '';
  });
}

function parseRequestURL(urlOrImageId?: string): URL | undefined {
  if (typeof urlOrImageId !== 'string' || !urlOrImageId) {
    return undefined;
  }
  const scheme = IMAGE_ID_SCHEMES.find(prefix => urlOrImageId.startsWith(prefix));
  try {
    const url = new URL(
      scheme ? urlOrImageId.slice(scheme.length) : urlOrImageId,
      window.location.href
    );
    return url.protocol === 'http:' || url.protocol === 'https:' ? url : undefined;
  } catch {
    return undefined;
  }
}

function toHostList(hosts?: string | readonly string[]): readonly string[] {
  if (typeof hosts === 'string') {
    return hosts.split(',');
  }
  return Array.isArray(hosts) ? hosts : [];
}

function getRootOrigins(config: AuthorizationDataSourceConfig): string[] {
  return [config.qidoRoot, config.wadoRoot, config.stowRoot, config.wadoUriRoot, config.wadoUri]
    .map(root => parseRequestURL(root)?.origin)
    .filter(Boolean);
}
