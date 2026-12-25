---
sidebar_position: 8
sidebar_label: Viewport Action Corners
title: Viewport Action Corners
summary: How to add buttons, menus and custom components to the corners and edges of each viewport in OHIF. The corners are toolbar sections, and toolbarService decides which buttons they show.
---

# Viewport Action Corners

The controls at the corners and edges of a viewport, such as the orientation menu
and the window level menu, are toolbar buttons. Each corner is a section of the
[Toolbar Service](../data/ToolbarService.md). There is no separate service for
them.

| Position | Section |
| --- | --- |
| Top | `viewportActionMenu.topLeft`, `viewportActionMenu.topMiddle`, `viewportActionMenu.topRight` |
| Sides | `viewportActionMenu.leftMiddle`, `viewportActionMenu.rightMiddle` |
| Bottom | `viewportActionMenu.bottomLeft`, `viewportActionMenu.bottomMiddle`, `viewportActionMenu.bottomRight` |

## Add a component

Register the component in the
[toolbar module](../../extensions/modules/toolbar.md) of your extension. It gets
the `viewportId` of the viewport that it shows in.

```jsx
function getToolbarModule() {
  return [{ name: 'my-org.sliceNote', defaultComponent: SliceNote }];
}
```

Then define a button and put it in a corner, for example in the `onModeEnter` of
your mode.

```js
const { toolbarService } = servicesManager.services;

toolbarService.register([{ id: 'SliceNote', uiType: 'my-org.sliceNote' }]);
toolbarService.updateSection(toolbarService.sections.viewportActionMenu.topRight, ['SliceNote']);
```

`updateSection` adds the buttons after the ones that the section has already.

## The badge of an open SEG, RTSTRUCT or SR

The `openedBadge` button shows **Load** and **Close** while a SEG, an RTSTRUCT or a
measurement SR is open in the viewport. A mode that lists its own corner buttons
has to include it.

```js
toolbarService.updateSection(toolbarService.sections.viewportActionMenu.topRight, [
  'openedBadge',
  'navigationComponent',
]);
```

See [Open, load and close](./viewport-grid-service.md#open-load-and-close).
