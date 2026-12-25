---
title: useViewportDisplaySets
summary: A React hook that returns the display sets that a viewport has committed - the source and its layers - and its live Cornerstone viewport, updated when the viewport commits new content.
---

# useViewportDisplaySets

The `useViewportDisplaySets` hook returns the display sets that a viewport shows
now, and its live Cornerstone viewport.

## Overview

The hook reads what is drawn from the
[Cornerstone Viewport Service](../services/data/CornerstoneViewportService.md). The
grid can already ask for another series, or still wait for a layer to load. Controls
that act on the picture, such as the layer and window level menus, therefore read
this hook and not `viewportGridService.get`. The hook updates on
`RENDER_STATE_CHANGED`.

To list the display sets that could be added to a viewport, use
`viewportGridService.getOpenRole` and `viewportGridService.isEligible`. See the
[Viewport Grid Service](../services/ui/viewport-grid-service.md#eligibility-and-scope).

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

- `viewport`: The live Cornerstone viewport, or null before it commits
- `viewportDisplaySets`: The display sets that the viewport shows, source first
- `backgroundDisplaySet`: The source display set of the viewport
- `foregroundDisplaySets`: The scalar layers drawn over the source

A SEG, an RTSTRUCT or a measurement SR shows on the source and is not in these
lists. Read the segmentations of a viewport with
[`useViewportSegmentations`](./useViewportSegmentations.md).
