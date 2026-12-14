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

## Authentication models

A deployment uses one of four authentication models. The model decides which settings of this
page protect the deployment. "Signed in" means that `userAuthenticationService` has an
`Authorization` header.

| Model | Example | Signed in | What controls the requests |
|---|---|---|---|
| No authentication | `default.js` | No | Only the limits of [Where the viewer loads from](#where-the-viewer-loads-from). |
| A cookie session at a reverse proxy | The Docker Keycloak recipes ([User Account Control](./user-account-control.md)) | No | The proxy, and the limits of [Where the viewer loads from](#where-the-viewer-loads-from). |
| OIDC in the app configuration (`oidc`) | `google.js` | Yes | The rules of [Which requests get the authorization header](#which-requests-get-the-authorization-header). |
| A token from another application | The `?token=` parameter, or an extension that sets the `userAuthenticationService` implementation | Yes | The rules of [Which requests get the authorization header](#which-requests-get-the-authorization-header). |

- **Cookie session.** The app configuration has no `oidc` key, and the viewer sends no
  `Authorization` header. Thus, the rules for the authorization header have no effect. The
  browser sends the session cookie with every load to the viewer origin: data, images,
  customization files and a `?configUrl=` configuration. The `?url=` check of
  [Securing dynamic datasource URLs](#securing-dynamic-datasource-urls) lets a URL on any origin
  load, because the user is not signed in.
- **OIDC.** The OIDC client also sends the token to the identity provider, for example to
  `revoke_uri` on sign-out when `revokeAccessTokenOnSignout` is `true`.
- **A token in the URL.** The `?token=` value goes to the browser history and to the server logs
  before the viewer removes it from the URL. An application that starts the viewer can give the
  token off the URL, through an extension that sets the `userAuthenticationService`
  implementation.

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

These rules control the header only, not the load. The viewer still loads a `BulkDataURI` on a
host that the rules do not allow, but with no header.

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

An entry changes the authorization header and the thumbnail settings only. It does not change the
URL of a request: a root in an entry has no effect, and the viewer does not read `RetrieveURL`.
The `RetrieveAETitle` comes from the archive, so the archive can select any entry that the
configuration has.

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
The `dicomwebproxy` and `dicomjson` data sources load a configuration or DICOM JSON metadata from
the `?url=` query parameter. The data source setting
`dangerouslyAllowedOriginsForAuthenticatedEnvironments` decides if the viewer can load that URL.
The setting does not send the authorization header to that URL, or to the servers that the loaded
data names.

The viewer checks the `?url=` value in this order:

1. A URL that is not HTTP or HTTPS, or that has a fragment, a user name or a password, never
   loads.
2. When the user is not signed in, a URL on any origin loads. A cookie session does not count as
   signed in (see [Authentication models](#authentication-models)).
3. A URL on the viewer origin loads.
4. A URL on an origin of the list loads.
5. Any other URL does not load. The viewer gives the error `Blocked remote configuration origin`.

An entry of the list is a bare origin: `scheme://host[:port]`, for example
`'https://config.example.com'` or `'http://localhost:5000'`. The scheme and the port must match.
The viewer ignores an entry with a user name, a password, a path, a query or a fragment, and logs
an error. Give the list as an array: the viewer ignores a string value.

The viewer fetches the URL with `mode: 'cors'`, `credentials: 'same-origin'`, `redirect: 'error'`
and `referrerPolicy: 'no-referrer'`, and with no `Authorization` header. A fetch to the viewer
origin sends the cookies of the viewer origin. A redirect makes the fetch fail.

The viewer uses the returned data as it is, except for the authorization header: a
`dicomwebproxy` payload cannot allow it. See
[DICOMweb Proxy](../configuration/dataSources/dicom-web-proxy.md#authorization-header). The
viewer does not check the roots of a returned configuration, or the URLs of the instances in
returned DICOM JSON.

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

## Where the viewer loads from

This section lists the settings that make the viewer load a URL. The viewer adds the
`Authorization` header only to a request of a data source, or of code that asks
`userAuthenticationService` for the header of one request. An image, a script, a style sheet and
a plain `fetch()` never get the header. The browser sends the cookies of the target origin with
each load. Thus, in a deployment with a cookie session, each load to the viewer origin is an
authenticated request.

| Setting | What the viewer loads | Authorization header | Limit to the viewer origin and a path |
|---|---|---|---|
| `dangerouslyUseDynamicConfig` (`?configUrl=`) | The whole app configuration | No | `origins: ['/']` and an anchored `regex` |
| `customizationUrlPrefixes` (`?customization=`) | JSONC customization files | Only from a `loadResource` function | Relative prefixes only |
| `dicomwebproxy`, `dicomjson` (`?url=`) | A data source configuration, or DICOM JSON | No | Only for a signed-in user: leave the list empty. A path limit is not possible. |
| Data source roots (`qidoRoot`, `wadoRoot`, `wadoUriRoot`, `stowRoot`) | DICOMweb requests | [The rules](#which-requests-get-the-authorization-header) | Relative roots, such as `'/dicomweb'` |
| A `BulkDataURI`, the `url` of a DICOM JSON instance, the roots of a proxy configuration | Bulk data, images, DICOMweb requests | [The rules](#which-requests-get-the-authorization-header) | Not possible. The data can name any host. |
| `merge` data source (`seriesMerge`) | The requests of each source | The rules of each source | Only when each source has the limit |
| `routerBasename`, `PUBLIC_URL` | The viewer files, locales, codecs, `customizations/` | No | Always |
| `extensions[]` (`importPath`, `styles`) | Plugin code | No | `runtimePluginOrigins: ['/']` |
| `whiteLabeling.createLogoComponentFn` | The images that the function renders | No | The deployment writes the function |
| Customization values | Image URLs in the values | No | The viewer does not check these URLs |

### Dynamic configuration (`?configUrl=`)

The fetched JSON replaces the whole app configuration. Thus, the origin of the URL controls the
data sources, the plugins and every setting on this page. The feature is off by default.

```js
dangerouslyUseDynamicConfig: {
  enabled: true,
  origins: ['/'],                       // the viewer origin
  regex: /^https?:\/\/[^/]+\/configs\//, // optional; must start with ^
},
```

- The configuration must have `origins`, `regex`, or both. With both, the URL must pass both. An
  entry of `origins` resolves against the viewer page, so `'/'` is the viewer origin. The regex
  tests the absolute URL.
- The check does not depend on a signed-in user. The fetch sends no `Authorization` header.
- The viewer keeps `configUrl` in the URL when the user goes between the study list and the
  viewer.

### Customization files (`?customization=`)

```js
customizationUrlPrefixes: {
  default: './customizations/',                               // ?customization=tools/ctPresets
  '/remote/': 'https://cdn.example.com/ohif-customizations/', // ?customization=/remote/site-a
},
loadResource: ({ url, defaultLoad }) => defaultLoad(url, { headers }), // optional
```

- With no prefixes (the default), a `?customization=` value stops the start of the viewer.
- The value cannot be a full URL or contain `..`, also in percent-encoded form. The final URL must
  stay in the directory of its prefix.
- A relative prefix, such as `'./customizations/'`, resolves under the viewer origin and
  `PUBLIC_URL`. Use only relative prefixes to keep the loads on the viewer origin and in that
  path.
- The fetch sends no `Authorization` header. Only the `loadResource` function of the app
  configuration can add a header.

### Merge data source

The study query goes to each source in `seriesMerge.dataSourceNames`. The first source in the
configured order keeps a series: `defaultDataSourceName` first, then `dataSourceNames`. The
metadata and image requests of the series go to that source, with the authorization rules of that
source. The `RetrieveAETitle` of a series does not select the source.

### Requests that do not use the rules

- The microscopy DICOMweb client sends the header to the `wadoRoot` of the active data source,
  also when `allowAuthorization` is `false`.
- The Google Cloud configuration API sends the header to `cloudresourcemanager.googleapis.com`
  and `healthcare.googleapis.com`, also when the app configuration has
  `allowAuthorization: false`.
- The OIDC client sends the token to the identity provider (see
  [Authentication models](#authentication-models)).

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
