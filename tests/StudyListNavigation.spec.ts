import dcmjs from 'dcmjs';
import { expect, getViewportCanvasStats, test, waitForViewportsRendered } from './utils';

// The two local CTs each have one frame. A stripe on one side makes rotation visible.
function study(uid: string, patient: string) {
  return dcmjs.data.DicomMetaDictionary.denaturalizeDataset({
    PatientName: [{ Alphabetic: patient }],
    PatientID: patient,
    StudyDescription: `Study ${patient}`,
    StudyDate: '20210601',
    StudyInstanceUID: uid,
    SeriesInstanceUID: uid + '.1',
    SOPInstanceUID: uid + '.1.1',
    FrameOfReferenceUID: uid + '.2',
    SOPClassUID: '1.2.840.10008.5.1.4.1.1.2',
    ModalitiesInStudy: 'CT',
    Modality: 'CT',
    SeriesNumber: 1,
    InstanceNumber: 1,
    NumberOfStudyRelatedSeries: 1,
    NumberOfStudyRelatedInstances: 1,
    NumberOfSeriesRelatedInstances: 1,
    Rows: 32,
    Columns: 32,
    ImagePositionPatient: [0, 0, 0],
    ImageOrientationPatient: [1, 0, 0, 0, 1, 0],
    PixelSpacing: [1, 1],
    SliceThickness: 1,
    SamplesPerPixel: 1,
    BitsAllocated: 16,
    BitsStored: 16,
    HighBit: 15,
    PixelRepresentation: 0,
    PhotometricInterpretation: 'MONOCHROME2',
    RescaleSlope: 1,
    RescaleIntercept: 0,
    WindowWidth: 512,
    WindowCenter: 256,
  });
}

test('the worklist keeps filters and the next mode has one study and one rotation per keypress', async ({
  page,
}) => {
  const first = '2.25.997000';
  const second = '2.25.997001';
  const studies = [study(first, 'Archer'), study(second, 'Baker')];

  await page.route('**/viewer-testdata/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/thumbnail')) {
      return route.fulfill({ status: 204 });
    }
    const uid = path.split('/studies/')[1]?.split('/')[0];
    if (!uid) {
      return route.fulfill({ contentType: 'application/dicom+json', json: studies });
    }
    if (uid !== first && uid !== second) {
      return route.fulfill({ status: 404 });
    }
    const index = uid === second ? 1 : 0;
    if (path.includes('/frames/')) {
      const pixels = new Uint16Array(32 * 32).map((_, n) => (n % 32 < 8 ? 448 : 64 + 96 * index));
      return route.fulfill({
        contentType: 'multipart/related; type="application/octet-stream"; boundary=frame',
        body: Buffer.concat([
          Buffer.from('--frame\r\nContent-Type: application/octet-stream\r\n\r\n'),
          Buffer.from(pixels.buffer),
          Buffer.from('\r\n--frame--\r\n'),
        ]),
      });
    }
    return route.fulfill({
      contentType: 'application/dicom+json',
      json: [studies[index]],
    });
  });

  await page.goto('/');
  const archer = page.getByRole('cell', { name: 'Study Archer' });
  const baker = page.getByRole('row', { name: /Study Baker/ });
  const patient = page.getByRole('row', { name: 'Reset filters' }).getByRole('textbox').first();
  await expect(baker).toBeVisible();
  await patient.fill('Archer');
  await expect(baker).toHaveCount(0);
  await archer.dblclick();
  await page.waitForURL(url => url.searchParams.get('StudyInstanceUIDs') === first);
  await waitForViewportsRendered(page, { settle: false });
  const firstImage = await getViewportCanvasStats({ page });
  expect(firstImage.nonBlackRatio).toBeGreaterThan(0);

  await page.getByTestId('return-to-work-list').click();
  await expect(patient).toHaveValue('Archer');
  await expect(archer).toBeVisible();
  await expect(baker).toHaveCount(0);
  await page.getByRole('button', { name: 'Reset filters' }).click();
  await baker.getByRole('button', { name: 'Action Menu' }).click();
  await page.getByRole('menuitem', { name: 'Segmentation', exact: true }).click();
  await page.waitForURL(
    url =>
      url.pathname.startsWith('/segmentation') &&
      url.searchParams.get('StudyInstanceUIDs') === second
  );
  await waitForViewportsRendered(page, { settle: false });

  const view = () =>
    page.evaluate(() => {
      const { services } = window as unknown as { services: AppTypes.ServicesManager['services'] };
      const id = services.viewportGridService.getActiveViewportId();
      const viewport = services.cornerstoneViewportService.getCornerstoneViewport(id);
      return {
        studies: services.displaySetService.getActiveDisplaySets().map(ds => ds.StudyInstanceUID),
        rotation: viewport.getViewFraming()?.rotation,
      };
    });
  expect(await view()).toEqual({ studies: [second], rotation: 0 });
  const secondImage = await getViewportCanvasStats({ page });
  expect(secondImage.nonBlackRatio).toBeGreaterThan(0);
  expect(secondImage.digest).not.toBe(firstImage.digest);
  await page.keyboard.press('r');
  await expect.poll(view).toEqual({ studies: [second], rotation: 90 });
  await expect
    .poll(async () => (await getViewportCanvasStats({ page })).digest)
    .not.toBe(secondImage.digest);
  await page.goBack();
  await expect(baker).toBeVisible();
});
