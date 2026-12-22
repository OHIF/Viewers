/**
 * The scrollbar can be hidden on every viewport (the viewportScrollbar.hidden customization) or on
 * one viewport (customViewportProps.hideScrollbar in its hanging protocol viewport options). It is
 * still rendered when hidden, because it keeps the slice data the other overlays read up to date,
 * so the overlay passes the decision down instead of leaving it out.
 */

import { createElement } from 'react';
import { render } from '@testing-library/react';

const mockHiddenCustomization = { current: undefined };
const mockScrollbarProps = [];

jest.mock('@ohif/core', () => ({
  useCustomization: (id: string) =>
    id === 'viewportScrollbar.hidden' ? mockHiddenCustomization.current : undefined,
}));
jest.mock('./ViewportSliceProgressScrollbar/ViewportSliceProgressScrollbar', () => props => {
  mockScrollbarProps.push({ variant: 'progress', hideScrollbar: props.hideScrollbar });
  return null;
});
jest.mock('./ViewportImageScrollbar', () => props => {
  mockScrollbarProps.push({ variant: 'legacy', hideScrollbar: props.hideScrollbar });
  return null;
});
jest.mock('./CustomizableViewportOverlay', () => () => null);
jest.mock('./ViewportOrientationMarkers', () => () => null);
jest.mock('./ViewportImageSliceLoadingIndicator', () => () => null);

import CornerstoneOverlays from './CornerstoneOverlays';

const renderOverlays = ({
  variant = 'progress',
  customViewportProps = undefined,
}: {
  variant?: string;
  customViewportProps?: Record<string, unknown>;
} = {}) => {
  const servicesManager = {
    services: {
      cornerstoneViewportService: {
        EVENTS: { VIEWPORT_DATA_CHANGED: 'VIEWPORT_DATA_CHANGED' },
        subscribe: () => ({ unsubscribe: () => undefined }),
        getViewportInfo: () => ({ getViewportOptions: () => ({ customViewportProps }) }),
      },
      customizationService: {
        getCustomization: (id: string) =>
          id === 'viewportScrollbar.variant' ? variant : undefined,
      },
    },
  };

  render(
    createElement(CornerstoneOverlays, {
      viewportId: 'viewport-1',
      element: document.createElement('div'),
      scrollbarHeight: '100px',
      servicesManager: servicesManager as unknown as AppTypes.ServicesManager,
    })
  );

  return mockScrollbarProps[mockScrollbarProps.length - 1];
};

describe('CornerstoneOverlays scrollbar visibility', () => {
  beforeEach(() => {
    mockHiddenCustomization.current = undefined;
    mockScrollbarProps.length = 0;
  });

  it('shows the scrollbar by default', () => {
    expect(renderOverlays()).toEqual({ variant: 'progress', hideScrollbar: false });
  });

  it('hides the scrollbar on every viewport with viewportScrollbar.hidden', () => {
    mockHiddenCustomization.current = true;

    expect(renderOverlays()).toEqual({ variant: 'progress', hideScrollbar: true });
    expect(renderOverlays({ variant: 'legacy' })).toEqual({
      variant: 'legacy',
      hideScrollbar: true,
    });
  });

  it('hides the scrollbar on a viewport whose hanging protocol sets hideScrollbar', () => {
    expect(renderOverlays({ customViewportProps: { hideScrollbar: true } })).toEqual({
      variant: 'progress',
      hideScrollbar: true,
    });
  });
});
