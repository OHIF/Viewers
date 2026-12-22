---
id: services
sidebar_position: 5
sidebar_label: Service API changes
title: Which services changed in OHIF 3.15?
summary: Which OHIF 3.14 services were removed or updated in 3.15, what replaced cornerstoneCacheService, why each API changed, and side-by-side before-and-after examples.
---

import { BeforeAfter } from '@site/src/components/Screenshots';

# Which services changed in OHIF 3.15?

The short version: **only one registered service was removed in OHIF 3.15 —
`cornerstoneCacheService`.** You don't have to register any brand-new services
either.

Every other built-in service keeps its name on `servicesManager.services`. Ten
of them changed how you call them as viewport rendering, display-set loading,
and annotation state moved onto cleaner boundaries with Cornerstone 6; the
other fourteen keep their existing roles.

- If your extension manually built viewport data in 3.14, start with
  [Replacing `cornerstoneCacheService`](#replacing-cornerstonecacheservice).
- Even if your TypeScript compiles cleanly after upgrading, read
  [Same name, new behavior](#same-name-new-behavior) so silent contract changes
  don't surprise you at runtime.

## Service-by-service overview

### Removed or updated services

| Before | After | Why it changed |
| --- | --- | --- |
| `cornerstoneCacheService` | **Removed.** [Delete it](#replacing-cornerstonecacheservice) and use `viewportGridService` for panes, `displaySetService` for data, and Cornerstone's `cache` for memory stats. | One planar viewport handles both stacks and volumes, so OHIF no longer builds separate stack/volume viewport payloads. |
| `viewportGridService` | [Replace `setDisplaySetsForViewport(s)`](#showing-something-in-a-viewport) with `open` or `setAssignments`. | Panes now explicitly separate their primary source, scalar layers, and findings collections. |
| `cornerstoneViewportService` | [Replace `getViewportInfo`](#checking-what-a-viewport-shows) with `viewportGridService.getAssignment` or `getViewportState`. | What the grid requested and what Cornerstone currently has mounted on screen can differ while a series loads. |
| `displaySetService` | [Use `load` and `notifyDisplaySetUpdated`](#loading-data-and-announcing-updates). | Multiple viewports share a single in-flight load, and listeners can react to specific metadata vs. pixel updates. |
| `measurementService` | [Look up by UID and pass only changed fields](#reading-and-updating-measurements). | Cornerstone owns annotations and undo history directly instead of OHIF mirroring a second copy. |
| `segmentationService` | [Create and edit masks/contours here](#creating-and-editing-segmentations); [review stored imports](#opening-loading-and-editing-stored-findings) through the grid. | Different viewports can now have different view/edit permissions for the same segmentation. |
| `hangingProtocolService` | [Switch protocols with `setProtocol` and `toggleProtocol`](#changing-layouts-and-protocol-stages). | The service tracks stage and layout history itself instead of relying on separate UI stores. |
| `syncGroupService` | [Declare sync groups on the grid](#synchronizers-and-cine-playback) via `setSyncGroups`. | Storing membership on the grid lets sync groups survive viewport remounts and layout switches. |
| `cineService` | [Keep your existing playback calls](#synchronizers-and-cine-playback). | Playback state is now stored directly per viewport instead of being shared across panes. |
| `toolGroupService` | [Fetch the tool group](#what-cornerstone-took-over) and configure tools on it directly. | Cornerstone's `ToolGroup` already exposes those configuration methods natively. |
| `microscopyService` | [Switch to `getAnnotationsForDisplaySet`](../for-agents/2-api-map.md#other-services). | A single series can now split into multiple display sets. |

### Services that kept their names and roles

You can keep using these UI and authentication services as before:
`uiDialogService`, `uiModalService`, `uiViewportDialogService`,
`uiNotificationService`, and `userAuthenticationService`. (If you supply a
custom React provider for one of them, make sure it
[returns a release function](../for-agents/3-modes-and-protocols.md#a-custom-application-shell).)

These remaining services also stay in place: `colorbarService`,
`customizationService`, `multiMonitorService`, `panelService`,
`studyPrefetcherService`, `toolbarService`, `trackedMeasurementsService`,
`viewedDataService`, and `workflowStepsService`. Check the
[3.14 API map](../for-agents/2-api-map.md) if you reference specific toolbar
command names or customization keys.

## Replacing `cornerstoneCacheService`

In 3.14, opening a series programmatically often meant asking
`cornerstoneCacheService` to construct either stack or volume viewport data and
then handing that payload straight to `cornerstoneViewportService`.

In 3.15, you simply tell `viewportGridService` which display set ID belongs in
which viewport. Cornerstone looks up the display set in `displaySetRegistry`
and renders whatever plane you ask for—no stack-vs.-volume branching required.

In the tables and examples on this page, **Before** is OHIF 3.14 and **After** is
OHIF 3.15. The examples assume services are
destructured from `servicesManager.services` and
`ctId = ctDisplaySet.displaySetInstanceUID`. Both open the CT at image 41
(zero-based index `40`):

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
await viewportGridService.setAssignments([
  { viewportId, source: ctId, view: { initialImageIdIndex: 40 } },
]);
```

Here is where the rest of `cornerstoneCacheService` moved:

| Before: `cornerstoneCacheService` | After |
| --- | --- |
| `createViewportData` | Pass the source ID to `viewportGridService` (as shown above) and delete stack/volume branching. |
| `invalidateViewportData` | Call `displaySetService.notifyDisplaySetUpdated(id, 'reload')` when the source needs to be re-read. |
| `getCacheSize` | `cache.getCacheSize()` (import `{ cache }` from `@cornerstonejs/core`) |
| `getCacheFreeSpace` | `cache.getBytesAvailable()` (import `{ cache }` from `@cornerstonejs/core`) |

## Showing something in a viewport

`viewportGridService` now separates two common intents:

- **User-driven opens (`open`):** Use
  `viewportGridService.open(viewportId, displaySetId)` when a user picks an
  item from the study browser, drops a thumbnail, or triggers an open action.
  `open` automatically resolves references (so opening a SEG, RTSTRUCT, or
  measurement SR brings up its referenced images for read-only review) and
  handles progress, retries, and ambiguous-series prompts. Always check for a
  rejected result and notify the user:

```ts title="After"
const result = await viewportGridService.open(viewportId, displaySetId);
if (result.status === 'rejected') {
  uiNotificationService.show({ title: 'Open', message: result.reason, type: 'error' });
}
```

- **Declarative layouts (`setAssignments`):** Use `setAssignments` when your
  code already knows the exact composition of one or more viewports. In 3.14, a
  fusion viewport took an ordered array of display set UIDs; in 3.15, the CT is
  explicitly the `source` and the PET is a
  [layer](./1-image-panes.md#what-a-pane-is-made-of) with its own appearance:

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
await viewportGridService.setAssignments([
  {
    viewportId,
    source: ctId,
    layers: [{ displaySetId: petId, appearance: { opacity: 0.4 } }],
    view: { orientation: 'axial' },
  },
]);
```

Both `setDisplaySetsForViewport` and `setDisplaySetsForViewports` have been
removed—including on the second value returned by `useViewportGrid()`, which is
now the `viewportGridService` instance itself.

One subtle timing detail: `open` waits for any derived finding or layer to load
before [returning a status](../for-agents/5-panes-and-findings.md#when-a-reader-picks-something),
whereas `setAssignments` commits the layout immediately without waiting for
pixel data (it only rejects if the viewport or source ID is missing). Neither
method waits for the first frame to finish rendering on screen.

## Checking what a viewport shows

While a newly selected series is still loading, the previous image may still be
visible on screen. A toolbar usually wants to know what the user *requested*;
an annotation tool needs to know what is actually *mounted*. In 3.14, callers
tended to reach for `getViewportInfo` for both. In 3.15, ask for the specific
state you need:

```ts title="After"
const requested = viewportGridService.getAssignment(viewportId)?.source;
const state = cornerstoneViewportService.getViewportState(viewportId);
const mounted = state?.committed?.sourceDisplaySetId;
```

| What you want to know | Where to read it |
| --- | --- |
| Is the grid still resolving references or loading data? | `viewportGridService.getPaneLoadState(viewportId)` |
| Which source and layers has Cornerstone mounted? | `cornerstoneViewportService.getViewportDisplaySets(viewportId)` (the source is first) |
| Which slice and plane is the user currently looking at? | `cornerstoneViewportService.getCornerstoneViewport(viewportId)?.getViewReference()` |
| Has my requested image finished drawing on screen? | Subscribe to `VIEWPORT_STATE_CHANGED` on `cornerstoneViewportService`, match the viewport and request IDs, and wait for `status === 'rendered'`. |

If you maintain a
[custom Cornerstone viewport host](../../../platform/services/data/CornerstoneViewportService.md#mounting-an-assignment),
replace `enableViewport` and `disableElement` with `attachElement` and
`detachElement`, apply the grid's request with `setViewportAssignment`, and
invoke the component's `onViewportReady` prop instead of calling
`setViewportIsReady` and `publishViewportsReady`.

## Loading data and announcing updates

`displaySetService` registers every display set with Cornerstone (by `imageIds`
or `volumeId`), deduplicates concurrent loads across viewports, and runs the
handler's `release` hook when the display set leaves the study. Replace
`getDisplaySetCache()` with `getActiveDisplaySets()` or
`getDisplaySetByUID(id)`.

Most of the time, opening a viewport takes care of loading automatically. Call
`displaySetService.load` directly only when background logic—such as a
calculation—needs a derived object like a SEG that isn't open in any viewport.
(For ordinary image series, `load` ensures registration; it doesn't prefetch
pixel data.)

```ts title="Before"
const headers = userAuthenticationService.getAuthorizationHeader();
await segDisplaySet.load({ headers });
```

```ts title="After"
await displaySetService.load(segId, { signal });
```

Here `signal` is an optional `AbortSignal`. You no longer pass auth headers by
hand—each display set fetches through its originating data source. Similarly,
if your code used `dicomLoaderService` to pull full DICOM Part 10 files, switch
to `derivedDisplaySets.retrievePart10` from `@ohif/core` so requests stay pinned
to [the server that owns the data](./2-display-sets.md#data-sources-own-their-data)
even in multi-source studies.

Finally, replace `setDisplaySetMetadataInvalidated` with
`displaySetService.notifyDisplaySetUpdated(id, change)` and specify *what*
changed:

- `'metadata'` — label or metadata update only (leaves pixels alone)
- `'pixels'` — in-place pixel update
- `'remount'` — new underlying image buffers
- `'reload'` — re-read the display set from its source

## Reading and updating measurements

In 3.14, `measurementService` maintained its own mirror of every Cornerstone
annotation. In 3.15, Cornerstone is the single source of truth and
`measurementService` reads annotations on demand. Keep the annotation's `uid`
and pass only the fields you want to update:

```ts title="Before"
const measurement = measurementService.getMeasurement(uid);
measurementService.update(uid, { ...measurement, label: 'Target lesion' }, true);
```

```ts title="After"
const changed = measurementService.update(uid, { label: 'Target lesion' });
```

`update` accepts `label`, `finding`, and `findingSites`, and returns `false` if
nothing changed (for example, if the annotation is locked or no longer exists).
Note that `getMeasurements()` includes hidden annotations; call
`getViewportMeasurements(viewportId)` when you only want measurements visible
in a specific viewport.

For lower-level annotation operations, import `{ annotation }` directly from
`@cornerstonejs/tools`:

| Before: `measurementService` | After |
| --- | --- |
| `addRawMeasurement`, `annotationToMeasurement` | [Add annotations to a collection](../for-agents/5-panes-and-findings.md#add-measurements-from-your-server) with `annotation.state.addAnnotations(records, options)` |
| `getAnnotation(source, type, uid)` | `annotation.get(uid)` |
| `updateColorMeasurement(uid, color)` | `annotation.get(uid)?.display.setStyle({ color })` (using a CSS color string) |
| `addMeasurementSchemaKeys` | Delete it—a [custom mapping](../for-agents/5-panes-and-findings.md#map-a-custom-tool) can return extra fields directly. |

## Creating and editing segmentations

Cornerstone now owns labelmap and contour storage. `segmentationService`
handles creation, import, edit-permission checks, and unsaved revision
tracking. When you create a new segmentation in the default collection, it
shows up automatically in compatible viewports displaying that collection—you
no longer need to wire a representation onto every viewport manually. Just tell
OHIF which viewport should actively edit it:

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
commandsManager.runCommand('setActiveSegmentation', { viewportId, segmentationId });
```

Running the `setActiveSegmentation` command records the active target in the
grid assignment so it survives layout changes; calling
`segmentationService.setActiveSegmentation` directly only updates the live
viewport. For edit calls like `setSegmentLabel`, pass `viewportId` as well. If
an edit returns `false`, call `checkAccess('edit', target, viewportId)` to find
out why the viewport blocked it.

| Before | After, on `segmentationService` |
| --- | --- |
| `addOrUpdateSegmentation` | Create with `createLabelmapForDisplaySet` or `createContourForDisplaySet`, then mutate with `addSegment`, `setSegmentLabel`, and related methods. |
| `highlightSegment`, `jumpToSegmentCenter`, `jumpToSegmentNext` | `jumpToSegment(id, index, { viewportId, direction, highlight })` |
| `getSegmentationGroupStats`, `setSegmentationGroupStats` | Compute on demand with `await computeSegmentStatistics(id, index, viewportId)`. |
| `timePointScope`, zero-based `timePointIndex` | `dimensionGroupScope`, one-based `dimensionGroupNumber` |

## Opening, loading, and editing stored findings

Because a SEG, RTSTRUCT, or measurement SR can be under read-only review in one
viewport while untouched in another, a single global `displaySet.isHydrated`
boolean can no longer describe its state. Instead, `viewportGridService` tracks
review state and collection permissions per viewport:

```ts title="Before"
await commandsManager.runCommand('hydrateSecondaryDisplaySet', { displaySet, viewportId });
```

```ts title="After"
// When the user opens the SEG, show it read-only in this viewport.
await viewportGridService.open(viewportId, segId);

// Run this separately when the user clicks Load.
async function onLoad() {
  return commandsManager.runCommand('loadFindings', { viewportId });
}
```

What the user sees after opening the SEG:

<BeforeAfter>

[![OHIF 3.14 prompt over the CT](../../../assets/img/migration-3p15/seg-open-before.webp)](../../../assets/img/migration-3p15/seg-open-before.webp)

[![OHIF 3.15 shows the SEG read-only, with a lock, Load and Close in the corner](../../../assets/img/migration-3p15/seg-open-after.webp)](../../../assets/img/migration-3p15/seg-open-after.webp)

</BeforeAfter>

Clicking **Close** calls `viewportGridService.closeReview(viewportId)` to
restore the viewport's previous series. When **Load** resolves with
`status: 'loaded'`, the review banner clears and compatible viewports share the
findings. If `editable` is `true`, further edits go to a working copy while
locked viewports stay locked and the stored object remains untouched.

| Before | After, on `viewportGridService` |
| --- | --- |
| Read `displaySet.isHydrated` to toggle review controls | Check `getReview(viewportId)`, or read `getAssignment(viewportId)?.display` for collection access. |
| Add a `hydrateseg` sync group | To share findings across matching viewports **during review**, call `open(viewportId, id, { share: 'compatible' })`. |
| Clear every representation just to hide one import | `setCollectionAccess(viewportId, collectionId, 'hide')` |
| Lock every individual segment to block edits | Set `display: { editing: false }` in that viewport's options. |

See [Review, load and save](./3-review-and-save.md) for the full user workflow
and [Edit and save an import](../for-agents/5-panes-and-findings.md#edit-and-save-an-import)
for revision and storage commands.

## Changing layouts and protocol stages

In 3.14, layout and protocol history were scattered across React/Zustand stores
that commands updated manually, so calling service methods directly could get
out of sync. In 3.15, `viewportGridService` owns layout state and
`hangingProtocolService` remembers the user's stage and series choices
directly:

| Before | After |
| --- | --- |
| `viewportGridService.set(state)` | `captureLayout()` and `restoreLayout(snapshot)` on `viewportGridService` |
| `useToggleOneUpViewportGridStore` | `viewportGridService.toggleOneUp()` |
| `useViewportsByPositionStore`, `useViewportGridStore` | `viewportGridService.resizeLayout(options)` |
| `useToggleHangingProtocolStore` | `hangingProtocolService.toggleProtocol(id, stageIndex)` |
| `useHangingProtocolStageIndexStore`, `useDisplaySetSelectorStore` | `hangingProtocolService.setProtocol(id)` |

When resizing a grid and populating the newly added viewports, pass
`hangingProtocolService.createViewportMatcher()` instead of calling the removed
`getMissingViewport`:

```ts title="After"
viewportGridService.resizeLayout({
  numRows: 1,
  numCols: 2,
  createViewport: hangingProtocolService.createViewportMatcher(),
});
```

## Synchronizers and cine playback

Calling `syncGroupService.addViewportToSyncGroup` only mutates the live
Cornerstone viewport, so membership disappears if the viewport remounts. To
make sync groups stick across layout changes, update them on
`viewportGridService` instead. Because `setSyncGroups` replaces the full list
for that viewport, spread any existing groups you want to preserve:

```ts title="Before"
syncGroupService.addViewportToSyncGroup(viewportId, renderingEngineId, {
  type: 'voi',
  id: 'ctWindow',
});
```

```ts title="After"
const pane = viewportGridService.getViewportState(viewportId);
if (pane) {
  const groups = pane.viewportOptions.syncGroups ?? [];
  viewportGridService.setSyncGroups([
    { viewportId, syncGroups: [...groups, { type: 'voi', id: 'ctWindow' }] },
  ]);
}
```

Two additional synchronizer updates: rename the `stackimage` sync type to
`imageSlice`, and if you register a custom synchronizer factory, capture
`servicesManager` in a closure—OHIF no longer injects it into the factory
options.

`cineService` now stores playback state directly per viewport. Keep using
`setCine`, `setIsCineEnabled`, and `getState`—updates take effect immediately
and can be read back right away. See
[Calibration and playback](./4-pet-4d-and-playback.md#calibration-and-playback)
for frame-rate and 4D playback details.

## Same name, new behavior

:::caution TypeScript won't flag these
When you [run the codemod](../for-agents/index.md#ohif-codemods), audit every
call to the methods below by hand. They still compile with the same name, but
their runtime behavior changed in 3.15.
:::

| Method | What changed |
| --- | --- |
| `measurementService.update` | Check the boolean return value—only `label`, `finding`, and `findingSites` can be updated here. |
| `measurementService.remove`, `clearMeasurements` | Locked and protected measurements are left intact instead of being wiped. |
| `hangingProtocolService.setProtocol(id)` | Switching back to a protocol restores its previous stage and layout. Pass `{ reset: true }` to start fresh. Unknown protocol IDs now throw. |
| `displaySetService.getDisplaySetForSOPInstanceUID` | Returns `undefined` when multiple display sets match. Pass a series UID or frame number to disambiguate. |
| `syncGroupService.addViewportToSyncGroup` | Only affects the live viewport; use `viewportGridService.setSyncGroups` for membership that survives remounts. |
| `cineService.isViewportCineClosed(viewportId)` | Now checks the specific viewport you pass—3.14 ignored the `viewportId` argument. |

## Updated event subscriptions

| Before | After |
| --- | --- |
| `DISPLAY_SET_SERIES_METADATA_INVALIDATED` | `DISPLAY_SET_UPDATED` (carries `change` instead of `invalidateData`) |
| `VIEWPORT_VOLUMES_CHANGED` | `VIEWPORT_DATA_CHANGED` (carries `sourceDisplaySetId`, `displaySetIds`, `displaySets`, and the live `viewport`) |
| `INTERNAL_MEASUREMENT_UPDATED` | `MEASUREMENT_UPDATED` |
| `NEW_LAYOUT` | Subscribe to `LAYOUT_CHANGED` on `viewportGridService`, or `PROTOCOL_CHANGED` / `PROTOCOL_RESTORED` on `hangingProtocolService`. |

## What Cornerstone took over

Several helper wrappers that lived in OHIF in 3.14 are now handled directly by
Cornerstone 6 and can be removed from your code:

| Before: in your OHIF code | After |
| --- | --- |
| Stack-to-volume conversion and `determineTargetViewportType` | Cornerstone's planar viewport chooses how to render each plane automatically. Keep `volume3d` only for 3D rendering. |
| `registerImageLoadStrategy` and `runImageLoadStrategy` | Cornerstone schedules image requests directly; configure `volumeRetrieveOptions` on your data source instead. |
| `createSegmentIndexMemo` and `triggerCreateAnnotationMemo` | `segmentationService` records undo history automatically. For direct Cornerstone edits, pass `recordHistory: true`. |
| `unRegisterSpatialRegistration` | Cornerstone cleans up spatial registrations automatically when a viewport changes. |
| `getToolConfiguration` and `setToolConfiguration` on `toolGroupService` | Call those same methods directly on the group returned by `toolGroupService.getToolGroup(id)`. |

## Cleaning up when leaving a mode

:::warning Don't tear down built-in services in `onModeExit`
Built-in services now clean up their own state when a mode closes. Delete calls
to `destroy()`, `hideAll()`, `hide()`, and `clearMeasurements()` that were only
resetting built-in services—running them early can wipe data before another
extension has a chance to save it.
:::

Keep your `onModeExit` cleanup strictly for your own subscriptions, timers, and
custom state (see
[Drop the cleanup that services now do](../for-agents/3-modes-and-protocols.md#drop-the-cleanup-that-services-now-do)).
If you register a custom service, give it an `onModeExit()` to reset its own
state—and implement `hasUnsavedChanges()` if it holds edits that the viewer
should warn about before leaving.
