---
sidebar_position: 8
sidebar_label: Cornerstone Viewport Service
title: Cornerstone Viewport Service
summary: Documentation for the CornerstoneViewportService of the Cornerstone extension, which owns the Cornerstone 6 rendering engine of the viewer and draws the content that the grid gives each viewport. Covers mount, the render state, tool and sync groups, presentations and navigation.
---

# Cornerstone Viewport Service

## Overview

`cornerstoneViewportService` is registered by `@ohif/extension-cornerstone`. It
owns the Cornerstone rendering engine of the viewer and draws what the grid gives
each viewport.

The two viewport services answer different questions. The
[Viewport Grid Service](../ui/viewport-grid-service.md) knows what a viewport was
asked to show. This service knows what is drawn. They can differ while a series
loads or after a load failed.

```ts
const asked = viewportGridService.get(viewportId)?.source;
const drawn = cornerstoneViewportService.getRenderState(viewportId)?.committed?.sourceDisplaySetId;
```

Cornerstone 6 decides how a planar viewport draws its data. The service never
picks a stack or a volume. The viewport family comes from the source display set
and the `viewportType` of the viewport. It is `planar` (acquired images,
reformats, fusion, projections), `volume3d`, `video`, `wholeSlide` or `ecg`.

To show something in a viewport, call `viewportGridService.open`. The OHIF
Cornerstone viewport host (`OHIFCornerstoneViewport`) passes the content of the
grid on to this service. Only an extension with a host of its own calls the
mount methods. See the
[Viewport module](../../extensions/modules/viewport.md).

## Mounting content

```js
const result = await cornerstoneViewportService.mount(viewportId, {
  content,             // the content of the viewport, from the grid
  displaySets,         // the source and the loaded layers, source first
  viewportOptions,     // the viewport options of the viewport
  displaySetOptions,   // the protocol options, aligned with displaySets
});
```

- A source with a `load` handler can prepare data before it mounts. The service
  calls `displaySetService.load(sourceId, { signal })` when `isLoaded` is false
  or absent. Changing the source or detaching the viewport cancels its request.
  Another viewport that waits for the same data keeps its request.
- The newest request of a viewport wins. An older one resolves `superseded`, and
  nothing of it is applied afterwards.
- Only the parts that changed are applied. New access settings, another
  orientation or another edit target do not reset the view. New layers keep the
  slice, the framing and the windows.
- The promise never rejects. It resolves with
  `{ viewportId, requestId, status, error? }`. The `status` is `committed`,
  `unchanged`, `superseded`, `cancelled`, `failed` or `detached`.
- A failed or stopped mount runs again only with `retryMount(viewportId)` or a
  request for something else.

### Try again

A mount commits before all images are in, so a viewport can be `rendered` and still
lack some or all of them. The two calls cover different problems.

| Call | Use it when | What it does |
| ---- | ----------- | ------------ |
| `retryMount(viewportId)` | The mount failed or stopped, or a video stopped at a frame that the browser cannot show | Mounts the content again in this viewport. A video returns to the frame on the screen, paused. |
| `retryImages(viewportId)` | `getRenderState(viewportId).missingImages` is set | Asks for the missing images of the volumes on display. Nothing mounts again, so the view, masks and edits stay. Every viewport that shows the volume gets the images. |

`retryMount` does nothing in a viewport that works. When a video fails right after a
jump to a damaged frame, the first call can fail and a second one succeeds.

The viewport host shows **Retry** for both. After a load that was cancelled, there is
nothing to retry and `missingImages` is not set.

The service adds the viewport to the tool group of `viewportOptions.toolGroupId`
(`default` when unset) and to the groups of `viewportOptions.syncGroups`. It
applies `content.display` to the viewport in Cornerstone, with the access of each
collection, `editing`, `drawTo`, the scope and the edit target.

## Render state

`getRenderState(viewportId)` returns a snapshot of the viewport with
`{ viewportId, status, requestId, family, requested, committed, missingImages, error }`.
`requested` is the newest content that was asked for. `committed` is what
Cornerstone shows. `missingImages` is `'some'` or `'all'` when a load ended without
images, or when an image left the cache later. Otherwise it is not set.

| Status | Meaning |
| ------ | ------- |
| `empty` | The viewport has no content, or was torn down |
| `requested` | A mount was asked for and has not committed |
| `committed` | The Cornerstone viewport shows the requested display sets |
| `rendered` | It drew them at least once |
| `failed` | The mount rejected, and the previous content stays |
| `cancelled` | The mount stopped without a newer request of this service |

`getViewportDisplaySets(viewportId)` returns the OHIF display sets that a
viewport shows now, source first.

The grid has a method with a similar name. `viewportGridService.getViewportState`
returns the position and the options of a viewport in the layout.

## Events

| Event | Description |
| ----- | ----------- |
| `RENDER_STATE_CHANGED` | A viewport moved to another status, or its `missingImages` changed. The payload is `{ viewportId, requestId, status, previousStatus, state }`. |
| `VIEWPORT_DATA_CHANGED` | The display sets that a viewport shows changed. The payload is `{ viewportId, requestId, viewport, displaySetIds, sourceDisplaySetId, displaySets }`. `requestId` is undefined for a change that another caller made. |

To act once an image is on the screen, wait for the `rendered` status.

```ts
const { unsubscribe } = cornerstoneViewportService.subscribe(
  cornerstoneViewportService.EVENTS.RENDER_STATE_CHANGED,
  ({ viewportId: changedId, status }) => {
    if (changedId === viewportId && status === 'rendered') {
      unsubscribe();
      captureImage(viewportId);
    }
  }
);
```

## API

- `getRenderingEngine()`: the rendering engine of the viewer, made on first use.
- `getCornerstoneViewport(viewportId)`: the live Cornerstone viewport, or null.
- `getViewportIds()`: the ids of the viewports that have an element.
- `attachElement(viewportId, element)` and `detachElement(viewportId)`: give a
  viewport its element, and tear it down. The host calls them.
- `mount(viewportId, input)`: see [Mounting content](#mounting-content).
- `retryMount(viewportId)` and `retryImages(viewportId)`: see [Try again](#try-again).
- `storePresentation({ viewportId })`, `getPresentations(viewportId)` and
  `setPresentations(viewportId, presentations)`: keep and apply the slice,
  framing and appearance of a viewport.
- `findNavigationCompatibleViewportId(activeViewportId, viewReference)`: the
  viewport that can show a reference with the least change, or null.
- `getViewportAlignmentData(viewReference)`: the viewports ordered by how well
  their plane fits a reference.
- `resize({ immediate })`: takes the new size of the viewport elements.

When the data of a display set changes, call
[`displaySetService.notifyDisplaySetUpdated(id, change)`](./DisplaySetService.md#api).
The catalog, the segment statistics and every viewport that shows it then update
together.
