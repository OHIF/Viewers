---
id: panes-and-findings
sidebar_position: 5
title: Viewports, segmentations and reports
summary: Replace the OHIF 3.14 calls that filled viewports, hydrated imported segmentations and reports, and kept a second list of measurements. Covers open, update, get, close, share, the loadOpened command, saving, unsaved changes, access checks, measurement mappings, segment navigation, segment edits with undo, 4D masks and missing images.
---

# Viewports, segmentations and reports

The viewport grid now owns what every viewport shows, and Cornerstone owns the
annotations and segmentations. Most of the work on this page is replacing a
sequence of calls with one request and handling its answer.

In the examples, `grid` is `servicesManager.services.viewportGridService`.

## Open and change viewports {#open-and-assign-panes}

3.14 had one path for every case, a list of display set IDs with separate option
arrays. 3.15 has four calls.

| Call | What it does |
| --- | --- |
| `await grid.open(viewportId, displaySetId, options)` | Chooses what the viewport shows |
| `grid.update(viewportId, { view, layers, display, syncGroups })` | Changes how the viewport shows it |
| `grid.get(viewportId)` | Returns what the viewport shows now |
| `grid.close(viewportId)` | Closes a SEG, RTSTRUCT or SR that is open and not loaded |

Use `open` to choose a series and `update` when the series stays the same. A
second `open` in a viewport replaces the one that is still running there. An
`update` lets it finish.

### When a user picks something {#when-a-reader-picks-something}

This is a customized thumbnail double click. The old version asked the hanging
protocol which viewports to update and then ran a command. `open` does both.

```diff title="studyBrowser.thumbnailDoubleClickCallback"
 callbacks: [
-  ({ activeViewportId, servicesManager, commandsManager, isHangingProtocolLayout }) =>
+  ({ activeViewportId, servicesManager }) =>
     async displaySetInstanceUID => {
-      const { hangingProtocolService } = servicesManager.services;
-      const updatedViewports = hangingProtocolService.getViewportsRequireUpdate(
-        activeViewportId,
-        displaySetInstanceUID,
-        isHangingProtocolLayout
-      );
-      commandsManager.run('setDisplaySetsForViewports', { viewportsToUpdate: updatedViewports });
+      const { viewportGridService } = servicesManager.services;
+      await viewportGridService.open(activeViewportId, displaySetInstanceUID);
     },
 ],
```

`open` never throws for an ordinary failure, and the viewer already tells the user
what went wrong. Remove your own notification, or the user sees two. Check the
status only when your code has to do something next.

| `status` | Meaning | What the user sees |
| --- | --- | --- |
| `opened` | The viewport has its new content, and a SEG, RTSTRUCT, SR or layer has loaded. The image itself may still be mounting. `viewports` holds the content of each viewport that the call changed. | The content |
| `ambiguous` | The object fits several series, listed in `candidates` | A question in the viewport. Your code can answer it with `grid.chooseSource(viewportId, id)`. |
| `rejected` | The request makes no sense here, with a `reason` and a `code` | A notification with the reason |
| `failed` | Loading failed, with an `error` | The error in the viewport, with a **Retry** button that calls `grid.retry(viewportId)` |
| `aborted` | A newer request replaced this one | Nothing |

The `share` option controls where a SEG, RTSTRUCT or measurement SR shows before
the user loads it.

| `share` | It shows |
| --- | --- |
| `'viewport'`, the default | In the requested viewport, and in the MPR planes that you create from it |
| `'compatible'` | In every viewport whose images match, including viewports that open later |

Two viewports can show the same CT while only one of them shows the SEG. That is
the expected result until the user loads it. Use `'compatible'` to replace a
`hydrateseg` sync group.

### When you know the layout

One call describes one viewport. Here the left viewport shows a SEG on its CT, and
the right viewport shows a coronal PET/CT fusion.

```ts
await grid.open('left', segId, { view: { orientation: 'axial' } });

await grid.open('right', ctId, {
  layers: [{ displaySetId: petId, appearance: { opacity: 0.4 } }],
  view: { orientation: 'coronal' },
});
grid.update('right', {
  display: { scope: { annotation: { ohifEligible: true, dimensionGroup: 'same' } } },
});
```

`open` needs a viewport that is in the grid. Use a hanging protocol or
`grid.setLayout` to make a new set of viewports. In a hanging protocol layout,
`open` also changes the other viewports that show the same display set selector,
such as the three planes of an MPR.

`grid.get(viewportId)` returns the content of a viewport. A custom host receives
the same object as its `content` prop.

- `source` is the series that the viewport draws. `layers` are pixels drawn over
  it, such as a PET or a parametric map.
- `opened` is the SEG, RTSTRUCT or SR that was opened there and is not loaded or
  closed yet. A parametric map is never `opened`.
- `display` says which segmentations and measurements show there, and which of
  them can be edited there.
- `view` holds starting positions, such as `orientation`, `initialImageIdIndex` and
  `initialViewReference`. Later navigation belongs to the live viewport.

### Change how a viewport shows it

`update` changes only the fields that you name, and never the series.

```ts
grid.update(viewportId, { view: { orientation: 'sagittal' } });
```

- `view` and `display` merge by key. Set a key to `undefined` to clear it. Deleting
  the key from the object that `get` returned clears nothing.
- `layers` and `syncGroups` replace the whole list. To add a layer, start from
  `grid.get(viewportId)?.layers ?? []`.
- `display.collections` is one key, so it replaces the whole map. Use
  `grid.setCollectionAccess` to show or hide one segmentation or report.
- An empty viewport takes only `syncGroups`.

To change the number of viewports, call `grid.resizeLayout({ numRows, numCols })`.
It keeps the viewports that still fit and puts the next series into the new ones.
Pass `createViewport` to fill them yourself. It replaces
`useViewportsByPositionStore` and `getMissingViewport`.

### Read what a viewport shows {#read-what-a-pane-shows}

A request and the picture on the screen can differ for a moment, and a failed
request leaves the earlier image in place. Pick the call by the question.

| Question | Call |
| --- | --- |
| What was the viewport asked to show? | `grid.get(viewportId)` |
| What is on the screen now? | `cornerstoneViewportService.getViewportDisplaySets(viewportId)`, with the source first |
| Did the last request arrive? | `cornerstoneViewportService.getRenderState(viewportId)`, which has `requested` and `committed` |
| Is something loading, or did it fail? | `grid.getLoadState(viewportId)` |
| Did all images arrive? | `getRenderState(viewportId)?.missingImages`, see [Missing images](#missing-images) |
| Which slice and orientation? | `getViewReference()` of the live viewport, from `cornerstoneViewportService.getCornerstoneViewport(viewportId)` |

Two events follow the same split. The grid sends `LOAD_STATE_CHANGED`, and
`cornerstoneViewportService` sends `RENDER_STATE_CHANGED`.

A control that changes a window, a colormap or an opacity has to target a display
set that is on the screen. On a fusion, name the layer, or the command changes the
CT.

```ts
commandsManager.runCommand('setViewportWindowLevel', {
  viewportId,
  displaySetInstanceUID: petId,
  windowWidth: 5,
  windowCenter: 2.5,
});
```

Use `grid.captureLayout()` to save a layout within the mode. Pass that snapshot
to `grid.restoreLayout(snapshot)` to bring back the layout, including viewports
that a resize hid. Cornerstone viewport objects belong to the current session and
cannot be used to restore a layout in a new session.

React components can use `useViewportDisplaySets`, `useViewportSegmentations` and
`useViewportHover` from `@ohif/extension-cornerstone`.

### Missing images

A viewport mounts before all of its images are in. When some of them fail, its status is
still `rendered`, and `missingImages` is `'some'` or `'all'`. The viewer shows a **Retry**
button for it. Your own host can do the same.

```ts
if (cornerstoneViewportService.getRenderState(viewportId)?.missingImages) {
  cornerstoneViewportService.retryImages(viewportId);
}
```

| Problem | Call |
| --- | --- |
| Images of a volume did not load | `retryImages(viewportId)`. It asks for the missing images only, and nothing mounts again. Every viewport with the same volume gets them. |
| The mount failed, or a video stopped at a frame | `retryMount(viewportId)` |
| The data changed, such as the SUV factors of a PET | `displaySetService.notifyDisplaySetUpdated(id, 'reload')` |

Opening the same series again in a viewport that already shows it asks for nothing. A new
mount, for example in another viewport, can ask for the missing images. A load that was
cancelled has no `missingImages`. Neither has an image that a 4D series never had, because no
retry can bring it.

An image that is not there reads as zeros. Before your code reads the voxels of a volume, ask
whether all of them are in. `volume.loadStatus?.loaded` is not enough, because it stays `true` when
an image leaves the cache later.

```ts
import { utils } from '@ohif/extension-cornerstone';

// Leave the group out for a 3D volume.
const isReady =
  utils.getVolumeLoadState(volume, dimensionGroupNumber) === 'complete' &&
  !utils.lacksSlices(volume, dimensionGroupNumber);
```

`lacksSlices` finds a position for which a 4D group never had an image. Ask again when
`IMAGE_VOLUME_LOADING_COMPLETED` fires. It fires at the end of every load, also when images failed, and
again after a retry.

## Open, load and save {#edit-and-save-an-import}

A SEG, an RTSTRUCT and a measurement SR open read-only. While one is open, nothing
in that viewport can be edited. The user then has two buttons.

- **Close** calls `grid.close(viewportId)`. The viewport shows what it showed
  before, at the slice where the user left it.
- **Load** runs the `loadOpened` command. It unlocks the same object and keeps its
  ID. The object then shows in every viewport with matching images, and it behaves
  like a segmentation or measurement that was made in the viewer.

The stored DICOM instance never changes. Replace each hydration call with the step
it was meant to perform.

```diff
-await commandsManager.runCommand('hydrateSecondaryDisplaySet', { displaySet, viewportId });
+// When the user opens it
+await grid.open(viewportId, displaySet.displaySetInstanceUID);
+// When the user chooses Load
+await commandsManager.runCommand('loadOpened', { viewportId });
```

Do not run `loadOpened` just because 3.14 hydrated on its own. That is one of the
[questions for the owner](./index.md#5-stop-and-ask).

| `loadOpened` resolves with | Meaning |
| --- | --- |
| `{ status: 'loaded', editable: true }` | The user can edit it |
| `{ status: 'loaded', editable: false }` | It stays in the session and stays locked. The mode turns editing off, the viewport is read-only, or the tools cannot edit anything in the report. |
| `{ status: 'rejected', reason }` | Nothing changed. The command has shown the reason to the user. |
| `{ status: 'aborted' }` | The viewport no longer showed it |

The Basic Viewer turns segmentation editing off, so a loaded SEG stays locked
there. Segmentation mode allows editing.

`grid.get(viewportId)?.opened` tells you whether something is open. It is empty
after **Load** and after **Close**. It is also empty when the user opens a row that
is loaded already. Check it before your own code runs `loadOpened`, because the
command warns the user when there is nothing to load.

An SR first loaded in a view-only viewport has no badge. In an editable viewport
showing that report, the report's overlay menu offers **Load**. It calls
`loadOpened` with `{ viewportId, displaySetInstanceUID }`. The first viewport keeps
its lock.

### Open a row again

The row of a loaded object shows the loaded one, with its edits. OHIF does not read
the file again. A new version in the same format opens the same way. A conversion
opens separately so the user can inspect the converted data.

To get the stored version back, delete the loaded object and open the row again.
Run `deleteSegmentation` with `{ segmentationId }`, or `deleteStructuredReport`
with `{ displaySetInstanceUID }`. Both ask first when there are unsaved changes,
and both resolve with `false` when nothing was deleted.

### Check the scope and MPR

For a measurement SR, the grid checks the frame of each referenced image
series when it shares the report. The report itself can lack a frame UID.
The default annotation scope uses `ohifEligible: 'shared'` with
`dimensionGroup: 'same'`. Local drawings stay on their source. A loaded
measurement can appear on the corresponding slice of another reconstructable
series. Use `ohifEligible: true` to include local drawings across series too.
Loading a report sends new drawings to it only in the viewport that loaded it and
in the MPR planes that had it open with that viewport.

Test both orders when the layout is MPR. A SEG that opens in an existing MPR
layout shows in the selected plane alone. A SEG that was open before the switch to
MPR shows in all the planes, and **Close** closes it in all of them. Another
viewport that opened the same SEG on its own keeps it.

### A segmentation or an RTSTRUCT

A loaded SEG or RTSTRUCT has the ID of its display set. The ID stays the same after
edits and saves. Test this in Segmentation mode and not in the Basic Viewer.

```ts
await grid.open(viewportId, segId);
const result = await commandsManager.runCommand('loadOpened', { viewportId });

if (result.status === 'loaded' && result.editable) {
  segmentationService.setSegmentLabel(segId, 1, 'Liver', viewportId);

  // Resolves with the display set IDs of the stored objects, when there are any.
  const storedIds = await commandsManager.runCommand('saveSegmentation', {
    segmentationId: segId,
  });
}
```

Add `modality: 'RTSTRUCT'` to `saveSegmentation` to store contours. Every save makes
a new DICOM instance that names the one before it.

### A measurement report

`editStructuredReport` opens a report if needed and loads it for editing. It throws
when the report or the viewport cannot be edited. Keep the `collectionId` that it
returns. It names the loaded report, also when the row that you passed is a later
version of it.

```ts
const { collectionId } = await commandsManager.runCommand('editStructuredReport', {
  displaySetInstanceUID: reportId,
  viewportId,
});

const { receipt, displaySetInstanceUID } = await commandsManager.runCommand(
  'saveStructuredReport',
  {
    displaySetInstanceUID: collectionId,
    dataSource: 'dicomweb',
    options: { SeriesDescription: 'Follow-up measurements' },
  }
);

if (receipt.kind === 'stored') {
  console.log('New row in the study browser', displaySetInstanceUID);
}
```

`saveStructuredReport` writes the whole report, including measurements that are
hidden. Pass `measurementData` to store other measurements in the same report. The
new instance joins the series of the version before it. Pass
`options: { predecessorImageId: null }` to start a new series.

In a tracking panel, keep drawings from the default collection separate from
the report. Use the rows of the selected group for CSV export, including
hidden rows. A study UID alone also matches the stored originals.

The plain measurement panel in Segmentation mode includes the selected drawings
with a single loaded report. With several loaded reports, save one report at a
time, including drawings that share its predecessor. The **Other measurements**
option saves the remaining drawings separately. **Delete** also asks which set
to remove when there is more than one.
Use `deleteStructuredReport` to remove a whole report. Clearing its measurements
alone leaves an empty report with unsaved changes.

### Find out what is unsaved

The viewer asks before the user leaves with unsaved changes. This covers every
segmentation, also one that was drawn from scratch, and loaded reports and tracked
measurements. A new segmentation with nothing in it does not count.

| Question | Call |
| --- | --- |
| Is anything unsaved? | `servicesManager.hasUnsavedChanges()` |
| Does this segmentation have unsaved changes, and where was it last stored? | `segmentationService.getSaveState(segmentationId)`, which returns `{ dirty, saved }` |
| When does that change? | `SAVE_STATE_CHANGED` of `segmentationService`, with `{ segmentationId, saveState }` |
| Does this measurement have unsaved changes? | `measurement.isDirty` |

### Rules for your own storage code

- Navigate with the returned receipt or display set IDs. Another instance can
  arrive during the save, so `getMostRecentDisplaySet()` can give you the wrong
  one.
- A download, a cancelled dialog and a failed store all leave the changes unsaved.
- Changes made while a save is running stay unsaved after it finishes.
- Removing the row from the study keeps edits that are not saved. Delete the loaded
  object to discard them.

If your extension stores the segmentation itself, call `beginSave` before you make
the file and `confirm` after the server has accepted it.

```ts
const save = segmentationService.beginSave(segmentationId);
const stored = await exportAndStore(segmentationId);

save.confirm({
  StudyInstanceUID: stored.StudyInstanceUID,
  SeriesInstanceUID: stored.SeriesInstanceUID,
  SOPInstanceUID: stored.SOPInstanceUID,
  dataSourceName: stored.dataSourceName,
  imageId: stored.imageId,
});
```

`exportAndStore` stands for your own code. It has to throw when the server did not
accept the instance. With `dataSourceName`, the new row opens the segmentation that
is already loaded. With `imageId`, the image ID of the stored instance, the next
save names that instance as the one before it.

`confirm` writes that `imageId` into the segmentation. A [slow edit](#edits-that-take-a-while) that is
still running on the same segmentation is then refused with `changedWhileRunning`, so run it again. A
store that fails changes nothing.

## Ask the viewport before an edit {#ask-the-pane-before-an-edit}

One segmentation can be editable in one viewport and read-only in the next. Code
that checked a global lock now has to name the viewport.

```ts
const target = { segmentationId, segmentIndex };
const access = segmentationService.checkAccess('edit', target, viewportId);
const isDisabled = !access.allowed;
```

A refusal also carries a `reason`. The commands and the service methods make the
same check, so you need it mainly to disable a button. Code that calls Cornerstone
directly can ask for the same answer.

```ts
import { context } from '@cornerstonejs/tools';

const viewport = cornerstoneViewportService.getCornerstoneViewport(viewportId);
if (viewport) {
  const view = context.forViewport(viewport);
  const segments = view.list('segment');
  const drawn = view.inspect({ segmentationId, segmentIndex });
  const decision = view.check('edit', { segmentationId, segmentIndex });
}
```

A saved segmentation or report is a **collection**, and its `collectionId` is
normally the display set ID.

| Intent | Call |
| --- | --- |
| Hide a segmentation or report in one viewport | `grid.setCollectionAccess(viewportId, collectionId, 'hide')` |
| Show it again under the normal rules | `grid.setCollectionAccess(viewportId, collectionId, undefined)` |
| Show it wherever the images match | Load it, or open it with `share: 'compatible'` |
| Choose what the brush paints | `segmentationService.setActiveSegmentation(viewportId, segmentationId)`. The grid remembers it after a layout change and when only the layers change. Another source clears it, even if the segmentation still shows and can be edited, so call it again. A protocol can name one with `activeSegmentationId` in `viewportOptions.display`. |
| Send new annotations to a collection | `display.drawTo`, with `'edit'` access to that collection |
| Make a viewport read-only | `display.editing: false` |

Set `editing: false` in the `viewportOptions.display` of the layout if it has to
last. That restriction survives a change of series, **Load** and **Close**,
including when a protocol reuses an existing viewport ID. The same value set
with `grid.update` lasts until another series opens in the viewport.

Use `grid.isLocked(viewportId)` to find out whether a viewport is read-only.
`display.editing` is also `false` for a short time in an ordinary viewport, while
something is open there.

For a mode where nobody may edit, set `editing: false` on its viewports and set
`panelSegmentation.disableEditing` or `panelMeasurement.disableEditing`. A hidden
button alone does not stop a command.

A viewport can also narrow what it shows with `display.scope`, by display set, by
dimension group or by excluding single items. The
[grid reference](../../../platform/services/ui/viewport-grid-service.md#eligibility-and-scope)
describes the rules.

## Read measurements from their source

`MeasurementService` keeps no list of its own. It reads the Cornerstone
annotation each time you ask, so replace a stored measurement object with its ID.

Use `measurement.isDirty` to check an individual drawing. Remove any
`SET_DIRTY` events sent to the tracking machine. Custom new-study and
new-series prompts can read `ctx.isDirty` when deciding whether to offer
a save. It reflects the tracked drawings at that moment, including drawings
restored by undo. A source that supports undo should restore the same
annotation object. A fresh import with the same UID starts clean.

`getIsMeasurementDeletedIndividually` and its setter are gone. Use
`servicesManager.hasUnsavedChanges()`, which also counts a measurement that was
deleted from a loaded report.

| Need | Call |
| --- | --- |
| Every measurement, hidden ones included | `measurementService.getMeasurements(filter)` |
| What one viewport lists | `measurementService.getViewportMeasurements(viewportId, filter)` |
| Change a label or a finding | `measurementService.update(uid, { label })`, which returns `false` when refused |
| The native record | `annotation.get(uid)` of `@cornerstonejs/tools` |

Read the measurements again when you export. An object that you kept has the values of the moment
when you read it. This matters for the largest bidirectional of a segment. Every change to the voxels of
the segment makes the line outdated at once, on any mask. If all groups share the shape, this affects
the lines of that segment in every group. If each group has its own shape and the edited group is known,
it affects only that group. Switching groups alone leaves each measurement's status unchanged. An edit
of several segments names none of them: the lines of all segments are outdated until the statistics show
which ones changed.

While the line is outdated its `results` are empty, `displayText` says so and `getReport()` throws. Its
`uid`, label and reference stay, so a jump works. The line is
current again when a new measurement finds the same axes, or when it has taken new axes and a viewport
has drawn them. A locked or hidden line cannot take new axes, and a lock on the line does not protect the
segment. On a mask of a 3D series, one update also moves the outdated lines on other series that a
viewport shows. When Cornerstone finds no two axes at right angles, `runSegmentBidirectional` tells the
user and removes the outdated line as one step of Undo.

When `toolGroupService` adds `SegmentBidirectional`, OHIF keeps the mode's `getTextLines` formatter and
appends **Segment changed** to the text of an outdated line. The numbers in that text describe the line as
drawn. If the formatter returns no text, OHIF adds no warning. Plugins that register the tool directly with
Cornerstone or replace the formatter later can omit this warning. Use the current measurement to decide
whether to export.

If your code adds `SegmentBidirectional` annotations itself, set `metadata.displaySetId` on each line of
a 4D mask that all groups share. Without that ID, an outdated line cannot safely move to its new slice. It
can stay outdated and block the export of that line.

For an export, choose the collection yourself. A measurement that is hidden in one
viewport should not disappear from a report. The `storeMeasurements` command takes a
`collectionId` and writes all of it.

### Add measurements from your server

`addRawMeasurement` is gone. Add native annotations to Cornerstone as read-only
records. They show in every viewport that draws the series they were made on.

```ts
import { annotation } from '@cornerstonejs/tools';

annotation.state.addAnnotations(records, { readOnly: true });
```

Give them a collection of their own if a viewport should show or hide them as a
group. Name each viewport that shows the collection.

```ts
import { annotation } from '@cornerstonejs/tools';

const collectionId = `server:${displaySetId}`;
annotation.state.addAnnotations(records, { collectionId, readOnly: true });
grid.setCollectionAccess(viewportId, collectionId, 'view');
```

### Map a custom tool

A mapping turns an annotation into a row of the panel and of the report. The
helper finds the series, the frame and the current results, so only the text is
left to you. The `Length` mapping of OHIF went from about 200 lines to this.

```ts title="extensions/cornerstone/src/utils/measurementServiceMappings/Length.ts"
const Length = createMeasurementMapping({
  reportType: 'Cornerstone:Length',
  primary: ({ results }) => {
    const [result] = results;
    return isNumber(result?.length)
      ? [`${round(result.length)} ${getDisplayUnit(result.unit)}`]
      : [];
  },
  report: ({ results }) => {
    const [result] = results;
    return result
      ? { columns: ['Length', 'Unit'], values: [result.length, result.unit] }
      : { columns: [], values: [] };
  },
});
```

Import `createMeasurementMapping` from `@ohif/extension-cornerstone`, and `roiSpec`
for a region with intensity statistics. Then register the mapping on the
Cornerstone source. `addMapping` lost two of its five arguments, the matching
criteria and the function that made an annotation. The old call throws. In the
example, `mapping` is the result of `createMeasurementMapping`.

```diff
+import type { Types } from '@cornerstonejs/tools';
+
-measurementService.addMapping(source, 'MyTool', matchingCriteria, toAnnotation, toMeasurement);
+measurementService.addMapping(source, 'MyTool', ({ annotation }) =>
+  mapping.toMeasurement({ annotation: annotation as Types.Annotation }, displaySetService)
+);
```

The function receives `{ annotation }` and runs on every read, so it must not
change anything. The
[measurement reference](../../../platform/services/data/MeasurementService.md#source--mappers)
shows how to get the source.

If your measurements live in a store other than Cornerstone, make a source with
`createSource`, add the mappings, and connect the store with
`connectSource(source, provider)`.

### Findings that stay pending

An SR finding appears only when OHIF can tell which image it belongs to. When the
candidates disagree, the finding stays pending and carries a `reason`. It is
checked again when display sets arrive or leave. Do not place it yourself on the
first match.

## Create and navigate segmentations

A new segmentation shows in every matching viewport by itself. Call
`segmentationService.setActiveSegmentation(viewportId, segmentationId)` to say which
viewport edits it.

| Before | After |
| --- | --- |
| `addOrUpdateSegmentation` for a new mask | `createLabelmapForDisplaySet(displaySet, options)` |
| The same for a contour set | `createContourForDisplaySet(displaySet, options)` |
| `timePointScope` | `dimensionGroupScope`, `'all'` for one mask over the whole series or `'each'` for one per group |
| `jumpToSegmentCenter`, `jumpToSegmentNext`, `highlightSegment` | `jumpToSegment` |
| `getSegmentationGroupStats` | `computeSegmentStatistics(segmentationId, segmentIndex, viewportId)` |

```ts
segmentationService.jumpToSegment(segmentationId, segmentIndex, {
  viewportId,
  direction: 1,
  highlight: { durationMs: 750, opacity: 0.9 },
});
```

Pass `direction: -1` for the previous contour, and `highlight: { enabled: false }`
to move without the highlight. Dimension group numbers start at 1.

Statistics belong to the image, the calibration and the state of the mask at the
time of the calculation. Compute them again after an edit instead of keeping the
old numbers. The result can be `undefined`, and so can each value in it, such as the
SUV peak. Print the unit that comes with a value.

## Edit segments from your code

A stroke of the user and an edit of your code follow the same rules. Pass the live
segment and the viewport to `modifySegment`.

```ts
import { segmentation } from '@cornerstonejs/tools';

const viewport = cornerstoneViewportService.getCornerstoneViewport(viewportId);
const segment = segmentation.get(segmentationId)?.segment(segmentIndex);

if (viewport && segment) {
  // `data` has a value for each voxel of `volume`, 1 inside and 0 outside.
  await segmentation.modifySegment(segment, 'add', { grid: volume, data }, { viewport });
}
```

- `'add'` and `'remove'` change the marked voxels. `'set'` replaces the whole shape.
  `modifySegments` changes several segments of one segmentation in one undo step.
- `false` means that nothing was stored, because nothing changed or because the edit was
  cancelled or refused. **Add no message for a refusal.** OHIF shows one for each `CHANGE_REFUSED`
  event that the user can act on. The promise rejects for wrong input, such as another grid.
- **Remove `recordHistory` from segment and contour calls.** They are always one undo step.
  Locking a segment is one too. Annotation calls still need `recordHistory: true` for an
  action of the user, and none for an import.
- `segmentation.overwriteMode` of the
  [site configuration](../../../configuration/configurationFiles.md#rendering-and-editing) decides
  which other segments can lose voxels. Pass `overwriteMode` to change it for one call. A locked
  segment keeps its voxels in every mode.
- **Keep no mask image ID and no label.** An edit can move a segment to another layer, and its
  label can differ from its number. Read both after the edit.

```ts
const { segmentBindings } =
  segmentationService.getSegmentation(segmentationId)?.representationData.Labelmap ?? {};
const { labelmapId, labelValue } = segmentBindings?.[segmentIndex] ?? {};
```

Refresh your own undo buttons on one event. It covers every step, also names and locks.

```ts
import { eventTarget, utilities as csUtils } from '@cornerstonejs/core';
import { Enums } from '@cornerstonejs/tools';

const { DefaultHistoryMemo } = csUtils.HistoryMemo;
eventTarget.addEventListener(Enums.Events.UNDO_STATE_CHANGED, () => {
  setButtons({ undo: DefaultHistoryMemo.canUndo, redo: DefaultHistoryMemo.canRedo });
});
```

### Edits that take a while

The user can paint, undo or scroll while a model runs. Give `modifySegment` a function, and it
drops a result that no longer fits. The user then sees that something changed in the meantime.

```ts
await segmentation.modifySegment(
  segment,
  'set',
  ({ mask, dimensions, signal }) => runModel(mask, dimensions, signal),
  { viewport, preview: true }
);
```

`signal` aborts when the user presses Esc. In `6.0.0-beta.31` it does not when a fusion draws the 4D
series over another one and the mask has a shape for each group. The result is then stored, and Undo
takes it back. With `preview: true` the result waits for Enter or
Esc, or for `segmentation.getPreview(viewport)?.accept()`. An open preview is not in the
stored mask, so a save, an export and the statistics leave it out.

If you listen to the model events of `@cornerstonejs/ai`, do not report a failure on the first
`MODEL_COMPONENT_LOADED` with an error status, because a second download can still work.
`MODEL_LOADING_COMPLETED` means that the model is ready to start. No event reports a prediction
that fails, so test your model on the devices that your users have.

When you draw the result yourself, check that nothing changed. When nobody asked for the edit,
such as an update after a stroke, ask before you try, so that no message appears.

```ts
import { context, utilities } from '@cornerstonejs/tools';

const target = { segmentationId, segmentIndex };
if (context.forViewport(viewport).check('edit', target).allowed) {
  const isUnchanged = utilities.captureRevision(target, viewport);
  const result = await compute();
  if (isUnchanged()) {
    draw(result);
  }
}
```

### Masks on a 4D series

First find out which kind of mask it is. `dimensionGroupScope` decided that when it was made.

| Mask | Pass to a slow edit | What happens when the user moves on |
| --- | --- | --- |
| `'each'`, a mask for every group | `{ viewport, dimensionGroupNumber }` with the group at the start | The result goes to the group where the work started |
| `'all'`, one mask for every group | Neither. Ask `check('paint', target)` in the viewport first. | The result goes to the shared mask. Cornerstone refuses a group number for it. |
| Not known, because headers are missing | `{ viewport }` | A late result is refused |

For a shared mask, only the start asks the viewport. If the user hides the mask or closes the
viewport meanwhile, the result is still stored, as one undo step. A lock, another edit or a
deletion still refuses it.

Without a viewport, choose the overwrite mode yourself. If the site uses `'visible'`, the edit
rejects, because nothing says which segments are visible. The modes are not interchangeable. `'none'`
lets segments overlap, and `'all'` takes voxels from other segments, also from hidden ones and those
in an open preview.

The `interpolateLabelmap` command does all of this for you. It replaces `'visible'` with `'none'` for a
shared mask. That is safe there, because an interpolation fills only voxels that no other segment holds.
An open preview holds none yet, so accept or reject it first.

In a PET/CT fusion, `getViewReference()` describes the CT, which has no group. Ask for the
group of the PET volume.

```ts
import { cache, utilities } from '@cornerstonejs/core';

const volume = petDisplaySet.volumeId && cache.getVolume(petDisplaySet.volumeId);
const group = volume && utilities.getViewportDimensionGroup(viewport, volume);
```

A new `'all'` mask takes its images from one group. `createLabelmapForViewport` takes the group
on the screen. `createLabelmapForDisplaySet` takes the middle one unless you pass
`dimensionGroupNumber`.

## Update PET and 4D settings

Values carry a unit now, and OHIF refuses a setting that does not fit the data. The
[guide for humans](../for-humans/4-pet-4d-and-playback.md) explains which numbers
change and why.

Start with the PET window presets. In 3.14 a range from zero was written as
`window: '0'`. A window without a width does nothing in 3.15, and no message says so.

```diff title="cornerstone.windowLevelPresets"
 PT: [
   { id: 'pt-default', description: 'Default', window: '5', level: '2.5' },
-  { id: 'pt-suv-7', description: 'SUV', window: '0', level: '7' },
+  { id: 'pt-suv-7', description: 'SUV', requiresSUV: true, voiRange: { lower: 0, upper: 7 } },
 ],
```

`requiresSUV` keeps the preset away from a series that has no valid SUV scale.

| Code that | Needs |
| --- | --- |
| Runs `thresholdSegmentationByRectangleROITool` with `strategy: 'range'` | `ptUnit: 'SUV'` or `'native'`. It defaults to `'SUV'`, so a PET without a scale has to say `'native'`. |
| Runs it with `strategy: 'roi_stat'` | A `weight` from 0 to 1 |
| Runs it with either strategy | Complete PET and CT images on one SUV scale. Otherwise the command tells the user what is missing and leaves the mask alone. |
| Reads `Time Point 0` from an export | `Dimension Group 1`. The numbers start at 1 everywhere. |
| Builds a CSV file | `utils.csvRow(cells)` of `@ohif/core`, which quotes and escapes every cell. `utils.csvCell` does one. |
| Turns `FrameTime` into a playback speed | A conversion. `FrameTime` is in milliseconds, and `cineService` takes frames per second. |

## Checkpoint

Work on a copy of a study that has a SEG, an RTSTRUCT and a measurement SR.

- Each one opens read-only in the viewport you chose. A second viewport with the
  same CT stays clean unless you asked for `'compatible'`.
- **Close** brings the earlier series back, at the same slice.
- **Load** shows the object in every viewport with matching images. It can be edited
  only where the mode allows it.
- Opening the row of a loaded object shows it with its edits.
- An edit, a save and a reopen of the stored instance in a new session give the same
  geometry, labels and colors.
- A failed save leaves the changes unsaved, and leaving the viewer asks before they
  are lost. It also asks for a segmentation that was drawn from scratch.
- A user who opens something that cannot be shown sees one message and not two.
- A stroke on a locked and on a hidden segment shows one message each. **Undo** and **Redo**
  go through strokes, measurements and names in the order in which they were made.
- On a PET with an SUV scale every preset changes the picture. The SUV presets leave a
  PET without a scale alone.
- The inventory search for hydration and measurement names returns only `addMapping`
  calls with three arguments.
