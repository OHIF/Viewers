---
sidebar_position: 17
sidebar_label: 3D orientation controls
title: 3D viewport orientation controls
---

# 3D viewport orientation controls

In 3.13, the orientation menu in the top-left corner of a volume3d viewport showed the
Axial, Sagittal, and Coronal items. A click on an item changed the 3D viewport to a 2D MPR
viewport.

In 3.14, a volume3d viewport does not show this menu. In the basic, longitudinal,
segmentation, ultrasound pleura B-line, and preclinical 4D modes, an orientation cube in the
bottom-right corner is the default orientation control. A compass in the top-left corner is
optional.

The cube and the compass do not change the viewport to a 2D viewport. To get a 2D view,
select a different layout, for example MPR. The other viewports keep the orientation menu
with the Axial, Sagittal, and Coronal items.

These URL parameters change the controls:

| Parameter | Effect |
| --------- | ------ |
| `?customization=tools/volume3dCompass` | The 3D viewport shows the compass. |
| `?customization=tools/hideOrientationCube` | The 3D viewport does not show the cube. |

To use the two parameters together, put a comma between the names:
`?customization=tools/volume3dCompass,tools/hideOrientationCube`.

URL customizations are off by default. To use them, set
[`customizationUrlPrefixes`](../../platform/services/customization-service/specificCustomizations.md#customizationurlprefixes-app-config)
in the app config.

## Orientation cube

The 3D viewport of the basic, longitudinal, segmentation, ultrasound pleura B-line, and
preclinical 4D modes shows the cube. The cube turns with the volume, so it always shows the
current view direction. A click on a face of the cube moves the camera to that side of the
patient. When the click changes the direction, it also centers the volume.

The toolbar of the preclinical 4D mode has no layout button, so a 3D view in that mode needs
a custom configuration.

The cube does not show when the generic viewports are on (`useNextViewports` or
`useGenericViewport`). In this case, a 3D viewport has no orientation control by default. To
get one, show the compass.

The cube never shows in the capture preview, in a downloaded image, or in an image that you
copy to the clipboard. This is also true when "Include annotations" is on.

To remove the cube from all modes without a URL parameter, put this value in
`appConfig.customizationService`:

```js
customizationService: {
  global: {
    'cornerstone.orientationControllerTools': { enabled: { $set: [] } },
  },
},
```

To remove the cube from one mode only, use the route name of the mode: `basic`, `viewer`
(longitudinal), `segmentation`, `usAnnotation` (ultrasound pleura B-line), or
`dynamic-volume` (preclinical 4D). For example:

```js
customizationService: {
  mode: {
    viewer: {
      'cornerstone.orientationControllerTools': { enabled: { $set: [] } },
    },
  },
},
```

A `global` value of `cornerstone.orientationControllerTools` has priority over the `mode` value.
If you also set a `global` value, the `mode` value has no effect.

When `appConfig.customizationService` has a `global` or `mode` key, put all of the other
customizations under one of these keys. The viewer ignores all other top-level keys except
`requires` and `bootstrap`.

A custom mode that copies the basic `modeInstance` also gets the cube. A different custom
mode must add the `cornerstone.orientationControllerTools` customization to its `volume3d`
tool group. The tool group service removes the cube when the user leaves the mode.

## Orientation compass

The compass is off by default. To show the compass without a URL parameter, put this value
in `appConfig.customizationService`:

```js
customizationService: {
  global: {
    'cornerstone.showVolume3DCompass': { $set: true },
  },
},
```

The compass has these controls:

- S, I, R, L, A, and P. A click moves the camera to that side of the patient. The
  distance and the focal point do not change.
- A spin control. The spin turns the camera about the patient superior axis.

## New commands

The `@ohif/extension-cornerstone` commands module adds these commands:

- `setViewport3DViewDirection({ viewportId, direction })`: `direction` is `'S'`, `'I'`,
  `'R'`, `'L'`, `'A'`, or `'P'`.
- `rotateViewport3DBy({ viewportId, angle })`: `angle` is in degrees.
- `setViewport3DSpin({ viewportId, speed })`: each step of `speed` is 18 degrees per
  second. `0` stops the spin. A negative value reverses the direction.
