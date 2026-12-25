import type { Page } from '@playwright/test';
import { recordNotifications } from './recordNotifications';

/** The refused edits that the viewer tells the reader about from now on, by reason. */
export async function recordRefusals(page: Page) {
  const notifications = await recordNotifications(page);
  let taken = 0;
  return {
    /** Those since the last call. */
    take: async () => {
      const all = await notifications.read();
      const added = all.slice(taken);
      taken = all.length;
      return added.flatMap(({ id }) => /^cornerstone-refused-(.+)$/.exec(id ?? '')?.[1] ?? []);
    },
  };
}
