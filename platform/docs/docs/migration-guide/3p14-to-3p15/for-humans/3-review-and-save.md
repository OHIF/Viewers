---
id: review-and-save
sidebar_position: 3
title: Open, load and save
summary: In OHIF 3.15 a saved SEG, RTSTRUCT or measurement SR opens read-only. Close brings back the earlier series, Load unlocks the same object, and a save stores a new DICOM instance. This page shows each step and what to test.
---

import Screenshots, { BeforeAfter } from '@site/src/components/Screenshots';

# Open, load and save

In OHIF 3.14, the viewer asked a question each time the user opened a saved segmentation
or report.

In OHIF 3.15, it opens read-only and asks nothing. **Close** puts it away. **Load** keeps
it, and the user can work with it.

<BeforeAfter wide>

[![OHIF 3.14 asks "Do you want to open this Segmentation?" when a SEG opens, and after Yes the SEG shows only in the left of two viewports](../../../assets/img/migration-3p15/diagram-open-load-close-before.svg)](../../../assets/img/migration-3p15/diagram-open-load-close-before.svg)
The viewer asks first, and with two series side by side only the viewport that opened the
SEG shows it.

[![OHIF 3.15 opens the SEG read-only. Close returns to the earlier series and slice, and Load shows the SEG in both viewports](../../../assets/img/migration-3p15/diagram-open-load-close-after.svg)](../../../assets/img/migration-3p15/diagram-open-load-close-after.svg)
**Close** goes back to the earlier series and slice, and **Load** shows the SEG in every
viewport with matching images.

</BeforeAfter>

## Open

A SEG, an RTSTRUCT and a measurement SR open the same way. OHIF finds the images that the
object belongs to, shows them in the viewport and draws the object on top. While it is
open like this, nothing in that viewport can be edited.

**RTSTRUCT**

<BeforeAfter>

[![OHIF 3.14 asks "Do you want to open this Segmentation?" for an RTSTRUCT](../../../assets/img/migration-3p15/rt-open-before.webp)](../../../assets/img/migration-3p15/rt-open-before.webp)
The prompt covers the top of the viewport.

[![OHIF 3.15 shows the RTSTRUCT read-only, with a lock, Load and Close in the corner](../../../assets/img/migration-3p15/rt-open-after.webp)](../../../assets/img/migration-3p15/rt-open-after.webp)
**Load** and **Close** (×) are in the corner. **Load** is also in the panel.

</BeforeAfter>

**Measurement SR**

<BeforeAfter>

[![OHIF 3.14 asks whether to continue tracking measurements, and the Measurements panel is empty](../../../assets/img/migration-3p15/sr-open-before.webp)](../../../assets/img/migration-3p15/sr-open-before.webp)
The panel stays empty until the user answers.

[![OHIF 3.15 shows the SR read-only, with a lock, Load and Close in the corner, and the Measurements panel lists both measurements](../../../assets/img/migration-3p15/sr-open-after.webp)](../../../assets/img/migration-3p15/sr-open-after.webp)
The panel lists the measurements at once.

</BeforeAfter>

## Close or load

**Close** brings back what the viewport showed before, on the same slice.

<Screenshots>

[![Reconstruction 2 at slice 31](../../../assets/img/migration-3p15/close-1.webp)](../../../assets/img/migration-3p15/close-1.webp)
The user is on slice 31 of Recon 2.

[![The segmentation open read-only on Reconstruction 3](../../../assets/img/migration-3p15/close-2.webp)](../../../assets/img/migration-3p15/close-2.webp)
The SEG opens on Recon 3, the series it belongs to.

[![Reconstruction 2 at slice 31 again](../../../assets/img/migration-3p15/close-3.webp)](../../../assets/img/migration-3p15/close-3.webp)
**Close** returns to slice 31 of Recon 2.

</Screenshots>

**Load** keeps the object for the session. It then shows in every viewport with matching
images, and in viewports that the user opens later.

<Screenshots>

[![Before Load only the left viewport shows the segmentation](../../../assets/img/migration-3p15/review-one-pane.webp)](../../../assets/img/migration-3p15/review-one-pane.webp)
Before **Load**, only the viewport that opened the SEG shows it.

[![After Load both viewports show the segmentation](../../../assets/img/migration-3p15/load-after.webp)](../../../assets/img/migration-3p15/load-after.webp)
After **Load**, both reconstructions show it.

</Screenshots>

A few cases work differently.

- If the object belongs to more than one series, the viewport asks which one to use.
- If its images are not in the study, the viewer says so. The viewport does not change.
- In an MPR layout, it opens in the plane that the user chose. If it was open before the
  user switched to MPR, all three planes show it, and **Close** closes it in all three.

<Screenshots>

[![A notification says that this study has no compatible image series for the selected item](../../../assets/img/migration-3p15/missing-images.webp)](../../../assets/img/migration-3p15/missing-images.webp)
This study does not have the images of the SEG.

[![A read-only segmentation in axial, sagittal and coronal views](../../../assets/img/migration-3p15/mpr-review.webp)](../../../assets/img/migration-3p15/mpr-review.webp)
The SEG was open when the user switched to MPR.

</Screenshots>

Some workflows need the object in every matching viewport at once, before the user loads
it. Open it with `share: 'compatible'`.

```ts
// In this viewport only, which is the default.
await viewportGridService.open(viewportId, segId);

// In every viewport with matching images.
await viewportGridService.open(viewportId, segId, { share: 'compatible' });
```

## Edit what you loaded

**Load** unlocks the object that is already open. After that, it works like a segmentation
or measurement that was made in the viewer. The stored file does not change.

<BeforeAfter wide>

[![In OHIF 3.14 a loaded report was edited to 31 mm, but its row still shows the stored 24 mm. The row of a saved report opens a separate object, and leaving the viewer asks nothing](../../../assets/img/migration-3p15/diagram-edit-and-save-before.svg)](../../../assets/img/migration-3p15/diagram-edit-and-save-before.svg)
The row of the report still shows the stored length, and unsaved edits are lost without a question.

[![In OHIF 3.15 the loaded report and its row show the same edited 31 mm. The row of a saved report opens the same object, and the viewer asks before the user leaves](../../../assets/img/migration-3p15/diagram-edit-and-save-after.svg)](../../../assets/img/migration-3p15/diagram-edit-and-save-after.svg)
The row shows the report with its edits, and the viewer asks before unsaved edits are lost.

</BeforeAfter>

- In **Basic Viewer**, a loaded SEG or RTSTRUCT stays locked. The user can look at it and
  step through it.
- In **Segmentation** mode, and in any mode that allows edits, the user can change it.
- A viewport that was read-only before stays read-only.

If a user loads an SR in a view-only viewport, they can still edit it elsewhere.
In an editable viewport, open the overlay menu. Choose **Load** from the report's
**…** menu. The first viewport stays locked.

Every viewport shows the same object, so an edit appears in all of them. The segmentation
panel says when there is something to save.

A viewport keeps the segmentation that it edits when the user adds or removes an overlay. When
another series replaces the one in the viewport, the brush in Segmentation mode can be off and say
**Select a segmentation**, even if an editable segmentation still shows. Choose the segmentation in
the panel again, or click a segment row.

[![Segmentation mode with a brush stroke on the liver in three viewports, and the panel reads Unsaved changes](../../../assets/img/migration-3p15/segmentation-edits.webp)](../../../assets/img/migration-3p15/segmentation-edits.webp)
The brush stroke was drawn in the left viewport. The other two show it too, and the panel
says **Unsaved changes**.

### Open it again

When the user opens the row again, the loaded object shows, with its edits. The file is not
read a second time. This also applies to a new version saved in the same format.

A conversion has its own row. For example, when you save a labelmap as an RTSTRUCT,
opening that row shows the stored contours.

To get the stored version back, delete the loaded object in the panel and open the row
again. If there are unsaved changes, the viewer asks before it deletes them. OHIF 3.15 does
not show the stored version and the edited one side by side.

### Undo and previews

Strokes, AI masks, contours, measurements and names share one history. **Undo** takes back
what the user saw last. If that is locked now, **Undo** stops there until it is unlocked.

An AI mask shows as a preview first. **Enter** accepts it and **Esc** rejects it, in every
viewport that shows a preview. **Undo** after **Enter** brings the preview back, and the model
does not run again. **Esc** also stops an interpolation that is still
running. It does not in a PET/CT fusion when the mask has a shape for each dimension group. Use
**Undo** there when the result is in.

:::warning An open preview is not saved
A save, an export and the statistics leave it out. A preview stays open when the user selects
another segmentation or goes to another 4D group, and then no viewport shows it. Accept or
reject each preview before you save.
:::

### When an edit is refused

| The viewer says | What to do |
| --- | --- |
| This item is read-only. Load it to make changes. | Choose **Load** |
| Unlock this item before changing it. | Unlock the segment or the measurement |
| Show this item before changing it. | Turn on its eye |
| A mask is still pending in this viewport. | Wait for the AI mask, then accept or reject it |
| This item or its view changed in the meantime, so nothing was applied. | Run the command again. While it was running, the segmentation was edited, the viewport went to another 4D group, or the server confirmed a save. |

An interpolation that fails on its own, for example because its files are missing on the server,
ends without a message. The mask does not change, and the user can try again.

### Segments that touch

`segmentation.overwriteMode` in the site configuration decides which segments lose voxels
under a brush, an eraser, scissors or an AI mask.

| Value | Who can lose voxels |
| --- | --- |
| `'all'`, the default | Every unlocked segment, also a hidden one |
| `'visible'` | Unlocked segments that show in the viewport |
| `'none'` | Only the segment that the user edits. Segments can overlap. |

A locked segment keeps its voxels in every mode.

### Tracked measurements beside a report

In Basic Viewer, a length tracked before loading an SR stays under **Measurements not in
this report**. The report’s **Save**, **Delete** and **CSV** buttons leave it alone.
Save it separately.

In Segmentation mode, open the **Measurement** tab to save or delete a report. With
one loaded report, **Save** includes the other drawings in the selection. With several
reports, choose a report or **Other measurements**. The others keep their unsaved
changes. A drawing already saved with a report stays with it.

**Delete** also asks what to remove if there are several reports, or a report and
other drawings. Removing a report leaves the stored file in the archive.

:::note Contours that the viewer cannot draw
OHIF does not draw the `POINT` and `OPEN_NONPLANAR` contours of an RTSTRUCT. It tells the
user when the file opens, and a save writes them back. When the user changes the
shape of a structure, a save leaves out its old volume and date, and marks an automatic
structure as semiautomatic.

DICOM does not allow such a contour and a hole in one structure. If the user cuts a hole there,
the save stops, names the structure and keeps the edit. Undo or fill the hole, or draw the
contour with the hole in a new structure.

Some files already have both in one structure. Such a file opens, but it cannot be saved or
downloaded, even without an edit or when only another structure changed. The viewer says so when
the file opens. **Undo** does not help, because the conflict is in the file. Ask its source for a
corrected one.

A file can also use the contour type for holes, `CLOSEDPLANAR_XOR`, in a structure without a hole.
If that structure has a point as well, a save writes its outlines as `CLOSED_PLANAR`. The shapes
stay the same.
:::

:::note Colors of an RTSTRUCT
Each structure now has the color that the file gives it. OHIF 3.14 skipped structures
without contours, and the colors after them moved to the wrong structure. In the
screenshots above the file stores Skin as magenta, and 3.15 draws it in magenta.
:::

## Save

A save stores a new DICOM instance, which names the one it was made from. The original
stays in the archive.

A save counts only when the server confirms it. Until then, the viewer asks before the user
leaves. This is true for loaded objects, for tracked measurements and for a segmentation
that was drawn from scratch. A new segmentation with nothing in it does not count.

- **A download is not a save.** The changes still count as unsaved, and the study browser
  gets no new row. The same goes for a study that was opened from local files, because no
  server can confirm the save.
- **Edits during a save stay unsaved.** If the user goes on working while the server is
  busy, the save covers what was there when it started. An interpolation that ends before the
  server answers is unsaved too.
- **Contours that nobody edited** keep their numbers and other attributes. Their points are
  written on the slice with four decimals, so they can differ from the file in the last digits.
  New contours get new numbers, and a link to a removed contour is dropped. If the viewer cannot tell two contours apart,
  it writes both without their own attributes.
- **Segments that overlap** are saved as a binary SEG, because a labelmap SEG has room for
  one segment in each voxel.

<BeforeAfter>

[![OHIF 3.14 after a download, with a second SEG row that the viewport has opened](../../../assets/img/migration-3p15/download-before.webp)](../../../assets/img/migration-3p15/download-before.webp)
A download adds a second row and opens it, with its prompt.

[![OHIF 3.15 after a download, with one SEG row and the same viewport](../../../assets/img/migration-3p15/download-after.webp)](../../../assets/img/migration-3p15/download-after.webp)
The study browser and the viewport stay as they were.

</BeforeAfter>

## Keep a viewport read-only

It takes two settings. One removes the editing controls from the panels. The other stops
every edit in the viewport, also from a shortcut or a command.

```ts
// In onModeEnter of your mode.
customizationService.setCustomizations({
  'panelSegmentation.disableEditing': { $set: true },
  'panelMeasurement.disableEditing': { $set: true },
});

// In each viewport of your hanging protocol.
const viewportOptions = {
  viewportType: 'planar',
  toolGroupId: 'default',
  display: { editing: false },
};
```

The viewport stays read-only when its series changes, and after **Load** and **Close**.

:::tip Is this viewport read-only?
Ask `viewportGridService.isLocked(viewportId)`. Do not test `display.editing`. It is also
`false` for a short time in an ordinary viewport, while something is open read-only.
:::

## Test on copies of real studies

If you test only one thing well, test saving. Work on copies of your studies.

Before you check a save, close the study and open it again. Until then, the new row can show
the loaded object and not the file on the server. Compare the file with the original and with
your edits.

1. **SEG.** Use one with overlapping segments, and one with a segment number above 255.
2. **Several versions.** Use a series with more than one version. Each row must open its
   own version.
3. **RTSTRUCT.** Use one with point contours and one with a hole. Names, colors, shapes and
   image references must all come back.
4. **Measurement SR.** Use one with measurements on two series.
5. **A save that fails.** Stop the server during a save, and edit during another one. The
   viewer must still say that there are unsaved changes.
