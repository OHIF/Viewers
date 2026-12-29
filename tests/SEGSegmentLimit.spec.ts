import type { Page } from '@playwright/test';

import { expect, test, visitRenderedStudy, waitForViewportsRendered } from './utils';
import { getPaneFindings, getStoredSegmentationIds } from './utils/findings';
import { keepStoresLocally } from './utils/localArchive';

const STUDY_UID = '1.3.6.1.4.1.14519.5.2.1.256467663913010332776401703474716742458';

/**
 * Where every segment is, whatever layer and label holds it: a count and a
 * checksum by segment index. Reads each layer once.
 */
const getSegmentVoxels = (page: Page, segmentationId: string) =>
  page.evaluate(segmentationId => {
    const { cornerstone, cornerstoneTools } = window as any;
    const { labelmaps, segmentBindings } =
      cornerstoneTools.segmentation.state.getSegmentation(segmentationId).representationData
        .Labelmap;
    const sources = cornerstone
      .getEnabledElementByViewportId('default')
      .viewport.getImageIds() as string[];
    const segments: Record<number, { count: number; checksum: number }> = {};
    const segmentOf: Record<string, number[]> = {};
    for (const [index, { labelmapId, labelValue }] of Object.entries<any>(segmentBindings)) {
      segments[Number(index)] = { count: 0, checksum: 0 };
      (segmentOf[labelmapId] ??= [])[labelValue] = Number(index);
    }
    for (const [labelmapId, labels] of Object.entries(segmentOf)) {
      for (const imageId of labelmaps[labelmapId].imageIds) {
        const image = cornerstone.cache.getImage(imageId);
        const slice = sources.indexOf(image.referencedImageId) + 1;
        const voxels = image.voxelManager.getScalarData();
        for (let i = 0; i < voxels.length; i++) {
          const segment = voxels[i] && segments[labels[voxels[i]]];
          if (segment) {
            segment.count++;
            segment.checksum = (segment.checksum + slice * (i + 1)) % 2147483647;
          }
        }
      }
    }
    return segments;
  }, segmentationId);

/** How many voxels of a segment lie inside the box around another one, on its slices. */
const countInsideBoxOf = (page: Page, segmentationId: string, inner: number, outer: number) =>
  page.evaluate(
    ({ segmentationId, inner, outer }) => {
      const { cornerstone, cornerstoneTools } = window as any;
      const { labelmaps, segmentBindings } =
        cornerstoneTools.segmentation.state.getSegmentation(segmentationId).representationData
          .Labelmap;
      const slicesOf = (segmentIndex: number) => {
        const { labelmapId, labelValue } = segmentBindings[segmentIndex];
        return new Map<string, { voxels: ArrayLike<number>; labelValue: number; columns: number }>(
          labelmaps[labelmapId].imageIds.map((imageId: string) => {
            const image = cornerstone.cache.getImage(imageId);
            const voxels = image.voxelManager.getScalarData();
            return [image.referencedImageId, { voxels, labelValue, columns: image.columns }];
          })
        );
      };
      const others = slicesOf(inner);
      let count = 0;
      slicesOf(outer).forEach(({ voxels, labelValue, columns }, reference) => {
        const box = [Infinity, -Infinity, Infinity, -Infinity];
        for (let i = 0; i < voxels.length; i++) {
          if (voxels[i] === labelValue) {
            const [x, y] = [i % columns, Math.floor(i / columns)];
            box[0] = Math.min(box[0], x);
            box[1] = Math.max(box[1], x);
            box[2] = Math.min(box[2], y);
            box[3] = Math.max(box[3], y);
          }
        }
        const other = others.get(reference);
        for (let y = box[2]; y <= box[3]; y++) {
          for (let x = box[0]; x <= box[1]; x++) {
            count += Number(other.voxels[y * columns + x] === other.labelValue);
          }
        }
      });
      return count;
    },
    { segmentationId, inner, outer }
  );

/**
 * A stored SEG loads into 8-bit masks, which have 255 labels. Segment 256 gets a
 * label of its own in another layer. It must neither take the voxels of another
 * segment nor get lost in the file.
 */
test('paints segment 256 of a loaded SEG beside a locked segment, and opens it again from the file', async ({
  page,
  DOMOverlayPageObject,
  leftPanelPageObject,
  rightPanelPageObject,
  viewportPageObject,
}) => {
  const files = await keepStoresLocally(page);
  await visitRenderedStudy(page, STUDY_UID, 'segmentation');
  await leftPanelPageObject.loadSeriesByModality('SEG');
  const badge = DOMOverlayPageObject.viewport.openedBadge('default');
  await expect(badge.load.button).toBeVisible({ timeout: 30_000 });
  await badge.load.click();
  const [segmentationId] = await getStoredSegmentationIds(page);
  await expect
    .poll(async () => (await getPaneFindings(page, 'default')).activeSegmentationId)
    .toBe(segmentationId);

  const { panel, tools, addSegmentButton } = rightPanelPageObject.labelMapSegmentationPanel;
  // One call for each index, so a refusal ends the loop and names the index.
  const refused = await page.evaluate(id => {
    const { segmentationService } = (window as any).services;
    const { segments } = segmentationService.getSegmentation(id);
    for (let segmentIndex = 1; segmentIndex <= 255; segmentIndex++) {
      if (
        !segments[segmentIndex] &&
        segmentationService.addSegment(id, { segmentIndex, active: false }) !== segmentIndex
      ) {
        return segmentIndex;
      }
    }
    return undefined;
  }, segmentationId);
  expect(refused, 'The first index up to 255 that was refused').toBeUndefined();
  await expect(panel.rows).toHaveCount(255);

  // Lock the first segment, and go to where it is.
  await panel.nthSegment(0).actions.toggleLock();
  await panel.nthSegment(0).click();
  await waitForViewportsRendered(page);
  const { 1: locked } = await getSegmentVoxels(page, segmentationId);
  expect(locked.count).toBeGreaterThan(0);

  await addSegmentButton.click();
  await expect(panel.rows).toHaveCount(256);
  expect((await getSegmentVoxels(page, segmentationId))[256].count).toBe(0);
  await tools.brush.click();
  await tools.brush.setRadius(60);
  const viewport = await viewportPageObject.active;
  await viewport.normalizedDragAt({ start: { x: 0.2, y: 0.5 }, end: { x: 0.8, y: 0.5 } });
  await expect
    .poll(async () => (await getSegmentVoxels(page, segmentationId))[256].count)
    .toBeGreaterThan(0);

  expect(
    await countInsideBoxOf(page, segmentationId, 1, 256),
    'The stroke crosses the locked segment'
  ).toBeGreaterThan(0);
  const painted = await getSegmentVoxels(page, segmentationId);
  expect(Object.keys(painted)).toHaveLength(256);
  expect(painted[1]).toEqual(locked);

  const status = rightPanelPageObject.segmentationPanelStatus;
  await expect(status.saveState).toHaveText('Unsaved changes');
  await panel.moreMenu.click();
  await page.getByRole('menuitem', { name: 'Save' }).click();
  await page.getByRole('menuitem', { name: 'DICOM SEG' }).click();
  await page.getByTestId('input-dialog-save-button').click();
  await expect(status.saveState).toHaveText('Saved', { timeout: 30_000 });
  expect(files.size).toBe(1);
  const [savedSOP] = files.keys();
  const savedId = await page.evaluate(
    sop =>
      (window as any).services.displaySetService
        .getActiveDisplaySets()
        .find(({ SOPInstanceUID }) => SOPInstanceUID === sop).displaySetInstanceUID as string,
    savedSOP
  );

  // Without the loaded segmentation, the saved row has only its file to open.
  // The lock would refuse the deletion.
  await panel.nthSegment(0).actions.toggleLock();
  await panel.moreMenu.delete();
  await expect.poll(() => getStoredSegmentationIds(page)).toEqual([]);
  await page.locator(`[id="thumbnail-${savedId}"]`).dblclick();
  await expect(badge.load.button).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => getStoredSegmentationIds(page)).toEqual([savedId]);
  await waitForViewportsRendered(page);
  expect(await getSegmentVoxels(page, savedId)).toEqual(painted);
  await expect(panel.rows).toHaveCount(256);
});
