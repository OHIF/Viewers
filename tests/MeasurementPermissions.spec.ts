import {
  addLengthMeasurement,
  addOHIFConfiguration,
  expect,
  test,
  visitStudy,
  waitForViewportsRendered,
} from './utils';
import { getPaneFindings, getStoredAnnotations } from './utils/findings';

test('the same annotation is protected in a review pane and editable in the drawing pane', async ({
  page,
  viewportPageObject,
  DOMOverlayPageObject,
}) => {
  await addOHIFConfiguration(page, { measurementTrackingMode: 'simplified' });
  await visitStudy(page, '1.3.6.1.4.1.25403.345050719074.3824.20170125095438.5', 'viewer', 2000);
  await addLengthMeasurement(page, { firstClick: [450, 180], secondClick: [550, 180] });
  const [length] = await getStoredAnnotations(page, 'default');
  expect(length.toolName).toBe('Length');

  // A layout can apply different access to a shared collection.
  await page.evaluate(() => {
    const grid = (window as any).services.viewportGridService;
    const { source } = grid.getAssignment('default');
    grid.setLayout({
      numRows: 1,
      numCols: 2,
      activeViewportId: 'review',
      findOrCreateViewport: position => {
        const viewportId = position === 0 ? 'default' : 'review';
        return {
          viewportId,
          viewportOptions: { viewportId, viewportType: 'planar' },
          assignment: {
            viewportId,
            source,
            display: { collections: { default: position === 0 ? 'edit' : 'view' } },
          },
        };
      },
    });
  });
  await expect(viewportPageObject.panes).toHaveCount(2);
  await waitForViewportsRendered(page);
  const getAccess = async (id: string) => {
    const pane = await getPaneFindings(page, id);
    return pane.annotations.find(row => row.annotationUID === length.annotationUID);
  };
  await expect.poll(() => getAccess('review')).toMatchObject({ mode: 'view', wouldDraw: true });
  await expect.poll(() => getAccess('default')).toMatchObject({ mode: 'edit', wouldDraw: true });

  const remove = DOMOverlayPageObject.viewport.annotationContextMenu.delete;
  const review = await viewportPageObject.active;
  await review.nthAnnotation(0).contextMenu.open();
  await expect(remove.locator).toBeHidden();
  await page.evaluate(uid => {
    const { cornerstoneTools, commandsManager } = window as any;
    cornerstoneTools.annotation.selection.setAnnotationSelected(uid, true);
    commandsManager.runCommand('deleteActiveAnnotation');
  }, length.annotationUID);
  expect(await getStoredAnnotations(page, 'default')).toEqual([length]);

  await page.evaluate(() =>
    (window as any).services.viewportGridService.setActiveViewportId('default')
  );
  const drawing = await viewportPageObject.active;
  await drawing.nthAnnotation(0).contextMenu.open();
  await expect(remove.locator).toBeVisible();
  await remove.click();
  await expect.poll(() => getStoredAnnotations(page, 'default')).toEqual([]);
});
