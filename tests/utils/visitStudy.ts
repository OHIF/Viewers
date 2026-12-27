import type { Page } from '@playwright/test';
import { waitForViewportsRendered } from './waitForViewportsRendered';

type VisitStudyOptions = {
  mode?: string;
  /** Any value but 0 waits until the first layout has drawn. It is not a time to wait. */
  delay?: number;
  /** Use a visible app signal when the viewer streams frames continuously. */
  waitForNetworkIdle?: boolean;
  datasources?: string;
  customization?: string;
};

/**
 * Visit the study
 * @param page - The page to interact with
 * @param title - The study instance UID of the study to visit
 * @param mode - The mode to visit the study in
 * @param delay - Any value but 0 waits until the first layout has drawn. It is not a time to wait
 * @param datasources - the data source to load the study from
 */
export async function visitStudyOptions(
  page: Page,
  studyInstanceUID: string,
  options: VisitStudyOptions = {}
) {
  const mode = options.mode || 'viewer';
  const resolvedDelay = options.delay ?? 0;
  const resolvedDatasources = options.datasources || 'ohif';
  const { customization } = options;

  // await page.goto(`/?resultsPerPage=100&datasources=${datasources}`);
  // await page.getByTestId(studyInstanceUID).click();
  // await page.getByRole('button', { name: mode }).click();
  // studyInstanceUID may itself carry extra query params appended with `&`
  // (e.g. `<uid>&hangingprotocolid=mpr`), so concatenate it raw rather than
  // running it through URLSearchParams, which would percent-encode the `&`/`=`
  // and collapse everything into a single invalid StudyInstanceUIDs value.
  let url = `/${mode}/${resolvedDatasources}?StudyInstanceUIDs=${studyInstanceUID}`;
  if (customization) {
    url += `&customization=${encodeURIComponent(customization)}`;
  }

  await page.goto(url);
  await page.waitForLoadState('domcontentloaded');
  if (options.waitForNetworkIdle !== false) {
    await page.waitForLoadState('networkidle');
  }
  if (resolvedDelay) {
    await waitForFirstLayout(page);
  }
}

// Cornerstone can finish rendering a series thumbnail before the first viewer pane exists.
async function waitForGridReady(page: Page) {
  await page.waitForFunction(
    () => (window as any).services?.viewportGridService?.getGridViewportsReady(),
    undefined,
    { timeout: 30_000 }
  );
}

/** Waits until the panes of the first layout show their images, also on a busy computer. */
async function waitForFirstLayout(page: Page) {
  await waitForGridReady(page);
  // Only Cornerstone panes report their renders. A slide or a PDF is ready here.
  const hasCornerstonePane = await page.evaluate(() =>
    (window as any).cornerstone
      .getRenderingEngines()
      .some(engine => engine.getViewports().length > 0)
  );
  if (hasCornerstonePane) {
    await waitForViewportsRendered(page, { timeout: 30_000 });
  }
}

export async function visitStudy(
  page: Page,
  studyInstanceUID: string,
  mode = 'viewer',
  delay: number = 0,
  datasources = 'ohif'
) {
  return visitStudyOptions(page, studyInstanceUID, {
    mode,
    delay,
    datasources,
  });
}

/** Open an image study and wait for the first layout to render, even if prefetch is still running. */
export async function visitRenderedStudy(page: Page, studyInstanceUID: string, mode = 'viewer') {
  await visitStudyOptions(page, studyInstanceUID, { mode, waitForNetworkIdle: false });
  await waitForGridReady(page);
  await waitForViewportsRendered(page, { settle: false, timeout: 30_000 });
}
