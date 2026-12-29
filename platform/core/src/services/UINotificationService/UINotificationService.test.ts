import React from 'react';
import { act, render } from '@testing-library/react';
import UINotificationService from './index';
import NotificationProvider, {
  useNotification,
} from '../../../../ui-next/src/contextProviders/NotificationProvider';

jest.mock('../../../../ui-next/src/components', () => {
  const create = jest.fn(() => 'toast');
  return {
    Toaster: () => null,
    toast: {
      success: create,
      info: create,
      warning: create,
      error: create,
      loading: create,
      promise: jest.fn(),
      dismiss: jest.fn(),
    },
  };
});

const { toast } = jest.requireMock('../../../../ui-next/src/components');

let debug: jest.SpyInstance;

beforeEach(() => {
  debug = jest.spyOn(console, 'debug').mockImplementation(() => {});
  jest.clearAllMocks();
});
afterEach(() => debug.mockRestore());

describe('UINotificationService', () => {
  it('shows and hides nothing in the test environment', () => {
    const service = new UINotificationService();
    const bound = { show: jest.fn(() => 'id'), hide: jest.fn() };
    service.setServiceImplementation(bound);
    const testEnv = process.env.TEST_ENV;
    process.env.TEST_ENV = 'true';
    try {
      expect(service.show({ title: 'Saved', message: 'Report saved' })).toBeUndefined();
      service.hide('id');
    } finally {
      process.env.TEST_ENV = testEnv;
    }
    expect(bound.show).not.toHaveBeenCalled();
    expect(bound.hide).not.toHaveBeenCalled();
  });

  it('logs and returns null while no provider is bound', () => {
    const service = new UINotificationService();
    expect(service.show({ title: 'Saved', message: 'Report saved' })).toBeNull();
    service.hide('id');
    expect(debug.mock.calls).toEqual([['show() NOT IMPLEMENTED'], ['hide() NOT IMPLEMENTED']]);
  });

  it('follows a promise through a kept reference: loading, the outcome, then hides the loading toast', async () => {
    const service = new UINotificationService();
    const show = jest.fn((_notification: unknown) => `toast-${show.mock.calls.length}`);
    const hide = jest.fn();
    service.setServiceImplementation({ show, hide });
    const { show: notify } = service;
    let resolve: (value: string) => void;
    const promise = new Promise<string>(done => {
      resolve = done;
    });
    const id = notify({
      id: 'save',
      title: 'Report',
      message: 'unused',
      promise,
      promiseMessages: { loading: 'Saving', success: name => `Saved ${name}` },
    });
    expect(id).toBe('toast-1');
    expect(show.mock.calls[0][0]).toMatchObject({
      type: 'loading',
      message: 'Saving',
      id: 'save-loading',
    });
    resolve('SR');
    await promise;
    expect(show.mock.calls[1][0]).toMatchObject({
      type: 'success',
      message: 'Saved SR',
      id: 'save-success',
    });
    expect(hide).toHaveBeenCalledWith('toast-1');
  });

  it('calls only its own provider, ignores a stale release and keeps a custom component', () => {
    const service = new UINotificationService();
    const other = new UINotificationService();
    const Custom = () => null;
    service.setServiceImplementation({ customComponent: Custom });
    const older = { show: jest.fn(() => 'older'), hide: jest.fn() };
    const newer = { show: jest.fn(() => 'newer'), hide: jest.fn() };
    const releaseOlder = service.setServiceImplementation(older);
    const releaseNewer = service.setServiceImplementation(newer);
    other.setServiceImplementation({ show: jest.fn(() => 'other') });
    releaseOlder();
    expect(service.show({ title: 'A', message: 'B' })).toBe('newer');
    releaseNewer();
    expect(service.show({ title: 'A', message: 'B' })).toBeNull();
    expect(older.show).not.toHaveBeenCalled();
    expect(service.getCustomComponent()).toBe(Custom);
  });
});

describe('NotificationProvider', () => {
  it('shows through the service while mounted and releases its binding on unmount', () => {
    const service = new UINotificationService();
    const { unmount } = render(
      React.createElement(NotificationProvider, { service, children: null })
    );
    let id: string;
    act(() => {
      id = service.show({ title: 'Saved', message: 'Report saved', type: 'success' });
    });
    expect(id).toBe('toast');
    expect(toast.success).toHaveBeenCalledWith(
      'Saved',
      expect.objectContaining({ description: 'Report saved', position: 'bottom-right' })
    );
    unmount();
    expect(service.show({ title: 'Saved', message: 'Report saved' })).toBeNull();
    expect(debug).toHaveBeenCalledWith('show() NOT IMPLEMENTED');
  });

  it('renders a custom component with the shown notifications', () => {
    const service = new UINotificationService();
    function CustomNotification({ options }: { options: Array<{ title: string }> }) {
      return React.createElement('ul', null, options.map(option => option.title).join(','));
    }
    service.setServiceImplementation({ customComponent: CustomNotification });
    const { container } = render(
      React.createElement(NotificationProvider, { service, children: null })
    );
    act(() => {
      service.show({ title: 'First', message: 'One' });
    });
    expect(container.textContent).toBe('First');
  });

  it('titles each state of a promise toast and describes its outcome with the message', () => {
    let show: ReturnType<typeof useNotification>['show'];
    function Reader() {
      show = useNotification().show;
      return null;
    }
    render(React.createElement(NotificationProvider, { children: React.createElement(Reader) }));
    const promise = Promise.resolve('SR');
    show({ title: 'Report', message: (name: string) => `Stored ${name}`, promise });
    const [[tracked, states]] = toast.promise.mock.calls;
    expect(tracked).toBe(promise);
    expect(states.loading).toBe('Report');
    expect(states.success('SR')).toBe('Report');
    expect(states.error(new Error('offline'))).toBe('Report');
    expect(states.description('SR')).toBe('Stored SR');
  });
});
