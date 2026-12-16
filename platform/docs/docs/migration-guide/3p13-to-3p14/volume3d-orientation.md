---
sidebar_position: 17
sidebar_label: 3D orientation menu
title: 3D viewport orientation menu
---

# 3D viewport orientation menu

In 3.13, the orientation menu of a volume3d viewport showed the Axial, Sagittal, and
Coronal items. A click on an item changed the 3D viewport to a 2D MPR viewport.

In 3.14, a volume3d viewport shows a compass in the orientation menu. The compass has
these controls:

- S, I, R, L, A, and P. A click moves the camera to that side of the patient. The
  distance and the focal point do not change.
- A spin control. The spin turns the camera about the patient superior axis.

The compass does not change the viewport to a 2D viewport. To get a 2D view, select a
different layout, for example MPR. Other viewports keep the Axial, Sagittal, and Coronal
menu.

## Orientation cube

In 3.14, the 3D viewport of the basic, longitudinal, and segmentation modes shows an
orientation cube in the bottom-right corner. The cube turns with the volume, so it always
shows the current view direction. A click on a face of the cube moves the camera to that
side of the patient. When the click changes the direction, it also centers the volume.

The cube does not show when the generic viewports are on (`useNextViewports` or
`useGenericViewport`).

The cube never shows in the capture preview, in a downloaded image, or in an image that you
copy to the clipboard. This is also true when "Include annotations" is on.

To remove the cube, remove its tool block from the `volume3d` tool group of the mode. The
keys are the route names: `basic`, `viewer` (longitudinal), and `segmentation`. Put
this `mode` block in `appConfig.customizationService` (the object form, not the array form),
or in a `?customization=` module (URL customizations are off by default):

```jsonc
{
  "mode": {
    "viewer": {
      "toolGroupAdditions": { "volume3d": { "$set": [] } }
    }
  }
}
```

When `appConfig.customizationService` has a `mode` key, put the other customizations under
`global`, because the viewer ignores all other top-level keys except `requires` and
`bootstrap`.

A custom mode that copies the basic `modeInstance` also gets the cube. If that mode has its
own `onModeExit`, it must call the basic `onModeExit`, which disables the cube.

## New commands

The `@ohif/extension-cornerstone` commands module adds these commands:

- `setViewport3DViewDirection({ viewportId, direction })`: `direction` is `'S'`, `'I'`,
  `'R'`, `'L'`, `'A'`, or `'P'`.
- `rotateViewport3DBy({ viewportId, angle })`: `angle` is in degrees.
- `setViewport3DSpin({ viewportId, speed })`: each step of `speed` is 18 degrees per
  second. `0` stops the spin. A negative value reverses the direction.
