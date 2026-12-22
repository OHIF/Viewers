---
id: pet-4d-and-playback
sidebar_position: 4
title: PET, 4D and playback
summary: The changes in OHIF 3.15 that can alter a picture, an SUV or an exported file without an error. Covers PET windows, SUV scaling, TMTV thresholds and MIPs, measurements across series, 4D dimension groups, CSV files, calibration and cine.
---

import Screenshots, { BeforeAfter } from '@site/src/components/Screenshots';

# PET, 4D and playback

Nothing on this page gives an error. It can still change a picture, an SUV or a CSV file.
Go through it with the people who rely on these numbers, and compare 3.14 with 3.15 on the
same studies.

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

The rules follow
[DICOM PS3.3 C.8.9](https://dicom.nema.org/medical/dicom/current/output/chtml/part03/sect_C.8.9.html)
and the
[QIBA SUV calculation](https://qibawiki.rsna.org/images/8/86/SUV_vendorneutral_pseudocode_20180626_DAC.pdf).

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

`dimensionGroupScope` replaces `timePointScope`, with `'all'` or `'each'`. The chart and the
4D CSV file need a mask for `'all'` groups.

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

- **`FrameTime`** is in milliseconds, and cine works in frames per second. Convert the value
  if your code passes one to the other.
- **4D playback** keeps all viewports of a series in step. Preclinical 4D mode starts when
  every group has loaded, so no frame is blank.
- **The cache** is 3 GB by default. The 4D extension no longer raises it to 5 GB. If your 4D
  studies need more, set `maxCacheSize` in bytes in your site configuration.
