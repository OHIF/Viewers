---
sidebar_position: 8
sidebar_label: Cornerstone Viewport Service
title: Cornerstone Viewport Service
summary: Documentation for the CornerstoneViewportService of the Cornerstone extension, which owns the Cornerstone 6 rendering engine of the viewer and the lifecycle of each pane on it - mounting the pane's assignment, keeping the requested and the committed content apart, the tool and sync groups, presentations and navigation.
---

# Cornerstone Viewport Service

## Overview

`cornerstoneViewportService` is registered by `@ohif/extension-cornerstone`. It
owns the Cornerstone rendering engine of the viewer and the lifecycle of each
pane on it: it attaches the pane element, applies the pane's assignment to its
live viewport, keeps the requested and the committed content apart, and tears
the pane down.

The [Viewport Grid Service](../ui/viewport-grid-service.md) decides what a pane
shows. This service only mounts it. Cornerstone 6 decides how a planar pane
draws its data: the service never picks a stack or a volume. The viewport
family comes from the source display set and the pane's `viewportType`:
`planar` (acquired images, reformats, fusion, projections), `volume3d`,
`video`, `wholeSlide` and `ecg`.

The OHIF Cornerstone viewport host (`OHIFCornerstoneViewport`) uses the service;
an extension rarely calls the mount methods itself. See the
[Viewport module](../../extensions/modules/viewport.md).

## Mounting an assignment

```js
const result = await cornerstoneViewportService.setViewportAssignment(viewportId, {
  assignment,          // the pane assignment of the grid
  displaySets,         // the source and the loaded layers, source first
  viewportOptions,     // the pane's viewport options
  displaySetOptions,   // the protocol options, aligned with displaySets
});
```

- A source with a `load` handler can prepare data before mounting. The host
  calls `displaySetService.load(sourceId, { signal })` when `isLoaded` is false
  or absent. Changing the source or detaching the pane cancels its request.
  Another pane waiting for the same data keeps its request.
- The newest request of a pane wins. An older request resolves `superseded`,
  and nothing of it is applied after.
- Only the parts that changed are applied: a new findings policy, orientation
  or edit target does not remount or reset the view, and new layers keep the
  slice, the framing and the windows.
- The promise never rejects. It resolves with `{ viewportId, requestId, status, error? }`,
  `status` being `committed`, `unchanged`, `superseded`, `cancelled`, `failed`
  or `detached`.
- A failed or stopped mount is mounted again only by
  `retryViewportAssignment(viewportId)` or by a request for something else.

The service applies the groups of the request: it adds the pane to the tool
group of `viewportOptions.toolGroupId` (`default` when unset) and to the sync
groups of `viewportOptions.syncGroups`. It applies `assignment.display` to
Cornerstone's display context of the viewport: the collections and their
access, `editing`, `drawTo`, the scope, and the edit target.

## Lifecycle

`getViewportState(viewportId)` returns a snapshot of the pane:
`{ viewportId, status, requestId, family, requested, committed, error }`.

| Status | Meaning |
| ------ | ------- |
| `empty` | The pane has no content, or was torn down |
| `requested` | A mount was asked for and has not committed |
| `committed` | The Cornerstone viewport shows the requested display sets |
| `rendered` | It drew them at least once |
| `failed` | The mount rejected, and the previous content stays |
| `cancelled` | The mount stopped without a newer request of this service |

What a pane shows is read from Cornerstone's `DISPLAY_SETS_CHANGED`, not from a
resolved promise, since Cornerstone resolves a stopped mount without committing
it. `getViewportDisplaySets(viewportId)` returns the OHIF display sets that a
pane shows now, source first.

## Events

| Event                   | Description                                       |
| ----------------------- | ------------------------------------------------- |
| VIEWPORT_STATE_CHANGED  | A pane moved in its lifecycle: `{ viewportId, requestId, status, previousStatus, state }` |
| VIEWPORT_DATA_CHANGED   | The display sets a pane shows changed: `{ viewportId, requestId, viewport, displaySetIds, sourceDisplaySetId, displaySets }`. `requestId` is undefined for a change that another caller made |

## API

- `getRenderingEngine()`: the viewer's rendering engine, made on first use.
- `getCornerstoneViewport(viewportId)`: the live Cornerstone viewport of a pane, or null.
- `getViewportIds()`: the ids of the panes that have an element.
- `attachElement(viewportId, element)` and `detachElement(viewportId)`: give a
  pane its element, and tear it down. The host calls them.
- `setViewportAssignment(viewportId, input)` and `retryViewportAssignment(viewportId)`: see above.
- `reloadDisplaySet(displaySetInstanceUID, { evictCache })`: mounts a display set
  again in every pane that shows it, keeping each pane's slice, framing and
  appearance. A reload can evict data from an external source. It preserves
  client-created buffers. When a display set changes, prefer
  `displaySetService.notifyDisplaySetUpdated(id, change)` so the catalog,
  segment statistics and all affected panes update together.
- `storePresentation({ viewportId })`, `getPresentations(viewportId)` and
  `setPresentations(viewportId, presentations)`: keep and apply the slice,
  framing and appearance of a pane.
- `findNavigationCompatibleViewportId(activeViewportId, viewReference)`: the pane
  that can show a reference with the least change, or null.
- `getViewportAlignmentData(viewReference)`: the panes ordered by how well
  their plane fits a reference.
- `resize({ immediate })`: takes the new size of the pane elements.
