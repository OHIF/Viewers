---
sidebar_position: 7
sidebar_label: ToolGroup Service
title: ToolGroup Service
summary: Documentation for OHIF's ToolGroupService, which manages tool groups and their associated tools, allowing organization and control of measurement, annotation, and manipulation tools across different viewports.
---

# Tool Group Service

A mode creates its Cornerstone tool groups through `toolGroupService`. The
[Cornerstone viewport service](./CornerstoneViewportService.md) attaches
a viewport to `viewportOptions.toolGroupId`, or `default` when omitted.

On entry the service listens for tool activation. On exit it removes that
listener, releases its own groups through Cornerstone's `ToolGroupManager`
and clears their in-memory bindings. A plugin that creates groups directly
in the native manager owns their cleanup.

## Events

The `ToolGroupService` emits the following events:

| Event                              | Description                                     |
| ---------------------------------- | ----------------------------------------------- |
| `VIEWPORT_ADDED`                   | Fires when a viewport is added to a tool group |
| `TOOLGROUP_CREATED`                | Fires when a new tool group is created         |

## API

- `getToolGroup(toolGroupId?)`: Retrieves a tool group by its ID. If no ID is provided, it returns the tool group for the active viewport.
- `getToolGroupIds()`: Lists the groups created by this service.
- `getToolGroupForViewport(viewportId)`: Returns the tool group associated with the specified viewport.
- `getActiveToolForViewport(viewportId)`: Returns the active tool for the specified viewport.
- `destroy()`: Releases the groups this service owns and its activation listener.
- `destroyToolGroup(toolGroupId)`: Releases this group if the service still owns it.
- `removeViewportFromToolGroup(viewportId, renderingEngineId, deleteToolGroupIfEmpty?)`: Removes a viewport from a tool group. If `deleteToolGroupIfEmpty` is true and the tool group becomes empty after removing the viewport, it will be destroyed.
- `addViewportToToolGroup(viewportId, renderingEngineId, toolGroupId)` attaches a viewport and creates a missing group.
- `createToolGroup(toolGroupId)`: Creates a new tool group with the specified ID.
- `addToolsToToolGroup(toolGroupId, tools)` registers each tool, then applies its mode and bindings. Supply `configuration` on the tool entry.
- `createToolGroupAndAddTools(toolGroupId, tools)`: Creates a new tool group and adds the specified tools to it.
- `getActivePrimaryMouseButtonTool(toolGroupId?)`: Returns the active primary mouse button tool for the specified tool group, or for the active viewport's tool group when omitted.
- `getToolBindings(toolGroupId, toolName)`: Returns the bindings from the service's internal binding map for the specified tool in the given tool group.
- `setToolBindings(toolGroupId, toolName, bindings)`: Updates the service's internal binding map for the specified tool in the given tool group. This does not change the tool's active runtime mode by itself.
- `getAllToolBindings()`: Returns all bindings currently stored in the service's internal binding map across tool groups.
- `getDefaultToolBindings(toolGroupId, toolName)`: Returns the default bindings captured when the tool group was initialized.
- `applyToolBindings(toolGroupId, toolName, options?)`: Reads the currently tracked bindings for that tool and applies them to the underlying runtime tool instance (via tool activation). This can activate tools that are currently `Passive` or `Enabled`, since assigning bindings is treated as making the tool interactable. Use this after `setToolBindings` when you want runtime behavior to update. Set `options.replaceExisting` to `true` to clear previous active bindings before applying.
- `persistToolBindings(toolGroupId, toolName, bindings)`: Persists tool bindings for a specific tool in a tool group to user preferences storage.
- `removePersistedToolBindings(toolGroupId, toolName?)`: Removes persisted tool bindings for a specific tool, or for the whole tool group when `toolName` is omitted.

## Register tools and adjust their configuration

In the mode's setup, get the service and the tool names registered by the
Cornerstone extension. The `StackScroll` tool name still refers to scrolling
through slices of a planar viewport.

```ts
const { toolGroupService } = servicesManager.services;
const { toolNames, Enums } = extensionManager.getModuleEntry(
  '@ohif/extension-cornerstone.utilityModule.tools'
).exports;

const group = toolGroupService.createToolGroupAndAddTools('reading', {
  active: [
    { toolName: toolNames.WindowLevel, bindings: [{ mouseButton: Enums.MouseBindings.Primary }] },
    { toolName: toolNames.Pan, bindings: [{ mouseButton: Enums.MouseBindings.Auxiliary }] },
    { toolName: toolNames.StackScroll, bindings: [{ mouseButton: Enums.MouseBindings.Wheel }] },
  ],
  passive: [{ toolName: toolNames.Length }],
});

group.setToolConfiguration(toolNames.Length, { preventHandleOutsideImage: true });
const current = group.getToolConfiguration(toolNames.Length);
```

Use `toolGroupService.getToolGroupForViewport(viewportId)` for an existing
viewport. The returned group exposes the native `getToolConfiguration` and
`setToolConfiguration` methods. Bindings and activation determine which
tool handles input. Access to an annotation or segmentation also depends on
[what the viewport can edit](../ui/viewport-grid-service.md#access-in-one-viewport).
