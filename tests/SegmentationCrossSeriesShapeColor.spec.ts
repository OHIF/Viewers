import {
  expect,
  test,
  visitStudy,
  waitForViewportRenderCycle,
  waitForViewportsRendered,
} from './utils';

const STUDY_UID = '1.3.6.1.4.1.25403.345050719074.3824.20170125095438.5';
const NEW_COLOR_HEX = '#FF5722';
const NEW_COLOR_CSS_RGB = 'rgb(255, 87, 34)';

test.describe('Cross-series segmentation shape and color change (Issue #6109)', () => {
  test.beforeEach(async ({ page }) => {
    await visitStudy(page, STUDY_UID, 'segmentation', 2000);
    await waitForViewportsRendered(page);
  });

  test('does not propagate a non-reconstructable localizer segmentation to series 2 and draws a circle after color change', async ({
    page,
    rightPanelPageObject,
    viewportPageObject,
  }) => {
    const labelMapPanel = rightPanelPageObject.labelMapSegmentationPanel;
    const shapes = labelMapPanel.tools.shapes;

    // Viewport 0 displays Series 1 (2-image localizer, non-reconstructable);
    // Viewport 1 displays Series 2 (120-slice axial CT, reconstructable).
    const localizerViewport = await viewportPageObject.getNth(0);
    const series2Viewport = await viewportPageObject.getNth(1);

    // 1. Create a segmentation while the non-reconstructable localizer viewport is active.
    await localizerViewport.normalizedClickAt([{ x: 0.1, y: 0.1 }]);
    const localizerVpId = await page.evaluate(() =>
      (window as any).services.viewportGridService.getActiveViewportId()
    );
    await labelMapPanel.addSegmentationButton.click();
    await expect(labelMapPanel.panel.rows).toHaveCount(1);

    // 2. Activate Series 2 (viewport 1): the non-reconstructable localizer segmentation
    // must NOT be attached to Series 2 or convert Series 2 to a VolumeViewport.
    await series2Viewport.normalizedClickAt([{ x: 0.1, y: 0.1 }]);
    await expect(labelMapPanel.panel.rows).toHaveCount(0);
    await expect(shapes.button).toBeDisabled();
    expect(await series2Viewport.getViewportType()).toBe('stack');

    // 3. Create a segmentation on Series 2, wait for synchronized volume viewports to finish loading,
    // then change its color, select CircleScissor, and draw.
    await labelMapPanel.addSegmentationButton.click();
    await expect(labelMapPanel.panel.rows).toHaveCount(1);
    await waitForViewportsRendered(page, { timeout: 60000 });

    const segment = labelMapPanel.panel.nthSegment(0);
    const colorChangeCycle = waitForViewportRenderCycle(page, { renderedTimeout: 30000 });
    await segment.actions.changeColor(NEW_COLOR_HEX);
    await colorChangeCycle;

    await expect(segment.rowDataColorHex).toHaveCSS('background-color', NEW_COLOR_CSS_RGB);

    await shapes.click();
    await expect(shapes.circle).toHaveAttribute('aria-selected', 'true');

    const drawCycle = waitForViewportRenderCycle(page);
    await series2Viewport.normalizedDragAt({
      start: { x: 0.5, y: 0.5 },
      end: { x: 0.62, y: 0.5 },
    });
    await drawCycle;

    // 4. Verify the labelmap geometry, mask bounding box (circular, not a giant vertical bar),
    // and that the localizer viewport remained an untouched StackViewport.
    const maskSummary = await page.evaluate(locVpId => {
      const cs = (window as any).cornerstone;
      const cst = (window as any).cornerstoneTools;
      const { cornerstoneViewportService, displaySetService, viewportGridService } = (window as any)
        .services;
      const activeVpId = viewportGridService.getActiveViewportId();
      const activeReps = cst.segmentation.state.getSegmentationRepresentations(activeVpId);
      const activeSegId = activeReps[0]?.segmentationId;
      const series2Seg = cst.segmentation.state.getSegmentation(activeSegId);
      const lm = series2Seg.representationData.Labelmap;

      const activeGridVp = viewportGridService.getState().viewports.get(activeVpId);
      const activeDisplaySet = displaySetService.getDisplaySetByUID(
        activeGridVp?.displaySetInstanceUIDs?.[0]
      );

      let nonZeroCount = 0;
      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      let maxY = -Infinity;

      for (const imageId of lm.imageIds) {
        const img = cs.cache.getImage(imageId);
        const scalar = img?.voxelManager?.getScalarData?.();
        if (!scalar) {
          continue;
        }
        const [width, height] = img.voxelManager.dimensions || [img.columns, img.rows];
        for (let y = 0; y < height; y++) {
          for (let x = 0; x < width; x++) {
            if (scalar[y * width + x] > 0) {
              nonZeroCount++;
              if (x < minX) minX = x;
              if (x > maxX) maxX = x;
              if (y < minY) minY = y;
              if (y > maxY) maxY = y;
            }
          }
        }
      }

      const activeColor = cst.segmentation.config.color.getSegmentIndexColor(
        activeVpId,
        activeSegId,
        1
      );

      const localizerViewportInfo = {
        type: cornerstoneViewportService.getCornerstoneViewport(locVpId)?.type,
        repSegIds: cst.segmentation.state
          .getSegmentationRepresentations(locVpId)
          .map((r: { segmentationId: string }) => r.segmentationId),
      };

      return {
        series2SegId: activeSegId,
        imageIdsCount: lm.imageIds.length,
        expectedImageIdsCount: activeDisplaySet?.imageIds?.length,
        nonZeroCount,
        width: maxX - minX + 1,
        height: maxY - minY + 1,
        activeRepsCount: activeReps.length,
        activeColor,
        localizerViewportInfo,
      };
    }, localizerVpId);

    expect(maskSummary.imageIdsCount).toBe(maskSummary.expectedImageIdsCount);
    expect(maskSummary.imageIdsCount).toBeGreaterThan(2);
    expect(maskSummary.nonZeroCount).toBeGreaterThan(100);
    // A circle drawn in isotropic axial pixels must have near-1:1 width/height, never a full-height bar.
    expect(maskSummary.width).toBeGreaterThan(10);
    expect(maskSummary.height).toBeGreaterThan(10);
    expect(Math.abs(maskSummary.width - maskSummary.height)).toBeLessThanOrEqual(4);
    expect(maskSummary.height).toBeLessThan(400);
    expect(maskSummary.activeColor).toEqual([255, 87, 34, 255]);
    expect(maskSummary.localizerViewportInfo.type).toBe('stack');
    expect(maskSummary.localizerViewportInfo.repSegIds).not.toContain(maskSummary.series2SegId);
    expect(await localizerViewport.getViewportType()).toBe('stack');
  });
});
