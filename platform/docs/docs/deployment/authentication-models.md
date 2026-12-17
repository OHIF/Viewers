---
sidebar_position: 6.1
sidebar_label: Auth - Authentication models
title: Authentication models
summary: The four authentication models of an OHIF deployment, and which settings protect each model.
---

# Authentication models

A deployment uses one of four authentication models. The model decides which settings protect the
deployment. "Signed in" means that `userAuthenticationService` has an `Authorization` header.

| Model | Example | Signed in | What controls the requests |
|---|---|---|---|
| [F0](#f0) No authentication | `default.js` | No | Only the load limits of [URL settings](./url-settings.md). |
| [F1](#f1) A cookie session at a reverse proxy | The Docker Keycloak recipes | No | The proxy, and the load limits of [URL settings](./url-settings.md). |
| [F2](#f2) OIDC in the app configuration | `google.js` | Yes | The [rules for the authorization header](./authorization.md#which-requests-get-the-authorization-header). |
| [F3](#f3) A token from another application | `?token=`, or an extension | Yes | The [rules for the authorization header](./authorization.md#which-requests-get-the-authorization-header). |

The overview is in [Authorization and Authentication](./authorization.md). The open design items
are in the [design notes](../development/specs/request-authorization/design.md).

## F0. No authentication {#f0}

- The viewer has no token, and the browser has no session cookie.
- The `?url=` check ([E1](./url-settings.md#e1)) lets a URL on any origin load.
- The rules for the authorization header have no effect.
- Only the path limits of [E0](./url-settings.md#e0) and [E2](./url-settings.md#e2) apply.

## F1. A cookie session at a reverse proxy {#f1}

The Docker Keycloak recipes use this model. See [User Account Control](./user-account-control.md).

- nginx `auth_request` and `oauth2-proxy` (Keycloak, PKCE) protect `/ohif-viewer/` and `/pacs/`.
- The app configuration has no `oidc` key, and the viewer sends no `Authorization` header. Signed
  in: no.
- The browser sends the session cookie with every load to the viewer origin: data, images,
  customization files and a `?configUrl=` configuration.
- The rules for the authorization header have no effect.
- The `?url=` check ([E1](./url-settings.md#e1)) lets a URL on any origin load.
- Only the proxy and the load limits of [URL settings](./url-settings.md) protect the deployment.

## F2. OIDC in the app configuration {#f2}

```js
oidc: [
  {
    authority: 'https://accounts.google.com',
    client_id: '...',
    redirect_uri: '/callback',
    response_type: 'code',
    useAuthorizationCodeFlow: true,
    revoke_uri: 'https://accounts.google.com/o/oauth2/revoke?token=',
    revokeAccessTokenOnSignout: true,
  },
],
```

- The viewer runs the OIDC client and holds a bearer token. Signed in: yes.
- The [rules for the authorization header](./authorization.md#which-requests-get-the-authorization-header)
  decide which requests get the token.
- The OIDC client also sends the token to the identity provider, for example to `revoke_uri` on
  sign-out when `revokeAccessTokenOnSignout` is `true`.

## F3. A token from another application {#f3}

- An application that starts the viewer gives the token with the `?token=` URL parameter, or
  with an extension that sets the `userAuthenticationService` implementation. Signed in: yes.
- The [rules for the authorization header](./authorization.md#which-requests-get-the-authorization-header)
  decide which requests get the token.
- A `?token=` value goes to the browser history and to the server logs before the viewer removes
  it from the URL. An extension can get the token off the URL, for example from storage that the
  starting application writes.
