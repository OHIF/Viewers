---
id: image-panes
sidebar_position: 1
title: One viewport for images
summary: Why OHIF 3.15 replaces the stack, volume, SEG, RTSTRUCT, parametric map, and tracking viewports with one Cornerstone host, how viewport panes are structured, and which content still uses dedicated viewports.
---

import Screenshots, { BeforeAfter } from '@site/src/components/Screenshots';

# One viewport for images

In OHIF 3.14, the kind of DICOM object you opened dictated which React viewport
component rendered it. A CT opened in a stack viewport, switching to MPR
swapped it out for a volume viewport, and opening a SEG, RTSTRUCT, parametric
map, or tracked series each brought in its own specialized viewport module.
Moving between views meant tearing down one viewport and mounting another, then
patching every listener and service that still held a reference to the old one.

In OHIF 3.15, a single Cornerstone viewport host handles all of those cases.
Its **planar** viewport renders acquired slices and cuts arbitrary reformats
(axial, sagittal, coronal, or oblique) from the same viewport instance. When a
user turns a series into an MPR, the viewport stays in place along with its
tools, overlays, and findings.

:::note Viewport vs. pane in 3.15
In the 3.15 APIs, you will see `ViewportGridService` refer to each slot in the
layout as a **pane** (`PaneAssignment`, `PaneDisplay`, `getPaneLoadState`).
A pane is the grid's declaration of *what* should be shown in that slot; the
Cornerstone **viewport** is the live rendering instance mounted inside it.
:::

## What this deletes from custom modes

The built-in longitudinal mode shows how much boilerplate disappears. In 3.14,
it had to register a separate `cornerstone-tracked` viewport module for the
exact same image types the basic mode already handled. In 3.15, tracking lives
in the mode and its panels rather than in a special viewport, so the extra
viewport wiring goes away and the mode inherits the basic layout directly:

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

The basic mode drops its dedicated SEG, RTSTRUCT, and parametric map viewport
entries for the exact same reason. Keep their **SOP class handlers** registered
in your mode, though—OHIF still needs those handlers to decode the DICOM
objects before the image viewport can display them.

## What a pane is made of

Instead of treating a SEG or a PET fusion as a different kind of viewport,
OHIF 3.15 models every viewport pane as one **source** with optional overlays
in two roles:

| Role | What it represents | Examples |
| --- | --- | --- |
| **Source** | The primary data rendered in the pane. The source determines which viewport host mounts. | CT, MR, PET, video, whole-slide image |
| **Layer** | Scalar pixel data rendered on top of the source with its own colormap and opacity. | The PET overlay in a PET/CT fusion, a parametric map |
| **Collection** | Findings overlaid on the source, each with its own view or edit access. | SEG, RTSTRUCT, measurement SR, annotations drawn during the session |

Viewed this way, a SEG doesn't need its own viewport—it's just a collection of
findings displayed over an ordinary image pane. Because access rules live on
the pane rather than on the stored object, hiding or locking a collection in
one viewport leaves every other viewport unaffected.

The overlay menu in the corner of a viewport follows the same model. **Foreground**
adds a layer. **Findings** adds a collection, and takes the place of the old
**Segmentation** entry:

<BeforeAfter>

[![OHIF 3.14 overlay menu with Foreground and Segmentation](../../../assets/img/migration-3p15/overlay-menu-before.webp)](../../../assets/img/migration-3p15/overlay-menu-before.webp)

[![OHIF 3.15 overlay menu with Foreground and Findings](../../../assets/img/migration-3p15/overlay-menu-after.webp)](../../../assets/img/migration-3p15/overlay-menu-after.webp)

</BeforeAfter>

## What still has its own viewport

Not everything fits in a 2D planar image viewport:

- **3D rendering** uses the `volume3d` viewport type inside the Cornerstone
  host. It still requires WebGL and renders segmentations as 3D surfaces.
- **Video, whole-slide imaging, and ECG** also open inside the Cornerstone host,
  using their own native viewport types and playback or navigation controls.
- **PDFs, non-measurement text SRs, and charts** keep their own dedicated
  viewports. (A structured report with no measurements is treated as a text
  report rather than a findings collection.)
- **Custom viewports** are still supported if you render proprietary content.
  The props they receive and how they signal readiness have changed—see
  [Update a custom viewport](../for-agents/3-modes-and-protocols.md#update-a-custom-viewport).

<Screenshots>

[![A 3D rendering beside three planar viewports](../../../assets/img/migration-3p15/viewport-3d.webp)](../../../assets/img/migration-3p15/viewport-3d.webp)
3D rendering, beside three planar viewports.

[![An endoscopy video in the viewer](../../../assets/img/migration-3p15/viewport-video.webp)](../../../assets/img/migration-3p15/viewport-video.webp)
Video.

[![A whole-slide pathology image with an overview map](../../../assets/img/migration-3p15/viewport-wsi.webp)](../../../assets/img/migration-3p15/viewport-wsi.webp)
Whole-slide imaging.

[![A PDF document in the viewer](../../../assets/img/migration-3p15/viewport-pdf.webp)](../../../assets/img/migration-3p15/viewport-pdf.webp)
PDF.

</Screenshots>

## Rendering without a GPU

In 3.14, `useCPURendering` was an all-or-nothing boolean, and falling back to
CPU meant warning users that MPR and segmentation overlays might disappear.

3.15 replaces it with `renderBackend`:

- Set `renderBackend: 'auto'` (the default) to use WebGL when available and
  automatically fall back to CPU rendering on planar viewports when it isn't.
  Unlike 3.14, the CPU path renders MPR, fusion, and labelmaps too. Only 3D
  viewports still require WebGL.
- Keep `showCPUFallbackMessage` enabled if you want users notified when a
  workstation drops to CPU rendering and feels slower than expected. If you
  explicitly configure `renderBackend: 'cpu'`, OHIF suppresses that banner
  since CPU rendering was intentional.

The same CT in MPR, with CPU rendering forced in both versions:

<BeforeAfter>

[![OHIF 3.14 on the CPU: three empty MPR viewports](../../../assets/img/migration-3p15/cpu-mpr-before.webp)](../../../assets/img/migration-3p15/cpu-mpr-before.webp)
`useCPURendering: true` leaves the MPR viewports empty.

[![OHIF 3.15 on the CPU: axial, sagittal and coronal views of the CT](../../../assets/img/migration-3p15/cpu-mpr-after.webp)](../../../assets/img/migration-3p15/cpu-mpr-after.webp)
`renderBackend: 'cpu'` draws all three planes.

</BeforeAfter>

## Expect small visual differences from 3.14

When you compare screenshots side by side against 3.14, expect minor pixel
differences. Cornerstone 6 applies layer and fill opacity accurately (3.14
volume viewports dimmed some layers), may land on a different default slice for
certain reformats, and picks initial window/level settings directly from the
decoded pixel data.

Before filing a visual regression, make sure you are comparing the exact same
series, orientation, slice, and window/level—and only update visual test
baselines after a clinician or QA reviewer has verified them. The
[Cornerstone rendering notes](https://github.com/cornerstonejs/cornerstone3D/blob/ba5b5eac93fe235c1791f69636d754750724eb30/packages/docs/docs/migration-guides/6x/for-agents/2-rendering-changes.md)
catalogue every intentional rendering change in detail.
