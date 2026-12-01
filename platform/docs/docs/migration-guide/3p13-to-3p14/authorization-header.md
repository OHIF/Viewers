---
sidebar_position: 18
sidebar_label: Authorization header hosts
title: The authorization header goes only to the allowed hosts
---

# The authorization header goes only to the allowed hosts

Before 3.14, the viewer sent the authorization header of the user with every image request and
with every bulk data request, whatever the host of the URL. A URL in the study metadata, such as
a `BulkDataURI`, could send the token of the user to another server.

3.14 sends the header only to the allowed hosts. By default, these are the origins of the data
source roots: `qidoRoot`, `wadoRoot`, `stowRoot`, `wadoUriRoot` and `wadoUri`. See
[Which requests get the authorization header](../../deployment/authorization.md#which-requests-get-the-authorization-header).

## What can stop working

Check your deployment if one of these is true:

- **The metadata has absolute URLs on another host**, such as a `BulkDataURI` on a bulk data
  server. These requests now get no header. Add the hosts to the `allowAuthorizationHeaderHosts`
  of the data source.
- **A root and a request use different ports or schemes for the same host.** The origin of a root
  includes its scheme and its port. Add the host with the port of the request to
  `allowAuthorizationHeaderHosts`.
- **The DICOMweb Proxy data source needs the header.** The configuration from its `?url=` cannot
  allow the header. Add `allowAuthorizationHeaderHosts` to the configuration of the
  `dicomwebproxy` data source in the app configuration. See
  [DICOMweb Proxy](../../configuration/dataSources/dicom-web-proxy.md#authorization-header).
- **The images of a DICOM JSON data source need the header.** A DICOM JSON data source has no
  roots. Add the hosts of its images to the app configuration
  `dangerouslySendAuthorizationHeaderHosts`.

The app configuration `allowAuthorization: true` sends the header to any host, as in 3.13. This
is dangerous, so prefer a list of hosts.

## Custom code

`userAuthenticationService.getAuthorizationHeader` takes an optional request, such as
`{ url, dataSourceConfig }`. For a request that the settings do not allow, it returns
`undefined`. Without a request, it returns the header with no check, as before. The
`getAuthorizationHeader` of a service implementation gets the request as its argument.

The DICOMweb data source no longer sets the headers of its DICOMweb client before each request.
Each request uses a view of the client with the headers of that request.
`getWadoDicomWebClient()` still sets the header of the WADO root on the client that it returns.
