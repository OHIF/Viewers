import { expect, test, visitStudy, waitForViewportsRendered } from './utils';
import {
  checkPaint,
  countLabelmapVoxels,
  getPaneFindings,
  getPaneIds,
  getPaneView,
  getColoredPixelRatio,
  setPaneZoom,
  getWorkingCopies,
} from './utils/findings';

const STUDY_UID = '1.3.6.1.4.1.14519.5.2.1.256467663913010332776401703474716742458';

// A stroke in the air above the patient, where the SEG has no segment.
const STROKE = { start: { x: 0.15, y: 0.15 }, end: { x: 0.25, y: 0.25 } };

test.beforeEach(async ({ page, leftPanelPageObject, DOMOverlayPageObject }) => {
  await visitStudy(page, STUDY_UID, 'segmentation', 2000);
  await leftPanelPageObject.loadSeriesByModality('SEG');
  await expect(DOMOverlayPageObject.viewport.findingsBadge('default').load.button).toBeVisible({
    timeout: 30_000,
  });
  await waitForViewportsRendered(page);
});

test('paints only a copy of a SEG and never the read-only original', async ({
  page,
  DOMOverlayPageObject,
  leftPanelPageObject,
  rightPanelPageObject,
  viewportPageObject,
}) => {
  const [original] = (await getPaneFindings(page, 'default')).segmentations;
  expect(original).toMatchObject({ mode: 'view', readOnly: true });
  const originalVoxels = await countLabelmapVoxels(page, original.segmentationId);
  expect(originalVoxels).toBeGreaterThan(0);
  const brush = rightPanelPageObject.labelMapSegmentationPanel.tools.brush;
  const viewport = await viewportPageObject.active;

  // While the pane reviews the SEG, a brush stroke changes nothing.
  expect(
    await checkPaint(page, { viewportId: 'default', segmentationId: original.segmentationId })
  ).toEqual({ allowed: false, reason: 'editingDisabled' });
  await brush.click();
  await viewport.normalizedDragAt(STROKE);
  await waitForViewportsRendered(page);
  expect(await countLabelmapVoxels(page, original.segmentationId)).toBe(originalVoxels);
  expect(await getWorkingCopies(page)).toEqual([]);
  expect(
    await page.evaluate(() => window.dispatchEvent(new Event('beforeunload', { cancelable: true })))
  ).toBe(true);

  await DOMOverlayPageObject.viewport.findingsBadge('default').load.click();

  const status = rightPanelPageObject.segmentationPanelStatus;
  await expect(status.workingCopy).toContainText('Loaded from Segmentation');
  await expect(status.workingCopyState).toHaveText('No changes');
  const [copy] = await getWorkingCopies(page);
  expect(copy).toMatchObject({ kind: 'segmentation', sourceId: original.segmentationId });
  await expect
    .poll(async () => (await getPaneFindings(page, 'default')).activeSegmentationId)
    .toBe(copy.id);
  expect(await countLabelmapVoxels(page, copy.id)).toBe(originalVoxels);

  await brush.click();
  await viewport.normalizedDragAt(STROKE);

  await expect.poll(() => countLabelmapVoxels(page, copy.id)).toBeGreaterThan(originalVoxels);
  await expect(status.workingCopyState).toHaveText('Unsaved changes');
  expect(
    await countLabelmapVoxels(page, original.segmentationId),
    'The stroke went to the copy, not to the read-only original'
  ).toBe(originalVoxels);
  expect(
    (await checkPaint(page, { viewportId: 'default', segmentationId: original.segmentationId }))
      .allowed
  ).toBe(false);

  // Reopening the stored SEG shows just the stored pixels. Editing it again
  // resumes the same copy with the previous stroke intact.
  const editedVoxels = await countLabelmapVoxels(page, copy.id);
  const badge = DOMOverlayPageObject.viewport.findingsBadge('default');
  await leftPanelPageObject.loadSeriesByModality('SEG');
  await expect(badge.load.button).toBeVisible();
  const visibleIds = async () => {
    const pane = await getPaneFindings(page, 'default');
    return pane?.segmentations.filter(item => item.visible).map(item => item.segmentationId);
  };
  await expect.poll(visibleIds).toEqual([original.segmentationId]);
  await badge.load.click();
  await expect(status.workingCopyState).toHaveText('Unsaved changes');
  await expect.poll(visibleIds).toEqual([copy.id]);
  expect(await getWorkingCopies(page)).toEqual([{ ...copy, dirty: true }]);
  expect(await countLabelmapVoxels(page, copy.id)).toBe(editedVoxels);
  expect(await countLabelmapVoxels(page, original.segmentationId)).toBe(originalVoxels);

  // A refresh uses the browser's native prompt. Dismissing it must preserve
  // the live mode session and the edited voxels.
  const prompt = page.waitForEvent('dialog');
  const refresh = page.evaluate(() => window.location.reload());
  const dialog = await prompt;
  expect(dialog.type()).toBe('beforeunload');
  await dialog.dismiss();
  await refresh;
  await expect(status.workingCopyState).toHaveText('Unsaved changes');
  expect(await countLabelmapVoxels(page, copy.id)).toBe(editedVoxels);

  // The viewer's own navigation must also leave the copy intact on cancel.
  await page.getByTestId('return-to-work-list').click();
  await page.getByTestId('keep-editing').click();
  await expect(status.workingCopyState).toHaveText('Unsaved changes');
  expect(await countLabelmapVoxels(page, copy.id)).toBe(editedVoxels);

  // Cancelling must leave the same copy in place, with the same painted data.
  const menu = rightPanelPageObject.labelMapSegmentationPanel.panel.moreMenu;
  await menu.discardCopy();
  await page.getByTestId('keep-editing').click();
  await expect(status.workingCopyState).toHaveText('Unsaved changes');
  expect(await countLabelmapVoxels(page, copy.id)).toBe(editedVoxels);

  await menu.discardCopy();
  await page.getByTestId('discard-changes').click();
  await expect(status.readOnly).toBeVisible();
  await expect.poll(visibleIds).toEqual([original.segmentationId]);
  expect(await getWorkingCopies(page)).toEqual([]);
  expect(
    await page.evaluate(() => window.dispatchEvent(new Event('beforeunload', { cancelable: true })))
  ).toBe(true);
  expect(await countLabelmapVoxels(page, original.segmentationId)).toBe(originalVoxels);
});

test('an editor can finish and discard its own copy after the stored SEG leaves the catalog', async ({
  page,
  DOMOverlayPageObject,
  rightPanelPageObject,
  viewportPageObject,
}) => {
  const [original] = (await getPaneFindings(page, 'default')).segmentations;
  await DOMOverlayPageObject.viewport.findingsBadge('default').load.click();
  const status = rightPanelPageObject.segmentationPanelStatus;
  await expect(status.workingCopyState).toHaveText('No changes');
  const [copy] = await getWorkingCopies(page);
  const voxels = await countLabelmapVoxels(page, copy.id);
  expect(voxels).toBeGreaterThan(0);

  const released = await page.evaluate(id => {
    const { services } = window as unknown as { services: AppTypes.Services };
    services.displaySetService.deleteDisplaySet(id);
    return !services.segmentationService.getSegmentation(id);
  }, original.segmentationId);
  expect(released).toBe(true);

  await expect
    .poll(async () => {
      const { segmentations, activeSegmentationId, openedDisplaySetUID } = await getPaneFindings(
        page,
        'default'
      );
      return {
        activeSegmentationId,
        openedDisplaySetUID,
        visible: segmentations.filter(item => item.visible).map(item => item.segmentationId),
      };
    })
    .toEqual({ activeSegmentationId: copy.id, openedDisplaySetUID: undefined, visible: [copy.id] });
  const viewport = await viewportPageObject.active;
  await rightPanelPageObject.labelMapSegmentationPanel.tools.brush.click();
  await viewport.normalizedDragAt(STROKE);
  await expect.poll(() => countLabelmapVoxels(page, copy.id)).toBeGreaterThan(voxels);
  await expect(status.workingCopyState).toHaveText('Unsaved changes');
  await rightPanelPageObject.labelMapSegmentationPanel.panel.moreMenu.discardCopy();
  await page.getByTestId('discard-changes').click();
  await expect.poll(() => getWorkingCopies(page)).toEqual([]);
  expect((await getPaneFindings(page, 'default')).segmentations).toEqual([]);
});

test('Load keeps the view and edits one working copy, also of the revision that it is saved as', async ({
  rightPanelPageObject,
  page,
  DOMOverlayPageObject,
  viewportPageObject,
}) => {
  const badge = DOMOverlayPageObject.viewport.findingsBadge('default');
  const [original] = (await getPaneFindings(page, 'default')).segmentations;
  const originalVoxels = await countLabelmapVoxels(page, original.segmentationId);

  // A user zooms in on the findings before deciding to edit them.
  await setPaneZoom(page, 'default', 4);
  await waitForViewportsRendered(page);
  const viewBeforeCopy = await getPaneView(page, 'default');

  await badge.load.click();

  const status = rightPanelPageObject.segmentationPanelStatus;
  await expect(status.workingCopy).toContainText('Loaded from Segmentation');
  await expect(status.workingCopyState).toHaveText('No changes');
  // Loaded findings are ordinary findings: no badge, neither read-only nor editing.
  await expect(badge.locator).toHaveCount(0);
  await expect(DOMOverlayPageObject.viewport.notifications).toHaveCount(0);

  const copies = await getWorkingCopies(page);
  expect(copies).toEqual([
    expect.objectContaining({ kind: 'segmentation', sourceId: original.segmentationId }),
  ]);
  const [copy] = copies;

  await expect
    .poll(async () => {
      const pane = await getPaneFindings(page, 'default');
      return {
        editing: pane.editing,
        activeSegmentationId: pane.activeSegmentationId,
        collections: pane.collections,
      };
    })
    .toEqual({
      editing: true,
      activeSegmentationId: copy.id,
      collections: expect.objectContaining({ [copy.collectionId]: 'edit' }),
    });

  const { segmentations } = await getPaneFindings(page, 'default');
  expect(segmentations).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        segmentationId: copy.id,
        mode: 'edit',
        readOnly: false,
        visible: true,
        wouldDraw: true,
      }),
    ])
  );
  expect(segmentations).toHaveLength(1);

  expect(await checkPaint(page, { viewportId: 'default', segmentationId: copy.id })).toEqual(
    expect.objectContaining({ allowed: true })
  );
  expect(
    (await checkPaint(page, { viewportId: 'default', segmentationId: original.segmentationId }))
      .allowed,
    'The original stays read-only while its copy is edited'
  ).toBe(false);
  expect(await countLabelmapVoxels(page, copy.id)).toBe(originalVoxels);

  await waitForViewportsRendered(page);
  expect(await getPaneView(page, 'default'), 'Load keeps the zoom, pan and slice').toEqual(
    viewBeforeCopy
  );
  expect(await getColoredPixelRatio(page, 'default')).toBeGreaterThan(0);

  // Save from the menu. Only the receipt of the archive is simulated: nothing is sent.
  await page.evaluate(() => {
    const [archive] = (window as any).extensionManager.getActiveDataSource();
    archive.store.dicom = async ({ SOPInstanceUID }) => ({ SOPInstanceUID });
  });
  const { moreMenu } = rightPanelPageObject.labelMapSegmentationPanel.panel;
  await moreMenu.click();
  // The reader removed nothing, so there is nothing to add back.
  await expect(page.getByRole('menuitem', { name: 'Add to Viewport' })).toHaveCount(0);
  await page.getByRole('menuitem', { name: 'Save' }).click();
  await page.getByRole('menuitem', { name: 'DICOM SEG' }).click();
  await page.getByTestId('input-dialog-save-button').click();
  await expect(status.workingCopyState).toHaveText('Saved');
  const savedId = await page.evaluate(
    id =>
      (window as any).services.displaySetService
        .getActiveDisplaySets()
        .find(row => row.Modality === 'SEG' && row.displaySetInstanceUID !== id)
        .displaySetInstanceUID as string,
    original.segmentationId
  );

  // The pane draws a stored version or the copy, never both.
  const drawn = async () => {
    const pane = await getPaneFindings(page, 'default');
    return pane?.segmentations.filter(row => row.wouldDraw).map(row => row.segmentationId);
  };
  await page.locator(`[id="thumbnail-${savedId}"]`).dblclick();
  await expect(badge.load.button).toBeVisible({ timeout: 30_000 });
  await expect.poll(drawn).toEqual([savedId]);
  await badge.load.click();
  await expect(badge.locator).toHaveCount(0);
  await expect.poll(drawn).toEqual([copy.id]);
  expect((await getWorkingCopies(page)).map(({ id }) => id)).toEqual([copy.id]);

  const { dataOverlay } = (await viewportPageObject.getById('default')).overlayMenu;
  await dataOverlay.toggle();
  await dataOverlay.openAddSegmentationDropdown();
  await page.getByRole('option').first().click();
  await expect(badge.locator).toBeVisible();
  await dataOverlay.toggle();
  await expect.poll(async () => (await drawn())?.length).toBe(1);
  expect([original.segmentationId, savedId]).toContain((await drawn())?.[0]);
  await badge.close.click();
  await expect.poll(drawn).toEqual([copy.id]);
  expect((await getPaneFindings(page, 'default')).activeSegmentationId).toBe(copy.id);
});

test('shrinking the grid and bringing back the editor preserves its copy and the original permissions', async ({
  page,
  mainToolbarPageObject,
  DOMOverlayPageObject,
}) => {
  const [original] = (await getPaneFindings(page, 'default')).segmentations;
  const resize = async (columns: number) => {
    await mainToolbarPageObject.layoutSelection.grid(columns, 1).click();
    await expect.poll(() => getPaneIds(page)).toHaveLength(columns);
    await waitForViewportsRendered(page);
  };
  await resize(2);
  const [left, right] = await getPaneIds(page);
  await page.evaluate(
    async ({ right, id }) => {
      const grid = (window as any).services.viewportGridService;
      grid.setActiveViewportId(right);
      await grid.open(right, id);
    },
    { right, id: original.collectionId }
  );
  const badge = DOMOverlayPageObject.viewport.findingsBadge(right);
  await expect(badge.load.button).toBeVisible();
  await badge.load.click();
  await expect.poll(() => getWorkingCopies(page)).toHaveLength(1);
  const [copy] = await getWorkingCopies(page);
  const expectEditor = async () => {
    await expect
      .poll(() => getPaneFindings(page, right))
      .toMatchObject({
        editing: true,
        activeSegmentationId: copy.id,
        collections: { [copy.collectionId]: 'edit' },
        segmentations: [
          expect.objectContaining({
            segmentationId: copy.id,
            mode: 'edit',
            readOnly: false,
            visible: true,
            wouldDraw: true,
          }),
        ],
      });
  };
  await expectEditor();
  await waitForViewportsRendered(page);
  const leftScope = await getPaneFindings(page, left);
  const originalVoxels = await countLabelmapVoxels(page, original.segmentationId);
  await resize(1);
  expect(await getPaneIds(page)).toEqual([left]);
  await resize(2);
  expect(await getPaneIds(page)).toEqual([left, right]);
  await expectEditor();
  expect((await getPaneFindings(page, left)).collections).toEqual(leftScope.collections);
  expect(await getWorkingCopies(page)).toEqual([copy]);
  expect(await countLabelmapVoxels(page, original.segmentationId)).toBe(originalVoxels);
});

test('protocol stages preserve a read-only SEG pane beside an editable copy', async ({
  page,
  DOMOverlayPageObject,
}) => {
  const [original] = (await getPaneFindings(page, 'default')).segmentations;
  await page.evaluate(() => {
    (window as any).services.hangingProtocolService.setProtocol('@ohif/mnGrid', { stageId: '2x2' });
  });
  await expect.poll(() => getPaneIds(page)).toHaveLength(4);
  const [editor, review] = await getPaneIds(page);
  await page.evaluate(
    async ({ editor, review, id }) => {
      const grid = (window as any).services.viewportGridService;
      for (const viewportId of [review, editor]) {
        grid.setActiveViewportId(viewportId);
        await grid.open(viewportId, id);
      }
    },
    { editor, review, id: original.collectionId }
  );
  const badge = DOMOverlayPageObject.viewport.findingsBadge(editor);
  await expect(badge.load.button).toBeVisible();
  await badge.load.click();
  await expect.poll(() => getWorkingCopies(page)).toHaveLength(1);
  const [copy] = await getWorkingCopies(page);
  async function expectSeparatePanes() {
    const [left, right] = await getPaneIds(page);
    await expect
      .poll(() => getPaneFindings(page, left))
      .toMatchObject({
        editing: true,
        activeSegmentationId: copy.id,
        collections: { [copy.collectionId]: 'edit' },
        segmentations: [
          expect.objectContaining({
            segmentationId: copy.id,
            mode: 'edit',
            visible: true,
            wouldDraw: true,
          }),
        ],
      });
    await expect
      .poll(() => getPaneFindings(page, right), { timeout: 10000 })
      .toMatchObject({
        editing: false,
        collections: { [original.collectionId]: 'view' },
        segmentations: [
          expect.objectContaining({
            segmentationId: original.segmentationId,
            mode: 'view',
            readOnly: true,
            visible: true,
            wouldDraw: true,
          }),
        ],
      });
    for (const segmentationId of [original.segmentationId, copy.id]) {
      expect((await checkPaint(page, { viewportId: right, segmentationId })).allowed).toBe(false);
    }
  }
  await expectSeparatePanes();
  for (const direction of [1, -1]) {
    await page.evaluate(
      delta => (window as any).services.hangingProtocolService.changeStage(delta),
      direction
    );
    await expect.poll(() => getPaneIds(page)).toHaveLength(direction === 1 ? 3 : 4);
    await expectSeparatePanes();
  }
});

test('editing in MPR moves one review to the copy and keeps another review on the original', async ({
  page,
  DOMOverlayPageObject,
}) => {
  const [original] = (await getPaneFindings(page, 'default')).segmentations;
  await page.evaluate(() => {
    (window as any).services.hangingProtocolService.setProtocol('@ohif/mnGrid', { stageId: '2x2' });
  });
  await expect.poll(() => getPaneIds(page)).toHaveLength(4);
  const [editor, review] = await getPaneIds(page);
  await page.evaluate(
    async ({ editor, review, id }) => {
      const { viewportGridService: grid, hangingProtocolService: hp } = (window as any).services;
      for (const viewportId of [review, editor]) {
        grid.setActiveViewportId(viewportId);
        await grid.open(viewportId, id);
      }
      hp.toggleProtocol('mpr');
    },
    { editor, review, id: original.collectionId }
  );

  const planes = ['mpr-axial', 'mpr-sagittal', 'mpr-coronal'];
  await expect.poll(() => getPaneIds(page)).toEqual(planes);
  await waitForViewportsRendered(page);
  for (const id of planes) {
    await expect
      .poll(() => getPaneFindings(page, id))
      .toMatchObject({
        editing: false,
        collections: { [original.collectionId]: 'view' },
        segmentations: [
          expect.objectContaining({
            segmentationId: original.segmentationId,
            mode: 'view',
            readOnly: true,
          }),
        ],
      });
  }
  await DOMOverlayPageObject.viewport.findingsBadge(planes[0]).load.click();
  await expect.poll(() => getWorkingCopies(page)).toHaveLength(1);
  const [copy] = await getWorkingCopies(page);
  const expectCopy = async (viewportId: string) => {
    await expect
      .poll(() => getPaneFindings(page, viewportId))
      .toMatchObject({
        editing: true,
        activeSegmentationId: copy.id,
        collections: { [copy.collectionId]: 'edit' },
        segmentations: [
          expect.objectContaining({
            segmentationId: copy.id,
            mode: 'edit',
            visible: true,
            wouldDraw: true,
          }),
        ],
      });
    expect(
      (await checkPaint(page, { viewportId, segmentationId: original.segmentationId })).allowed
    ).toBe(false);
  };
  for (const id of planes) {
    await expectCopy(id);
  }
  await page.evaluate(() => (window as any).services.hangingProtocolService.toggleProtocol('mpr'));
  await expect.poll(() => getPaneIds(page)).toHaveLength(4);
  const [originalEditor, independentReview] = await getPaneIds(page);
  await expectCopy(originalEditor);
  await expect
    .poll(() => getPaneFindings(page, independentReview))
    .toMatchObject({
      editing: false,
      collections: { [original.collectionId]: 'view' },
      segmentations: [
        expect.objectContaining({
          segmentationId: original.segmentationId,
          mode: 'view',
          readOnly: true,
          wouldDraw: true,
        }),
      ],
    });
  expect(
    (await checkPaint(page, { viewportId: independentReview, segmentationId: copy.id })).allowed
  ).toBe(false);
});
