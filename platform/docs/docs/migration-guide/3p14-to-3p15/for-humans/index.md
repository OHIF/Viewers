---
id: index
sidebar_position: 1
sidebar_label: For humans
title: What changes in OHIF 3.15
summary: What users and developers notice in OHIF 3.15, why it changed, and what to decide before you upgrade from 3.14.
---

import DocCardList from '@theme/DocCardList';
import { BeforeAfter } from '@site/src/components/Screenshots';

# What changes in OHIF 3.15

OHIF 3.15 moves the viewer to Cornerstone 6. One viewport now draws stacks, MPR
and fusion. A saved segmentation or report opens read-only, and **Load** lets the
user work with it.

This guide is for the people who plan the upgrade. It shows what users will see,
explains why it changed, and lists what to decide before anyone changes code.

- If you maintain a mode, an extension or a plugin, also read
  [Which services changed](./5-services.md).
- Once you have decided, give the [guide for agents](../for-agents/index.md) to your
  coding agent.

**Before** is always OHIF 3.14 and **After** is always OHIF 3.15. Click a screenshot
to see it at full size.

## What your users will notice

A saved segmentation opens without a question.

<BeforeAfter>

[![OHIF 3.14 asks "Do you want to open this Segmentation?" over the CT](../../../assets/img/migration-3p15/seg-open-before.webp)](../../../assets/img/migration-3p15/seg-open-before.webp)
A prompt covers the top of the viewport until the user answers.

[![OHIF 3.15 shows the segmentation read-only, with a lock, Load and Close in the corner of the viewport](../../../assets/img/migration-3p15/seg-open-after.webp)](../../../assets/img/migration-3p15/seg-open-after.webp)
There is no prompt. The SEG is read-only, with **Load** and **Close** (×) in the corner.

</BeforeAfter>

A loaded segmentation shows on every matching series.

<BeforeAfter>

[![In OHIF 3.14 the loaded segmentation shows only in the left viewport](../../../assets/img/migration-3p15/load-before.webp)](../../../assets/img/migration-3p15/load-before.webp)
Only the viewport that opened the SEG shows it.

[![In OHIF 3.15 the loaded segmentation shows in both viewports](../../../assets/img/migration-3p15/load-after.webp)](../../../assets/img/migration-3p15/load-after.webp)
Both reconstructions show it.

</BeforeAfter>

| When a user | Before | After |
| --- | --- | --- |
| Opens a SEG or RTSTRUCT | The viewport changes to a special one and asks whether to open it. | It shows read-only on its images. **Close** brings back what was there. |
| Loads it | It shows in the viewport that opened it. | It shows in every viewport with matching images. If the mode allows edits, the user can edit it. |
| Opens a measurement SR | A prompt asks whether to track the measurements. | The measurements show read-only on their images. **Load** adds them to the session. |
| Changes the plane of a viewport | The viewport is replaced with a volume viewport. | The same viewport draws the new plane. |
| Leaves the viewer with unsaved work | The viewer does not ask. | The viewer asks first. This covers changed segmentations and reports, and tracked measurements. |
| Presses **Undo** | Some edits cannot be undone. | One history covers strokes, AI masks, contours, measurements and names. **Undo** takes back the last one. |
| Tries an edit that is not allowed | The viewer does not say why. | A message says why, for example that the segment is locked or hidden. |
| Opens a series with images that do not load | There is no button to try again. | The viewport says so and offers **Retry**. |
| Downloads a report or segmentation | It also appears in the study browser. | The file downloads and the study browser stays as it was. The changes still count as unsaved. |
| Views PET in TMTV mode | The PET opens with a fixed window. | Cornerstone picks the window from the units of the data. |
| Exports a 4D CSV report | The columns are `Time Point 0`, `Time Point 1` and so on. | The columns are `Dimension Group 1`, `Dimension Group 2` and so on. |

:::tip Tell your clinical users before the rollout
Show them how to open, load and close a saved segmentation or report. Tell them
too that each save adds a row to the study browser.
:::

## Why it changed

- **One viewport for images.** A CT could open in a stack, volume, SEG or tracked
  viewport, and each had its own code. Now one viewport draws them all. See
  [One viewport for images](./1-image-panes.md).
- **One place that makes display sets.** Every extension grouped series in its own
  way, so two of them could disagree. Now split rules make every display set, and a
  backend can use the same rules. See [Display sets](./2-display-sets.md).
- **A loaded object is an ordinary object.** After **Load**, a SEG, RTSTRUCT or SR
  works like one made in the viewer. A save stores a new DICOM instance, and the
  stored original never changes. See [Open, load and save](./3-review-and-save.md).
- **Numbers with units.** PET windows, TMTV thresholds and 4D exports now say which
  unit they use. See [PET, 4D and playback](./4-pet-4d-and-playback.md).

## Decisions to settle first

A codemod can rename a call. It cannot decide how your site should work. Write down
your answers to these seven questions. The guide for agents asks for them.

1. **Who may edit saved segmentations and reports?**
   Basic Viewer sets `panelSegmentation.disableEditing`, so a loaded SEG or RTSTRUCT
   stays locked. Segmentation mode allows edits. Reports can be edited unless you set
   `panelMeasurement.disableEditing`. For a mode where nobody may edit, also
   [make its viewports read-only](./3-review-and-save.md#keep-a-viewport-read-only).

2. **Should an opened SEG, RTSTRUCT or SR show in one viewport or in all of them?**
   It shows in the viewport that opened it, and **Load** shows it everywhere it fits.
   If your users need it everywhere at once, open it with `share: 'compatible'`.

3. **Should a new measurement show on other series too?**
   A Length drawn on a CT stays on that CT. TMTV mode also shows it on the PET. If you
   have your own fusion layout, decide
   [which one you want](./4-pet-4d-and-playback.md#measurements-across-series).

4. **Where do saves go?**
   A save counts only when the server confirms it. Decide which server takes the
   saves, and whether a new version joins the original series or starts a new one.

5. **What should happen on a computer without a GPU?**
   With `renderBackend: 'auto'`, the CPU takes over. It draws slices, MPR, fusion and
   labelmaps, and only 3D needs WebGL. Decide whether `showCPUFallbackMessage` should tell
   users why the viewer is slower.

   The old rendering options stop the viewer when it starts. The message names each
   replacement.

   [![OHIF 3.15 says that the viewer could not start and lists the renamed rendering options](../../../assets/img/migration-3p15/old-config.webp)](../../../assets/img/migration-3p15/old-config.webp)

6. **Does anything read your CSV exports?**
   The 4D columns have new names, and cells are now quoted where they need it. Find
   the spreadsheets and scripts that read these files.

7. **How will you release your plugins?**
   Extensions and modes built for 3.14 do not run in 3.15. Rebuild all of them and
   release them with the viewer.

## Planning the rollout

1. **Make a list.** Write down every mode, extension, data source, configuration file
   and customization you load. The guide for agents
   [starts with this step](../for-agents/index.md#1-take-an-inventory).
2. **Work on a branch.** Keep your 3.14 build and its configuration ready until 3.15
   is approved.
3. **Test on copies of real studies.** Include a PET/CT, a 4D series, a study with
   several versions of a SEG, an RTSTRUCT and a measurement SR.
4. **Let users test saving.** Ask someone from each workflow to save their work, close
   the study and open it again.
5. **Release everything together.** The viewer and the rebuilt plugins go out in one
   step.

<DocCardList />
