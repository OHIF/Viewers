/**
 * What the reader sees while Cornerstone's workers run: its own events, the
 * notification service and the toasts of the viewer. Only time is a stand-in.
 */
import { createElement } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { eventTarget, EVENTS, triggerEvent } from '@cornerstonejs/core';
import { Enums } from '@cornerstonejs/tools';
import { UINotificationService } from '@ohif/core';
import { NotificationProvider } from '@ohif/ui-next';

import { initializeWebWorkerProgressHandler } from './initWebWorkerProgressHandler';
import enUS from '../../../../platform/i18n/src/locales/en-US/Messages.json';
import testLNG from '../../../../platform/i18n/src/locales/test-LNG/Messages.json';

jest.mock('@ohif/core', () => ({
  UINotificationService: jest.requireActual(
    '../../../../platform/core/src/services/UINotificationService'
  ).default,
}));
jest.mock('@ohif/ui-next', () => ({
  NotificationProvider: jest.requireActual(
    '../../../../platform/ui-next/src/contextProviders/NotificationProvider'
  ).default,
}));
// The provider without the icons of the design system, which load image files.
jest.mock('../../../../platform/ui-next/src/components', () => {
  const { Toaster, toast } = jest.requireActual('sonner');
  return { Toaster, toast };
});
jest.mock('@ohif/i18n', () => ({ t: (key: string) => key.replace(/^\w+:/, '') }));

const {
  COMPUTE_LARGEST_BIDIRECTIONAL: BIDIRECTIONAL,
  COMPUTE_STATISTICS: STATISTICS,
  INTERPOLATE_LABELMAP: INTERPOLATION,
  POLYSEG_LABELMAP_TO_SURFACE: TO_SURFACE,
  POLYSEG_SURFACE_TO_LABELMAP: TO_LABELMAP,
} = Enums.WorkerTypes;
const FAILED = 'This could not be completed. Some results may be missing.';

const send = (type: string, progress: number, more: { id?: number; error?: string } = {}) =>
  act(() => {
    triggerEvent(eventTarget, EVENTS.WEB_WORKER_PROGRESS, { type, progress, ...more });
  });
/** In steps: a toast sets the timer of its removal when React has rendered it. */
const wait = async (ms: number) => {
  for (let left = ms; left > 0; left -= 50) {
    act(() => jest.advanceTimersByTime(Math.min(left, 50)));
  }
  await act(async () => undefined);
};
/** Longer than a toast takes to appear or to go. */
const settle = () => wait(1000);
const toasts = () =>
  [...document.querySelectorAll('[data-sonner-toast]')].map(toast => toast.textContent);
const running = (type: string) => `${type}Computing...Close`;

let stop: () => void;
beforeEach(() => {
  jest.useFakeTimers();
  jest.spyOn(console, 'debug').mockImplementation();
  jest.spyOn(console, 'warn').mockImplementation();
  const service = new UINotificationService();
  render(createElement(NotificationProvider, { service, children: null }));
  stop = initializeWebWorkerProgressHandler(service);
});
afterEach(async () => {
  act(stop);
  await settle();
  cleanup();
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe('worker progress', () => {
  it('shows that a task runs, for as long as it does, and never says that it succeeded', async () => {
    send(INTERPOLATION, 0);
    await settle();
    expect(toasts()).toEqual([running(INTERPOLATION)]);
    await wait(10_000);
    expect(toasts()).toEqual([running(INTERPOLATION)]);
    // The same event ends a stored, a refused and a cancelled result.
    send(INTERPOLATION, 100);
    await settle();
    expect(toasts()).toEqual([]);
  });

  it('leaves nothing behind when a task ends in the tick in which it started', async () => {
    send(BIDIRECTIONAL, 0);
    send(BIDIRECTIONAL, 100);
    await wait(10_000);
    expect(toasts()).toEqual([]);
  });

  it('stays closed once the reader closes it, until a later task', async () => {
    send(INTERPOLATION, 0);
    await settle();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    await settle();
    expect(toasts()).toEqual([]);
    // One that overlaps is the same wait for the reader.
    send(INTERPOLATION, 0);
    send(INTERPOLATION, 100);
    send(INTERPOLATION, 100);
    await settle();
    expect(toasts()).toEqual([]);

    send(INTERPOLATION, 0);
    await settle();
    expect(toasts()).toEqual([running(INTERPOLATION)]);
  });

  it('is one notification for tasks of one type that overlap, until the last one ends', async () => {
    send(BIDIRECTIONAL, 0);
    send(BIDIRECTIONAL, 0);
    await settle();
    expect(toasts()).toEqual([running(BIDIRECTIONAL)]);
    send(BIDIRECTIONAL, 100);
    await settle();
    expect(toasts()).toEqual([running(BIDIRECTIONAL)]);
    send(BIDIRECTIONAL, 100);
    await settle();
    expect(toasts()).toEqual([]);
  });

  it('keeps tasks of two types apart', async () => {
    send(INTERPOLATION, 0);
    send(BIDIRECTIONAL, 0);
    await settle();
    expect(toasts().sort()).toEqual([running(BIDIRECTIONAL), running(INTERPOLATION)]);
    send(INTERPOLATION, 100);
    await settle();
    expect(toasts()).toEqual([running(BIDIRECTIONAL)]);
  });

  it.each([
    ['at once', 5],
    ['while the last notification closes', 300],
  ])('shows the next task when it starts %s', async (_, pause) => {
    send(TO_SURFACE, 0, { id: 1 });
    await settle();
    send(TO_SURFACE, 15, { id: 1 });
    send(TO_SURFACE, 100, { id: 1 });
    await wait(pause);
    send(TO_SURFACE, 0, { id: 2 });
    await settle();
    expect(toasts()).toEqual([running(TO_SURFACE)]);
    send(TO_SURFACE, 100, { id: 2 });
    await settle();
    expect(toasts()).toEqual([]);
  });

  it('tells once that segments failed, without the error itself, and ends their task', async () => {
    send(TO_SURFACE, 0, { id: 1 });
    send(TO_SURFACE, 0, { id: 2 });
    await settle();
    send(TO_SURFACE, 100, { id: 1, error: 'Missing surface geometry 1.2.840' });
    send(TO_SURFACE, 100, { id: 2, error: 'RuntimeError: memory access out of bounds' });
    await wait(500);
    expect(toasts()).toEqual([TO_SURFACE + FAILED]);
    expect(console.warn).toHaveBeenCalledWith(
      expect.stringContaining(TO_SURFACE),
      1,
      'Missing surface geometry 1.2.840'
    );
  });

  it('goes on after one part of a task failed', async () => {
    // Before the task started, and while it runs.
    send(TO_LABELMAP, 100, { id: 3, error: 'Missing surface geometry' });
    send(TO_LABELMAP, 0);
    send(TO_LABELMAP, 100, { id: 4, error: 'Unknown error' });
    await wait(500);
    expect(toasts().sort()).toEqual([running(TO_LABELMAP), TO_LABELMAP + FAILED].sort());
    send(TO_LABELMAP, 100);
    await wait(10_000);
    expect(toasts()).toEqual([]);
  });

  it('tells of the same failure again after a new attempt', async () => {
    for (let attempt = 0; attempt < 2; attempt++) {
      send(TO_LABELMAP, 0);
      send(TO_LABELMAP, 100, { error: 'Unknown error' });
      await wait(500);
      expect(toasts()).toEqual([TO_LABELMAP + FAILED]);
      await wait(5000);
      expect(toasts()).toEqual([]);
    }
  });

  it('says nothing of statistics, which follow every edit', async () => {
    send(STATISTICS, 0);
    await settle();
    expect(toasts()).toEqual([]);
    send(STATISTICS, 100);
  });

  it('takes what it shows along when it stops', async () => {
    send(INTERPOLATION, 0);
    await settle();
    act(stop);
    send(BIDIRECTIONAL, 0);
    await settle();
    expect(toasts()).toEqual([]);
  });

  it('has its texts in the locale files', () => {
    for (const text of ['Computing...', FAILED]) {
      expect(enUS).toHaveProperty([text], text);
      expect(testLNG).toHaveProperty([text], `Test ${text}`);
    }
  });
});
