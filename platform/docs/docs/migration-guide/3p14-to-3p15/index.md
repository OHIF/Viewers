---
id: index
sidebar_position: 1
sidebar_label: 3.14 -> 3.15
title: Migrating to OHIF 3.15 and Cornerstone 6
---

OHIF now uses one **planar** viewport for acquired images, MPR and fusion.
A mode describes the source, layers and collection access for each pane.
Cornerstone selects how to draw the scene. An imported SEG, RTSTRUCT or
measurement SR opens for review without a hydration prompt.

For a site configuration, start with [rendering settings](#site-configuration).
For an extension, first update the packages and the mode's viewport list,
then migrate display set handlers and commands. The tables below pair
removed calls with their replacements.

## Rebuild extensions and modes

OHIF 3.15 uses Cornerstone 6. A plugin built against Cornerstone 5 can load
and still fail when it calls an API that has changed. Rebuild it and test
each mode against the viewer before deploying it.

The viewer supplies one instance each of `@cornerstonejs/core`,
`@cornerstonejs/tools`, `@cornerstonejs/metadata` and `@cornerstonejs/utils`.
Keep these imports external in a runtime plugin. Bundling a second copy
isolates registrations, tool groups and annotations from the viewer.

While the viewer uses `6.0.0-beta.20`, use that exact release for development
and include it in each peer range. For example, a plugin that uses core and
tools can declare the following peers.

```json
{
  "peerDependencies": {
    "@cornerstonejs/core": "^6.0.0-beta.20",
    "@cornerstonejs/tools": "^6.0.0-beta.20"
  }
}
```

A stable `^6.0.0` range excludes the beta. Match the viewer's release for
adapters, image loaders and segmentation packages as well. A plugin that
uses vtk.js directly must account for the update to `@kitware/vtk.js`
38.2.20. The [shared host packages](../../configuration/configurationFiles.md#shared-host-packages)
list identifies which imports the viewer exposes as runtime globals.


### Build and verify a host

The repository pins the Cornerstone packages together. Its pnpm workspace
applies `patches/cornerstone-core-6.0.0-beta.20.patch`. The patch corrects
the number of slices and scalar values in each group of a dynamic volume
and prioritizes the displayed group during loading. It also stops canceled
progressive loads from scheduling more requests or putting copies of old
frames back in the cache after a study switch. Late image, volume and
geometry loads cannot write into a new entry under a reused ID. Eviction
skips pending frames and reports each removal once. Video tools get no
pixel values while the browser is seeking. Read the new frame after the
seek completes.

- A build from this repository, including its Docker build, applies the
  patch during `pnpm install --frozen-lockfile`. Keep `patches/` with the
  workspace file and lockfile in a custom build context.
- A runtime plugin uses the host's Cornerstone instance. Installing an OHIF
  package in a separate application does **not** apply the viewer's pnpm
  workspace patch. If you build that host against beta.20, copy the patch
  and register it in your own workspace as shown below. Before removing it on an
  upgrade, verify the 4D workflow and switch studies while a large
  volume is still loading.

```yaml
patchedDependencies:
  '@cornerstonejs/core@6.0.0-beta.20': patches/cornerstone-core-6.0.0-beta.20.patch
```

Use `create-ohif migrate <path> --dry-run` from the matching CLI for a
[standalone extension or mode](../cli-era-extensions.md). Check its manual
findings before enabling the plugin. The scanner cannot follow a module name
assembled at runtime. Include an actual mode load in the upgrade tests.

The SDK publishes TypeScript declarations. Import types through the package
entry points. In the viewer repository, build both package groups before
running `pnpm run verify:tarballs` and `pnpm run verify:umd`. The first
command checks a TypeScript consumer of the packed SDK. The second checks
the shared runtime used by a plugin.

## Site configuration

| In 3.14 | In 3.15 |
| --- | --- |
| `useCPURendering: true` | `renderBackend: 'cpu'` |
| `useCPURendering: false` | Omit the setting or use `renderBackend: 'auto'` |
| `strictZSpacingForVolumeViewport` | `strictSliceSpacing`, with the same boolean value |
| `genericViewports` or a switch between viewport implementations | Remove it. Planar rendering is built in. |
| `default_16bit.js`, `useNorm16Texture`, `preferSizeOverAccuracy`, `useSharedArrayBuffer` | Use the standard configuration. Review the [GPU and retrieval settings](../../faq/technical.md#how-do-i-handle-large-studies-for-mpr-and-volume-rendering) for the target hardware. |

The viewer rejects the first three obsolete keys (`useCPURendering`,
`strictZSpacingForVolumeViewport` and `genericViewports`) during startup.
`?renderBackend=cpu` overrides the configured backend for a visit.
`stackRetrieveOptions` and `volumeRetrieveOptions` remain valid data
source settings. They configure pixel retrieval. See
[configuration files](../../configuration/configurationFiles.md#rendering-and-editing).

## Move image panes to the shared host

Keep the modality handlers in `sopClassHandlers` so imported data can be
decoded. Choose the host by what the pane **draws**. The image SOP class
handler ID changed in both `sopClassHandlers` and `displaySetsToDisplay`.

```ts
const image = '@ohif/extension-default.sopClassHandlerModule.image';
const seg = '@ohif/extension-cornerstone-dicom-seg.sopClassHandlerModule.dicom-seg';

// A minimal image and SEG mode. Add the other handlers used by your mode.
const sopClassHandlers = [seg, image];
const viewports = [
  {
    namespace: '@ohif/extension-cornerstone.viewportModule.cornerstone',
    displaySetsToDisplay: [image],
  },
];
```

| Old registration or setting | Replacement |
| --- | --- |
| `@ohif/extension-default.sopClassHandlerModule.stack` | `@ohif/extension-default.sopClassHandlerModule.image` |
| `viewportType: 'stack'` or `'volume'` | `viewportType: 'planar'`. Specify `orientation` for MPR. Use `'volume3d'` for true 3D rendering. |
| SEG, RTSTRUCT and PMAP viewport modules | Remove these entries from the layout. The image host shows SEG/RTSTRUCT collections and scalar map layers. |
| Measurement tracking viewport | Use the Cornerstone host. The mode owns tracking and its panels. |
| SR viewport for measurements | Open referenced measurements on their images. Keep `@ohif/extension-cornerstone-dicom-sr.viewportModule.dicom-sr` for text reports. |
| Separate DICOM video host | Route the video handler to the Cornerstone host. Video, whole-slide images and ECG have distinct native capabilities. |
| `@ohif/seg` and `@ohif/sr` protocols | Use normal image protocols and open the derived display set on its source. |
| `imageLoadStrategy`, `registerImageLoadStrategy` and `CUSTOM_IMAGE_LOAD_PERFORMED` | Use data source retrieval settings and native loading events. |
| `HangingProtocolService.EVENTS.NEW_LAYOUT` | Use `viewportGridService.EVENTS.LAYOUT_CHANGED` after the grid is applied. For stage changes, use `PROTOCOL_CHANGED` and `PROTOCOL_RESTORED`. |
| `activeDisplaySet` | Matches the active source and preserves its review or edit scope. Add a selector for each further layer. |

PDFs, text reports, charts and other non-image content can still register
hosts. A [custom viewport](../../platform/extensions/modules/viewport.md)
receives `AppTypes.ViewportGrid.HostProps`. Render `assignment` and call
`onViewportReady()` once the current content is ready. Ignore completions
from earlier assignments. Replace `onElementEnabled`, `needsRerendering`,
`setViewportIsReady` and `publishViewportsReady`. Grid readiness drives
deferred hanging protocol commands and prefetch.

## Read and order image instances

The catalog now returns plain records. Replace `classes.ImageSet` and its
`uid` property and `setAttribute` method with `displaySetInstanceUID` and typed
fields. Read `displaySet.instances` for the ordered list. The service
preserves this array as slices arrive and updates `displaySet.instance` to
the first slice in the final order. Avoid sorting a registered list in place.

```ts
import { utils } from '@ohif/core';

const sorted = utils.sortImageInstances([...displaySet.instances], {
  isReconstructable: displaySet.isReconstructable,
  criteria: customizationService.getCustomization('instanceSortingCriteria'),
});
```

To customize the group factory, start with `createDefaultDisplaySet(group, options)`
from `@ohif/core`. It owns the stable ID, rule attributes, instance order
and deduplication. Use the optional third argument to prepare image geometry
and thumbnails on creation and whenever a group grows. The default extension
uses this callback to apply the configured sort before rule comparators.

## Extend display sets made by the splitter

Previously a handler could use `getDisplaySetsFromSeries` to construct
groups. Now `@cornerstonejs/metadata` rules split the instances. Each rule
names a handler such as `image`, `segmentation`, `rtStructureSet`,
`parametricMap` or `structuredReport`. Use `handlerNames` and a synchronous
`extendDisplaySet` on the handler. If several handlers claim a name, the
first handler in the mode's list wins.

```ts
// mySeriesRule names the handler 'researchMap'. register that rule in the mode.
function getSopClassHandlerModule() {
  return [{
    name: 'research-map',
    sopClassUids: [myMapSopClassUID],
    handlerNames: ['researchMap'],
    extendDisplaySet(displaySet, { addedInstances }) {
      displaySet.SOPClassHandlerId = 'my.extension.sopClassHandlerModule.research-map';
      displaySet.isDerivedDisplaySet = true;
      displaySet.isOverlayDisplaySet = true;
      displaySet.resolveReferences = () => findSourceIds(displaySet);
      displaySet.load = ({ signal, onProgress } = {}) =>
        loadMap(displaySet, { signal, onProgress });
      return true;
    },
  }];
}
```

In this example `findSourceIds` and `loadMap` belong to the extension.
For a complete example see the [SOP class handler module](../../platform/extensions/modules/sop-class-handler.md).
A growing series can invoke the handler again with `addedInstances`. Return
`false` to decline a group. Remove `split/enableNewSplit` and the
`metadataDisplaySet` enable flag. The
[split rules](../../platform/services/customization-service/displaySetSplitting.md)
always apply.

### Identity and lifetime

| Value | Use |
| --- | --- |
| `displaySetInstanceUID` | Session catalog and native display set registry ID. Used for grid sources and layers. |
| `getDisplaySetByIdentity({ dataSourceName, StudyInstanceUID, SeriesInstanceUID, splitKey, SOPInstanceUID })` | Look up a group when restoring a saved reference. Include the SOP instance for a per-instance object. |
| `SOPInstanceUID` | A specific persisted instance. Several revisions can belong to the same series. |
| `collectionId` | A set of visible findings with its own access. Imported collections normally use the display set ID. |
| Working copy ID | An editable revision with an independent lifetime and a link to its source. |

SEG, RTSTRUCT, PMAP and SR are kept per SOP instance. Do not pick a report
from a series by its position in the catalog. Use `getDisplaySetForSOPInstanceUID`
when restoring an exact instance. Keep DICOM identifiers with saved layouts.

The [display set service](../../platform/services/data/DisplaySetService.md)
registers display sets with Cornerstone and releases them with the mode.
Use `addDisplaySets` for client-created content and `getActiveDisplaySets`
or `getDisplaySetByUID` to read the catalog. Remove calls to
`getDisplaySetCache`, `_addDisplaySetsToCache`, `cornerstoneCacheService`
and `@ohif/extension-cornerstone.utilityModule.volumeLoader`.

React components can call `useDisplaySets()` from `@ohif/core` for the live
catalog, or `useActiveViewportDisplaySets()` for the mounted layers of the
active pane. Both respond to removal and late arrivals. The list returned by
`getActiveDisplaySets()` stays stable between changes. Treat it as read-only
and read it again after a change. The display sets themselves remain shared
with Cornerstone.

The catalog row is the Cornerstone descriptor. Set `imageId`, `imageIds`,
`volumeId` or `geometryId` on that row when your handler creates or loads it.
Remove extension calls to `displaySetRegistry.add` and `remove`. The viewport
service calls `displaySetService.requireRegisteredDisplaySet(id)` just before
mounting each source or layer. A custom host can use the same check to restore
a missing registration and refuse a different object under the same ID.

If your handler allocates private resources, attach a synchronous `release()`
method to the row. OHIF calls it after cancelling loads and detaching the row
on removal, replacement or session end. Free only resources you own. The row
may never have loaded, or a mode may re-add it and load it again. Replacing
a row under the same ID clears the old series from the grid and saved layouts.
Open the replacement explicitly. Keep the same object for in-place updates.

Use the catalog methods below instead of calling a row's loader directly.
The Cornerstone host waits for a source loader before mounting the pane.
For video, remove code that reads `videoUrl` or calls `getVideoUrl` on
the row. The video handler supplies the URL to Cornerstone and releases
it with the catalog entry.

For custom study browsers, pass studies with `studyInstanceUid` and series
with `StudyInstanceUID` and `displaySetInstanceUID` to `utils.createStudyBrowserTabs`.
It preserves your row types. Import `StudyBrowserTab` and `StudyBrowserThumbnail`
from `@ohif/ui-next` for the component props.

```ts
const { displaySetService } = servicesManager.services;
const ids = await displaySetService.resolveReferences(derivedId);
await displaySetService.load(derivedId, {
  signal: controller.signal,
  onProgress: ({ loaded, total }) => updateProgress(loaded, total),
});
```

Use this for explicit preloading or computation. An ordinary open starts
the load. Callers share one load. Cancelling a caller releases its interest.
The underlying load stops when the last caller leaves. Failures allow a
retry. A handler must check its signal before committing decoded state.

### Merge series from several sources

The catalog keeps each series' `dataSourceName` for retrieval and records
`mergedDataSourceName` for references within the merged study. To participate
in a merge, return `{ metadata, start }` requests when the viewer asks for
`returnPromises: true`. When the merge also sets `deferSeriesMetadata: true`,
leave the series summary in `metadata`. The merge registers the selected
summaries before calling `start()` on the winning requests. A series already
loaded from a local file keeps its owner. See [supplying series to a merge](../../platform/extensions/modules/data-source.md#supply-series-to-a-merge).

### Retrieve a complete DICOM instance

Move calls to `dicomLoaderService.findDicomDataPromise` into the owning data
source. The Cornerstone utility module no longer exports this service. A
display set's `load` receives `{ signal, onProgress }`. Its data source chooses
the endpoint, credentials and transport. Custom sources that supply parametric
maps or RT structure sets without complete contours need
`retrieve.part10({ instance, signal })` returning a nonempty `ArrayBuffer`.

```ts
import { derivedDisplaySets, getDisplaySetDataSource } from '@ohif/core';

const source = getDisplaySetDataSource(displaySet, extensionManager);
const bytes = await derivedDisplaySets.retrievePart10(source, displaySet.instance, signal);
```

A named source that has gone away fails the read. Only an unnamed display
set may use the active source. Keep using `retrieve.bulkDataURI` for
individual values and `retrieve.prefetchInstanceFrames` for multiframe SEG.

### Describe what changed

Replace `setDisplaySetMetadataInvalidated(id, invalidateData)` with
`notifyDisplaySetUpdated(id, change)`. Listeners receive `DISPLAY_SET_UPDATED`
with `{ displaySetInstanceUID, change }`. For a metadata-only edit use
`'metadata'`. For new source data use `'reload'`.

A computed image has two additional cases. When recalculating a 4D image in
place, send `'pixels'`. This redraws the image and replaces segment statistics
while preserving the current view. If the old buffer was lost and you made a
new one, send `'remount'` so every source and fusion layer binds the new buffer.
Keep the computation inputs on the owning display set so its `load` hook can
regenerate lost data when another stage opens it.

## Assign panes and observe the result

The former `setDisplaySetsForViewport` and `setDisplaySetsForViewports`
calls combined an ordered list of IDs with separate option arrays. Use
`open` when the user selects one item.

```ts
const { viewportGridService: grid } = servicesManager.services;
const result = await grid.open(viewportId, segId, { share: 'pane' });
if (result.status === 'ambiguous') {
  // Let the user choose from result.candidates.
  const selected = await selectSource(result.candidates);
  await grid.chooseSource(viewportId, selected);
}
```

An `opened` result means the grid accepted the assignment. A collection can
still be loading. Handle `rejected`, `failed` and `aborted`, and use
`getPaneLoadState`, `retry` and `cancel` for the pane's load UI. The default
`share: 'compatible'` also shows the collection in eligible panes opened later.

For a known layout use `setAssignments`. The user opened a SEG on the left.
The pane draws its referenced CT. The other pane draws that CT with a PET
layer. The collection has already been loaded in this example.

```ts
await grid.setAssignments([
  {
    viewportId: 'left',
    opened: segId,
    source: ctId,
    view: { orientation: 'axial' },
    display: { collections: { [segId]: 'view' }, editing: false },
  },
  {
    viewportId: 'right',
    source: ctId,
    layers: [{ displaySetId: petId, appearance: { opacity: 0.4 } }],
    view: { orientation: 'coronal' },
    display: { scope: { annotation: { ohifEligible: true, dimensionGroup: 'same' } } },
  },
]);
```

`view.initialImageIdIndex` and `view.initialViewReference` are starting
positions. Use the current native view for later navigation. Store the
assignment when recreating a grid, because a live Cornerstone snapshot is
bound to the lifetime of its records.

| Old call | Use in 3.15 |
| --- | --- |
| Grid `set`, `getNumViewportPanes`, `getLayoutOptionsFromState` | `setLayout` or `setAssignments`, `getState().viewports.size` and `getLayoutState()` |
| `useToggleOneUpViewportGridStore` | `viewportGridService.toggleOneUp()` |
| `useViewportsByPositionStore`, `getMissingViewport` | `grid.resizeLayout({ numRows, numCols, createViewport: hangingProtocolService.createViewportMatcher() })` |
| `useViewportGridStore`, `useDisplaySetSelectorStore`, `useHangingProtocolStageIndexStore`, `useToggleHangingProtocolStore` | `hangingProtocolService.setProtocol(id, options)`, `toggleProtocol(id, stageIndex)` and `changeStage(1)` or `changeStage(-1)` remember the study and stage for you. |
| `restoreProtocol` and a separate grid restore | `setProtocol` restores a saved custom grid directly. Pass `restoreCachedLayout: false` to use the stage layout or `reset: true` to match from scratch. |
| `getViewportInfo`, `getViewportOptions`, `getOrientation` | `grid.getAssignment(id)` for intent, `grid.getViewportState(id)` for layout options and the live viewport's `getViewReference()` for actual position |
| `enableViewport`, `disableElement`, `setViewportData`, `updateViewport`, `setVolumesForViewport` | Let the host attach and detach its element and apply grid assignments. A custom Cornerstone host uses `attachElement`, `setViewportAssignment` and `detachElement`. |
| `findViewport*` helpers | `getViewportIds()`, `getViewportDisplaySets(id)` and `findNavigationCompatibleViewportId` on the Cornerstone viewport service |
| `getEnabledElement` or `setEnabledElement` from the OHIF extension | Get the live object through `getCornerstoneViewport(id)`. The host owns the element. |
| `getViewportAdapter`, `isNextViewport`, `isNextViewportsEnabled`, `PublicViewportOptions` | Delete adapter selection. Use `AppTypes.ViewportGrid.PaneAssignment` and `GridViewportOptions`. |

`cornerstoneViewportService.getViewportState(id)` reports the latest
`requested` assignment and the `committed` display set IDs. Controls that
change a layer must target a committed ID. A superseded, cancelled or
failed request can leave an earlier image on screen. React extensions can
use `useViewportDisplaySets`, `useViewportSegmentations` and `useViewportHover`
from `@ohif/extension-cornerstone`. See the
[grid](../../platform/services/ui/viewport-grid-service.md) and
[viewport lifecycle](../../platform/services/data/CornerstoneViewportService.md).

## Mode and provider cleanup

Keep mode subscriptions in the mode and release them in `onModeExit`.
Remove calls to `uiDialogService.hideAll()` and `uiModalService.hide()`
that only clean up on exit. The services handle that for every mode.

A custom UI provider should return the release function from
`service.setServiceImplementation(...)` in its effect. Pass the current
`uiViewportDialogService` to `ViewportDialogProvider`. A new prompt
replaces the previous one, and leaving the mode invalidates its handlers.
See [UI services](../../platform/services/ui/index.md).

The viewer's `userAuthenticationService` owns the signed-in user and
whether private routes require sign-in. `useUserAuthentication()` still
returns `[state, api]`. Call `setUser` or `set` on the service directly.
Updates are visible immediately and survive provider remounts and mode
changes. `reset()` clears the user and keeps the sign-in requirement.
An authentication integration can bind `getAuthorizationHeader` and
`handleUnauthenticated` with `setServiceImplementation`. Return its
release function from the integration's effect. A reset does not release
a custom header provider.

If you configure OIDC, use an array of providers. OHIF initializes the first
one and installs its callbacks before mounting the study list or viewer.
An empty list leaves authentication to the host. The sign-in callback
returns to the saved route and replaces the callback history entry. If
there is no valid local destination it returns to the application root.

## Review, edit and save

An opened SEG or RTSTRUCT belongs to a read-only collection. A measurement
SR imports annotations. A PMAP is a scalar layer with its own appearance.
Use `display.collections` for access to findings and `layers` for pixel data.
Giving a pane edit access cannot unlock read-only source records.

```ts
const copy = await commandsManager.runCommand('editCopy', {
  displaySetInstanceUID: segId,
  viewportId,
});

if (copy.status === 'created' || copy.status === 'resumed') {
  const { segmentationService } = servicesManager.services;
  const target = { segmentationId: copy.id, segmentIndex };
  const access = segmentationService.checkAccess('edit', target, viewportId);
  // Use the service's editing commands, which check access again.
}
```

The command prepares a separate labelmap or contour set and targets it in
the editing pane. It can also return `ambiguous`, `aborted` or `rejected`.
To keep a second pane for comparison, explicitly open the original there.
Use `getWorkingCopy(id)` to read provenance and dirty state.

MPR planes projected from one review share that review's identity.
`grid.getReviewViewportIds(viewportId)` returns its visible panes. Choosing
**Edit a copy** targets that review, including its other planes. Opening
the original separately creates an independent read-only review.
Reopening the source ends the linked review. The copy stays available when
the reader visits another study and comes back.

For an SR finding, pass the measurement's `collectionId` with
`view.initialViewReference`. The active review follows the finding to its
referenced series even if another pane already shows that series. Linked
MPR planes keep their own scopes and hidden collections. Planes editing the
copy still draw into it, and a separate review still shows the original.

When matching an image, OHIF prefers the report's own data source. If the
remaining candidates disagree on the image ID or its dimension group, the
finding stays pending. Its `reason` explains the conflict. Adding, updating
or removing a display set can resolve that conflict.

Removing an imported row leaves its working copy with the panes editing
it. The grid stops sharing it with other panes. Reusing a display set ID
for a different DICOM instance cannot resume the earlier edit. Keep the
original report available when saving an SR copy so the writer can
preserve its context.

| Intent | API |
| --- | --- |
| Hide a collection in just one pane | `grid.setCollectionAccess(viewportId, collectionId, 'hide')`. A later share will respect the explicit hide. |
| Show a collection on matching images | `grid.shareCollection({ collectionId, displaySetId, access: 'view' })` |
| Choose where a new annotation goes | `display.drawTo` and `'edit'` access to that collection |
| Choose which mask the brush edits | `display.activeSegmentationId`, with editing enabled and access to its collection |
| Edit an SR | Run `editStructuredReport` with `{ displaySetInstanceUID, viewportId }`. Keep the returned `workingCopyId` and `collectionId`. |
| Save a mask or contour revision | Run `saveSegmentation` with the working `segmentationId` and the selected storage options. It returns the stored display set IDs on success. |
| Save an SR revision | Run `saveStructuredReportCopy` with `{ workingCopyId, dataSource, options }`. The source instance supplies report context and predecessor information. |
| Discard changes | Run `discardCopy` with `{ id, viewportId }`. This removes the copy from the session, including other panes showing it. |

Use the returned storage receipt or display set IDs for navigation. A
concurrent arrival can change `getMostRecentDisplaySet()`. A download or a
failed store leaves the revision unsaved. Changes made during an in-flight
save remain dirty even after that version has been stored. If your extension
implements storage directly, take a version with `beginWorkingCopySave(id)`
before export and call the returned confirmation only for the exact stored
instance.

### Scope and native records

The opening rule and the native `ohifEligible` scope key use the same
metadata eligibility check. A pane can restrict findings by display set or
dimension group, and exclude individual findings. The source must still
satisfy the native spatial checks.

```ts
import { context } from '@cornerstonejs/tools';

const viewport = servicesManager.services.cornerstoneViewportService
  .getCornerstoneViewport(viewportId);
if (viewport) {
  const view = context.forViewport(viewport);
  const rows = view.list('segment');
  const target = { segmentationId, segmentIndex };
  const representation = view.inspect(target);
  const permission = view.check('edit', target);
}
```

Use the **pane** to check an interactive operation. Checking just the global
record can miss read-only scope, hidden findings or a lock. For a mode that
disallows editing, combine `display.editing: false` with the appropriate
`panelSegmentation.disableEditing` or `panelMeasurement.disableEditing`
customization. A hidden button alone cannot enforce access.

### Measurements and segmentations

Cornerstone Tools owns the annotation and segmentation data. OHIF projects
measurement rows on demand and manages the lifetime of unsaved copies.
For a panel, filter by the pane. For export, choose the intended collection
explicitly so hiding one finding in a pane does not drop it from a report.

| Removed | Replacement |
| --- | --- |
| `MeasurementService.addRawMeasurement`, `annotationToMeasurement`, `addMeasurementSchemaKeys` | Import native annotations into a collection. Use `createSource`, `addMapping` and `connectSource` for custom measurement sources. |
| `measurementService.getAnnotation`, `updateColorMeasurement` | `annotation.get(uid)` in Cornerstone Tools for the native record. Use display styling for a view override and the owning source's edit API for a stored change. |
| A second mutable measurement table | `measurementService.getMeasurement(uid)`, `getMeasurements(filter)` or `getViewportMeasurements(viewportId, filter)` |
| `segmentationService.addOrUpdateSegmentation` and stack-to-volume conversions | Use `displaySetService.load` for imports or `createLabelmapForDisplaySet` and `createContourForDisplaySet` for new data. |
| `jumpToSegmentCenter`, `jumpToSegmentNext`, `highlightSegment` | `jumpToSegment(id, index, { viewportId, direction: 1, highlight: { durationMs: 750, opacity: 0.9 } })`. Use `direction: -1` for the previous contour and `highlight: { enabled: false }` to skip the highlight. |
| `getPresentation`, `getRepresentationsForSegmentation`, `clearSegmentationRepresentations` | Read the native view or `getSegmentationRepresentations(viewportId)`. Update the pane's display settings or remove one collection from that pane. |
| Legacy segmentation group statistics | `computeSegmentStatistics` for the selected segment and source. Check that a cached result still matches the image, calibration and segmentation revision. |

Remove hydration commands, `onBeforeSRHydration`,
`measurement.promptHydrateStructuredReport`,
`cornerstone.segmentation.autoHydrateViewportTypes`, and the
`viewportNotification.hydrate*Message` and `discardDirtyMessage` prompts.
A tracking prompt still belongs to the mode's measurement workflow.

See [measurements](../../platform/services/data/MeasurementService.md)
and [segmentations](../../platform/services/data/SegmentationService.md)
for the complete calls and events.

### Review imported data before switching a writing workflow

Test saving and reopening on a copy of representative studies. Include
overlapping segments, sparse labels above 255, padding and multiple revisions
of the same series. The exporter uses binary frames when overlapping segments
cannot be represented by a single label at each voxel.

For RTSTRUCT, the viewer warns about unsupported POINT and OPEN_NONPLANAR
contours. It preserves those contours on export without drawing them as
closed polygons. Editing an ROI's geometry drops its stale volume and date
and changes an automatic origin to semiautomatic. Compare geometry and
image references as well as labels and colors after reopening the revision.

## Tools, playback and quantitative workflows

- Remove the TMTV `getPTVOIRange` callback and omit a fixed PET window
  in hanging protocols. Cornerstone selects an initial window for the
  units of the decoded data, including unscaled PET.
  A metadata edit that changes PET units resets that layer's window.
  Other layers and the pane's framing keep their settings.
- The TMTV rectangle threshold checks edit access in the active pane. For
  `strategy: 'range'`, set `ptUnit` to `'SUV'` or `'native'`. Unscaled PET
  requires explicit native limits. Switching units clears the prior limits.
  The `'roi_stat'` strategy takes a fraction between 0 and 1 of the maximum
  value in the selected rectangles.
- PET scaling applies consistently across an instance's frames. When a
  series cannot supply a valid scale, the viewer clears any previous
  conversion and uses original units. The current SUV calculation supports
  `START` decay correction. It skips `ADMIN` and `NONE` and does not treat
  a different explicit GML normalization as SUVbw. See
  [DICOM PS3.3 C.8.9](https://dicom.nema.org/medical/dicom/current/output/chtml/part03/sect_C.8.9.html)
  and the [QIBA SUV calculation](https://qibawiki.rsna.org/images/8/86/SUV_vendorneutral_pseudocode_20180626_DAC.pdf).

- Use the native group returned by `toolGroupService.getToolGroupForViewport`
  for `getToolConfiguration` and `setToolConfiguration`. Mode-owned groups are
  released on exit. See [Tool Group Service](../../platform/services/data/ToolGroupService.md).
- The `toggleSynchronizer` command takes `{ type: 'imageSlice' | 'voi', syncId?, viewportIds? }`.
  Declare persistent synchronization in `viewportOptions.syncGroups`.
- Specify `displaySetInstanceUID` for windowing and colormap commands on a
  fusion. Width/center presets use `window` and `level`. An absolute preset
  uses `voiRange: { lower: 0, upper: 7 }`. Set `requiresSUV: true` for a
  preset that only applies to SUV-scaled PET.
- Test calibration on a directly displayed image. A plane sampled from a
  volume keeps the spacing of that volume, even when it aligns with an
  acquired image.
- The image handler carries `FrameTime` in milliseconds. Playback uses
  frames per second. See [Cine Service](../../platform/services/ui/cine-service.md).
- Replace `timePointScope` with `dimensionGroupScope`. Use `'all'` for one
  labelmap shared across all groups and `'each'` for a mask per group.
  Dimension group numbers start at **1**. A group change can leave the
  spatial slice unchanged.
- Update 4D CSV readers from `Time Point 0` through `Time Point N-1` to
  `Dimension Group 1` through `Dimension Group N`. A separate
  `Frame Reference Time (ms)` row is present when the data supplies a
  consistent time for each group. Each segment has its own values.
  The chart and export require a shared labelmap on the 4D source grid.
  A dynamic mask or a mismatched grid is reported and omitted.
- Measurement, segmentation, TMTV and 4D reports share `utils.csvCell` and
  `utils.csvRow`. Use a CSV parser to read quoted commas, quotes and newlines.
  An empty cell represents missing or non-finite values. Text that would be
  interpreted as a spreadsheet formula receives a leading apostrophe.

## Upgrade checks

1. Open two derived instances in one series. Confirm each resolves to its
   own collection. Exercise a missing reference, an ambiguous reference,
   cancellation, then retry.
2. Review an original beside a copy. Change layouts, switch orientation and
   remove the collection from one pane. Verify that the other pane's access
   and the stored source are unchanged.
3. Save a revision, reopen the exact instance, then test a failed store and
   an edit during a save. Verify the unsaved-changes warning.
4. Exercise frame playback, fusion, measurement navigation and captures.
   Leave the mode during a load and open another study. Check that playback,
   metadata and old findings do not follow it.
5. Build the plugin against the matching SDK and run it in the deployed
   host. Check each custom viewport's ready event and use
   [Playwright](../../development/playwright-testing.md) to verify rendered
   results as well as service state.
