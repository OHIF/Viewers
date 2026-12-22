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

## Measurements from a DICOM SR

The measurements of an SR are annotations in a collection of their own. The id of
the collection is the display set UID of the report. The report
[opens read-only](../ui/viewport-grid-service.md#open-load-and-close) in one
viewport. **Load** makes the same annotations editable, and they then show in every
viewport whose images they fit.

`@ohif/extension-cornerstone-dicom-sr` has a command for each step.

```js
// Open the report if needed, and load it for editing
const { collectionId } = await commandsManager.runCommand('editStructuredReport', {
  displaySetInstanceUID: reportId,
  viewportId,
});

// Store all its measurements as a new instance that names its predecessor
const { receipt, displaySetInstanceUID } = await commandsManager.runCommand(
  'saveStructuredReport',
  {
    displaySetInstanceUID: collectionId,
    dataSource: 'dicomweb',
    options: { SeriesDescription: 'Follow-up measurements' },
  }
);

// Remove the loaded report from the viewer
await commandsManager.runCommand('deleteStructuredReport', {
  displaySetInstanceUID: collectionId,
});
```

- `editStructuredReport` throws when the report cannot be edited, for example in a
  view-only viewport or with `panelMeasurement.disableEditing`. It returns
  `{ collectionId, StudyInstanceUID, SeriesInstanceUIDs }`. Pass this
  `collectionId` to the other two commands. It is the id of the loaded report,
  also when you opened a version that was saved from it.
- `saveStructuredReport` writes the whole report, hidden measurements included.
  `measurementData` adds other measurements of the viewer to it. With
  `receipt.kind` `'stored'`, the changes are saved and `displaySetInstanceUID` names
  the new report. A download leaves them unsaved, and so does an edit that was made
  during the save.
- `deleteStructuredReport` asks first when there are unsaved changes, and returns
  `false` when the user keeps the report. The archive keeps the report either way,
  and its row opens it again as stored.

Opening the row of a loaded report, or of a version that was saved from it, shows
the loaded one with its edits. The viewer asks before the user leaves with unsaved
changes.

The plain measurement panel saves one loaded report at a time. If the selection
contains several reports, the user chooses one. Deleting a whole report uses
`deleteStructuredReport` so the viewer also releases the report. Clearing just
some of its measurements counts as an edit.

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

- `getMeasurements(filter?)`: returns the measurements of every collection,
  hidden ones included. Each read returns new objects, so changing one of them
  changes nothing.

- `getMeasurement(id)`: returns the corresponding measurement based on the
  provided Id.

- `getViewportMeasurements(viewportId, filter?)`: returns the measurements that
  a viewport lists. Each has `viewport`, which says how the viewport shows it
  (`eligible`, `eye`, `visible`, `wouldDraw`, `mode`). The collections and the scope
  of the viewport decide.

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

- `addMapping(source, toolName, toMeasurement)`: turns the annotations of a tool
  into measurements. The newest mapping of a tool wins, so an extension can replace
  a mapping of another. See [Source / Mappers](#source--mappers).

- `connectSource(source, provider)`: connects the store of a source. Returns the
  function that disconnects it.

- `jumpToMeasurement(viewportId, id)`: calls the listeners who have
  subscribed to `JUMP_TO_MEASUREMENT`.

## Source / Mappers

A mapping is one function for one tool. `toMeasurement` gets the stored annotation
as `{ annotation }` and returns the measurement that the panels show. It runs on
every read, so it must not change anything. The service adds what the source knows,
such as the `uid`, the label, the lock and the eye. Return `null` or `undefined` to
leave an annotation out.

```js
measurementService.addMapping(source, 'MyTool', ({ annotation }) => ({
  displaySetInstanceUID: annotation.metadata.displaySetId,
  displayText: { primary: [`${annotation.data.score} points`], secondary: [] },
}));
```

`@ohif/extension-cornerstone` exports `createMeasurementMapping`, which builds
a mapping that reads the annotation and its current results from Cornerstone
each time, and `roiSpec` for an ROI with intensity statistics. The TMTV
extension adds the mappings of its threshold ROI tools to the source of the
Cornerstone tools.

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

  measurementService.addMapping(source, 'RectangleROIStartEndThreshold', detail =>
    mapping.toMeasurement(detail, displaySetService, undefined, () => valueType)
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
