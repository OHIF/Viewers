import { expect, test, visitRenderedStudy, waitForViewportsRendered } from './utils';
import {
  checkPaint,
  confirmStoreLocally,
  countLabelmapVoxels,
  getPaneFindings,
  getPaneIds,
  getPaneView,
  getColoredPixelRatio,
  setPaneZoom,
  getStoredSegmentationIds,
} from './utils/findings';

const STUDY_UID = '1.3.6.1.4.1.14519.5.2.1.256467663913010332776401703474716742458';

// A stroke in the air above the patient, where the SEG has no segment.
const STROKE = { start: { x: 0.15, y: 0.15 }, end: { x: 0.25, y: 0.25 } };

test.beforeEach(async ({ page, leftPanelPageObject, DOMOverlayPageObject }) => {
  await visitRenderedStudy(page, STUDY_UID, 'segmentation');
  await leftPanelPageObject.loadSeriesByModality('SEG');
  await expect(DOMOverlayPageObject.viewport.openedBadge('default').load.button).toBeVisible({
    timeout: 30_000,
  });
  await waitForViewportsRendered(page);
});

test('unlocks a SEG in place, protects unsaved strokes and restores the file only after deletion', async ({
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

  // While the pane reviews the SEG, the brush cannot be chosen, and a stroke with one that was
  // active already changes nothing.
  expect(
    await checkPaint(page, { viewportId: 'default', segmentationId: original.segmentationId })
  ).toEqual({ allowed: false, reason: 'editingDisabled' });
  await expect(brush.button).toBeDisabled();
  const primaryTool = await page.evaluate(() => {
    const { commandsManager, services } = window as any;
    commandsManager.runCommand('setToolActive', { toolName: 'CircularBrush' });
    const toolGroup = services.toolGroupService.getToolGroupForViewport('default');
    return toolGroup.getActivePrimaryMouseButtonTool();
  });
  expect(primaryTool).toBe('CircularBrush');
  await viewport.normalizedDragAt(STROKE);
  await waitForViewportsRendered(page);
  expect(await countLabelmapVoxels(page, original.segmentationId)).toBe(originalVoxels);
  expect(await getStoredSegmentationIds(page)).toEqual([original.segmentationId]);
  expect(
    await page.evaluate(() => window.dispatchEvent(new Event('beforeunload', { cancelable: true })))
  ).toBe(true);

  await DOMOverlayPageObject.viewport.openedBadge('default').load.click();

  const status = rightPanelPageObject.segmentationPanelStatus;
  await expect(status.readOnly).toHaveCount(0);
  await expect(status.saveState).toHaveCount(0);
  expect(await getStoredSegmentationIds(page)).toEqual([original.segmentationId]);
  await expect
    .poll(async () => (await getPaneFindings(page, 'default')).activeSegmentationId)
    .toBe(original.segmentationId);
  expect(await countLabelmapVoxels(page, original.segmentationId)).toBe(originalVoxels);

  await brush.click();
  await viewport.normalizedDragAt(STROKE);

  await expect
    .poll(() => countLabelmapVoxels(page, original.segmentationId))
    .toBeGreaterThan(originalVoxels);
  await expect(status.saveState).toHaveText('Unsaved changes');
  expect(
    (await checkPaint(page, { viewportId: 'default', segmentationId: original.segmentationId }))
      .allowed
  ).toBe(true);

  // Reopening must neither re-decode the SEG nor re-lock it.
  const editedVoxels = await countLabelmapVoxels(page, original.segmentationId);
  const badge = DOMOverlayPageObject.viewport.openedBadge('default');
  await leftPanelPageObject.loadSeriesByModality('SEG');
  await expect(badge.locator).toHaveCount(0);
  const visibleIds = async () => {
    const pane = await getPaneFindings(page, 'default');
    return pane?.segmentations.filter(item => item.visible).map(item => item.segmentationId);
  };
  await expect.poll(visibleIds).toEqual([original.segmentationId]);
  await expect(status.saveState).toHaveText('Unsaved changes');
  expect(await getStoredSegmentationIds(page)).toEqual([original.segmentationId]);
  expect(await countLabelmapVoxels(page, original.segmentationId)).toBe(editedVoxels);

  // A refresh uses the browser's native prompt. Dismissing it must preserve
  // the live mode session and the edited voxels.
  const prompt = page.waitForEvent('dialog');
  const refresh = page.evaluate(() => window.location.reload());
  const dialog = await prompt;
  expect(dialog.type()).toBe('beforeunload');
  await dialog.dismiss();
  await refresh;
  await expect(status.saveState).toHaveText('Unsaved changes');
  expect(await countLabelmapVoxels(page, original.segmentationId)).toBe(editedVoxels);

  // The viewer's own navigation must also preserve the edits on cancel.
  await page.getByTestId('return-to-work-list').click();
  await page.getByTestId('keep-editing').click();
  await expect(status.saveState).toHaveText('Unsaved changes');
  expect(await countLabelmapVoxels(page, original.segmentationId)).toBe(editedVoxels);

  // Cancelling must keep the same painted data.
  const menu = rightPanelPageObject.labelMapSegmentationPanel.panel.moreMenu;
  await menu.delete();
  await page.getByTestId('keep-editing').click();
  await expect(status.saveState).toHaveText('Unsaved changes');
  expect(await countLabelmapVoxels(page, original.segmentationId)).toBe(editedVoxels);

  await menu.delete();
  await page.getByTestId('discard-changes').click();
  await expect.poll(() => getStoredSegmentationIds(page)).toEqual([]);
  await expect.poll(visibleIds).toEqual([]);
  await leftPanelPageObject.loadSeriesByModality('SEG');
  await expect(badge.load.button).toBeVisible({ timeout: 30000 });
  await expect(status.readOnly).toBeVisible();
  await expect.poll(visibleIds).toEqual([original.segmentationId]);
  expect(
    await page.evaluate(() => window.dispatchEvent(new Event('beforeunload', { cancelable: true })))
  ).toBe(true);
  expect(await countLabelmapVoxels(page, original.segmentationId)).toBe(originalVoxels);
});

test('an edit survives catalog removal until the user deletes the segmentation', async ({
  page,
  DOMOverlayPageObject,
  rightPanelPageObject,
  viewportPageObject,
}) => {
  const [original] = (await getPaneFindings(page, 'default')).segmentations;
  await DOMOverlayPageObject.viewport.openedBadge('default').load.click();
  const status = rightPanelPageObject.segmentationPanelStatus;
  await expect(status.readOnly).toHaveCount(0);
  const viewport = await viewportPageObject.active;
  const brush = rightPanelPageObject.labelMapSegmentationPanel.tools.brush;
  const voxels = await countLabelmapVoxels(page, original.segmentationId);
  expect(voxels).toBeGreaterThan(0);

  await brush.click();
  await viewport.normalizedDragAt(STROKE);
  await expect
    .poll(() => countLabelmapVoxels(page, original.segmentationId))
    .toBeGreaterThan(voxels);
  const editedVoxels = await countLabelmapVoxels(page, original.segmentationId);
  await page.evaluate(id => {
    const { services } = window as unknown as { services: AppTypes.Services };
    services.displaySetService.deleteDisplaySet(id);
  }, original.segmentationId);
  expect(await countLabelmapVoxels(page, original.segmentationId)).toBe(editedVoxels);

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
    .toEqual({
      activeSegmentationId: original.segmentationId,
      openedDisplaySetUID: undefined,
      visible: [original.segmentationId],
    });
  await viewport.normalizedDragAt({ start: { x: 0.7, y: 0.1 }, end: { x: 0.85, y: 0.1 } });
  await expect
    .poll(() => countLabelmapVoxels(page, original.segmentationId))
    .toBeGreaterThan(editedVoxels);
  await expect(status.saveState).toHaveText('Unsaved changes');
  await rightPanelPageObject.labelMapSegmentationPanel.panel.moreMenu.delete();
  await page.getByTestId('discard-changes').click();
  await expect.poll(() => getStoredSegmentationIds(page)).toEqual([]);
  expect((await getPaneFindings(page, 'default')).segmentations).toEqual([]);
});

test('Load preserves the view, and a saved revision opens the edited segmentation once', async ({
  rightPanelPageObject,
  page,
  DOMOverlayPageObject,
  viewportPageObject,
}) => {
  const badge = DOMOverlayPageObject.viewport.openedBadge('default');
  const [original] = (await getPaneFindings(page, 'default')).segmentations;
  const originalVoxels = await countLabelmapVoxels(page, original.segmentationId);

  // A user zooms in on the findings before deciding to edit them.
  await setPaneZoom(page, 'default', 4);
  await waitForViewportsRendered(page);
  const viewBeforeLoad = await getPaneView(page, 'default');

  await badge.load.click();

  const status = rightPanelPageObject.segmentationPanelStatus;
  await expect(status.readOnly).toHaveCount(0);
  await expect(status.saveState).toHaveCount(0);
  // Loaded findings are ordinary findings: no badge, neither read-only nor editing.
  await expect(badge.locator).toHaveCount(0);
  await expect(DOMOverlayPageObject.viewport.notifications).toHaveCount(0);

  expect(await getStoredSegmentationIds(page)).toEqual([original.segmentationId]);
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
      activeSegmentationId: original.segmentationId,
      collections: expect.objectContaining({ [original.collectionId]: 'edit' }),
    });

  const { segmentations } = await getPaneFindings(page, 'default');
  expect(segmentations).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        segmentationId: original.segmentationId,
        mode: 'edit',
        readOnly: false,
        visible: true,
        wouldDraw: true,
      }),
    ])
  );
  expect(segmentations).toHaveLength(1);

  expect(
    await checkPaint(page, { viewportId: 'default', segmentationId: original.segmentationId })
  ).toEqual(expect.objectContaining({ allowed: true }));
  expect(await countLabelmapVoxels(page, original.segmentationId)).toBe(originalVoxels);

  await waitForViewportsRendered(page);
  expect(await getPaneView(page, 'default'), 'Load keeps the zoom, pan and slice').toEqual(
    viewBeforeLoad
  );
  expect(await getColoredPixelRatio(page, 'default')).toBeGreaterThan(0);

  await rightPanelPageObject.labelMapSegmentationPanel.tools.brush.click();
  await (await viewportPageObject.active).normalizedDragAt(STROKE);
  await expect(status.saveState).toHaveText('Unsaved changes');
  const editedVoxels = await countLabelmapVoxels(page, original.segmentationId);
  expect(editedVoxels).not.toBe(originalVoxels);
  const savedRow = await confirmStoreLocally(page, original.segmentationId);
  const { moreMenu } = rightPanelPageObject.labelMapSegmentationPanel.panel;
  await moreMenu.click();
  // The reader removed nothing, so there is nothing to add back.
  await expect(page.getByRole('menuitem', { name: 'Add to Viewport' })).toHaveCount(0);
  await page.getByRole('menuitem', { name: 'Save' }).click();
  await page.getByRole('menuitem', { name: 'DICOM SEG' }).click();
  await page.getByTestId('input-dialog-save-button').click();
  await expect(status.saveState).toHaveText('Saved');
  const savedId = await savedRow('SEG');

  // The archive issued a new instance. Both rows refer to the same loaded segmentation.
  const drawn = async () => {
    const pane = await getPaneFindings(page, 'default');
    return pane?.segmentations.filter(row => row.wouldDraw).map(row => row.segmentationId);
  };
  await page.locator(`[id="thumbnail-${savedId}"]`).dblclick();
  await waitForViewportsRendered(page);
  await expect(badge.locator).toHaveCount(0);
  await expect.poll(drawn).toEqual([original.segmentationId]);
  expect(await getStoredSegmentationIds(page)).toEqual([original.segmentationId]);
  expect(await countLabelmapVoxels(page, original.segmentationId)).toBe(editedVoxels);
  await expect(status.saveState).toHaveText('Saved');

  // An explicit request from the overlay menu cannot show an additional version.
  await page.evaluate(
    id =>
      (window as any).commandsManager.runCommand('addDisplaySetAsLayer', {
        viewportId: 'default',
        displaySetInstanceUID: id,
      }),
    original.collectionId
  );
  await expect(badge.locator).toHaveCount(0);
  await expect.poll(drawn).toEqual([original.segmentationId]);
  expect((await getPaneFindings(page, 'default')).activeSegmentationId).toBe(
    original.segmentationId
  );
});

test('a segmentation stays selected and paintable across layout changes', async ({
  page,
  mainToolbarPageObject,
  viewportPageObject,
  rightPanelPageObject,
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
  const badge = DOMOverlayPageObject.viewport.openedBadge(right);
  await expect(badge.load.button).toBeVisible();
  await badge.load.click();
  await expect.poll(() => getStoredSegmentationIds(page)).toEqual([original.segmentationId]);
  const expectEditor = async () => {
    await expect
      .poll(() => getPaneFindings(page, right))
      .toMatchObject({
        editing: true,
        activeSegmentationId: original.segmentationId,
        collections: { [original.collectionId]: 'edit' },
        segmentations: [
          expect.objectContaining({
            segmentationId: original.segmentationId,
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
  const tools = rightPanelPageObject.labelMapSegmentationPanel;
  await tools.panel.nthSegment(1).click();
  await waitForViewportsRendered(page);
  const activeIndex = () =>
    page.evaluate(
      id => (window as any).services.segmentationService.getSegmentation(id).activeSegmentIndex,
      original.segmentationId
    );
  expect(await activeIndex()).toBe(2);
  await tools.tools.brush.click();
  await (await viewportPageObject.getById(right)).normalizedDragAt(STROKE);
  await expect
    .poll(() => countLabelmapVoxels(page, original.segmentationId))
    .toBeGreaterThan(originalVoxels);
  const firstEdit = await countLabelmapVoxels(page, original.segmentationId);
  await resize(1);
  expect(await getPaneIds(page)).toEqual([left]);
  await resize(2);
  expect(await getPaneIds(page)).toEqual([left, right]);
  await expectEditor();
  expect((await getPaneFindings(page, left)).collections).toEqual(leftScope.collections);
  expect(await getStoredSegmentationIds(page)).toEqual([original.segmentationId]);
  expect(await countLabelmapVoxels(page, original.segmentationId)).toBe(firstEdit);
  expect(await activeIndex()).toBe(2);
  await page.evaluate(
    id => (window as any).services.viewportGridService.setActiveViewportId(id),
    right
  );
  await (
    await viewportPageObject.getById(right)
  ).normalizedDragAt({ start: { x: 0.75, y: 0.15 }, end: { x: 0.85, y: 0.25 } });
  await expect
    .poll(() => countLabelmapVoxels(page, original.segmentationId))
    .toBeGreaterThan(firstEdit);
  expect(await activeIndex()).toBe(2);
});

test('protocol stages preserve a view-only viewport beside an editor of the same segmentation', async ({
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
      await grid.open(review, grid.get(editor).source);
      grid.update(review, { display: { editing: false } });
      if (!grid.isLocked(review)) {
        throw new Error('Expected the second viewport to be view-only before opening the SEG');
      }
      for (const viewportId of [review, editor]) {
        grid.setActiveViewportId(viewportId);
        await grid.open(viewportId, id);
      }
    },
    { editor, review, id: original.collectionId }
  );
  const badge = DOMOverlayPageObject.viewport.openedBadge(editor);
  await expect(badge.load.button).toBeVisible();
  await badge.load.click();
  await expect.poll(() => getStoredSegmentationIds(page)).toEqual([original.segmentationId]);
  async function expectSeparatePanes() {
    const [left, right] = await getPaneIds(page);
    await expect
      .poll(() => getPaneFindings(page, left))
      .toMatchObject({
        editing: true,
        activeSegmentationId: original.segmentationId,
        collections: { [original.collectionId]: 'edit' },
        segmentations: [
          expect.objectContaining({
            segmentationId: original.segmentationId,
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
            readOnly: false,
            visible: true,
            wouldDraw: true,
          }),
        ],
      });
    expect(
      (await checkPaint(page, { viewportId: right, segmentationId: original.segmentationId }))
        .allowed
    ).toBe(false);
    expect(
      (await checkPaint(page, { viewportId: left, segmentationId: original.segmentationId }))
        .allowed
    ).toBe(true);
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

test('Load in MPR unlocks one record in all compatible views when the grid returns', async ({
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
  await DOMOverlayPageObject.viewport.openedBadge(planes[0]).load.click();
  await expect.poll(() => getStoredSegmentationIds(page)).toEqual([original.segmentationId]);
  const expectLoaded = async (viewportId: string) => {
    await expect
      .poll(() => getPaneFindings(page, viewportId))
      .toMatchObject({
        editing: true,
        activeSegmentationId: original.segmentationId,
        collections: { [original.collectionId]: 'edit' },
        segmentations: [
          expect.objectContaining({
            segmentationId: original.segmentationId,
            mode: 'edit',
            visible: true,
            wouldDraw: true,
          }),
        ],
      });
    expect(
      (await checkPaint(page, { viewportId, segmentationId: original.segmentationId })).allowed
    ).toBe(true);
  };
  for (const id of planes) {
    await expectLoaded(id);
  }
  await page.evaluate(() => (window as any).services.hangingProtocolService.toggleProtocol('mpr'));
  await expect.poll(() => getPaneIds(page)).toHaveLength(4);
  const [originalEditor, sibling] = await getPaneIds(page);
  await expectLoaded(originalEditor);
  await expect
    .poll(() => getPaneFindings(page, sibling))
    .toMatchObject({
      openedDisplaySetUID: undefined,
      collections: { [original.collectionId]: 'edit' },
      segmentations: [
        expect.objectContaining({
          segmentationId: original.segmentationId,
          mode: 'edit',
          readOnly: false,
          wouldDraw: true,
        }),
      ],
    });
  expect(
    (await checkPaint(page, { viewportId: sibling, segmentationId: original.segmentationId }))
      .allowed
  ).toBe(true);
});
