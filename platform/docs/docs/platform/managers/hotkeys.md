---
sidebar_position: 5
sidebar_label: Hotkeys Manager
title: Hotkeys Manager
summary: Documentation for the HotkeysManager class which handles keyboard shortcut bindings to commands, allowing configuration of global and mode-specific keyboard shortcuts with user customization capabilities.
---
# Hotkeys Manager

## Overview
`HotkeysManager` binds shortcuts to commands in the active mode. A user's
preferences follow the command name and options across modes. Each mode
supplies its own defaults for commands the user has never edited.

## Instantiation
`HotkeysManager` is instantiated in the `appInit` similar to the other managers.

```js
const commandsManager = new CommandsManager(commandsManagerConfig);
const servicesManager = new ServicesManager(commandsManager);
const hotkeysManager = new HotkeysManager(commandsManager, servicesManager);
const extensionManager = new ExtensionManager({
  commandsManager,
  servicesManager,
  hotkeysManager,
  appConfig,
});
```




## Hotkeys Manager API

- `setDefaultHotKeys(definitions)` stores the mode's defaults and binds them
  with the user's saved keys. OHIF calls this after entering the mode.
- `getUserDefinitions(definitions)` returns definitions with saved keys applied.
  Use it to populate a preferences dialog in the worklist without binding keys.
- `setUserHotkeys(edits)` saves the edited commands and rebinds those in the
  active mode. An empty string clears a shortcut. Save related edits together,
  including both commands in a swap.
- `setHotkeys(definitions)` registers commands and persists changes to existing
  bindings. Pass `{ persist: false }` as the second argument for temporary bindings.
- `restoreDefaultBindings()` clears saved preferences for the active mode's
  defaults. In the worklist, supply the default definitions to reset.
- `destroy()` removes the active bindings on mode exit. Saved keys survive.

For example, a preferences dialog can swap the two rotation commands in one call.

```ts
hotkeysManager.setUserHotkeys([
  { commandName: 'rotateViewportCW', label: 'Rotate Right', keys: ['l'] },
  { commandName: 'rotateViewportCCW', label: 'Rotate Left', keys: ['r'] },
]);
```

## Structure of a Hotkey Definition
A hotkey definition should have the following properties:

- `commandName`: name of the registered command
- `commandOptions`: extra arguments to the commands
- `keys`: an array defining the key to get bound to the command
- `label`: label to be shown in the hotkeys preference panel
- `isEditable`: whether the key can be edited by the user in the hotkey panel


### Default bindings
The shared bindings are defined in `platform/core/src/defaults/hotkeyBindings.ts`.

```js
export default [
  /**..**/
  {
    commandName: 'setToolActive',
    commandOptions: { toolName: 'Zoom' },
    label: 'Zoom',
    keys: ['z'],
    isEditable: true,
  },

  {
    commandName: 'flipViewportVertical',
    label: 'Flip Vertically',
    keys: ['v'],
    isEditable: true,
  },
  /**..**/
]
```


### Global vs Mode specific hotkeys

Override `ohif.hotkeyBindings` with `$set` in the customization service to
provide the defaults for a mode.
