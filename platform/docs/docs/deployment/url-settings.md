---
sidebar_position: 6.2
sidebar_label: Auth - URL settings
title: URL settings and authorization examples
summary: Each setting that makes the viewer load a URL, with an example, the requests that get the authorization header, and how to limit the loads to the viewer origin.
---

# URL settings and authorization examples

Each example below is one setting that makes the viewer load a URL. Each example gives the loads,
the requests that get the `Authorization` header, and how to limit the loads to the viewer origin
and a path.

The viewer adds the `Authorization` header only to a request of a data source, or of code that
asks `userAuthenticationService` for the header of one request. An image, a script, a style sheet
and a plain `fetch()` never get the header. The browser sends the cookies of the target origin
with each load. Thus, in a deployment with a cookie session ([F1](./authentication-models.md#f1)),
each load to the viewer origin is an authenticated request.

The overview and the rules for the header are in
[Authorization and Authentication](./authorization.md). The open design items are in the
[design notes](../development/specs/request-authorization/design.md).

| Example | Setting | Authorization header | Limit to the viewer origin and a path |
|---|---|---|---|
| [E0](#e0) | `dangerouslyUseDynamicConfig` (`?configUrl=`) | No | `origins: ['/']` and an anchored `regex` |
| [E1](#e1) | `?url=` of `dicomwebproxy` and `dicomjson` | No | Only for a signed-in user: an empty list. No path limit. |
| [E2](#e2) | `customizationUrlPrefixes` (`?customization=`) | Only from `loadResource` | Relative prefixes only |
| [E3](#e3) | DICOMweb data source roots and `BulkDataURI` | The rules | Relative roots. A `BulkDataURI` can name any host. |
| [E4](#e4) | `configurationByAe` | The rules of the entry | No change to a URL |
| [E5](#e5) | `merge` data source | The rules of each source | Only when each source has the limit |
| [E6](#e6) | `dicomwebproxy` data source | Only the static settings | The roots of the fetched configuration: not possible |
| [E7](#e7) | `dicomjson` data source | The static settings | The instance URLs: not possible |
| [E8](#e8) | Static files, plugins, logo, customization values | No | See E8 |

## E0. Dynamic configuration (`?configUrl=`) {#e0}

```js
dangerouslyUseDynamicConfig: {
  enabled: true,
  origins: ['/'],                        // the viewer origin
  regex: /^https?:\/\/[^/]+\/configs\//, // optional; must start with ^
},
```

- The fetched JSON replaces the whole app configuration. Thus, the origin of the URL controls the
  data sources, the plugins and every other example on this page. The feature is off by default.
- The configuration must have `origins`, `regex`, or both. With both, the URL must pass both.
- An entry of `origins` resolves against the viewer page, so `'/'` is the viewer origin. The
  regex tests the absolute URL, so it can limit the path.
- The check does not depend on a signed-in user. The fetch sends no `Authorization` header.
- The viewer keeps `configUrl` in the URL when the user goes between the study list and the
  viewer.

## E1. The `?url=` check of `dicomwebproxy` and `dicomjson` {#e1}

```js
configuration: {
  name: 'dicomwebproxy',
  dangerouslyAllowedOriginsForAuthenticatedEnvironments: ['https://config.example.com'],
},
```

The data source setting `dangerouslyAllowedOriginsForAuthenticatedEnvironments` decides if the
viewer can load the `?url=` value. The setting does not send the authorization header to that URL,
or to the servers that the loaded data names. The viewer checks the value in this order:

1. A URL that is not HTTP or HTTPS, or that has a fragment, a user name or a password, never
   loads.
2. When the user is not signed in, a URL on any origin loads. A cookie session does not count as
   signed in ([F1](./authentication-models.md#f1)).
3. A URL on the viewer origin loads.
4. A URL on an origin of the list loads.
5. Any other URL does not load. The viewer gives the error `Blocked remote configuration origin`.

- An entry is a bare origin: `scheme://host[:port]`. The scheme and the port must match. The
  viewer ignores an entry with a user name, a password, a path, a query or a fragment, and logs
  an error. Give the list as an array: the viewer ignores a string value.
- The fetch uses `mode: 'cors'`, `credentials: 'same-origin'`, `redirect: 'error'` and
  `referrerPolicy: 'no-referrer'`, with no `Authorization` header. A redirect makes the fetch
  fail.
- The viewer does not check the roots of a returned configuration ([E6](#e6)), or the URLs of the
  instances in returned DICOM JSON ([E7](#e7)).

## E2. Customization files (`?customization=`) {#e2}

```js
customizationUrlPrefixes: {
  default: './customizations/',                               // ?customization=tools/ctPresets
  '/remote/': 'https://cdn.example.com/ohif-customizations/', // ?customization=/remote/site-a
},
loadResource: ({ url, defaultLoad }) => defaultLoad(url, { headers }), // optional
```

- With no prefixes (the default), a `?customization=` value stops the start of the viewer. The
  files are JSONC data, never code.
- The value cannot be a full URL or contain `..`, also in percent-encoded form. The final URL must
  stay in the directory of its prefix.
- A relative prefix, such as `'./customizations/'`, resolves under the viewer origin and
  `PUBLIC_URL`. Use only relative prefixes to keep the loads on the viewer origin and in that
  path.
- The fetch sends no `Authorization` header. Only the `loadResource` function of the app
  configuration can add a header. A loaded file cannot add a prefix.
- The viewer keeps `customization` in the URL when the user goes between the study list and the
  viewer.

## E3. A DICOMweb data source {#e3}

```js
configuration: {
  name: 'dicomweb',
  qidoRoot: 'https://archive.example.com/dicomweb',
  wadoRoot: 'https://archive.example.com/dicomweb',
  allowAuthorizationHeaderHosts: ['bulkdata.example.com'],
},
```

- Loads: the roots, and each `BulkDataURI` in the metadata. An absolute `BulkDataURI` can name any
  host, and the viewer loads it.
- Header: the origins of the roots, the hosts of `allowAuthorizationHeaderHosts`, and the hosts of
  the app `dangerouslySendAuthorizationHeaderHosts`. See the
  [rules](./authorization.md#which-requests-get-the-authorization-header).
- Limit: relative roots, such as `'/dicomweb'`, keep the requests of the data source on the viewer
  origin. A `BulkDataURI` can still name another host, but gets no header. The header lists match
  a host, not a path.

## E4. Settings for the series of one archive (`configurationByAe`) {#e4}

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

- The `RetrieveAETitle` of a series in the QIDO series response selects the entry. Thus, an entry
  applies only when `enableStudyLazyLoad` is `true`. A request that is not for one series, such as
  a study search, uses the settings of the data source.
- For the requests of the series, `allowAuthorization` and `allowAuthorizationHeaderHosts` of the
  entry replace those of the data source. The origins of the data source roots still get the
  header. In the example, the token also goes to `mirror.example.com` for the series of
  `MIRRORAE`, and to no host for the series of `PUBLICAE`.
- An entry changes the authorization header and the thumbnail settings only. It does not change
  the URL of a request: a root in an entry has no effect, and the viewer does not read
  `RetrieveURL`.
- The archive sends the `RetrieveAETitle`, so the archive can select any entry that the
  configuration has.

See also [`configurationByAe`](../configuration/dataSources/dicom-web.md#configurationbyae).

## E5. The merge data source {#e5}

```js
configuration: {
  name: 'merge',
  seriesMerge: {
    defaultDataSourceName: 'dicomweb-1',
    dataSourceNames: ['dicomweb-1', 'dicomweb-2'],
  },
},
```

- The study query goes to each source. The series list is the union.
- The first source in the configured order keeps a series: `defaultDataSourceName` first, then
  `dataSourceNames`. The metadata and image requests of the series go to that source.
- Each source applies its own rules ([E3](#e3), [E4](#e4)). The merge data source adds no endpoint
  and no rule. The `RetrieveAETitle` of a series does not select the source.
- Limit: only when each source has the limit.

## E6. The DICOMweb proxy data source {#e6}

```js
configuration: {
  name: 'dicomwebproxy',
  dangerouslyAllowedOriginsForAuthenticatedEnvironments: ['https://config.example.com'],
  allowAuthorizationHeaderHosts: ['pacs.example.com'],
},
```

- Loads: the `?url=` ([E1](#e1)), then the roots in the fetched configuration with no check, then
  the `BulkDataURI` values.
- Header: only the settings of this data source in the app configuration
  (`allowAuthorization`, `allowAuthorizationHeaderHosts`, `configurationByAe`) and the app
  settings decide. The roots in the fetched configuration are not allowed hosts. The fetched
  configuration can only turn the header off.
- Limit: the `?url=` for a signed-in user only ([E1](#e1)). The fetched roots: not possible.

See also [DICOMweb Proxy](../configuration/dataSources/dicom-web-proxy.md#authorization-header).

## E7. The DICOM JSON data source {#e7}

```js
configuration: {
  name: 'dicomjson',
  dangerouslyAllowedOriginsForAuthenticatedEnvironments: ['https://config.example.com'],
},
```

- Loads: the `?url=` ([E1](#e1)), then the `url` of each instance in the JSON, with no check.
- Header: an image of a DICOM JSON instance uses the settings of the active data source. A DICOM
  JSON data source has no roots, so only its `allowAuthorizationHeaderHosts` and the app settings
  can allow the header.
- Limit: the `?url=` for a signed-in user only ([E1](#e1)). The instance URLs: not possible.

## E8. Static files and other URL settings {#e8}

| Setting | What the viewer loads | Header | Limit to the viewer origin |
|---|---|---|---|
| `routerBasename`, `PUBLIC_URL` | The viewer files, locales, codecs, `customizations/` | No | Always |
| `extensions[]` (`importPath`, `styles`) | Plugin code | No | `runtimePluginOrigins: ['/']` |
| `whiteLabeling.createLogoComponentFn` | The images that the function renders | No | The deployment writes the function |
| Customization values | Image URLs in the values | No | The viewer does not check these URLs |

These requests do not use the rules for the header:

- The microscopy DICOMweb client sends the header to the `wadoRoot` of the active data source,
  also when `allowAuthorization` is `false`.
- The Google Cloud configuration API sends the header to `cloudresourcemanager.googleapis.com`
  and `healthcare.googleapis.com`, also when the app configuration has
  `allowAuthorization: false`.
- The OIDC client sends the token to the identity provider ([F2](./authentication-models.md#f2)).
