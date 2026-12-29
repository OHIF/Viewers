---
sidebar_position: 3
sidebar_label: UI Modal Service
title: UI Modal Service
summary: Documentation for OHIF's UI Modal Service, which enables displaying centered, non-draggable modal windows for focused user interaction, with support for custom components and content throughout the application.
---

# UI Modal Service

Use `uiModalService` to show a centered window with one task for the reader.
Use the [dialog service](ui-dialog-service.md) for multiple windows.

## Interface

```tsx
const { uiModalService } = servicesManager.services;
uiModalService.show({
  title: 'Export measurements',
  content: ExportMeasurements,
  contentProps: { studyInstanceUID },
  shouldCloseOnEsc: true,
  shouldCloseOnOverlayClick: false,
});
```

`show` accepts the content component and props, a title, optional CSS classes
and the dismissal options. `hide()` clears the current modal. The service also
closes the modal on mode exit.

## Implementations

`ModalProvider` passes the content its `contentProps`, `show` and `hide`.
Use those callbacks to advance a dialog or to close it.

### Custom Component

A custom modal renderer receives `isOpen`, `onClose`, `title` and `children`.
Bind it to this viewer and release it on unmount.

```tsx
useEffect(
  () => uiModalService.setServiceImplementation({ customComponent: MyModal }),
  [uiModalService]
);
```
