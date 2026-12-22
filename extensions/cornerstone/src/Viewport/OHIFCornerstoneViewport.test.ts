/**
 * The viewport is memoized. Its comparator decides when new props re-render it, which is when
 * setViewportData stores the new viewport options that the overlays read.
 */

jest.mock('@ohif/ui-next', () => ({ useViewportDialog: () => [{}, {}] }));
jest.mock('./Overlays/CornerstoneOverlays', () => () => null);
jest.mock('../components/CinePlayer', () => () => null);
jest.mock('../components/OHIFViewportActionCorners', () => () => null);

import OHIFCornerstoneViewport from './OHIFCornerstoneViewport';

const { compare } = OHIFCornerstoneViewport as unknown as {
  compare: (prevProps: unknown, nextProps: unknown) => boolean;
};

const makeProps = (customViewportProps?: Record<string, unknown>) => ({
  displaySets: [{ displaySetInstanceUID: 'displaySet1', images: [{ imageId: 'image1' }] }],
  viewportOptions: {
    orientation: 'axial',
    toolGroupId: 'default',
    viewportType: 'stack',
    customViewportProps,
  },
});

describe('OHIFCornerstoneViewport props comparison', () => {
  it('skips the re-render when nothing changed', () => {
    expect(compare(makeProps({ hideScrollbar: true }), makeProps({ hideScrollbar: true }))).toBe(
      true
    );
  });

  it('re-renders when a protocol change only toggles hideScrollbar', () => {
    expect(compare(makeProps(), makeProps({ hideScrollbar: true }))).toBe(false);
    expect(compare(makeProps({ hideScrollbar: true }), makeProps({ hideScrollbar: false }))).toBe(
      false
    );
  });
});
