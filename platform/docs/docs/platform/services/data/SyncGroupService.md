---
sidebar_position: 8
sidebar_label: SyncGroup Service
title: SyncGroup Service
summary: Documentation for OHIF's SyncGroupService, which manages synchronization between multiple viewports based on various criteria like camera position, window level, and slice position, with both hanging protocol and manual configuration options.
---

# Sync Group Service

## Overview

The `SyncGroupService` is responsible for managing synchronization groups in the OHIF Viewer. Synchronization groups allow multiple viewports to be synchronized based on various criteria, such as camera position, window level, zoom/pan, and image slice position. This service provides a centralized way to create, update, and manage synchronization groups.

The grid keeps the groups of each viewport in `viewportOptions.syncGroups`. They
come from the hanging protocol, from `addViewportToSyncGroup`, or from
[`viewportGridService.update`](../ui/viewport-grid-service.md#change-how-it-is-shown).
A viewport stays in its groups when it shows another series, after a layout change
and after a one-up toggle. The Cornerstone viewport service connects a viewport to
its groups when it mounts, and disconnects it when it goes.

## API

- `getSyncCreatorForType(type)`: Returns the synchronizer creator function for the specified type.
- `addSynchronizerType(type, creator)`: Adds a new synchronizer type with a custom creator function.
- `getSynchronizer(id)`: Retrieves a synchronizer by its ID.
- `registerCustomSynchronizer(id, createFunction)`: Adds a synchronizer type with a custom creator function.
- `getSynchronizersOfType(type)`: Retrieves an array of synchronizers of the specified type.
- `addViewportToSyncGroup(viewportId, renderingEngineId, syncGroups)`: Adds a viewport to one or more synchronization groups, and keeps its other groups. The change lasts. A viewport that is not in the grid stays in the group until it is disabled.
- `destroy()`: Destroys all synchronizers.
- `getSynchronizersForViewport(viewportId)`: Retrieves an array of synchronizers associated with the specified viewport.
- `getSynchronizerType(synchronizer)`: The type of a synchronizer that the service created.
- `removeViewportFromSyncGroup(viewportId, renderingEngineId, syncGroupId?)`: Removes a viewport from one synchronization group, or from all of them when no group ID is given. The change lasts.

## Usage
### Via hanging protocols
You can set up different types of synchronization groups for your viewports. For example, in the TMTV hanging protocol (`extensions/tmtv/src/utils/hpViewports.ts`), we can see how different synchronization groups are defined for various viewports:

```javascript
const ptAXIAL = {
  viewportOptions: {
    // ...
    syncGroups: [
      {
        type: 'cameraPosition',
        id: 'axialSync',
        source: true,
        target: true,
      },
      {
        type: 'voi',
        id: 'ptWLSync',
        source: true,
        target: true,
      },
      {
        type: 'voi',
        id: 'ptFusionWLSync',
        source: true,
        target: false,
        options: {
          syncInvertState: false,
        },
      },
    ],
  },
  // ...
};
```



In this example, the `ptAXIAL` viewport is part of three synchronization groups.

1. `cameraPosition` group with the ID `'axialSync'`: This group synchronizes the camera position across viewports that are both source and target.
2. `voi` (Window Level) group with the ID `'ptWLSync'`: This group synchronizes the window level settings across viewports that are both source and target.
3. `voi` group with the ID `'ptFusionWLSync'`: This group synchronizes the window level settings, but the `ptAXIAL` viewport is only a source, not a target.


:::tip
A sync group entry can set `groupBy: 'modality'`, so that the group keeps its
membership when the viewport shows another series, and never shares the VOI
between viewports of different modalities.
:::

### From an extension

Add a viewport to a group with one call.

```ts
const { syncGroupService, cornerstoneViewportService } = servicesManager.services;

syncGroupService.addViewportToSyncGroup(
  viewportId,
  cornerstoneViewportService.getRenderingEngine().id,
  { type: 'voi', id: 'ctWindow' }
);
```

`viewportGridService.update(viewportId, { syncGroups })` sets the whole list of a
viewport instead, and needs no rendering engine.

### Manually through a button
The `toggleSynchronizer` command of the Cornerstone extension takes
`{ type, syncId?, viewportIds? }`, with `type` `imageSlice` or `voi`. It adds
the group to the planar viewports of the grid (or to `viewportIds`), and removes
it when they have it already.

:::note
Without `viewportIds`, the group applies to all applicable viewports.
:::

The `ImageSliceSync` button of the Cornerstone extension
(`extensions/cornerstone/src/customizations/toolbarButtonsCustomization.ts`) runs
this command.

```js
{
  id: 'ImageSliceSync',
  uiType: 'ohif.toolButton',
  props: {
    icon: 'link',
    label: 'Image Slice Sync',
    tooltip: 'Synchronize slice position across parallel views',
    commands: {
      commandName: 'toggleSynchronizer',
      commandOptions: {
        type: 'imageSlice',
      },
    },
  },
}
```

You can create another button to toggle 'voi' synchronization. The command
groups the viewports by modality (`groupBy: 'modality'`), so the VOI is shared only
between viewports of the same modality.

```js
{
  id: 'VoiSync',
  uiType: 'ohif.toolButton',
  props: {
    icon: 'link',
    label: 'VOI Sync',
    tooltip: 'Enable VOI synchronization on viewports',
    commands: {
      commandName: 'toggleSynchronizer',
      commandOptions: {
        type: 'voi',
      },
    },
  },
}
```

:::tip
For your custom synchronization groups, you can create a new synchronizer type and follow the
same pattern as the existing synchronizers.
:::
