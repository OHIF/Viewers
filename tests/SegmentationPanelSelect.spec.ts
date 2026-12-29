import {
  expect,
  test,
  visitRenderedStudy,
  visitStudy,
  waitForRenderCycleForAction,
  waitForViewportsRendered,
} from './utils';
import { countLabelmapVoxels, getPaneFindings, getStoredSegmentationIds } from './utils/findings';

test('checks that segmentations created from series with no series description are labelled as "No description  S:{series number} {modality}"', async ({
  rightPanelPageObject,
  leftPanelPageObject,
  DOMOverlayPageObject,
  page,
}) => {
  const studyInstanceUID = '1.3.6.1.4.1.32722.99.99.62087908186665265759322018723889952421';
  const mode = 'segmentation'; // To also test add/remove
  await visitStudy(page, studyInstanceUID, mode, 2000);

  const segmentationPanel = rightPanelPageObject.contourSegmentationPanel.menuButton;

  // Switch to contour tab.
  await segmentationPanel.click();

  await leftPanelPageObject.loadSeriesByModality('RTSTRUCT');
  const badge = DOMOverlayPageObject.viewport.openedBadge('default');
  await expect(badge.locator).toContainText('RTSTRUCT · Read only', { timeout: 30000 });
  await expect(DOMOverlayPageObject.viewport.notifications).toHaveCount(0);

  await expect(
    rightPanelPageObject.contourSegmentationPanel.segmentationSelect.selectedValue
  ).toHaveText('No description  S:4 RTSTRUCT');

  await expect(
    await rightPanelPageObject.contourSegmentationPanel.segmentationSelect.nthSegmentation(0)
  ).toHaveText('No description  S:4 RTSTRUCT');
});

test('makes the only segmentation the edit target again after the base series changed', async ({
  page,
  leftPanelPageObject,
  rightPanelPageObject,
  viewportPageObject,
}) => {
  await visitRenderedStudy(
    page,
    '1.2.840.113619.2.290.3.3767434740.226.1600859119.501',
    'segmentation'
  );
  const { addSegmentationButton, segmentationSelect, tools } =
    rightPanelPageObject.labelMapSegmentationPanel;
  const showSeries = (description: string) =>
    waitForRenderCycleForAction(page, () =>
      leftPanelPageObject.loadSeriesByDescription(description)
    );
  const getPane = () => getPaneFindings(page, 'default');

  await showSeries('AC192');
  await addSegmentationButton.click();
  await expect(tools.brush.button).toBeEnabled();
  const [segmentationId] = await getStoredSegmentationIds(page);
  expect((await getPane()).activeSegmentationId).toBe(segmentationId);

  // Another base series clears the edit target. The panel still shows the segmentation.
  await showSeries('CT Std');
  await showSeries('AC192');
  await expect(tools.brush.button).toBeDisabled();
  await expect(segmentationSelect.selectedValue).toHaveText('Segmentation 1');
  const pane = await getPane();
  expect(pane.activeSegmentationId).toBeUndefined();
  expect(pane.segmentations).toEqual([expect.objectContaining({ segmentationId, visible: true })]);

  await segmentationSelect.selectNthSegmentation(0);
  await expect.poll(async () => (await getPane()).activeSegmentationId).toBe(segmentationId);
  await expect(segmentationSelect.selectedValue).toHaveText('Segmentation 1');

  await tools.brush.click();
  await waitForViewportsRendered(page);
  await (
    await viewportPageObject.active
  ).normalizedDragAt({ start: { x: 0.45, y: 0.5 }, end: { x: 0.55, y: 0.5 } });
  await expect.poll(() => countLabelmapVoxels(page, segmentationId)).toBeGreaterThan(0);
});
