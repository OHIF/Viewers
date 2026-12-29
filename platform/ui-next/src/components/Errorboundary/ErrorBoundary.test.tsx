import React from 'react';
import * as jsxRuntime from 'react/jsx-runtime';
import { act, cleanup, render } from '@testing-library/react';

const mockShow = jest.fn();
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
jest.mock('../../contextProviders', () => ({ useNotification: () => ({ show: mockShow }) }));
jest.mock('../Dialog/Dialog', () => ({
  Dialog: () => null,
  DialogContent: () => null,
  DialogTitle: () => null,
}));
jest.mock('../ScrollArea/ScrollArea', () => ({ ScrollArea: () => null }));
jest.mock('../Button/Button', () => ({ Button: () => null }));

/** The component as that kind of build has it: it reads NODE_ENV once, when it loads. */
function load(nodeEnv: string): typeof import('./ErrorBoundary') {
  const original = process.env.NODE_ENV;
  let loaded: typeof import('./ErrorBoundary');
  process.env.NODE_ENV = nodeEnv;
  try {
    jest.isolateModules(() => {
      // The React that renders the test.
      jest.doMock('react', () => React);
      jest.doMock('react/jsx-runtime', () => jsxRuntime);
      loaded = require('./ErrorBoundary');
    });
  } finally {
    process.env.NODE_ENV = original;
  }
  return loaded;
}

beforeEach(() => {
  jest.useFakeTimers();
  mockShow.mockClear();
  jest.spyOn(console, 'debug').mockImplementation(() => undefined);
});
afterEach(() => {
  cleanup();
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe('the message for an error that nothing caught', () => {
  it.each([
    ['production', 'Something went wrong.'],
    ['development', 'Something went wrong in ViewerRoute.'],
  ])('has the title of a %s build', (nodeEnv, title) => {
    const { ErrorBoundary } = load(nodeEnv);
    render(
      <ErrorBoundary context="ViewerRoute">
        <p>viewer</p>
      </ErrorBoundary>
    );
    const rejection = Object.assign(new Event('unhandledrejection', { cancelable: true }), {
      reason: new Error('Worker failed (error)'),
    });

    act(() => {
      window.dispatchEvent(rejection);
      jest.advanceTimersByTime(100);
    });

    expect(mockShow).toHaveBeenCalledTimes(1);
    expect(mockShow).toHaveBeenCalledWith(
      expect.objectContaining({
        title,
        message: 'Sorry, something went wrong there. Try again.',
        type: 'error',
      })
    );
  });
});
