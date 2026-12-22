---
sidebar_position: 5
sidebar_label: UI Viewport Dialog Service
title: UI Viewport Dialog Service
summary: Documentation for OHIF's UI Viewport Dialog Service, which creates modal dialogs inside specific viewports for contextual user interactions, supporting different types of messages and action buttons for user input.
---

# UI Viewport Dialog Service

## Overview

`uiViewportDialogService` owns one active prompt per viewer. The standard
viewport dialog appears in the pane named by `viewportId`. Calling `show`
replaces the entire prompt, including its actions and keyboard handlers.

```ts
const { uiViewportDialogService: prompt } = servicesManager.services;

prompt.show({
  viewportId,
  type: 'info',
  message: 'Track this series?',
  actions: [
    { text: 'Skip', value: false, type: 'secondary' },
    { text: 'Track', value: true },
  ],
  onSubmit: track => {
    prompt.hide();
    if (track) {
      beginTracking(viewportId);
    }
  },
  onOutsideClick: prompt.hide,
});
```

## Interface

`show` requires a `viewportId` and a `message`. The `id`, `type`, `actions`,
`onSubmit`, `onKeyPress` and `onOutsideClick` options are optional. The standard
renderer accepts `info`, `success`, `warning` and `error`. Each action has
`text` and a `value` passed to `onSubmit`.

`hide()` clears the prompt. Clearing, replacing or leaving the mode invalidates
the old handlers. None of these actions submits an answer. If a workflow is
waiting for an answer, arrange its own cancellation when the workflow exits.

## Implementations

Pass this viewer's service to `ViewportDialogProvider`. The provider reads
the current prompt and exposes `useViewportDialog()`, which returns the state
and an object with `show` and `hide`.

A custom integration can also register `show` and `hide` with
`setServiceImplementation`. These callbacks observe the service-owned prompt.
Return the release function from the provider effect.

## State

`getState()` returns the current prompt or `null`. The snapshot stays stable
until the prompt changes. Subscribe to it in React using the same service
instance for all three arguments.

```tsx
const dialog = useSyncExternalStore(
  prompt.subscribeToState,
  prompt.getState,
  prompt.getState
);
```
