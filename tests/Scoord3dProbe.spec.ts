import {
  expect,
  expectAnnotationStatsText,
  measurementTextFormatters,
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
    '1.3.6.1.4.1.14519.5.2.1.7310.5101.860473186348887719777907797922',
    'viewer',
    2000
  );
});

for (const edit of [false, true]) {
  test(
    edit ? 'navigates the copied SCOORD3D probes' : 'displays the stored SCOORD3D probes read-only',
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
        2
      );
      const activeViewport = await viewportPageObject.active;
      const panel = rightPanelPageObject.measurementsPanel.panel;
      await setPaneZoom(page, 'default', edit ? 4 : 3);
      await waitForViewportsRendered(page);
      const annotations = edit ? await report.editCopy() : report.originals;
      const firstUID = annotations[0].annotationUID;
      await expect(activeViewport.overlayText.topLeft.locator).toContainText('t2_tse_sag');
      await expect(activeViewport.svg('circle')).toBeVisible();
      for (let i = 0; i < 2; i++) {
        const measurement = panel.nthMeasurement(i);
        await expect(measurement.title).toHaveText('Lesion');
        await expect(measurement.stats.primary.lines).toHaveText([
          'Peripheral zone of the prostate',
        ]);
        // The report supplies a frame of reference only. The image in this
        // pane is one possible sample location, not the source of the finding.
        await expect(measurement.stats.secondary.lines).toHaveCount(0);
      }
      // The report opens on the first finding, not on the first image of the series.
      const firstResult = async () => {
        // Only the SVG reports the sampled voxel of the current MR pane.
        const index = [151, 173, 5];
        await expectAnnotationStatsText({
          page,
          activeViewport,
          rightPanelPageObject,
          annotationUID: firstUID,
          toolName: 'Probe',
          expectedPanelPrimaryLines: ['Peripheral zone of the prostate'],
          expectedPanelSecondaryLines: [],
          expectedSvgLines: [
            measurementTextFormatters.probeIndexSvgLine(index),
            measurementTextFormatters.probeValueLine('291', ''),
          ],
          assertStats: stats => {
            expect(stats.index).toEqual(index);
            expect(stats.value).toBe(291);
          },
        });
      };
      await firstResult();
      if (!edit) {
        return;
      }
      await waitForRenderCycleForAction(page, () => panel.nthMeasurement(0).click());
      const selected = await activeViewport.pane.screenshot();
      await activeViewport.sliceNavigation.scrollBy(20);
      await expect(activeViewport.getSvgAnnotationStatTextLines(firstUID)).toHaveCount(0);
      await waitForRenderCycleForAction(page, () => panel.nthMeasurement(0).click());
      // This series has a different DICOM window on each slice. The jump must
      // restore the exact displayed MR image, not the window of the last slice.
      await expect
        .poll(async () => (await activeViewport.pane.screenshot()).equals(selected))
        .toBe(true);
      await firstResult();
    }
  );
}
