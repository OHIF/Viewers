import type { RightPanelPageObject } from '../pages';

// Opening one segment while its parent is hidden reveals that segment alone.
export async function contourShowOnlyNthSegment({
  segmentationPanel,
  index = 0,
}: {
  segmentationPanel: RightPanelPageObject['contourSegmentationPanel'];
  index?: number;
}) {
  const parent = segmentationPanel.segmentsVisibilityToggle;
  if ((await parent.button.getAttribute('aria-pressed')) === 'true') {
    await parent.click();
  }
  const segment = segmentationPanel.panel.nthSegment(index);
  await segment.toggleVisibility();
  await segment.click();
  return segment;
}
