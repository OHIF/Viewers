---
id: index
sidebar_position: 1
sidebar_label: For humans
title: What changes in OHIF 3.15
summary: What users and developers will notice in OHIF 3.15, why the core architecture changed, and which decisions to make before upgrading from 3.14.
---

import DocCardList from '@theme/DocCardList';
import { BeforeAfter } from '@site/src/components/Screenshots';

# What changes in OHIF 3.15

OHIF 3.15 moves the viewer onto Cornerstone 6. Beyond the rendering upgrade,
this release cleans up several long-standing architectural knots: multiple
incompatible image viewports, competing display-set splitters, and hydration
prompts that mutated imported objects in place.

This guide is for the engineers, product owners, and clinical leads planning
the upgrade. It explains what your users will actually see on screen, why the
underlying services changed, and which product decisions you need to settle
before changing code.

- Maintaining a mode, extension, or plugin? Jump to the
  [3.14 vs. 3.15 service API guide](./5-services.md) to see what was removed,
  what replaced it, and why.
- Ready to execute the upgrade? Hand the
  [coding-agent guide](../for-agents/index.md) (plus your decisions from below)
  to your migration workflow.

## What your users will notice

Even if you ship only the built-in modes, clinicians and reviewers will see a
few workflow changes right away. In every table and screenshot in this guide,
**Before** is OHIF 3.14 and **After** is OHIF 3.15. Click a screenshot to open it
at full size.

Opening a segmentation:

<BeforeAfter>

[![OHIF 3.14 asks "Do you want to open this Segmentation?" over the CT](../../../assets/img/migration-3p15/seg-open-before.webp)](../../../assets/img/migration-3p15/seg-open-before.webp)
A prompt covers the top of the viewport until the user answers.

[![OHIF 3.15 shows the segmentation read-only, with a lock, Load and Close in the corner of the viewport](../../../assets/img/migration-3p15/seg-open-after.webp)](../../../assets/img/migration-3p15/seg-open-after.webp)
The SEG opens read-only, with a lock, **Load** and **Close** (×) in the corner.

</BeforeAfter>

Loading it with two matching series side by side:

<BeforeAfter>

[![In OHIF 3.14 the loaded segmentation shows only in the left viewport](../../../assets/img/migration-3p15/load-before.webp)](../../../assets/img/migration-3p15/load-before.webp)
Only the viewport that opened the SEG shows it.

[![In OHIF 3.15 the loaded segmentation shows in both viewports](../../../assets/img/migration-3p15/load-after.webp)](../../../assets/img/migration-3p15/load-after.webp)
Both reconstructions show it.

</BeforeAfter>


| When a user... | Before | After |
| --- | --- | --- |
| Opens a SEG or RTSTRUCT | The viewport switched to a dedicated SEG/RT viewport and prompted whether to hydrate it. | The findings open read-only on top of their referenced images in the current viewport. Clicking **Close** restores whatever series was there before. |
| Wants to keep working with an imported finding | Accepting the prompt hydrated the object and immediately turned it editable. | Clicking **Load** brings the findings into the session across every viewport showing matching images. Modes that allow editing let users modify a working copy while leaving the stored original untouched. |
| Opens a measurement SR | A preview banner asked whether to track the measurements. | Measurements open read-only on their referenced images so the user can step through them first, then click **Load** to carry them into the session. |
| Switches a series into MPR | The stack viewport was torn down and replaced by volume viewports. | The same planar viewport switches planes in place without replacing the viewport. |
| Leaves the viewer with unsaved edits | Only the measurement-tracking workflow warned before discarding work. | The viewer warns before discarding unsaved edits to imported findings as well. |
| Downloads a report or segmentation | The downloaded object also showed up in the study browser. | The file downloads cleanly and nothing is added to the study browser. Any in-session edits still count as unsaved. |
| Views PET in TMTV mode | A fixed window/level preset was applied whenever SUV was available. | Cornerstone chooses the initial window from the decoded data's actual units. |
| Exports a 4D CSV report | Columns were labeled `Time Point 0`, `Time Point 1`, and so on. | Columns are labeled `Dimension Group 1`, `Dimension Group 2`, and so on. |

:::tip Brief your clinical users ahead of rollout
If your team regularly opens saved segmentations, RTSTRUCTs, or measurement
SRs, give them a quick walkthrough of the new **Review → Close / Load** flow
and how saved revisions appear alongside originals in the study browser.
:::

## Why the architecture changed

Four shifts drive almost every breaking change in 3.15:

- **One viewport for images.** In 3.14, the same CT could end up in a stack
  viewport, a volume viewport, a SEG viewport, or a tracked viewport—each with
  its own lifecycle and cleanup logic. In 3.15, a single Cornerstone host
  renders acquired slices, MPR, fusion, and overlaid findings. See
  [One viewport for images](./1-image-panes.md).
- **One source of truth for display sets.** Previously, SOP class handlers
  grouped series into display sets themselves, so two extensions could disagree
  on how to split the same series—and a backend couldn't reproduce the grouping.
  In 3.15, declarative split rules create every display set, and extensions only
  attach their own metadata and loaders. See
  [Display sets and their owners](./2-display-sets.md).
- **Non-destructive review and revisions.** Imported segmentations, contours,
  and reports are treated as immutable records. Reviewing them doesn't alter
  them, and editing creates a separate working revision with its own identity
  and save state. See [Review, load and save](./3-review-and-save.md).
- **Explicit units for quantitative tools.** PET windowing, TMTV thresholds,
  and 4D exports now declare their units explicitly instead of silently guessing
  or applying SUV scaling to incompatible decay-correction modes. See
  [PET, 4D and playback](./4-pet-4d-and-playback.md).

## Decisions to settle first

Codemods and coding agents can rename imports and rewrite service calls, but
they can't make product calls for your deployment. Write down your answers to
these seven questions before starting the code migration—the agent guide will
ask for them.

1. **Who is allowed to edit imported findings?**
   Basic Viewer turns segmentation editing off via
   `panelSegmentation.disableEditing`, so a loaded SEG or RTSTRUCT can be
   inspected but stays locked. Segmentation mode allows editing, and measurement
   reports are editable unless you set `panelMeasurement.disableEditing`. For a
   strictly read-only mode, also set `editing: false` on its viewport panes so
   keyboard shortcuts and commands are blocked too—not just panel buttons.

2. **Should an opened SEG, RTSTRUCT, or SR stay in one viewport or appear everywhere?**
   By default, a review shows only in the viewport where the user opened it, and
   clicking **Load** shares it across all viewports displaying compatible
   images. If a custom workflow expects findings to show across every matching
   viewport immediately on open, call `open` with `share: 'compatible'`.

3. **Should new measurements cross series (for example, CT onto PET)?**
   By default, a Length drawn on a CT belongs only to that CT series. The TMTV
   hanging protocol explicitly widens its annotation scope so the same
   measurement appears on the PET too. If you have a custom fusion layout, decide
   whether to opt into that wider scope or keep drawings per-series.

4. **Where should saved revisions live?**
   In 3.15, a save only counts as saved once the server confirms the stored
   instance. Decide which server receives saves and whether new revisions should
   append to the original series or create a new one.

5. **How should the viewer behave on machines without a GPU?**
   With `renderBackend: 'auto'`, planar viewports automatically fall back to CPU
   rendering (including MPR, fusion, and labelmaps), while 3D viewports still
   require WebGL. Decide whether to keep `showCPUFallbackMessage` enabled so
   users know why a workstation feels slower than usual.

   Old rendering options stop the viewer at startup, with a message that names
   each replacement:

   [![OHIF 3.15 startup message: The viewer could not start, followed by the renamed rendering options](../../../assets/img/migration-3p15/old-config.webp)](../../../assets/img/migration-3p15/old-config.webp)

6. **Do external scripts or pipelines parse your CSV exports?**
   4D report columns were renamed to 1-based `Dimension Group` labels, and CSV
   cells are now properly quoted and escaped. Track down any spreadsheets,
   scripts, or downstream tools that parse OHIF exports so they aren't broken by
   the format cleanup.

7. **How will you coordinate plugin releases?**
   Extensions and modes built for OHIF 3.14 are not binary-compatible with 3.15.
   Plan to rebuild every runtime plugin and deploy them alongside the upgraded
   viewer in a single release.

## Planning the rollout

1. **Take an inventory.** List every mode, extension, data source, config file,
   and customization module your deployment loads. The agent guide starts with
   an [inventory step](../for-agents/index.md#1-take-an-inventory) you can
   review first.
2. **Migrate on a branch and keep a rollback path.** Keep your working 3.14
   build and configuration ready while you validate 3.15.
3. **Test on copies of real studies.** Compare 3.14 and 3.15 side by side on
   representative data: a PET/CT study, a 4D series, a study with multiple SEG
   revisions, an RTSTRUCT, and a measurement SR.
4. **Have real users sign off on save/reopen.** Ask someone from each clinical
   workflow to test saving a revision and reopening it—that's where subtle
   expectations show up fastest.
5. **Ship viewer and plugins together.** Roll out the 3.15 host and all rebuilt
   plugins in one coordinated step.

<DocCardList />
