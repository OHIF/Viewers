import { expect, test, visitStudy } from './utils';

// The PT slice nearest to each CT slice. The CT has 512 slices of 1.37 mm and the PT 192 slices
// of 2.60 mm, so the PT moves on at roughly every second CT slice.
const orientations = [
  {
    ctViewportId: 'ctSAGITTAL',
    ptViewportId: 'ptSAGITTAL',
    startSliceIndex: 256,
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
    startSliceIndex: 255,
    slices: [
      { ct: '256/512', pt: '96/192' },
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
  await visitStudy(page, studyInstanceUID, mode);

  for (const { ctViewportId, ptViewportId, startSliceIndex, slices } of orientations) {
    const ctViewport = await viewportPageObject.getById(ctViewportId);
    const ptViewport = await viewportPageObject.getById(ptViewportId);
    const ctSlice = ctViewport.overlayText.bottomRight.instanceNumber;
    const ptSlice = ptViewport.overlayText.bottomRight.instanceNumber;

    // The CT opens on either slice next to its center, with the PT on the slice nearest to it
    const openingPairs = slices.slice(0, 2).map(({ ct, pt }) => `${ct} ${pt}`);
    const getSlicePair = async () =>
      `${await ctSlice.textContent()} ${await ptSlice.textContent()}`;
    await expect.poll(getSlicePair).toMatch(new RegExp(`^(${openingPairs.join('|')})$`));

    // Start from a known slice
    await ctViewport.sliceNavigation.toSlice(startSliceIndex);

    for (const [step, { ct, pt }] of slices.entries()) {
      if (step > 0) {
        await ctViewport.sliceNavigation.scrollBy(-1);
      }
      await expect(ctSlice).toHaveText(ct);
      await expect(ptSlice).toHaveText(pt);
    }
  }
});
