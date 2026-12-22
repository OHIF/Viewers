---
id: panes-and-findings
sidebar_position: 5
title: Panes and findings
summary: Replace the OHIF 3.14 calls that filled viewports, hydrated imported segmentations and reports, and copied measurements into a service. Covers open, setAssignments, share, working copies, saving, access checks, measurement mappings and segment navigation.
---

# Panes and findings

The viewport grid now owns what every pane shows, and Cornerstone owns the
annotations and segmentations. Most of the work on this page is replacing a
sequence of calls with one request and handling its answer.

In the examples, `grid` is `servicesManager.services.viewportGridService`.

## Open and assign panes

3.14 had one path for every case, a list of display set IDs with separate option
arrays. Decide which of two cases you have.

- A reader picked something. Use `open`, which finds the right images and reports
  problems.
- Your code knows the whole layout. Use `setAssignments`.

### When a reader picks something

This is a customized thumbnail double click. The old version asked the hanging
protocol which viewports to update and then ran a command.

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
+      const { viewportGridService, uiNotificationService } = servicesManager.services;
+      const result = await viewportGridService.open(activeViewportId, displaySetInstanceUID, {
+        share: 'pane',
+      });
+      if (result.status === 'rejected') {
+        uiNotificationService.show({ title: 'Open', message: result.reason, type: 'error' });
+      }
     },
 ],
```

`open` never throws for an ordinary failure, so check the status.

| `status` | Meaning | What to do |
| --- | --- | --- |
| `opened` | The pane has its new assignment, and a collection or layer has loaded. The image itself may still be mounting. | Continue |
| `ambiguous` | The object fits several series, listed in `candidates` | The pane already offers the choice. From code, call `grid.chooseSource(viewportId, id)`. |
| `rejected` | The request makes no sense here, with a `reason` and a `code` | Show the `reason` |
| `failed` | Loading failed, with an `error` | Offer `grid.retry(viewportId)` |
| `aborted` | A newer request replaced this one | Nothing |

The `share` option controls where a SEG, RTSTRUCT or measurement SR appears.
An ordinary open defaults to `'pane'`.

| `share` | The findings show |
| --- | --- |
| `'pane'` | In the requested pane, and in the MPR planes that you create from it |
| `'compatible'` | In every pane whose images match, including panes that open later |

Two panes can show the same CT while only one of them shows the SEG. That is the
expected result of `'pane'`. Use `'compatible'` to replace a `hydrateseg` sync
group.

### When you know the layout

One assignment describes one pane. Here the left pane reviews a SEG on its CT, and
the right pane shows a coronal PET/CT fusion.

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

- `source` is the image. `layers` are pixels drawn over it, such as a PET or a
  parametric map.
- `opened` names the object that the reader opened, when the pane draws other
  images for it.
- `display` holds the findings and what the pane may do with them.
- `view` holds starting positions, such as `orientation`, `initialImageIdIndex` and
  `initialViewReference`. Later navigation belongs to the live viewport.

To change only the findings of a pane, use
`grid.setDisplays([{ viewportId, display }])`. To change the number of panes, use
`grid.resizeLayout({ numRows, numCols, createViewport: hangingProtocolService.createViewportMatcher() })`.
It replaces `useViewportsByPositionStore` and `getMissingViewport`.

### Read what a pane shows

A request and the picture on the screen can differ for a moment, and a failed
request leaves the earlier image in place. Pick the call by the question.

| Question | Call |
| --- | --- |
| What was the pane asked to show? | `grid.getAssignment(viewportId)` |
| What is on the screen now? | `cornerstoneViewportService.getViewportDisplaySets(viewportId)`, with the source first |
| Did the last request arrive? | `cornerstoneViewportService.getViewportState(viewportId)`, which has `requested` and `committed` |
| Is something loading, or did it fail? | `grid.getPaneLoadState(viewportId)` |
| Which slice and orientation? | `getViewReference()` of the live viewport, from `cornerstoneViewportService.getCornerstoneViewport(viewportId)` |

A control that changes a window, a colormap or an opacity has to target a
committed display set. On a fusion, name the layer, or the command changes the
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
to `grid.restoreLayout(snapshot)` to bring back the layout, including panes
temporarily hidden by a resize. Cornerstone viewport objects belong to the
current session and cannot be used to restore a layout in a new session.

React components can use `useViewportDisplaySets`, `useViewportSegmentations` and
`useViewportHover` from `@ohif/extension-cornerstone`.

## Edit and save an import

An import opens for review. The stored object stays unchanged. The reader
then has two buttons.

- **Close** ends the review. The pane shows what it showed before, at the slice where
  the reader left it.
- **Load** ends the review and keeps the findings in the session. They then show in
  every pane with matching images. The Basic Viewer turns segmentation
  editing off, so a loaded SEG stays locked there. Segmentation mode allows
  editing.

For a measurement SR, the grid checks the frame of each referenced image
series when sharing a collection. The report itself can lack a frame UID.
The default annotation scope uses `ohifEligible: 'shared'` with
`dimensionGroup: 'same'`. Local drawings stay on their source. A loaded
measurement can appear on the corresponding slice of another reconstructable
series. Use `ohifEligible: true` to include local drawings across series too.
Seeing a report in a second pane leaves that pane's `drawTo` unchanged.

Test both orders when the layout is MPR. Opening a SEG in an existing MPR
layout starts a review in the selected plane. Switching an existing review
to MPR gives the new planes the same review. Closing it ends all its
projections without closing a review that another pane opened independently.

Use `grid.getReview(viewportId)` to get the display set ID under review.
`grid.closeReview(viewportId)` closes it. To keep the findings read-only,
call `grid.keepReview(viewportId)`. To perform the viewer's **Load** action,
run `loadFindings`. It handles SEG, RTSTRUCT and measurement SR and respects
the mode's editing settings. A pane that was already view-only also stays
view-only. Use `grid.isLocked(viewportId)` to detect that restriction.
Checking `display.editing === false` alone also matches a temporary review.
For a persistent restriction, set `viewportOptions.display.editing` to
`false` in the layout. The restriction survives a series change, **Load**
and **Close**, including when a protocol reuses an existing viewport ID.
Writing the current assignment's temporary value back with `setDisplays`
does not set a layout restriction.

```ts
const result = await commandsManager.runCommand('loadFindings', { viewportId });
if (result.status === 'loaded') {
  // Use result.editable to decide whether to offer editing tools.
}
```

If the command returns `rejected`, the reader can still close the review or
try again. An `aborted` result means the request did not finish.

Replace each hydration call with the step it was meant to perform.

```diff
-await commandsManager.runCommand('hydrateSecondaryDisplaySet', { displaySet, viewportId });
+// To look at it
+await grid.open(viewportId, displaySet.displaySetInstanceUID, { share: 'pane' });
+// When the reader chooses Load
+await commandsManager.runCommand('loadFindings', { viewportId });
```

Do not call the edit command just because 3.14 hydrated on its own. That is one of
the [questions for the owner](./index.md#5-stop-and-ask).

### A segmentation or an RTSTRUCT

`editCopy` opens the original if the pane does not show it yet. It returns a new
working copy, or the one the reader had already started. In a mode that turns
segmentation editing off it returns `rejected`, so test this in the Segmentation mode
and not in the Basic Viewer.

```ts
const copy = await commandsManager.runCommand('editCopy', {
  displaySetInstanceUID: segId,
  viewportId,
});

if (copy.status !== 'created' && copy.status !== 'resumed') {
  // 'ambiguous', 'aborted', or 'rejected' with a reason
  return;
}

// Resolves with the display set IDs of the stored objects, when there are any.
const storedIds = await commandsManager.runCommand('saveSegmentation', {
  segmentationId: copy.id,
});
```

### A measurement report

The report commands return IDs that you need for the save, so keep them. They
throw when the report cannot be edited.

```ts
const { workingCopyId, collectionId } = await commandsManager.runCommand('editStructuredReport', {
  displaySetInstanceUID: reportId,
  viewportId,
});

const { receipt, displaySetInstanceUID } = await commandsManager.runCommand(
  'saveStructuredReportCopy',
  {
    workingCopyId,
    dataSource: 'dicomweb',
    options: { SeriesDescription: 'Follow-up measurements' },
  }
);

if (receipt.kind === 'stored') {
  await grid.open(viewportId, displaySetInstanceUID, { share: 'pane' });
}
```

When you reopen the saved SOP instance in the same session, **Load** resumes
the existing working copy. Verify that the panel lists each finding once.
In a tracking panel, keep drawings from the default collection separate from
the report. Use the rows of the selected group for CSV export, including
hidden rows. A study UID alone also matches the stored originals.

### Follow a copy

`segmentationService.getWorkingCopy(id)` returns the origin of a copy in
`provenance`, whether it is `dirty`, and the stored instance in `saved`. The planes of
an MPR that was made from one review belong together. An edit in one of them edits the
same copy, and `grid.getReviewViewportIds(viewportId)` lists them.

### Rules for your own storage code

- Navigate with the returned receipt or display set IDs. Another instance can
  arrive during the save, so `getMostRecentDisplaySet()` can give you the wrong
  one.
- A download, a cancelled dialog and a failed store all leave the copy unsaved.
- Changes made while a save is running stay unsaved after it finishes.
- Keep the original report in the study until its copy is saved. The writer reads
  its context.
- Removing the imported row does not remove the copy. Run `discardCopy` with
  `{ id, viewportId }` for that.

If your extension writes the object itself, take a version before you export and
confirm exactly that version.

```ts
const confirm = segmentationService.beginWorkingCopySave(copy.id);
const stored = await exportAndStore(copy.id);

confirm({
  StudyInstanceUID: stored.StudyInstanceUID,
  SeriesInstanceUID: stored.SeriesInstanceUID,
  SOPInstanceUID: stored.SOPInstanceUID,
});
```

`exportAndStore` stands for your own code. It has to throw when the server did not
accept the instance.

## Ask the pane before an edit

One segmentation can be editable in one pane and read-only in the next. Code that
checked a global lock now has to name the pane.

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

| Intent | Call |
| --- | --- |
| Hide a set of findings in one pane | `grid.setCollectionAccess(viewportId, collectionId, 'hide')` |
| Show it again under the normal rules | `grid.setCollectionAccess(viewportId, collectionId, undefined)` |
| Show it wherever the images match | `grid.shareCollection({ collectionId, displaySetId, access: 'view' })` |
| Send new annotations to a collection | `display.drawTo`, with `'edit'` access to that collection |
| Choose what the brush paints | `display.activeSegmentationId` |
| Make a pane read-only | `display.editing: false` |

For a mode where nobody may edit, set `editing: false` on its panes and set
`panelSegmentation.disableEditing` or `panelMeasurement.disableEditing`. A hidden
button alone does not stop a command.

A pane can also narrow what it shows with `display.scope`, by display set, by
dimension group or by excluding single findings. The
[grid reference](../../../platform/services/ui/viewport-grid-service.md#eligibility-and-scope)
describes the rules.

## Read measurements from their source

`MeasurementService` keeps no copy of a measurement. It reads the Cornerstone
annotation each time you ask, so replace a stored measurement object with its ID.

Use `measurement.isDirty` to check an individual drawing. Remove any
`SET_DIRTY` events sent to the tracking machine. Custom new-study and
new-series prompts can read `ctx.isDirty` when deciding whether to offer
a save. It reflects the tracked drawings at that moment, including drawings
restored by undo. A source that supports undo should restore the same
annotation object. A fresh import with the same UID starts clean.

| Need | Call |
| --- | --- |
| Every measurement, hidden ones included | `measurementService.getMeasurements(filter)` |
| What one pane lists | `measurementService.getViewportMeasurements(viewportId, filter)` |
| Change a label or a finding | `measurementService.update(uid, { label })`, which returns `false` when refused |
| The native record | `annotation.get(uid)` of `@cornerstonejs/tools` |

For an export, choose the collection yourself. A finding that is hidden in one pane
should not disappear from a report. The `storeMeasurements` command takes a
`collectionId` and writes all of it.

### Add measurements from your server

`addRawMeasurement` is gone. Put native annotations into a read-only collection and
show that collection.

```ts
import { annotation } from '@cornerstonejs/tools';

const collectionId = `server:${displaySetId}`;
annotation.state.addAnnotations(records, { collectionId, readOnly: true });
grid.shareCollection({ collectionId, displaySetId, access: 'view' });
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
for a region with intensity statistics. Register the mapping with `addMapping` on
the Cornerstone source, as in the
[measurement reference](../../../platform/services/data/MeasurementService.md#source--mappers).
A mapping runs on every read, so it must not change anything.

If your measurements live in a store other than Cornerstone, make a source with
`createSource`, add the mappings, and connect the store with
`connectSource(source, provider)`.

### Findings that stay pending

An SR finding appears only when OHIF can tell which image it belongs to. When the
candidates disagree, the finding stays pending and carries a `reason`. It is
checked again when display sets arrive or leave. Do not place it yourself on the
first match.

## Create and navigate segmentations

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
old numbers.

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
| Reads `Time Point 0` from an export | `Dimension Group 1`. The numbers start at 1 everywhere. |
| Builds a CSV file | `utils.csvRow(cells)` of `@ohif/core`, which quotes and escapes every cell. `utils.csvCell` does one. |
| Turns `FrameTime` into a playback speed | A conversion. `FrameTime` is in milliseconds, and `cineService` takes frames per second. |

## Checkpoint

Use a study with a SEG, an RTSTRUCT and a measurement SR, on a copy of the data.

- Each one opens read-only in the pane you chose. A second pane with the same CT
  stays clean unless you asked for `'compatible'`.
- **Close** brings the earlier series back.
- **Load** keeps the findings and shows them in every pane with matching images. They
  can be edited only where the mode allows it.
- An edit, a save and a reopen of the stored instance give the same geometry, labels
  and colors.
- A failed save leaves the copy unsaved, and leaving the study asks before the edits
  are lost.
- On a PET with an SUV scale every preset changes the picture. The SUV presets leave a
  PET without a scale alone.
- The inventory search for hydration and measurement names returns nothing.
