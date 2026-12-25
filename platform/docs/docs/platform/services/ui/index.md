---
sidebar_position: 1
sidebar_label: Overview
title: UI Services Overview
summary: Overview of OHIF's UI services architecture, which enables consistent UI interactions across the application through React context providers and service implementations, allowing extensions to leverage components like modals, notifications, and dialogs.
---

# UI services

Use the service on `servicesManager.services` from the viewer that owns the
interaction. An extension can call it in a command, an event handler or a
component. Each viewer has its own service instances.

| Task | Service |
| --- | --- |
| Show a transient message or report progress | [Notification](ui-notification-service.md) |
| Ask for input in a single centered window | [Modal](ui-modal-service.md) |
| Keep several independently movable windows open | [Dialog](ui-dialog-service.md) |
| Ask a question in a particular viewport | [Viewport dialog](ui-viewport-dialog-service.md) |
| Control playback | [Cine](cine-service.md) |
| Open data, change layouts or set what a viewport can edit | [Viewport grid](viewport-grid-service.md) |
| Put a control in the corner of a viewport | [Viewport action corners](viewport-action-menu.md) |

## Providers for UI services

`@ohif/ui-next` supplies the providers used by the viewer. A provider can bind
the methods it implements on the service. Mounting a provider in one viewer
leaves the bindings in another viewer alone.

The grid, cine and viewport dialog services hold their own state. React reads
it with `useSyncExternalStore`. A custom renderer can subscribe to changes
without keeping a second copy of the state.

## Example

A custom modal provider that already has stable `show` and `hide` functions
can register them for its lifetime.

```tsx
useEffect(() => {
  const release = service.setServiceImplementation({ show, hide });
  return release;
}, [service, show, hide]);
```

The returned function releases only the methods this binding still owns.
This matters when another provider mounts before the first one unmounts.
A separately registered `customComponent` keeps its own lifetime.

## Tips & Tricks

- Show dialogs from handlers or effects. Avoid registering a provider during render.
- A mode should unsubscribe from its own listeners on exit. The services close
  dialogs, the modal and the current viewport prompt when the mode ends.
- A layout change within a mode can replace a viewport. Before you apply an
  asynchronous result, check with `viewportGridService.get(viewportId)?.source`
  that the viewport still shows the series that you mean.
