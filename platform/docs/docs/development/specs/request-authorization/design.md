---
sidebar_position: 3
sidebar_label: Design
title: Request authorization and URL trust — design notes
summary: The behaviour of the current settings that load a URL or send authorization information, the gaps against the specification, and the recommendations that need a decision.
---

# Request authorization and URL trust — design notes

**Requirements:** [requirements.md](./requirements.md) (`RA-U-*`) and
[implementation.md](./implementation.md) (`RA-I-*`).
**Behaviour for deployments:** [Authorization and Authentication](../../../deployment/authorization.md),
[Authentication models](../../../deployment/authentication-models.md) (F0 to F3) and
[URL settings and authorization examples](../../../deployment/url-settings.md) (E0 to E8).
**Status:** Draft. Each item has a recommendation and an open decision.

---

## 1. Scope

This document records the design discussion for the settings that make the viewer load a URL, or
send authorization information. It describes the behaviour of the code at
[OHIF/Viewers#6497](https://github.com/OHIF/Viewers/pull/6497), and the decisions that the
specification still needs. It cites the requirements, and does not restate them.

The deployment pages hold the current behaviour of each setting:

- the rules for the authorization header (the overview page);
- the authentication models F0 to F3;
- the settings that load a URL, E0 to E8, with the `?url=` check in E1.

## 2. Two kinds of control

The current settings mix two decisions that the implementation specification keeps apart (§1.1
of [implementation.md](./implementation.md)):

- **Load** (T1, T5): can the viewer fetch the URL?
- **Header destination** (T4): does the request carry the `Authorization` header?

| Setting | Decision today |
|---|---|
| `dangerouslyAllowedOriginsForAuthenticatedEnvironments` (`dicomwebproxy`, `dicomjson`) | T1 only. It never sends the header. |
| `dangerouslyUseDynamicConfig.origins` and `.regex` | T1 only. |
| `customizationUrlPrefixes` | T1 only. The `loadResource` function decides the header. |
| `runtimePluginOrigins` | T1 only. |
| `allowAuthorization`, `allowAuthorizationHeaderHosts`, `dangerouslySendAuthorizationHeaderHosts` | T4 only. A request to another host still loads. |

No setting controls T5 today. A `BulkDataURI`, a DICOM JSON instance URL and the roots of a proxy
configuration can name any host (`RA-I-RULE-2`, `RA-I-DS-3` are not met).

## 3. Items that need a decision

### RA-D-1. The meaning of `dangerouslyAllowedOriginsForAuthenticatedEnvironments`

`RA-I-APP-4` makes this key the list of the endpoints that get authorization information (T4),
and says that the key "keeps its existing meaning". Today the key is a load check (T1), and it
never sends the header. If the key becomes the T4 list, a deployment that listed a configuration
origin for the load also sends the token to that origin after the upgrade.

- Option A: keep the name for T4. Correct the text of `RA-I-APP-4`, and state the change of
  meaning in the migration guide (`RA-I-PATH-4`).
- Option B (recommended): move the load check to `allowedUrlOrigins` (`RA-I-URL-4`). Accept the
  old key as an alias of `allowedUrlOrigins` for one release, with a deprecation warning. Give
  the T4 list a new name. An upgrade then never sends the token to more endpoints.

This item also answers open question 1 of [implementation.md](./implementation.md) §12.

### RA-D-2. The test for "signed in"

The `?url=` check reads the `Authorization` header of `userAuthenticationService` when the data
source starts. A cookie session at a reverse proxy has no header, so the check lets a URL on any
origin load. `RA-I-URL-6` also uses the `oidc` key, which a cookie-session deployment does not
have.

Recommendation: let the deployment state the model with one app key, for example
`authenticated: true`, and use the `oidc` key and the header only as the default. Then a
cookie-session deployment gets the same `?url=` check as an OIDC deployment.

### RA-D-3. Redirects

The `?url=` fetch uses `redirect: 'error'` (`RA-I-URL-8`). The `?configUrl=` fetch and the
customization fetch follow redirects. Thus, a URL on an allowed origin can redirect to another
origin, and the viewer loads the target.

Recommendation: use `redirect: 'error'` for the `?configUrl=` fetch and for the regular
customization load.

### RA-D-4. One format for the endpoint lists

The load lists use origins (`https://host[:port]`). The header lists of #6497 use host entries
(`host[:port]`, no scheme). A host entry matches HTTP and HTTPS. An origin entry in a header list
matches nothing, and the viewer gives no warning (`RA-I-RULE-3`, `RA-I-RULE-4` are partly met).

Recommendation: use the origin format for every list, with `'/'` for the viewer origin. Warn
about an entry that does not parse. Warn when a list is a string and not an array.

### RA-D-5. Requests that do not use the rules

The microscopy DICOMweb client and the Google Cloud configuration API ask for the header with no
request, so the rules do not apply (`RA-I-PATH-1`, `RA-I-PATH-2`).

Recommendation: both pass the URL of each request to `getAuthorizationHeader`.

### RA-D-6. Selection of an AE entry by the archive

The archive sends the `RetrieveAETitle` that selects a `configurationByAe` entry. Thus, an
archive can select the entry of another archive, and get its header destinations. Today an entry
changes no URL, so the risk is limited to the header.

Recommendation: before an entry can change a URL (for example a `RetrieveURL` override), check
the final URL of each request against the header list of the entry, and never treat the
`RetrieveURL` host as an allowed host (`RA-U-AUTH-3`).

## 4. Record of decisions

| Item | Decision | Date |
|---|---|---|
| RA-D-1 | Open | |
| RA-D-2 | Open | |
| RA-D-3 | Open | |
| RA-D-4 | Open | |
| RA-D-5 | Open | |
| RA-D-6 | Open | |
