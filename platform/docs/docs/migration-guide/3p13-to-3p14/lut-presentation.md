---
sidebar_position: 19
sidebar_label: LUT presentation
title: LUT presentation keyed by display set
---

# LUT presentation keyed by display set

`LutPresentation.properties` now has one shape for every viewport type: a record
of the explicit appearance of each display set, keyed by `displaySetInstanceUID`.

```ts
interface LutPresentation {
  viewportType: string;
  /** Explicit overrides for each display set. Key: displaySetInstanceUID. */
  properties: Record<string, ViewportPresentation>;
}
```

## What changed

In 3.13 the shape depended on the viewport that saved it:

| Viewport type | 3.13 `properties` | 3.14 `properties` |
|---|---|---|
| Stack | one properties object | `{ [displaySetInstanceUID]: properties }` |
| Volume (MPR, fusion) | a `Map` keyed by volume id (`${volumeLoaderSchema}:${displaySetInstanceUID}`) | `{ [displaySetInstanceUID]: properties }`, one entry per volume |
| Native (`useNextViewports`) | the source binding's presentation only | `{ [displaySetInstanceUID]: properties }`, one entry per binding |

A stack, a volume and a native viewport of the same display sets share one LUT
presentation id. Because the shapes differed, a stack could not read what a volume
saved: going from MPR back to a stack lost the inversion and the window level.
The record also serializes to JSON, which a `Map` does not.

Values the viewport computes or reports by default are left out:

- A window the viewport computes from the image is left out, so a stack goes back to its
  per-image window after a round trip through MPR. A legacy volume has no flag for a
  computed window, so its window is compared with the default window of the volume; when
  that default can't be read from the metadata (a VOI LUT Sequence, a PT volume, or a
  volume without a window), the window is saved.
- The VOI LUT function is saved only when a user set it, not when it comes from the file.
- The gray ramp a volume reports as its colormap ("Grayscale", or "X Ray" once inverted)
  is left out; the inversion is saved as `invert`.
- Sharpening and smoothing are saved only when they are not 0.

## Migrating

Code that reads `useLutPresentationStore` or `cornerstoneViewportService.getPresentations()`
and handles `properties` needs to read the entry of a display set:

```ts
/** 3.13 */
const properties =
  lutPresentation.properties instanceof Map
    ? lutPresentation.properties.get(`cornerstoneStreamingImageVolume:${displaySetInstanceUID}`)
    : lutPresentation.properties;

/** 3.14 */
const properties = lutPresentation.properties[displaySetInstanceUID];
```

Code that writes a LUT presentation, for example through
`cornerstoneViewportService.setPresentations()` or `useLutPresentationStore`, must write
the 3.14 shape. A viewport ignores a 3.13 shape without an error: it finds no entry for its
display sets, so it keeps its default appearance.

```ts
/** 3.14 */
setLutPresentation(lutPresentationId, {
  viewportType: 'stack',
  properties: { [displaySetInstanceUID]: { invert: true, voiRange: { lower: -160, upper: 240 } } },
});
```

The internal viewport backends' `setLutPresentation` takes the viewport's display set UIDs
as a third argument, since a stack applies the entry of its first display set and a volume
applies each entry to its volume.
