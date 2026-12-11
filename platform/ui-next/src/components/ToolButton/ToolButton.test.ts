import { createElement, createRef } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';

import ToolButton from './ToolButton';
import { TooltipProvider } from '../Tooltip';
import { Popover, PopoverContent, PopoverTrigger } from '../Popover';

// JSX needs a .tsx file, which the jest projects do not pick up, so the elements
// are built directly, as in Thumbnail.test.ts.
const withTooltipProvider = (child: ReturnType<typeof createElement>) =>
  createElement(TooltipProvider, null, child);

// A viewport corner menu: the ToolButton is the direct child of `PopoverTrigger asChild`.
const renderCornerMenu = (toolButtonProps = {}) =>
  render(
    withTooltipProvider(
      createElement(
        Popover,
        null,
        createElement(
          PopoverTrigger,
          { asChild: true },
          createElement(ToolButton, {
            id: 'orientationMenu',
            label: 'Orientation',
            ...toolButtonProps,
          })
        ),
        createElement(PopoverContent, null, 'Menu content')
      )
    )
  );

describe('ToolButton', () => {
  it('forwards a ref to its button', () => {
    const ref = createRef<HTMLButtonElement>();

    render(withTooltipProvider(createElement(ToolButton, { id: 'length', label: 'Length', ref })));

    expect(ref.current).toBe(screen.getByRole('button', { name: 'Length' }));
  });

  it('puts the popover trigger state on its button', () => {
    renderCornerMenu();
    const button = screen.getByRole('button', { name: 'Orientation' });

    expect(button.getAttribute('aria-haspopup')).toBe('dialog');
    expect(button.getAttribute('aria-expanded')).toBe('false');

    fireEvent.click(button);

    expect(button.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText('Menu content')).toBeTruthy();
  });

  it('returns the focus to its button when the popover closes', async () => {
    renderCornerMenu();
    const button = screen.getByRole('button', { name: 'Orientation' });

    // A keyboard user: Tab to the button, Enter opens the menu, Escape closes it.
    act(() => button.focus());
    fireEvent.click(button);
    await act(async () => {
      fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
      // Radix moves the focus on close in a timeout.
      await new Promise(resolve => setTimeout(resolve, 0));
    });

    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(button);
  });

  it('runs onInteraction and the trigger click handler together', () => {
    const onInteraction = jest.fn();
    renderCornerMenu({ onInteraction, commands: { foo: 'bar' } });

    fireEvent.click(screen.getByRole('button', { name: 'Orientation' }));

    expect(onInteraction).toHaveBeenCalledWith({
      itemId: 'orientationMenu',
      commands: { foo: 'bar' },
    });
    expect(screen.getByRole('button', { name: 'Orientation' }).getAttribute('aria-expanded')).toBe(
      'true'
    );
  });

  it('opens its tooltip on keyboard focus only, not on a focus that follows a mouse action', async () => {
    // jsdom has no focus-visible heuristic, so stub the :focus-visible match.
    const realMatches = Element.prototype.matches;
    let focusVisible = false;
    const matchesSpy = jest.spyOn(Element.prototype, 'matches').mockImplementation(function (
      this: Element,
      selector: string
    ) {
      return selector === ':focus-visible' ? focusVisible : realMatches.call(this, selector);
    });

    try {
      render(withTooltipProvider(createElement(ToolButton, { id: 'length', label: 'Length' })));
      const button = screen.getByRole('button', { name: 'Length' });

      // A popover returns the focus to its trigger after a mouse click on a menu item.
      await act(async () => button.focus());
      expect(screen.queryByRole('tooltip')).toBeNull();

      act(() => button.blur());
      focusVisible = true;
      await act(async () => button.focus());
      expect(screen.getByRole('tooltip').textContent).toContain('Length');
    } finally {
      matchesSpy.mockRestore();
    }
  });

  it('does not put toolbar-only props on the DOM, and keeps data-cy on its wrapper', () => {
    const { container } = render(
      withTooltipProvider(
        createElement(ToolButton, {
          id: 'length',
          label: 'Length',
          // Toolbar callers spread props such as these into the ToolButton.
          isLocked: false,
          onToggleLock: () => {},
          viewportId: 'default',
          'data-cy': 'from-caller',
          'aria-describedby': 'hint',
        } as Parameters<typeof ToolButton>[0])
      )
    );
    const button = screen.getByRole('button', { name: 'Length' });

    expect(button.getAttribute('aria-describedby')).toBe('hint');
    expect(button.hasAttribute('islocked')).toBe(false);
    expect(button.hasAttribute('viewportid')).toBe(false);
    expect(button.getAttribute('data-cy')).not.toBe('from-caller');
    expect(container.querySelectorAll('[data-cy="length"]')).toHaveLength(1);
  });
});
