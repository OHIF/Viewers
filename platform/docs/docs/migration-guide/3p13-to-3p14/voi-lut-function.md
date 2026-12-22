---
sidebar_position: 17
sidebar_label: VOI LUT Function
title: VOI LUT Function in the window level readout
---

# VOI LUT Function in the window level readout

OHIF 3.14 uses the VOI LUT Function (0028,1056) of the image when it converts
between a VOI range and a window. This change needs the VOI LUT Function support
of Cornerstone3D ([cornerstonejs/cornerstone3D#2856](https://github.com/cornerstonejs/cornerstone3D/pull/2856)).

## What a user sees

- The window level overlay item (`ohif.overlayItem.windowLevel`) shows a label
  before `W:` when the function in effect is not LINEAR:
  - `Exact W: 400 L: 40` for LINEAR_EXACT.
  - `Sigmoid W: 400 L: 40` for SIGMOID.
- When a VOI LUT Sequence maps the display, the label is `VOI LUT`. The W/L
  values then do not describe the display.
- A LINEAR_EXACT image with a window of W 400 / C 40 now reads `Exact W: 400 L: 40`.
  Before 3.14, the overlay showed `W: 401 L: 41`.
- The overlay shows the W/L values with the precision of the input step. The
  step is the RescaleSlope, and 1 when the image has no slope. One input step changes W by one step and L by
  half a step. Thus W rounds to the step, and L rounds to half the step. The
  overlay removes trailing zeros.
  - A CT image (step 1) reads `W: 400 L: 40` or `W: 401 L: 40.5`. A drag to
    W 523.457 / L 61.228 reads `W: 523 L: 61`.
  - A step with more than 4 decimals rounds to one significant digit. A step
    of 0.00369 shows W in steps of 0.004 and L in steps of 0.002.
  - Float data with no RescaleSlope, a PT image in SUV, and an image that a VOI
    LUT Sequence maps, use `utilities.roundNumberTrim(value, 3)` of
    Cornerstone3D. A PT series often has a different RescaleSlope on each slice,
    so the series has no single step.
- A typed W/L preset on a LINEAR_EXACT image gives the exact range. For example,
  W 400 / C 40 gives -160..240, not -160..239.

## What code must change

Code that converts between a VOI range and a window must pass the VOI LUT
Function of the viewport as the third parameter:

```ts
import { utilities } from '@cornerstonejs/core';
import { getViewportAdapter } from '@ohif/extension-cornerstone';

// The adapter works for a legacy and a native viewport. dataId is optional.
const { VOILUTFunction } = getViewportAdapter(viewport).getVOILUTState(dataId);
const { windowWidth, windowCenter } = utilities.windowLevel.toWindowLevel(
  lower,
  upper,
  VOILUTFunction
);
const range = utilities.windowLevel.toLowHighRange(windowWidth, windowCenter, VOILUTFunction);
```

Without the function, both conversions use LINEAR. A LINEAR_EXACT image then
reads W 401 / C 40.5, and a typed window gives a range that is one unit short.

OHIF code that already passes the function:

- `useViewportRendering` (the readout, `setWindowLevel` and `setVOIRange`).
- The `setWindowLevel` viewport operation of the legacy and the native viewports.
- The hanging protocol `voi` option of a stack and of a volume.
- The default VOI range of a native viewport from the `voiLutModule` metadata.

## New values of `useViewportRendering`

- `VOILUTFunction`: the VOI LUT Function in effect (`'LINEAR'`, `'LINEAR_EXACT'`
  or `'SIGMOID'`), or `undefined` when the viewport does not report it.
  `undefined` converts as LINEAR.
- `voiLUTSequenceApplied`: `true` when a VOI LUT Sequence maps the display.
  A native viewport reports the value when the display set changes. A legacy
  viewport also reports the value when the display set changes, through
  `StackViewport.getVOILUTState` and `BaseVolumeViewport.getVOILUTState` of
  Cornerstone3D (cornerstonejs/cornerstone3D#3190). With an older
  Cornerstone3D, a legacy viewport reports the value only in the
  `VOI_MODIFIED` event.

- `activeDisplaySetInstanceUID`: the display set that the W/L controls act on.
  In a fusion viewport, this display set is the top foreground layer (for
  example the PT).

The `voi` property that the overlay items get also has the two VOI LUT values,
and `displaySetInstanceUID` (the layer that the W/L values describe). The
overlay takes the input step from that layer. A custom
overlay item that inherits from `ohif.overlayItem.windowLevel` keeps its
customization contract.
