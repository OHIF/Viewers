---
id: index
sidebar_position: 2
sidebar_label: For coding agents
title: Run the migration
summary: The sequence a coding agent follows to move an OHIF mode, extension, data source, site configuration or fork from 3.14 to 3.15. Covers the inventory, the tools, the editing order with checkpoints, when to stop and ask, and the final report.
---

# Run the migration

Move one OHIF project from 3.14 to 3.15 and keep its workflows, including saved
measurements, segmentation edits and exports. The
[guide for humans](../for-humans/index.md) gives the reasons and lists the
decisions that belong to the owner. This page is also available as
[plain Markdown](pathname:///llm/migration-guide/3p14-to-3p15/for-agents/index.md),
where the relative links lead to the other Markdown files.

Three rules hold for every step.

- Preserve unrelated changes, and keep the package manager and lockfile that
  the project already uses.
- Import OHIF and Cornerstone packages by their public names. Never add a cast,
  a shim or a private import to bring a removed API back.
- When a name is missing from the [API map](./2-api-map.md), read its type in
  the installed package. Do not guess a replacement from a similar name.

## 1. Take an inventory

Find out what the project contains. One repository can match several rows.

| Look for | You have | Read |
| --- | --- | --- |
| `window.config`, an `app-config.js`, `modesConfiguration` or a `?customization=` JSONC file | Site configuration | [Packages and configuration](./1-packages-and-config.md) |
| The `ohif-mode` keyword in `package.json`, or a `modeFactory` | A mode | [Modes and protocols](./3-modes-and-protocols.md) |
| `getHangingProtocolModule`, or a `hangingProtocols.<id>` customization | A hanging protocol | [Modes and protocols](./3-modes-and-protocols.md#update-hanging-protocols) |
| `getViewportModule` | A custom viewport | [Modes and protocols](./3-modes-and-protocols.md#update-a-custom-viewport) |
| `getSopClassHandlerModule` | A SOP class handler | [Display sets and data sources](./4-display-sets-and-sources.md) |
| `getDataSourcesModule` or `IWebApiDataSource.create` | A data source | [Display sets and data sources](./4-display-sets-and-sources.md#update-a-custom-data-source) |
| `viewportGridService`, `segmentationService` or `measurementService` | Code that fills viewports, or that edits segmentations or measurements | [Viewports, segmentations and reports](./5-panes-and-findings.md) |
| `cornerstoneCacheService` | Code that prepares data for a viewport | [Cornerstone cache service](./2-api-map.md#cornerstone-cache-service) |
| `platform/app/pluginConfig.json` | A checkout or a fork | [Packages and configuration](./1-packages-and-config.md#build-and-check-a-host) |

Search for 3.14 names in the source and configuration you ship. Run the five
searches from the project root and save the output for the final check. In a
fork, narrow the search to the relevant paths, for example by appending
`-- extensions modes platform/app/src platform/app/public/config platform/core/src`
to each command. This excludes the migration guide and the codemods themselves.

```sh
git grep -nE 'sopClassHandlerModule\.stack|viewportModule\.(dicom-(seg|rt|pmap)|cornerstone-tracked)|viewportType: *.(stack|volume)[^3]|hydrateseg|imageLoadStrategy|getPTVOIRange|SRToolGroup|modalityLoadBadge'

git grep -nE 'getDisplaySetsFromSeries|ImageSet|getDisplaySetCache|setDisplaySetMetadataInvalidated|SERIES_METADATA_INVALIDATED|cornerstoneCacheService|dicomLoaderService|utilityModule\.volumeLoader|enableNewSplit|isHydrated'

git grep -nE 'setDisplaySetsForViewport|getNumViewportPanes|setViewportIsReady|publishViewportsReady|onElementEnabled|needsRerendering|getViewportInfo|getViewportOptions|setViewportData|VIEWPORT_VOLUMES_CHANGED|NEW_LAYOUT|getMissingViewport|getActiveViewportOptionByKey|isNextViewport|getViewportAdapter'

git grep -nE 'hydrate(Structured|Secondary|RTS)|promptHydrate|addRawMeasurement|annotationToMeasurement|addMapping\(|matchingCriteria|MeasurementDeletedIndividually|addOrUpdateSegmentation|getRepresentationsForSegmentation|clearSegmentationRepresentations|jumpToSegment(Center|Next)|highlightSegment|SegmentationGroupStats|timePointScope'

git grep -nE 'useCPURendering|strictZSpacing|genericViewports|useGenericViewport|useNorm16Texture|preferSizeOverAccuracy|disableConfirmationPrompts|useNextViewports|viewportRendering|window.?: *.0.,'
```

The searches read literal names one line at a time. A module ID assembled at
runtime, an aliased service or a command name kept in a database will not show
up. Look for those by hand and add them to the list.

`addMapping` keeps its name and is in the list because its arguments changed. A call
with three arguments is finished.

## 2. Record a 3.14 baseline

Do this before the first edit. Without it you cannot tell a regression from an
old problem.

1. Start from a clean commit and create a branch. Note the installed versions of
   the `@ohif` and `@cornerstonejs` packages.
2. Run the type check, the tests and the build. Record existing failures.
3. Open representative studies in the 3.14 viewer and write down what you see.
   Record the rows in the study browser, the number of measurements, the segment
   names, and one screenshot at a known slice, zoom and window.
4. Export what the project can export. Keep the CSV files, one stored SEG or
   RTSTRUCT and one stored SR as reference files.
5. Ask the owner for the answers to the
   [decisions](../for-humans/index.md#decisions-to-settle-first) that apply.

If you work in the OHIF repository, the
[Playwright guide](../../../development/playwright-testing.md#loading-a-study)
lists public studies for measurements, MPR, SEG, RTSTRUCT, SR and TMTV.

## 3. Run the tools

### OHIF codemods

`create-ohif` has two commands for an upgrade. The examples use the CLI in
an installed OHIF 3.15 checkout. If you run them from another project, use
the absolute path to the checkout's `create-ohif.mjs`. To use a published
3.15 beta, first verify that `pnpm create ohif@beta --help` lists `codemod`.
You can then replace `node platform/create-ohif/bin/create-ohif.mjs` with
`pnpm create ohif@beta`.

| Command | What it changes | Use it on |
| --- | --- | --- |
| `codemod <path...>` | Source only | A fork, a workspace, the plugins of a checkout, an `app-config.js` or a JSONC customization |
| `migrate <path>` | The packaging, and then the same source changes | One standalone extension or mode |

Commit first, then preview. With `--dry-run` both commands print the full report
and write nothing.

```sh
node platform/create-ohif/bin/create-ohif.mjs codemod ./extensions ./modes ./config/app-config.js --dry-run
node platform/create-ohif/bin/create-ohif.mjs migrate ./path-to-your-plugin --dry-run
```

- A `[rewrite]` line has one right answer. It is applied when you run the command
  again without `--dry-run`. If the line contains `Check:`, look at the result in the
  viewer.
- A `[flag]` line needs a decision and is never applied. It names the replacement.

This is part of the report for the SEG extension of 3.14.

```text
[rewrite] src/getHangingProtocolModule.ts:20 viewportType: 'stack' -> 'planar'
[rewrite] src/getHangingProtocolModule.ts:24 remove the 'hydrateseg' sync group (the type is gone). Check: a loaded SEG, RTSTRUCT or SR shows in every matching viewport, and one that is only open does with share: 'compatible'
[flag]    src/getHangingProtocolModule.ts:4 '@ohif/seg' is a removed hanging protocol. Use an image protocol, and open the derived display set with viewportGridService.open
[flag]    src/viewports/OHIFCornerstoneSEGViewport.tsx:124 'hydrateSecondaryDisplaySet' belongs to the removed hydration step. viewportGridService.open(viewportId, displaySetInstanceUID) shows a SEG, RTSTRUCT or SR read-only. The loadOpened command then loads it, for editing where the mode allows that
```

Apply the rewrites, read the diff and commit it on its own, so that your manual
changes stay easy to review. Then work through the flags in the order of
[section 4](#4-edit-in-this-order).

The codemod changes a site only when the file shows every value it needs. A module
ID that is assembled at runtime, or one that is stored in a database, is still
yours to find. That is why the inventory comes first. The
[CLI page](../../../development/create-ohif.md#upgrading-to-ohif-315) describes both
commands.

### Direct Cornerstone imports

If the project imports `@cornerstonejs/*` itself, run the Cornerstone codemods on
those files as well. The OHIF report ends with a note when the source needs it. The
Cornerstone tool knows nothing about OHIF services and leaves OHIF calls alone.
Preview, read the patch, then apply it by running the command again without
`--dry-run`.

```sh
npm install --save-dev --save-exact '@cornerstonejs/codemods@~6.0.0-0'
./node_modules/.bin/cornerstone-migrate --dry-run --json preview.json --diff preview.patch src
```

The [Cornerstone 6 guide for agents](https://github.com/cornerstonejs/cornerstone3D/blob/v6.0.0-beta.31/packages/docs/docs/migration-guides/6x/for-agents/index.md)
explains the report.

## 4. Edit in this order

Each step leaves something you can run. Do not start a step while the checkpoint
of the previous one fails, because a missing module looks the same as a broken
handler from the outside.

| Step | Edit | Checkpoint |
| --- | --- | --- |
| 1 | [Packages and configuration](./1-packages-and-config.md) | The project installs, and the viewer starts without a configuration error |
| 2 | [Modes and protocols](./3-modes-and-protocols.md) | A CT opens, its MPR works, and the console reports no missing module and no unknown synchronizer |
| 3 | [Display sets and data sources](./4-display-sets-and-sources.md) | Every series gives the expected rows, and a SEG loads |
| 4 | [Viewports, segmentations and reports](./5-panes-and-findings.md) | A SEG and an SR can be opened, closed and loaded, and in a mode that allows it, edited, saved and opened again |
| 5 | Everything left in the [API map](./2-api-map.md) | The inventory searches return only names you can explain |

Review each remaining match. A startup error that names an obsolete setting
or a test that rejects an old handler can stay. A call to a removed service
or a configuration that still uses the setting needs an update.

## 5. Stop and ask

These cases need an answer from the owner. Use the safe default while you
wait, and list every open question in the report.

| You find | Ask | Until then |
| --- | --- | --- |
| Code that shows a SEG, RTSTRUCT or SR in several viewports, or a `hydrateseg` sync group | Should it show everywhere as soon as it opens, or only after **Load**? | Open it without a `share` option and remove the sync group |
| `autoHydrateViewportTypes`, `disableConfirmationPrompts` or a `hydrate` command that runs by itself | Did the site want editing to start at once, or only fewer prompts? | Open it read-only and let the user choose **Load** |
| A fusion or comparison layout that relied on measurements crossing series | Should a CT measurement appear on the PET? | Keep the default scope |
| A handler that groups instances differently from the [default rules](../../../platform/services/customization-service/displaySetSplitting.md#the-default-rules) | Which grouping do the protocols and saved layouts depend on? | Write a rule that reproduces the 3.14 groups |
| A fixed PET window | Is the window a clinical preference or a workaround? | Omit it and let Cornerstone choose |
| A custom `store.dicom` that resolves without a value | What does the server return that proves the instance was stored? | Let the save fail |
| A viewport component that wraps the Cornerstone host | What does it add that an overlay, a toolbar button or a panel cannot? | Keep the wrapper and update its props |
| A reader of the 4D CSV files outside the repository | Who owns it, and can it accept the new columns? | Report it as unresolved |

Never settle a question by restoring the old behavior through a private import or
a direct write to the Cornerstone state.

## 6. Check and report

Follow [Check and report](./6-check-and-report.md). It has the static checks, the
messages that point to an incomplete migration, the viewer checks for each
feature and the structure of the final report.

## Find your starting point

| You maintain | What to expect | Start with |
| --- | --- | --- |
| A deployment of the built-in modes | A few renamed settings, and a new way to open saved segmentations and reports that your users have to know | [Site configuration](./1-packages-and-config.md#site-configuration), then [Open, load and save](../for-humans/3-review-and-save.md) |
| A custom mode or hanging protocol | Updated module IDs, one viewport type for images, and much less cleanup boilerplate | [Modes and protocols](./3-modes-and-protocols.md) |
| An extension or runtime plugin | A rebuild against Cornerstone 6, plus updates to handlers, viewports, segmentations and measurements | [Which services changed and why](../for-humans/5-services.md), then [Take an inventory](#1-take-an-inventory) |
| A custom data source | Whole-instance DICOM retrieval, confirmed stores, and an updated merge contract | [Data sources](./4-display-sets-and-sources.md#update-a-custom-data-source) |
| A fork of the viewer | All of the above, plus pinned packages and SDK verification checks | [Packages and configuration](./1-packages-and-config.md) |

Upgrading from a release earlier than 3.14? Work through the
[earlier migration guides](../../index.md) first. Plugins originally scaffolded
with the old OHIF CLI also need the [packaging updates](../../3p13-to-3p14/cli-era-extensions.md).

## Find a topic

| Topic | Page |
| --- | --- |
| Rebuild extensions and modes | [Packages and configuration](./1-packages-and-config.md#update-the-packages) |
| Build and verify a host | [Packages and configuration](./1-packages-and-config.md#build-and-check-a-host) |
| Site configuration | [Packages and configuration](./1-packages-and-config.md#site-configuration) |
| Move image viewports to the shared host | [Modes and protocols](./3-modes-and-protocols.md#point-image-panes-at-the-cornerstone-host) |
| Read and order image instances | [Display sets and data sources](./4-display-sets-and-sources.md#read-and-order-the-instances) |
| Extend display sets made by the splitter | [Display sets and data sources](./4-display-sets-and-sources.md#replace-getdisplaysetsfromseries) |
| Identity and lifetime | [Display sets and data sources](./4-display-sets-and-sources.md#identity-and-lifetime) |
| Merge series from several sources | [Display sets and data sources](./4-display-sets-and-sources.md#update-a-custom-data-source) |
| Retrieve a complete DICOM instance | [Display sets and data sources](./4-display-sets-and-sources.md#update-a-custom-data-source) |
| Describe what changed in a display set | [Display sets and data sources](./4-display-sets-and-sources.md#say-what-changed) |
| Fill viewports and observe the result | [Viewports, segmentations and reports](./5-panes-and-findings.md#open-and-assign-panes) |
| Replace `cornerstoneCacheService` | [3.14 API map](./2-api-map.md#cornerstone-cache-service) |
| Mode and provider cleanup | [Modes and protocols](./3-modes-and-protocols.md#drop-the-cleanup-that-services-now-do) |
| Open, load, edit and save | [Open, load and save](../for-humans/3-review-and-save.md) and [Viewports, segmentations and reports](./5-panes-and-findings.md#edit-and-save-an-import) |
| Unsaved changes | [Viewports, segmentations and reports](./5-panes-and-findings.md#find-out-what-is-unsaved) |
| Access, scope and native records | [Viewports, segmentations and reports](./5-panes-and-findings.md#ask-the-pane-before-an-edit) |
| Measurements and segmentations | [Viewports, segmentations and reports](./5-panes-and-findings.md#read-measurements-from-their-source) |
| Edit segments, undo and slow edits | [Viewports, segmentations and reports](./5-panes-and-findings.md#edit-segments-from-your-code) |
| Masks on a 4D series | [Viewports, segmentations and reports](./5-panes-and-findings.md#masks-on-a-4d-series) |
| Images that did not load | [Viewports, segmentations and reports](./5-panes-and-findings.md#missing-images) |
| Test a writing workflow | [Open, load and save](../for-humans/3-review-and-save.md#test-on-copies-of-real-studies) |
| Tools, playback and quantitative workflows | [PET, 4D and playback](../for-humans/4-pet-4d-and-playback.md) |
| Upgrade checks | [Check and report](./6-check-and-report.md) |
| Any 3.14 name | [3.14 API map](./2-api-map.md) |
