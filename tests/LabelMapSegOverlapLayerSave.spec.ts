import fs from 'node:fs';
// dcmjs is not a root dependency: it resolves to the hoisted copy that the
// workspace packages pin.
import dcmjs from 'dcmjs';
import { decoders } from '@cornerstonejs/dicom-image-loader';
import type { Page } from '@playwright/test';

import { addOHIFConfiguration, expect, test, visitStudy, waitForViewportsRendered } from './utils';

/**
 * A segment in a separate labelmap layer is stored under another label value
 * (usually 1). The DICOM SEG save must still write each segment under its own
 * segment number, label and color.
 */
test.beforeEach(async ({ page }) => {
  const studyInstanceUID = '1.3.6.1.4.1.14519.5.2.1.256467663913010332776401703474716742458';
  const mode = 'segmentation';
  await addOHIFConfiguration(page, { segmentation: { overwriteMode: 'none' } });
  await visitStudy(page, studyInstanceUID, mode, 2000);
});

const asArray = value => (Array.isArray(value) ? value : [value]);

const boundLayerCount = (page: Page) =>
  page.evaluate(() => {
    const [segmentation] = (window as any).cornerstoneTools.segmentation.state.getSegmentations();
    const bindings = segmentation.representationData.Labelmap.segmentBindings;
    return new Set(
      Object.values(bindings).map((binding: { labelmapId: string }) => binding.labelmapId)
    ).size;
  });

/** Saves the segmentation as DICOM SEG with the Download button, and reads the file. */
const saveAndReadSeg = async (page: Page, labelMapPanel) => {
  await labelMapPanel.panel.moreMenu.click();
  await page.getByRole('menuitem', { name: 'Save' }).click();
  await page.getByRole('menuitem', { name: 'DICOM SEG' }).click();

  const downloadPromise = page.waitForEvent('download');
  await page.getByTestId('report-download-button').click();
  const downloadPath = await (await downloadPromise).path();
  if (!downloadPath) {
    throw new Error('The save produced no downloaded file');
  }

  const bytes = fs.readFileSync(downloadPath);
  const arrayBuffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  const { dict, meta } = dcmjs.data.DicomMessage.readFile(arrayBuffer);
  const dataset = dcmjs.data.DicomMetaDictionary.naturalizeDataset(dict);
  const { TransferSyntaxUID } = dcmjs.data.DicomMetaDictionary.naturalizeDataset(meta);
  expect(TransferSyntaxUID).toBe('1.2.840.10008.1.2.5');
  const decoded = await Promise.all(
    asArray(dataset.PixelData).map(async bytes => {
      const frame = await decoders.RLE(
        {
          rows: Number(dataset.Rows),
          columns: Number(dataset.Columns),
          bitsAllocated: Number(dataset.BitsAllocated),
          samplesPerPixel: Number(dataset.SamplesPerPixel),
          pixelRepresentation: Number(dataset.PixelRepresentation),
        } as Parameters<typeof decoders.RLE>[0],
        new Uint8Array(bytes)
      );
      return frame.pixelData;
    })
  );
  return { ...dataset, decoded };
};

test('should save each segment of an overlap layer under its own segment number', async ({
  page,
  rightPanelPageObject,
  viewportPageObject,
}) => {
  const labelMapPanel = rightPanelPageObject.labelMapSegmentationPanel;
  await labelMapPanel.select();
  await labelMapPanel.addSegmentationButton.click();
  await expect(labelMapPanel.panel.rows).toHaveCount(1);

  const viewport = await viewportPageObject.getById('default');
  await labelMapPanel.tools.brush.click();
  await labelMapPanel.tools.brush.setRadius(10);

  // Segment 1: a horizontal stroke.
  await viewport.normalizedDragAt({ start: { x: 0.3, y: 0.5 }, end: { x: 0.7, y: 0.5 } });

  // Segment 2: a vertical stroke across segment 1, in a separate layer.
  await labelMapPanel.addSegmentButton.click();
  await expect(labelMapPanel.panel.rows).toHaveCount(2);
  await viewport.normalizedDragAt({ start: { x: 0.5, y: 0.3 }, end: { x: 0.5, y: 0.7 } });
  // The crossing must create another layer automatically. A locked first
  // segment would instead leave a hole in the second stroke.
  await waitForViewportsRendered(page);
  await expect.poll(() => boundLayerCount(page)).toBeGreaterThan(1);

  // The save needs every source image of the series in the cache.
  await expect
    .poll(
      () =>
        page.evaluate(() => {
          const { cache, getEnabledElementByViewportId } = (window as any).cornerstone;
          const imageIds = getEnabledElementByViewportId('default').viewport.getImageIds();
          return imageIds.every(imageId => cache.getImage(imageId));
        }),
      { timeout: 60_000 }
    )
    .toBe(true);

  const dataset = await saveAndReadSeg(page, labelMapPanel);
  const segments = asArray(dataset.SegmentSequence);
  expect(segments.map(segment => segment.SegmentLabel)).toEqual(['Segment 1', 'Segment 2']);
  expect(segments[0].RecommendedDisplayCIELabValue).not.toEqual(
    segments[1].RecommendedDisplayCIELabValue
  );

  expect(dataset.SegmentationType).toBe('BINARY');
  const framesPerSegment = {};
  for (const frame of asArray(dataset.PerFrameFunctionalGroupsSequence)) {
    // US 1-n: dcmjs 1.0 gives a list, also for one value
    const segmentNumber = Number(
      asArray(asArray(frame.SegmentIdentificationSequence)[0].ReferencedSegmentNumber)[0]
    );
    framesPerSegment[segmentNumber] = (framesPerSegment[segmentNumber] ?? 0) + 1;
  }
  expect(framesPerSegment[1]).toBeGreaterThan(0);
  expect(framesPerSegment[2]).toBeGreaterThan(0);

  // Both strokes cover a common pixel in the downloaded SEG. Two layers
  // alone would not prove that the intersection survived the edit and save.
  const frames = asArray(dataset.PerFrameFunctionalGroupsSequence);
  expect(frames).toHaveLength(2);
  const [horizontal, vertical] = dataset.decoded;
  const selected = (frame: Uint8Array) => Array.from(frame, value => value !== 0);
  expect(selected(horizontal).some((set, index) => set && vertical[index])).toBe(true);

  // An empty primary layer can remain for undo. Only the layer bound to
  // segment 2 should be present in the second export.
  await labelMapPanel.panel.nthSegment(0).actions.delete();
  await expect(labelMapPanel.panel.rows).toHaveCount(1);
  expect(await boundLayerCount(page)).toBe(1);

  const onlySegment2 = await saveAndReadSeg(page, labelMapPanel);
  const onlySegments = asArray(onlySegment2.SegmentSequence);
  // Once the overlap is gone the writer can return to LABELMAP. Its zero
  // pixels have their own background item, separate from the finding.
  expect(onlySegment2.SegmentationType).toBe('LABELMAP');
  expect(Number(onlySegment2.PixelPaddingValue)).toBe(0);
  expect(
    onlySegments.map(segment => [Number(segment.SegmentNumber), segment.SegmentLabel])
  ).toEqual([
    [2, 'Segment 2'],
    [0, 'Background'],
  ]);
  expect(onlySegments[0].RecommendedDisplayCIELabValue).toEqual(
    segments[1].RecommendedDisplayCIELabValue
  );
  expect(Number(onlySegment2.NumberOfFrames)).toBe(1);
  expect(Array.from(onlySegment2.decoded[0])).toEqual(
    Array.from(vertical, value => (value ? 2 : 0))
  );
});
