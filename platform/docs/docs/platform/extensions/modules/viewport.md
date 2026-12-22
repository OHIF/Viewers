---
sidebar_position: 5
sidebar_label: Viewport
title: Viewport Module
summary: Documentation for OHIF Viewport Module, which provides the React components that host a viewport of the grid - the Cornerstone host for images and the objects drawn on them, and the hosts for structured report text, PDFs and charts - and how a host reports that its viewport is ready.
---

# Module: Viewport

## Overview

A viewport component hosts one viewport of the grid. It shows the content that
the grid gives the viewport and lets the user interact with it. An extension can
register a Viewport Module by defining a `getViewportModule` method that returns
React components. OHIF uses viewport components for several kinds of data.

- Images in Cornerstone (cornerstone ext.): acquired images, reformats, fusion,
  3D, video, whole slide and ECG, and the images that a SEG, an RTSTRUCT, a
  measurement SR or a parametric map is drawn on
- Structured Reports without measurements, shown as text (DICOM SR ext.)
- Encapsulated PDFs as PDFs (DICOM pdf ext.)
- Charts (default ext.)

A SEG, an RTSTRUCT, a measurement SR and a parametric map have no viewport of
their own. They open in the Cornerstone host of the images that they reference.
See [roles](../../services/ui/viewport-grid-service.md#roles) in the Viewport Grid
Service.

The general pattern is that a mode can define which `Viewport` to use for which
specific `SOPClassHandlerId`, so if you want to fork just a single Viewport
component for a specialized mode, this is possible.

```jsx
// displaySet, dataSource
const getViewportModule = () => {
  const wrappedViewport = props => {
    return (
      <ExampleViewport
        {...props}
        onEvent={data => {
          commandsManager.runCommand('commandName', data);
        }}
      />
    );
  };

  return [{ name: 'example', component: wrappedViewport }];
};
```

## Choosing the host of a viewport

A mode lists its viewport components in the `viewports` of its layout, each
with the SOP class handlers whose display sets it shows.

```js
viewports: [
  {
    namespace: '@ohif/extension-cornerstone.viewportModule.cornerstone',
    displaySetsToDisplay: [
      '@ohif/extension-default.sopClassHandlerModule.image',
      '@ohif/extension-dicom-video.sopClassHandlerModule.dicom-video',
    ],
  },
  {
    namespace: '@ohif/extension-dicom-pdf.viewportModule.dicom-pdf',
    displaySetsToDisplay: ['@ohif/extension-dicom-pdf.sopClassHandlerModule.dicom-pdf'],
  },
],
```

The grid picks the host by the `SOPClassHandlerId` of the source display set. Only
the source chooses the host. The same host draws the layers, segmentations and
measurements of the viewport.

## Host props

A viewport component gets these props.

| Prop | Description |
| ---- | ----------- |
| `viewportId` | The id of the viewport |
| `content` | What the grid asks the viewport to show, with `source`, `layers`, `view`, `display` and `opened`. See [What a viewport shows](../../services/ui/viewport-grid-service.md#what-a-viewport-shows). |
| `displaySets` | The source display set, then its scalar layers that are loaded |
| `viewportOptions` | The viewport options, from the hanging protocol or the layout |
| `displaySetOptions` | The protocol options of each display set, aligned with `displaySets` |
| `dataSource` | The active data source |
| `viewportLabel` | The label of the viewport in a layout with more than one |
| `isHangingProtocolLayout` | Whether the layout is the layout of a hanging protocol |
| `onViewportReady` | Call it when the viewport shows its current content |

The extension's wrapper adds the managers, for example `servicesManager` and
`commandsManager`.

## Ready and committed

A viewport is ready when its host shows the current content or a final error.
The host calls `onViewportReady()` once that result is visible. When every viewport
of a layout is ready, the grid fires `VIEWPORTS_READY` and the layout's `onReady`
runs, for example the `onViewportDataInitialized` callbacks of a hanging protocol. A
host that never calls it keeps the layout from being ready.

The PDF host reports both a loaded document and a failure that the user can see.
While the document is loading, `result` is undefined.

```jsx title="extensions/dicom-pdf/src/viewports/EncapsulatedDocumentViewport.tsx (simplified)"
useEffect(() => {
  if (result) {
    onViewportReady?.();
  }
}, [result, onViewportReady]);
```

The Cornerstone host (`extensions/cornerstone/src/Viewport/OHIFCornerstoneViewport.tsx`)
gives its element to the
[Cornerstone Viewport Service](../../services/data/CornerstoneViewportService.md)
and forwards the content. It calls `onViewportReady` when `mount` resolves with
`committed` or `unchanged`, or when `RENDER_STATE_CHANGED` reports `committed` for
that content. The viewport is ready only after Cornerstone committed the display
sets.

```jsx
useEffect(() => {
  if (!element) {
    return;
  }
  let current = true;
  cornerstoneViewportService
    .mount(viewportId, { content, displaySets, viewportOptions, displaySetOptions })
    .then(({ status }) => {
      if (current && (status === 'committed' || status === 'unchanged')) {
        onViewportReady?.();
      }
    });
  return () => {
    current = false;
  };
}, [element, viewportId, content, displaySets, viewportOptions, displaySetOptions]);
```

A host registers its element with `useViewportElementRegistration(viewportId)`
of `@ohif/core`, so that components outside the viewport, such as the colorbar,
find it.

### `@ohif/app`

Viewport components are managed by the `ViewportGrid` Component. Three things
decide which one is used.

- Hanging Protocols
- The Layout Configuration
- Registered SopClassHandlers

![viewportModule-layout](../../../assets/img/viewportModule-layout.png)

<center><i>An example of three cornerstone Viewports</i></center>
