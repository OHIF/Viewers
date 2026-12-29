import React from 'react';
import { act, render, screen } from '@testing-library/react';
import UIModalService from './index';
import { ModalProvider } from '../../../../ui-next/src/contextProviders/ModalProvider';

jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

const Content = () => null;

let warn: jest.SpyInstance;

beforeEach(() => {
  warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => warn.mockRestore());

describe('UIModalService', () => {
  it('hands the provider every option, unset ones as their defaults', () => {
    const service = new UIModalService();
    const show = jest.fn();
    service.setServiceImplementation({ show });
    service.show({ content: Content, title: 'About' });
    expect(show).toHaveBeenCalledWith({
      content: Content,
      contentProps: null,
      title: 'About',
      className: null,
      shouldCloseOnEsc: true,
      shouldCloseOnOverlayClick: true,
      containerClassName: null,
    });
  });

  it('warns while no provider is bound', () => {
    const service = new UIModalService();
    service.show({ content: Content });
    service.hide();
    expect(warn.mock.calls).toEqual([['show() NOT IMPLEMENTED'], ['hide() NOT IMPLEMENTED']]);
    expect(service.getCustomComponent()).toBeNull();
  });

  it('calls only its own provider, through kept references, and ignores a stale release', () => {
    const service = new UIModalService();
    const other = new UIModalService();
    const { show, hide } = service;
    const older = { show: jest.fn(), hide: jest.fn() };
    const newer = { show: jest.fn(), hide: jest.fn() };
    const releaseOlder = service.setServiceImplementation(older);
    service.setServiceImplementation(newer);
    other.setServiceImplementation({ show: jest.fn(), hide: jest.fn() });
    releaseOlder();
    show({ content: Content });
    hide();
    expect(newer.show).toHaveBeenCalledTimes(1);
    expect(newer.hide).toHaveBeenCalledTimes(1);
    expect(older.show).not.toHaveBeenCalled();
    expect(service.hide).toBe(hide);
  });

  it('keeps a custom component when a provider releases its handlers', () => {
    const service = new UIModalService();
    const Custom = () => null;
    service.setServiceImplementation({ customComponent: Custom });
    service.setServiceImplementation({ show: jest.fn(), hide: jest.fn() })();
    expect(service.getCustomComponent()).toBe(Custom);
  });
});

type ModalProps = { isOpen: boolean; title?: string; children: React.ReactNode };

/** A modal stand-in that renders its content while open. */
function TestModal({ isOpen, title, children }: ModalProps) {
  return isOpen
    ? React.createElement('div', { role: 'dialog', 'aria-label': title }, children)
    : null;
}

describe('ModalProvider', () => {
  it('switches a bound component live, then drops the modal when its mode exits', () => {
    const service = new UIModalService();
    function CustomModal(props: ModalProps) {
      return React.createElement(TestModal, { ...props, title: `Custom ${props.title}` });
    }
    render(React.createElement(ModalProvider, { service, modal: TestModal, children: null }));
    act(() => service.show({ content: Content, title: 'About' }));
    expect(screen.getByRole('dialog', { name: 'About' })).toBeTruthy();
    let release: () => void;
    act(() => {
      release = service.setServiceImplementation({ customComponent: CustomModal });
    });
    expect(screen.getByRole('dialog', { name: 'Custom About' })).toBeTruthy();
    act(() => release());
    expect(screen.getByRole('dialog', { name: 'About' })).toBeTruthy();
    act(() => service.onModeExit());
    expect(screen.queryByRole('dialog')).toBeNull();
    act(() => service.show({ content: Content, title: 'Next' }));
    expect(screen.getByRole('dialog', { name: 'Next' })).toBeTruthy();
  });

  it('shows the content with its props, show and hide, and releases its binding on unmount', () => {
    const service = new UIModalService();
    const received: Array<Record<string, unknown>> = [];
    function Body(props: Record<string, unknown>) {
      received.push(props);
      return React.createElement('p', null, String(props.label));
    }
    const { unmount } = render(
      React.createElement(ModalProvider, { service, modal: TestModal, children: null })
    );
    act(() => service.show({ content: Body, contentProps: { label: 'Saved' }, title: 'Report' }));
    expect(screen.getByRole('dialog', { name: 'Report' }).textContent).toBe('Saved');
    expect(received.at(-1)).toEqual({
      label: 'Saved',
      show: expect.any(Function),
      hide: expect.any(Function),
    });

    act(() => (received.at(-1).hide as () => void)());
    expect(screen.queryByRole('dialog')).toBeNull();

    unmount();
    service.hide();
    expect(warn).toHaveBeenCalledWith('hide() NOT IMPLEMENTED');
  });

  it('renders a custom modal component', () => {
    const service = new UIModalService();
    function CustomModal(props: ModalProps) {
      return React.createElement(TestModal, { ...props, title: `Custom ${props.title}` });
    }
    service.setServiceImplementation({ customComponent: CustomModal });
    render(React.createElement(ModalProvider, { service, modal: TestModal, children: null }));
    act(() => service.show({ content: Content, title: 'About' }));
    expect(screen.getByRole('dialog', { name: 'Custom About' })).toBeTruthy();
  });
});
