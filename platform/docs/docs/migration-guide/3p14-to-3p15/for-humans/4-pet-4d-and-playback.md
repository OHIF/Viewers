---
id: pet-4d-and-playback
sidebar_position: 4
title: PET, 4D and playback
summary: Quantitative and playback differences between OHIF 3.14 and 3.15, covering PET windowing, SUV scaling, TMTV thresholds and MIPs, cross-series measurements, 4D dimension groups, CSV exports, calibration, and cine.
---

import Screenshots, { BeforeAfter } from '@site/src/components/Screenshots';

# PET, 4D and playback

Unlike a renamed API, the changes on this page won't throw a build error or log
a crash—they can quietly change a rendered image, a calculated SUV, or an
exported CSV column. Walk through these items with the clinicians and
researchers who depend on quantitative workflows, and compare 3.15 against 3.14
on the same test studies.

## PET windows follow the decoded data

In 3.14, TMTV's `getPTVOIRange` callback set a width of 5 and a center of 2.5
for SUV-scaled PET. With the default `LINEAR` mapping, that gave a display range
of **0–4 SUV**. In 3.15, Cornerstone 6 opens SUV-scaled PET at **0–5 SUV**.
The same uptake can look different at the new window. Changing the display
range leaves the measured values unchanged.

Remove the callback and its reference in the hanging protocol. Cornerstone
chooses the initial window from the decoded units, including when a series
has no valid SUV scaling.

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

[![TMTV in OHIF 3.14; the PET viewports read W 5, L 3](../../../assets/img/migration-3p15/tmtv-before.webp)](../../../assets/img/migration-3p15/tmtv-before.webp)
The PET row reads `W: 5 L: 3`.

[![TMTV in OHIF 3.15; the PET viewports read W 6, L 3](../../../assets/img/migration-3p15/tmtv-after.webp)](../../../assets/img/migration-3p15/tmtv-after.webp)
The PET row reads `W: 6 L: 3`.

</BeforeAfter>

If a user edits patient weight or injected dose and that changes the series'
effective units, OHIF resets the PET layer's window/level automatically while
leaving the underlying CT and viewport position untouched.

## Projections and MIP rotation in TMTV

- **Crosshair slabs.** Dragging a crosshair slab handle now defaults to
  maximum intensity projection (MIP). If your hanging protocol explicitly picked
  a different blend mode (such as average intensity), dragging preserves that
  choice. In a TMTV fusion viewport, adjusting the slab updates the CT layer and
  keeps the PET overlay on its selected slice. Each MPR plane keeps its own
  thickness and projection mode when you leave MPR and return.
- **Tall PET MIP rotation.** Each mouse-wheel step rotates the PET MIP by 5°.
  During continuous scrolling, the GPU renders oblique views with fewer ray
  samples to keep interaction responsive, then automatically redraws the final
  angle at full quality as soon as you pause (no extra click or scroll needed).
  Test both the scrolling smoothness and the resting image quality on your
  clinical monitors.
- **CPU rendering.** Empty margins around the PET no longer count toward the
  sampling limit. At high magnification the projection itself can still exceed
  that limit. The warning then says that detail is reduced. Waiting longer
  won't improve this view. Zoom out or make the pane smaller to bring the
  projection back within the limit.

## Stricter SUV calculation

PET SUV scaling is now applied cleanly to the entire series—or not at all:

- If a required DICOM attribute for SUV calculation is missing or zero, OHIF
  drops SUV scaling and displays the stored pixel units rather than showing an
  incorrect SUV number.
- SUV calculation supports `START` decay correction. Series marked with `ADMIN`
  or `NONE` remain in their original units. Because 3.14 scaled those series as
  if they used `START`, **numerical readouts for `ADMIN` and `NONE` PET studies
  will change in 3.15**.
- Stored SUV data normalized by something other than body weight is no longer
  mislabeled as body-weight SUV.

These rules follow [DICOM PS3.3 C.8.9](https://dicom.nema.org/medical/dicom/current/output/chtml/part03/sect_C.8.9.html)
and the
[QIBA SUV calculation](https://qibawiki.rsna.org/images/8/86/SUV_vendorneutral_pseudocode_20180626_DAC.pdf).

## Explicit units for TMTV thresholds

The rectangle threshold tool now ties every threshold limit to an explicit unit:

- With the `range` strategy, limits carry either `'SUV'` or `'native'` units.
  Switching units clears the current limits so an SUV cutoff can never be
  applied accidentally to raw activity counts.
- With the `roi_stat` strategy, the weight is a fraction from `0` to `1` of the
  maximum voxel value inside the selected rectangles.
- The tool will not write into a segment if the active viewport isn't allowed
  to edit it.

The limits in the panel now show their unit. The old label was the modality:

<BeforeAfter>

[![OHIF 3.14 threshold panel with limits labelled CT and PT](../../../assets/img/migration-3p15/threshold-before.webp)](../../../assets/img/migration-3p15/threshold-before.webp)

[![OHIF 3.15 threshold panel with limits labelled CT and SUV](../../../assets/img/migration-3p15/threshold-after.webp)](../../../assets/img/migration-3p15/threshold-after.webp)

</BeforeAfter>

## Cross-series drawings and loaded measurements

By default in 3.15, a measurement drawn on one series stays on that series. In
3.14, volume viewports displayed every annotation sharing the same Frame of
Reference, so a Length drawn on a CT automatically showed up on the PET too.

If you want that cross-series behavior in a fusion layout, opt in explicitly.
Here is how TMTV configures its CT, PET, and fusion viewports:

```ts title="extensions/tmtv/src/utils/hpViewports.ts"
export const petCtPaneDisplay: AppTypes.ViewportGrid.PaneDisplay = {
  scope: { annotation: { ohifEligible: true, dimensionGroup: 'same' } },
};
```

Each CT, PET, and fusion viewport in the TMTV protocol passes
`display: petCtPaneDisplay`. Copy this setting into your own fusion protocols
if new drawings should appear across modalities, or omit it to keep drawings
scoped to the series where they were drawn.

[![A length drawn on the axial CT in TMTV also shows on the axial PET and fusion viewports](../../../assets/img/migration-3p15/tmtv-length.webp)](../../../assets/img/migration-3p15/tmtv-length.webp)
A Length drawn on the CT in TMTV mode also shows on the PET and the fusion.

Loaded measurement SRs behave slightly differently from brand-new drawings:

- During initial **review**, the SR appears only in the viewport where you
  opened it.
- After **Load**, a measurement can appear on both CT and PET when the two
  series share a Frame of Reference (once each viewport is scrolled to the
  finding's slice). Switching between those viewports keeps the measurement
  visible in the Measurements panel.
- Loading doesn't jump viewports to a new slice on its own—click a row in the
  Measurements panel to move the active viewport directly to that finding's
  physical position.

Finally, drawing an ellipse on a fusion viewport measures the **PET** layer
rather than the underlying CT, driven by `fusionPETMeasurementTargets` exported
from `@ohif/extension-tmtv`. If you maintain a custom fusion tool group, check
its target configuration against that helper.

## Dimension groups replace time points

Because a 4D series can split across time, b-value, or other DICOM dimensions,
OHIF 3.15 standardizes on **dimension groups** (numbered starting at `1`)
instead of zero-based time points. Stepping to another dimension group can also
keep the current anatomical slice in place.

The 4D panel now counts the dimension groups as they load, and **Generate** waits
for the ones it needs:

<BeforeAfter>

[![OHIF 3.14 4D controls with no loading state](../../../assets/img/migration-3p15/4d-controls-before.webp)](../../../assets/img/migration-3p15/4d-controls-before.webp)

[![OHIF 3.15 4D controls: 5 of 40 dimension groups loaded, and Generate waits for 35 more](../../../assets/img/migration-3p15/4d-controls-after.webp)](../../../assets/img/migration-3p15/4d-controls-after.webp)

</BeforeAfter>

| 4D CSV export detail | Before | After |
| --- | --- | --- |
| Column headers | `Time Point 0` … `Time Point N-1` | `Dimension Group 1` … `Dimension Group N` |
| Timing metadata | Not included | Adds a `Frame Reference Time (ms)` row when present in the series |
| Multi-segment output | All segments merged together | Separate block per segment |
| Mask on a different voxel grid | Not checked | Flagged in the report and excluded from values |

For 4D segmentations, `dimensionGroupScope` (`'all'` or `'each'`) replaces
`timePointScope`. Both the kinetic chart and the 4D CSV export require a mask
scoped to `'all'` dimension groups.

## Properly escaped CSV exports

Measurement, segmentation, TMTV, and 4D exports now go through a single CSV
writer. It properly quotes fields containing commas, quotes, or line breaks,
leaves missing values empty, and prefixes values that spreadsheets could
interpret as formulas with a leading apostrophe (`'`).

:::warning Check downstream CSV scripts
Make sure any script or analysis pipeline reading OHIF exports uses a real CSV
parser. Naive parsers that do `line.split(',')` will break on quoted labels.
:::

## Calibration and playback

- **Calibration is acquired-plane only.** Pixel calibration works only when an
  image is displayed in its acquisition plane. Reformatted planes inherit the
  spacing of their volume (even if aligned close to the acquisition plane), and
  the toolbar button explains why calibration is disabled there.

<BeforeAfter>

[![OHIF 3.14 tooltip: Not available on the current viewport](../../../assets/img/migration-3p15/calibration-before.webp)](../../../assets/img/migration-3p15/calibration-before.webp)

[![OHIF 3.15 tooltip: Calibration requires an image shown as it was acquired](../../../assets/img/migration-3p15/calibration-after.webp)](../../../assets/img/migration-3p15/calibration-after.webp)

</BeforeAfter>

- **FrameTime vs. FPS.** The image handler stores `FrameTime` in milliseconds,
  while cine playback works in frames per second. If custom code previously
  passed one straight into the other, convert between them explicitly.
- **Synchronized 4D playback.** Multiple viewports following the same 4D series
  now play in sync. Preclinical 4D mode waits until every dimension group has
  loaded before starting playback so frames don't flash blank mid-loop.
- **Default cache size is 3 GB.** The dynamic volume extension no longer bumps
  Cornerstone's cache ceiling to 5 GB automatically. If your 4D workflows need
  more memory, set `maxCacheSize` (in bytes) explicitly in your site config.
