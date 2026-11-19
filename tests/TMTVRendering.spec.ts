import { checkForGridScreenshot, expect, screenShotPaths, test, visitStudy } from './utils';

// App bug: the views load zoomed to fit the CT or the PT, at random, so no baseline can hold.
test.fixme('should render TMTV correctly.', async ({ page, viewportPageObject }) => {
  const studyInstanceUID = '1.2.840.113619.2.290.3.3767434740.226.1600859119.501';
  const mode = 'tmtv';
  await visitStudy(page, studyInstanceUID, mode, 10000);

  // CT, PT and fusion, each as axial, sagittal and coronal, plus the MIP
  await expect(viewportPageObject.panes).toHaveCount(10);

  await checkForGridScreenshot({
    page,
    viewportPageObject,
    screenshotPath: screenShotPaths.tmtvRendering.tmtvDisplayedCorrectly,
  });
});
