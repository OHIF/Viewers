import type { Page } from '@playwright/test';
import { expect, test } from './utils';

/** Two independent, page-local data sources. Only their responses are deferred. */
async function start(page: Page, waitAt: 'initialize' | 'search') {
  await page.route('**/app-config.js*', async route => {
    const response = await route.fetch();
    await route.fulfill({
      response,
      body:
        (await response.text()) +
        `
        const fixture = window.config.dataSources.find(ds => ds.sourceName === 'e2e');
        fixture.configuration.dicomUploadEnabled = true;
        for (const sourceName of ['earlier', 'current']) {
          window.config.dataSources.push({
            ...fixture, sourceName, configuration: { ...fixture.configuration, name: sourceName },
          });
        }
      `,
    });
  });
  await page.goto('/');
  await expect(page.getByText('Upload', { exact: true })).toBeVisible();
  return page.evaluateHandle(waitAt => {
    const { extensionManager } = window as unknown as {
      extensionManager: AppTypes.ExtensionManager;
    };
    const calls: string[] = [];
    const advance: Record<string, () => void> = {};
    const wait = (key: string) =>
      new Promise<void>(resolve => {
        advance[key] = resolve;
      });
    for (const name of ['earlier', 'current']) {
      const [dataSource] = extensionManager.getDataSources(name);
      dataSource.initialize = async () => {
        calls.push(name + '.initialize');
        if (waitAt === 'initialize') {
          await wait(name);
        }
      };
      dataSource.query.studies.search = async () => {
        calls.push(name + '.search');
        if (waitAt === 'search' && name === 'earlier') {
          await wait(name);
        }
        return [
          {
            studyInstanceUid: name === 'earlier' ? '2.1' : '2.2',
            patientName: 'Patient ' + name,
            description: 'Study ' + name,
            modalities: 'CT',
            mrn: 'Subject ' + name,
            date: '20240101',
            instances: 1,
          },
        ];
      };
    }
    extensionManager.setActiveDataSource('earlier');
    return {
      calls,
      switchSource: () => extensionManager.setActiveDataSource('current'),
      async complete(name: string) {
        advance[name]();
        // Let the fulfilled promise and the following React commit reach the page.
        await new Promise<void>(resolve =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
        );
      },
    };
  }, waitAt);
}

test('a late study list cannot overwrite the active data source', async ({ page }) => {
  const flow = await start(page, 'search');
  await expect.poll(() => flow.evaluate(f => f.calls)).toContain('earlier.search');
  await flow.evaluate(f => f.switchSource());
  const current = page.getByText('Study current', { exact: true });
  await expect(current).toBeVisible();
  await flow.evaluate(f => f.complete('earlier'));
  await expect(page.getByText('Study earlier', { exact: true })).toHaveCount(0);
  await expect(current).toBeVisible();
  await flow.dispose();
});

test('a late initialization cannot start a search on an unready source', async ({ page }) => {
  const flow = await start(page, 'initialize');
  await expect.poll(() => flow.evaluate(f => f.calls)).toContain('earlier.initialize');
  await flow.evaluate(f => f.switchSource());
  await expect.poll(() => flow.evaluate(f => f.calls)).toContain('current.initialize');
  await flow.evaluate(f => f.complete('earlier'));
  expect(await flow.evaluate(f => f.calls)).not.toContain('current.search');
  await flow.evaluate(f => f.complete('current'));
  await expect(page.getByText('Study current', { exact: true })).toBeVisible();
  expect(await flow.evaluate(f => f.calls)).toEqual([
    'earlier.initialize',
    'current.initialize',
    'current.search',
  ]);
  await flow.dispose();
});
