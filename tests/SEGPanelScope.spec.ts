import { expect, test, visitStudy } from './utils';
import { checkPaint, getPaneFindings } from './utils/findings';

const STUDY_UID = '1.3.6.1.4.1.14519.5.2.1.256467663913010332776401703474716742458';

test('reviewing a SEG also prevents panel edits of a user mask visible in the same pane', async ({
  page,
  leftPanelPageObject,
  DOMOverlayPageObject,
  viewportPageObject,
}) => {
  await visitStudy(page, STUDY_UID, 'segmentation', 2000);
  // The viewer refuses a segment in a pane that does not show its images yet.
  await viewportPageObject.waitForActiveDisplaySet();
  const { viewportId, segmentationId, index } = await page.evaluate(async () => {
    const { commandsManager, services } = window as any;
    const viewportId = services.viewportGridService.getActiveViewportId();
    const segmentationId = await commandsManager.runCommand('createLabelmapForViewport', {
      viewportId,
    });
    const index = services.segmentationService.addSegment(
      segmentationId,
      { label: 'Second' },
      viewportId
    );
    return { viewportId, segmentationId, index };
  });
  expect(index).toBe(2);
  await expect
    .poll(() => checkPaint(page, { viewportId, segmentationId }))
    .toMatchObject({ allowed: true });

  await leftPanelPageObject.loadSeriesByModality('SEG');
  await expect(DOMOverlayPageObject.viewport.openedBadge(viewportId).locator).toBeVisible({
    timeout: 30_000,
  });
  await expect
    .poll(async () =>
      (await getPaneFindings(page, viewportId)).segmentations.map(item => item.segmentationId)
    )
    .toContain(segmentationId);
  await expect
    .poll(() => checkPaint(page, { viewportId, segmentationId }))
    .toEqual({ allowed: false, reason: 'editingDisabled' });

  const result = await page.evaluate(
    async ({ segmentationId, viewportId }) => {
      const { commandsManager, services } = window as any;
      const { segmentationService } = services;
      const args = { segmentationId, viewportId };
      const deleted = await commandsManager.runCommand('deleteSegment', {
        ...args,
        segmentIndex: 2,
      });
      const renamed = segmentationService.setSegmentLabel(
        segmentationId,
        1,
        'Renamed in review',
        viewportId
      );
      const added = await commandsManager.runCommand('addSegment', args);
      const { segments } = segmentationService.getSegmentation(segmentationId);
      return {
        deleted,
        renamed,
        added,
        labels: Object.values(segments).map((segment: { label: string }) => segment.label),
      };
    },
    { segmentationId, viewportId }
  );
  expect(result).toEqual({
    deleted: false,
    renamed: false,
    added: false,
    labels: ['Segment 1', 'Second'],
  });
});
