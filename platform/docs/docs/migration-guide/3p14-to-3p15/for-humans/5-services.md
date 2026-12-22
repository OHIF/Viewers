---
id: services
sidebar_position: 5
sidebar_label: Service API changes
title: Which services changed in OHIF 3.15?
summary: Find each OHIF 3.14 service, see what replaced cornerstoneCacheService and compare old and new calls for viewports, display sets, measurements, segmentations and layouts.
---

# Which services changed in OHIF 3.15?

**OHIF 3.15 removes one registered service, `cornerstoneCacheService`.**
The viewport grid, the display set service and Cornerstone 6 now share its
responsibilities. All other built-in services keep their names on
`servicesManager.services`. There is no new service to register.

If your extension built viewport data, [start with the CT example](#replace-cornerstonecacheservice).
Even if the extension compiles, [check the calls whose behavior changed](#same-name-new-behavior).

## Find your service

| Service in 3.14 | What to use in 3.15 | Why it changed |
| --- | --- | --- |
| `cornerstoneCacheService` | [Remove it](#replace-cornerstonecacheservice). Use the grid for panes, `displaySetService` for data and Cornerstone's `cache` for memory. | One planar viewport handles both stacks and volumes. |
| `viewportGridService` | [Replace the display set setters](#show-something-in-a-pane) with `open` or `setAssignments`. | A pane can name its source, layers and findings explicitly. |
| `cornerstoneViewportService` | [Replace `getViewportInfo`](#ask-what-a-pane-shows) with `getAssignment` on the grid or `getViewportState` here. | The requested series can differ from the one still on screen. |
| `displaySetService` | [Use `load` and `notifyDisplaySetUpdated`](#load-data-and-announce-a-change). | Panes can share one load and respond to the specific change. |
| `measurementService` | [Read by UID and update selected fields](#read-and-change-measurements). | Cornerstone keeps the annotation and its undo history. |
| `segmentationService` | [Create masks and contours](#create-and-edit-segmentations) here. [Review imports](#open-load-and-edit-a-stored-finding) through the grid. | Two panes can have different permissions for the same findings. |
| `hangingProtocolService` | [Use `setProtocol` and `toggleProtocol`](#change-the-layout-or-the-stage). | The service remembers the reader's stage and layout across switches. |
| `syncGroupService` | [Set membership on the grid](#synchronize-and-play) with `setSyncGroups`. | The layout can restore groups when panes remount. |
| `cineService` | [Keep the playback calls](#synchronize-and-play). | The service tracks playback separately for each pane. |
| `toolGroupService` | [Get the tool group](#what-cornerstone-took-over) and configure its tools directly. | The Cornerstone tool group already exposes these methods. |
| `microscopyService` | [Use `getAnnotationsForDisplaySet`](../for-agents/2-api-map.md#other-services). | One series can contain several display sets. |

**Keep the other service names.** Dialogs, notifications and authentication
still use `uiDialogService`, `uiModalService`, `uiViewportDialogService`,
`uiNotificationService` and `userAuthenticationService`. If you supply a
provider, [return its release function](../for-agents/3-modes-and-protocols.md#a-custom-application-shell).

You can also keep `colorbarService`, `customizationService`, `multiMonitorService`,
`panelService`, `studyPrefetcherService`, `toolbarService`,
`trackedMeasurementsService`, `viewedDataService` and `workflowStepsService`.
Check the [API map](../for-agents/2-api-map.md) for individual toolbar and
customization keys.

## Replace cornerstoneCacheService

In 3.14 a mode could build the data for a stack and pass it to a live
viewport. In 3.15 the grid takes a display set ID. Cornerstone looks up the
images in `displaySetRegistry` and draws the requested view.

Each pair of examples shows 3.14 first and 3.15 second. The services come
from `servicesManager.services`. Here `ctId` is `ctDisplaySet.displaySetInstanceUID`.
Both examples open the CT at image 41, using a zero-based index of 40.

```ts title="3.14"
const viewportOptions = { viewportType: 'stack' };
const viewportData = await cornerstoneCacheService.createViewportData(
  [ctDisplaySet],
  viewportOptions,
  dataSource,
  40
);
cornerstoneViewportService.setViewportData(
  viewportId,
  viewportData,
  viewportOptions,
  displaySetOptions
);
```

```ts title="3.15"
await viewportGridService.setAssignments([
  { viewportId, source: ctId, view: { initialImageIdIndex: 40 } },
]);
```

| Old cache method | Replacement |
| --- | --- |
| `createViewportData` | Pass the source ID to the grid as above. Delete the stack and volume branches. |
| `invalidateViewportData` | Call `displaySetService.notifyDisplaySetUpdated(id, 'reload')` when the source needs to be read again. |
| `getCacheSize` | `cache.getCacheSize()` |
| `getCacheFreeSpace` | `cache.getBytesAvailable()` |

For the last two calls, import `{ cache }` from `@cornerstonejs/core`.

## Show something in a pane

Use `viewportGridService.open(viewportId, displaySetId)` for a reader's
selection. It resolves references, so selecting a SEG, RTSTRUCT or measurement
SR opens the correct images for review. The pane handles progress, retries
and ambiguous references. Report a rejected request to the reader.

```ts title="3.15"
const result = await viewportGridService.open(viewportId, displaySetId);
if (result.status === 'rejected') {
  uiNotificationService.show({ title: 'Open', message: result.reason, type: 'error' });
}
```

Use `setAssignments` when you know the layout. For example, a fusion pane
used to take an ordered list of IDs. Now the CT is the source and the PET
is a [layer](./1-image-panes.md#what-a-pane-is-made-of) with its own opacity.

```ts title="3.14"
await viewportGridService.setDisplaySetsForViewports([
  {
    viewportId,
    displaySetInstanceUIDs: [ctId, petId],
    viewportOptions: { viewportType: 'volume', orientation: 'axial' },
  },
]);
```

```ts title="3.15"
await viewportGridService.setAssignments([
  {
    viewportId,
    source: ctId,
    layers: [{ displaySetId: petId, appearance: { opacity: 0.4 } }],
    view: { orientation: 'axial' },
  },
]);
```

The old `setDisplaySetsForViewport` and `setDisplaySetsForViewports` methods
are gone. This also applies to the second item returned by `useViewportGrid()`,
which is now the grid service itself.

`open` waits for a finding or layer to load and [returns a status](../for-agents/5-panes-and-findings.md#when-a-reader-picks-something).
`setAssignments` commits the layout without waiting for data. It rejects a
missing pane or source. Neither call waits for the first frame.

## Ask what a pane shows

A reader selects a new series while the previous image is still visible.
A toolbar needs the new selection, but an annotation tool needs the image
on screen. In 3.14 both might have used `getViewportInfo`. Choose the answer
you need.

```ts title="3.15"
const requested = viewportGridService.getAssignment(viewportId)?.source;
const state = cornerstoneViewportService.getViewportState(viewportId);
const mounted = state?.committed?.sourceDisplaySetId;
```

| Question | Where to look |
| --- | --- |
| Is the grid still resolving a reference or loading data? | `viewportGridService.getPaneLoadState(viewportId)` |
| Which source and layers did Cornerstone accept? | Call `getViewportDisplaySets(viewportId)` on `cornerstoneViewportService`. The source comes first. |
| Which slice and plane am I viewing? | Use `getCornerstoneViewport(viewportId)` on `cornerstoneViewportService`, then call `getViewReference()` on the live viewport. |
| Has my image been drawn? | Listen for `VIEWPORT_STATE_CHANGED` on `cornerstoneViewportService`. Match the viewport and request IDs and wait for `status === 'rendered'`. |

If you maintain a [custom Cornerstone host](../../../platform/services/data/CornerstoneViewportService.md#mounting-an-assignment),
replace `enableViewport` and `disableElement` with `attachElement` and
`detachElement`. Use `setViewportAssignment` to apply the grid's request.
Call the component's `onViewportReady` prop in place of `setViewportIsReady`
and `publishViewportsReady`.

## Load data and announce a change

`displaySetService` registers each display set with Cornerstone using its
`imageIds` or `volumeId`. The service shares an in-flight load across panes
and calls the handler's `release` when the display set leaves the study.
Use `getActiveDisplaySets()` or `getDisplaySetByUID(id)` in place of
`getDisplaySetCache()`.

Opening a pane normally handles loading. Call `load` yourself when, for
example, a calculation needs a SEG that no pane shows. For a regular image
series the call ensures registration. It does not prefetch the pixels.

```ts title="3.14"
const headers = userAuthenticationService.getAuthorizationHeader();
await segDisplaySet.load({ headers });
```

```ts title="3.15"
await displaySetService.load(segId, { signal });
```

Here `signal` is an optional `AbortSignal` from the caller. The display set's
own data source supplies the credentials. For whole DICOM files, replace
the old extension helper `dicomLoaderService` with
`derivedDisplaySets.retrievePart10` from `@ohif/core`. That keeps a request
on [the server that owns the data](./2-display-sets.md#data-sources-own-their-data),
even when the viewer combines studies from several servers.

Replace `setDisplaySetMetadataInvalidated` with
`displaySetService.notifyDisplaySetUpdated(id, change)`. Use `'metadata'` for
a label change, `'pixels'` for an in-place edit, `'remount'` for new buffers
and `'reload'` to read the source again. A label change now leaves the
pixels alone.

## Read and change measurements

In 3.14 the measurement service synchronized a second copy of each
annotation. In 3.15 it reads the Cornerstone annotation on demand.
Keep its `uid` and pass just the fields you want to change.

```ts title="3.14"
const measurement = measurementService.getMeasurement(uid);
measurementService.update(uid, { ...measurement, label: 'Target lesion' }, true);
```

```ts title="3.15"
const changed = measurementService.update(uid, { label: 'Target lesion' });
```

`update` accepts `label`, `finding` and `findingSites`. It returns `false` if
nothing changed, including when the annotation is locked or missing.
`getMeasurements()` includes hidden measurements. Use
`getViewportMeasurements(viewportId)` for the list in one pane.

For direct annotation access, import `{ annotation }` from `@cornerstonejs/tools`.

| 3.14 | 3.15 |
| --- | --- |
| `addRawMeasurement`, `annotationToMeasurement` | [Add annotations to a collection](../for-agents/5-panes-and-findings.md#add-measurements-from-your-server) with `annotation.state.addAnnotations(records, options)`. |
| `getAnnotation(source, type, uid)` | `annotation.get(uid)` |
| `updateColorMeasurement(uid, color)` | `annotation.get(uid)?.display.setStyle({ color })` with a CSS color |
| `addMeasurementSchemaKeys` | Delete the call. A [custom mapping](../for-agents/5-panes-and-findings.md#map-a-custom-tool) can return extra fields. |

## Create and edit segmentations

Cornerstone stores the masks and contours. `segmentationService` creates and
imports them, checks edit permissions and tracks unsaved revisions. A new
mask in the default collection appears in compatible panes that show that
collection. Choose the pane where the brush should paint.

```ts title="3.14"
const segmentationId = await segmentationService.createLabelmapForDisplaySet(displaySet, {
  label: 'Lesions',
  segments: { 1: { label: 'Lesion 1', active: true } },
});
await segmentationService.addSegmentationRepresentation(viewportId, { segmentationId });
segmentationService.setActiveSegmentation(viewportId, segmentationId);
```

```ts title="3.15"
const segmentationId = await segmentationService.createLabelmapForDisplaySet(displaySet, {
  label: 'Lesions',
  segments: { 1: { label: 'Lesion 1' } },
});
commandsManager.runCommand('setActiveSegmentation', { viewportId, segmentationId });
```

The command records the edit target in the pane assignment so it survives a
layout change. Calling the service's `setActiveSegmentation` directly affects
only the live viewport. Pass the pane ID to edits such as `setSegmentLabel`.
If an edit returns `false`, use `checkAccess('edit', target, viewportId)`
to see whether the pane allows it.

| 3.14 | 3.15 on `segmentationService` |
| --- | --- |
| `addOrUpdateSegmentation` | Create with `createLabelmapForDisplaySet` or `createContourForDisplaySet`. Edit with `addSegment`, `setSegmentLabel` and related methods. |
| `highlightSegment`, `jumpToSegmentCenter`, `jumpToSegmentNext` | `jumpToSegment(id, index, { viewportId, direction, highlight })` |
| `getSegmentationGroupStats`, `setSegmentationGroupStats` | Compute on demand with `await computeSegmentStatistics(id, index, viewportId)`. |
| `timePointScope`, zero-based `timePointIndex` | `dimensionGroupScope`, one-based `dimensionGroupNumber` |

## Open, load and edit a stored finding

A SEG, RTSTRUCT or measurement SR can be under review in just one pane.
A single `displaySet.isHydrated` flag cannot describe that. The grid now
stores the review and collection access for each pane.

```ts title="3.14"
await commandsManager.runCommand('hydrateSecondaryDisplaySet', { displaySet, viewportId });
```

```ts title="3.15"
// When the reader opens the SEG, review it in this pane.
await viewportGridService.open(viewportId, segId);

// Run this separately when the reader chooses Load.
async function onLoad() {
  return commandsManager.runCommand('loadFindings', { viewportId });
}
```

**Close** calls `viewportGridService.closeReview(viewportId)` to restore the
previous images. When **Load** returns `status: 'loaded'`, the review ends
and compatible panes share the findings. If `editable` is true, edits apply
to a working copy. A locked pane stays locked. The stored object stays
unchanged.

| Old approach | Now on `viewportGridService` |
| --- | --- |
| Read `isHydrated` to decide whether to show review controls | Check `getReview(viewportId)`. Read `getAssignment(viewportId)?.display` for collection access. |
| Use a `hydrateseg` sync group | To share **during review**, opt in with `open(viewportId, id, { share: 'compatible' })`. |
| Clear all representations to hide one import | `setCollectionAccess(viewportId, collectionId, 'hide')` |
| Lock every segment to prevent edits | Set `display: { editing: false }` in that pane's viewport options. |

See [Review, load and save](./3-review-and-save.md) for the reader's workflow
and [Edit and save an import](../for-agents/5-panes-and-findings.md#edit-and-save-an-import)
for revision and save commands.

## Change the layout or the stage

The grid keeps the pane layout. The hanging protocol service remembers the
reader's stage and series selections. In 3.14 commands kept that history
in separate stores, so calling the service directly bypassed it.

| 3.14 | 3.15 |
| --- | --- |
| `viewportGridService.set(state)` | `captureLayout()` and `restoreLayout(snapshot)` on the grid |
| `useToggleOneUpViewportGridStore` | `viewportGridService.toggleOneUp()` |
| `useViewportsByPositionStore`, `useViewportGridStore` | `viewportGridService.resizeLayout(options)` |
| `useToggleHangingProtocolStore` | `hangingProtocolService.toggleProtocol(id, stageIndex)` |
| `useHangingProtocolStageIndexStore`, `useDisplaySetSelectorStore` | `hangingProtocolService.setProtocol(id)` |

To resize and fill new cells, replace `getMissingViewport` with a matcher.

```ts title="3.15"
viewportGridService.resizeLayout({
  numRows: 1,
  numCols: 2,
  createViewport: hangingProtocolService.createViewportMatcher(),
});
```

## Synchronize and play

Calling `syncGroupService.addViewportToSyncGroup` changes a live viewport.
Put membership in the grid to preserve it across layout changes. The grid
replaces the whole list, so include the groups you want to keep.

```ts title="3.14"
syncGroupService.addViewportToSyncGroup(viewportId, renderingEngineId, {
  type: 'voi',
  id: 'ctWindow',
});
```

```ts title="3.15"
const pane = viewportGridService.getViewportState(viewportId);
if (pane) {
  const groups = pane.viewportOptions.syncGroups ?? [];
  viewportGridService.setSyncGroups([
    { viewportId, syncGroups: [...groups, { type: 'voi', id: 'ctWindow' }] },
  ]);
}
```

Replace `stackimage` with `imageSlice`. For a custom synchronizer, capture
`servicesManager` when you register the factory. OHIF no longer injects it
into the options.

`cineService` now holds playback state directly. Keep `setCine`,
`setIsCineEnabled` and `getState`. You can read the updated state immediately.
See [Calibration and playback](./4-pet-4d-and-playback.md#calibration-and-playback)
for frame rates and 4D series.

## Same name, new behavior

Review these calls by hand when you [run the codemod](../for-agents/index.md#ohif-codemods).
A call can still compile even though its effect has changed.

| Call | What to check |
| --- | --- |
| `measurementService.update` | Check the boolean result. Only `label`, `finding` and `findingSites` can change. |
| `measurementService.remove`, `clearMeasurements` | Locked and protected measurements remain. |
| `hangingProtocolService.setProtocol(id)` | Returning to a protocol restores the previous stage and layout. Pass `{ reset: true }` to start over. An unknown ID now throws. |
| `displaySetService.getDisplaySetForSOPInstanceUID` | Multiple matches return `undefined`. Supply a series UID or frame number to narrow the search. |
| `syncGroupService.addViewportToSyncGroup` | Use the grid's `setSyncGroups` for membership that survives remounting. |
| `cineService.isViewportCineClosed(viewportId)` | The result is specific to that pane. 3.14 ignored the ID. |

## Update event subscriptions

| 3.14 | 3.15 |
| --- | --- |
| `DISPLAY_SET_SERIES_METADATA_INVALIDATED` | `DISPLAY_SET_UPDATED` carries `change` in place of `invalidateData`. |
| `VIEWPORT_VOLUMES_CHANGED` | `VIEWPORT_DATA_CHANGED` carries `sourceDisplaySetId`, `displaySetIds`, `displaySets` and the live `viewport`. |
| `INTERNAL_MEASUREMENT_UPDATED` | `MEASUREMENT_UPDATED` |
| `NEW_LAYOUT` | Listen for `LAYOUT_CHANGED` on the grid, or `PROTOCOL_CHANGED` and `PROTOCOL_RESTORED` on the hanging protocol service. |

## What Cornerstone took over

| Remove from your OHIF code | What happens in 3.15 |
| --- | --- |
| Stack-to-volume conversion and `determineTargetViewportType` | Cornerstone decides how to draw a planar view. Keep `volume3d` for 3D rendering. |
| `registerImageLoadStrategy` and `runImageLoadStrategy` | Cornerstone orders image requests. Configure `volumeRetrieveOptions` on the data source. |
| `createSegmentIndexMemo` and `triggerCreateAnnotationMemo` | The segmentation service records undo steps. For direct Cornerstone edits, pass `recordHistory: true`. |
| `unRegisterSpatialRegistration` | Cornerstone releases the registration when the pane changes. |
| `getToolConfiguration` and `setToolConfiguration` on `toolGroupService` | Call the same methods on the group returned by `toolGroupService.getToolGroup(id)`. |

## Leave a mode

Services clear their own state when a mode closes. Remove calls to
`destroy()`, `hideAll()`, `hide()` and `clearMeasurements()` that only cleaned
up built-in services. Early cleanup can discard data before an extension
has a chance to save it. [Keep cleanup for your own subscriptions and timers](../for-agents/3-modes-and-protocols.md#drop-the-cleanup-that-services-now-do).

Register a custom service as before. Give it an `onModeExit()` that clears
its state. If it holds unsaved work, implement `hasUnsavedChanges()` so
the viewer can warn the reader before leaving.
