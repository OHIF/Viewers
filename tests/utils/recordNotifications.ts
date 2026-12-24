import type { Page } from '@playwright/test';

/**
 * What the viewer asks the notification service to show from now on. The e2e build draws no toasts
 * (`UINotificationService.show` returns early under TEST_ENV), so an empty screen proves nothing
 * there. The service still gets each request, and the caller its answer.
 */
export async function recordNotifications(page: Page) {
  const calls = await page.evaluateHandle(() => {
    const { uiNotificationService: service } = (window as any).services;
    const { show } = service;
    const calls: { id?: string; type?: string; title: string; message: string }[] = [];
    service.show = (notification: (typeof calls)[number]) => {
      const { id, type, title, message } = notification;
      calls.push({ id, type, title, message: String(message) });
      return show(notification);
    };
    return calls;
  });
  return {
    /** All of them so far. */
    read: () => calls.jsonValue(),
  };
}
