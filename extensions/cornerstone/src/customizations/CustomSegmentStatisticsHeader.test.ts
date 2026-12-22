import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';

const SEGMENTATION_MODIFIED = 'event::segmentation_modified';
const mockEyes = new Map<string, boolean>();
const mockReadOnly = new Set<string>();
const mockListeners = new Map<string, Set<(evt) => void>>();
const mockSegmentation = {
  segmentationId: 'seg-1',
  segments: {
    1: { segmentIndex: 1, cachedStats: {} as Record<string, unknown> },
  },
};
const mockViewport = { id: 'pane', isDestroyed: false };

const mockSegmentationService = {
  EVENTS: { SEGMENTATION_MODIFIED },
  getSegmentation: jest.fn(() => mockSegmentation),
  subscribe: jest.fn((event: string, callback: (evt) => void) => {
    if (!mockListeners.has(event)) {
      mockListeners.set(event, new Set());
    }
    mockListeners.get(event).add(callback);
    return { unsubscribe: () => mockListeners.get(event).delete(callback) };
  }),
};

const mockSystem = {
  servicesManager: {
    services: {
      segmentationService: mockSegmentationService,
      viewportGridService: { getActiveViewportId: () => 'pane' },
      cornerstoneViewportService: { getCornerstoneViewport: () => mockViewport },
    },
  },
  commandsManager: { run: jest.fn() },
};

jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, values?: Record<string, unknown>) =>
      values ? key.replace(/{{(\w+)}}/g, (_, name) => String(values[name])) : key,
  }),
}));

jest.mock('@ohif/core', () => ({
  useSystem: () => mockSystem,
  utils: { roundNumber: value => String(Math.round(value)) },
}));

// The eye of an annotation in one pane, as Cornerstone's display keeps it.
jest.mock('@cornerstonejs/tools', () => ({
  annotation: {
    get: (uid: string) => ({
      display: {
        forViewport: viewport => ({
          get visible() {
            return mockEyes.get(`${uid}:${viewport.id}`) ?? true;
          },
          setVisible: (visible: boolean) => {
            mockEyes.set(`${uid}:${viewport.id}`, visible);
            return true;
          },
        }),
      },
    }),
  },
  segmentation: {
    get: (id: string) => ({ isReadOnly: mockReadOnly.has(id) }),
  },
}));

jest.mock('@ohif/ui-next', () => {
  const ReactMock = require('react');
  const passThrough = ({ children }) => ReactMock.createElement(ReactMock.Fragment, null, children);
  return {
    Separator: () => null,
    Button: ({ dataCY, onClick, children }) =>
      ReactMock.createElement('button', { 'data-cy': dataCY, onClick }, children),
    Tooltip: passThrough,
    TooltipTrigger: passThrough,
    TooltipContent: () => null,
    Icons: {
      ToolBidirectionalSegment: () => null,
      JumpToSlice: () => null,
      Hide: () => ReactMock.createElement('span', { 'data-cy': 'icon-hide' }),
      Show: () => ReactMock.createElement('span', { 'data-cy': 'icon-show' }),
    },
  };
});

import { CustomSegmentStatisticsHeader } from './CustomSegmentStatisticsHeader';

function broadcast(segmentationId: string) {
  act(() => {
    mockListeners.get(SEGMENTATION_MODIFIED)?.forEach(callback => callback({ segmentationId }));
  });
}

function renderHeader() {
  return render(
    React.createElement(CustomSegmentStatisticsHeader, {
      segmentationId: 'seg-1',
      segmentIndex: 1,
    })
  );
}

const bidirectional = {
  annotationUID: 'bidi-1',
  unit: 'mm',
  value: { maxMajor: 184, maxMinor: 107 },
};

describe('CustomSegmentStatisticsHeader', () => {
  beforeEach(() => {
    mockEyes.clear();
    mockReadOnly.clear();
    mockListeners.clear();
    mockSegmentation.segments[1].cachedStats = { namedStats: {} };
  });

  it('shows the bidirectional result once the segmentation is modified', () => {
    renderHeader();
    expect(screen.getByText('Compute Largest Bidirectional')).toBeTruthy();

    // The annotation handler stores the current measurement beside the statistics.
    mockSegmentation.segments[1].cachedStats = { namedStats: {}, bidirectional };
    broadcast('seg-1');

    expect(screen.queryByText('Compute Largest Bidirectional')).toBeNull();
    expect(screen.getByText('L: 184 mm')).toBeTruthy();
    expect(screen.getByText('W: 107 mm')).toBeTruthy();
  });

  it('shows no numbers while an imported bidirectional result is incomplete', () => {
    mockSegmentation.segments[1].cachedStats = {
      namedStats: {},
      bidirectional: { annotationUID: 'bidi-1' },
    };
    renderHeader();
    expect(screen.getByText('Compute Largest Bidirectional')).toBeTruthy();
    expect(screen.queryByText(/NaN/)).toBeNull();
  });

  it('ignores modifications of other segmentations', () => {
    renderHeader();
    mockSegmentation.segments[1].cachedStats = { namedStats: {}, bidirectional };
    broadcast('seg-2');

    expect(screen.getByText('Compute Largest Bidirectional')).toBeTruthy();
  });

  it('toggles the eye of the measurement in the active pane', () => {
    mockSegmentation.segments[1].cachedStats = { namedStats: {}, bidirectional };
    const { container } = renderHeader();
    expect(container.querySelector('[data-cy="icon-hide"]')).toBeTruthy();

    const toggle = container.querySelector('[data-cy="icon-hide"]').closest('button');
    fireEvent.click(toggle);

    expect(mockEyes.get('bidi-1:pane')).toBe(false);
    expect(container.querySelector('[data-cy="icon-hide"]')).toBeNull();
    expect(container.querySelector('[data-cy="icon-show"]')).toBeTruthy();
  });

  it('offers no measurement of a read-only record', () => {
    mockReadOnly.add('seg-1');
    renderHeader();

    expect(screen.queryByText('Compute Largest Bidirectional')).toBeNull();
  });

  it('names the dimension group of the statistics of a 4D series', () => {
    mockSegmentation.segments[1].cachedStats = { namedStats: {}, dimensionGroupNumber: 4 };
    renderHeader();

    expect(screen.getByText('Dimension group 4')).toBeTruthy();
  });
});
