---
sidebar_position: 7
sidebar_label: Segmentation Service
title: Segmentation Service
summary: Documentation for OHIF's SegmentationService, which creates segmentations and imports SEG and RTSTRUCT objects on Cornerstone 6, tracks which segmentations have unsaved changes, and reads and changes how each viewport shows segments.
---

# Segmentation Service

Cornerstone 6 owns the segmentation data, its collections, locks, history and the
way each viewport draws it. `segmentationService` adds what OHIF needs on top. It
creates and imports segmentations from display sets, knows where an import came
from, tracks unsaved changes, and releases the frames that it allocated.

The [Viewport Grid Service](../ui/viewport-grid-service.md) decides which
segmentations a viewport shows and which one it edits.

## Events

```typescript
SEGMENTATION_MODIFIED                               // When a segmentation is updated
SEGMENTATION_DATA_MODIFIED                          // When segmentation data changes
SEGMENTATION_ADDED                                  // When a segmentation is added
SEGMENTATION_REMOVED                                // When a segmentation is removed
SEGMENTATION_REPRESENTATION_MODIFIED                // When a viewport's display of segmentations changes (eye, style, scope, edit target)
SEGMENTATION_REPRESENTATION_REMOVED                 // When a segmentation is left out of a viewport
SEGMENTATION_ANNOTATION_CUT_MERGE_PROCESS_COMPLETED // When the contours of a segmentation were cut or merged
SEGMENTATION_STYLE_MODIFIED                         // When a segmentation style is modified
SAVE_STATE_CHANGED                                  // When a segmentation is edited or saved: { segmentationId, saveState }
```

## Core APIs

### Creation Methods

```typescript
createLabelmapForDisplaySet(
  displaySet,
  {
    segmentationId?: string,
    // The collection of the segmentation. Defaults to Cornerstone's `default` collection.
    collectionId?: string,
    label?: string,
    segments?: {
      [segmentIndex: number]: Partial<Segment>
    },
    // The selected segment. Defaults to the first segment.
    activeSegmentIndex?: number,
    // 4D display sets only. 'all' (default): one labelmap that every dimension
    // group shares. 'each': a labelmap for every dimension group.
    dimensionGroupScope?: 'all' | 'each',
    // 4D display sets with 'all' only: the one-based dimension group whose
    // images the labelmap refers to. The default is the middle one.
    dimensionGroupNumber?: number,
  }
)

createContourForDisplaySet(
  displaySet,
  {
    segmentationId?: string,
    collectionId?: string,
    label?: string,
    segments?: {
      [segmentIndex: number]: Partial<Segment>
    },
    activeSegmentIndex?: number,
  }
)
```

Both resolve with the segmentation ID. A new segmentation in the default
collection appears in every compatible viewport that shows that collection. The
`createLabelmapForViewport` and `createContourForViewport` commands also
select the new segmentation as the edit target of the requested viewport. On a 4D
series, the first one refers to the dimension group on the screen.

### SEG and RTSTRUCT

Open a SEG or an RTSTRUCT with the grid. It shows read-only on its images. The
`loadOpened` command then puts it into the viewer.

```js
await viewportGridService.open(viewportId, displaySetInstanceUID);

// What the Load button does
const { status, editable } = await commandsManager.runCommand('loadOpened', { viewportId });
```

**Load** unlocks the same segmentation. It keeps its id, shows in every viewport
whose images it fits, and can be edited like a segmentation that was drawn in the
viewer. In a mode that turns editing off with
`panelSegmentation.disableEditing`, such as the Basic Viewer, it stays locked.

Opening its row or a saved revision in the same format shows the loaded
segmentation with its edits. To get the stored object back, delete the loaded
one and open the row. A conversion opens separately. For example, opening an
RTSTRUCT exported from a labelmap shows the stored contours. See
[how the grid opens, loads and closes](../ui/viewport-grid-service.md#open-load-and-close).

`getImport(segmentationId)` says which object a segmentation was loaded from. It
returns `{ segmentationId, collectionId, Modality, displaySetInstanceUID, ... }`,
also after edits and saves, and `undefined` for a segmentation that was drawn in
the viewer.

The SOP class handlers of `@ohif/extension-cornerstone-dicom-seg` and
`@ohif/extension-cornerstone-dicom-rt` register the decoded object when
`displaySetService.load` runs. A custom loader can call the same methods.

```typescript
createSegmentationForSEGDisplaySet(segDisplaySet, { segmentationId?, collectionId?, readOnly?, visible? })
createSegmentationForRTDisplaySet(rtDisplaySet, { segmentationId?, collectionId?, readOnly?, visible? })
```

An import is read-only unless `readOnly` is `false`. Its segmentation id and its
collection id are the display set UID.

### Unsaved changes and saving

The service tracks unsaved changes for every segmentation, also for one that was
drawn from scratch. A new segmentation that nobody drew in has nothing to save.

```typescript
getSaveState(segmentationId) // { dirty, saved? }, or undefined for an unknown id
hasUnsavedChanges()          // whether any segmentation is dirty
```

`saved` is the DICOM instance that the segmentation was last stored as in this
session. The viewer asks before the user leaves with unsaved changes.

Run the `saveSegmentation` command to store a segmentation. It asks for a name and
a destination, writes a new DICOM instance that names its predecessor, and marks
the segmentation as saved once the archive confirms it.

```js
await commandsManager.runCommand('saveSegmentation', {
  segmentationId,
  modality: 'SEG', // or 'RTSTRUCT'
});
```

If your extension writes the object to its own store, call `beginSave` just before
the export and `confirm` once the store has accepted that exact instance.

```js
const save = segmentationService.beginSave(segmentationId);
const stored = await exportAndStore(segmentationId);

save.confirm({
  SOPInstanceUID: stored.SOPInstanceUID,
  SeriesInstanceUID: stored.SeriesInstanceUID,
  StudyInstanceUID: stored.StudyInstanceUID,
  dataSourceName: stored.dataSourceName,
  imageId: stored.imageId, // makes the instance the predecessor of the next save
});
```

`exportAndStore` stands for your own code. It has to throw when the store refuses
the instance. Skip `confirm` for a download, which leaves the changes unsaved. An
edit that was made during the save also stays unsaved.

The row of the stored instance opens the segmentation that it was saved from, with
the edits made since.

### Segmentation Management

```typescript
getSegmentations()
getSegmentation(segmentationId)
getSegmentationRepresentations(viewportId, { segmentationId?, type? })
getActiveSegmentation(viewportId)
getActiveSegment(viewportId)
setActiveSegmentation(viewportId, segmentationId)
addSegmentationRepresentation(viewportId, { segmentationId, type? })
removeRepresentationsFromViewport(viewportId, { segmentationId? })
checkAccess(action, target, viewportId?)
remove(segmentationId, viewportId?)
jumpToSegment(segmentationId, segmentIndex, { viewportId?, direction?, highlight? })
```

`setActiveSegmentation` chooses the segmentation that a viewport edits. The grid
keeps the choice, so it holds after a layout change and for a viewport that has
not mounted yet. Pass `undefined` to clear it.

`getSegmentationRepresentations` lists the segmentations of a viewport, with
their eye, colors, access (`mode`, `readOnly`) and locks in that viewport. It
reads them from Cornerstone. OHIF stores none of it.

`remove` deletes a segmentation from the viewer, in every viewport. It returns
`false` when a lock refuses it. The archive keeps a stored SEG or RTSTRUCT, and its
row opens it again as stored. The `deleteSegmentation` command does the same and
asks first when there are unsaved changes.

### Segment Operations

```typescript
addSegment(segmentationId, {
  segmentIndex?: number,
  label?: string,
  color?: [number, number, number, number], // RGBA
  visibility?: boolean,
  isLocked?: boolean,
  active?: boolean
}, viewportId?)

removeSegment(segmentationId, segmentIndex, { viewportId? })
setSegmentLabel(segmentationId, segmentIndex, label, viewportId?)
setSegmentColor(viewportId, segmentationId, segmentIndex, color)
setSegmentVisibility(viewportId, segmentationId, segmentIndex, visibility)
setSegmentLocked(segmentationId, segmentIndex, isLocked, viewportId?)
```

Each edit checks what the requested viewport may edit, or the active viewport when
you leave `viewportId` out. Use
`checkAccess('edit', { segmentationId, segmentIndex }, viewportId)` to see the
decision and its reason. The other actions are `delete` and `lock`. A refused
edit returns `false`. If the session has no grid, the service checks the
permissions of the data alone. A viewport that is missing from the grid cannot
authorize edits.

Every edit of a segment is one undo step, also a lock or a new name. Statistics take
no step.

`addSegment` accepts indices from 1 through 65535 and returns the assigned
index. Automatic allocation continues after the highest index and reuses
gaps when it reaches the limit. It throws a `RangeError` when the cache has no room
for the layer that the segment needs. The `addSegment` command shows a message
and returns `false`.

The number in the voxels can differ from the segment number, for example for segment
256. Cornerstone adds a layer when one has no free label or when segments overlap. Read
the layer and the label after an edit, and do not store them.

```ts
const { segmentBindings } =
  segmentationService.getSegmentation(segmentationId)?.representationData.Labelmap ?? {};
const { labelmapId, labelValue } = segmentBindings?.[segmentIndex] ?? {};
```

To change voxels from your code, use `modifySegment` of `@cornerstonejs/tools`. See
[Edit segments from your code](../../../migration-guide/3p14-to-3p15/for-agents/5-panes-and-findings.md#edit-segments-from-your-code).

`setSegmentColor` updates editable data and records history. For a segmentation
that the viewport cannot edit, it changes the color in that viewport only. The
stored color survives export.

## Data Structures

### Segmentation Object

`getSegmentation` returns the Cornerstone segmentation.

```typescript
interface Segmentation {
  segmentationId: string;
  // The collection that owns the segmentation.
  collectionId?: string;
  label: string;
  // The selected segment.
  activeSegmentIndex?: number;
  segments: {
    [segmentIndex: number]: {
      segmentIndex: number;
      label: string;
      color?: [number, number, number] | [number, number, number, number];
      locked: boolean;
      cachedStats: { [key: string]: unknown };
    }
  };
  representationData: RepresentationsData;
  cachedStats: { [key: string]: unknown };
}
```

## Code Examples

### Creating a Label Map Segmentation

```typescript
const displaySet = displaySetService.getDisplaySetByUID(displaySetUID);
const segmentationId = await segmentationService.createLabelmapForDisplaySet(
  displaySet,
  {
    label: 'New Label Map Segmentation',
    segments: {
      1: {
        label: 'First Label Map Segment'
      }
    },
    activeSegmentIndex: 1
  }
);
```

### Creating a Contour Segmentation

```typescript
const displaySet = displaySetService.getDisplaySetByUID(displaySetUID);
const segmentationId = await segmentationService.createContourForDisplaySet(
  displaySet,
  {
    label: 'New Contour Segmentation',
    segments: {
      1: {
        label: 'First Contour Segment'
      }
    },
    activeSegmentIndex: 1
  }
);
```

### Choosing what a viewport edits

```typescript
segmentationService.setActiveSegmentation('viewport-1', segmentationId);
```

### Adding Segments

```typescript
segmentationService.addSegment(segmentationId, {
  label: 'Tumor',
  color: [255, 0, 0, 255], // RGBA format
  active: true
});
```

### Visibility Management

```typescript
// Set segment visibility
segmentationService.setSegmentVisibility(
  'viewport-1',
  segmentationId,
  1, // segmentIndex
  true // visible
);

// Get viewport IDs with segmentation
const viewportIds = segmentationService.getViewportIdsWithSegmentation(segmentationId);
```

### Segment Styling

```typescript
// Set segment color
segmentationService.setSegmentColor(
  'viewport-1',
  segmentationId,
  1, // segmentIndex
  [255, 0, 0, 255] // RGBA
);
```

### Navigation

`jumpToSegment` visits a segment in the requested viewport. Omit `viewportId` to
visit it in every viewport where it is visible. If the segment has a known center,
the service navigates to its world position. For a contour without a center,
`direction` chooses the next (1) or previous (-1) contour slice and wraps at
either end.

```ts
segmentationService.jumpToSegment(segmentationId, segmentIndex, {
  viewportId,
  direction: -1,
  highlight: { opacity: 0.9, durationMs: 750 },
});
```

The animation changes the labelmap fill opacity or the contour outline width
in that viewport. Use `highlight: { enabled: false }` to skip it. Configure panel
selection with `panelSegmentation.segmentHighlight`, which accepts the same
options and an optional `easing` function name. The default is `ease-in-out`.
