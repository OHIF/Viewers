import { checkForGridScreenshot, expect, screenShotPaths, test, visitStudy } from './utils';

const studyInstanceUID = '1.2.840.113619.2.290.3.3767434740.226.1600859119.501';

test('should open the ten TMTV views.', async ({ page, viewportPageObject }) => {
  await visitStudy(page, studyInstanceUID, 'tmtv');

  // CT, PT and fusion, each as axial, sagittal and coronal, plus the MIP
  await expect(viewportPageObject.panes).toHaveCount(10);
});

test('should render TMTV correctly.', async ({ page, viewportPageObject }) => {
  await visitStudy(page, studyInstanceUID, 'tmtv');
  await expect(viewportPageObject.panes).toHaveCount(10);

  await checkForGridScreenshot({
    page,
    viewportPageObject,
    screenshotPath: screenShotPaths.tmtvRendering.tmtvDisplayedCorrectly,
  });
});
