---
sidebar_position: 3
sidebar_label: DisplaySet Service
title: DisplaySet Service
summary: Documentation for OHIF's DisplaySetService, the catalog of the display sets of a viewer session. It makes display sets from instance metadata with the split rules, registers them for Cornerstone, loads derived objects such as SEG, RTSTRUCT and SR with one shared load for concurrent callers, and resolves the display sets that a derived object references.
---
# DisplaySet Service

## Overview
`DisplaySetService` turns the `instanceMetadata` of a study into the `DisplaySet`
objects that `OHIF` shows, and keeps them in the catalog of the viewer session.
When a mode starts, the mode route calls `init(extensionManager, sopClassHandlers)`
with the mode's `sopClassHandlers`. `onModeExit` ends the session: the display
sets leave the catalog, and their loads are aborted.

A display set is a unit the viewer can open. A series can produce several
display sets. For example, the split rules can group mammography images by
view and laterality so a hanging protocol can place each group separately.

## Reading the catalog in React

Use `useDisplaySets()` from `@ohif/core` to read all active rows in default
order. `useActiveViewportDisplaySets()` reads only the layers mounted in the
active viewport, in rendering order. Both read existing rows on mount and follow
additions, replacements, removals and metadata changes.

`getActiveDisplaySets()` returns the current list. The service publishes a new
list on change and shares the display set objects with the registry. Treat
both the list and its rows as read-only in a component.

## How display sets are made

The `@cornerstonejs/metadata` split rules of the `useMetadataDisplaySet`
customization make every display set. The first rule that matches an instance
claims it, and each group of the rule becomes one display set. A rule with a
`handler` name (`segmentation`, `structuredReport`, `video`, ...) gives its
display sets to the SOP class handler of the mode that declares the name in
`handlerNames`, and that handler's `extendDisplaySet` adds the fields of its
kind of object. See [Display Set Splitting](../customization-service/displaySetSplitting.md)
for the rules and [SOP Class Handler](../../extensions/modules/sop-class-handler.md)
for the handlers.

Display sets are made when the instance metadata arrives in the
[DicomMetadataStore](../data//DicomMetadataStore.md), and again when the store
receives more instances of a series. A display set only grows: an instance that
has a display set stays in it, and the new instances join the display set of
their group or make new display sets. A SEG, an RTSTRUCT, a parametric map and
an SR are kept per SOP instance: a new instance of the series is a new display
set.

The identity of a display set made by the rules is its data source, study,
series and `splitKey`, plus the `SOPInstanceUID` of a derived object kept per
SOP instance. `splitNumber` is a position in the group list and is not an
identity. The `displaySetInstanceUID` is new in each session, so save the identity
to find the same display set later.

```ts
const [displaySet] = displaySetService.getDisplaySetsBy(
  row =>
    row.dataSourceName === saved.dataSourceName &&
    row.StudyInstanceUID === saved.StudyInstanceUID &&
    row.SeriesInstanceUID === saved.SeriesInstanceUID &&
    row.splitKey === saved.splitKey
);
```

NOTE: An instance that no rule claims gets no display set. The default rule
order ends with the catch-all `unsupported` rule, which shows such instances as
unsupported display sets.

:::::info[Clarification of Terminology]

Display Sets, which are custom to OHIF, are often confused with different DICOM terms, including study, series, and instances. The following are definitions for these terms to alleviate confusion.
<br></br>

DICOM Terms:
* **Study**: A collection of series
* **Series**: A collection of images or objects
* **Instance**: Single image or object
* **Display Set**: Set of displayable objects (Can be anything shown to the user)
:::::

## Registration for Cornerstone

The service registers each display set that a viewport mounts by its id in the
`displaySetRegistry` of `@cornerstonejs/metadata`. Cornerstone 6 viewports mount
a display set by its `displaySetInstanceUID`, so an extension passes ids, not
image ids, to the viewport services.

- An image display set gets its `imageIds`, in display order, and a `volumeId`
  of `${volumeLoaderSchema}:${displaySetInstanceUID}`. Every viewport names the
  same volume of the cache.
- Another display set is registered when its handler or its load gives it a
  field that a viewport mounts it by: `imageId` (a video, an ECG), `imageIds`,
  `volumeId` or `geometryId`.
- An overlay display set (a SEG, an RTSTRUCT) is never mounted by its own id.
  It shows on the display set that it references.

The descriptor is the catalog object itself. Populate the mount fields on the
row and add it through `addDisplaySets`, or set the fields in the handler's
`load` function. The service updates the registry and its image index. Do
not register a second descriptor in the handler.

The viewport service checks the registration just before it mounts each source and
layer, and restores a missing one. The mount fails when the row is gone, when it
has no mountable data, or when another object owns the ID.

A handler can attach `release()` to free private volumes, images or metadata.
When the row is deleted, replaced by another object or the session ends,
the service aborts its loads, removes its own registration and calls
`release()` synchronously. Refreshing the same object leaves it in place.
Handle an unloaded row and clear any fields that refer to released resources
so the row can load again.

## Loading derived objects

Handlers can attach a `load` function to a SEG, an RTSTRUCT, a parametric
map, an SR, a video or a microscopy annotation. Call the service to load it.
The handler's `load({ signal, onProgress })` can read a complete DICOM instance
using `derivedDisplaySets.retrievePart10(source, displaySet.instance, signal)`.
Resolve the source with `getDisplaySetDataSource(displaySet, extensionManager)`.
The data source handles authentication and returns one complete file. A missing
named source fails the read.

For video, the Cornerstone viewport service waits for the source handler to
provide the rendered URL before mounting. Implement
`retrieve.renderedURL(params, { signal })` to return `{ url, revoke? }`. The
video handler calls `revoke` on release or on a late response to an aborted
request. Return a URL without a callback when the data source owns it. The
`retrieve.directURL` fallback also supplies a borrowed URL. Built-in sources
can reuse downloaded bytes and issue a new object URL on each open.
The PDF viewport manages its own document request and releases its object
URL when it unmounts.

```js
const controller = new AbortController();
await displaySetService.load(displaySetInstanceUID, {
  signal: controller.signal,
  onProgress: ({ loaded, total }) => console.log(loaded, total),
});
```

- One load runs for all callers. A caller that asks while it runs waits for it
  and gets its progress.
- A caller whose `signal` aborts gets the abort reason. The load is aborted
  when no caller is left.
- A load that fails rejects every caller, and the next call tries again.
- When the display set leaves the catalog, or the session ends, the load is
  aborted and its callers get an `AbortError`.
- A display set with no `load` (an image display set) resolves at once.

A load takes no viewport and shows nothing. To show the data, call
`viewportGridService.open(viewportId, displaySetInstanceUID)`. It finds the images,
starts the load and shows the result. See the
[Viewport Grid Service](../ui/viewport-grid-service.md#open-a-display-set).

## Resolving references

`resolveReferences(displaySetInstanceUID)` resolves with the ids of the display
sets that a derived object was made from, for example the images that a SEG
segments:

1. The display set's own `resolveReferences()`, when it returns an array.
2. Else, for a display set that is not an image display set, the references in
   the metadata of its instance (`ReferencedSeriesSequence`, the contour images
   of an RTSTRUCT, the evidence of an SR) among eligible image display sets.
   A reference that matches several candidates remains unresolved.
3. Else the `referencedDisplaySetInstanceUID` that its handler set.

Each series keeps its physical `dataSourceName` for retrieval. References
can cross named sources only when both belong to the same configured merge
and have the same study UID. The catalog records this membership as
`mergedDataSourceName` when it adds the row. Custom handlers can check a
candidate with `derivedDisplaySets.canReferenceDisplaySet(derived, source)`
before comparing the referenced UIDs.

If the referenced series has yet to arrive, try again on `DISPLAY_SETS_ADDED`.

## Adding display sets made in the viewer
A display set made in the viewer, for example a computed volume or a chart, goes
in the catalog with `addDisplaySets(...displaySets)`. A display set whose id is
in the catalog replaces that row. Its `displaySetId` becomes its
`displaySetInstanceUID`, and no handler step runs again. The service sends
`DISPLAY_SETS_ADDED`, with `options.madeInClient` taken from the first display
set added. If an ID was already in use, `replacedDisplaySetInstanceUIDs` lists
it. Replacing the object releases its image volume and clears references from
the current grid and saved layouts. Open the new row explicitly. To update a
live series in place, keep the same object and call `notifyDisplaySetUpdated`.

## Events
These events get broadcasted in `DisplaySetService`:

| Event                | Description                                          |
| -------------------- | ---------------------------------------------------- |
| DISPLAY_SETS_ADDED   | Fires when display sets are added to the catalog. The payload is `{ displaySetsAdded, options, replacedDisplaySetInstanceUIDs? }` |
| DISPLAY_SETS_CHANGED | Fires when the active display sets change            |
| DISPLAY_SETS_REMOVED | Fires when a display set is removed. The payload is `{ displaySetInstanceUIDs }` |
| DISPLAY_SET_UPDATED | Fires after registration and sorting. The payload is `{ displaySetInstanceUID, change }`. |
| DISPLAY_SET_ORDER_CHANGED | Fires when the thumbnail tray order changes. The active display sets do not change |


## API
Let's find out about the public API for `DisplaySetService`.

- `EVENTS`: Object including the events mentioned above. You can subscribe to these events
  by calling DisplaySetService.subscribe(EVENTS.DISPLAY_SETS_CHANGED, myFunction). [Read more about pub/sub pattern here](../pubsub.md)

- `makeDisplaySets(input, { batch, madeInClient, settings, dataSourceName } = {})`: Makes the display sets of the provided
  array of instances metadata with the split rules, and returns the display sets that were added.

  - `input`: Array of instances Metadata
  - `batch = false`: If you need to pass array of arrays of instances metadata to have a batch creation
  - `madeInClient = false`: Passed on in the `DISPLAY_SETS_ADDED` event
  - `settings = {}`: Fields written onto each new display set.
  - `dataSourceName`: The data source of the instances, part of the identity of their display sets.

- `addDisplaySets(...displaySets)`: Adds display sets made elsewhere to the catalog.

- `load(displaySetInstanceUID, { signal, onProgress })`: Loads the data of a display set with one shared load for concurrent callers.

- `resolveReferences(displaySetInstanceUID)`: Resolves with the ids of the display sets that a derived display set references.

- `getDisplaySetByUID`: Returns the displaySet based on the DisplaySetUID.

- `getDisplaySetForSOPInstanceUID(sopInstanceUID, seriesInstanceUID?, frameNumber?)`: Returns the one displaySet that includes the instance (and the frame), or undefined when there is none or more than one

- `getDisplaySetsForSeries(seriesInstanceUID)` and `getDisplaySetsForReferences(referencedSeriesSequence)`: Return the display sets of a series, or the display sets that hold the referenced instances

- `getActiveDisplaySets`: Returns the active displaySets in the default order. Use `getDisplaySets({ order: 'thumbnailTray' })` for the order of the thumbnail tray

- `getDisplaySetsBy(predicate)`: Returns the active display sets for which the function returns true

- `deleteDisplaySet`: Removes a display set from the catalog and aborts its load

- `notifyDisplaySetUpdated(displaySetInstanceUID, change)` registers the display
  set again and fires `DISPLAY_SET_UPDATED`. Choose the smallest change that
  describes the update.

  | `change` | When to use it | What the viewer does |
  | --- | --- | --- |
  | `'metadata'` | A label or reference changed. | Refreshes the catalog and display metadata. |
  | `'pixels'` | A computation wrote new values into the current buffer. | Redraws in place and recalculates segment statistics. |
  | `'remount'` | A computation replaced its buffer. | Binds the new buffer in every affected viewport and recalculates statistics. |
  | `'reload'` | New instances arrived or an input to decoding changed. | Reloads source data, keeps each viewport's view, and recomputes statistics when the data is ready. |

  A client-created display set owns its computed pixels. The viewport service
  preserves these buffers even on a reload. The creating extension can provide
  `isLoaded` and `load` to recover a volume after cache eviction.
