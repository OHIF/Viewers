import viewportOverlayCustomization from './viewportOverlayCustomization';

// SP-FIX-3: the overlay shows the series description that a split rule sets on the display set.
describe('viewportOverlay.topLeft SeriesDescription', () => {
  const item = viewportOverlayCustomization['viewportOverlay.topLeft'].find(
    overlay => overlay.id === 'SeriesDescription'
  );
  const referenceInstance = { SeriesDescription: 'DWI' };

  it('shows the description of the display set, and falls back to the instance', () => {
    const split = { displaySet: { SeriesDescription: 'DWI b=800' }, referenceInstance };
    expect(item.contentF(split)).toBe('DWI b=800');
    expect(item.contentF({ displaySet: {}, referenceInstance })).toBe('DWI');
    expect(item.contentF({ displaySet: {}, referenceInstance: {} })).toBeFalsy();
  });
});
