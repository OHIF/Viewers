---
id: pet-4d-and-playback
sidebar_position: 4
title: PET, 4D and playback
summary: The quantitative and playback behavior that differs between OHIF 3.14 and 3.15, including PET windows and SUV scaling, TMTV thresholds, fusion measurements, dimension groups, CSV exports, calibration and cine.
---

# PET, 4D and playback

These changes can alter a number or a picture without an error message. Go
through them with the people who use the workflows, and compare the results
with 3.14 on the same studies.

## PET windows follow the data

The TMTV mode used to register a callback that returned a fixed window when SUV
was available. Cornerstone 6 chooses the first window from the units of the
decoded data, which also covers PET without a valid SUV scale. The mode deleted
its callback, and its protocol no longer names a window for the PET.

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

An edit to the patient weight or the injected dose can change the units of a
series. When it does, the window of that PET layer resets. The CT and the
position of the pane stay as they were.

## Check the projection in TMTV

Drag a crosshair slab handle. By default the slab shows the highest value
along each ray. If your protocol selects a different projection, the handle
keeps that choice. In a TMTV fusion pane the handle changes the CT slab.
The PET overlay stays on its selected slice.

In the tall PET maximum intensity projection (MIP), each wheel step rotates
the view by five degrees. During continuous rotation the GPU can draw an
oblique preview with fewer samples per ray. Pause at the angle you want to
compare. The viewer redraws it at full quality without another wheel step.
Check both the motion and the final image on the screen sizes your readers use.

## SUV is calculated or refused

A PET series is scaled as a whole. If a value needed for SUV is missing or zero,
the viewer drops the scale and shows the stored units instead of an incorrect
SUV. The calculation supports the `START` decay correction. A series with
`ADMIN` or `NONE` stays in its original units. In 3.14 it was scaled as if it
used `START`, so the numbers for those series will change. Stored SUV that was
normalized by something other than body weight is no longer labeled as body
weight SUV. The definitions are in [DICOM PS3.3 C.8.9](https://dicom.nema.org/medical/dicom/current/output/chtml/part03/sect_C.8.9.html)
and the
[QIBA SUV calculation](https://qibawiki.rsna.org/images/8/86/SUV_vendorneutral_pseudocode_20180626_DAC.pdf).

## TMTV thresholds name their units

The rectangle threshold compares voxels with limits that have a unit. For the
`range` strategy the unit is `'SUV'` or `'native'`, and switching it clears the
limits so that an SUV limit is never applied to raw counts. For `roi_stat` the
weight is a fraction from 0 to 1 of the highest value in the selected
rectangles. The tool also refuses to write to a segment that the active pane
cannot edit.

## Local drawings and loaded measurements

OHIF keeps a new drawing on its source series by default. In 3.14 a
volume pane showed every annotation in the same frame of reference, so a Length
on the CT also appeared on the PET. The PET/CT protocol of TMTV asks for that
behavior explicitly.

```ts title="extensions/tmtv/src/utils/hpViewports.ts"
export const petCtPaneDisplay: AppTypes.ViewportGrid.PaneDisplay = {
  scope: { annotation: { ohifEligible: true, dimensionGroup: 'same' } },
};
```

Each CT, PET and fusion pane of the protocol sets `display: petCtPaneDisplay`.
If your own fusion protocol should share measurements, add the same setting.
If it should keep new drawings separate, leave the default in place.

When you open a structured report, only the selected pane shows the review.
After **Load**, the same measurement can appear on both CT and PET when the
series share a frame of reference. Move each pane to the slice through the
finding. Switching between those panes keeps the measurement in the
Measurements panel. Loading leaves each pane at its current slice. Select
the measurement row to move the active pane to the finding’s physical position.

An ellipse on a fusion pane measures the PET and not the CT underneath, through
the `fusionPETMeasurementTargets` configuration that `@ohif/extension-tmtv`
exports. Check a custom fusion tool group against it.

## Dimension groups replace time points

A 4D series can be split by time, by b-value or by another attribute, so OHIF
now calls each volume a dimension group. The numbers start at 1. Stepping to
another group can leave the slice on screen unchanged.

| Export | 3.14 | 3.15 |
| --- | --- | --- |
| Column names | `Time Point 0` to `Time Point N-1` | `Dimension Group 1` to `Dimension Group N` |
| Time of each group | Not included | A `Frame Reference Time (ms)` row when the series records one |
| Values of a segmentation | All segments together | One block for each segment |
| Mask on another grid | Not checked | Reported and left out |

A labelmap can apply to every group or to each one. The option is
`dimensionGroupScope` with the values `'all'` and `'each'`, and it replaces
`timePointScope`. The kinetic chart and the export need a mask that applies to
every group.

## CSV files are escaped

The measurement, segmentation, TMTV and 4D reports share one writer. It quotes
commas, quotes and line breaks, leaves missing values empty, and puts an
apostrophe in front of text that a spreadsheet would run as a formula. Read the
files with a CSV parser. A script that splits lines on commas misreads a quoted
label.

## Calibration and playback

- Calibration works on an image shown as it was acquired. A reformatted plane
  keeps the spacing of its volume, even when it lines up with an acquired image.
  The toolbar button explains why it is unavailable there.
- The image handler carries `FrameTime` in milliseconds, and playback uses
  frames per second. Code that passed one as the other has to convert it.
- Panes that follow the same 4D series play together. The preclinical 4D mode
  waits until every group has loaded before it starts, because a group that is
  still loading has nothing to draw.
- The dynamic volume extension no longer raises the Cornerstone cache to 5 GB.
  The default is 3 GB. Set `maxCacheSize`, in bytes, in the site configuration
  if your 4D studies need more.
