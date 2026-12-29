---
id: display-sets
sidebar_position: 2
title: Display sets
summary: In OHIF 3.15 split rules make every display set, each stored SEG, RTSTRUCT, SR and parametric map has its own row, and each data source answers its own requests. This page explains why and what to check.
---

# Display sets

A display set is one row of the study browser, such as a CT series or a saved
segmentation.

In OHIF 3.14, each SOP class handler grouped the instances of a series itself. Two
extensions could split the same series in different ways, and a backend could not repeat
the result.

In OHIF 3.15, split rules make every display set. A rule picks instances, groups them and
names a handler, such as `image`, `segmentation` or `structuredReport`. The rules are plain
data. You can change them in a customization file, and a backend can use the same rules.

## What a SOP class handler still does

Take the SEG extension. It no longer decides which instances belong together. It gets a
finished display set and adds four things.

- The label, date and modality for the study browser.
- The images that the segmentation belongs to.
- A `load` function, which reads the segmentation when someone opens it.
- A `release` function, which frees what `load` made.

`displaySetService` calls both functions. It loads a SEG once when two viewports need it,
and it calls `release` when the row leaves the study. If your extension kept its own list
of open objects, you can delete that code.

## One row for each stored object

Every stored SEG, RTSTRUCT, SR and parametric map has a row of its own. A series with three
versions of a segmentation gives three rows, and the user opens the one they want.

:::note Do not pick a report by its position
The order of the rows can change when new instances arrive. Code that took the first or
the last report of a series should name the instance that it wants.
:::

Pick an identifier that lives as long as you need it.

| What you want to find again | What to keep |
| --- | --- |
| A row, while the study is open | Its `displaySetInstanceUID`, which is new in every session |
| A SEG, RTSTRUCT or SR that the user loaded | The `displaySetInstanceUID` of its row, which stays the same after edits and saves |
| A group of images, in a saved layout | The data source, `StudyInstanceUID`, `SeriesInstanceUID` and `splitKey` |
| One stored SEG, RTSTRUCT, SR or parametric map | Its `SOPInstanceUID`, with its study and series |

`getDisplaySetsBy` finds the row again from what you kept.

```ts
const [row] = displaySetService.getDisplaySetsBy(
  displaySet =>
    displaySet.dataSourceName === saved.dataSourceName &&
    displaySet.StudyInstanceUID === saved.StudyInstanceUID &&
    displaySet.SeriesInstanceUID === saved.SeriesInstanceUID &&
    displaySet.splitKey === saved.splitKey
);
```

## Data sources own their data

In 3.14, some loaders fetched whole DICOM files without asking the data source. When a
study came from two servers, such a request could go to the wrong one.

In 3.15, a display set remembers the data source that it came from. Its pixels, thumbnails
and files always come from there. If that source is gone, the request fails. It never goes
to another server.

A custom data source has two new duties. It returns a whole DICOM file on request, and it
confirms a store. See
[Update a custom data source](../for-agents/4-display-sets-and-sources.md#update-a-custom-data-source).

## Check your own studies

- **Groups.** Open a series with a scout image, a diffusion MR and a mammogram. Compare the
  rows with what your hanging protocols expect.
- **Versions.** Open a study with several versions of a SEG or an SR. Each row must open its
  own version.
- **Two servers.** If you merge servers, open a parametric map from one server on images
  from the other.
- **The old option.** Delete the `split/enableNewSplit` customization if you used it. The
  split rules are always on.
