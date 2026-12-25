---
id: check-and-report
sidebar_position: 6
title: Check and report
summary: Prove that an OHIF 3.15 migration is complete. Static checks, the exact console messages that point to a missed step, a snippet that shows what each viewport draws, viewer checks for each workflow, and the structure of the final report.
---

# Check and report

A migrated project can build, open a CT and still be incomplete. Several old names
fail without an exception, and some of them only change where a segmentation or a
measurement shows. Work through the four checks in order.

## 1. Repeat the static checks

1. Run the [inventory searches](./index.md#1-take-an-inventory) again. Every line
   that is left needs a reason you can write down.
2. Run the [OHIF codemod](./index.md#ohif-codemods) with `--dry-run` again. It
   should have nothing left to rewrite. A flag that remains needs a reason too.
3. Run the type check, the tests and the build. Compare the failures with the
   baseline.
4. In a fork, run `pnpm run verify:tarballs` and `pnpm run verify:umd`.

Look for casts that were added during the migration. An `as any` next to an OHIF
service usually hides a call that no longer exists.

## 2. Read the console

Open the viewer with the browser console visible and search for these messages.

### Messages that stop the viewer or the mode

| Message | Cause | Fix |
| --- | --- | --- |
| `Rename strictZSpacingForVolumeViewport to strictSliceSpacing…`, `Replace useCPURendering with renderBackend…`, `Remove genericViewports…` | An old setting in the site configuration | [Site configuration](./1-packages-and-config.md#site-configuration) |
| `DisplaySetService: missing SOP class handler '…'` | An old handler ID, often `stack`, or an extension that did not load | [Point image viewports at the Cornerstone host](./3-modes-and-protocols.md#point-image-panes-at-the-cornerstone-host) |
| `… must provide handlerNames (a non-empty list of split rule handler names) and extendDisplaySet.` | A handler with only `getDisplaySetsFromSeries` | [Replace it](./4-display-sets-and-sources.md#replace-getdisplaysetsfromseries) |
| `Missing viewport module …` | A layout entry for a viewport that was removed | [Point image viewports at the Cornerstone host](./3-modes-and-protocols.md#point-image-panes-at-the-cornerstone-host) |
| `Custom key "getPTVOIRange" not found in customAttributeRetrievalCallbacks.` | A protocol that still asks for the old PET window | [PET and fusion viewports](./3-modes-and-protocols.md#pet-and-fusion-panes) |
| `Unknown tool group …` | Tools added to `SRToolGroup` or to a group that was never created | [Update tool groups](./3-modes-and-protocols.md#update-tool-groups-and-the-toolbar) |
| `No protocol … found` | A saved or bookmarked protocol ID, such as `@ohif/seg` | [Module IDs inside configuration](./1-packages-and-config.md#module-ids-inside-configuration) |

### Messages from one failed action

| Message | Cause | Fix |
| --- | --- | --- |
| `The loader for … finished without providing its data` | A `load` that does not set `isLoaded` | [Write the loader](./4-display-sets-and-sources.md#write-the-loader) |
| `Display set "…" has no mountable descriptor.` | A layer without a `volumeId`, or one marked as `isOverlayDisplaySet` | [Private objects](./4-display-sets-and-sources.md#private-objects) |
| `Display set "…" is already registered by another owner.` | Code that registers its own display sets with Cornerstone | [Ownership rules](./4-display-sets-and-sources.md#ownership-rules) |
| `The owning data source does not provide Part 10 retrieval` | A custom source without `retrieve.part10` | [Update a custom data source](./4-display-sets-and-sources.md#update-a-custom-data-source) |
| `The data source did not confirm the requested SOP instance.` | A `store.dicom` that resolves without the stored identifier | [Update a custom data source](./4-display-sets-and-sources.md#update-a-custom-data-source) |
| `addMapping of …: the third argument must be the function that makes the measurement.` | A mapping that is registered with the five arguments of 3.14 | [Map a custom tool](./5-panes-and-findings.md#map-a-custom-tool) |
| `No display sets were created, because the useMetadataDisplaySet …` | A split rule that does not compile. It stops every series in the study. | [Split rules](../../../platform/services/customization-service/displaySetSplitting.md#rule-errors) |

### Warnings that are easy to miss

Nothing looks broken on the screen after one of these.

| Message | What you lost |
| --- | --- |
| `Command "…" not found in current context` | A hotkey, button or workflow step that does nothing now |
| `Unknown synchronizer type: …` | A `hydrateseg` group. An open segmentation no longer follows into the other viewports. |
| `Unknown orientation "…"` | The viewport shows the acquired images instead of the plane you asked for |
| `… no SOP class handler of the mode declares the handler name '…'` | Those series are listed as unsupported |
| `[customizationUrl] failed to import customization …` | A module such as `split/enableNewSplit` that no longer exists |
| `PET series will use its original units. SUV conversion unavailable.` | Nothing, if the data lacks what SUV needs. Compare it with your baseline. |

Three mistakes produce no message at all. An old `viewportType` of `'stack'` or
`'volume'` draws a planar viewport. An unread setting such as `disableConfirmationPrompts`
is ignored. A PET preset with a window of zero does nothing. Check the codemod
report and the source searches for all three.

## 3. Look inside the viewports {#3-look-inside-the-panes}

The Cornerstone extension puts `services`, `commandsManager` and `cornerstoneTools`
on `window`. Paste this into the console to compare what each viewport was asked to
show with what Cornerstone draws.

```js
const { viewportGridService: grid, cornerstoneViewportService } = window.services;

console.table(
  [...grid.getState().viewports.keys()].map(id => {
    const { source, opened, layers = [] } = grid.get(id) ?? {};
    const viewport = cornerstoneViewportService.getCornerstoneViewport(id);
    const view = viewport && window.cornerstoneTools.context.forViewport(viewport);
    const count = kind => view?.list(kind).filter(row => row.wouldDraw).length;
    return {
      viewport: id,
      source,
      opened,
      readOnly: grid.isLocked(id),
      layers: layers.map(layer => layer.displaySetId).join(', '),
      onScreen: cornerstoneViewportService.getRenderState(id)?.committed?.displaySetIds?.join(', '),
      editing: view?.editing,
      segmentations: count('segmentation'),
      annotations: count('annotation'),
    };
  })
);
```

`opened` names a SEG, RTSTRUCT or SR that is open and not loaded yet, so it is empty
after **Load** and **Close**. `readOnly` is `true` for a viewport that its layout or
your code made read-only. If `onScreen` differs from `source` and `layers` after the
images have loaded, look at `grid.getLoadState(id)`.

## 4. Check the workflows

Use the studies from your baseline. Run only the rows that the project supports,
and compare each result with what you recorded in 3.14.

| Workflow | Do this | Expect |
| --- | --- | --- |
| Images | Open a CT. Switch to MPR and back. Change the layout twice. | The same slice, zoom and window as before, and no empty viewport |
| Navigation | Open a series from the list, by drag and drop, and with next and previous stage | The active viewport changes, and the user's series choices survive a stage change |
| Frame View | Scroll to image 31, choose Frame View, then turn the wheel by one step | Neighboring images from 31, then from 32 |
| Open | Open a SEG, an RTSTRUCT and a measurement SR, with two viewports on the same CT | Each one is read-only, and it shows only in the viewport where you opened it unless you asked for `'compatible'` |
| Several versions | Open two SEG or SR instances from one series | Each one shows its own content |
| Close and Load | Press **Close**, open the same row again, then press **Load** | **Close** restores the earlier series and slice. **Load** shows the object in every viewport with matching images, and it can be edited only where the mode allows it. |
| Open it again | Edit a loaded object, then open its row in another viewport | The loaded object shows with its edits. After you delete it, the row shows the stored version. |
| Edit and save | Change a segment and a Length and save. Close the study, then open the stored instance. | The same geometry, labels and colors. The original instance is unchanged. |
| Unsaved changes | Draw a new segmentation, then leave the viewer | A question before the drawing is lost |
| Failed save | Repeat the save with a server that refuses the instance, then leave the viewer | An error, changes that are still unsaved, and a question before they are lost |
| Missing images | Open a SEG whose images are not in the study | One message that says so, and the viewport stays as it was |
| Missing image | Let the server refuse one image of a CT with a mask, then press **Retry** | A message in the viewport and no statistics. After **Retry** the numbers are there, and the slice, the zoom and the mask are as before. |
| Undo | Paint, measure and rename a segment. Undo to the start and redo to the end. | Each press takes back the last action, whatever made it |
| PET | Open a scaled and an unscaled PET. Read a value and export a report. | The units are named, and the numbers match the baseline for the scaled series |
| TMTV | Rotate the PET MIP by one wheel step and let it settle. Repeat on CPU. | The view turns 5°. A projection that fits reaches `done`. Above the CPU limit, expect `lossy` with `transient: false` until the view fits again. |
| 4D and video | Play, seek, change the dimension group, then leave during a load | Playback follows, and nothing from the first study shows up in the next one |
| Calibration | Measure on a radiograph without a pixel size, calibrate it, then measure again | The Length is in `px` before and in `mm` after |
| Custom viewport | Open its content, then switch to another item before it has loaded | The second item shows, and the layout finishes loading |
| Slow load | Change the orientation while a SEG loads, and while the viewport asks which series to use | The SEG still opens, and the question stays |
| Leaving | Enter and leave the mode three times | No leftover dialog, tool, measurement or listener |

Where the numbers differ from 3.14, find out why before you call it a regression.
The [PET page](../for-humans/4-pet-4d-and-playback.md) lists the values that changed
on purpose.

### Automate what you will repeat

A fork can use the OHIF Playwright suite. These specs are close to the checks above
and good to copy from.

- `tests/ReviewLifecycle.spec.ts` checks which viewports show SEG, RTSTRUCT and SR
  before and after **Load**, and what **Close** restores.
- `tests/SEGOpensReadOnly.spec.ts` checks a read-only SEG and its pixels.
- `tests/SEGLoadInPlace.spec.ts` loads a SEG, paints on it, saves it and opens its
  row again.
- `tests/SRReviewAndEdit.spec.ts` steps through a report and edits it.
- `tests/SRReopen.spec.ts` checks that a report and its saved version show the same
  measurements once.
- `tests/UnsavedChangesNavigation.spec.ts` checks the question before unsaved
  changes are lost.
- `tests/SegmentationEditTimeline.spec.ts` checks undo, refused edits and late results. It uses
  a stand-in for the AI model, so test your own model too.
- `tests/DynamicCine.spec.ts` checks the dimension slider, and the row and CSV of a segment
  bidirectional after its mask changed in another group.
- `tests/MissingImagesRetry.spec.ts` blocks images, retries them and compares the statistics.
- `tests/SEGSegmentLimit.spec.ts` paints, saves and opens a SEG with segment 256.
- `tests/FrameView.spec.ts` checks where a filmstrip starts and how it scrolls.
- `tests/VideoPlayback.spec.ts` checks playback and a frame that the browser cannot decode.
- `tests/SRDownload.spec.ts` checks which measurements go into CSV and DICOM SR.
- `tests/Crosshairs.spec.ts` checks the projection and rotation of linked planes.
- `tests/TMTVRendering.spec.ts` compares the rendered PET pixels with maxima
  along the corresponding rays and checks the CPU warning after zooming.
- `tests/ViewportTransitions.spec.ts` changes orientation, layout and content.

Assert what is drawn as well as the state of a service. A viewport can have the right
content and an empty canvas. The
[Playwright guide](../../../development/playwright-testing.md#wait-for-renders-dont-sleep)
shows how to wait for a render and lists public studies.

## Write the report

Report what you changed, what you could verify and what still needs a decision.
Include the following details where they apply.

1. **Versions.** OHIF and Cornerstone before and after, the package manager and
   Node.
2. **Scope.** The source folders, configuration files and customization modules you
   migrated, and what you left alone and why.
3. **Commands.** Each tool that ran, its options, and the number of rewrites and
   flags.
4. **Changes made by hand.** One line for each change, with the file and the page of
   this guide that it follows.
5. **Decisions.** The answers from the owner. For each open question, the default
   that you used.
6. **Checks.** The type check, tests and build compared with the baseline, then each
   viewer check with its study and result.
7. **Differences from 3.14.** Everything a user can see, and whether it is
   expected.
8. **Not checked.** The workflows you could not exercise, and what you would need to
   do so.

Do not call the migration complete while a decision is open or a workflow is listed
under the last heading. Say which one it is.
