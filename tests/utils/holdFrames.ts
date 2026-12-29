import type { Page, Route } from '@playwright/test';

/** Holds the frame requests of a series that a test names, until it lets them go. */
export async function holdFrames(
  page: Page,
  seriesInstanceUID: string,
  hold: (sop: string) => boolean
) {
  const held: Route[] = [];
  let holding = true;
  await page.route(`**/series/${seriesInstanceUID}/instances/*/frames/**`, route => {
    const sop = /instances\/([^/]+)\/frames/.exec(route.request().url())?.[1];
    if (holding && hold(sop)) {
      held.push(route);
      return;
    }
    return route.continue();
  });
  return {
    held: () => held.length,
    async release() {
      holding = false;
      for (const route of held.splice(0)) {
        await route.continue().catch(() => undefined);
      }
    },
  };
}
