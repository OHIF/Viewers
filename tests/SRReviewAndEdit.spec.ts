import { openReport } from './utils/structuredReport';
import { setPaneZoom } from './utils/findings';
import {
  checkForViewportScreenshot,
  expect,
  expectAnnotationStatsText,
  measurementTextFormatters,
  screenShotPaths,
  test,
  visitStudy,
  waitForRenderCycleForAction,
  waitForViewportsRendered,
} from './utils';

test.beforeEach(async ({ page }) => {
  const studyInstanceUID = '1.3.6.1.4.1.14519.5.2.1.7695.4007.324475281161490036195179843543';
  const mode = 'viewer';
  await visitStudy(page, studyInstanceUID, mode, 2000);
});

test('displays stored measurements and navigates the same measurements after Load', async ({
  page,
  DOMOverlayPageObject,
  leftPanelPageObject,
  rightPanelPageObject,
  viewportPageObject,
}) => {
  const report = await openReport(
    page,
    DOMOverlayPageObject,
    leftPanelPageObject,
    rightPanelPageObject,
    2
  );
  const activeViewport = await viewportPageObject.active;
  const panel = rightPanelPageObject.measurementsPanel.panel;
  await expect(panel.nthMeasurement(0).title).toHaveText('Label1');
  await expect(panel.nthMeasurement(1).title).toHaveText('Label2');
  const assertLength = async (annotationUID: string) => {
    const expected = measurementTextFormatters.lengthLine('46.6');
    await expectAnnotationStatsText({
      page,
      activeViewport,
      rightPanelPageObject,
      annotationUID,
      toolName: 'Length',
      expectedPanelPrimaryLines: [expected],
      expectedPanelSecondaryLines: ['S: 2 I: 58'],
      expectedSvgLines: [expected],
      assertStats: stats => {
        expect(stats.unit).toBe('mm');
        expect((stats.length as number).toFixed(1)).toBe('46.6');
      },
    });
  };
  await assertLength(report.originals[0].annotationUID);
  await checkForViewportScreenshot({
    page,
    viewport: activeViewport,
    screenshotPath: screenShotPaths.srReviewAndEdit.openedReadOnly,
  });
  await setPaneZoom(page, 'default', 4);
  await waitForViewportsRendered(page);
  const loaded = await report.load();
  await assertLength(loaded[0].annotationUID);
  await checkForViewportScreenshot({
    page,
    viewport: activeViewport,
    screenshotPath: screenShotPaths.srReviewAndEdit.loaded,
  });
  await activeViewport.sliceNavigation.scrollBy(20);
  await expect(activeViewport.getSvgAnnotationStatTextLines(loaded[0].annotationUID)).toHaveCount(
    0
  );
  await waitForRenderCycleForAction(page, () => panel.nthMeasurement(0).click());
  await assertLength(loaded[0].annotationUID);
  await checkForViewportScreenshot({
    page,
    viewport: activeViewport,
    screenshotPath: screenShotPaths.srReviewAndEdit.jumpToMeasurement,
  });
});
