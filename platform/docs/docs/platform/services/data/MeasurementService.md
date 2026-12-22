---
sidebar_position: 6
sidebar_label: Measurement Service
title: Measurement Service
summary: Documentation for OHIF's MeasurementService, which reads the measurements of the viewer from their source (the Cornerstone annotation store), maps each annotation type to the measurement the panels show, runs the user commands on the source, and publishes its changes.
---

# Measurement Service

## Overview

`MeasurementService` gives the panels of `OHIF` the measurements of the viewer.
The service holds no measurement. A **source**, the Cornerstone annotation
store in OHIF, keeps the annotations, their locks, eyes and collections. The
source's **provider** reads them and runs the user commands on them, and a
**mapping** of each annotation type turns an annotation into the measurement
that the panels show. Each read maps the stored annotations again, so a
measurement is never stale and never outlives its annotation.

The Cornerstone extension creates the source of the Cornerstone tools, adds a
mapping for each of its tools, and connects the provider
(`extensions/cornerstone/src/initMeasurementService.ts`). Another extension adds
the mappings of its own tools to the same source.

Measurements from a DICOM SR are annotations in a read-only collection.
Opening the report starts a [review in the selected pane](../ui/viewport-grid-service.md#read-only-and-editable-findings).
**Close** restores the previous series. **Load** keeps the measurements in the
session and removes the review controls. For editable reports, the
`editStructuredReport` command of `@ohif/extension-cornerstone-dicom-sr`
creates or resumes an [annotation working copy](./SegmentationService.md#read-only-imports-and-working-copies).

## Events

These events get published in `MeasurementService`. They tell what changed,
whoever changed it: a tool, an undo, a report import or a command of this
service.

| Event                 | Description                                            |
| --------------------- | ------------------------------------------------------ |
| MEASUREMENT_UPDATED   | Fires when a measurement changes, or a drawing starts  |
| MEASUREMENT_ADDED     | Fires when a user finishes drawing a measurement       |
| RAW_MEASUREMENT_ADDED | Fires when a measurement arrives complete, from a report, a restore or an undo |
| MEASUREMENT_REMOVED   | Fires when a measurement leaves the source             |
| MEASUREMENTS_CLEARED  | Fires when a clear, a group delete or the mode exit removes measurements |
| JUMP_TO_MEASUREMENT   | Fires when a measurement is requested to be jumped to  |

## API

- `getMeasurements(filter?)`: returns array of measurements of every
  collection, hidden ones included. A new object on each read; changing it
  changes nothing.

- `getMeasurement(id)`: returns the corresponding measurement based on the
  provided Id.

- `getViewportMeasurements(viewportId, filter?)`: returns the measurements that
  a pane lists, each with `viewport`: how the pane shows it (`eligible`, `eye`,
  `visible`, `wouldDraw`, `mode`). The pane's collections and scope decide.

- `update(id, { label, finding, findingSites })`: changes the label or the
  finding of a measurement, with undo. Returns `false` when nothing changed or
  the source refused it, as for a locked measurement.

- `remove(id)` and `removeMany(ids)`: delete measurements as one user edit with
  one undo step. Locked and protected measurements stay.

- `clearMeasurements(filter?, metadata?)`: deletes the measurements that match
  the filter and broadcasts `MEASUREMENTS_CLEARED`. Locked and protected
  measurements stay.

- `toggleLockMeasurement(id)`, `toggleVisibilityMeasurement(id, visibility?)`,
  `setMeasurementSelected(id, selected)`: change the lock, the shared eye and
  the selection in the source.

- `createSource(name, version)`: returns the measurement source of this name
  and version, made on first use. `getSource(name, version)` returns an
  existing one.

- `addMapping(source, annotationType, matchingCriteria, toAnnotationSchema, toMeasurementSchema)`:
  maps an annotation type of a source to measurements. The newest mapping of a
  type wins, so an extension can replace a mapping of another. We will learn
  more about [source/mappers below](#source--mappers)

- `connectSource(source, provider)`: connects the store of a source. Returns the
  function that disconnects it.

- `jumpToMeasurement(viewportId, id)`: calls the listeners who have
  subscribed to `JUMP_TO_MEASUREMENT`.

## Source / Mappers

For each annotation type, a mapping provides:

- `matchingCriteria`: criteria used for finding the correct mapper for the drawn
  tool.
- `toAnnotation`: the Cornerstone annotation store is the truth, so the
  Cornerstone mappings never write an annotation back.
- `toMeasurement`: a function that converts the stored annotation, given as
  `{ annotation }`, to the measurement the panels show. A null or undefined
  result leaves the annotation out.

`@ohif/extension-cornerstone` exports `createMeasurementMapping`, which builds
a mapping that reads the annotation and its current results from Cornerstone
each time, and `roiSpec` for an ROI with intensity statistics. The TMTV
extension adds the mappings of its threshold ROI tools to the source of the
Cornerstone tools:

```js title="extensions/tmtv/src/init.ts (simplified)"
import { MeasurementService } from '@ohif/core';
import {
  createMeasurementMapping,
  roiSpec,
  Enums as CSExtensionEnums,
} from '@ohif/extension-cornerstone';

const { CORNERSTONE_3D_TOOLS_SOURCE_NAME, CORNERSTONE_3D_TOOLS_SOURCE_VERSION } = CSExtensionEnums;

export default function init({ servicesManager }) {
  const { measurementService, displaySetService } = servicesManager.services;
  // The Cornerstone extension makes this source when it registers.
  const source = measurementService.getSource(
    CORNERSTONE_3D_TOOLS_SOURCE_NAME,
    CORNERSTONE_3D_TOOLS_SOURCE_VERSION
  );

  const valueType = MeasurementService.VALUE_TYPES.ROI_THRESHOLD_MANUAL;
  const mapping = createMeasurementMapping(
    roiSpec('Cornerstone:RectangleROIStartEndThreshold', unit => [
      `max (${unit})`, `mean (${unit})`, `std (${unit})`, 'Area', 'Unit',
    ])
  );

  measurementService.addMapping(
    source,
    'RectangleROIStartEndThreshold',
    [{ valueType }],
    mapping.toAnnotation,
    detail => mapping.toMeasurement(detail, displaySetService, undefined, () => valueType)
  );
}
```

A mapping spec of `createMeasurementMapping` gives the `reportType`, the
`primary` lines of the panel row and, optionally, the `report` columns. The
`Length` mapping of the Cornerstone extension
(`extensions/cornerstone/src/utils/measurementServiceMappings/Length.ts`) is a
short example.

A source other than Cornerstone implements `MeasurementSourceProvider`
(`platform/core/src/services/MeasurementService/types.ts`): the reads of its
stored annotations, the user commands, and a `subscribe` that reports each
change.


## Auto complete
Use a customization service to add more customizations for measurement labels. Later, when adding a measurement, the user will be prompted to choose from a list of labels.

```js
customizationService.setCustomizations({
  measurementLabels: {
    $set: {
      labelOnMeasure: true,
      exclusive: true,
      items: [
        { value: 'Head', label: 'Head' },
        { value: 'Neck', label: 'Neck' },
        { value: 'Knee', label: 'Knee' },
        { value: 'Toe', label: 'Toe' },
      ],
    },
  },
});
```
