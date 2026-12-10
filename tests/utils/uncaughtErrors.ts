import type { JSHandle, Page } from '@playwright/test';
import { expect } from 'playwright-test-coverage';

/**
 * Records, in the page, the uncaught errors and unhandled promise rejections: the
 * two window events the app's error boundary turns into an error toast. An error
 * thrown from a DOM event listener (a tool's mouse handler, say) fires window's
 * error event synchronously, so checking the record catches it without waiting
 * on the toast's own timer.
 *
 * The recorder lives in the page, and the test holds a handle to it. Typical use:
 *
 *   let uncaughtErrors: JSHandle<UncaughtErrorRecorder> | undefined;
 *
 *   test.beforeEach(async ({ page }) => {
 *     // ...navigate first: navigating discards the recorder...
 *     uncaughtErrors = await recordUncaughtErrors(page);
 *   });
 *
 *   test.afterEach(async () => {
 *     if (uncaughtErrors) {
 *       await stopRecordingUncaughtErrors(uncaughtErrors);
 *       uncaughtErrors = undefined;
 *     }
 *   });
 *
 *   // In a test, after the action under test:
 *   await expectNoUncaughtErrors(uncaughtErrors);
 */
export type UncaughtErrorRecorder = { errors: string[]; stop: () => void };

/**
 * Starts recording the page's uncaught errors and unhandled rejections, and
 * returns a handle to the recorder. Call it after the page has navigated:
 * navigating discards the recorder along with the rest of the page.
 */
export function recordUncaughtErrors(page: Page): Promise<JSHandle<UncaughtErrorRecorder>> {
  return page.evaluateHandle(() => {
    const errors: string[] = [];
    const onError = (event: ErrorEvent) => {
      errors.push(String(event.error?.message ?? event.message));
    };
    const onUnhandledRejection = (event: PromiseRejectionEvent) => {
      errors.push(String(event.reason?.message ?? event.reason));
    };
    window.addEventListener('error', onError);
    window.addEventListener('unhandledrejection', onUnhandledRejection);
    return {
      errors,
      stop: () => {
        window.removeEventListener('error', onError);
        window.removeEventListener('unhandledrejection', onUnhandledRejection);
      },
    };
  });
}

/**
 * Expects the page to have raised no uncaught errors since recording started.
 * Reading the record is a round trip into the page that runs after the actions
 * before it, so any error they raised is already in it.
 *
 * Accepts undefined, so a test can pass a recorder that a hook may not have set.
 */
export async function expectNoUncaughtErrors(
  recorder: JSHandle<UncaughtErrorRecorder> | undefined,
  message = 'Expected no uncaught errors'
) {
  if (!recorder) {
    throw new Error('Expected recordUncaughtErrors to have started recording uncaught errors');
  }
  expect(await recorder.evaluate(r => r.errors), message).toEqual([]);
}

/**
 * Removes the listeners that recordUncaughtErrors added and releases the handle.
 * Call it from afterEach (or a finally block), so it runs even when the test fails.
 */
export async function stopRecordingUncaughtErrors(recorder: JSHandle<UncaughtErrorRecorder>) {
  await recorder.evaluate(r => r.stop());
  await recorder.dispose();
}
