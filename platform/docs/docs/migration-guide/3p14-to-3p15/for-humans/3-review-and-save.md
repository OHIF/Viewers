---
id: review-and-save
sidebar_position: 3
title: Review, load and save
summary: How OHIF 3.15 opens an imported SEG, RTSTRUCT or measurement SR for read-only review, what Close and Load do, how a revision is saved, and what to test before readers depend on it.
---

# Review, load and save

In 3.14 the viewer could ask whether to load a segmentation as soon as you
opened it. In 3.15 you can inspect the findings on the referenced images first.
Choose **Close** to go back or **Load** to keep them in the session. Editing
leaves the stored object unchanged.

## Review

A SEG, an RTSTRUCT and a measurement SR all open the same way. The viewer finds
the images that the object references, shows them in the pane where the reader
opened it, and draws the findings on top. The findings are read-only and the
tools cannot change them.

- **Close** ends the review and restores what the pane showed before, at the slice
  where the reader left it.
- **Load** ends the review and keeps the findings in the session. They then show in
  every pane with matching images. A pane that was locked before the review stays
  locked, even in a mode that normally allows editing.

If the object references more than one candidate series, the viewer asks which
one to use instead of choosing the first. If the referenced images are not in
the study, the pane says so.

Opening findings in an existing MPR layout shows them only in the selected
plane. If you open them first and then switch that pane to MPR, its new planes
carry the same review. **Close** dismisses them together. A mode or an extension
can request that every matching pane show findings from the start with
`share: 'compatible'`.

```ts
const { viewportGridService } = servicesManager.services;

// A second reader's segmentation, for this pane only.
await viewportGridService.open(viewportId, segId, { share: 'pane' });

// A lesion segmentation that should follow the reader across the layout.
await viewportGridService.open(viewportId, segId, { share: 'compatible' });
```

## Load and edit

After a successful load the read-only badge and its buttons disappear. In
the Basic Viewer a loaded SEG or RTSTRUCT stays locked. You can step through
its findings. In Segmentation mode you can also paint or draw on a working
copy.

An edit changes a revision with its own identity. The stored object stays in the
study browser and can be opened again next to the revision. A revision is part of
the reading session. It survives a layout change and a visit to another study, and
it ends when the reader discards it, saves and closes it, or leaves the viewer.

A single finding can also refuse an edit, because it is locked or its pane is
view-only. The viewer explains the reason when that happens.

For an RTSTRUCT, the viewer warns about POINT and OPEN_NONPLANAR contours,
which it does not draw. They are kept and written back on export. Editing the
shape of a structure drops its stored volume and date and marks an automatic
structure as semiautomatic, because those values no longer describe it.

## Save

A save is finished when the server confirms the stored instance. Until then the
revision counts as unsaved, and the viewer asks before a reader leaves.

- A download writes a file and leaves the revision unsaved. The file does not
  appear in the study browser, which is a change from 3.14. The same applies to
  studies opened from local files, because there is no server to confirm them.
- An edit made while a save is running stays unsaved, even if that save succeeds.
- Saving a measurement report needs the original report, since it supplies the
  patient, study and observer context. Keep it available until the save is done.
- Segments that overlap are written as binary frames when a single label for
  each voxel cannot represent them.

## Keep a pane reading-only

Three settings work together. The customization hides the editing controls, the
pane refuses edits, and the collection says which findings are visible at all.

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

The first block belongs in the `onModeEnter` of the mode. The second is the
`viewportOptions` of a pane in a hanging protocol. Use both, because a panel
setting alone does not stop a keyboard shortcut or a command.

Set the restriction on the pane in each layout where it applies. It stays in
effect when a reader changes series, loads findings or closes a review. During
a review, even an editable pane can show `display.editing: false` on its current
assignment. Use `grid.isLocked(viewportId)` to check whether the pane itself
is view-only.

## Test on copies of real studies

Saving and reopening is the part to test hardest. Work on copies, and compare
the reopened object with the original as well as with your edits.

1. A SEG with overlapping segments, and one with a segment number above 255.
2. A series with several revisions. Open each one and confirm that it shows its
   own content.
3. An RTSTRUCT with point contours. Compare geometry and image references as
   well as names and colors.
4. A measurement report with findings on two series.
5. A store that fails, and an edit made while a store is running. Confirm that
   the viewer still warns about unsaved work.
