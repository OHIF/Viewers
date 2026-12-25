---
sidebar_position: 6
sidebar_label: Viewport Grid Service
title: Viewport Grid Service
summary: Documentation for OHIF's Viewport Grid Service, which owns the layout of the viewer and what each viewport shows. Covers open, update, get and close, how a SEG, RTSTRUCT or SR opens read-only and loads into the viewer, access per viewport, load states, layouts and events.
---

# Viewport Grid Service

## Overview

`viewportGridService` owns the layout of the viewer and what each viewport
shows. Most plugins need four methods.

```ts
const { viewportGridService } = servicesManager.services;

// Which series the viewport shows
await viewportGridService.open(viewportId, displaySetInstanceUID, options);

// How it is shown
viewportGridService.update(viewportId, { view, layers, display, syncGroups });

// What the viewport shows now
viewportGridService.get(viewportId);

// Close what was opened on top
viewportGridService.close(viewportId);
```

The grid keeps what each viewport was asked to show. It survives a layout
change and a one-up toggle. While a series loads, the picture on the screen can
still be the earlier one. The
[Cornerstone Viewport Service](../data/CornerstoneViewportService.md) says what
is drawn.

The service holds its state itself. React components read it with
`useViewportGrid` of `@ohif/ui-next`.

## What a viewport shows

`get(viewportId)` returns the content of a viewport, or `undefined` for an empty
one.

```ts
type ViewportContent = {
  viewportId: string;
  /** The display set that the viewport draws. */
  source: string;
  /** Layers over the source, in draw order, such as the PET of a fusion. */
  layers?: ViewportLayer[];
  /** Where the viewport starts. */
  view?: ViewportView;
  /** Which segmentations and measurements it shows, and which it can edit. */
  display?: ViewportDisplay;
  /** The SEG, RTSTRUCT or SR that is open on top, until it is loaded or closed. */
  opened?: string;
};

type ViewportLayer = {
  displaySetId: string;
  /** Cornerstone's appearance keys, such as `colormap`, `opacity` and `voiRange`. */
  appearance?: Record<string, unknown>;
};

type ViewportView = {
  orientation?: 'axial' | 'sagittal' | 'coronal' | 'acquisition' | OrientationVectors;
  initialImageIdIndex?: number;
  initialViewReference?: ViewReference;
};

type ViewportDisplay = {
  /** The access of each collection of segmentations or measurements. */
  collections?: Record<string, 'view' | 'edit' | 'hide'>;
  /** `false` makes the whole viewport view-only. */
  editing?: boolean;
  /** The collection that a new drawing goes to. */
  drawTo?: string;
  /** The segmentation that the brush paints. */
  activeSegmentationId?: string;
  /** A narrower choice of what shows. See Eligibility and scope. */
  scope?: ViewportScope;
};
```

`opened` has one meaning. It names a SEG, an RTSTRUCT or a measurement SR that
was opened and is neither loaded nor closed yet. A series, a parametric map and
a loaded object never set it.

## Open a display set

A drop, a thumbnail double click and the overlay menu all use `open`.

```ts
const result = await viewportGridService.open(viewportId, displaySetInstanceUID);
```

- A series shows in the viewport. In a hanging protocol layout, the other
  viewports that show the same display set selector take the series too, each
  with its own options. The planes of an MPR change together this way.
- A SEG, an RTSTRUCT or a measurement SR shows read-only on the images that it
  references. See [Open, load and close](#open-load-and-close).
- A parametric map draws over the images that it references, as a layer.

`open` tells the user when the grid cannot show something, and a failed load
shows in the viewport. Do not add a notification of your own.

Use `layers` for a fusion. This opens a CT with the PET over it.

```ts
await viewportGridService.open(viewportId, ctId, {
  layers: [{ displaySetId: petId, appearance: { opacity: 0.4 } }],
});
```

An object that references images shows on the images of the viewport when they
fit, else on the one series that it references. When it references more than one,
the viewport asks the user. A plugin can answer with
`chooseSource(viewportId, sourceDisplaySetInstanceUID)`, or skip the question
with the `source` option.

| Option | Description |
| ------ | ----------- |
| `source` | The series to show the object on. |
| `layers` | All the layers over the images, in draw order. They replace the layers of the viewport. An entry for the images themselves sets their appearance. |
| `view` | Where the viewport starts. |
| `share` | `viewport` (default) shows a SEG, RTSTRUCT or SR in this viewport alone. `compatible` shows it in every viewport whose images it fits, now and later. |
| `add` | `true` adds a SEG, RTSTRUCT or SR to what is open, as the overlay menu does. By default it takes the place of the open one. |
| `access` | The access of an opened SEG, RTSTRUCT or SR. The default is `view`. |
| `editing` | Whether the viewport allows edits while the object is open. The default is `false`. With `add`, the viewport keeps its setting. |
| `appearance` | The appearance of an opened layer. |
| `collectionId` | The collection of the measurement that `view` jumps to. |

`open` resolves once the viewport has its new content and the data of a SEG,
RTSTRUCT, SR or layer has loaded. It does not wait for the first picture. See
[Layout and readiness](#layout-and-readiness).

| `status` | Meaning |
| -------- | ------- |
| `opened` | It shows. `viewports` lists the content of each viewport that changed. |
| `ambiguous` | The object fits more than one series, listed in `candidates`. The viewport asks the user. |
| `rejected` | The grid cannot show it here. `reason` is the sentence that the user saw, and `code` is a fixed code. |
| `failed` | The load failed with `error`. The viewport offers a retry. |
| `aborted` | Another change of the viewport took its place, or the user cancelled it. |

Viewports that wait for the same object share one load.

### Roles

`getOpenRole(displaySetInstanceUID)` says how a display set opens.

- `source` for images, and for display sets with a viewport of their own, such as
  a video, a PDF, a text SR, a whole slide or an ECG.
- `layer` for a parametric map.
- `collection` for a SEG, an RTSTRUCT or a measurement SR.

The role follows the handler name of the display set. The
`viewportGrid.openRoles` customization (`{ [handlerName]: role }`) changes the
role of a name.

## Change how it is shown

`update` changes only what you name. It never changes the series.

```ts
viewportGridService.update(viewportId, { view: { orientation: 'sagittal' } });
```

- `view` and `display` merge by key. A key set to `undefined` is cleared.
- `layers` and `syncGroups` are whole lists. Pass the entries that you want to
  keep.
- `display.collections` counts as one key. To change one collection, use
  [`setCollectionAccess`](#access-in-one-viewport).

An `open` that is still running in the viewport goes on, unless the update
removes the layer that it loads.

```ts
// Add a layer and keep the others
const { layers = [] } = viewportGridService.get(viewportId) ?? {};
viewportGridService.update(viewportId, {
  layers: [...layers, { displaySetId: petId, appearance: { opacity: 0.4 } }],
});

// Clear one display setting
viewportGridService.update(viewportId, { display: { drawTo: undefined } });
```

The `addDisplaySetAsLayer` and `removeDisplaySetLayer` commands of
`@ohif/extension-default` (`extensions/default/src/utils/layerCommands.ts`) are
working examples of `open`, `update` and `setCollectionAccess`.

## Open, load and close

A SEG, an RTSTRUCT or a measurement SR opens read-only. Nothing in the viewport
can be edited while it is open. A second viewport with the same series does not
show it, unless `open` shared it. The user then has two buttons, and a plugin can
do the same.

```ts
// Close
viewportGridService.close(viewportId);

// Load
const result = await commandsManager.runCommand('loadOpened', { viewportId });
```

**Close** returns the viewport to what it showed before, at the slice where the
user left it. An object that was added over another one closes first. A viewport
that has nothing to return to keeps the images. `close` returns `false` and does
nothing when nothing is open.

**Load** puts the object into the viewer. It stays the same segmentation or the
same measurements, under the same id, and it can now be edited like anything
drawn in the viewer. It shows in every viewport whose images it fits, now and
later.

The command resolves with one of these results.

| Result | Meaning |
| ------ | ------- |
| `{ status: 'loaded', editable }` | It is in the viewer. `editable` is `false` when the mode turns editing off, when the viewport is view-only, or when a report has no measurement that the tools can edit. |
| `{ status: 'rejected', reason }` | It was not loaded. The user saw the reason and can try again. |
| `{ status: 'aborted' }` | The viewport changed before the load finished. |

Opening the row of a loaded object shows the loaded one with its edits. The file
is not read again. The row of a version saved in the same format does the same.
A format conversion opens separately. To get the stored object back, delete the
loaded one and open its row.

An MPR that is made from a viewport with an open object shows the object in each
plane. **Load** and **Close** then act on all of these planes. Opening an object
in one plane of an MPR shows it in that plane alone.

### View-only viewports

Set `display.editing` to `false` in the layout to make a viewport view-only.

```js
viewportOptions: {
  viewportId: 'prior',
  viewportType: 'planar',
  display: { editing: false },
},
```

The viewport stays view-only through a change of series, **Load** and **Close**.
`isLocked(viewportId)` reports this setting. Use it instead of
`get(viewportId).display.editing`, which is also `false` while an object is open.

If the reader first loaded an SR in a view-only viewport, they can use **Load**
in the report's overlay menu in an editable viewport. That action passes the
report's `displaySetInstanceUID` to `loadOpened`. The original viewport stays
view-only.

### Access in one viewport

`setCollectionAccess(viewportId, collectionId, access)` changes one collection in
one viewport. The collection of a SEG, an RTSTRUCT or an SR has the display set
UID as its id.

```ts
// Leave a segmentation out of this viewport
viewportGridService.setCollectionAccess(viewportId, segId, 'hide');

// Let the grid decide again
viewportGridService.setCollectionAccess(viewportId, segId, undefined);
```

Hiding the object that is open in the viewport closes it there and keeps the
images.

New drawings go to the collection that `drawTo` names, else to the collection
named `default`. Every viewport can edit `default`, unless its `collections` map
gives it another access.

## Eligibility and scope

`isEligible(displaySetInstanceUID, sourceDisplaySetInstanceUID, references)` says
whether an object or a layer can show on a series. It reads metadata alone, so
you can ask before anything loads. The answer is yes for the series that the
object references, and for a series in the same frame of reference when both
reconstruct. Two viewports can both be eligible while only one of them shows the
object.

The `viewportGrid.isEligible` customization replaces the rule. It is a function
of `{ displaySet, sourceDisplaySet, references, servicesManager, isEligibleByMetadata }`
that returns a boolean, or `undefined` to keep the default rule.

By default, a loaded report shows its measurements on every eligible series, and
a drawing of the user stays on its own series. Cornerstone also checks the frame
of reference, the dimension group and the position of each measurement. Set
`ohifEligible: true` in the `scope` to show drawings on every eligible series too.
The PET/CT protocol of TMTV does this.

```js
viewportOptions: {
  viewportId: 'ctAXIAL',
  viewportType: 'planar',
  orientation: 'axial',
  display: {
    scope: { annotation: { ohifEligible: true, dimensionGroup: 'same' } },
  },
},
```

## Load states

`getLoadState(viewportId)` returns the state of an open that has not finished or
that failed. It is `undefined` when there is none.

```ts
type LoadState = {
  viewportId: string;
  displaySetId: string;
  status: 'resolving' | 'loading' | 'ambiguous' | 'failed';
  progress?: number;
  candidates?: string[];
  error?: { message: string; code?: string };
};
```

The viewer shows this state over the viewport. The `LOAD_STATE_CHANGED` event
carries `{ viewportId, loadState }`, and `loadState` is `undefined` when the
viewport is done.

- `retry(viewportId)` runs the failed or ambiguous open again.
- `cancel(viewportId)` dismisses it and keeps the images. The `open` resolves
  with `status: 'aborted'`. Another viewport that waits for the same object keeps
  its load.

## Layout and readiness

`resizeLayout` changes the number of rows and columns.

```ts
viewportGridService.resizeLayout({ numRows: 2, numCols: 2 });
```

A viewport keeps what it shows at its position. Shrinking the grid hides the
other viewports, and a larger grid brings them back. A new viewport shows the
next series that the default hanging protocol gives it. Pass
`isHangingProtocolLayout: true` to use the active protocol, or `createViewport` to
fill new viewports yourself. The grid calls `createViewport(inDisplay)` for each
new viewport, with the ids of the display sets that it shows already.

- `setLayout({ numRows, numCols, layoutOptions, layoutType, activeViewportId, findOrCreateViewport, isHangingProtocolLayout, onReady })`
  replaces the layout. `findOrCreateViewport(position, positionId)` gives the
  viewport of each position. It returns a viewport of a stored layout, a protocol
  match (`{ displaySetInstanceUIDs, viewportOptions, displaySetOptions }`), or
  `content` with `viewportOptions`. The hanging protocol service calls it for each
  stage.
- `toggleOneUp()` expands the active viewport, or restores the ones that it hid.
- `captureLayout()` takes a snapshot for the current mode, including the
  viewports that a resize hid. `restoreLayout(snapshot, onReady)` brings it back
  and loads the layers that are missing.
- `getLayoutState()` returns the complete layout, including the viewports that a
  one-up hides.

A viewport is ready when its host reports that it shows the current content. The
[viewport host](../../extensions/modules/viewport.md#ready-and-committed) calls
`onViewportReady`, which runs `markViewportReady(viewportId, content)`. When every
viewport with a source is ready, the grid fires `VIEWPORTS_READY` and calls the
`onReady` of the layout. `getGridViewportsReady()` says whether the layout is
ready now.

## Events

| Event | Description |
| ----- | ----------- |
| `ACTIVE_VIEWPORT_ID_CHANGED` | Another viewport is active. The payload is `{ viewportId }`. |
| `LAYOUT_CHANGED` | The layout changed. The payload is `{ numCols, numRows }`. |
| `GRID_STATE_CHANGED` | The layout changed, or what a viewport shows. The payload is `{ state, removedViewportIds }`. It also has `viewports`, the changed ones, when the layout stayed the same. |
| `GRID_SIZE_CHANGED` | The size of the grid on the page changed. |
| `VIEWPORTS_READY` | Every viewport of a new layout is ready. |
| `VIEWPORT_ONDROP_HANDLED` | A drop of a display set was handled. |
| `LOAD_STATE_CHANGED` | The load state of a viewport changed. |

`subscribeToState(listener)` calls the listener right after every change of the
state, including another active viewport. It returns the function that stops it.

## Other members

| API Member | Description |
| ---------- | ----------- |
| `getActiveViewportId()` | The id of the active viewport. |
| `setActiveViewportId(viewportId)` | Makes a viewport active. |
| `getState()` | The state of the grid. It is replaced, never changed. |
| `getViewportState(viewportId)` | One viewport of the state, with its position and `viewportOptions`. |
| `getDisplaySetsUIDsForViewport(viewportId)` | The display sets that a viewport mounts, with the source first and then its loaded layers. |
| `reset()` | Returns to an empty grid. |

## State

```js
{
  activeViewportId: null,
  layout: { numRows: 0, numCols: 0, layoutType: 'grid' },
  // Whether the layout is the layout of a hanging protocol.
  isHangingProtocolLayout: false,
  // A Map of viewportId to
  // { viewportId, content, viewportOptions, displaySetInstanceUIDs,
  //   displaySetOptions, x, y, width, height, viewportLabel, isReady }
  viewports: new Map(),
}
```
