---
id: image-panes
sidebar_position: 1
title: One viewport for images
summary: Why OHIF 3.15 replaces the stack, volume, SEG, RTSTRUCT, parametric map and tracking viewports with one Cornerstone host, what a pane is made of, and which content keeps a viewport of its own.
---

# One viewport for images

In 3.14 the content of a pane decided which component drew it. A CT opened in a
stack viewport and its MPR in a volume viewport. A SEG had its own viewport, and
so did an RTSTRUCT, a parametric map and a tracked series. Moving between them
meant replacing one viewport with another, then updating every piece of code
that still held the old one.

In 3.15 a single Cornerstone host draws all of these. Its planar viewport shows
the acquired images or cuts any other plane from them. Turning a series into an
MPR keeps the pane, its tools and its findings.

## What this removes from a mode

The longitudinal mode shows the effect. It used to register the tracking
viewport for the same images that the basic mode already handled. Tracking now
belongs to the mode and its panels, so the whole list goes away and the mode
inherits the layout of the basic mode.

```diff title="modes/longitudinal/src/index.ts"
 export const tracked = {
   measurements: '@ohif/extension-measurement-tracking.panelModule.trackedMeasurements',
   thumbnailList: '@ohif/extension-measurement-tracking.panelModule.seriesList',
-  viewport: '@ohif/extension-measurement-tracking.viewportModule.cornerstone-tracked',
 };

 export const longitudinalInstance = {
   ...basicLayout,
   props: {
     ...basicLayout.props,
     leftPanels: [tracked.thumbnailList],
     rightPanels: [cornerstone.segmentation, tracked.measurements],
-    viewports: [
-      {
-        namespace: tracked.viewport,
-        displaySetsToDisplay: basicLayout.props.viewports[0].displaySetsToDisplay,
-      },
-      ...basicLayout.props.viewports,
-    ],
   },
 };
```

The basic mode lost its SEG, RTSTRUCT and parametric map entries for the same
reason. The mode still lists their SOP class handlers, because the viewer has to
decode those objects before it can draw them.

## What a pane is made of

A pane has one **source**, the images it draws. Everything else is placed on
top of the source in one of two roles.

| Role | What it is | Examples |
| --- | --- | --- |
| Source | The images of the pane. They choose which viewport hosts it. | CT, MR, PET, a video, a whole slide |
| Layer | Pixel values drawn over the source with their own colormap and opacity | The PET of a fusion, a parametric map |
| Collection | Findings with their own access, either view or edit | SEG, RTSTRUCT, a measurement SR, the reader's own drawings |

This explains why a SEG no longer needs a viewport. It is a collection of
findings, and the pane that shows it is an ordinary image pane. It also
explains why hiding a finding in one pane leaves the others alone, because
access belongs to the pane and not to the stored object.

## Content with a viewport of its own

- **3D rendering** uses the `volume3d` viewport type inside the Cornerstone
  host. It needs WebGL and shows segmentations as surfaces.
- **Video, whole slide and ECG** open in the Cornerstone host with their own
  native viewport and controls.
- **PDF, text reports and charts** keep separate viewports. A structured report
  without measurements is a text report.
- **Your own content** can still register a viewport. The way it receives its
  data and reports that it is ready has changed, as described in
  [Update a custom viewport](../for-agents/3-modes-and-protocols.md#update-a-custom-viewport).

## Drawing without a GPU

`useCPURendering` was an all-or-nothing switch, and the fallback notice warned
that MPR and segmentation overlays might be missing. The replacement is
`renderBackend`. With `'auto'` a planar pane uses the GPU when it can and
otherwise draws the same content on the CPU, including MPR, fusion and
labelmaps. A 3D pane still needs WebGL.

Keep `showCPUFallbackMessage` on if your readers should know that a workstation
is slower than expected. An explicit `renderBackend: 'cpu'` skips the notice
because the choice was yours.

## Comparing pictures with 3.14

Expect small differences in the pixels. Cornerstone 6 applies opacity as
configured, starts some reformats on a different slice and picks a default
window from the decoded data. Compare the same series, plane, slice and window
before you report a difference, and replace screenshot baselines only after a
reader has looked at them. The
[Cornerstone rendering notes](https://github.com/cornerstonejs/cornerstone3D/blob/ba5b5eac93fe235c1791f69636d754750724eb30/packages/docs/docs/migration-guides/6x/for-agents/2-rendering-changes.md)
describe each one.
