/**
 * The row of a segment with its card, as the segmentation panel puts them together: the table of
 * ui-next and the header of this extension, with Cornerstone's own annotations.
 */
import { createElement } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { addTool, annotation, SegmentBidirectionalTool } from '@cornerstonejs/tools';
import { SegmentationTable, TooltipProvider } from '@ohif/ui-next';

import { CustomSegmentStatisticsHeader } from './CustomSegmentStatisticsHeader';
import { markOutdated } from '../utils/outdatedBidirectionals';

const mockSegment = {
  segmentIndex: 1,
  label: 'Lesion',
  cachedStats: undefined as Record<string, unknown> | undefined,
};
const mockSegmentation = {
  segmentationId: 'seg',
  label: 'Mask',
  source: { displaySetId: 'ct' },
  segments: { 1: mockSegment },
};
const mockSubscribe = () => ({ unsubscribe: () => undefined });
const mockSystem = {
  servicesManager: {
    services: {
      segmentationService: {
        EVENTS: {},
        subscribe: mockSubscribe,
        getSegmentation: () => mockSegmentation,
      },
      displaySetService: { getDisplaySetByUID: () => undefined },
      viewportGridService: {
        EVENTS: {},
        subscribe: mockSubscribe,
        getActiveViewportId: () => undefined,
      },
      cornerstoneViewportService: { EVENTS: {}, subscribe: mockSubscribe },
    },
  },
  commandsManager: { run: jest.fn() },
};
jest.mock('@ohif/core', () => ({
  ...jest.requireActual('@ohif/core'),
  useSystem: () => mockSystem,
}));
jest.mock('react-i18next', () => ({
  ...jest.requireActual('react-i18next'),
  useTranslation: () => ({ t: (key: string) => key }),
}));

// jsdom has neither observer; the scroll area and the card start one.
class NoopObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

const { Segments, SegmentStatistics } = SegmentationTable;

/** Rests the pointer on the row of the segment. */
function restOnRow(cachedStats?: Record<string, unknown>) {
  mockSegment.cachedStats = cachedStats;
  const { segments, ...segmentation } = mockSegmentation;
  render(
    createElement(
      TooltipProvider,
      null,
      createElement(
        SegmentationTable,
        {
          data: [
            {
              segmentation: { ...segmentation, segments: { ...segments }, cachedStats: {} },
              representation: {
                type: 'Labelmap',
                active: true,
                visible: true,
                styles: {},
                segments,
              },
            },
          ],
          selectedSegmentationIdForType: 'seg',
          mode: 'collapsed',
        } as never,
        createElement(
          Segments,
          null,
          createElement(
            SegmentStatistics.Header,
            null,
            createElement(CustomSegmentStatisticsHeader as never)
          ),
          createElement(SegmentStatistics.Body)
        )
      )
    )
  );
  // The card listens on the element around the row.
  for (let element = screen.getByText('Lesion'); element; element = element.parentElement) {
    fireEvent.pointerEnter(element, { pointerType: 'mouse' });
  }
  act(() => void jest.advanceTimersByTime(300));
}
const card = () => document.querySelector('.segment-statistics');
const compute = () => document.querySelector('[data-cy="segment-bidirectional-compute"]');

const LINE = { annotationUID: 'line', unit: 'mm', value: { maxMajor: 50, maxMinor: 40 } };

beforeAll(() => {
  Object.assign(globalThis, { IntersectionObserver: NoopObserver, ResizeObserver: NoopObserver });
  addTool(SegmentBidirectionalTool);
});
beforeEach(() => {
  jest.useFakeTimers();
  mockSystem.commandsManager.run.mockClear();
  annotation.state.addAnnotation({
    annotationUID: 'line',
    metadata: {
      toolName: SegmentBidirectionalTool.toolName,
      segmentationId: 'seg',
      segmentIndex: 1,
      FrameOfReferenceUID: 'FOR',
      displaySetId: 'ct',
    },
    data: { handles: { points: [[0, 0, 0]] }, cachedStats: {} },
  } as never);
});
afterEach(() => {
  annotation.state.removeAllAnnotations();
  jest.useRealTimers();
});

it('offers to measure an outdated line of a segment again, also without statistics', () => {
  // As after a stroke where the site turned the statistics off, or where an image is missing.
  markOutdated([annotation.state.getAnnotation('line')]);
  restOnRow({ bidirectional: LINE });
  expect(card()?.textContent).toBe('Segment changedCompute Largest Bidirectional');
  fireEvent.click(compute());
  expect(mockSystem.commandsManager.run.mock.calls).toEqual([
    ['runSegmentBidirectional', { segmentationId: 'seg', segmentIndex: 1 }],
  ]);
});

it('opens no empty card', () => {
  annotation.state.removeAllAnnotations();
  restOnRow({});
  expect(card()).toBeNull();
});

it('still shows the statistics of a segment that nobody measured', () => {
  annotation.state.removeAllAnnotations();
  restOnRow({ namedStats: { mean: { name: 'mean', label: 'Mean', value: 12, unit: 'HU' } } });
  expect(card()?.textContent).toBe('Compute Largest BidirectionalMean12.0 HU');
});
