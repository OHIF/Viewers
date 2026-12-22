---
sidebar_position: 2
sidebar_label: UI Notification Service
title: UI Notification Service
summary: Documentation for OHIF's UI Notification Service, which provides a standardized way to display non-intrusive, contextual notifications for timely and relevant information to users throughout the application.
---

# UI Notification Service

Use `uiNotificationService` for messages that let a reader keep working.
For a required answer use a [modal](ui-modal-service.md) or a
[viewport dialog](ui-viewport-dialog-service.md).

## Interface

```ts
const { uiNotificationService } = servicesManager.services;
uiNotificationService.show({
  title: 'Export complete',
  message: 'The report is ready.',
  type: 'success',
  duration: 3000,
});
```

`show` takes a title and message. It also supports a position, duration,
duplicate suppression and an optional action with a label and an `onClick`
handler. Use `hide(id)` to dismiss a notification by id.

For an asynchronous operation pass `promise` and `promiseMessages`. Supply
`loading` text and `success` and `error` messages. The latter two can be
functions of the resolved value and the rejection, respectively.

## Implementations

`NotificationProvider` binds `show` and `hide` to this viewer's service.
To render a custom notification list, register a component that accepts
`options`. The registration has a separate lifetime from the provider.

```tsx
useEffect(
  () => uiNotificationService.setServiceImplementation({ customComponent: MyNotifications }),
  [uiNotificationService]
);
```
