---
id: display-sets
sidebar_position: 2
title: Display sets and their owners
summary: Why split rules make every display set in OHIF 3.15, how an extension adds its own fields, what identifies a display set, and who loads and releases its data.
---

# Display sets and their owners

A display set is a group of instances that a reader opens as one item in the
study browser. In 3.14 each SOP class handler built its own display sets from a
series. The same series could be grouped in different ways depending on which
extension ran first, and a server could not reproduce the grouping at all.

In 3.15 the split rules of `@cornerstonejs/metadata` make every display set. A
rule matches instances, groups them and names a handler such as `image`,
`segmentation` or `structuredReport`. The extension that serves that name adds
what it knows about the object. The rules are data, so a site can change them
with a customization file and a server can apply the same file.

## What an extension still does

The SEG extension is a good example. It no longer decides which instances
belong together. It receives a finished display set and adds four things.

- The label, date and modality that the study browser shows.
- The images that the SEG references.
- A `load` function that decodes the object when someone opens it.
- A `release` function that frees what `load` created.

The service calls `load` once, even when several panes ask for the same SEG, and
it calls `release` when the display set leaves the study. An extension that
kept its own cache or its own list of open objects can delete that code.

## One row for each stored object

A SEG, RTSTRUCT, parametric map or SR is one display set for each SOP instance.
Three revisions of a segmentation in one series are three rows in the study
browser. The reader opens the revision they mean, and a saved layout can point
at exactly that one.

This matters for code that picked the first or the last report of a series. The
order of the rows is a display choice and can change when a series grows. A
reference has to name the instance.

| To refer to | Use |
| --- | --- |
| An item in the open study | `displaySetInstanceUID`, which is new for every session |
| A series group in a saved layout | The data source, study, series and `splitKey` |
| One stored object | Its `SOPInstanceUID` together with the study and series |
| A set of findings in a pane | The `collectionId` |

## Data sources own their data

In 3.14 the viewer reached around the data source for some objects. A shared
loader fetched whole DICOM files with whatever credentials were active. In a
study merged from two servers, that request could go to the wrong one.

Now each display set remembers the data source it came from, and every request
for its pixels, thumbnails and files goes back to that source. If the source is
gone, the read fails instead of trying another server. A custom data source has
two new responsibilities, returning a complete DICOM instance on request and
confirming that a store succeeded.
[Update a custom data source](../for-agents/4-display-sets-and-sources.md#update-a-custom-data-source)
lists the operations.

## What to check on your studies

- Open a series with a scout image, a diffusion series and a mammography
  series. Confirm that the rows in the study browser are the ones your hanging
  protocols expect.
- Open a study with several revisions of the same SEG or report. Confirm that
  each row opens its own object.
- If you merge data sources, open a parametric map from one server on images
  from the other.
- If your site loaded the `split/enableNewSplit` customization in 3.14, remove
  it. The rules are always on.
