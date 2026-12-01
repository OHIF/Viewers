---
sidebar_position: 6
sidebar_label: Auth
title: Authorization and Authentication
summary: Guide to configuring OpenID-Connect authentication in OHIF Viewer, including setup of authorization flows, token handling, and implementation details for securing access to medical imaging data.
---

# Authorization and Authentication
The OHIF Viewer can be configured to work with authorization servers that support one or more of the OpenID-Connect authorization flows. The Viewer finds it's OpenID-Connect settings on the oidc configuration key. You can set these values in your configuration files. For instance you can take a look at our
`google.js` configuration file.


```js
oidc: [
  {
    // ~ REQUIRED
    authority: 'https://accounts.google.com',
    client_id: '723928408739-k9k9r3i44j32rhu69vlnibipmmk9i57p.apps.googleusercontent.com',
    redirect_uri: '/callback',
    response_type: 'id_token token',
    scope: 'email profile openid https://www.googleapis.com/auth/cloudplatformprojects.readonly https://www.googleapis.com/auth/cloud-healthcare', // email profile openid
    // ~ OPTIONAL
    post_logout_redirect_uri: '/logout-redirect.html',
    revoke_uri: 'https://accounts.google.com/o/oauth2/revoke?token=',
    automaticSilentRenew: true,
    revokeAccessTokenOnSignout: true,
  },
],
```

You need to provide the following information:
- authority: The URL of the authorization server.
- client_id: The client id of your application (provided by the authorization server).
- redirect_uri: The callback URL of your application.
- response_type: The response type of the authorization flow (e.g. id_token token, [learn more about different flows](https://darutk.medium.com/diagrams-of-all-the-openid-connect-flows-6968e3990660)).
- scope: The scopes that your application needs to access
- post_logout_redirect_uri: The URL that the user will be redirected to after logout.
- revoke_uri: The URL that the user will be redirected to after logout.
- automaticSilentRenew: If true, the user will be automatically logged in after the token expires.
- revokeAccessTokenOnSignout: If true, the access token will be revoked on logout.



## How it works
The Viewer uses the `userAuthenticationService` to set the OpenID-Connect settings. The `userAuthenticationService` is a singleton service that is responsible for authentication and authorization. It is initialized by the app and you can grab it
from the `servicesManager`

```js
const userAuthenticationService = servicesManager.services.userAuthenticationService;
```

Then the userAuthenticationService will inject the token as Authorization header in the requests that are sent to the server (both metadata
and pixelData). It sends the header only to the hosts that the configuration allows. See the next section.

## Which requests get the authorization header

A data source asks the `userAuthenticationService` for the header of each request, with the URL
of the request. The service gives no header for a request to a host that the configuration does
not allow. Thus, a URL in the study metadata, such as a `BulkDataURI` on another server, does not
get the token.

The settings of the app configuration and of the data source of the request decide:

1. The app configuration `allowAuthorization: false` turns the header off for every request.
2. The data source `allowAuthorization: false` turns the header off for every request of the
   data source.
3. The data source `allowAuthorization: true` sends the header to any host.
4. The app configuration `allowAuthorization: true` sends the header to any host, for each data
   source that sets neither `allowAuthorization` nor `allowAuthorizationHeaderHosts`.
5. Otherwise, the header goes only to the allowed hosts:
   - the origins of the data source roots: `qidoRoot`, `wadoRoot`, `stowRoot`, `wadoUriRoot` and
     `wadoUri`;
   - the hosts in the `allowAuthorizationHeaderHosts` of the data source;
   - the hosts in the `dangerouslySendAuthorizationHeaderHosts` of the app configuration.

`allowAuthorization: true` is dangerous: the token of the user goes to any URL in the study
metadata. Prefer a list of hosts.

A request with a URL that is not HTTP or HTTPS never gets the header.

```js
window.config = {
  // The token also goes to the image server of every data source.
  dangerouslySendAuthorizationHeaderHosts: ['images.example.com'],
  dataSources: [
    {
      namespace: '@ohif/extension-default.dataSourcesModule.dicomweb',
      sourceName: 'dicomweb',
      configuration: {
        name: 'dicomweb',
        qidoRoot: 'https://archive.example.com/dicomweb',
        wadoRoot: 'https://archive.example.com/dicomweb',
        // The token also goes to the bulk data server of this data source.
        allowAuthorizationHeaderHosts: ['bulkdata.example.com:8443'],
      },
    },
  ],
};
```

### Host entries

`allowAuthorizationHeaderHosts` and `dangerouslySendAuthorizationHeaderHosts` take a list of host
entries, or one string with the entries separated by commas. A host entry is a host, not a URL:

- `'archive.example.com'`: that host on the default port of HTTP or HTTPS.
- `'archive.example.com:8443'`: that host on that port.
- `'[::1]:8042'`: an IPv6 address on that port. Write an IPv6 address in brackets.
- `'/'`: the origin of the viewer.

The host match ignores letter case. An entry does not match the subdomains of its host. An
entry with a scheme or a path, such as `'https://archive.example.com'`, matches no request.

### Settings for the series of one archive

A [`configurationByAe`](../configuration/dataSources/dicom-web.md#configurationbyae) entry of a
DICOMweb data source can set `allowAuthorization` and `allowAuthorizationHeaderHosts` for the
series of one archive. For the requests of those series, the settings of the entry replace the
settings of the data source. For example, the token also goes to a second host for the series of
`MIRRORAE`, and to no host for the series of `PUBLICAE`:

```js
configuration: {
  name: 'dicomweb',
  qidoRoot: 'https://archive.example.com/dicomweb',
  wadoRoot: 'https://archive.example.com/dicomweb',
  enableStudyLazyLoad: true,
  configurationByAe: {
    MIRRORAE: { allowAuthorizationHeaderHosts: ['mirror.example.com'] },
    PUBLICAE: { allowAuthorization: false },
  },
},
```

The data source finds the `RetrieveAETitle` of a series in the QIDO series response, so the
entry applies only when `enableStudyLazyLoad` is `true`. A request that is not for one series,
such as a study search, uses the settings of the data source.

### Image requests

The image loader asks the data source of the instance for the header of each image request.
Thus, the settings of that data source and of its `configurationByAe` entry apply. An image
without such an instance, such as an image of a DICOM JSON data source, uses the settings of the
active data source. A DICOM JSON data source has no roots, so its images get the header only
from the app configuration settings.

### Data sources whose configuration comes from a URL

The configuration that the DICOMweb Proxy fetches from its `?url=` cannot allow the header. See
[DICOMweb Proxy](../configuration/dataSources/dicom-web-proxy.md#authorization-header).

### Custom code

Code that sends its own requests can ask the service for the header of a request:

```js
const headers = userAuthenticationService.getAuthorizationHeader({
  url,
  dataSourceConfig: dataSource.getConfig(),
});
```

`url` is the URL of the request. `dataSourceConfig` is the configuration of the data source that
sends it. Without `dataSourceConfig`, only the app configuration settings decide. The service
gives `undefined` for a request that the settings do not allow. A call without a request gives
the header with no check, as before, so prefer a call with a request.

## Token based authentication in URL
Sometimes (although not recommended), some servers like to send the token
in the query string. In this case, the viewer will automatically grab the token from the query string
and add it to the userAuthenticationService and remove it from the query string (to prevent it from being logged in the console
in future requests).

and example would be

```js
http://localhost:3000/viewer?StudyInstanceUIDs=1.2.3.4.5.6.6.7&token=e123125jsdfahsdf
```



## Securing dynamic datasource URLs
When using `dicomwebproxy` or `dicomjson` data sources with a runtime `?url=...` query parameter,
configure explicit trust boundaries to prevent credential exfiltration.

Use these datasource configuration options:

- `dangerouslyAllowedOriginsForAuthenticatedEnvironments`: Origin allowlist used only when the viewer is running in an authenticated environment. Entries may use `http://` or `https://` and can include localhost origins.

Allowed entry format for `dangerouslyAllowedOriginsForAuthenticatedEnvironments`:

- Must be a bare origin only: `scheme://host[:port]`
- `http://` and `https://` are both allowed
- Localhost is allowed when explicitly listed (for example, `http://localhost:5000`)
- Must not include username/password, path, query string, or hash
- Invalid entries are ignored and logged as misconfigured

Policy summary:

- In unauthenticated environments, any HTTP(S) `?url=` origin is allowed.
- In authenticated environments, same-origin `?url=` values are allowed by default.
- In authenticated environments, cross-origin `?url=` values must be present in `dangerouslyAllowedOriginsForAuthenticatedEnvironments`, otherwise loading fails closed.
- In unauthenticated environments, cross-origin config URLs are fetched with:
  - `method: 'GET'`
  - `mode: 'cors'`
  - `credentials: 'omit'`
  - `redirect: 'error'`
  - `referrerPolicy: 'no-referrer'`
- In unauthenticated environments, same-origin config URLs use a plain `fetch()` call (browser default `credentials: 'same-origin'`).
- Same-origin config URLs are fetched using simple fetch behavior (so same-origin session/cookie auth is preserved).
- In authenticated environments, allowlisted cross-origin config URLs are fetched using simple fetch behavior.
- Returned datasource configuration payloads are consumed as-is (no additional URL/config scrubbing), except for the authorization header: a `dicomwebproxy` payload cannot allow it. See [DICOMweb Proxy](../configuration/dataSources/dicom-web-proxy.md#authorization-header).

Example:

```js
dataSources: [
  {
    namespace: '@ohif/extension-default.dataSourcesModule.dicomwebproxy',
    sourceName: 'dicomwebproxy',
    configuration: {
      name: 'dicomwebproxy',
      dangerouslyAllowedOriginsForAuthenticatedEnvironments: [
        'https://config.example.com',
        'http://localhost:5000',
      ],
    },
  },
]
```

## Implicit Flow vs Authorization Code Flow

The Viewer supports both the Implicit Flow and the Authorization Code Flow. The Implicit Flow is the default currently, as it is easier to set up and use. However, you can opt for better security by using the Authorization Code Flow. To do so, add `useAuthorizationCodeFlow` to the configuration and change the `response_type` from `id_token token` to `code`.

Read more about Implicit Flow vs Authorization Code Flow [here](https://documentation.openiddict.com/guides/choosing-the-right-flow.html#:~:text=The%20implicit%20flow%20is%20similar,when%20using%20response_mode%3Dform_post%20) and [here](https://medium.com/@alysachan830/the-basics-of-oauth-2-0-authorization-code-implicit-flow-state-and-pkce-ed95d3478e1c)

```js
oidc: [
  {
    authority: 'https://accounts.google.com',
    client_id: '723928408739-k9k9r3i44j32rhu69vlnibipmmk9i57p.apps.googleusercontent.com',
    redirect_uri: '/callback',
    scope: 'email profile openid',
    post_logout_redirect_uri: '/logout-redirect.html',
    revoke_uri: 'https://accounts.google.com/o/oauth2/revoke?token=',
    revokeAccessTokenOnSignout: true,
    automaticSilentRenew: true,
    // CHANGE THESE *****************************
    response_type: 'code',
    useAuthorizationCodeFlow: true,
  },
],
```

In fact, since browsers are blocking third-party cookies, the Implicit Flow will cease functioning in the future (not specific to OHIF). Read more [here](https://support.okta.com/help/s/article/FAQ-How-Blocking-Third-Party-Cookies-Can-Potentially-Impact-Your-Okta-Environment?language=en_US). It is recommended to use the Authorization Code Flow and begin migrating to it.

:::note
For the Authorization Code Flow, when authenticating against Google, you must add the `client_secret` to the configuration as well. Unfortunately, this seems to occur only with Google.
:::
