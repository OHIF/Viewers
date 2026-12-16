---
sidebar_position: 2
sidebar_label: Implementation
title: Request authorization and URL trust — implementation requirements
summary: How the configuration controls supplied URLs, the destinations of authorization information, and the authorization systems of data sources, listed by configuration section.
---

# Request authorization and URL trust — implementation requirements

**Prefix:** `RA`. Implementation requirement groups `RA-I-RULE`, `RA-I-APP`, `RA-I-DS`,
`RA-I-AE`, `RA-I-MERGE`, `RA-I-URL`, `RA-I-CUST`, `RA-I-SYS`, `RA-I-EXCH` and `RA-I-PATH`.
**User requirements:** [requirements.md](./requirements.md).

---

:::note
`RA-U-AUTH-2` and `RA-U-URL-1` changed on 2026-12-15. `RA-I-URL-3` does not agree with
`RA-U-AUTH-2b` and `RA-U-URL-1c`: by default, neither the fetch of a `?url=` nor the requests that
follow it get authorization information. The requirements of §7 for an application that does not
sign users in do not agree with `RA-U-URL-1a`. The
[proposed configuration model](./configuration-model.md) follows the new requirement, and replaces
§3 to §9 when the maintainer accepts it.
:::

## 1. Scope

This document states how the configuration works. Each section is one section of the
configuration, so that a deployment finds each control where it configures the thing that the
control applies to. For example, the authorization of customization loads is in §7, the
customization section.

You can change this document freely when a better approach appears. A change here must still
satisfy the user requirements that each requirement cites. A change that needs a different user
requirement goes to [requirements.md](./requirements.md) first.

### 1.1 Five separate decisions

"Trust" is not one decision. The configuration keeps five decisions apart. Each has its own key
and its own default.

| # | Decision | Configured in |
|---|---|---|
| T1 | **Load**: can the viewer fetch a supplied URL at all? | §6 |
| T2 | **Header on the supplied-URL fetch**: does that fetch carry authorization information? | §6 |
| T3 | **Configuration authority**: which keys of a configuration that a supplied URL provides does the viewer apply? | §6 |
| T4 | **Header destinations**: which endpoints get authorization information? | §3, §4, §5, §7 |
| T5 | **Load destinations**: can a data request go to an endpoint at all? | §3, §4, §5 |

A key for one decision never changes another decision. A supplied URL that the viewer can load
(T1) does not by that fact get authorization information (T2, T4).

## 2. The common rule — `RA-I-RULE`

- **RA-I-RULE-1** One function decides T4 for every request: `utils.isAuthorizationAllowed(request,
  appConfig)`. Every code path that adds authorization information calls it with the request URL.
  (RA-U-AUTH-1, RA-U-AUTH-5)
- **RA-I-RULE-2** One function decides T5 for every data request: `utils.isLoadAllowed(request,
  appConfig)`. A request that it refuses is not sent, and the caller gets an error that names the
  endpoint. (RA-U-SEC-2, RA-U-AUTH-8)
- **RA-I-RULE-3** Endpoint entry format. All endpoint lists accept the same entries:
  - `'/'`: the origin that the viewer was loaded from;
  - `'host'` or `'host:port'`: a host, on the default port when no port is given;
  - `'https://host[:port]'`: an origin, which also fixes the scheme;
  - `'https://host[:port]/path'`: a URL prefix, which matches only at a path boundary.

  A string with commas is a list. The host match ignores letter case. (RA-U-AUTH-1, RA-U-URL-1)
- **RA-I-RULE-4** An entry that is not valid matches nothing, and the viewer logs one console
  error for it at start-up. (RA-U-SEC-3, RA-U-SEC-4)
- **RA-I-RULE-5** Before the match, the rule removes the image loader schemes `wadors:`,
  `wadouri:` and `dicomweb:`, and resolves a relative URL against the viewer URL. A URL that is
  not `http:` or `https:` never gets authorization information. (RA-U-SEC-3)
- **RA-I-RULE-6** A request with no URL gets no check and no authorization information. The
  unfiltered `getAuthorizationHeader()` with no request stays only for the code that decides if
  a user is signed in. (RA-U-SEC-3)
- **RA-I-RULE-7** The viewer never puts authorization information in a URL, a query parameter or
  a URL fragment. (RA-U-AUTH-7)

## 3. App configuration — `RA-I-APP`

| Key | Decision | Default | Meaning |
|---|---|---|---|
| `allowAuthorization` | T4 | not set | `false`: no request gets authorization information. `true`: every endpoint gets it, unless a data source limits it. Dangerous. |
| `dangerouslyAllowedOriginsForAuthenticatedEnvironments` | T4 | `['/']` | Endpoints that get authorization information from every data source and from requests with no data source. |
| `allowedLoadOrigins` | T5 | not set | When set, data requests go only to these endpoints, the viewer origin, and the endpoints of the configured data sources. |

- **RA-I-APP-1** The viewer reads the app keys once, at `appInit`, and freezes them in
  `userAuthenticationService`. (RA-U-SEC-1)
- **RA-I-APP-2** The default `['/']` sends authorization information to the viewer origin. A
  deployment that sets the key replaces the default, and must list `'/'` to keep it.
  (RA-U-AUTH-2)
- **RA-I-APP-3** App `allowAuthorization: false` wins over every other key. (RA-U-AUTH-4)
- **RA-I-APP-4** `dangerouslyAllowedOriginsForAuthenticatedEnvironments` is the one key for the
  endpoints that get authorization information. The key name keeps its existing meaning: the
  list of endpoints that can get authorization information in an environment where a user signs
  in. The key `dangerouslySendAuthorizationHeaderHosts` of PR #6497 is not added.
  (RA-U-AUTH-1)

## 4. Data source configuration — `RA-I-DS`

| Key | Decision | Default | Meaning |
|---|---|---|---|
| roots (`qidoRoot`, `wadoRoot`, `stowRoot`, `wadoUriRoot`, `wadoUri`) | T4, T5 | — | The origins of the roots get authorization information, and are load destinations. |
| `allowAuthorization` | T4 | not set | `false`: this data source sends no authorization information. `true`: every endpoint. Dangerous. |
| `dangerouslyAllowedOriginsForAuthenticatedEnvironments` | T4 | `[]` | More endpoints, for example a bulk data server. Adds to the app list. |
| `allowedLoadOrigins` | T5 | not set | More load destinations for this data source. |
| `bulkDataURI.allowedOrigins` | T4, T5 | the roots | The endpoints that a `BulkDataURI` can name. A `BulkDataURI` on another endpoint is not loaded. |
| `bulkDataURI.authorization` | T4 | `true` | `false`: bulk data requests send no authorization information. |
| `authorization` | T4 | `{ type: 'user' }` | The authorization system of the data source. See §8. |

- **RA-I-DS-1** The rule reads the data source keys at each request, so a change at run time
  applies to the next request. (RA-U-AUTH-4)
- **RA-I-DS-2** The data source sends each request with its own headers, through a view of the
  shared DICOMweb client (`withRequestHeaders`). It never writes the headers of the shared
  client before a request. (RA-U-AUTH-5)
- **RA-I-DS-3** `bulkDataURI.allowedOrigins` limits both the load and the header of a bulk data
  request. A `BulkDataURI` in metadata can name any endpoint, so the default is the roots of
  the data source. (RA-U-SEC-2, RA-U-AUTH-3)
- **RA-I-DS-4** The DICOMweb data source passes the request URL, the `kind` and the series
  identity to the rule for every request kind: QIDO, WADO metadata, bulk data, frames,
  thumbnails, rendered, STOW and reject. (RA-U-AUTH-5)

## 5. Settings for each AE — `RA-I-AE`

Distributed indices use RetrieveAETitle (0008,0054) to name the archive or the child data
source of a study or a series. Some put it in the study response, and some in the series
response.

| Key | Meaning |
|---|---|
| `aeSource` | Where the data source reads the AE title: `'none'` (default), `'series'`, `'study'` or `'study+series'`. |
| `configurationByAe` | One entry for each AE title. An entry can set the T4 and T5 keys of §4, `thumbnailRendering`, `thumbnailRequestStrategy`, `bulkDataURI`, and `authorization`. |

- **RA-I-AE-1** When `aeSource` is not `'none'`, the data source gets the AE title of each
  series whether lazy load is on or off. It sends the series query when necessary. The series
  value replaces the study value. (RA-U-DS-4)
- **RA-I-AE-2** `enableStudyLazyLoad` does not control the AE settings. (RA-U-DS-4)
- **RA-I-AE-3** The key match ignores letter case and the spaces at the two ends. (RA-U-DS-4)
- **RA-I-AE-4** A key that an entry sets replaces the data source key. A key that the entry does
  not set comes from the data source. To share values among entries, a JavaScript configuration
  uses a `const`. (RA-U-DS-4)
- **RA-I-AE-5** When `configurationByAe` exists and a series has no AE title, or an AE title with
  no entry, the series uses the data source settings. When the data source sets
  `aeRequired: true`, such a series gets no authorization information and is not loaded.
  (RA-U-SEC-3)
- **RA-I-AE-6** The AE title comes from the configured study query service. When a supplied URL
  provides the configuration (§6), the entries of the static configuration apply, and the
  supplied configuration can only turn settings off. (RA-U-URL-3)

## 5a. Merge data source — `RA-I-MERGE`

- **RA-I-MERGE-1** The merge data source records the data source of each series in the
  `dataSourceName` property of the `DicomMetadataStore` series. The DICOM `RetrieveAETitle` never
  selects a data source. (RA-U-DS-13, RA-U-AUTH-10)
- **RA-I-MERGE-2** The merge data source calls its sources in the configured order:
  `defaultDataSourceName` first, then `dataSourceNames`. The first source that has a series keeps
  it. With lazy load, the later sources do not load that series. (RA-U-DS-12, RA-U-DS-13)
- **RA-I-MERGE-3** With lazy load, the source that builds a frame URL is also the source that
  stored the instance, so `instance.getAuthorizationHeader` belongs to the same source. A source
  without lazy load stores its instances before it returns, so for a series on two such sources
  the first response owns the instances. A merged source with its own authorization settings
  must use `enableStudyLazyLoad: true`. (RA-U-DS-13)
- **RA-I-MERGE-4** A failed source does not stop the other sources, and the viewer logs a
  warning. (RA-U-DS-14)

## 6. Supplied URLs (`dicomwebproxy`, `dicomjson`) — `RA-I-URL`

The static entry of the data source in the app configuration is the base configuration for every
configuration that a `?url=` provides.

| Key (static entry) | Decision | Default | Meaning |
|---|---|---|---|
| `allowedUrlOrigins` | T1 | `['/']` when the application signs users in; `['*']` when it does not | The endpoints that a `?url=` can name. The entry `'*'` allows any `http(s)` URL. |
| `authorizeUrlFetch` | T2 | `'same-origin'` | `'same-origin'`: the `?url=` fetch carries authorization information when it goes to the viewer origin. `'listed'`: also when it goes to an endpoint in `dangerouslyAllowedOriginsForAuthenticatedEnvironments`. `'never'`. |
| `urlConfigurationKeys` | T3 | all keys but T4 and T5 | The keys of the supplied configuration that the viewer applies. |
| T4 and T5 keys of §4 | T4, T5 | as §4 | They apply to every supplied configuration. |

An application signs users in when the app configuration has `oidc`, or when
`userAuthenticationService` has a user credential.

A **listed** `?url=` matches an entry of `allowedUrlOrigins` other than `'*'`. An **unlisted**
`?url=` matches only `'*'`.

- **RA-I-URL-1** The viewer merges the supplied configuration over the static entry. For the T4
  and T5 keys, the supplied configuration can only turn things off. (RA-U-URL-2, RA-U-URL-3)
- **RA-I-URL-2** The roots of a listed supplied configuration are header destinations (T4) only
  when they are on the origin that served the configuration, and that origin is in
  `dangerouslyAllowedOriginsForAuthenticatedEnvironments` or is the viewer origin. A supplied
  configuration can never add another endpoint to T4. (RA-U-URL-3, RA-U-AUTH-3)
- **RA-I-URL-3** The viewer origin is in T4 by default (§3), so a `?url=` on the viewer origin
  gets authorization information for the fetch and for the requests that follow, with an empty
  configuration. (RA-U-AUTH-2, RA-U-URL-1a)
- **RA-I-URL-4** `allowedUrlOrigins` replaces the T1 role of
  `dangerouslyAllowedOriginsForAuthenticatedEnvironments` in `secureConfigFetch`. That key then
  has the T4 meaning only. (RA-U-URL-1)
- **RA-I-URL-5** An unlisted `?url=` is fetched with no authorization information and
  `credentials: 'omit'`. The data source that the viewer makes from it gets
  `allowAuthorization: false`, which no other key can change. So no request of that data source
  sends authorization information: not its roots, not a `BulkDataURI`, not a series retrieve URL,
  and not a child data source. This holds also for an endpoint that a T4 list names.
  (RA-U-URL-1c)
- **RA-I-URL-6** The viewer decides if a user is signed in when it checks each `?url=`, not only
  at `initialize`. A data source made from an unlisted `?url=` keeps
  `allowAuthorization: false` when a user signs in later. (RA-U-URL-1, RA-U-URL-1c)
- **RA-I-URL-7** When the viewer refuses a `?url=`, it shows a notification with the origin and
  the reason. (RA-U-URL-4)
- **RA-I-URL-8** The fetch keeps `redirect: 'error'`, `referrerPolicy: 'no-referrer'` and no
  user name or password in the URL. (RA-U-SEC-1)

## 7. Customization configuration — `RA-I-CUST`

The customization section of the app configuration holds the keys for the resources that
customizations load (`loadResource` and the `?customization=` loads).

| Key | Decision | Default | Meaning |
|---|---|---|---|
| `customizationService.allowAuthorization` | T4 | not set | `false`: customization loads send no authorization information. `true`: they send it to every endpoint. Dangerous. |
| `customizationService.dangerouslyAllowedOriginsForAuthenticatedEnvironments` | T4 | `['/']` | The endpoints that get authorization information for customization loads. |
| `customizationService.allowedLoadOrigins` | T1, T5 | `['/']` | The endpoints that customization loads can use. |

- **RA-I-CUST-1** Customization loads call the common rule with `kind: 'customization'`, and
  the customization keys take the place of the data source keys. (RA-U-AUTH-6)
- **RA-I-CUST-2** A `loadResource` function that a deployment writes gets the result of the
  rule, and must not add authorization information when the rule refuses it. (RA-U-AUTH-6)

## 8. Data source authorization systems — `RA-I-SYS`

The `authorization` key of a data source, or of an AE entry, names the authorization system.

| `authorization.type` | Meaning |
|---|---|
| `'user'` (default) | The data source sends the user's credential, under the rule of §2. |
| `'none'` | The data source sends no authorization information. |
| `'seriesTokenExchange'` | The data source exchanges the user's credential for one credential for each series. See §9. |
| A registered name | An extension registers an authorization system with `userAuthenticationService.registerAuthorizationSystem(name, system)`. |

- **RA-I-SYS-1** An authorization system gets the request, the data source configuration and
  the series identity, and returns the headers for that request, or nothing. (RA-U-DS-1)
- **RA-I-SYS-2** An authorization system can return a credential that it got itself only for an
  endpoint for which that credential was issued. (RA-U-DS-2)
- **RA-I-SYS-3** An authorization system can return the user's credential only when the common
  rule allows it. (RA-U-DS-3)
- **RA-I-SYS-4** An authorization system can keep the user's credential away from an endpoint
  that the common rule allows. (RA-U-DS-3)
- **RA-I-SYS-5** An authorization system clears its credentials when the user signs out.
  (RA-U-DS-7)

## 9. Series token exchange — `RA-I-EXCH`

The series token exchange authorizes series-level data from the response to a study query. The
study query service is an endpoint that gets the user's credential. For each study, the viewer
asks that service for one credential for each series. Each series credential is valid only for
the archive that holds the series, and only for that series.

```js
authorization: {
  type: 'seriesTokenExchange',
  // Relative to qidoRoot. The viewer sends the user's credential to this endpoint.
  endpoint: 'studies/{StudyInstanceUID}/series-tokens',
  method: 'POST',
  // Where the series is: RetrieveURL (0008,1190) of the series response, or the WADO root.
  seriesLocation: 'RetrieveURL',
  refreshBeforeExpirySeconds: 300,
},
```

- **RA-I-EXCH-1** The exchange request goes to an endpoint that the common rule allows for the
  user's credential, with the user's credential in the `Authorization` header. (RA-U-DS-3)
- **RA-I-EXCH-2** The response body maps each SeriesInstanceUID to a token. The viewer holds the
  tokens in memory only, and never puts them in a URL. (RA-U-AUTH-7, RA-U-DS-5)
- **RA-I-EXCH-3** A series token goes only to a URL of its own series: a URL with
  `/series/<SeriesInstanceUID>/` under the series location. (RA-U-DS-2)
- **RA-I-EXCH-4** The series location is a load destination (T5) only when it is on an endpoint
  that §4 or §5 allows. The exchange service does not add load destinations. (RA-U-SEC-2)
- **RA-I-EXCH-5** The user's credential does not go to a URL of a series that has a series token,
  also when the token is missing or expired. The exchange endpoint itself still gets the user's
  credential. (RA-U-DS-3)
- **RA-I-EXCH-6** The viewer gets new tokens for the study before they expire, and once more after
  a 401 response, and then sends the request again. The lifetime of a token is `exp − iat` from
  the moment the token arrives, so a clock difference between the viewer and the issuer has no
  effect. (RA-U-DS-6)
- **RA-I-EXCH-7** A 403 response to the exchange removes the tokens of that study. (RA-U-DS-7)
- **RA-I-EXCH-8** The tokens of a study are removed when the user signs out. (RA-U-DS-7)

## 10. Other request paths — `RA-I-PATH`

- **RA-I-PATH-1** The image loader `beforeSend`, the DICOM loader service (RTSTRUCT, PMAP Part
  10), the ECG bulk data load, the microscopy DICOMweb client, `loadDisplaySetData` and the
  Google Cloud configuration API each call the common rule with the request URL. (RA-U-AUTH-5)
- **RA-I-PATH-1a** `displaySet.load` gets `{ getAuthorizationHeader }`, a function of one request,
  and not a header. `dicomLoaderService.findDicomDataPromise` asks for the header of each URL that
  it fetches. The `getAuthorizationHeader` of the instance decides first, because it holds the
  settings of the data source and of the AE. A header object as the argument is ignored.
  (RA-U-AUTH-5, RA-U-AUTH-11)
- **RA-I-PATH-2** The microscopy client gets its headers for each request, so a new user
  credential applies to the next request. (RA-U-DS-6)
- **RA-I-PATH-3** `deployment/authorization.md` lists every request path and states if a secure
  configuration covers it. (RA-U-SEC-5)
- **RA-I-PATH-4** The migration guide states each change that sends authorization information to
  more endpoints, or to fewer endpoints, than before. (RA-U-SEC-6)

## 11. Status of the implementation

| Requirement | Status in #6497 |
|---|---|
| `RA-I-RULE-1`, `RA-I-RULE-5`, `RA-I-DS-1`, `RA-I-DS-2`, `RA-I-DS-4`, `RA-I-APP-1`, `RA-I-APP-3` | Met. |
| `RA-I-RULE-2`, `RA-I-DS-3`, `RA-I-EXCH-4` | Not met. The PR removes the header, but sends the request. |
| `RA-I-RULE-3`, `RA-I-RULE-4` | Partly met. Host entries only. An origin or a URL prefix matches nothing, with no warning. |
| `RA-I-APP-2`, `RA-I-URL-3` | Not met. No default for `'/'`. |
| `RA-I-APP-4` | Not met. The PR adds `allowAuthorizationHeaderHosts` and `dangerouslySendAuthorizationHeaderHosts`, and does not use `dangerouslyAllowedOriginsForAuthenticatedEnvironments` for T4. |
| `RA-I-AE-1`, `RA-I-AE-2`, `RA-I-AE-5` | Not met. The AE settings apply only with lazy load, and only from the series response. |
| `RA-I-AE-4` | Met. |
| `RA-I-URL-1` | Partly met: the supplied configuration can only turn the header off (T4). T5 does not exist. |
| `RA-I-URL-2`, `RA-I-URL-4`, `RA-I-URL-6`, `RA-I-URL-7` | Not met. |
| `RA-I-URL-5` | Not met. In the PR, a data source from any `?url=` still sends the header to the endpoints of the static proxy list and the app list. |
| `RA-I-URL-8` | Met, before this PR. |
| `RA-I-CUST-1`, `RA-I-CUST-2` | Not met. |
| `RA-I-SYS-*`, `RA-I-EXCH-*` | Not met. The service gets the request, which is the first step. |
| `RA-I-PATH-1` | Partly met. The DICOM loader service, the ECG bulk data load and `loadDisplaySetData` check each URL (`RA-I-PATH-1a`). The microscopy client and the Google Cloud configuration API do not. |
| `RA-I-PATH-1a` | Met. |
| `RA-I-PATH-2` | Not met (review item S3). |
| `RA-I-MERGE-1`, `RA-I-MERGE-2`, `RA-I-MERGE-4` | Met by #6331. |
| `RA-I-MERGE-3` | Met for lazy load. The warning for a merged source without lazy load is not added. |

## 12. Open questions

1. Key names. This document keeps `dangerouslyAllowedOriginsForAuthenticatedEnvironments` for
   T4, and adds `allowedUrlOrigins` and `allowedLoadOrigins`. Another option is one new name for
   T4 at each level, with the old key as an alias.
2. Should a series token go to a series location that §4 and §5 do not list, because the
   exchange service issued the token for that location? This document says no (`RA-I-EXCH-4`).
3. Should `aeRequired` be the default when `configurationByAe` exists?
4. One `authorization` object at each level (proposal K1 of the #6497 review):
   `authorizationHeader` (`false`, `true` for the endpoints that the level names, or a list),
   `nested` (how a child gets its credential), `credential` (which credential a child gets), and
   for the proxy `allowFromUrl`. If the maintainer accepts K1, it replaces the T4 keys of §3, §4,
   §5 and §7, and the `authorization.type` of §8.
