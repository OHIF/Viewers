import React, { useEffect } from 'react';
import { act, render, screen } from '@testing-library/react';
import UIDialogService from './UIDialogService';
import type { DialogOptions } from './types';
import { DialogProvider } from '../../../../ui-next/src/contextProviders/DialogProvider';

const Content = () => null;
const options: DialogOptions = { id: 'tools', content: Content };

let warn: jest.SpyInstance;

beforeEach(() => {
  warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => warn.mockRestore());

describe('UIDialogService', () => {
  it('dismisses mode-owned dialogs once while retaining the provider for the next mode', () => {
    const service = new UIDialogService();
    const hideAll = jest.fn();
    const release = service.setServiceImplementation({ hideAll });
    service.onModeExit();
    expect(hideAll).toHaveBeenCalledTimes(1);
    service.onModeExit();
    expect(hideAll).toHaveBeenCalledTimes(2);
    release();
    service.onModeExit();
    expect(hideAll).toHaveBeenCalledTimes(2);
  });

  it('warns and returns its defaults while no provider is bound', () => {
    const service = new UIDialogService();
    expect(service.show(options)).toBe('');
    expect(service.isEmpty()).toBe(true);
    service.hide('tools');
    service.hideAll();
    service.updatePosition('tools', { x: 1, y: 2 });
    expect(service.getCustomComponent()).toBeNull();
    expect(warn).toHaveBeenCalledTimes(5);
  });

  it('calls only the provider bound to the same service', () => {
    const first = new UIDialogService();
    const second = new UIDialogService();
    const showFirst = jest.fn(() => 'first');
    const showSecond = jest.fn(() => 'second');
    first.setServiceImplementation({ show: showFirst });
    second.setServiceImplementation({ show: showSecond });
    expect(first.show(options)).toBe('first');
    expect(second.show(options)).toBe('second');
    expect(showFirst).toHaveBeenCalledTimes(1);
    expect(showSecond).toHaveBeenCalledTimes(1);
  });

  it('keeps its methods as stable references that reach the provider bound at call time', () => {
    const service = new UIDialogService();
    const { show, hide, hideAll, isEmpty, updatePosition } = service;
    const bound = {
      show: jest.fn(() => 'tools'),
      hide: jest.fn(),
      hideAll: jest.fn(),
      isEmpty: jest.fn(() => false),
      updatePosition: jest.fn(),
    };
    service.setServiceImplementation(bound);
    expect(show(options)).toBe('tools');
    hide('tools');
    hideAll();
    expect(isEmpty()).toBe(false);
    updatePosition('tools', { x: 1, y: 2 });
    expect(bound.hide).toHaveBeenCalledWith('tools');
    expect(bound.hideAll).toHaveBeenCalledTimes(1);
    expect(bound.updatePosition).toHaveBeenCalledWith('tools', { x: 1, y: 2 });
    expect(service.show).toBe(show);
    expect(warn).not.toHaveBeenCalled();
  });

  it('ignores a stale release, and releases only the members a binding still holds', () => {
    const service = new UIDialogService();
    const older = { show: jest.fn(() => 'older'), hide: jest.fn() };
    const newer = { show: jest.fn(() => 'newer') };
    const releaseOlder = service.setServiceImplementation(older);
    const releaseNewer = service.setServiceImplementation(newer);
    releaseOlder();
    expect(service.show(options)).toBe('newer');
    service.hide('tools');
    expect(older.hide).not.toHaveBeenCalled();
    releaseNewer();
    releaseNewer();
    expect(service.show(options)).toBe('');
    expect(older.show).not.toHaveBeenCalled();
  });

  it('keeps a custom component when a provider releases its handlers', () => {
    const service = new UIDialogService();
    const Custom = () => null;
    service.setServiceImplementation({ customComponent: Custom });
    const release = service.setServiceImplementation({ show: jest.fn(() => 'x') });
    release();
    expect(service.getCustomComponent()).toBe(Custom);
  });
});

/** A dialog stand-in that renders the dialog's content while it is open. */
function TestDialog({ id, title, isOpen, content: DialogContent }: DialogOptions) {
  return isOpen
    ? React.createElement(
        'div',
        { role: 'dialog', 'aria-label': title ?? id },
        React.createElement(DialogContent)
      )
    : null;
}

describe('DialogProvider', () => {
  it('binds once, answers isEmpty at once, and serves a dialog that calls the service as it mounts', () => {
    const service = new UIDialogService();
    const bind = jest.spyOn(service, 'setServiceImplementation');
    render(React.createElement(DialogProvider, { service, dialog: TestDialog, children: null }));
    expect(bind).toHaveBeenCalledTimes(1);

    act(() => {
      service.show({ id: 'menu', title: 'Menu', content: Content });
      expect(service.isEmpty()).toBe(false);
    });
    // A dialog that closes the menu as it opens, in the commit that adds it.
    function ClosesMenu() {
      useEffect(() => service.hide('menu'), []);
      return null;
    }
    act(() => {
      service.show({ id: 'review', title: 'Review', content: ClosesMenu });
    });
    expect(screen.queryByRole('dialog', { name: 'Menu' })).toBeNull();
    expect(screen.getByRole('dialog', { name: 'Review' })).toBeTruthy();
    expect(bind).toHaveBeenCalledTimes(1);

    act(() => service.hideAll());
    expect(service.isEmpty()).toBe(true);
  });

  it('keeps hidden dialogs hidden and renders a custom dialog component', () => {
    const service = new UIDialogService();
    function CustomDialog(props: DialogOptions) {
      return React.createElement(TestDialog, { ...props, title: `Custom ${props.title}` });
    }
    service.setServiceImplementation({ customComponent: CustomDialog });
    render(React.createElement(DialogProvider, { service, dialog: TestDialog, children: null }));
    act(() => {
      service.show({ id: 'shown', title: 'Shown', content: Content });
      service.show({ id: 'hidden', title: 'Hidden', content: Content, isOpen: false });
    });
    expect(screen.getAllByRole('dialog').map(dialog => dialog.getAttribute('aria-label'))).toEqual([
      'Custom Shown',
    ]);
    expect(service.isEmpty()).toBe(false);
  });

  it('releases its binding on unmount, leaving a newer provider bound', () => {
    const service = new UIDialogService();
    const first = render(
      React.createElement(DialogProvider, { service, dialog: TestDialog, children: null })
    );
    const second = render(
      React.createElement(DialogProvider, { service, dialog: TestDialog, children: null })
    );
    first.unmount();
    act(() => {
      service.show({ id: 'kept', title: 'Kept', content: Content });
    });
    expect(screen.getByRole('dialog', { name: 'Kept' })).toBeTruthy();
    second.unmount();
    expect(service.show(options)).toBe('');
    expect(warn).toHaveBeenCalledWith('show() NOT IMPLEMENTED');
  });
});
