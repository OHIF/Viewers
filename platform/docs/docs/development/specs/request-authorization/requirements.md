---
sidebar_position: 1
sidebar_label: Requirements (EARS)
title: Request authorization and URL trust — requirements
summary: What a deployment must be able to control about where the viewer loads data from, where it sends authorization information, and how a data source authorizes its own requests.
---

# Request authorization and URL trust — requirements

**Prefix:** `RA` (request authorization). User requirement groups `RA-U-URL`, `RA-U-AUTH`,
`RA-U-DS` and `RA-U-SEC`.
**Status:** Draft. [OHIF/Viewers#6497](https://github.com/OHIF/Viewers/pull/6497) implements a
part of it. The [implementation specification](./implementation.md) holds the implementation
requirements, and its §11 lists which requirements are met.
**Affects:** `@ohif/core`, `@ohif/app`, `@ohif/extension-default`, `@ohif/extension-cornerstone`,
and every extension that sends a request with the user's authorization information.

---

## 1. Purpose

The viewer sends requests to more servers than the one that the deployment configures. A study
can name other servers in its metadata, a user can give the viewer a URL, and a customization
can load a resource from a URL. When the viewer sends the user's authorization information to a
server that the deployment did not choose, a third party gets a credential that can read patient
data.

This specification states what a deployment must be able to control, so that the viewer can run
as a secure system:

- which URLs that a user or a link supplies the viewer can use;
- which URL endpoints get authorization information;
- how a data source authorizes its own requests, when the data source has its own authorization
  system.

## 2. Scope

### 2.1 How to read this specification

This document states the **user requirements** (§4). The "user" of this specification is the
person who deploys and configures the viewer, and the person who uses the viewer. A user
requirement names no endpoint, class, file, configuration key or algorithm. The
[implementation specification](./implementation.md) states the **implementation requirements**:
how the configuration works. Each implementation requirement cites the user requirements that it
satisfies.

You can change the implementation specification freely when a better approach appears. You
change this document in two cases only: a requirement describes the behaviour wrongly, or the
intended user-facing behaviour changes. An implementation that is inconvenient is never a reason
to change this document.

### 2.2 In scope

- URLs that come from outside the deployment configuration: a URL parameter, a URL in study
  metadata, and a URL that a customization loads.
- The authorization information that the viewer adds to a request: the user's own credential,
  and a credential that a data source gets for a narrower scope.
- The configuration of these controls, and their defaults.

### 2.3 Out of scope

- How the user signs in, and how the viewer gets the user's own credential.
- Server-side access control. The server must still check every request.
- The Content-Security-Policy and the other HTTP headers of a deployment.

## 3. Terms

- **Authorization information**: a credential that the viewer adds to a request, for example the
  `Authorization` header.
- **Supplied URL**: a URL that does not come from the deployment configuration. Examples: a URL
  parameter that names a configuration or a study, a server URL in study metadata, a URL that a
  customization names.
- **Endpoint**: a server, or a part of a server, that a request goes to.
- **Child of a supplied URL**: an endpoint that the configuration or the data from a supplied
  URL names, for example its server roots, a bulk data URL, a series retrieve URL, or a child
  data source. A child of a child is also a child.
- **Data source authorization system**: a way of authorizing requests that one data source
  uses, for example a credential for each series that a server issues in exchange for the user's
  credential.
- **Secure configuration**: a configuration in which the viewer sends authorization information
  only to the endpoints that the deployment named, and loads data only from the endpoints that
  the deployment approved.

## 4. User requirements

### 4.1 Supplied URLs — `RA-U-URL`

- **RA-U-URL-1** The deployment shall be able to limit supplied URLs to a list of approved
  endpoints.
  - **a.** By default, the viewer shall allow only supplied URLs on the endpoint that the viewer
    was loaded from. This applies to an application that signs users in, and to an application
    that does not.
  - **b.** The deployment shall be able to allow other endpoints for supplied URLs, or any
    endpoint, in both types of application.
  - **c.** By default, the viewer shall not send authorization information to any endpoint that
    it gets from a supplied URL, or from a configuration that the supplied URL provides. Only the
    deployment configuration shall be able to turn it on.
  - **d.** The deployment shall be able to give different rules to different endpoints of supplied
    URLs. For example, the data from one endpoint can get authorization information, and the data
    from another endpoint can load but can never get it, for the same signed-in user.
- **RA-U-URL-2** The deployment shall be able to give a base configuration that applies to every
  configuration that a supplied URL provides.
- **RA-U-URL-3** A configuration that a supplied URL provides shall not be able to widen what the
  deployment allows.
  - **a.** A configuration that a supplied URL provides shall be able to turn authorization
    information on for an endpoint only when the deployment explicitly allows that for the data
    source of the supplied URL, and only for an endpoint that the deployment named.
  - **b.** A configuration that a supplied URL provides shall not be able to change the endpoints
    to which the viewer saves data.
- **RA-U-URL-4** When the viewer refuses a supplied URL, the viewer shall tell the user that it
  refused the URL.

### 4.2 Authorization information — `RA-U-AUTH`

- **RA-U-AUTH-1** The deployment shall be able to make sure that only the endpoints that it
  names get authorization information.
- **RA-U-AUTH-2** By default, the viewer shall send authorization information to the endpoint
  that the viewer itself was loaded from, with no configuration of endpoints.
  - **a.** The deployment shall name every other endpoint that gets authorization information,
    also when that endpoint is the server of a configured data source.
  - **b.** By default, the viewer shall not send authorization information when it gets a
    configuration or a customization that a URL parameter names, also when that resource is on
    the endpoint that the viewer was loaded from. `RA-U-URL-1c` states the rule for the data of
    such a configuration.
- **RA-U-AUTH-3** By default, the viewer shall not send authorization information to any other
  endpoint.
- **RA-U-AUTH-4** The deployment shall be able to turn authorization information off for all
  requests, for one data source, and for one part of one data source.
- **RA-U-AUTH-5** Every request that the viewer sends shall follow the same rules, whichever
  part of the viewer sends it. This includes images, metadata, bulk data, thumbnails, stored
  objects, and resources that customizations load.
- **RA-U-AUTH-6** The deployment shall be able to send authorization information with the
  resources that customizations load, with the same rules as for data sources.
- **RA-U-AUTH-7** The viewer shall not put authorization information in a URL.
- **RA-U-AUTH-8** When a data source refuses a request because authorization information is
  missing, the user shall be able to see that the data did not load.
- **RA-U-AUTH-9** By default, the viewer shall not send authorization information for any part
  of a data source to an endpoint other than the server of that data source. Only the deployment
  configuration shall be able to turn it on for another endpoint.
- **RA-U-AUTH-10** A value in the data from a server, for example an archive name or a retrieve
  location, shall only select between settings that the deployment configured. It shall not add
  an endpoint that gets the user's own credential.
  - **a.** The deployment shall be able to trust a named service to give the retrieve locations of
    its data, when the deployment does not know the archives in advance. A retrieve location from
    that service can then get only a credential that the same service issued for that item, and
    never the user's own credential.
- **RA-U-AUTH-11** When the deployment does not give authorization information to a request,
  the viewer shall not add the user's credential to that request in another way, for example
  through a loader that sends one header for all of its requests.

### 4.3 Data source authorization systems — `RA-U-DS`

- **RA-U-DS-1** A data source shall be able to use an authorization system of its own, which
  the deployment configures for that data source.
- **RA-U-DS-2** A data source authorization system shall send its credentials only to the
  endpoints for which the credentials were issued.
- **RA-U-DS-3** A data source authorization system shall not make the viewer send the user's own
  credential to an endpoint that the deployment did not name.
- **RA-U-DS-4** A data source shall be able to use one study query service and get its data
  from several archives, each with its own settings.
- **RA-U-DS-5** A data source shall be able to authorize access to a series with a credential
  that is narrower than the user's own credential.
- **RA-U-DS-6** When a credential of a data source expires during a session, the viewer shall
  get a new credential without loss of the user's work.
- **RA-U-DS-7** When the user signs out, the viewer shall discard every credential that a data
  source authorization system got.
- **RA-U-DS-8** An archive name that a server sends shall have an effect only when the
  deployment configured settings for that archive name, or configured settings for archive names
  that it does not name. The viewer shall ignore any other archive name.
- **RA-U-DS-9** A data source shall be able to use a retrieve location that a server sends only
  when the deployment allows that for the archive. The deployment shall be able to limit the
  retrieve locations to a list of endpoints.
- **RA-U-DS-10** The deployment shall be able to choose which authorization information a child
  endpoint gets: the user's credential, a credential that the data source got for that child, or
  none. A later version can add a new sign-in for that child.

### 4.3a Data from more than one data source — `RA-U-DS`

- **RA-U-DS-11** A deployment shall be able to show a study as the combined series of several
  data sources.
- **RA-U-DS-12** When two data sources have the same series, the viewer shall use the data source
  that comes first in the order that the deployment configured. The arrival order of the
  responses shall not change the result.
- **RA-U-DS-13** The viewer shall get the metadata, the images and the bulk data of a series from
  the data source that provides the series, and shall use the authorization settings of that
  same data source.
- **RA-U-DS-14** When one data source fails, the viewer shall show the series of the other data
  sources, and shall tell the deployment about the failure.

### 4.4 Secure configuration — `RA-U-SEC`

- **RA-U-SEC-1** A deployment shall be able to configure the viewer as a secure system, in which
  authorization information goes only to named endpoints and data loads only from approved
  endpoints.
- **RA-U-SEC-2** The deployment shall be able to restrict data loads to approved endpoints,
  and not only remove authorization information from requests to other endpoints.
- **RA-U-SEC-3** When a setting is missing or not valid, the viewer shall not send authorization
  information to an endpoint that the deployment did not name.
- **RA-U-SEC-4** When a setting is not valid, the viewer shall tell the deployment, for example
  in the console log.
- **RA-U-SEC-5** The deployment documentation shall state which requests a secure configuration
  covers, and which requests it does not cover.
- **RA-U-SEC-6** A change to the viewer that sends authorization information to more endpoints
  than before shall be stated in the migration guide.
- **RA-U-SEC-7** The viewer shall save data only to the endpoints that the deployment configured
  for saves. A value in the data from a server, or a supplied URL, shall not change them.
