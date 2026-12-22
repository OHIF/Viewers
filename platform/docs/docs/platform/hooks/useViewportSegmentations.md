---
title: useViewportSegmentations
summary: A React hook that provides segmentation data and representations for the active viewport with automatic updates when segmentations change.
---

# useViewportSegmentations

The `useViewportSegmentations` hook provides access to segmentation data and their representations for a specific viewport, with automatic updates when segmentations are modified, removed, or representations change.

## Overview

This hook retrieves all segmentations and their representations for a given viewport from the segmentation service. It leaves out the ones that were removed from the viewport. For each segmentation it adds the SEG or RTSTRUCT that it came from, whether it has unsaved changes, whether the viewport can edit it, and readable text for statistics. The hook monitors various segmentation and viewport events to update automatically when changes occur.

## Import

```js
import { useViewportSegmentations } from '@ohif/extension-cornerstone';
```

## Usage

```jsx
function SegmentationPanel({ viewportId }) {
  const { segmentationsWithRepresentations, disabled } = useViewportSegmentations({
    viewportId,
    subscribeToDataModified: true,
    debounceTime: 100,
  });

  if (disabled) {
    return <div>Segmentations not available for this modality</div>;
  }

  if (!segmentationsWithRepresentations.length) {
    return <div>No segmentations available</div>;
  }

  return (
    <div>
      {segmentationsWithRepresentations.map(({ segmentation, representation }) => (
        <div key={segmentation.segmentationId}>
          <h3>{segmentation.label}</h3>
          {Object.entries(segmentation.segments).map(([segmentIndex, segment]) => (
            <div key={segmentIndex}>
              <h4>{segment.label}</h4>
              {segment.displayText.primary.map((text, i) => (
                <p key={i}>{text}</p>
              ))}
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}
```

## Parameters

- `options` - Configuration options:
  - `viewportId` (required): The ID of the viewport to get segmentations for
  - `subscribeToDataModified` (optional): Whether to subscribe to segmentation data modifications (default: false)
  - `debounceTime` (optional): Debounce time in milliseconds for updates (default: 0)

## Returns

An object with the following properties:

- `segmentationsWithRepresentations`: An array of objects with each containing:
  - `representation`: How the viewport shows the segmentation, with its type, eye, visibility, access (`mode`, `readOnly`), locks, segment colors and resolved styles
  - `segmentation`: The mapped segmentation data with display-friendly properties
    - `label`: The segmentation label
    - `segments`: Object mapping segment indices to segment data
      - `label`: Segment label
      - `color`: Segment color
      - `active`: Whether it is the selected segment
      - `locked`: The effective user lock
      - `displayText`: Organized text for display with `primary` and `secondary` arrays
    - `record`: The SEG or RTSTRUCT that the segmentation was loaded from, also after edits and saves
    - `saveState`: Whether it has unsaved changes (`dirty`), and the instance it was last stored as (`saved`)
    - `canLoad`: Whether **Load** can put it into the viewer or unlock it
    - `editable`: Whether the viewport can edit it now
    - `notEditableReason`: Why the viewport cannot edit it, such as `readOnly`, `view` or `locked`

- `disabled`: Boolean indicating if segmentations are disabled for the current modality
- `activeSegmentationId`: The segmentation that the viewport edits
- `renderInactiveSegmentations`: Whether the viewport draws the segmentations that it does not edit
- `removedSegmentations`: The segmentations that were removed from the viewport. Add to Viewport shows them again

## Events

The hook automatically updates when any of these events occur:
- `SEGMENTATION_ADDED`
- `SEGMENTATION_MODIFIED`
- `SEGMENTATION_REMOVED`
- `SEGMENTATION_REPRESENTATION_MODIFIED`
- `SEGMENTATION_REPRESENTATION_REMOVED`
- `SEGMENTATION_STYLE_MODIFIED`
- `SAVE_STATE_CHANGED`
- `ACTIVE_VIEWPORT_ID_CHANGED`
- `GRID_STATE_CHANGED`
- `VIEWPORT_DATA_CHANGED` of the Cornerstone viewport service
- `SEGMENTATION_DATA_MODIFIED` (only if `subscribeToDataModified` is true)

## Implementation Details

- The hook excludes certain modalities from segmentation display: 'SM', 'OT', 'DOC', 'ECG'.
- It uses debouncing to prevent excessive re-renders when multiple segmentation events occur in rapid succession.
- Segmentation statistics are automatically mapped to readable text using the customization service.
- Nested statistics are displayed with indentation to maintain hierarchy.
