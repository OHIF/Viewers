---
sidebar_position: 19
sidebar_label: ToolButton as a trigger
title: ToolButton as a popover trigger
---

# ToolButton as a popover trigger

In 3.13, `ToolButton` from `@ohif/ui-next` did not pass a `ref` or other props to its
`<button>`. A component that opened a popover from a `ToolButton` had to put a wrapper
`div` inside `PopoverTrigger asChild`. The `ref`, `aria-expanded` and the focus return
on close went to the `div`, not to the button.

In 3.14, `ToolButton` passes these props to its `<button>`:

- `ref`
- `onClick`. It runs after `onInteraction`.
- `aria-*` and `data-*` attributes, except `data-cy`, which stays on the wrapper `span`
- `type`, `onKeyDown` and `onPointerDown`

When a popover closes, it returns the focus to its trigger, also after a mouse click on a
menu item. The `ToolButton` tooltip therefore opens on focus only when the focus is
keyboard focus (`:focus-visible`). Hover and Tab still show the tooltip.

`ToolButton` does not pass other props, so the toolbar props that callers spread into
it (`isLocked`, `onToggleLock`, `viewportId`, ...) do not reach the DOM.

## Migration

Put the `ToolButton` (or the `IconContainer` from `useIconPresentation`) directly in the
trigger, and remove the wrapper `div`:

```tsx
// Before
<PopoverTrigger asChild>
  <div>
    <IconContainer {...props} {...containerProps}>{Icon}</IconContainer>
  </div>
</PopoverTrigger>

// After
<PopoverTrigger asChild>
  <IconContainer {...props} {...containerProps}>{Icon}</IconContainer>
</PopoverTrigger>
```

The viewport corner menus of `@ohif/extension-cornerstone` use the new form. A custom
menu that keeps the wrapper `div` still works as before.

A caller that passed `aria-label` to a `ToolButton` now sets the accessible name of the
button. Before, `ToolButton` ignored it and used `label`.
