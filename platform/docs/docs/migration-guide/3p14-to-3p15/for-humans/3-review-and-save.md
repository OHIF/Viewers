---
id: review-and-save
sidebar_position: 3
title: Review, load and save
summary: How OHIF 3.15 opens imported SEG, RTSTRUCT, and measurement SR objects for read-only review, what Close and Load do, how working revisions are saved, and what to test before rollout.
---

import Screenshots, { BeforeAfter } from '@site/src/components/Screenshots';

# Review, load and save

In OHIF 3.14, clicking a segmentation or structured report in the study browser
often interrupted you right away with a hydration prompt—and accepting it
immediately turned the stored object into editable state.

In OHIF 3.15, inspection comes first. Imported findings open **read-only** on
top of their referenced images so users can look them over without changing
anything. From there, they either click **Close** to return to what they were
viewing or **Load** to bring the findings into the active session. Even after
editing, the original stored object remains untouched.

## Reviewing imported findings

SEGs, RTSTRUCTs, and measurement SRs all follow the same opening flow. OHIF
locates the referenced image series, displays it in the viewport where the user
opened the derived object, and overlays the findings in read-only mode (editing
tools are disabled during review).

**RTSTRUCT**

<BeforeAfter>

[![OHIF 3.14 asks "Do you want to open this Segmentation?" for an RTSTRUCT](../../../assets/img/migration-3p15/rt-open-before.webp)](../../../assets/img/migration-3p15/rt-open-before.webp)

[![OHIF 3.15 shows the RTSTRUCT read-only, with a lock, Load and Close in the corner](../../../assets/img/migration-3p15/rt-open-after.webp)](../../../assets/img/migration-3p15/rt-open-after.webp)

</BeforeAfter>

**Measurement SR**

<BeforeAfter>

[![OHIF 3.14 asks whether to continue tracking measurements; the Measurements panel is empty](../../../assets/img/migration-3p15/sr-open-before.webp)](../../../assets/img/migration-3p15/sr-open-before.webp)
The Measurements panel stays empty until the user accepts.

[![OHIF 3.15 shows the SR read-only, with a lock, Load and Close in the corner; the Measurements panel lists both measurements](../../../assets/img/migration-3p15/sr-open-after.webp)](../../../assets/img/migration-3p15/sr-open-after.webp)
The panel lists the stored measurements during the review.

</BeforeAfter>

- **Close** exits the review and restores whatever the viewport was showing
  before, right back to the slice the user left off on.
- **Load** exits the review and keeps the findings in the session, displaying
  them across every viewport showing compatible images. If a viewport was
  already locked before review, it stays locked—even in modes that normally
  permit editing.

**Close** in practice, starting from slice 31 of another series:

<Screenshots>

[![Reconstruction 2 at slice 31](../../../assets/img/migration-3p15/close-1.webp)](../../../assets/img/migration-3p15/close-1.webp)
**Start:** the user is on slice 31 of Recon 2.

[![The segmentation under review on Reconstruction 3](../../../assets/img/migration-3p15/close-2.webp)](../../../assets/img/migration-3p15/close-2.webp)
**Review:** opening the SEG switches to Recon 3, the series it references.

[![Reconstruction 2 at slice 31 again](../../../assets/img/migration-3p15/close-3.webp)](../../../assets/img/migration-3p15/close-3.webp)
**Close:** the viewport returns to slice 31 of Recon 2.

</Screenshots>

**Load**, with a second reconstruction of the same scan alongside:

<Screenshots>

[![During review only the left viewport shows the segmentation](../../../assets/img/migration-3p15/review-one-pane.webp)](../../../assets/img/migration-3p15/review-one-pane.webp)
During review, only the viewport that opened the SEG shows it.

[![After Load both viewports show the segmentation](../../../assets/img/migration-3p15/load-after.webp)](../../../assets/img/migration-3p15/load-after.webp)
After **Load**, both reconstructions show it.

</Screenshots>

A few helpful guardrails are built in:

- If a derived object could match more than one series in the study, OHIF asks
  the user which series to use instead of silently picking the first one.
- If the referenced images aren't in the study, OHIF shows a notification and
  leaves the viewport on the series it already had.
- Opening findings inside an existing MPR layout shows the review only in the
  selected plane. By contrast, if you open findings in a single viewport and
  then switch that viewport to MPR, all of the new planes inherit the review
  and **Close** dismisses them together.

<Screenshots>

[![A notification says no compatible source is available for the requested findings](../../../assets/img/migration-3p15/missing-images.webp)](../../../assets/img/migration-3p15/missing-images.webp)
The series that the SEG references is missing from this study.

[![A segmentation under review in axial, sagittal and coronal views](../../../assets/img/migration-3p15/mpr-review.webp)](../../../assets/img/migration-3p15/mpr-review.webp)
A SEG under review, then switched to MPR.

</Screenshots>

By default, reviews stay scoped to the viewport where they were opened. If a
custom workflow wants findings to appear across every compatible viewport right
away, pass `share: 'compatible'` to `viewportGridService.open`:

```ts
const { viewportGridService } = servicesManager.services;

// A second reader's segmentation, scoped to this viewport only.
await viewportGridService.open(viewportId, segId, { share: 'pane' });

// A lesion segmentation that should follow the user across the layout.
await viewportGridService.open(viewportId, segId, { share: 'compatible' });
```

## Loading and editing a working revision

Once **Load** completes, the read-only badge and its **Load / Close** actions
disappear. What happens next depends on the mode:

- In **Basic Viewer**, a loaded SEG or RTSTRUCT stays locked—users can inspect
  and step through its findings without risking accidental edits.
- In **Segmentation** mode (or any mode that enables editing), modifying a
  loaded object creates a **working revision** with its own identity.

The segmentation panel names the object the revision came from and says whether
it has unsaved changes. Here, a brush stroke has just been added to the liver:

[![Segmentation mode with an edited liver segment; the panel reads Loaded from Segmentation, Unsaved changes](../../../assets/img/migration-3p15/working-copy.webp)](../../../assets/img/migration-3p15/working-copy.webp)

That working revision is completely separate from the original stored DICOM
object. The original stays in the study browser and can even be opened alongside
your revision for comparison. Revisions belong to the reading session: they
survive layout changes and even temporarily opening another study, and they
clear when the user discards them, saves and closes them, or leaves the viewer.

If an individual finding is locked or the active viewport is view-only, OHIF
blocks the edit and surfaces the reason to the user.

### Tracking measurements alongside a report

If you draw a Length and start tracking it before you load an SR, the
Measurements panel lists it under **Measurements not in this report** after
**Load**. The report's **Save**, **Delete** and **CSV** actions apply to its
own findings. The CSV includes findings you hid with the eye control.

Saving the report leaves your separate drawing unsaved. If you delete the
drawing and choose **Undo**, OHIF restores its previous save status. The
viewer warns before you leave with unsaved tracked drawings. Reopening a
saved SR in the same session resumes the existing revision without duplicating
the findings.

:::note RTSTRUCT specifics
When opening an RTSTRUCT, OHIF warns if it contains `POINT` or `OPEN_NONPLANAR`
contours, which aren't rendered on screen. They are still preserved verbatim
when exporting. If you modify a structure's contour geometry, OHIF clears its
stored volume and creation date and changes an automatic generation type to
semiautomatic, since the original metadata no longer describes the edited
shape.
:::

:::note RTSTRUCT colors can change
3.15 gives each structure the color stored for it in the RTSTRUCT. When a file
listed a structure without contours, 3.14 skipped it and shifted the colors of
the structures after it. In the RTSTRUCT screenshots above, the file stores
Skin as magenta, which is what 3.15 draws.
:::

## Saving revisions

A revision is only considered saved once the server confirms that the new DICOM
instance was stored. Until that confirmation arrives, OHIF treats the revision
as having unsaved changes and warns before navigating away.

Keep these details in mind when testing or building save workflows:

- **Downloads don't count as saves.** Exporting a file locally downloads it
  without adding a new row to the study browser (a deliberate change from 3.14)
  and leaves the revision marked unsaved. The same holds for studies loaded from
  local files, since there is no server to confirm storage.

<BeforeAfter>

[![OHIF 3.14 after a download: a second SEG row, and the viewport has switched to it](../../../assets/img/migration-3p15/download-before.webp)](../../../assets/img/migration-3p15/download-before.webp)
Downloading a SEG adds a second row and opens it, with its prompt.

[![OHIF 3.15 after a download: one SEG row, and the viewport is unchanged](../../../assets/img/migration-3p15/download-after.webp)](../../../assets/img/migration-3p15/download-after.webp)
The study browser and the viewport stay as they were.

</BeforeAfter>

- **Edits during an in-flight save stay dirty.** If a user keeps editing while a
  store request is still running, those newer edits remain unsaved even after
  the earlier store succeeds.
- **Measurement SR saves need the original report.** When saving an edited
  measurement report, OHIF pulls patient, study, and observer context from the
  original SR—keep it available until the store completes.
- **Overlapping segments.** When segments overlap in ways a single label per
  voxel can't encode, OHIF writes them out as binary segmentation frames.

## Keeping a viewport read-only

Locking down a read-only mode takes two pieces working together (plus per-pane
collection access if you want to hide specific findings): hiding the editing UI
in the panels and turning off editing on the viewport pane itself.

```ts
customizationService.setCustomizations({
  'panelSegmentation.disableEditing': { $set: true },
  'panelMeasurement.disableEditing': { $set: true },
});

const viewportOptions = {
  viewportType: 'planar',
  toolGroupId: 'default',
  display: { editing: false },
};
```

Put the customization call in your mode's `onModeEnter`, and place
`display: { editing: false }` in `viewportOptions` inside your hanging
protocol. You need both: disabling panel buttons alone will not stop keyboard
shortcuts or direct commands from editing findings.

Apply `display: { editing: false }` to each layout pane that should stay
view-only. Once set on a layout, that lock persists across series changes,
**Load**, and **Close**.

:::tip Checking whether a viewport is permanently locked
During a read-only review, even a normally editable viewport temporarily reports
`display.editing: false` in its current assignment. Use
`grid.isLocked(viewportId)` when you want to know whether the viewport itself is
configured as view-only.
:::

## Test on copies of real studies

If you only have time to test one part of the upgrade deeply, focus on saving
and reopening. Always run these checks on **copies** of production studies, and
compare each reopened object against both the original and your edits:

1. **Complex SEGs:** Test a segmentation with overlapping segments and one with
   a segment number above 255.
2. **Multiple revisions in one series:** Save or open a series containing
   several revisions, and verify each row in the study browser opens its own
   content.
3. **RTSTRUCT with point contours:** Confirm that names, colors, geometry,
   image references, and unrendered point contours all round-trip cleanly.
4. **Multi-series measurement SR:** Verify an SR whose measurements span two
   different series.
5. **Failure and race cases:** Simulate a failed store—and try making another
   edit while a store is in flight—to verify that OHIF still warns about unsaved
   work.
