---
title: useViewportSegmentations
summary: Read the segmentation panel rows and time point statistics for one live viewport.
---

# useViewportSegmentations

Use `useViewportSegmentations` to build a panel for a specific pane. Each
row pairs a segmentation with its appearance in that pane. The rows follow
the pane's collections, scope and dimension group. A row stays in the panel
when the user closes its eye or scrolls to another slice of the same group.

Use `useActiveViewportSegmentationRepresentations()` when the panel should
always follow the active viewport.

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
          <h3>{segmentation.label || segmentation.fallbackLabel}</h3>
          <span>{representation.visible ? 'Shown' : 'Hidden'}</span>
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

## Options

| Option | Purpose | Default |
| --- | --- | --- |
| `viewportId` | ID of the pane to follow | Required |
| `subscribeToDataModified` | Refresh on pixel changes, including edits in progress | `false` |
| `debounceTime` | Group updates over this many milliseconds, with a leading and a trailing refresh | `0` |

## Results

`disabled` is true while the pane has no display set or the modality is
`SM`, `OT`, `DOC` or `ECG`. An enabled pane can have an empty list.

Each item in `segmentationsWithRepresentations` has two parts.

- `segmentation` has the segmentation ID, label and segments. Each segment's
  `cachedStats` and `displayText.primary` refer to the displayed time point.
  The `panelSegmentation.readableText` customization chooses the labels for
  statistics.
- `representation` has the viewport ID, type, active state and visibility.
  Use `representation.segments[index]` for the local color, opacity,
  visibility and edit controls. Two panes can use different settings.

Treat the returned rows as snapshots. For example, to change one segment's
eye from a panel, use the service from `useSystem()`.

```js
const { servicesManager } = useSystem();
const { segmentationService } = servicesManager.services;

function setVisible(segmentationId, segmentIndex, visible) {
  segmentationService.setSegmentVisibility(viewportId, segmentationId, segmentIndex, visible);
}
```

## Updates

The hook subscribes to the bound display through
`segmentationService.subscribeToViewport` and follows viewport replacement,
dimension group changes, grid changes and the active viewport. A camera move
alone does not rebuild the list. To subscribe outside React, call the cleanup
function returned by `subscribeToViewport` when the panel closes.
