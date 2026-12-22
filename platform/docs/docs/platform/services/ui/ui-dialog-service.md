---
sidebar_position: 4
sidebar_label: UI Dialog Service
title: UI Dialog Service
summary: Documentation for OHIF's UI Dialog Service, which provides streamlined dialog windows for user attention, input collection, and information display, with methods for creating and dismissing multiple dialogs throughout the application.
---

# UI Dialog Service

Use `uiDialogService` when a reader needs to move a window or keep multiple
windows open. To display a question over a particular viewport, use the
[viewport dialog service](ui-viewport-dialog-service.md).

## Interface

```tsx
const { uiDialogService } = servicesManager.services;
const id = uiDialogService.show({
  id: 'measurement-details',
  title: 'Measurement details',
  content: MeasurementDetails,
  contentProps: { measurementId },
  isDraggable: true,
  defaultPosition: { x: 30, y: 30 },
});
```

Use a distinct `id` for each dialog. `updatePosition(id, { x, y })` moves it,
`hide(id)` closes it, and `hideAll()` closes all dialogs for this viewer.
`isEmpty()` reflects a call to `show` or `hide` immediately. The service
dismisses its dialogs on mode exit.

## Implementations

`DialogProvider` renders a managed dialog for each entry. The content receives
its `contentProps` and a `hide` callback. To substitute a renderer, use
`uiDialogService.setServiceImplementation({ customComponent: MyDialog })`.
Release the binding when the renderer is no longer needed.
