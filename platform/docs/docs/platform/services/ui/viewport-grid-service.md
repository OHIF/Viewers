---
sidebar_position: 6
sidebar_label: Viewport Grid Service
title: Viewport Grid Service
summary: Documentation for OHIF's Viewport Grid Service, which owns the layout of the viewer and what each pane shows. It opens display sets in panes as sources, layers or collections of findings, decides read-only and editable access per pane, shares collections across panes, and reports the load and readiness of each pane.
---

# Viewport Grid Service

## Overview

`ViewportGridService` owns the layout of the viewer and what each pane shows.
It holds its state itself; the React provider (`useViewportGrid` of
`@ohif/ui-next`) subscribes to it.

Every change of what a pane shows goes through one path: the layout of a
hanging protocol, a stage change, a drop, a one-up toggle, a stored layout,
`open` and `setAssignments`. That path gives each pane a **pane assignment**,
applies the shared collections to it, and mounts the layers that are loaded.
The assignment holds no Cornerstone runtime state. The viewport host of the
pane (see [Viewport module](../../extensions/modules/viewport.md)) passes it to
the Cornerstone viewport service, which mounts it.

## Pane assignments

```ts
type PaneAssignment = {
  viewportId: string;
  /** The display set that the pane draws. */
  source: string;
  /** The display set that was opened, when the pane draws another one for it (a SEG on its images). */
  opened?: string;
  /** Scalar layers over the source, in draw order (a parametric map, the PET of a fusion). */
  layers?: { displaySetId: string; appearance?: Record<string, unknown> }[];
  /** Where the pane starts: `orientation`, `initialImageIdIndex`, `initialViewReference`. */
  view?: PaneView;
  /** The findings policy of the pane. */
  display?: PaneDisplay;
};

type PaneDisplay = {
  /** The access of each collection of findings: 'view', 'edit' or 'hide'. */
  collections?: Record<string, 'view' | 'edit' | 'hide'>;
  /** `false` makes the whole pane view-only. */
  editing?: boolean;
  /** The collection that a new drawing goes to. */
  drawTo?: string;
  /** The segmentation that the brush paints in this pane. */
  activeSegmentationId?: string;
  /** The scope of the pane, as Cornerstone's `view.scope.configure` takes it. */
  scope?: Record<string, unknown>;
};
```

`getAssignment(viewportId)` returns the assignment of a pane, or undefined for
an empty pane. The grid keeps the assignment as the intent of the pane: it
survives a layout change, a one-up toggle and a pane that is made again.

## Roles

`getOpenRole(displaySetInstanceUID)` says how a display set opens in a pane:

- `source`: the pane draws it. Images, and the display sets with a viewport of
  their own: video, PDF, a text SR, a whole slide, an ECG.
- `layer`: a scalar layer over the images that it references, such as a
  parametric map.
- `collection`: findings that show on the images that they reference: a SEG,
  an RTSTRUCT, a measurement SR.

The role follows the handler name of the display set (`segmentation`,
`rtStructureSet` and `structuredReport` are collections, `parametricMap` a
layer). The `viewportGrid.openRoles` customization (`{ [handlerName]: role }`)
changes the role of a name.

## Opening a display set

`open(viewportId, displaySetInstanceUID, options)` shows a display set in a
pane. It is what a drop, a thumbnail double click and the layer menus call.

```js
const { viewportGridService, uiNotificationService } = servicesManager.services;

const result = await viewportGridService.open(viewportId, displaySetInstanceUID);
if (result.status === 'rejected') {
  uiNotificationService.show({ title: 'Open', message: result.reason, type: 'error' });
}
```

- A source shows in the pane. In a hanging protocol layout, the other panes
  that show the same display set selector take it too, each with its own
  options (an MPR).
- A collection opens for **read-only review** on its referenced images. By
  default only the pane that opened it gets `view` access to the collection
  and sets `editing: false`. A second pane can show the same series without
  showing the findings. Use `share: 'compatible'` to include every eligible
  pane, including panes created later. An MPR created from an open review
  carries that review into each projection. Opening the same findings in an
  existing MPR starts a review in the selected plane alone.
- A layer loads, and then draws over the display set that it references.

The source of a collection or a layer is the source of the pane when it is
eligible, else the one display set that it references. With more than one
candidate, the grid does not choose: the result is `ambiguous`, the pane shows
the candidates, and `chooseSource(viewportId, sourceDisplaySetInstanceUID)` or
`open(viewportId, displaySetInstanceUID, { source })` chooses.

| Option | Description |
| ------ | ----------- |
| `source` | The display set to show the opened display set on. Skips the resolution. |
| `access` | The access of an opened collection: `view` (default) or `edit`. |
| `share` | `pane` (default) keeps the review in the target pane. `compatible` shares it with all eligible panes. |
| `add` | Set to `true` to add findings over a review, as the overlay menu does. An ordinary open replaces the review. Stored findings always take the place of their own working copy, and **Close** brings the copy back. |
| `editing` | Whether the pane allows edits. A review defaults to `false`. With `add: true`, the pane keeps its current setting. |
| `collectionId` | The collection id of an opened collection. Defaults to the display set UID. |
| `appearance` | The appearance of an opened layer. |
| `view` | Overrides where the opened pane starts. |

The result is one of:

```ts
| { status: 'opened'; assignments: PaneAssignment[] }
| { status: 'ambiguous'; candidates: string[] }
| { status: 'rejected'; reason: string; code: string }
| { status: 'failed'; error: Error }
| { status: 'aborted' } // a newer change of the pane replaced this open
```

`open` resolves once the grid has the new assignment, and, for a collection or
a layer, once its data loaded. It does not wait for the viewport to mount it
(see [Layout and readiness](#layout-and-readiness)). It loads through
`displaySetService.load`. Panes waiting for the same derived object share one load. The newest request of a pane wins.

## Read-only and editable findings

Opening a SEG, RTSTRUCT or measurement SR starts a read-only review.
**Close** returns the pane to what it showed before the review. **Load**
keeps the findings in the session and dismisses the review controls.
To perform the same action as **Load** from an extension, use
`await commandsManager.runCommand('loadFindings', { viewportId })`.
On success it returns `{ status: 'loaded', editable }`. Editing depends on the
mode, the pane's editing permissions and the contents of the report.

Use the grid to manage a review from an extension.

- `getReview(viewportId)` returns the display set ID under review, or
  `undefined` when the pane has no review.
- `isLocked(viewportId)` reports whether the pane is view-only independently
  of the review. Both **Load** and **Close** preserve that restriction.
- `closeReview(viewportId)` restores the prior assignment. If there was no
  previous series or it has left the study, the pane keeps the referenced
  images. Closing a review added over another one reveals the earlier review.
- `keepReview(viewportId)` ends the review and shares the read-only findings
  with eligible panes. It does not grant permission to edit.

To edit an import, make a working copy, an editable collection next to the original
(see [Segmentation Service](../data/SegmentationService.md#read-only-imports-and-working-copies)).
The `editCopy` command of the Cornerstone extension does this for a SEG or an
RTSTRUCT. The planes of an MPR created from one review edit the same copy.
A second explicit open of the original stays read-only, even on the same source.
`getReviewViewportIds(viewportId)` returns the panes linked to that review,
starting with the requested pane. It returns only the requested pane for an
unlinked assignment, or an empty list for an empty pane. A review keeps
its chosen copy across a change of study or protocol. Hiding the copy in one
projection leaves its siblings editing. Hiding it in all projections clears
that choice. Opening the reviewed source again ends the linked review.

A working copy belongs to the editing session. Removing its imported row
ends the review and stops sharing the copy with other panes. A pane already
editing that copy keeps its edit target while its source images are present.
Discarding the copy releases that target. A different instance registered
under the original ID starts its own review.

A jump within a copied measurement report can change the image series.
Pass the finding's `collectionId` alongside `view.initialViewReference`.
Only a jump to a source referenced by that report can carry its drawing
destination to the new source.

The access of a collection is per pane:

- `setCollectionAccess(viewportId, collectionId, access)` sets the access of a
  collection in one pane. `hide` keeps a shared collection out of the pane, and
  `undefined` lets the sharing decide again.
- `shareCollection({ collectionId, displaySetId, sourceDisplaySetIds, access, replaces })`
  shows a collection in every pane whose source it is eligible for, now and
  later, until `unshareCollection(collectionId)`. `replaces` names the
  collection that a working copy takes the place of, and `isCopyOf(displaySet)`
  recognizes the revisions that the copy was saved as.
- `forgetCollection(collectionId)` drops a discarded collection everywhere,
  including the panes that a one-up hides and the stored layouts.
- `getCollectionShares()` returns the shared collections.

A pane with no `collections` map keeps Cornerstone's default
(`{ default: 'edit' }`): new drawings go to the `default` collection.

### Eligibility and scope

Two panes can both be eligible to display a finding even when only one has
opened it. Eligibility alone grants no collection access.

`isEligible(displaySetInstanceUID, sourceDisplaySetInstanceUID, references)`
says, from the metadata alone, whether a collection or a layer can show on a
source: the display sets that it references, or a frame of reference that it
shares with a source when both reconstruct. The `viewportGrid.isEligible`
customization replaces the rule: a function of
`{ displaySet, sourceDisplaySet, references, servicesManager, isEligibleByMetadata }`
that returns a boolean, or undefined to keep the default rule.

For shared reports the grid passes `{ shared: true }` as the fourth argument.
It checks each referenced series because an SR may have no frame of its own.
Opening a review still chooses a source referenced by the report.

The Cornerstone extension uses `ohifEligible: 'shared'` for annotations by
default. It checks `grid.isCollectionShared(collectionId)` before allowing a
finding on another eligible series. Cornerstone checks each finding's frame,
dimension group and position on the displayed plane. A local drawing stays
on its own source even if it references the same image as a shared finding.

Set `ohifEligible: true` to extend the rule to local drawings through
`display.scope`. The PET/CT protocol of TMTV shows a standalone annotation in
every pane whose source is eligible and that shows the same dimension group:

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

## Changing assignments

- `setAssignments(assignments)`: each assignment replaces the assignment of its
  pane. The panes keep their layout options. Collections and layers that are
  not loaded load in the background, and a layer mounts when it is loaded.
- `setDisplays([{ viewportId, display }])`: changes the findings policy of
  panes without stopping a pending open.
- `setSyncGroups([{ viewportId, syncGroups }])`: changes only the sync group
  membership of panes.

The `addDisplaySetAsLayer` and `removeDisplaySetLayer` commands of
`@ohif/extension-default` (`extensions/default/src/utils/layerCommands.ts`) are
working examples of `open`, `setAssignments` and `setCollectionAccess`.

## Load states

An open that has not finished, or that failed, has a load state:
`getPaneLoadState(viewportId)` returns
`{ viewportId, displaySetId, status, progress?, candidates?, error? }`, with
`status` one of `resolving`, `loading`, `ambiguous` and `failed`. The
`PANE_LOAD_STATE_CHANGED` event fires with `{ viewportId, loadState }`;
`loadState` is undefined when the pane is done. The viewer shows the state over
the pane.

- `retry(viewportId)` runs the failed or ambiguous open of the pane again, or
  its failed loads.
- `cancel(viewportId)` dismisses the pending or failed item and keeps the
  source. A cancelled `open` resolves with `status: 'aborted'` even if the
  reference lookup is still pending. Another pane that opened the same
  collection keeps its load. Cancelling the last review also withdraws its
  automatic share. A collection shared with `shareCollection` stays available
  to other panes.

## Layout and readiness

- `setLayout({ numRows, numCols, layoutOptions, layoutType, activeViewportId, findOrCreateViewport, isHangingProtocolLayout, onReady })`
  sets the layout. `findOrCreateViewport(position, positionId)` gives
  the pane of each position: a pane of a stored layout, a protocol match
  (`{ displaySetInstanceUIDs, viewportOptions, displaySetOptions }`), or an
  `assignment` with `viewportOptions`. The hanging protocol service calls it
  for each stage.
- `resizeLayout({ numRows, numCols, createViewport })` keeps the panes whose
  positions still fit. Shrinking hides the other cells until another resize
  brings them back. Replacing or restoring the layout clears that history.
  The grid calls `createViewport(inDisplay)` for each new cell with the
  display set IDs reserved by all returning and newly filled cells.
- `getLayoutState()` returns the complete layout, with the panes that a one-up
  hides.
- `captureLayout()` saves a snapshot within the current mode. It also includes
  the cells that a resize temporarily hid.
- `restoreLayout(state, onReady)` applies a stored layout with the current
  sharing, and loads the missing layers.
- `toggleOneUp()` expands the active pane, or restores the panes it hid.

A pane is ready when its host reports that the Cornerstone viewport committed
the pane's current assignment: the host calls `markViewportReady(viewportId, assignment)`.
When every pane with a source is ready, the grid fires `VIEWPORTS_READY`
and calls the `onReady` of the layout. `getGridViewportsReady()` says whether
the layout is ready now.

## Events

| Event                         | Description                                       |
| ----------------------------- | --------------------------------------------------|
| ACTIVE_VIEWPORT_ID_CHANGED | Fires the Id of the active viewport is changed |
| LAYOUT_CHANGED                | Fires the layout is changed                       |
| GRID_STATE_CHANGED            | Fires when the entire grid state is changed, with `{ state, removedViewportIds }` |
| GRID_SIZE_CHANGED             | Fires when the size of the grid changes           |
| VIEWPORTS_READY            | Fires when every pane of a new layout is ready      |
| VIEWPORT_ONDROP_HANDLED       | Fires after a display set dropped on a pane is handled |
| PANE_LOAD_STATE_CHANGED       | Fires when the load state of a pane changes       |

## Other members

| API Member                                                            | Description                                         |
| --------------------------------------------------------------------- | --------------------------------------------------- |
| `setActiveViewportId(viewportId)`                                       | Sets the active viewport Id in the app           |
| `getState()`                                                          | Gets the state of the grid (see below). The state is replaced, never changed |
| `getViewportState(viewportId)`                                        | Gets one pane of the state                       |
| `getDisplaySetsUIDsForViewport(viewportId)`                           | The display sets that a pane mounts: the source, then its loaded layers |
| `reset()`                                                             | Resets the default states                           |
| `getActiveViewportId()`                                | Returns the viewport Id of the active viewport in the grid|
| `getActiveViewportOptionByKey(key)`                             | Gets the specified viewport option field (key) for the active viewport |

## State

```js
{
  activeViewportId: null,
  layout: { numRows: 0, numCols: 0, layoutType: 'grid' },
  // Whether the layout is the layout of a hanging protocol.
  isHangingProtocolLayout: false,
  // A Map of viewportId to pane:
  // { viewportId, displaySetInstanceUIDs, assignment, viewportOptions,
  //   displaySetOptions, x, y, width, height, viewportLabel, isReady }
  viewports: new Map(),
}
```
