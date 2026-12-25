---
id: image-panes
sidebar_position: 1
title: One viewport for images
summary: OHIF 3.15 uses one Cornerstone viewport for stacks, MPR, fusion, SEG, RTSTRUCT, parametric maps and tracked series. This page says what a viewport shows, which content keeps its own viewport, and what happens without a GPU.
---

import Screenshots, { BeforeAfter } from '@site/src/components/Screenshots';

# One viewport for images

In OHIF 3.14, the type of object decided which viewport component drew it. A CT opened
in a stack viewport, and another plane needed a volume viewport. A SEG, an RTSTRUCT, a
parametric map and a tracked series each had a component of their own.

In OHIF 3.15, one viewport draws all of these. It shows the slices as they were acquired
and cuts any other plane from the same series. When the user changes the plane, the
viewport stays, and so do its tools and overlays.

<BeforeAfter wide>

[![OHIF 3.14 draws a CT in an image viewport and replaces it with a SEG viewport when the user opens a SEG. An RTSTRUCT, an SR and a parametric map have one viewport each](../../../assets/img/migration-3p15/diagram-viewport-before.svg)](../../../assets/img/migration-3p15/diagram-viewport-before.svg)
Opening a SEG replaces the viewport of the CT with another one.

[![OHIF 3.15 draws the series, its layers and the segmentations and measurements in one planar viewport, which stays when a SEG opens and when the plane changes](../../../assets/img/migration-3p15/diagram-viewport-after.svg)](../../../assets/img/migration-3p15/diagram-viewport-after.svg)
The viewport stays, and the SEG is drawn on the images in it.

</BeforeAfter>

## Code that you can delete

The Basic Viewer needed a tracked viewport for images that the basic mode could already
show. In 3.15 the tracking lives in the panels, so the extra viewport is gone.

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

The basic mode dropped its SEG, RTSTRUCT and parametric map viewports for the same
reason. Keep their **SOP class handlers** in your mode. OHIF needs them to read the
objects.

## What a viewport shows

A SEG or a PET fusion is not a special kind of viewport any more. Every viewport shows
one series, with other things on top.

| Part | What it is | Examples |
| --- | --- | --- |
| `source` | The series that the viewport draws. | CT, MR, PET, video, whole-slide image |
| `layers` | Pixels on top of the series, with their own colors and opacity. | The PET of a PET/CT fusion, a parametric map |
| `display` | The segmentations and measurements that show here, and which of them can be edited here. | SEG, RTSTRUCT, measurement SR, new drawings |

Each viewport has its own answer. If you hide or lock a segmentation in one viewport,
the others do not change.

The overlay menu in the corner of a viewport works the same way. **Foreground** adds a
layer. **Segmentation** adds a saved segmentation or report to what the viewport already
shows. The buttons have the same names as in 3.14.

<BeforeAfter>

[![OHIF 3.14 overlay menu with Foreground and Segmentation](../../../assets/img/migration-3p15/overlay-menu-before.webp)](../../../assets/img/migration-3p15/overlay-menu-before.webp)

[![OHIF 3.15 overlay menu with Foreground and Segmentation](../../../assets/img/migration-3p15/overlay-menu-after.webp)](../../../assets/img/migration-3p15/overlay-menu-after.webp)

</BeforeAfter>

## What still has its own viewport

- **3D rendering** uses the `volume3d` type of the same Cornerstone component. It needs
  WebGL, and it shows a segmentation as a surface.
- **Video, whole-slide images and ECG** open in the same component too, each with its own
  viewport type and controls.
- **PDFs, charts and reports without measurements** keep their own components.
- **Your own viewports** still work. Their props and the way they report that they are
  ready have changed. See
  [Update a custom viewport](../for-agents/3-modes-and-protocols.md#update-a-custom-viewport).

<Screenshots>

[![A 3D rendering beside three planar viewports](../../../assets/img/migration-3p15/viewport-3d.webp)](../../../assets/img/migration-3p15/viewport-3d.webp)
3D rendering beside three planes.

[![An endoscopy video in the viewer](../../../assets/img/migration-3p15/viewport-video.webp)](../../../assets/img/migration-3p15/viewport-video.webp)
Video.

[![A whole-slide pathology image with an overview map](../../../assets/img/migration-3p15/viewport-wsi.webp)](../../../assets/img/migration-3p15/viewport-wsi.webp)
Whole-slide image.

[![A PDF document in the viewer](../../../assets/img/migration-3p15/viewport-pdf.webp)](../../../assets/img/migration-3p15/viewport-pdf.webp)
PDF.

</Screenshots>

## Without a GPU

`renderBackend` replaces `useCPURendering`.

- `'auto'` is the default. It uses WebGL and falls back to the CPU. The CPU draws MPR,
  fusion and labelmaps too, which it could not do in 3.14. Only 3D needs WebGL.
- `'cpu'` always uses the CPU.

`showCPUFallbackMessage` tells users when the viewer fell back to the CPU. It stays quiet
when you chose `'cpu'` yourself.

Here is the same CT in MPR, on the CPU in both versions.

<BeforeAfter>

[![OHIF 3.14 on the CPU with three empty MPR viewports](../../../assets/img/migration-3p15/cpu-mpr-before.webp)](../../../assets/img/migration-3p15/cpu-mpr-before.webp)
`useCPURendering: true` leaves the MPR viewports empty.

[![OHIF 3.15 on the CPU with axial, sagittal and coronal views of the CT](../../../assets/img/migration-3p15/cpu-mpr-after.webp)](../../../assets/img/migration-3p15/cpu-mpr-after.webp)
`renderBackend: 'cpu'` draws all three planes.

</BeforeAfter>

## Frame View

Frame View shows neighboring images side by side. It starts with the image that the user is
on. From image 31, a 4 × 4 grid shows images 31 to 46. One step of the mouse wheel moves all of
them, to 32 to 47. Past the end of the series, the last image repeats.

A viewport that you turn to another plane leaves the strip and scrolls by itself. It joins again when
you turn it back. When an image cannot be read, only the viewport in its place says so, until you
scroll on.

## Livewire on a series scanned at an angle

Some series, such as many head MRs, are scanned at an angle to the patient. An MPR plane can then
cut across the rows and columns of the images. The Livewire tool draws nothing in such a plane, and
the viewer shows no message. Draw on the acquired images, or use a freehand contour. On an upright
CT, Livewire works in the axial and coronal planes.

## Small differences in the picture

Pictures from 3.14 and 3.15 are not identical. Cornerstone 6 applies the opacity of
layers and fills exactly, can start a reformatted plane on another slice, and takes the
first window from the pixel data.

Before you report a difference, compare the same series, plane, slice and window. Ask a
clinician or a QA reviewer before you replace a reference image in your visual tests. The
[Cornerstone rendering notes](https://github.com/cornerstonejs/cornerstone3D/blob/v6.0.0-beta.31/packages/docs/docs/migration-guides/6x/for-agents/2-rendering-changes.md)
list every intended change.
