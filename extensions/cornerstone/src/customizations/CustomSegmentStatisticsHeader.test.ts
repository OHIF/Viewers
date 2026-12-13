import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';

const SEGMENTATION_MODIFIED = 'event::segmentation_modified';
const mockEyes = new Set<(event?: Event) => void>();
const mockVisibility = new Map<string, boolean>();
const mockListeners = new Map<string, Set<(evt) => void>>();
const mockSegmentation = {
  segmentationId: 'seg-1',
  segments: {
    1: { segmentIndex: 1, cachedStats: { namedStats: {} } as Record<string, unknown> },
  },
};

const mockSegmentationService = {
  EVENTS: { SEGMENTATION_MODIFIED },
  getSegmentation: jest.fn(() => mockSegmentation),
  subscribeToViewport: (_viewportId: string, callback: (event?: Event) => void) =>
    mockView.subscribe(callback),
  subscribe: jest.fn((event: string, callback: (evt) => void) => {
    if (!mockListeners.has(event)) {
      mockListeners.set(event, new Set());
    }
    mockListeners.get(event).add(callback);
    return { unsubscribe: () => mockListeners.get(event).delete(callback) };
  }),
};

let mockGroup: number;
let mockActive: string;
const mockPane = { getViewReference: () => ({ dimensionGroupNumber: mockGroup }) };
const mockLocalEyes = new Map();
const mockView = {
  inspect: ({ annotationUID }) => ({ eye: mockLocalEyes.get(annotationUID) ?? true }),
  subscribe: callback => {
    mockEyes.add(callback);
    return () => mockEyes.delete(callback);
  },
  setVisible: ({ annotationUID }, visible) => {
    mockLocalEyes.set(annotationUID, visible);
    mockEyes.forEach(listener => listener());
  },
};
const mockSystem = {
  servicesManager: {
    services: {
      segmentationService: { ...mockSegmentationService, getViewportDisplay: () => mockView },
      viewportGridService: {
        getActiveViewportId: () => mockActive,
        subscribe: mockSegmentationService.subscribe,
        EVENTS: { ACTIVE_VIEWPORT_ID_CHANGED: 'active' },
      },
      cornerstoneViewportService: { getCornerstoneViewport: () => mockPane },
    },
  },
  commandsManager: { run: jest.fn() },
};

jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: key => key }),
}));

jest.mock('@ohif/core', () => ({
  useSystem: () => mockSystem,
  utils: { roundNumber: value => String(Math.round(value)) },
}));

jest.mock('@cornerstonejs/tools', () => ({
  display: {
    inspect: ({ annotationUID }) => ({ eye: mockVisibility.get(annotationUID) ?? true }),
    subscribe: callback => {
      mockEyes.add(callback);
      return () => mockEyes.delete(callback);
    },
    setVisible: ({ annotationUID }, visible) => {
      mockVisibility.set(annotationUID, visible);
      mockEyes.forEach(listener => listener());
    },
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
    const event = new CustomEvent(SEGMENTATION_MODIFIED, { detail: { segmentationId } });
    mockEyes.forEach(listener => listener(event));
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

describe('CustomSegmentStatisticsHeader', () => {
  beforeEach(() => {
    mockActive = 'left';
    mockGroup = undefined;
    mockLocalEyes.clear();
    mockVisibility.clear();
    mockListeners.clear();
    mockSegmentation.segments[1].cachedStats = { namedStats: {} };
  });

  it('shows the bidirectional result once the segmentation is modified', () => {
    renderHeader();
    expect(screen.getByText('Compute Largest Bidirectional')).toBeTruthy();

    // What runSegmentBidirectional does: store the stats, then update the segmentation.
    mockSegmentation.segments[1].cachedStats = {
      namedStats: {
        bidirectional: {
          annotationUID: 'bidi-1',
          unit: 'mm',
          value: { maxMajor: 184, maxMinor: 107 },
        },
      },
    };
    broadcast('seg-1');

    expect(screen.queryByText('Compute Largest Bidirectional')).toBeNull();
    expect(screen.getByText('L: 184 mm')).toBeTruthy();
    expect(screen.getByText('W: 107 mm')).toBeTruthy();
  });

  it('ignores modifications of other segmentations', () => {
    renderHeader();
    mockSegmentation.segments[1].cachedStats = {
      namedStats: {
        bidirectional: { annotationUID: 'bidi-1', unit: 'mm', value: { maxMajor: 1, maxMinor: 1 } },
      },
    };
    broadcast('seg-2');

    expect(screen.getByText('Compute Largest Bidirectional')).toBeTruthy();
  });

  it('follows a group change and changes the eye only on the current pane', () => {
    const namedStats = (uid, value) => ({
      namedStats: {
        bidirectional: { annotationUID: uid, unit: 'mm', value: { maxMajor: value, maxMinor: 4 } },
      },
    });
    mockGroup = 10;
    mockSegmentation.segments[1].cachedStats = {
      ...namedStats('shared', 34),
      dimensionGroups: { 10: namedStats('left', 11), 20: namedStats('right', 21) },
    };
    const { container, unmount } = renderHeader();
    expect(screen.getByText('L: 11 mm')).toBeTruthy();
    mockGroup = 20;
    act(() => mockEyes.forEach(listener => listener()));
    expect(screen.getByText('L: 21 mm')).toBeTruthy();
    fireEvent.click(container.querySelector('[data-cy="icon-hide"]').closest('button'));
    expect(mockLocalEyes.get('right')).toBe(false);
    expect(mockVisibility.size).toBe(0);
    mockGroup = 10;
    mockActive = 'other';
    act(() => mockListeners.get('active')?.forEach(callback => callback({})));
    expect(screen.getByText('L: 11 mm')).toBeTruthy();
    unmount();
    expect(mockEyes.size).toBe(0);
  });

  it('updates the eye icon when the visibility is toggled', () => {
    mockSegmentation.segments[1].cachedStats = {
      namedStats: {
        bidirectional: {
          annotationUID: 'bidi-1',
          unit: 'mm',
          value: { maxMajor: 184, maxMinor: 107 },
        },
      },
    };
    const { container } = renderHeader();
    expect(container.querySelector('[data-cy="icon-hide"]')).toBeTruthy();

    const toggle = container.querySelector('[data-cy="icon-hide"]').closest('button');
    fireEvent.click(toggle);

    expect(container.querySelector('[data-cy="icon-hide"]')).toBeNull();
    expect(container.querySelector('[data-cy="icon-show"]')).toBeTruthy();
  });
});
