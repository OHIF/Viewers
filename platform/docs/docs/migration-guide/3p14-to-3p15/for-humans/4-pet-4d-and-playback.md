---
id: pet-4d-and-playback
sidebar_position: 4
title: PET, 4D and playback
summary: The changes in OHIF 3.15 that can alter a picture, an SUV or an exported file without an error. Covers PET windows, SUV scaling, TMTV thresholds and MIPs, measurements across series, 4D dimension groups, missing images, the SUV peak, the size of a segment, CSV files, calibration, cine and video.
---

import Screenshots, { BeforeAfter } from '@site/src/components/Screenshots';

# PET, 4D and playback

Nothing on this page gives an error. It can still change a picture, an SUV, a length or an
exported file. Go through it with the people who rely on these numbers, and compare 3.14 with 3.15
on the same studies.

## The PET window

In 3.14, TMTV set the window of an SUV PET to a width of 5 and a center of 2.5, which
showed **0 to 4 SUV**. In 3.15, Cornerstone picks the window from the units of the data and
shows **0 to 5 SUV**. The same uptake can look different. The measured values do not change.

Remove the old callback from your hanging protocol.

```diff title="extensions/tmtv/src/utils/hpViewports.ts"
   displaySets: [
     {
       options: {
-        voi: {
-          custom: 'getPTVOIRange',
-        },
         voiInverted: true,
       },
       id: 'ptDisplaySet',
     },
   ],
```

<BeforeAfter>

[![TMTV in OHIF 3.14, where the PET viewports read W 5, L 3](../../../assets/img/migration-3p15/tmtv-before.webp)](../../../assets/img/migration-3p15/tmtv-before.webp)
The PET row reads `W: 5 L: 3`.

[![TMTV in OHIF 3.15, where the PET viewports read W 6, L 3](../../../assets/img/migration-3p15/tmtv-after.webp)](../../../assets/img/migration-3p15/tmtv-after.webp)
The PET row reads `W: 6 L: 3`.

</BeforeAfter>

A user can correct the patient weight or the injected dose. If that changes the units of
the series, OHIF sets the PET window again. The CT and the position stay as they are.

## Slabs and the rotating MIP

- **Crosshair slabs.** Dragging a slab handle now shows the maximum intensity. If your
  protocol chose another blend mode, such as the average, that one stays. In a TMTV fusion
  the slab applies to the CT, and the PET stays on its slice. Each MPR plane keeps its own
  slab when the user leaves MPR and comes back.
- **The tall PET MIP.** Each step of the mouse wheel turns it by 5°. While it turns, it is
  drawn with less detail, and it is drawn again in full as soon as the user stops. Check
  both on your clinical monitors.
- **On the CPU.** A MIP at a high zoom can need more samples than the CPU allows. The
  viewer then says that it shows less detail, and waiting does not help. Zoom out or make
  the viewport smaller.

## Stricter SUV

A PET series is scaled to SUV as a whole or not at all.

- If a value that the calculation needs is missing or zero, OHIF shows the stored units. It
  does not show a wrong SUV.
- Only `START` decay correction is supported. Series with `ADMIN` or `NONE` keep their own
  units. OHIF 3.14 scaled them as if they were `START`, so **their numbers change in
  3.15**.
- SUV data that is not based on body weight is no longer labeled as body-weight SUV.
- If some images are on another SUV scale, for example because they loaded before a correction,
  the SUV panel says so and no threshold runs. **Reload Data** puts all of them on one scale.

The rules follow
[DICOM PS3.3 C.8.9](https://dicom.nema.org/medical/dicom/current/output/chtml/part03/sect_C.8.9.html)
and the
[QIBA SUV calculation](https://qibawiki.rsna.org/images/8/86/SUV_vendorneutral_pseudocode_20180626_DAC.pdf).

### The SUV peak

The SUV peak is the mean in a sphere of 1 cm³. On a complete series the viewer tries the ten
hottest voxels and takes the highest mean, as 3.14 did. If a slice is missing, the spacing is
uneven or the mask covers only some slices, it takes the sphere around the hottest voxel. The
result is usually lower.

A saved peak can therefore change when it is measured again. It can also change when a missing slice
arrives or the mask changes. Do not compare the two kinds in one trend without a note.

## The size of a segment

In 3.14, the outline of a mask went through the centers of its outer voxels. In 3.15 it goes
around the voxels. The mask itself is the same, but two results are larger.

| A square of 9 × 9 voxels of 1 mm | 3.14 | 3.15 |
| --- | --- | --- |
| Largest bidirectional, long and short axis | 11.31 mm | 12.04 mm |
| Width of its contour in an exported RTSTRUCT | 8 mm | 9 mm |

- **The largest bidirectional of a segment is longer.** The difference grows with the voxel size.
  With voxels of 4 mm, the same square goes from 45.25 mm to 48.17 mm. A segment of one voxel had
  no line in 3.14 and has one now.
- **An RTSTRUCT exported from a mask is half a voxel larger on each side.** This applies to new
  exports. The contours of an RTSTRUCT that you load stay as they are.

The volume of a segment does not come from the outline, and a DICOM SEG stores the voxels
themselves. This change affects neither.

:::warning Do not compare a length from 3.14 with one from 3.15
A lesion that did not change can look as if it had grown. For a follow-up, measure the older mask
again in 3.15 and compare the two new values. Tell the people who report these lengths, and those
who plan with exported contours, on which day you upgrade.
:::

## Missing images

<BeforeAfter wide>

[![In OHIF 3.14 one slice of a CT did not load. The viewer shows no message, and the segment statistics count the slice as 0, so the mean of the example is 75 HU and not 100 HU](../../../assets/img/migration-3p15/diagram-missing-images-before.svg)](../../../assets/img/migration-3p15/diagram-missing-images-before.svg)
A slice that does not load still counts in the statistics, usually as 0, and no message says so.

[![In OHIF 3.15 the viewport says that some images are not loaded and offers Retry, and the segment statistics show no numbers until the slice is there](../../../assets/img/migration-3p15/diagram-missing-images-after.svg)](../../../assets/img/migration-3p15/diagram-missing-images-after.svg)
The viewport offers **Retry**, and the statistics wait until every image is there.

</BeforeAfter>

If images of a series do not load, the viewport says **Some images are not loaded.** or **The
images are not loaded.** and offers **Retry**. One click asks for the missing images only. The
slice, the zoom and all edits stay, and every viewport with this series gets the images.
Opening the series again in a viewport that already shows it does not ask for them. Opening it in
another viewport can ask for them.

A missing image never counts as zero. Until it is there, the viewer holds back the results.

| Result | While images are missing |
| --- | --- |
| Segment statistics and the histogram | They are not calculated, also for a segment on other slices. In a 4D series this affects only the group with the missing image. |
| TMTV threshold | It stops with a message, and the mask stays as it was. A missing PET image stops both strategies. A missing CT image stops only `range`, because `roi_stat` does not read the CT values. |
| 4D chart | It shows by itself after **Retry**. |
| 4D CSV file and computed image | They wait, and the viewer says why. |
| PET/CT fusion | A sagittal or coronal plane can show the CT alone, while an axial slice still shows the PET. |

**Retry** cannot help when a 4D series never had an image at that position. The CSV cell is
then empty and the chart has no point for that group. To compute an image, choose a range without
the group. **Reload Data** is something else. It loads the whole PET again with the corrected
patient data.

## TMTV thresholds have units

- With the `range` strategy, a limit is in `'SUV'` or in `'native'` units. Changing the unit
  clears the limits, so an SUV limit is never used on raw counts.
- With the `roi_stat` strategy, the weight goes from `0` to `1`. It is a fraction of the
  highest value in the selected rectangles.
- The tool does not write into a segment that the active viewport may not edit.

The panel now names the unit. It used to name the modality.

<BeforeAfter>

[![OHIF 3.14 threshold panel with limits labeled CT and PT](../../../assets/img/migration-3p15/threshold-before.webp)](../../../assets/img/migration-3p15/threshold-before.webp)

[![OHIF 3.15 threshold panel with limits labeled CT and SUV](../../../assets/img/migration-3p15/threshold-after.webp)](../../../assets/img/migration-3p15/threshold-after.webp)

</BeforeAfter>

## Measurements across series

In 3.14, a Length drawn on a CT volume also showed on a PET with the same frame of
reference. In 3.15, a new measurement stays on the series where it was drawn.

TMTV asks for the old behavior in each of its CT, PET and fusion viewports. Do the same in
your own fusion protocol if you want it.

```ts title="In your hanging protocol"
const viewportOptions = {
  viewportType: 'planar',
  display: {
    scope: { annotation: { ohifEligible: true, dimensionGroup: 'same' } },
  },
};
```

[![A length drawn on the axial CT in TMTV also shows on the axial PET and fusion viewports](../../../assets/img/migration-3p15/tmtv-length.webp)](../../../assets/img/migration-3p15/tmtv-length.webp)
In TMTV, a Length drawn on the CT also shows on the PET and the fusion.

Saved reports do not need this setting. After **Load**, the measurements of an SR show on
the CT and on the PET when both share a frame of reference and the viewport is on the right
slice. Loading does not move any viewport. A click on a row of the Measurements panel moves
the active one.

An ellipse on a fusion viewport measures the **PET** and not the CT. If you have your own
fusion tools, compare them with `fusionPETMeasurementTargets` from `@ohif/extension-tmtv`.

## Dimension groups replace time points

A 4D series can change over time, b-value or something else. OHIF 3.15 calls each step a
**dimension group** and counts from `1`.

The 4D panel shows how many groups have loaded. **Generate** waits for the ones it needs.

<BeforeAfter>

[![OHIF 3.14 4D controls with no loading state](../../../assets/img/migration-3p15/4d-controls-before.webp)](../../../assets/img/migration-3p15/4d-controls-before.webp)

[![OHIF 3.15 4D controls with 5 of 40 dimension groups loaded, and Generate waits for 35 more](../../../assets/img/migration-3p15/4d-controls-after.webp)](../../../assets/img/migration-3p15/4d-controls-after.webp)

</BeforeAfter>

| 4D CSV file | Before | After |
| --- | --- | --- |
| Columns | `Time Point 0` to `Time Point N-1` | `Dimension Group 1` to `Dimension Group N` |
| Times | Not in the file | A `Frame Reference Time (ms)` row, when the series has it |
| Several segments | Merged into one | One block for each segment |
| A mask on another voxel grid | Not checked | Named in the report and left out of the values |

### One mask for all groups, or one for each

The viewer asks when the user adds a segmentation to a 4D series. In code,
`dimensionGroupScope` replaces `timePointScope`, with `'all'` or `'each'`.

| | All dimension groups | Each dimension group |
| --- | --- | --- |
| An edit changes | The shape in every group | The group on the screen |
| Statistics are measured in | The group on the screen | The group on the screen |
| The largest bidirectional | Belongs to the shared shape | Belongs to one group and shows only there |
| A slow command, such as interpolation, writes to | The shared shape | The group where it started, also when cine moves on |
| Chart and 4D CSV file | Available | Not available |

On some multiframe 4D files, a mask that was drawn on the series itself counts as the second
kind, and the chart says that it needs a shared 3D mask. Draw it on a computed image instead.

### When a shared mask changes in another group

Every edit that changes the voxels of a segment puts its largest bidirectional out of date at once.
This is true for any mask. If all groups share the shape, it applies to the lines of that segment in
every group. If each group has a shape of its own, it applies to the edited group. Switching groups
alone leaves each measurement's status unchanged.

A stroke that takes voxels from another segment outdates the lines of every segment of the mask,
because Cornerstone does not say which ones it changed. About a second later the statistics tell. A line
whose segment did not change is then current again, with the handles as you left them. Without
statistics, as in a series with a missing image, a line that you corrected by hand stays outdated until
you choose **Compute Largest Bidirectional**, which gives it new axes.

For an outdated measurement the list shows **Segment changed** and **Select to review** in place of the
numbers. OHIF blocks a measurement CSV that would include that row. The 4D CSV contains no bidirectional
measurements, so you can still export it.

On the image, **Segment changed** appears after the dimensions, even when the line is locked. Those
numbers describe the line as drawn.

If the line still fits, its numbers come back and it stays in place. If not, the viewer has to measure a
new line, which can be on another slice. Its numbers appear when that slice shows.

1. Click the row to go to the old line.
2. If the row still reads **Segment changed**, click it again to go to the new one.

A hidden or locked line cannot move. You can still edit the segment while its line is locked. Show a hidden line and
unlock a locked one. If the row does not recover, choose **Compute Largest Bidirectional** in the card of
the segment. The card offers this when the user can edit the segmentation. If the segment has no long
and short axis at right angles, the viewer says so and removes the outdated line. Undo brings it back.

A measurement SR cannot hold a line of this kind, and the viewer says so.

## CSV files

All exports now use one CSV writer. It quotes a cell that has a comma, a quote or a line
break. A missing value is an empty cell. A value that a spreadsheet could run as a formula
starts with an apostrophe (`'`).

:::warning Check the scripts that read these files
A script that splits each line at the commas breaks on a quoted label. Use a real CSV
parser.
:::

## Calibration and playback

- **Calibration** works only on an image that is shown as it was acquired. A reformatted
  plane has the spacing of its volume. The button now says why it is off.

<BeforeAfter>

[![OHIF 3.14 tooltip, Not available on the current viewport](../../../assets/img/migration-3p15/calibration-before.webp)](../../../assets/img/migration-3p15/calibration-before.webp)

[![OHIF 3.15 tooltip, Calibration requires an image shown as it was acquired](../../../assets/img/migration-3p15/calibration-after.webp)](../../../assets/img/migration-3p15/calibration-after.webp)

</BeforeAfter>

- **Units without a pixel size.** Lengths, areas and segments on such an image are in `px`,
  `px²` and `voxels` until the user calibrates it. A spacing of 1 mm that the file states stays in
  mm. The TMTV report needs a size in mm.
- **`FrameTime`** is in milliseconds, and cine works in frames per second. Convert the value
  if your code passes one to the other.
- **4D playback** keeps all viewports of a series in step. Preclinical 4D mode starts when
  every group has loaded, so no frame is blank.
- **A video frame that the browser cannot show.** The last good frame stays, with a message and
  **Retry**. Retry loads the video again in that viewport only and returns to the frame on the
  screen. Right after a jump to a damaged frame it can take a second click.
- **The cache** is 3 GB by default. The 4D extension no longer raises it to 5 GB. If your 4D
  studies need more, set `maxCacheSize` in bytes in your site configuration.
