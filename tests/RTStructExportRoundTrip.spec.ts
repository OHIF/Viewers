import fs from 'node:fs';
// dcmjs is not a root dependency: it resolves to the hoisted copy that the
// workspace packages pin.
import dcmjs from 'dcmjs';
import type { Page } from '@playwright/test';

import { expect, test, visitStudy, waitForViewportsRendered } from './utils';
import { confirmStoreLocally, getStoredSegmentationIds, getPaneFindings } from './utils/findings';

/**
 * Saving an RTSTRUCT, including edits, as DICOM RTSS writes what the
 * stored structure set says: every ROI under its own number with its name,
 * generation algorithm and observations (interpreted type, label, codes),
 * every contour nobody changed with its own image reference, and the image
 * of the frame of reference. A contour the user draws names the image it is
 * drawn on, and a new structure takes a number of its own.
 *
 * The study's RTSTRUCT has 32 ROIs, one without contours, numbered 1 to 37
 * with gaps, and 2265 contours, each on one CT image.
 */
const CT_STUDY_UID = '1.3.6.1.4.1.5962.99.1.2968617883.1314880426.1493322302363.3.0';

type Item = Record<string, any>;

const asArray = (value: unknown): Item[] =>
  value == null ? [] : ((Array.isArray(value) ? value : [value]) as Item[]);
const numberOf = (value: unknown) => Number(Array.isArray(value) ? value[0] : value);
const textOf = (value: unknown): string => {
  const first = Array.isArray(value) ? value[0] : value;
  return String((first && typeof first === 'object' ? first.Alphabetic : first) ?? '');
};

/** What a reader of an RTSTRUCT sees of its ROIs, observations and contours. */
function describe(dataset: Item) {
  return {
    rois: asArray(dataset.StructureSetROISequence).map(roi => ({
      number: numberOf(roi.ROINumber),
      name: roi.ROIName,
      algorithm: roi.ROIGenerationAlgorithm ?? '',
      frameOfReference: roi.ReferencedFrameOfReferenceUID,
    })),
    observations: asArray(dataset.RTROIObservationsSequence).map(observation => ({
      number: numberOf(observation.ObservationNumber),
      roi: numberOf(observation.ReferencedROINumber),
      type: observation.RTROIInterpretedType ?? '',
      label: observation.ROIObservationLabel ?? '',
      interpreter: textOf(observation.ROIInterpreter),
      codes: asArray(observation.RTROIIdentificationCodeSequence).map(code => [
        code.CodeValue,
        code.CodingSchemeDesignator,
        code.CodeMeaning,
      ]),
    })),
    contours: Object.fromEntries(
      asArray(dataset.ROIContourSequence).map(roi => [
        numberOf(roi.ReferencedROINumber),
        {
          color: asArray(roi.ROIDisplayColor).map(Number),
          contours: asArray(roi.ContourSequence).map(contour => ({
            type: contour.ContourGeometricType,
            points: numberOf(contour.NumberOfContourPoints),
            images: asArray(contour.ContourImageSequence).map(
              image => image.ReferencedSOPInstanceUID
            ),
          })),
        },
      ])
    ) as Record<
      number,
      { color: number[]; contours: { type: string; points: number; images: string[] }[] }
    >,
    frameOfReferenceImages: asArray(dataset.ReferencedFrameOfReferenceSequence).flatMap(frame =>
      asArray(frame.RTReferencedStudySequence).flatMap(study =>
        asArray(study.RTReferencedSeriesSequence).flatMap(series =>
          asArray(series.ContourImageSequence).map(image => image.ReferencedSOPInstanceUID)
        )
      )
    ),
  };
}

/** The stored RTSTRUCT, from the metadata the viewer loaded it with. */
async function getStoredStructureSet(page: Page): Promise<Item> {
  return page.evaluate(() => {
    const rt = (window as any).services.displaySetService
      .getActiveDisplaySets()
      .find(displaySet => displaySet.Modality === 'RTSTRUCT');
    // ContourData is not compared, and may be served as bulk data.
    return JSON.parse(
      JSON.stringify(rt.instance, (key, value) => (key === 'ContourData' ? undefined : value))
    );
  });
}

/** The SOP instance of the image the pane shows. */
async function getShownImage(page: Page, viewportId = 'default'): Promise<string> {
  return page.evaluate(id => {
    const { getEnabledElementByViewportId, metaData } = (window as any).cornerstone;
    const imageId = getEnabledElementByViewportId(id).viewport.getCurrentImageId();
    return metaData.get('sopCommonModule', imageId).sopInstanceUID;
  }, viewportId);
}

/** Saves the contour panel's segmentation as DICOM RTSS with Download, and reads the file. */
async function saveAsRTSSAndRead(page: Page, rightPanelPageObject): Promise<Item> {
  const { panel } = rightPanelPageObject.contourSegmentationPanel;
  await panel.moreMenu.click();
  await page.getByRole('menuitem', { name: 'Save' }).click();
  await page.getByRole('menuitem', { name: 'DICOM RTSS' }).click();

  const downloadPromise = page.waitForEvent('download', { timeout: 60_000 });
  await page.getByTestId('report-download-button').click();
  const downloadPath = await (await downloadPromise).path();
  if (!downloadPath) {
    throw new Error('The save produced no downloaded file');
  }
  const bytes = fs.readFileSync(downloadPath);
  const { dict } = dcmjs.data.DicomMessage.readFile(
    bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
  );
  return dcmjs.data.DicomMetaDictionary.naturalizeDataset(dict);
}

const square = (x: number, y: number, size: number) => [
  { x, y },
  { x: x + size, y },
  { x: x + size, y: y + size },
  { x, y: y + size },
  { x, y },
];

test.describe('an RTSTRUCT saved again as DICOM RTSS', () => {
  test.beforeEach(async ({ page, leftPanelPageObject, DOMOverlayPageObject }) => {
    await visitStudy(page, CT_STUDY_UID, 'segmentation', 2000);
    await leftPanelPageObject.loadSeriesByModality('RTSTRUCT');
    await expect(DOMOverlayPageObject.viewport.openedBadge('default').locator).toContainText(
      'RTSTRUCT · Read only',
      { timeout: 30_000 }
    );
    await waitForViewportsRendered(page);
  });

  test('an edit keeps the stored ROIs and contours, and adds what the user drew', async ({
    page,
    rightPanelPageObject,
    viewportPageObject,
  }) => {
    const stored = describe(await getStoredStructureSet(page));
    expect(stored.rois).toHaveLength(32);
    const contourCount = Object.values(stored.contours).reduce(
      (sum, roi) => sum + roi.contours.length,
      0
    );
    expect(contourCount).toBe(2265);

    const status = rightPanelPageObject.segmentationPanelStatus;
    const originals = await getStoredSegmentationIds(page);
    expect(originals).toHaveLength(1);
    await status.load.click();
    await expect(status.readOnly).toHaveCount(0);
    await expect(status.saveState).toHaveCount(0);
    expect(await getStoredSegmentationIds(page)).toEqual(originals);
    await waitForViewportsRendered(page);

    const contourPanel = rightPanelPageObject.contourSegmentationPanel;
    const viewport = await viewportPageObject.active;

    // A contour in a stored structure, BODY (ROI 1). Selecting it shows its center.
    await contourPanel.panel.segmentByText('BODY').click();
    await waitForViewportsRendered(page);
    const bodyDrawnOn = await getShownImage(page);
    await contourPanel.tools.freehandContour.click();
    await viewport.normalizedPathDragAt({ path: square(0.15, 0.15, 0.1) });
    await expect(status.saveState).toHaveText('Unsaved changes');

    // A new structure with a contour of its own.
    await contourPanel.addSegmentButton.click();
    await expect(contourPanel.panel.rows).toHaveCount(33);
    await waitForViewportsRendered(page);
    const newDrawnOn = await getShownImage(page);
    await contourPanel.tools.freehandContour.click();
    await viewport.normalizedPathDragAt({ path: square(0.75, 0.15, 0.1) });
    await waitForViewportsRendered(page);
    expect(await getShownImage(page), 'Drawing does not change the shown image').toBe(newDrawnOn);

    const saved = describe(await saveAsRTSSAndRead(page, rightPanelPageObject));
    await expect(status.saveState).toHaveText('Unsaved changes');

    // Every stored ROI, in order and under its own number, then the new one.
    expect(saved.rois.slice(0, 32)).toEqual(stored.rois);
    expect(saved.rois).toHaveLength(33);
    const added = saved.rois[32];
    expect(added.number).toBe(38);
    expect(added.algorithm).toBe('MANUAL');

    // The observations as stored; the new structure gets a new observation number.
    expect(saved.observations.slice(0, 32)).toEqual(stored.observations);
    expect(saved.observations[32]).toMatchObject({ roi: 38 });
    expect(stored.observations.map(observation => observation.number)).not.toContain(
      saved.observations[32].number
    );

    // Every stored contour with its own image; the drawn ones on the shown image.
    for (const roi of stored.rois) {
      const before = stored.contours[roi.number];
      const after = saved.contours[roi.number];
      expect(after.color, `color of ROI ${roi.number}`).toEqual(before.color);
      expect(
        after.contours.slice(0, before.contours.length),
        `contours of ROI ${roi.number}`
      ).toEqual(before.contours);
      expect(after.contours.length, `contour count of ROI ${roi.number}`).toBe(
        before.contours.length + (roi.name === 'BODY' ? 1 : 0)
      );
    }
    const body = saved.contours[stored.rois.find(roi => roi.name === 'BODY').number].contours;
    expect(body[body.length - 1]).toMatchObject({ type: 'CLOSED_PLANAR', images: [bodyDrawnOn] });
    expect(saved.contours[38].contours).toEqual([
      expect.objectContaining({ type: 'CLOSED_PLANAR', images: [newDrawnOn] }),
    ]);

    // The frame of reference names the stored images, the drawn-on ones among them.
    expect([...saved.frameOfReferenceImages].sort()).toEqual(
      [...stored.frameOfReferenceImages].sort()
    );
    expect(saved.frameOfReferenceImages).toEqual(expect.arrayContaining([bodyDrawnOn, newDrawnOn]));

    const savedRow = await confirmStoreLocally(page, originals[0]);
    await contourPanel.panel.moreMenu.click();
    await page.getByRole('menuitem', { name: 'Save' }).click();
    await page.getByRole('menuitem', { name: 'DICOM RTSS' }).click();
    await page.getByTestId('input-dialog-save-button').click();
    await expect(status.saveState).toHaveText('Saved', { timeout: 30000 });
    const savedId = await savedRow('RTSTRUCT');
    await page.locator(`[id="thumbnail-${savedId}"]`).dblclick();
    await waitForViewportsRendered(page);
    expect(await getStoredSegmentationIds(page)).toEqual(originals);
    const shown = await getPaneFindings(page, 'default');
    expect(shown.openedDisplaySetUID).toBeUndefined();
    expect(shown.activeSegmentationId).toBe(originals[0]);
    expect(shown.segmentations).toEqual([
      expect.objectContaining({
        segmentationId: originals[0],
        mode: 'edit',
        readOnly: false,
        wouldDraw: true,
      }),
    ]);
    await expect(contourPanel.panel.rows).toHaveCount(33);
    await expect(status.saveState).toHaveText('Saved');
  });

  test('the stored RTSTRUCT saves again as stored', async ({ page, rightPanelPageObject }) => {
    const stored = describe(await getStoredStructureSet(page));
    const saved = describe(await saveAsRTSSAndRead(page, rightPanelPageObject));

    expect(saved).toEqual(stored);
  });
});
