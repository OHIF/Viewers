import {
  checkForViewportScreenshot,
  expect,
  getAnnotationStats,
  screenShotPaths,
  test,
  visitStudy,
  waitForRenderCycleForAction,
  waitForViewportsRendered,
} from './utils';
import { setPaneZoom } from './utils/findings';
import { openReport } from './utils/structuredReport';

test.beforeEach(async ({ page }) => {
  await visitStudy(
    page,
    '1.2.840.113654.2.55.242841386983064378162007136685545369722',
    'viewer',
    2000
  );
});

for (const edit of [false, true]) {
  test(
    edit
      ? 'navigates the copied SCOORD rectangles'
      : 'displays the stored SCOORD rectangles read-only',
    async ({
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
        8
      );
      const activeViewport = await viewportPageObject.active;
      const panel = rightPanelPageObject.measurementsPanel.panel;
      await setPaneZoom(page, 'default', edit ? 4 : 3);
      await waitForViewportsRendered(page);
      const annotations = edit ? await report.editCopy() : report.originals;
      const firstUID = annotations[0].annotationUID;
      const rectangle = activeViewport.svg('rect');
      await expect(rectangle).toHaveCount(1);
      if (edit) {
        await expect(rectangle).not.toHaveAttribute('stroke-dasharray', '4,4');
      } else {
        await expect(rectangle).toHaveAttribute('stroke-dasharray', '4,4');
      }
      for (let i = 0; i < 8; i++) {
        const measurement = panel.nthMeasurement(i);
        await expect(measurement.title).toHaveText('Lesion');
        const primary = i === 0 ? ['276 mm²', 'Max: 598 HU', 'Lung structure'] : ['Lung structure'];
        await expect(measurement.stats.primary.lines).toHaveText(primary);
        await expect(measurement.stats.secondary.lines).toHaveText(['S: 3 I: ' + (20 - i)]);
      }
      const rectangles = await getAnnotationStats(page, { toolName: 'RectangleROI' });
      const first = rectangles.find(row => row.annotationUID === firstUID);
      const stats = first.firstTargetStats;
      expect(stats.areaUnit).toBe('mm²');
      expect(Math.round(stats.area as number)).toBe(276);
      expect(Math.round(stats.max as number)).toBe(598);
      expect(first.modality).toBe('CT');
      expect(stats.modalityUnit).toBe('HU');

      const lines = activeViewport.getSvgAnnotationStatTextLines(firstUID);
      await expect(lines).toHaveCount(5);
      await expect(lines.first()).toHaveText('Area: 276 mm²');
      await checkForViewportScreenshot({
        page,
        viewport: activeViewport,
        screenshotPath: edit
          ? screenShotPaths.scoordRectangle.editingCopy
          : screenShotPaths.scoordRectangle.openedReadOnly,
      });
      if (!edit) {
        return;
      }
      await activeViewport.sliceNavigation.scrollBy(20);
      await expect(activeViewport.getSvgAnnotationStatTextLines(firstUID)).toHaveCount(0);
      await waitForRenderCycleForAction(page, () => panel.nthMeasurement(0).click());
      await checkForViewportScreenshot({
        page,
        viewport: activeViewport,
        screenshotPath: screenShotPaths.scoordRectangle.jumpToMeasurement,
      });
      await expect(lines.first()).toHaveText('Area: 276 mm²');
    }
  );
}
