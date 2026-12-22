---
id: index
sidebar_position: 1
sidebar_label: For humans
title: What changes in OHIF 3.15
summary: What readers will notice after the upgrade from OHIF 3.14 to 3.15, the reason behind each structural change, the decisions to settle first, and how to roll it out.
---

import DocCardList from '@theme/DocCardList';

# What changes in OHIF 3.15

OHIF 3.15 replaces the viewport layer of 3.14 with Cornerstone 6 and rebuilds
the parts of OHIF that sat on top of it. This guide is for the people who run,
configure and plan the viewer. It covers what readers will see, why the change
was made, and which choices belong to you and not to a script. The edits
themselves are in the [guide for coding agents](../for-agents/index.md).

## What your readers will notice

| When a reader | In 3.14 | In 3.15 |
| --- | --- | --- |
| Opens a SEG or RTSTRUCT | The pane switched to a dedicated viewport and asked whether to open the segmentation | The findings draw on the images they reference, read-only, in the pane where they were opened. **Close** brings back the series that was there before. |
| Wants to go on working with an imported finding | Answering the prompt turned the loaded object into the editable one | **Load** keeps the findings in the session and shows them in every pane with matching images. Where the mode allows editing the reader can change them, and the stored original stays as it was. |
| Opens a measurement SR | A preview asked whether to continue tracking the measurements | The findings open read-only on their images. The reader steps through them, and presses **Load** to continue from them. |
| Turns a series into an MPR | A stack viewport was replaced by volume viewports | The same planar viewport draws the new plane |
| Leaves with unsaved edits | Only the measurement tracking workflow asked about them | The viewer asks before it discards edits to imported findings |
| Downloads a report or segmentation | The object also appeared in the study browser | The file is downloaded and nothing else changes. The edits still count as unsaved. |
| Reads PET in the TMTV mode | A fixed window applied when SUV was available | Cornerstone picks the first window from the units of the decoded data |
| Exports a 4D report | Columns were named `Time Point 0`, `Time Point 1` and so on | Columns are named `Dimension Group 1`, `Dimension Group 2` and so on |

Show readers who work with imported segmentations or reports how to close a
review, load findings and reopen a saved revision.

## Why the pieces moved

**One viewport for images.** A CT in 3.14 could sit in a stack viewport, a
volume viewport, a SEG viewport or the tracking viewport, and each one had its
own loading and cleanup. Now the Cornerstone host draws acquired images, MPR,
fusion and findings. See [One viewport for images](./1-image-panes.md).

**One way to make display sets.** Extensions used to build display sets
themselves, so two extensions could disagree about a series. In 3.15 the split
rules make every display set and an extension only adds its own fields. See
[Display sets and their owners](./2-display-sets.md).

**Findings with an original and a revision.** An imported object is a record.
Editing it creates a revision with its own identity and its own save state. See
[Review, load and save](./3-review-and-save.md).

**Numbers with explicit units.** PET windows, thresholds and exports state
which units they use, and the viewer refuses to guess. See
[PET, 4D and playback](./4-pet-4d-and-playback.md).

## Decisions to settle first

A coding agent can rename settings and replace calls. It cannot decide the
following for your site. Write the answers down before the work starts, because
the agent guide asks for them.

1. **Who may edit imported findings?** The Basic Viewer turns segmentation
   editing off with `panelSegmentation.disableEditing`. A SEG or RTSTRUCT can
   still be loaded there, and it stays locked. The Segmentation mode allows
   editing. Measurement reports can be edited unless you set
   `panelMeasurement.disableEditing`. A reading-only mode should also set
   `editing: false` on its panes, because hiding a button does not stop a
   command.
2. **Where should an opened SEG, RTSTRUCT or SR appear?** During the review it
   shows in the pane where it was opened, and after **Load** in every pane with
   matching images. Code that opens findings can ask for `share: 'compatible'` to
   show them everywhere from the start. Decide which of your workflows want that.
3. **Should a measurement cross series?** A Length drawn on the CT belongs to
   the CT. The TMTV layout widens this so the same annotation appears on the
   PET. A custom fusion layout has to ask for it.
4. **Where do saved revisions go?** A save counts only after the server
   confirms the stored instance. Choose the destination, and decide whether a
   revision joins the original series or starts a new one.
5. **What should happen without a GPU?** `renderBackend: 'auto'` falls back to
   the CPU for planar panes, and `showCPUFallbackMessage` tells the reader.
   3D panes still need WebGL.
6. **Who reads your exports?** The 4D columns were renamed, and CSV cells are
   now quoted and escaped. Find the scripts and spreadsheets that parse them.
7. **When do plugins switch?** A plugin built for 3.14 will not work in 3.15.
   Rebuild every plugin and release it together with the viewer.

## Plan the rollout

1. List the modes, extensions, data sources, configuration files and
   customization modules that your deployment loads. The agent guide starts
   with an [inventory](../for-agents/index.md#1-take-an-inventory) you can
   review.
2. Migrate on a branch. Keep the 3.14 build and its configuration available
   for a rollback.
3. Compare both versions on copies of representative studies. Include one PET/CT,
   one 4D series, one study with several SEG revisions, one RTSTRUCT and one
   measurement report.
4. Ask a reader from each workflow to check the result. Saving and reopening
   deserves the most attention.
5. Release the viewer and the rebuilt plugins in one step.

<DocCardList />
