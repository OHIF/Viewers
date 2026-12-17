---
sidebar_position: 4
sidebar_label: Proposed configuration model
title: Request authorization — proposed configuration model
summary: A proposal where each oidc entry is a token source that enforces where its token can go, and each request type selects a token and narrows the endpoints for its own level.
---

# Request authorization — proposed configuration model

**Status:** Proposal. When the maintainer accepts it, it replaces §3 to §9 of
[implementation.md](./implementation.md).
**Requirements:** [requirements.md](./requirements.md) (`RA-U-*`).
**Current behaviour:** [URL settings and authorization examples](../../../deployment/url-settings.md).

:::note Changes to user requirements
Three user requirements changed on 2026-12-15:

- `RA-U-AUTH-2`: by default, the viewer sends a token to the viewer origin only. The earlier text
  also included the endpoints of the configured data sources.
- `RA-U-URL-1`: by default, a `?url=` can name the viewer origin only, also when the application
  does not sign users in. The earlier text allowed any URL in that case. `RA-U-URL-1d` is new: a
  deployment can give different rules to different endpoints.
- `RA-U-AUTH-10`: a deployment can trust a named service to give the retrieve locations, for
  archives that it does not know in advance (`RA-U-AUTH-10a`). The earlier text did not allow that.

The migration guide must tell a deployment how to add its other origins to `sendTo` and to
`urlParameter`.
:::

---

## 1. Two layers

| Layer | Where | What it controls |
|---|---|---|
| Enforce | Each entry of `oidc` | How the viewer gets one token, and the largest set of endpoints that can get that token. |
| Request | Each request type: a data source, a `configurationByAe` entry, `customizationService`, `dangerouslyUseDynamicConfig`, `urlParameter` | Which token the requests of that level use (`oidcName`), which endpoints get it (`sendTo`), and which endpoints the requests can load from (`endpoints`). |

A request level can only narrow what its `oidc` entry allows. A request level can never send a
token to an endpoint that the `oidc` entry of that token does not list.

There is no global allow. Each level that can load from an endpoint lists that endpoint (§10).

## 2. The enforce layer: `oidc` entries

Each entry of `oidc` is one token source. An entry that is not a real OIDC client still uses an
`oidc` entry, so that every token has one place that enforces where it can go.

Entry 0 is the sign-in entry. It supplies the user token:

| Entry 0 | Who signs the user in | Where the user token comes from |
|---|---|---|
| An OIDC client | The viewer | The OIDC client |
| `{ type: 'external' }`, or `null` as the short form | Another application, for example a portal or KHEOPS | `?token=`, or an extension that gives the token to the viewer |

The entries after entry 0 are the other tokens, for example series tokens.

```js
oidc: [
  {
    name: 'user',                        // entry 0: the sign-in, referenced by oidcName
    authority: 'https://idp.example.org',
    client_id: '...',
    redirect_uri: '/callback',
    response_type: 'code',
    sendTo: ['/', 'https://pacs.example.org/dicomweb/'],
  },
  {
    name: 'series',
    type: 'seriesTokenExchange',         // a token type that an extension registers
    exchangeOidcName: 'user',            // the token that the exchange request uses
    endpoint: 'studies/{StudyInstanceUID}/series-tokens',
    sendTo: ['https://archive.example.org/'],
  },
],
```

- **RA-I-CFG-1** Each entry has a `name`. An entry without a `name` has the name `'default'`. Two
  entries with the same name are a configuration error. (RA-U-SEC-4)
- **RA-I-CFG-2** Entry 0 is an OIDC client, or `{ type: 'external' }` for a sign-in by another
  application. `null` as entry 0 is the same as `{ type: 'external' }`. Each later entry has a
  `type`, which names a token type that an extension registers with
  `userAuthenticationService.registerTokenType(type, factory)`. A `null` after entry 0, or a later
  entry with no `type`, is a configuration error. (RA-U-DS-1, RA-U-SEC-4)
- **RA-I-CFG-3** `sendTo` of an entry is the largest set of endpoints that can get its token. The
  default is `['/']`. (RA-U-AUTH-1, RA-U-AUTH-3)
- **RA-I-CFG-3a** `sendTo: ['*']` turns the enforcement of the entry off. The request levels then
  decide alone where the token goes: a level with its own `sendTo` uses that list, and a level
  without one sends the token to each of its `endpoints`. A supplied URL still gets no token
  (RA-I-CFG-13). For entry 0 the viewer logs a warning at startup, because the user token can then go
  to any endpoint that loads. For a later entry, RA-I-CFG-6 still limits each token to its item.
  (RA-U-SEC-4, RA-U-AUTH-10a)
- **RA-I-CFG-4** A deployment with no `oidc` key, or with an empty list, sends no token. A
  deployment that gets its token from another application must set entry 0 to `null` or to
  `{ type: 'external' }`. (RA-U-AUTH-3)
- **RA-I-CFG-5** A token type that gets its token with another token names that token with
  `exchangeOidcName`. The default is entry 0. The exchange request follows the `sendTo` of that
  other entry.
  (RA-U-DS-3)
- **RA-I-CFG-6** A token from a token type goes only to the item for which it was issued, also
  inside the `sendTo` of its entry. For a series token, that is a URL of that series below the
  `RetrieveURL` of the series, or below the configured root when the series has no `RetrieveURL`.
  The `RetrieveURL` must come from the service that issued the token. (RA-U-DS-2, RA-U-AUTH-10a)
- **RA-I-CFG-6e** When a token type has no token for an item, the request has no token. The viewer
  never uses a different token in its place. Thus the service can name a public archive: it issues
  no token for it. (RA-U-DS-3, RA-U-AUTH-10a)
- **RA-I-CFG-6d** A token type can give more than one credential header, for example a save that
  sends an archive token in `Authorization` and names the user in a second header. All of the
  headers follow the same `oidcName` and `sendTo` rules. (RA-U-AUTH-5, RA-U-DS-2)
- **RA-I-CFG-6a** With an external sign-in in entry 0, the viewer makes no OIDC client, adds no sign-in routes,
  and shows no sign-out menu. It never redirects the user to a sign-in page. (RA-U-SEC-3)
- **RA-I-CFG-6b** A token from `?token=`, or from an extension that gives the user token to the
  viewer, is the token of entry 0. It follows the `name` and the `sendTo` of entry 0. With an OIDC
  client in entry 0, it replaces the token of that client, as it does today. (RA-U-AUTH-1)
- **RA-I-CFG-6c** The viewer removes `name`, `type` and `sendTo` before it gives entry 0 to the OIDC client.

Current code: `initUserManager` already uses `oidc[0]`, so the position of the sign-in entry does not
change. A `null` entry 0 fails today, because `initUserManager` and `OpenIdConnectRoutes` read its
properties. The sign-in routes (`App.tsx`) and the sign-out menus (`ViewerHeader.tsx`,
`LegacyWorkList.tsx`, `StudyListSettingsPopover.tsx`) test `appConfig.oidc`. They must test that
entry 0 is an OIDC client.

## 3. How the levels merge

A level uses the values of the level above it, so a deployment writes each value one time. The
levels, from the top:

1. The data source configuration.
2. For a `?url=` only: the `urlParameter` rule that matched.
3. `configurationByAe.default`.
4. The `configurationByAe` entry of the archive.

`configurationByAe` can be in the data source configuration and in a rule. The viewer merges the two
by archive name, and the values of the rule win.

| Key | How a lower level changes it |
|---|---|
| `oidcName` | The lowest level that sets it wins. A rule is different: see RA-I-CFG-15b. |
| `sendTo` | The lowest level that sets it wins. The list replaces the list above it. |
| `endpoints` | The lists add up. A lower level adds endpoints for its own requests only. |
| An object, for example `configurationByAe` or `bulkDataURI` | The viewer merges it key by key, with the rules of this table for each key. |
| Any other key, for example `useRetrieveURL` or `thumbnailRendering` | The lowest level that sets it wins. |

- **RA-I-CFG-22** The viewer merges the levels with the rules of this table. A rule and a
  `configurationByAe` entry can set any key of the data source configuration that applies to the
  data of a series. (RA-U-URL-2, RA-U-DS-4)
- **RA-I-CFG-23** The `endpoints` of a rule are never part of the `endpoints` of another rule.
  (RA-U-URL-1d)

## 4. The request layer

| Request type | `oidcName` default | `sendTo` default | `endpoints` |
|---|---|---|---|
| Data source | Entry 0 of `oidc` | The `sendTo` of its `oidc` entry | The configured roots, and its `endpoints` |
| `store` of a data source or a rule (saves) | The level above | The level above | The configured save root. For a `?url=`: the `endpoints` of the rule, and its own |
| `configurationByAe` entry, `default` | The level above (§3) | The level above | Those of the level above, and its own |
| `urlParameter` rule (`?url=`) | None. It does not use the data source value. | The `sendTo` of its `oidc` entry | `['/']` when there is no rule |
| `customizationService` (`?customization=` files) | None | The `sendTo` of its `oidc` entry | The `customizationUrlPrefixes` |
| `dangerouslyUseDynamicConfig` (`?configUrl=`) | None | The `sendTo` of its `oidc` entry | `origins`, `regex` |

- **RA-I-CFG-7** A request gets a token only when all three are true: its level has an
  `oidcName`, the URL is in the `sendTo` of its level, and the URL is in the `sendTo` of the
  `oidc` entry. (RA-U-AUTH-1, RA-U-AUTH-3)
- **RA-I-CFG-8** `oidcName: false` turns the token off for the level. An `oidcName` that names no
  entry is a configuration error, and the level sends no token. (RA-U-AUTH-4, RA-U-SEC-3)
- **RA-I-CFG-9** An entry of the `sendTo` of a level that is outside the `sendTo` of its `oidc`
  entry has no effect. The viewer logs a warning. (RA-U-SEC-4)
- **RA-I-CFG-10** A request to an endpoint that is not in the `endpoints` of its level does not
  go out. The viewer logs the refusal, and the user sees that the data did
  not load. This applies also to a `BulkDataURI` and to the URL of a DICOM JSON instance.
  (RA-U-SEC-2, RA-U-AUTH-8)
- **RA-I-CFG-11** A study search, a series search and a reject use the data source level. Only the
  requests for one series use a `configurationByAe` entry. (RA-U-SEC-7)
- **RA-I-CFG-11a** A save (STOW) uses the data source level. `store: { oidcName, sendTo }` in the
  data source or in a rule gives the saves a different token. A `configurationByAe` entry cannot
  change a save. In a rule with no `oidcName`, `store` sends no token. For a `?url=`, the save root of
  the fetched configuration works only when it is in the `endpoints` of the rule or of its `store`.
  (RA-U-SEC-7, RA-U-DS-10, RA-U-URL-3b)

## 5. Endpoint entries

`sendTo` and `endpoints` use the same format.

| Entry | Matches |
|---|---|
| `'/'` | The viewer origin. |
| `'/dicomweb/'` | The viewer origin, with a path that starts with `/dicomweb/`. |
| `'https://pacs.example.org'` | That origin. The scheme and the port are part of the match. |
| `'https://pacs.example.org/dicomweb/'` | That origin, with a path that starts with `/dicomweb/`. |
| `'*'` | Any HTTP or HTTPS endpoint. |

- **RA-I-CFG-12** The viewer ignores an entry that does not parse, an entry with a user name, a
  password, a query or a fragment, and a list that is not an array. It logs a warning for each.
  (RA-U-SEC-3, RA-U-SEC-4)

## 6. Supplied URLs

Each URL parameter has its own request level, so each one has its own settings:

| Parameter | Where its settings are | Different rules for different endpoints |
|---|---|---|
| `?url=` | `urlParameter` of each `dicomwebproxy` or `dicomjson` data source | Yes: one rule for each group of endpoints |
| `?customization=` | `customizationUrlPrefixes`, `customizationService` | Yes: `customizationUrlPrefixes` says what can load, and `customizationService.sendTo` says which of it gets the token |
| `?configUrl=` | `dangerouslyUseDynamicConfig` | No: each allowed file is fully trusted |

A `?configUrl=` file replaces the app configuration, also `oidc` and the extensions that the viewer
loads. Thus it has no untrusted form. Allow only origins that the deployment controls.

- **RA-I-CFG-13** The fetch of a supplied URL sends no token, also on the viewer origin, unless
  its request level sets `oidcName`. (RA-U-AUTH-3, RA-U-AUTH-6)
- **RA-I-CFG-14** The fetch keeps `credentials: 'same-origin'`. The browser sends the cookies of
  the viewer origin to the viewer origin only, and that host already knows them.
- **RA-I-CFG-15** `urlParameter` is a list of rules. Each rule has `endpoints`, and can have
  `oidcName`, `sendTo`, `store`, `configurationByAe` and the other keys of §3. One object is the
  same as a list of one rule. The default is `[{ endpoints: ['/'] }]`, with or without an `oidc`
  entry. (RA-U-URL-1a, RA-U-URL-1b, RA-U-URL-1d)
- **RA-I-CFG-15a** The viewer uses the first rule, in the configured order, whose `endpoints`
  contain the `?url=`. That one rule applies to the fetch and to all of the data from the `?url=`.
  The viewer never selects a rule by the URL of a child, and never combines two rules. A `?url=`
  that matches no rule does not load. (RA-U-URL-1d, RA-U-URL-4)
- **RA-I-CFG-15b** The `oidcName` of the rule turns the token on. A rule with no `oidcName`, or with
  `oidcName: false`, is an untrusted rule: its data loads, also when a user is signed in, and never
  gets a token. This is also true on the viewer origin. The `oidcName` of the data source, of its
  `configurationByAe`, or of the `configurationByAe` of the rule does not change that, and
  `sendTo: ['*']` does not change it. (RA-U-URL-1c, RA-U-URL-3)
- **RA-I-CFG-15c** In a rule with an `oidcName`, that token applies to the fetch of the `?url=` and
  to its data. A `configurationByAe` entry, `default` or `store` can name a different token, or
  `false`. (RA-U-URL-1c, RA-U-DS-10)
- **RA-I-CFG-16** A configuration from a `?url=` cannot set `oidcName`, `sendTo`,
  `endpoints`, `configurationByAe`, `urlParameter` or `useRetrieveURL`. The viewer ignores these keys, and logs a
  warning. (RA-U-URL-3)
- **RA-I-CFG-16a** A server that needs different settings for some of its series gives those series
  a different `RetrieveAETitle`, with the `RetrieveURL`. The deployment configures an entry for that
  name. The name selects between the entries, and cannot change an entry. (RA-U-AUTH-10, RA-U-DS-8)

## 7. Sub-items: `configurationByAe` and `default`

A response can name a sub-item: a `RetrieveAETitle` (0008,0054), a `RetrieveURL` (0008,1190), or
the roots of a proxy configuration. The data source configuration says which settings apply.

This section applies to each data source that gets series from a server. A regular `dicomweb` data
source is the usual case: any DICOMweb server can return a `RetrieveAETitle` and a `RetrieveURL` in
its series response. `dicomwebproxy` and `dicomjson` use the same rules, with a `urlParameter` rule
above them (RA-I-CFG-21).

- **RA-I-CFG-17** For a series, the viewer uses the first entry, in the configured order, whose key
  matches a `RetrieveAETitle` of the series. With no match, and for a series with no
  `RetrieveAETitle`, it uses `default`. With no `default`, it uses the data source level. The entry
  uses the values of `default` for the keys that it does not set (§3).
  (RA-U-DS-4, RA-U-DS-8)
- **RA-I-CFG-18** The viewer uses the `RetrieveURL` of a series only when the selected entry has
  `useRetrieveURL: true`, and the URL is in the `endpoints` of that entry. The URL then replaces
  `wadoRoot` and `wadoUriRoot` for that series only. A `RetrieveURL` outside the endpoints stops
  the load of the series. (RA-U-DS-9, RA-U-AUTH-10)
- **RA-I-CFG-19** A `RetrieveURL` never adds an entry to `endpoints` or to `sendTo`. (RA-U-AUTH-10)
- **RA-I-CFG-19a** A deployment that does not know its archives in advance sets
  `endpoints: ['*']` and `useRetrieveURL: true` in `default`, and `sendTo: ['*']` in the `oidc`
  entry of the series token. The viewer then trusts each `RetrieveURL` of the service. The user
  token keeps its own `sendTo`, so it goes to none of these archives. (RA-U-AUTH-10a, RA-U-DS-9)
- **RA-I-CFG-20** An entry with an `oidcName` gives its series a different token, for example a
  series token (RA-I-CFG-5). (RA-U-DS-5, RA-U-DS-10)
- **RA-I-CFG-21** For `dicomwebproxy` and `dicomjson`, the data from a `?url=` is a sub-item of the
  `urlParameter` rule that matched: the roots, each `RetrieveAETitle`, each `RetrieveURL`, and each
  DICOM JSON instance URL. The search root uses the rule, and the retrieve
  roots use `default`. A root loads only when it is in the `endpoints` of its level. (RA-U-URL-1c, RA-U-URL-3)
- **RA-I-CFG-24** A merge data source has no `oidcName`, `sendTo`, `endpoints` or
  `configurationByAe`. Each request uses the settings of the merged data source that gave the
  series, and never the settings of a different one. When the viewer cannot find that data source,
  the request has no token. (RA-U-DS-11, RA-U-DS-13, RA-U-SEC-3)

## 8. Examples

### P1. The default

```js
oidc: [{ authority: 'https://idp.example.org', client_id: '...', redirect_uri: '/callback' }],
dataSources: [{ sourceName: 'dicomweb', configuration: { qidoRoot: '/dicomweb', wadoRoot: '/dicomweb' } }],
```

The `oidc` entry is `'default'`, with `sendTo: ['/']`. The data source is on the viewer origin, so
its requests get the token. A `BulkDataURI` on another origin does not load.

### P2. A data source on another origin

```js
oidc: [{ name: 'user', /* ... */ sendTo: ['/', 'https://pacs.example.org/dicomweb/'] }],
// data source
configuration: {
  qidoRoot: 'https://pacs.example.org/dicomweb',
  wadoRoot: 'https://pacs.example.org/dicomweb',
  oidcName: 'user',
  endpoints: ['https://bulk.example.org/'],
},
```

The data source requests get the token. The bulk data on `bulk.example.org` loads with no token,
because the `oidc` entry does not list that endpoint.

### P3. A regular data source with several archives

```js
oidc: [{ name: 'user', /* ... */ sendTo: ['https://index.example.org/', 'https://a.example.org/dicomweb/'] }],
// a regular dicomweb data source
configuration: {
  qidoRoot: 'https://index.example.org/dicomweb',
  wadoRoot: 'https://index.example.org/dicomweb',
  oidcName: 'user',
  configurationByAe: {
    default: { useRetrieveURL: true, oidcName: false },           // applies to each entry below
    ARCHIVE_A: { endpoints: ['https://a.example.org/dicomweb/'], oidcName: 'user' },
    ARCHIVE_B: { endpoints: ['https://b.example.org/'] },
  },
},
```

| `RetrieveAETitle` of the series | `RetrieveURL` on | Result |
|---|---|---|
| `ARCHIVE_A` | `a.example.org/dicomweb/` | Loads, with the user token |
| `ARCHIVE_B` | `b.example.org` | Loads, with no token (`default`) |
| `ARCHIVE_B` | `a.example.org/dicomweb/` | Does not load |
| Another name, or no name | `index.example.org/dicomweb` | Loads, with no token (`default`) |
| Another name, or no name | Another origin | Does not load |

The study search and the series search use the data source level, with the user token.

### P4. The DICOMweb proxy

```js
oidc: [{ name: 'user', /* ... */ sendTo: ['/', 'https://pacs.example.org/dicomweb/'] }],
// data source
configuration: {
  name: 'dicomwebproxy',
  urlParameter: {
    endpoints: ['/configs/'],
    oidcName: 'user',
    configurationByAe: { default: { endpoints: ['https://pacs.example.org/dicomweb/'] } },
  },
},
```

The `?url=` must be under `/configs/` on the viewer origin. The roots of the fetched configuration
must be under `/configs/` or `https://pacs.example.org/dicomweb/`. The fetch and the data get the
user token. Without `oidcName` in the rule, neither gets a token.

### P5. Full example: three tokens, and archives that are not known in advance

The query service knows the archives. The deployment and the viewer do not: a new archive can appear
at any time, and each study can use different ones. Thus the viewer trusts the query service to
name the archive of each series. P3 is the example for a fixed list of archives.

| Part | Endpoint | Token |
|---|---|---|
| Portal, which signs the user in and opens the viewer | The viewer origin | — |
| Query service: study search, series search, related studies, exchange of series tokens | `/query/api/` | `viewer` |
| Local archive | `/dicomweb/` | `series` for reads, `store` for saves |
| Any other archive | The `RetrieveURL` of the series | `series` |
| A public archive, which refuses a request with a token | The `RetrieveURL` of the series | None: the query service issues no token |

The token sources are the same for each form of the data source:

```js
oidc: [
  // Entry 0: the portal signs the user in, and an extension gives the token to the viewer.
  // This list never has an archive in it.
  { name: 'viewer', type: 'external', sendTo: ['/query/api/'] },

  // One token for each series, from the query service.
  {
    name: 'series',
    type: 'seriesTokenExchange',
    exchangeOidcName: 'viewer',
    endpoint: '/query/api/studies/{StudyInstanceUID}/series-tokens',
    sendTo: ['*'],                            // each token goes only to its own series
  },

  // The portal gives this token for saves. The type also adds a header that names the user.
  { name: 'store', type: 'portalStoreToken', sendTo: ['/dicomweb/'] },
],
```

**Form A: a regular `dicomweb` data source.** The app configuration has the roots.

```js
{
  namespace: '@ohif/extension-default.dataSourcesModule.dicomweb',
  sourceName: 'dicomweb',
  configuration: {
    qidoRoot: '/query/api',
    wadoRoot: '/dicomweb',                    // for a series with no RetrieveURL
    stowRoot: '/dicomweb',
    enableStudyLazyLoad: true,
    oidcName: 'viewer',                       // searches and related studies
    store: { oidcName: 'store' },             // saves
    configurationByAe: {
      // Each archive: trust the RetrieveURL, and send only the series token.
      default: { oidcName: 'series', useRetrieveURL: true, endpoints: ['*'] },
    },
  },
},
```

**Form B: `dicomwebproxy`.** The portal opens the viewer with `?url=/query/api/viewer-config`, and
the query service returns the roots.

```js
{
  namespace: '@ohif/extension-default.dataSourcesModule.dicomwebproxy',
  sourceName: 'dicomwebproxy',
  configuration: {
    name: 'dicomwebproxy',
    urlParameter: [
      {
        endpoints: ['/query/api/'],           // only the query service can supply the configuration
        oidcName: 'viewer',                   // turns the tokens on: fetch, searches
        store: { oidcName: 'store', endpoints: ['/dicomweb/'] },
        configurationByAe: {
          default: { oidcName: 'series', useRetrieveURL: true, endpoints: ['*'] },
        },
      },
    ],
  },
},
```

The result is the same for the two forms:

| Request | Level | Token | Goes to |
|---|---|---|---|
| Fetch of the `?url=` (form B only) | The rule | `viewer` | `/query/api/` |
| Study search, series search | Data source or rule | `viewer` | `/query/api/` |
| Exchange of series tokens | `oidc` entry `series` | `viewer` | `/query/api/` |
| Metadata, frames, thumbnails, bulk data of a series | `default` | `series` | The `RetrieveURL` of that series |
| The same, when the query service issued no token | `default` | None | The `RetrieveURL` of that series |
| A `BulkDataURI` that is not below the `RetrieveURL` | `default` | None | That URL |
| Save | `store` | `store` | `/dicomweb/` |
| `?url=` on another origin (form B only) | No rule | — | The fetch does not go out |

**What this trusts.** The query service decides where the viewer loads data from. If it names an
incorrect archive, that archive gets the token of one series, and never the `viewer` token. The rule
in form B is thus narrow: a configuration from any other endpoint does not get these settings.

**An archive that needs other settings.** The query service gives its series a different
`RetrieveAETitle`, and the deployment adds an entry for that name. One name can apply to many
archives, because the `RetrieveURL` gives the location:

```js
configurationByAe: {
  default: { oidcName: 'series', useRetrieveURL: true, endpoints: ['*'] },
  RENDERED_THUMBNAILS: { thumbnailRendering: 'rendered' },   // the other values are from default
},
```

### P6. Customization files with a token

```js
customizationUrlPrefixes: { default: './customizations/' },
customizationService: { oidcName: 'user', sendTo: ['/customizations/'] },
```

### P7. KHEOPS with no token

```js
// no oidc key
configuration: {
  name: 'dicomwebproxy',
  urlParameter: { endpoints: ['https://kheops.example.org/api/'] },
},
```

The `?url=` can name `https://kheops.example.org/api/`, and the roots of the fetched configuration
can be there too. A deployment that signs users in can use the same setting: the KHEOPS data loads,
and no request to KHEOPS gets the user token.

### P7a. KHEOPS with a token

```js
oidc: [{ type: 'external', sendTo: ['https://kheops.example.org/api/'] }],
// data source
configuration: {
  name: 'dicomwebproxy',
  urlParameter: {
    endpoints: ['https://kheops.example.org/api/'],
    oidcName: 'default',                  // turns the token on for this rule
  },
},
```

The other application opens the viewer with `?token=` and `?url=`. The token is the token of
entry 0, and goes only to `https://kheops.example.org/api/`.
The viewer shows no sign-in page and no sign-out menu.

With all of the endpoints on the viewer origin, `oidc: [null]` is enough.

P5 with a sign-in by the viewer has an OIDC client with `name: 'viewer'` and the same `sendTo` as
entry 0.

### P8. No enforcement of the token endpoints

```js
oidc: [{ name: 'user', /* ... */ sendTo: ['*'] }],
// data source
configuration: {
  qidoRoot: 'https://pacs.example.org/dicomweb',
  wadoRoot: 'https://pacs.example.org/dicomweb',
},
```

The data source requests get the token, because the configured roots are the `endpoints` of the data
source. A `BulkDataURI` on another origin still does not load, because `sendTo` does not change
`endpoints`.

### P9. Trusted and untrusted `?url=` endpoints

```js
oidc: [{ name: 'user', /* ... */ sendTo: ['/', 'https://pacs.example.org/dicomweb/'] }],
// data source
configuration: {
  name: 'dicomwebproxy',
  // Shared by the two rules.
  configurationByAe: { default: { useRetrieveURL: true } },
  urlParameter: [
    {
      // Trusted: the rule names a token. Its configurationByAe merges into the shared one.
      endpoints: ['https://configs.example.org/'],
      oidcName: 'user',
      configurationByAe: { default: { endpoints: ['https://pacs.example.org/dicomweb/'] } },
    },
    {
      // Untrusted: the data loads, and never gets a token.
      endpoints: ['https://public.example.org/'],
    },
  ],
},
```

| `?url=` on | Roots of the fetched configuration on | Result |
|---|---|---|
| `configs.example.org` | `pacs.example.org/dicomweb/` | Loads, with the user token |
| `configs.example.org` | `public.example.org` | Does not load |
| `public.example.org` | `public.example.org` | Loads, with no token |
| `public.example.org` | `pacs.example.org/dicomweb/` | Does not load |
| Another origin | — | The fetch does not go out |

The fourth row is the reason that the `?url=` selects the rule, and not the URL of the child. An
untrusted configuration cannot use the settings of a trusted rule when it names a trusted server.

An endpoint in the shared `configurationByAe` applies to each rule. If `pacs.example.org` is there, the
fourth row sends the request, but with no token. Put the endpoints of a trusted server in the
trusted rule.

To allow any untrusted endpoint, put `{ endpoints: ['*'] }` as the last rule. An untrusted
configuration can then name `pacs.example.org`, but its requests get no token.

### P10. A merge data source with trusted and untrusted sources

```js
oidc: [{ name: 'user', /* ... */ sendTo: ['https://pacs.example.org/dicomweb/'] }],
dataSources: [
  {
    // Trusted: the user token.
    namespace: '@ohif/extension-default.dataSourcesModule.dicomweb',
    sourceName: 'hospital',
    configuration: {
      qidoRoot: 'https://pacs.example.org/dicomweb',
      wadoRoot: 'https://pacs.example.org/dicomweb',
      stowRoot: 'https://pacs.example.org/dicomweb',
      enableStudyLazyLoad: true,
      oidcName: 'user',
    },
  },
  {
    // Untrusted: the data loads, and never gets a token.
    namespace: '@ohif/extension-default.dataSourcesModule.dicomweb',
    sourceName: 'public',
    configuration: {
      qidoRoot: 'https://public.example.org/dicomweb',
      wadoRoot: 'https://public.example.org/dicomweb',
      enableStudyLazyLoad: true,
      oidcName: false,
    },
  },
  {
    // The merge has no authorization keys.
    namespace: '@ohif/extension-default.dataSourcesModule.merge',
    sourceName: 'merge',
    configuration: {
      name: 'merge',
      seriesMerge: {
        defaultDataSourceName: 'hospital',          // first: it keeps a series that both have
        dataSourceNames: ['hospital', 'public'],
      },
    },
  },
],
```

| Request | Settings of | Token |
|---|---|---|
| Study search and series search on `hospital` | `hospital` | `user` |
| Study search and series search on `public` | `public` | None |
| Images, metadata and bulk data of a series from `hospital` | `hospital` | `user` |
| The same for a series from `public` | `public` | None |
| A series that both have | `hospital`, the first source | `user` |
| A `BulkDataURI` from `public` that names `pacs.example.org` | `public` | None. It does not load, because `public` does not list that endpoint. |
| Save | `hospital`, the default source | `user` |

- Put the trusted source first. An untrusted source can give a series UID that the trusted source
  also has, and the first source keeps the series.
- Set `oidcName: false` in the untrusted source. Without it, the source uses entry 0 of `oidc`, and
  only the `sendTo` of that entry keeps the token away.
- The untrusted source gets the study UID and the search parameters of each query. The
  authorization settings do not change that.
- Each source can have its own `configurationByAe`, for example the one of P3 or P5. The
  `RetrieveAETitle` selects an entry in that source only, and never selects the source.

## 9. Current keys

| Current key | Proposed key |
|---|---|
| `allowAuthorization: false` (any level) | `oidcName: false` |
| `allowAuthorization: true` (any level) | Removed. Use `sendTo: ['*']` in the `oidc` entry (RA-I-CFG-3a). |
| `allowAuthorizationHeaderHosts` | `sendTo` of the level, inside the `sendTo` of its `oidc` entry |
| `dangerouslySendAuthorizationHeaderHosts` (new in #6497, not released) | Removed. Use the `sendTo` of the `oidc` entry. |
| `dangerouslyAllowedOriginsForAuthenticatedEnvironments` | Removed. Use the `endpoints` of a `urlParameter` rule. |
| `authorizationLimit` (internal) | Removed. RA-I-CFG-16 and RA-I-CFG-21 replace it. |
| `userAuthenticationService.setServiceImplementation` of an extension, for the user token | `null` or `{ type: 'external' }` as entry 0 (RA-I-CFG-6b) |
| `userAuthenticationService.setServiceImplementation` of an extension, for other tokens | A later `oidc` entry with the `type` that the extension registers |
| `?token=` with no `oidc` key | `oidc: [null]`, or `{ type: 'external', sendTo: [...] }` for another origin |

## 10. Behaviour changes

- A data source on another origin sends no token until its `oidc` entry lists the origin.
- A `BulkDataURI` or a DICOM JSON instance URL outside the endpoints does not load.
- A `?url=` on another origin does not load by default, also in an application that does not sign
  users in. The deployment must add a `urlParameter` rule for the origin.
- The data from a `?url=` gets no token by default, also on the viewer origin. The deployment must
  set `oidcName` in the `urlParameter` rule. The same applies to the fetch of the `?url=`.
- `dangerouslyAllowedOriginsForAuthenticatedEnvironments` has no effect. Earlier releases have this key,
  so the viewer logs an error that names `urlParameter`, and the migration guide must tell how to
  move the list.
- A deployment that uses `?token=`, or an extension that gives the user token, sends no token until
  it sets entry 0 to `null` or to `{ type: 'external' }`.
- An extension that gets other tokens must have a later `oidc` entry of its token type.

## 11. Decisions

| Item | Decision | Date |
|---|---|---|
| Cookies on a supplied-URL fetch | Keep `credentials: 'same-origin'`. The cookies go only to the host that set them (RA-I-CFG-14). | 2026-12-14 |
| Where the keys go | The enforce keys go in each `oidc` entry. The request keys go in each request type, with `oidcName`. | 2026-12-14 |
| Sign-in by another application | Entry 0 of `oidc` is `null`, or `{ type: 'external' }` when it needs a `sendTo`. Entry 0 is always the sign-in entry (RA-I-CFG-2, RA-I-CFG-6a). | 2026-12-15 |
| `dangerouslySendAuthorizationHeaderHosts` | Not in the model. The key is new in #6497, so no release has it. | 2026-12-15 |
| No enforcement for a token | `sendTo: ['*']` in the `oidc` entry (RA-I-CFG-3a). | 2026-12-15 |
| Default for the token | The viewer origin only. `RA-U-AUTH-2` is changed. | 2026-12-15 |
| `?url=` on another origin | Blocked by default, with or without a sign-in. A `urlParameter` rule allows it, and its data gets no token unless the rule sets `oidcName` (RA-I-CFG-15b). This applies also on the viewer origin. `RA-U-URL-1` is changed. | 2026-12-15 |
| Different `?url=` endpoints | `urlParameter` is a list of rules, not an object with names (RA-I-CFG-15). | 2026-12-15 |
| Shared settings | `configurationByAe` can be in the data source and in a rule, and the two merge (§3). | 2026-12-15 |
| Global allow for endpoints | Not in the model. `urlParameter` replaces `dangerouslyAllowedOriginsForAuthenticatedEnvironments`. | 2026-12-15 |
| A series with no `RetrieveAETitle` | `default` applies (RA-I-CFG-17). | 2026-12-15 |
| Several archives | A regular `dicomweb` data source has `configurationByAe`, with the same rules as `dicomwebproxy` (§7). | 2026-12-15 |
| Archives that are not known in advance | The viewer trusts the `RetrieveURL` of the query service, for the series token only (RA-I-CFG-6, RA-I-CFG-19a). `RA-U-AUTH-10` is changed. | 2026-12-15 |
| Merge of the lists | `endpoints` lists add up, and `sendTo` lists replace (§3). This is the choice for now. | 2026-12-15 |
| A fetched configuration that narrows `configurationByAe` | No. The server uses a different `RetrieveAETitle` with the `RetrieveURL` (RA-I-CFG-16a). | 2026-12-15 |

## 12. Open questions

None.
