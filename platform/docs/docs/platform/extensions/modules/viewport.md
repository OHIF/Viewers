---
sidebar_position: 5
sidebar_label: Viewport
title: Viewport Module
summary: Documentation for OHIF Viewport Module, which provides the React components that host a pane of the viewport grid - the Cornerstone host for images and the objects drawn on them, and the hosts for structured report text, PDFs and charts - and how a host reports that its pane is ready.
---

# Module: Viewport

## Overview

A viewport component hosts one pane of the viewport grid: it shows the pane's
assignment and lets the user interact with it. An extension can register a
Viewport Module by defining a `getViewportModule` method that returns React
components. Currently, we use viewport components to add support for:

- Images in Cornerstone (cornerstone ext.): acquired images, reformats, fusion,
  3D, video, whole slide and ECG, and the images that a SEG, an RTSTRUCT, a
  measurement SR or a parametric map is drawn on
- Structured Reports without measurements, shown as text (DICOM SR ext.)
- Encapsulated PDFs as PDFs (DICOM pdf ext.)
- Charts (default ext.)

A SEG, an RTSTRUCT, a measurement SR and a parametric map have no viewport of
their own. They open in the Cornerstone host of the images that they reference,
as a collection of findings or as a layer (see
[Viewport Grid Service](../../services/ui/viewport-grid-service.md#roles)).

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

## Choosing the host of a pane

A mode lists its viewport components in the `viewports` of its layout, each
with the SOP class handlers whose display sets it shows:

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

The grid picks the host of a pane by the `SOPClassHandlerId` of the pane's
source display set. Only the source chooses the host: the layers and the
collections of a pane are drawn by the host of its source.

## Host props

A viewport component gets these props:

| Prop | Description |
| ---- | ----------- |
| `viewportId` | The id of the pane |
| `assignment` | The pane assignment of the grid: `source`, `opened`, `layers`, `view` and `display` |
| `displaySets` | The source display set, then its scalar layers that are loaded |
| `viewportOptions` | The viewport options of the pane, from the hanging protocol or the layout |
| `displaySetOptions` | The protocol options of each display set, aligned with `displaySets` |
| `dataSource` | The active data source |
| `viewportLabel` | The label of the pane in a multi-pane layout |
| `isHangingProtocolLayout` | Whether the layout is the layout of a hanging protocol |
| `onViewportReady` | Call it when the pane shows its current assignment |

The extension's wrapper adds the managers, for example `servicesManager` and
`commandsManager`.

## Ready and committed

A pane is ready when its host shows the current assignment or a final error.
The host calls `onViewportReady()` once that result is visible. The grid marks the pane ready for that assignment
(`viewportGridService.markViewportReady`). When every pane of a layout is ready,
the grid fires `VIEWPORTS_READY` and the layout's `onReady` runs, for example
the `onViewportDataInitialized` callbacks of a hanging protocol. A host that
never calls it keeps the layout from being ready.

For example, the PDF host reports both a loaded document and a failure that
the user can see. While the document is loading, `result` is undefined.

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
and forwards the assignment. It calls `onViewportReady` when the service
committed that assignment: when `setViewportAssignment` resolves with
`committed` or `unchanged`, or when `VIEWPORT_STATE_CHANGED` reports
`committed` for it. A requested mount is not ready: the pane is ready only
after Cornerstone committed the display sets.

```jsx
useEffect(() => {
  if (!element) {
    return;
  }
  let current = true;
  cornerstoneViewportService
    .setViewportAssignment(viewportId, { assignment, displaySets, viewportOptions, displaySetOptions })
    .then(({ status }) => {
      if (current && (status === 'committed' || status === 'unchanged')) {
        onViewportReady?.();
      }
    });
  return () => {
    current = false;
  };
}, [element, viewportId, assignment, displaySets, viewportOptions, displaySetOptions]);
```

A host registers its element with `useViewportElementRegistration(viewportId)`
of `@ohif/core`, so that components outside the pane, such as the colorbar,
find it.

### `@ohif/app`

Viewport components are managed by the `ViewportGrid` Component. Which Viewport
component is used depends on:

- Hanging Protocols
- The Layout Configuration
- Registered SopClassHandlers

![viewportModule-layout](../../../assets/img/viewportModule-layout.png)

<center><i>An example of three cornerstone Viewports</i></center>
