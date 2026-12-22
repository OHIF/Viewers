const mockView = {
  setDefaultStyle: jest.fn(() => true),
  resetDefaultStyle: jest.fn(() => true),
};
const mockForViewport = jest.fn((_viewport: unknown) => mockView);

jest.mock('@cornerstonejs/tools', () => ({
  context: { forViewport: (viewport: unknown) => mockForViewport(viewport) },
}));

import { applyTrackingStyle, applyTrackingStyles, UNTRACKED_STYLE } from './trackingStyles';

describe('tracking styles', () => {
  beforeEach(() => {
    mockForViewport.mockClear();
    mockView.setDefaultStyle.mockClear();
    mockView.resetDefaultStyle.mockClear();
  });

  it('dashes every measurement of a pane that shows no tracked series', () => {
    const viewport = { render: jest.fn() };

    applyTrackingStyle(viewport as never, false);

    expect(mockForViewport).toHaveBeenCalledWith(viewport);
    expect(mockView.setDefaultStyle).toHaveBeenCalledWith({ toolName: '*' }, UNTRACKED_STYLE);
    expect(mockView.resetDefaultStyle).toHaveBeenCalledWith(
      { toolName: 'ReferenceLines' },
      'lineDash'
    );
    expect(viewport.render).toHaveBeenCalled();
  });

  it('draws a tracked pane solid, its reference lines dashed', () => {
    applyTrackingStyle({} as never, true);

    expect(mockView.resetDefaultStyle).toHaveBeenCalledWith({ toolName: '*' }, 'lineDash');
    expect(mockView.setDefaultStyle).toHaveBeenCalledWith(
      { toolName: 'ReferenceLines' },
      UNTRACKED_STYLE
    );
  });

  it('styles each pane by the series of its source', () => {
    const viewports = { tracked: {}, other: {}, empty: undefined };
    const sources = { tracked: 'ct', other: 'mr' };
    const servicesManager = {
      services: {
        viewportGridService: {
          getState: () => ({ viewports: new Map(Object.keys(viewports).map(id => [id, {}])) }),
          getAssignment: (id: string) => (sources[id] ? { source: sources[id] } : undefined),
        },
        displaySetService: {
          getDisplaySetByUID: (id: string) => ({ SeriesInstanceUID: `${id}-series` }),
        },
        cornerstoneViewportService: { getCornerstoneViewport: (id: string) => viewports[id] },
      },
    };

    applyTrackingStyles(servicesManager as never, ['ct-series']);

    expect(mockForViewport).toHaveBeenCalledTimes(2);
    expect(mockView.resetDefaultStyle).toHaveBeenCalledWith({ toolName: '*' }, 'lineDash');
    expect(mockView.setDefaultStyle).toHaveBeenCalledWith({ toolName: '*' }, UNTRACKED_STYLE);
  });
});
