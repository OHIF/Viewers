---
sidebar_position: 8
sidebar_label: SyncGroup Service
title: SyncGroup Service
summary: Documentation for OHIF's SyncGroupService, which manages synchronization between multiple viewports based on various criteria like camera position, window level, and slice position, with both hanging protocol and manual configuration options.
---

# Sync Group Service

## Overview

The `SyncGroupService` is responsible for managing synchronization groups in the OHIF Viewer. Synchronization groups allow multiple viewports to be synchronized based on various criteria, such as camera position, window level, zoom/pan, and image slice position. This service provides a centralized way to create, update, and manage synchronization groups.

The membership of a pane belongs to the layout: the `viewportOptions.syncGroups`
of the pane, from a hanging protocol or from
`viewportGridService.setSyncGroups`. When the Cornerstone viewport service
mounts a pane, it adds the pane to its groups, and it removes the pane when the
groups change or the pane goes. A membership survives a change of the pane's
source.




## API

- `getSyncCreatorForType(type)`: Returns the synchronizer creator function for the specified type.
- `addSynchronizerType(type, creator)`: Adds a new synchronizer type with a custom creator function.
- `getSynchronizer(id)`: Retrieves a synchronizer by its ID.
- `registerCustomSynchronizer(id, createFunction)`: Adds a synchronizer type with a custom creator function.
- `getSynchronizersOfType(type)`: Retrieves an array of synchronizers of the specified type.
- `addViewportToSyncGroup(viewportId, renderingEngineId, syncGroups)`: Adds a viewport to one or more synchronization groups.
- `destroy()`: Destroys all synchronizers.
- `getSynchronizersForViewport(viewportId)`: Retrieves an array of synchronizers associated with the specified viewport.
- `getSynchronizerType(synchronizer)`: The type of a synchronizer that the service created.
- `removeViewportFromSyncGroup(viewportId, renderingEngineId, syncGroupId?)`: Removes a viewport from a specific synchronization group or all synchronization groups if no group ID is provided.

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



In this example, the `ptAXIAL` viewport is part of three synchronization groups:

1. `cameraPosition` group with the ID `'axialSync'`: This group synchronizes the camera position across viewports that are both source and target.
2. `voi` (Window Level) group with the ID `'ptWLSync'`: This group synchronizes the window level settings across viewports that are both source and target.
3. `voi` group with the ID `'ptFusionWLSync'`: This group synchronizes the window level settings, but the `ptAXIAL` viewport is only a source, not a target.


:::tip
A sync group entry can set `groupBy: 'modality'`, so that the group keeps its
membership when the pane's source changes and never shares the VOI between
panes of different modalities.
:::

### Manually through a button
The `toggleSynchronizer` command of the Cornerstone extension takes
`{ type, syncId?, viewportIds? }`, with `type` `imageSlice` or `voi`. It adds
the group to the `syncGroups` of the planar panes of the grid (or of
`viewportIds`), or removes it when the panes have it, with
`viewportGridService.setSyncGroups`. No live viewport is needed.

:::note
Without `viewportIds`, the group applies to all applicable panes.
:::

For instance look at the `ImageSliceSync` button of the Cornerstone extension
(`extensions/cornerstone/src/customizations/toolbarButtonsCustomization.ts`) and how it runs a command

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
groups the panes by modality (`groupBy: 'modality'`), so the VOI is shared only
between panes of the same modality.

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
