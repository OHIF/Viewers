---
id: review-and-save
sidebar_position: 3
title: Review, load and save
summary: How OHIF 3.15 opens imported SEG, RTSTRUCT, and measurement SR objects for read-only review, what Close and Load do, how working revisions are saved, and what to test before rollout.
---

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

- **Close** exits the review and restores whatever the viewport was showing
  before, right back to the slice the user left off on.
- **Load** exits the review and keeps the findings in the session, displaying
  them across every viewport showing compatible images. If a viewport was
  already locked before review, it stays locked—even in modes that normally
  permit editing.

A few helpful guardrails are built in:

- If a derived object could match more than one series in the study, OHIF asks
  the user which series to use instead of silently picking the first one.
- If the referenced images aren't present in the study, the viewport shows a
  clear message explaining why the findings can't be overlaid.
- Opening findings inside an existing MPR layout shows the review only in the
  selected plane. By contrast, if you open findings in a single viewport and
  then switch that viewport to MPR, all of the new planes inherit the review
  and **Close** dismisses them together.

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

That working revision is completely separate from the original stored DICOM
object. The original stays in the study browser and can even be opened alongside
your revision for comparison. Revisions belong to the reading session: they
survive layout changes and even temporarily opening another study, and they
clear when the user discards them, saves and closes them, or leaves the viewer.

If an individual finding is locked or the active viewport is view-only, OHIF
blocks the edit and surfaces the reason to the user.

:::note RTSTRUCT specifics
When opening an RTSTRUCT, OHIF warns if it contains `POINT` or `OPEN_NONPLANAR`
contours, which aren't rendered on screen. They are still preserved verbatim
when exporting. If you modify a structure's contour geometry, OHIF clears its
stored volume and creation date and changes an automatic generation type to
semiautomatic, since the original metadata no longer describes the edited
shape.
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
