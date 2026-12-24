import { expect, test, visitStudy } from './utils';

// The PT slice nearest to each CT slice. The CT has 512 slices of 1.37 mm and the PT 192 slices
// of 2.60 mm, so the PT moves on at roughly every second CT slice.
const orientations = [
  {
    ctViewportId: 'ctSAGITTAL',
    ptViewportId: 'ptSAGITTAL',
    fusionId: 'fusionSAGITTAL',
    axis: 0,
    slices: [
      { ct: '257/512', pt: '97/192' },
      { ct: '256/512', pt: '96/192' },
      { ct: '255/512', pt: '95/192' },
      { ct: '254/512', pt: '95/192' },
      { ct: '253/512', pt: '94/192' },
      { ct: '252/512', pt: '94/192' },
      { ct: '251/512', pt: '93/192' },
    ],
  },
  {
    ctViewportId: 'ctCORONAL',
    ptViewportId: 'ptCORONAL',
    fusionId: 'fusionCoronal',
    axis: 1,
    slices: [
      { ct: '257/512', pt: '97/192' },
      // Halfway between PT 96 and 97 within Cornerstone's tolerance. A tie goes to the next slice.
      { ct: '256/512', pt: '97/192' },
      { ct: '255/512', pt: '96/192' },
      { ct: '254/512', pt: '95/192' },
      { ct: '253/512', pt: '95/192' },
      { ct: '252/512', pt: '94/192' },
      { ct: '251/512', pt: '94/192' },
      { ct: '250/512', pt: '93/192' },
    ],
  },
];

test('PT should show slice closest to CT', async ({ page, viewportPageObject }) => {
  const studyInstanceUID = '1.2.840.113619.2.290.3.3767434740.226.1600859119.501';
  const mode = 'tmtv';
  await visitStudy(page, studyInstanceUID, mode, 2000);

  for (const { ctViewportId, ptViewportId, fusionId, axis, slices } of orientations) {
    const ctViewport = await viewportPageObject.getById(ctViewportId);
    const ptViewport = await viewportPageObject.getById(ptViewportId);
    const ctSlice = ctViewport.overlayText.bottomRight.instanceNumber;
    const ptSlice = ptViewport.overlayText.bottomRight.instanceNumber;

    // The first pair is the slice each view opens on
    for (const [step, { ct, pt }] of slices.entries()) {
      if (step > 0) {
        await ctViewport.sliceNavigation.scrollBy(-1);
      }
      await expect(ctSlice).toHaveText(ct);
      await expect(ptSlice).toHaveText(pt);
      // Confirm the nearest slice in patient coordinates as well as the
      // indices. The PET and CT volumes have different fields of view.
      const [ctPoint, ptPoint, fusionPoint] = await page.evaluate(
        ({ ids, axis }) =>
          ids.map(id => {
            const viewport = (
              window as any
            ).services.cornerstoneViewportService.getCornerstoneViewport(id);
            return viewport.getViewReference().cameraFocalPoint[axis];
          }),
        { ids: [ctViewportId, ptViewportId, fusionId], axis }
      );
      expect(Math.abs(ptPoint - ctPoint)).toBeLessThanOrEqual(1.31);
      expect(fusionPoint).toBeCloseTo(ctPoint, 3);
    }
  }
});
