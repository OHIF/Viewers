---
title: useViewportDisplaySets
summary: A React hook that returns the display sets that a viewport has committed - the source and its layers - and its live Cornerstone viewport, updated when the viewport commits new content.
---

# useViewportDisplaySets

The `useViewportDisplaySets` hook returns the display sets that a viewport shows
now, and its live Cornerstone viewport.

## Overview

The hook reads the committed content of the pane from the
[Cornerstone Viewport Service](../services/data/CornerstoneViewportService.md),
not the pane's assignment in the grid. A pending assignment can belong to
another series, or still wait for a layer to load, so controls that act on the
viewport, such as the layer and window level menus, read this hook. The hook
updates when the pane's lifecycle state changes.

To list the display sets that could be added to a pane, use
`viewportGridService.getOpenRole` and `viewportGridService.isEligible` (see
[Viewport Grid Service](../services/ui/viewport-grid-service.md)).

## Import

```js
import { useViewportDisplaySets } from '@ohif/extension-cornerstone';
```

## Usage

```jsx
function ViewportLayerList({ viewportId }) {
  const { backgroundDisplaySet, foregroundDisplaySets } = useViewportDisplaySets(viewportId);

  return (
    <div>
      <div>
        <h3>Background</h3>
        <div>{backgroundDisplaySet?.SeriesDescription}</div>
      </div>

      <div>
        <h3>Foreground ({foregroundDisplaySets.length})</h3>
        {foregroundDisplaySets.map(ds => (
          <div key={ds.displaySetInstanceUID}>{ds.SeriesDescription}</div>
        ))}
      </div>
    </div>
  );
}
```

## Parameters

- `viewportId` (optional): The ID of the viewport to get display sets for. If not provided, uses the active viewport.

## Returns

- `viewport`: The live Cornerstone viewport of the pane, or null before it commits
- `viewportDisplaySets`: The display sets that the viewport shows, source first
- `backgroundDisplaySet`: The source display set of the viewport
- `foregroundDisplaySets`: The scalar layers drawn over the source

A SEG, an RTSTRUCT or a measurement SR is a collection of findings on the
source, not a display set of the viewport: it is not in these lists. Read the
segmentations of a pane with `useViewportSegmentations`.
