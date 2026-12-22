import type { Page } from '@playwright/test';
import { waitForViewportsRendered } from './waitForViewportsRendered';

type VisitStudyOptions = {
  mode?: string;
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
 * @param delay - The delay to wait after visiting the study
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
    await page.waitForTimeout(resolvedDelay);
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
  await waitForViewportsRendered(page, { settle: false, timeout: 30_000 });
}
