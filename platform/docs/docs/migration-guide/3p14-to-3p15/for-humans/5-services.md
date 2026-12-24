---
id: services
sidebar_position: 5
sidebar_label: Service API changes
title: Which services changed in OHIF 3.15?
summary: Only cornerstoneCacheService is gone from OHIF 3.15, and ten other services changed. This page shows the calls before and after, and says why they changed.
---

import { BeforeAfter } from '@site/src/components/Screenshots';

# Which services changed in OHIF 3.15?

Only `cornerstoneCacheService` is gone. Every other service keeps its name, and there is
no new one that you have to register. Ten services changed, and fourteen work as before.

Some calls still compile and now do something else. Read
[Same name, new behavior](#same-name-new-behavior) before you trust a clean build.

## The services side by side

<BeforeAfter wide>

[![OHIF 3.14 with five jobs and the parts that do them. Loading a SEG and saying what a viewport shows have two owners each](../../../assets/img/migration-3p15/diagram-services-before.svg)](../../../assets/img/migration-3p15/diagram-services-before.svg)
Loading a SEG has two owners, and so does saying what a viewport shows.

[![OHIF 3.15 with the same five jobs and one owner for each. The owners are displaySetService, viewportGridService and cornerstoneViewportService](../../../assets/img/migration-3p15/diagram-services-after.svg)](../../../assets/img/migration-3p15/diagram-services-after.svg)
`displaySetService` finds, loads and registers the data, `viewportGridService` holds what each
viewport shows, and `cornerstoneViewportService` mounts it.

</BeforeAfter>

| Service | Before | After |
| --- | --- | --- |
| `cornerstoneCacheService` | Prepares stack or volume data for a viewport | [Gone](#cornerstonecacheservice-is-gone). You only say which series to show. |
| `viewportGridService` | `setDisplaySetsForViewport` and `setDisplaySetsForViewports` | [`open`, `update`, `get` and `close`](#show-something-in-a-viewport) |
| `cornerstoneViewportService` | `getViewportInfo` | [`getRenderState`](#ask-what-a-viewport-shows), for what is on the screen |
| `displaySetService` | Each caller loads a display set itself | [`load`](#load-data-and-say-what-changed), which all callers share |
| `measurementService` | Keeps its own list of the annotations | [Reads them from Cornerstone](#measurements) |
| `segmentationService` | A segment is locked in all viewports or in none | [Each viewport](#segmentations) can allow edits or refuse them |
| `hangingProtocolService` | The history of stages is in separate stores | [`setProtocol` and `toggleProtocol`](#layouts-and-stages) remember it |
| `syncGroupService` | Adds a group to the live viewport only | [The same calls](#sync-groups-and-cine), and the grid remembers the group |
| `cineService` | Closing cine in one viewport counts for all of them | [The same calls](#sync-groups-and-cine), with an answer for each viewport |
| `toolGroupService` | `getToolConfiguration` and `setToolConfiguration` | [The same calls on the tool group](#what-cornerstone-does-now) |
| `microscopyService` | `getAnnotationsForSeries` | [`getAnnotationsForDisplaySet`](../for-agents/2-api-map.md#other-services), because a series can have several display sets |

### Services that work as before

`colorbarService`, `customizationService`, `multiMonitorService`, `panelService`,
`studyPrefetcherService`, `toolbarService`, `trackedMeasurementsService`,
`uiDialogService`, `uiModalService`, `uiNotificationService`, `uiViewportDialogService`,
`userAuthenticationService`, `viewedDataService` and `workflowStepsService` keep their
names and their jobs.

If you wrote a React provider for one of the UI services, it must now
[return a release function](../for-agents/3-modes-and-protocols.md#a-custom-application-shell).
Some toolbar buttons, commands and customizations have new names. The
[API map](../for-agents/2-api-map.md) lists them.

The examples below take the services from `servicesManager.services`. `ctId`, `petId` and
`segId` are the `displaySetInstanceUID` of a CT, a PET and a SEG.

## `cornerstoneCacheService` is gone

`cornerstoneCacheService` never cached images. It prepared stack or volume data for a
viewport. Cornerstone's `cache` holds the images, before and after.

One viewport now draws stacks and volumes, so there is no stack or volume data to prepare.
Both examples open the CT at image 41.

```ts title="Before"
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

```ts title="After"
await viewportGridService.open(viewportId, ctId, { view: { initialImageIdIndex: 40 } });
```

This is where each of its jobs went.

| Before | After |
| --- | --- |
| `createViewportData` | `viewportGridService.open(viewportId, displaySetId)` |
| `invalidateViewportData` | `displaySetService.notifyDisplaySetUpdated(displaySetId, 'reload')` |
| `getCacheSize` | `cache.getCacheSize()` of `@cornerstonejs/core` |
| `getCacheFreeSpace` | `cache.getBytesAvailable()` of `@cornerstonejs/core` |

## Show something in a viewport

`viewportGridService` has four calls for this.

| Call | What it does |
| --- | --- |
| `open(viewportId, displaySetId, options)` | Chooses what the viewport shows |
| `update(viewportId, changes)` | Changes how the viewport shows it |
| `get(viewportId)` | Says what the viewport shows now |
| `close(viewportId)` | Closes a SEG, RTSTRUCT or SR that is open read-only |

`open` takes an image series, a saved segmentation or a report. In a fusion, the first
series is the one that the viewport draws. The others are `layers`.

```ts title="Before"
await viewportGridService.setDisplaySetsForViewports([
  {
    viewportId,
    displaySetInstanceUIDs: [ctId, petId],
    viewportOptions: { viewportType: 'volume', orientation: 'axial' },
  },
]);
```

```ts title="After"
await viewportGridService.open(viewportId, ctId, {
  layers: [{ displaySetId: petId, appearance: { opacity: 0.4 } }],
  view: { orientation: 'axial' },
});
```

If `open` cannot show something, it tells the user why. Remove your own message, or the
user sees two. `open` also returns what happened. The guide for agents
[explains each result](../for-agents/5-panes-and-findings.md).

`update` changes only what you name, and never the series. If the viewport is still loading
something, the load goes on.

```ts title="After"
viewportGridService.update(viewportId, { view: { orientation: 'sagittal' } });
```

`view` and `display` keep the keys that you leave out. `layers` and `syncGroups` replace the
whole list.

The two old methods are gone from `useViewportGrid()` as well. Its second value is now
`viewportGridService` itself.

## Ask what a viewport shows

While a new series loads, the old one can still be on the screen. In 3.14, code used
`getViewportInfo` for both. In 3.15, the grid knows what was asked for, and
`cornerstoneViewportService` knows what is on the screen.

```ts title="After"
const asked = viewportGridService.get(viewportId)?.source;

const state = cornerstoneViewportService.getRenderState(viewportId);
const shown = state?.committed?.sourceDisplaySetId;
```

| Question | Where to ask |
| --- | --- |
| Is something loading, or did it fail? | `getLoadState(viewportId)` of `viewportGridService` |
| Which series and layers are on the screen? | `getViewportDisplaySets(viewportId)` of `cornerstoneViewportService`, with the series first |
| Which slice and plane is the user on? | `getViewReference()` of the viewport that `cornerstoneViewportService.getCornerstoneViewport(viewportId)` returns |
| Did all images arrive? | `missingImages` of `getRenderState(viewportId)`. `retryImages(viewportId)` asks for them again. |
| Has the new picture been drawn? | The `RENDER_STATE_CHANGED` event of `cornerstoneViewportService`, when its `status` is `'rendered'` |

If you wrote your own Cornerstone component, it now calls `attachElement`, `mount` and
`detachElement`. Pass its `content` prop to `mount`, and call its `onViewportReady` prop when
`mount` is done. See
[Cornerstone Viewport Service](../../../platform/services/data/CornerstoneViewportService.md).

## Load data and say what changed

A viewport loads what it shows. Call `displaySetService.load` only when your code needs a
SEG or another derived object that no viewport shows, for example to calculate something.
When several callers ask for the same one, it loads once.

```ts title="Before"
const headers = userAuthenticationService.getAuthorizationHeader();
await segDisplaySet.load({ headers });
```

```ts title="After"
await displaySetService.load(segId, { signal });
```

`signal` is optional. It comes from an `AbortController` and stops the load. You no longer
pass login headers, because each display set asks
[its own data source](./2-display-sets.md#data-sources-own-their-data). For a whole DICOM
file, use `derivedDisplaySets.retrievePart10` of `@ohif/core` in place of
`dicomLoaderService`.

`notifyDisplaySetUpdated(displaySetId, change)` replaces `setDisplaySetMetadataInvalidated`.
It says what changed, so OHIF redraws only what it must.

| `change` | Use it when |
| --- | --- |
| `'metadata'` | A label or another attribute changed |
| `'pixels'` | The same buffer has new values |
| `'remount'` | There is a new buffer |
| `'reload'` | The data source has new data |

`getDisplaySetCache()` is gone. Use `getActiveDisplaySets()` for all display sets,
`getDisplaySetByUID(displaySetId)` for one, or `getDisplaySetsBy(filter)` to search.

## Measurements

In 3.14, `measurementService` kept its own list of the Cornerstone annotations. In 3.15 it
reads them from Cornerstone each time, so the two cannot disagree. Keep the `uid` of a
measurement, and pass only what you want to change.

```ts title="Before"
const measurement = measurementService.getMeasurement(uid);
measurementService.update(uid, { ...measurement, label: 'Target lesion' }, true);
```

```ts title="After"
const changed = measurementService.update(uid, { label: 'Target lesion' });
```

`update` changes `label`, `finding` and `findingSites`. It returns `false` when nothing
changed, for example because the measurement is locked. `getMeasurements()` returns hidden
measurements too. For one viewport, use `getViewportMeasurements(viewportId)`.

`addMapping` takes three arguments now. OHIF no longer turns a measurement back into an
annotation, so the matching criteria and that function are gone.

```ts title="Before"
measurementService.addMapping(
  source,
  'MyTool',
  matchingCriteria,
  toAnnotation,
  toMeasurement
);
```

```ts title="After"
measurementService.addMapping(source, 'MyTool', toMeasurement);
```

`toMeasurement` gets `{ annotation }`. It runs each time someone reads the measurement, so
it must not change anything.

For the rest, use `annotation` of `@cornerstonejs/tools`.

| Before | After |
| --- | --- |
| `addRawMeasurement`, `annotationToMeasurement` | `annotation.state.addAnnotations(records, options)` |
| `getAnnotation(source, type, uid)` | `annotation.get(uid)` |
| `updateColorMeasurement(uid, color)` | `annotation.get(uid)?.display.setStyle({ color })`, with a CSS color |
| `addMeasurementSchemaKeys` | Delete it. A mapping can return any field. |
| `getIsMeasurementDeletedIndividually` and its setter | Delete them. `isDirty` of a measurement says whether it has unsaved changes. |

## Segmentations

A new segmentation shows in every matching viewport by itself. You only say which viewport
edits it.

```ts title="Before"
const segmentationId = await segmentationService.createLabelmapForDisplaySet(displaySet, {
  label: 'Lesions',
  segments: { 1: { label: 'Lesion 1', active: true } },
});
await segmentationService.addSegmentationRepresentation(viewportId, { segmentationId });
segmentationService.setActiveSegmentation(viewportId, segmentationId);
```

```ts title="After"
const segmentationId = await segmentationService.createLabelmapForDisplaySet(displaySet, {
  label: 'Lesions',
  segments: { 1: { label: 'Lesion 1' } },
});
segmentationService.setActiveSegmentation(viewportId, segmentationId);
```

The viewport keeps this choice when the layout changes. You do not have to store it
yourself.

One viewport can edit a segmentation while another only shows it. Pass the `viewportId` to
calls such as `setSegmentLabel` too. If a call returns `false`, ask
`checkAccess('edit', target, viewportId)` for the reason.

| Before | After |
| --- | --- |
| `addOrUpdateSegmentation` | `createLabelmapForDisplaySet` or `createContourForDisplaySet`, and then calls such as `addSegment` and `setSegmentLabel` |
| `highlightSegment`, `jumpToSegmentCenter`, `jumpToSegmentNext` | `jumpToSegment(id, index, { viewportId, direction, highlight })` |
| `getSegmentationGroupStats`, `setSegmentationGroupStats` | `await computeSegmentStatistics(id, index, viewportId)` |
| `timePointScope`, and `timePointIndex` from `0` | `dimensionGroupScope`, and `dimensionGroupNumber` from `1` |

### Saved segmentations and reports

In 3.14, `displaySet.isHydrated` said whether an object was loaded. It gave one answer for
all viewports. In 3.15, a SEG can be open in one viewport and not in the next.

```ts title="Before"
await commandsManager.runCommand('hydrateSecondaryDisplaySet', { displaySet, viewportId });
```

```ts title="After"
// The user opens the SEG. It shows read-only in this viewport.
await viewportGridService.open(viewportId, segId);

// The user clicks Load.
await commandsManager.runCommand('loadOpened', { viewportId });
```

<BeforeAfter>

[![OHIF 3.14 prompt over the CT](../../../assets/img/migration-3p15/seg-open-before.webp)](../../../assets/img/migration-3p15/seg-open-before.webp)
The command runs when the user answers **Yes**.

[![OHIF 3.15 shows the SEG read-only, with a lock, Load and Close in the corner](../../../assets/img/migration-3p15/seg-open-after.webp)](../../../assets/img/migration-3p15/seg-open-after.webp)
`open` shows the SEG. **Load** and **Close** do the rest.

</BeforeAfter>

`loadOpened` unlocks the SEG that is already open. Its ID stays the same, also after edits
and saves. The result says `editable: false` when the mode or the viewport does not allow
edits. **Close** calls `viewportGridService.close(viewportId)`.

| Before | After |
| --- | --- |
| `displaySet.isHydrated` | `viewportGridService.get(viewportId)?.opened`, the ID of what is open and not loaded yet |
| A `hydrateseg` sync group | `viewportGridService.open(viewportId, segId, { share: 'compatible' })` |
| `clearSegmentationRepresentations`, to hide one SEG | `viewportGridService.setCollectionAccess(viewportId, segId, 'hide')` |
| A lock on every segment, to stop edits | `display: { editing: false }` in the viewport options |

[Open, load and save](./3-review-and-save.md) shows all of this from the user's side.

### Edit with your own code

In 3.14, code wrote voxels into the mask and built its own undo step. In 3.15, `modifySegment` of
`@cornerstonejs/tools` does both. It respects locks, and every viewport follows.

```ts title="After"
const segment = segmentation.get(segmentationId)?.segment(1);
if (segment) {
  await segmentation.modifySegment(segment, 'add', { grid: volume, data }, { viewport });
}
```

It returns `false` when the edit is refused, and the viewer tells the user why. The guide for agents
covers [slow edits, 4D masks and overlap](../for-agents/5-panes-and-findings.md#edit-segments-from-your-code).

### Save with your own code

The viewer warns about unsaved changes in every segmentation, also in a new one. The
`saveSegmentation` command takes care of that. If you send segmentations to a server with
your own code, tell the service when the server has confirmed one.

```ts title="After"
const save = segmentationService.beginSave(segmentationId);
const stored = await sendToYourArchive(segmentationId);
save.confirm({
  SOPInstanceUID: stored.SOPInstanceUID,
  SeriesInstanceUID: stored.SeriesInstanceUID,
  StudyInstanceUID: stored.StudyInstanceUID,
});
```

Call `beginSave` before you make the file. An edit after that stays unsaved.

If the new instance also gets a row in the study browser, pass its `dataSourceName` and
`imageId` too. The next save then names this instance as the one it was made from. For a SEG
or RTSTRUCT that the user loaded, the new row shows what is already open.

`getSaveState(segmentationId)` tells you whether it has unsaved changes and where it was
last saved. `SAVE_STATE_CHANGED` tells you when that changes.

## Layouts and stages

In 3.14, the history of layouts and stages was in several stores, and a direct call to a
service did not update them. In 3.15, the services remember it themselves.

| Before | After |
| --- | --- |
| `viewportGridService.set(state)` | `captureLayout()` and `restoreLayout(snapshot)` of `viewportGridService` |
| `useToggleOneUpViewportGridStore` | `viewportGridService.toggleOneUp()` |
| `useViewportsByPositionStore`, `useViewportGridStore`, `getMissingViewport` | `viewportGridService.resizeLayout({ numRows, numCols })` |
| `useToggleHangingProtocolStore` | `hangingProtocolService.toggleProtocol(protocolId, stageIndex)` |
| `useHangingProtocolStageIndexStore`, `useDisplaySetSelectorStore` | `hangingProtocolService.setProtocol(protocolId)` |

`resizeLayout` puts the next series into the new viewports. Pass `createViewport` if you
want to fill them yourself.

```ts title="After"
viewportGridService.resizeLayout({ numRows: 1, numCols: 2 });
```

## Sync groups and cine

`addViewportToSyncGroup` and `removeViewportFromSyncGroup` take the same arguments as in
3.14. The grid now remembers the change, so it lasts when the layout changes. To set all
groups of a viewport at once, use `viewportGridService.update(viewportId, { syncGroups })`.

The `stackimage` type is now called `imageSlice`. If you register a synchronizer of your
own, it no longer finds `servicesManager` in its options. Keep a reference to it when you
register the synchronizer.

`cineService` now has a state for each viewport. Keep using `setCine`, `setIsCineEnabled`
and `getState`. You can read a change back at once.
[Calibration and playback](./4-pet-4d-and-playback.md#calibration-and-playback) covers frame
rates and 4D.

## Same name, new behavior

:::caution TypeScript does not find these
[Run the codemods](../for-agents/index.md#ohif-codemods), and then look at every call to
these methods yourself. They still compile.
:::

| Method | What is different |
| --- | --- |
| `measurementService.update` | Changes only `label`, `finding` and `findingSites`. Check the value that it returns. |
| `measurementService.remove`, `clearMeasurements` | Leave locked and read-only measurements in place. |
| `segmentationService.setActiveSegmentation` | The choice lasts when the layout changes. |
| `syncGroupService.addViewportToSyncGroup`, `removeViewportFromSyncGroup` | The change lasts when the layout changes. |
| `hangingProtocolService.setProtocol(protocolId)` | Goes back to the last stage and layout of that protocol. Pass `{ reset: true }` to start again. An unknown ID throws an error. |
| `displaySetService.getDisplaySetForSOPInstanceUID` | Returns `undefined` when several display sets have the instance. Pass the series UID or the frame number too. |
| `cineService.isViewportCineClosed(viewportId)` | Looks at the viewport that you pass. OHIF 3.14 ignored it. |

## Events

| Before | After |
| --- | --- |
| `DISPLAY_SET_SERIES_METADATA_INVALIDATED` | `DISPLAY_SET_UPDATED`, with `change` in place of `invalidateData` |
| `VIEWPORT_VOLUMES_CHANGED` | `VIEWPORT_DATA_CHANGED`, with `sourceDisplaySetId`, `displaySetIds`, `displaySets` and the live `viewport` |
| `INTERNAL_MEASUREMENT_UPDATED` | `MEASUREMENT_UPDATED` |
| `NEW_LAYOUT` | `LAYOUT_CHANGED` of `viewportGridService`, or `PROTOCOL_CHANGED` and `PROTOCOL_RESTORED` of `hangingProtocolService` |

## What Cornerstone does now

You can delete your own code for these.

| Before | After |
| --- | --- |
| Turning a stack into a volume, `determineTargetViewportType` | The viewport draws any plane. Use `volume3d` only for 3D. |
| `registerImageLoadStrategy`, `runImageLoadStrategy` | Cornerstone orders the requests. Tune them with `volumeRetrieveOptions` of your data source. |
| `createSegmentIndexMemo`, `triggerCreateAnnotationMemo` | Segment and contour edits are always undo steps. Pass `recordHistory: true` only to annotation calls. |
| `unRegisterSpatialRegistration` | Cornerstone does this when a viewport changes. |
| `getToolConfiguration`, `setToolConfiguration` of `toolGroupService` | The same methods of `toolGroupService.getToolGroup(toolGroupId)` |

## Leaving a mode

:::warning Do not reset the built-in services in `onModeExit`
They clean up after themselves now. Delete calls to `destroy()`, `hideAll()`, `hide()` and
`clearMeasurements()` that only did this. If they run too early, another extension can lose
data that it still wants to save.
:::

Use `onModeExit` for your own subscriptions, timers and state.
[Drop the cleanup that services now do](../for-agents/3-modes-and-protocols.md#drop-the-cleanup-that-services-now-do)
has examples. If you register a service of your own, give it an `onModeExit()` that resets
it. If it holds edits, also give it `hasUnsavedChanges()`. The viewer then asks before the
user leaves.
