---
id: display-sets
sidebar_position: 2
title: Display sets and their owners
summary: Why declarative split rules build every display set in OHIF 3.15, how extensions extend them, which identifiers stay stable across sessions, and why every data source now owns its own requests.
---

# Display sets and their owners

A display set is a group of DICOM instances that shows up as a single item in
the study browser. In OHIF 3.14, every SOP class handler grouped instances into
display sets on its own. That meant two extensions could split the same series
differently depending on registration order, and a backend server had no reliable
way to reproduce the viewer's grouping.

In OHIF 3.15, `@cornerstonejs/metadata` split rules build every display set up
front. Each rule matches instances, groups them, and assigns a handler name such
as `image`, `segmentation`, or `structuredReport`. The extension registered for
that handler name then enriches the display set with modality-specific fields.
Because split rules are plain data, you can override them in a customization
file—and share that exact same configuration with a backend service.

## What SOP class handlers still do

Take the SEG extension as an example. It no longer decides which instances
belong together. Instead, it receives an already-grouped display set and adds
just four things:

- The label, date, and modality shown in the study browser.
- The reference to the underlying image display set.
- A `load` function that decodes the segmentation on demand when someone opens it.
- A `release` function that cleans up what `load` allocated.

`DisplaySetService` now owns the lifecycle around those hooks: it deduplicates
concurrent `load` calls when multiple viewports need the same SEG, and it calls
`release` automatically when the display set leaves the study. If your custom
extension maintained its own in-memory cache or tracking map of open objects,
you can delete that boilerplate.

## One study-browser row per stored object

Each stored SEG, RTSTRUCT, parametric map, or SR now becomes its own display
set—one per SOP instance. If a series contains three revisions of a
segmentation, the study browser shows three separate rows. Users can open the
exact revision they want, and saved layouts can target that specific instance
instead of hoping the right one comes back first.

:::note Don't rely on row order to pick a report or segmentation
Because study-browser ordering is a presentation detail—and shifts as new
instances arrive in a series—code that previously grabbed the "first" or "last"
report in a series should switch to referencing the specific instance.
:::

Use the identifier that matches the lifetime you need:

| What you want to reference | Identifier to use |
| --- | --- |
| An item in the currently open study | `displaySetInstanceUID` (generated fresh for each session) |
| A split group of images in a saved layout | The data source, study UID, series UID, and `splitKey` |
| A specific stored derived object (SEG, RTSTRUCT, SR, PMAP) | Its `SOPInstanceUID` along with its study and series UIDs |
| A set of findings displayed in a viewport | Its `collectionId` |

## Data sources own their data

In 3.14, some loaders bypassed the data source altogether—fetching full DICOM
Part 10 files through a shared helper using whatever auth headers happened to
be active. When a study merged series from two different DICOM servers, those
requests could easily go to the wrong server.

In 3.15, every display set remembers which data source created it, and every
request for its pixels, thumbnails, or full DICOM files goes straight back to
that source. If that source is no longer available, the request fails cleanly
instead of falling back to another server.

If you maintain a custom data source, you have two new methods to support:
returning a complete DICOM instance on request, and confirming when a store
operation succeeds. See
[Update a custom data source](../for-agents/4-display-sets-and-sources.md#update-a-custom-data-source)
for the exact contract.

## What to verify on your own studies

Before rolling out 3.15, spot-check your real studies against these cases:

- **Split behavior:** Open a series with a localizer/scout image, a diffusion
  MR series, and a mammography series. Confirm the rows in the study browser
  match what your hanging protocols expect.
- **Multiple revisions:** Open a study with several revisions of the same SEG
  or SR, and confirm each row loads its own distinct object.
- **Merged data sources:** If your deployment combines multiple servers, open a
  parametric map stored on one server over images hosted on the other.
- **Remove the old opt-in flag:** If your 3.14 site loaded the
  `split/enableNewSplit` customization, delete it—split rules are always active
  in 3.15.
