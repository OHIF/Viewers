---
sidebar_position: 7
sidebar_label: Segmentation Service
title: Segmentation Service
summary: Documentation for OHIF's SegmentationService, which creates and imports segmentations from display sets on Cornerstone 6, keeps loaded SEG and RTSTRUCT objects read-only, makes editable working copies of them, and reads and changes how each viewport shows segments.
---

# Segmentation Service

Cornerstone 6 owns the segmentation data, its collections, locks, read-only
protection, history and the presentation in every viewport. The OHIF service
adds the OHIF pieces: it creates and imports segmentations from display sets,
makes working copies of loaded objects with their provenance and saved state,
and releases the frames it allocated.

What a pane shows is part of the pane's assignment in the
[Viewport Grid Service](../ui/viewport-grid-service.md): the collections it
shows and edits, and its edit target (`display.activeSegmentationId`). A
service call such as `setActiveSegmentation(viewportId, segmentationId)`
changes the live viewport only. To keep a choice when the pane mounts again,
after a layout change or a one-up toggle, run the commands of the Cornerstone
extension, which also write the pane's assignment, for example
`commandsManager.run('setActiveSegmentation', { viewportId, segmentationId })`.

## Events

```typescript
SEGMENTATION_MODIFIED                               // When a segmentation is updated
SEGMENTATION_DATA_MODIFIED                          // When segmentation data changes
SEGMENTATION_ADDED                                  // When new segmentation is added
SEGMENTATION_REMOVED                                // When segmentation is removed
SEGMENTATION_REPRESENTATION_MODIFIED                // When a viewport's display of segmentations changes (eye, style, scope, edit target)
SEGMENTATION_REPRESENTATION_REMOVED                 // When a segmentation is left out of a viewport
SEGMENTATION_ANNOTATION_CUT_MERGE_PROCESS_COMPLETED // When a segmentation's annotation cut merge process is completed.
SEGMENTATION_STYLE_MODIFIED                         // When a segmentation style is modified.
WORKING_COPY_MODIFIED                               // When a working copy is created, edited, saved or removed: { workingCopy, change }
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
    // 4D display sets only. 'all' (default): one labelmap of one dimension group.
    // 'each': a labelmap for every frame.
    dimensionGroupScope?: 'all' | 'each',
    // 4D display sets with 'all' only: the one-based dimension group of the
    // labelmap images. The default is the middle dimension group.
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
collection appears in compatible panes that show that collection. The
`createLabelmapForViewport` and `createContourForViewport` commands also
select the new segmentation as the edit target in the requested pane.

### Read-only imports and working copies

The `load` that the SOP class handlers of `@ohif/extension-cornerstone-dicom-seg`
and `@ohif/extension-cornerstone-dicom-rt` give a SEG or an RTSTRUCT display set,
which `displaySetService.load` runs, registers the object with:

```typescript
createSegmentationForSEGDisplaySet(segDisplaySet, { segmentationId?, collectionId?, readOnly?, visible? })
createSegmentationForRTDisplaySet(rtDisplaySet, { segmentationId?, collectionId?, readOnly?, visible? })
getImport(segmentationId) // { segmentationId, collectionId, Modality, displaySetInstanceUID, ... } or undefined
```

An import is read-only by default. Its segmentation id and its collection id
are the display set UID, and its source is the display set that it references.
Open it with `viewportGridService.open` to review it in one pane. **Close**
restores the previous series. **Load** shares the findings across compatible
panes and removes the review controls. In the Basic Viewer, the segmentation stays locked. See
[how the grid manages a review](../ui/viewport-grid-service.md#read-only-and-editable-findings).

To edit a loaded object, make a **working copy**: an editable segmentation with
its own id, its own collection and its own frames, next to the original. The
original stays read-only and listed.

```typescript
createWorkingCopy(segmentationId, { segmentationId?, collectionId?, label? }): Promise<string>
createAnnotationWorkingCopy({ annotationUIDs?, sourceCollectionId?, collectionId?, provenance? })
getWorkingCopy(id)
getWorkingCopies({ kind?: 'segmentation' | 'annotation', sourceId? })
getWorkingCopyDisplay(id, baseCollections?) // the `display` of a pane that edits the copy
beginWorkingCopySave(id) // returns confirm(storedInstance), called after a confirmed store
isWorkingCopyOf(id, displaySet) // made from this stored object, or saved as it
discardWorkingCopy(id)
hasUnsavedChanges()
```

A working copy records its provenance, whether it changed since it was made or
saved (`dirty`), and the instance that it was last stored as (`saved`). Opening
and loading a revision that it was saved as resumes the same copy. A revision is
the exact SOP instance, in the same archive, study and series. Only a
confirmed store marks it saved. A download leaves the copy dirty. The viewer
calls `hasUnsavedChanges()` before leaving a mode. The check includes edited
annotation collections as well as SEG and RTSTRUCT working copies.

In an extension, run the commands, which also update the panes:

```js
// Create or resume an editable SEG or RTSTRUCT in the active pane
const result = await commandsManager.run('editCopy', { displaySetInstanceUID });
// or of any loaded segmentation
await commandsManager.run('editCopy', { segmentationId });

// Discard it; asks first when the copy has unsaved changes
await commandsManager.run('discardCopy', { id: result.id });
```

`editCopy` resolves with `{ status: 'created' | 'resumed', id, viewportIds }`,
or with `ambiguous`, `aborted` or `rejected`. It edits the copy in the given
pane and in other panes on the same source that have no separate review,
hidden original or other edit target. It shares the copy of a SEG or an
RTSTRUCT so that eligible panes made later show it.
The `panelSegmentation.disableEditing` customization turns it off.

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

`getSegmentationRepresentations` computes, from the viewport's display list,
the segmentations that a viewport lists, with their per-viewport eye, colors,
access (`mode`, `readOnly`) and locks. OHIF stores none of it.

`remove` deletes a user segmentation, unless a lock refuses it. A loaded SEG or
RTSTRUCT is closed instead, and a working copy is discarded; neither is an
edit of the data.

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

Each edit checks the display scope of the requested pane, defaulting to the
active pane. Use `checkAccess('edit', { segmentationId, segmentIndex }, viewportId)`
to see the decision and reason. The other actions are `delete` and `lock`.
A refused edit returns `false`. If the session has no grid, the service checks
the underlying data permissions. A missing viewport in an active grid cannot
authorize edits.

Editable labelmaps use 16-bit labels. Index zero represents background.
`addSegment` accepts indices from 1 through 65535 and returns the assigned
index. Automatic allocation continues after the highest index and reuses
gaps when it reaches the limit. A full labelmap cannot accept a new segment.

`setSegmentColor` updates editable data and records history. In a read-only
pane it changes the display style for that pane. The stored color survives
export.

## Data Structures

### Segmentation Object

`getSegmentation` returns the Cornerstone segmentation:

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

### Editing in a pane

```typescript
// The pane edits the segmentation, now and after it mounts again
commandsManager.run('setActiveSegmentation', { viewportId: 'viewport-1', segmentationId });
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

`jumpToSegment` visits a segment in the requested pane. Omit `viewportId` to
visit it in every pane where it is visible. If the segment has a known center,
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
in that pane. Use `highlight: { enabled: false }` to skip it. Configure panel
selection with `panelSegmentation.segmentHighlight`, which accepts the same
options and an optional `easing` function name. The default is `ease-in-out`.
