import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { cache, Enums, triggerEvent } from '@cornerstonejs/core';
import { addTool, annotation, SegmentBidirectionalTool } from '@cornerstonejs/tools';

const SEGMENTATION_MODIFIED = 'event::segmentation_modified';
const mockEyes = new Map<string, boolean>();
const mockReadOnly = new Set<string>();
const mockListeners = new Map<string, Set<(evt) => void>>();
const mockSegmentation = {
  segmentationId: 'seg-1',
  source: { displaySetId: 'ct' },
  segments: {
    1: { segmentIndex: 1, cachedStats: {} as Record<string, unknown> },
  },
};

/** A pane with a CT, and a 4D PET over it that shows `group`. The tests change what it shows. */
const createPane = (id: string) => {
  const pane = {
    id,
    group: 2,
    series: ['ct', 'pet'],
    type: 'planar',
    isDestroyed: false,
    element: document.createElement('div'),
    // The view of a fusion pane is that of the CT, which has no group.
    getViewReference: () => ({ displaySetId: 'ct' }),
    getViewState: () => ({ dimensionGroupNumber: pane.group }),
  };
  return pane;
};
const mockPanes: Record<string, ReturnType<typeof createPane>> = {};
const mockGrid = { active: 'pane' };
const mockDisplaySets = {
  ct: { displaySetInstanceUID: 'ct', volumeId: 'ct-volume' },
  pet: { displaySetInstanceUID: 'pet', volumeId: 'pet-volume' },
};

function mockSubscribe(event: string, callback: (evt) => void) {
  if (!mockListeners.has(event)) {
    mockListeners.set(event, new Set());
  }
  mockListeners.get(event).add(callback);
  return { unsubscribe: () => mockListeners.get(event).delete(callback) };
}

const mockSegmentationService = {
  EVENTS: { SEGMENTATION_MODIFIED },
  getSegmentation: jest.fn(() => mockSegmentation),
  subscribe: mockSubscribe,
};

const mockSystem = {
  servicesManager: {
    services: {
      segmentationService: mockSegmentationService,
      displaySetService: { getDisplaySetByUID: (id: string) => mockDisplaySets[id] },
      viewportGridService: {
        EVENTS: { ACTIVE_VIEWPORT_ID_CHANGED: 'active', VIEWPORTS_READY: 'ready' },
        getActiveViewportId: () => mockGrid.active,
        subscribe: mockSubscribe,
      },
      cornerstoneViewportService: {
        EVENTS: { VIEWPORT_DATA_CHANGED: 'data' },
        getCornerstoneViewport: (id: string) => mockPanes[id],
        getViewportDisplaySets: (id: string) =>
          mockPanes[id].series.map(displaySetInstanceUID => ({ displaySetInstanceUID })),
        subscribe: mockSubscribe,
      },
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

// Cornerstone's own store and measurements, with a stand-in for the eye of an
// annotation, which needs a pane that is mounted.
jest.mock('@cornerstonejs/tools', () => {
  const real = jest.requireActual('@cornerstonejs/tools');
  const eyeOf = (uid: string) => ({
    forViewport: viewport => ({
      get visible() {
        return mockEyes.get(`${uid}:${viewport.id}`) ?? true;
      },
      setVisible: (visible: boolean) => {
        mockEyes.set(`${uid}:${viewport.id}`, visible);
        return true;
      },
    }),
  });
  return {
    ...real,
    annotation: {
      ...real.annotation,
      get: (uid: string) => {
        const live = real.annotation.get(uid);
        return live && { display: eyeOf(uid), getMeasurements: () => live.getMeasurements() };
      },
    },
    segmentation: {
      ...real.segmentation,
      get: (id: string) => ({ isReadOnly: mockReadOnly.has(id) }),
    },
  };
});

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
import { getOutdatedMark, markOutdated, settleOutdated } from '../utils/outdatedBidirectionals';

function send(event: string, detail = {}) {
  act(() => {
    mockListeners.get(event)?.forEach(callback => callback(detail));
  });
}
const broadcast = (segmentationId: string) => send(SEGMENTATION_MODIFIED, { segmentationId });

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

/** A line on a segment as Cornerstone stores it once a pane has measured it. */
function addLine(
  annotationUID: string,
  [length, width]: [number, number],
  {
    group,
    on = 'ct',
    segmentIndex = 1,
  }: { group?: number; on?: string; segmentIndex?: number } = {}
) {
  annotation.state.addAnnotation({
    annotationUID,
    invalidated: false,
    metadata: {
      toolName: SegmentBidirectionalTool.toolName,
      segmentationId: 'seg-1',
      segmentIndex,
      FrameOfReferenceUID: 'FOR',
      displaySetId: on,
      dimensionGroupNumber: group,
    },
    data: {
      handles: {
        points: [
          [0, 0, 0],
          [length, 0, 0],
          [1, 0, 0],
          [1, width, 0],
        ],
      },
      cachedStats: { [`imageId:${on}:${group}`]: { length, width, unit: 'mm' } },
    },
  } as never);
  return { annotationUID, unit: 'mm', value: { maxMajor: length, maxMinor: width } };
}

/** What the card says, from top to bottom. */
const said = () => document.body.textContent;
const button = (container: HTMLElement, id: string) =>
  container.querySelector(`[data-cy="segment-bidirectional-${id}"]`);

beforeAll(() => addTool(SegmentBidirectionalTool));
beforeEach(() => {
  jest.clearAllMocks();
  mockEyes.clear();
  mockReadOnly.clear();
  mockListeners.clear();
  mockGrid.active = 'pane';
  mockPanes.pane = createPane('pane');
  mockSegmentation.source.displaySetId = 'ct';
  mockSegmentation.segments[1].cachedStats = { namedStats: {} };
});
afterEach(() => annotation.state.removeAllAnnotations());

describe('CustomSegmentStatisticsHeader', () => {
  beforeEach(() => addLine('bidi-1', [184, 107]));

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

  it('keeps an outdated line on the card until its new axes have a size', () => {
    const store = (stored?: typeof bidirectional) => {
      mockSegmentation.segments[1].cachedStats = {
        namedStats: {},
        ...(stored && { bidirectional: stored }),
      };
    };
    const record = annotation.state.getAnnotation('bidi-1');
    store(bidirectional);
    markOutdated([record]);
    const { container } = renderHeader();
    const outdated = 'Segment changedCompute Largest Bidirectional';
    expect(said()).toBe(outdated);

    // As the handlers do: the line takes other axes, and its old size goes. A card that offered a
    // first measurement here would change its height twice in one frame.
    store();
    act(() => annotation.state.triggerAnnotationModified(record));
    broadcast('seg-1');
    expect(said()).toBe(outdated);
    fireEvent.click(button(container, 'jump'));
    expect(mockSystem.commandsManager.run).toHaveBeenCalledWith('jumpToMeasurement', {
      uid: 'bidi-1',
    });
    fireEvent.click(container.querySelector('[data-cy="icon-hide"]').closest('button'));
    expect([...mockEyes]).toEqual([['bidi-1:pane', false]]);

    store({ ...bidirectional, value: { maxMajor: 200, maxMinor: 110 } });
    act(() => settleOutdated(record, getOutdatedMark(record), true));
    broadcast('seg-1');
    expect(said()).toBe('L: 200 mmW: 110 mm');
  });

  it('ignores deleted lines and lines of other segments', () => {
    addLine('other segment', [40, 30], { segmentIndex: 2 });
    markOutdated([annotation.state.getAnnotation('other segment')]);
    const record = annotation.state.getAnnotation('bidi-1');
    markOutdated([record]);
    renderHeader();
    expect(said()).toBe('Segment changedCompute Largest Bidirectional');
    act(() => void annotation.state.removeAnnotation('bidi-1'));
    expect(said()).toBe('Compute Largest Bidirectional');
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

describe('the lines of a mask with a shape for each time point of a 4D PET', () => {
  const pet = { isDynamicVolume: () => true, numDimensionGroups: 4, dimensionGroupNumber: 1 };
  type Line = ReturnType<typeof addLine>;
  let two: Line;
  let three: Line;

  /** The statistics as the handler stores them: of one group, with the line measured last. */
  const store = (dimensionGroupNumber: number, measuredLast?: Line) => {
    mockSegmentation.segments[1].cachedStats = {
      namedStats: {},
      dimensionGroupNumber,
      bidirectional: measuredLast,
    };
  };
  const show = (group: number, id = 'pane') => {
    mockPanes[id].group = group;
    act(() => {
      triggerEvent(mockPanes[id].element, Enums.Events.VIEWPORT_DIMENSION_GROUP_CHANGED, {});
    });
  };

  beforeEach(() => {
    jest
      .spyOn(cache, 'getVolume')
      .mockImplementation(id => (id === 'pet-volume' ? pet : undefined) as never);
    mockSegmentation.source.displaySetId = 'pet';
    two = addLine('two', [16, 14], { group: 2, on: 'pet' });
  });
  afterEach(() => (cache.getVolume as jest.Mock).mockRestore());

  it('shows, hides and jumps to the line of the time point on display, not the one measured last', () => {
    three = addLine('three', [28, 13], { group: 3, on: 'pet' });
    store(2, three);
    const { container } = renderHeader();
    expect(said()).toBe('Dimension group 2L: 16 mmW: 14 mm');

    fireEvent.click(button(container, 'jump'));
    expect(mockSystem.commandsManager.run.mock.calls).toEqual([
      ['jumpToMeasurement', { uid: 'two' }],
    ]);
    fireEvent.click(container.querySelector('[data-cy="icon-hide"]').closest('button'));
    expect([...mockEyes]).toEqual([['two:pane', false]]);
    expect(container.querySelector('[data-cy="icon-show"]')).toBeTruthy();
  });

  it('offers to measure a time point that has no line, whatever another one has', () => {
    store(3, two);
    mockPanes.pane.group = 3;
    const { container } = renderHeader();
    expect(said()).toBe('Dimension group 3Compute Largest Bidirectional');

    fireEvent.click(button(container, 'compute'));
    expect(mockSystem.commandsManager.run.mock.calls).toEqual([
      ['runSegmentBidirectional', { segmentationId: 'seg-1', segmentIndex: 1 }],
    ]);
  });

  it('offers no measurement of another time point of a read-only record', () => {
    mockReadOnly.add('seg-1');
    store(3, two);
    mockPanes.pane.group = 3;
    renderHeader();
    expect(said()).toBe('Dimension group 3');
  });

  it('follows the pane while the card is open, and names the group of each number', () => {
    three = addLine('three', [28, 13], { group: 3, on: 'pet' });
    store(2, three);
    renderHeader();

    // The statistics of the new group come later.
    show(3);
    expect(said()).toBe('Dimension group 3L: 28 mmW: 13 mmDimension group 2');
    store(3, three);
    broadcast('seg-1');
    expect(said()).toBe('Dimension group 3L: 28 mmW: 13 mm');
    show(4);
    expect(said()).toBe('Dimension group 4Compute Largest BidirectionalDimension group 3');
    show(2);
    expect(said()).toBe('Dimension group 2L: 16 mmW: 14 mmDimension group 3');
  });

  it('follows a scroll to another time point of a stack', () => {
    store(2, two);
    renderHeader();
    mockPanes.pane.group = 3;
    act(() => {
      triggerEvent(mockPanes.pane.element, Enums.Events.NEW_IMAGE, {});
    });
    expect(said()).toBe('Dimension group 3Compute Largest BidirectionalDimension group 2');
  });

  it('follows the active pane, and leaves the one before it alone', () => {
    three = addLine('three', [28, 13], { group: 3, on: 'pet' });
    store(2, two);
    mockPanes.other = createPane('other');
    mockPanes.other.group = 3;
    const { container } = renderHeader();

    mockGrid.active = 'other';
    send('active');
    expect(said()).toBe('Dimension group 3L: 28 mmW: 13 mmDimension group 2');
    fireEvent.click(container.querySelector('[data-cy="icon-hide"]').closest('button'));
    expect([...mockEyes]).toEqual([['three:other', false]]);
    show(2, 'other');
    expect(said()).toBe('Dimension group 2L: 16 mmW: 14 mm');
  });

  it('drops a line that goes or gets new axes, also when another was measured last', () => {
    three = addLine('three', [28, 13], { group: 3, on: 'pet' });
    store(2, three);
    renderHeader();

    // As the command does: new axes, which no pane has measured yet.
    const record = annotation.state.getAnnotation('two');
    record.data.handles.points[1] = [20, 0, 0];
    record.data.cachedStats = {};
    act(() => annotation.state.triggerAnnotationModified(record));
    expect(said()).toBe('Dimension group 2Compute Largest Bidirectional');
    store(2, { ...two, value: { maxMajor: 20, maxMinor: 14 } });
    broadcast('seg-1');
    expect(said()).toBe('Dimension group 2L: 20 mmW: 14 mm');

    store(2, three);
    broadcast('seg-1');
    act(() => {
      annotation.state.removeAnnotation('two');
    });
    expect(said()).toBe('Dimension group 2Compute Largest Bidirectional');
  });

  it('shows no line of another segment, and none that is gone', () => {
    const other = addLine('other', [40, 30], { group: 2, on: 'pet', segmentIndex: 2 });
    annotation.state.removeAnnotation('two');
    for (const kept of [other, two]) {
      store(2, kept);
      const { unmount } = renderHeader();
      expect(said()).toBe('Dimension group 2Compute Largest Bidirectional');
      unmount();
    }
  });

  it('keeps the one line of a mask that all time points share', () => {
    annotation.state.removeAnnotation('two');
    // It lies on the CT of the pane, which has no groups.
    store(2, addLine('shared', [50, 40]));
    renderHeader();
    show(3);
    expect(said()).toBe('Dimension group 2L: 50 mmW: 40 mm');
  });

  it('shows the line on the series of the pane, of a shared mask with one on the PET and one on the CT', () => {
    // Measured in a pane with the PET alone, then in a fusion pane.
    store(2, addLine('on the CT', [50, 40]));
    mockPanes.pane.series = ['pet'];
    const { container } = renderHeader();
    expect(said()).toBe('Dimension group 2L: 16 mmW: 14 mm');
    fireEvent.click(container.querySelector('[data-cy="icon-hide"]').closest('button'));
    expect([...mockEyes]).toEqual([['two:pane', false]]);

    // The PET has no line at 3. That on the CT is of no other group.
    show(3);
    expect(said()).toBe('Dimension group 2L: 50 mmW: 40 mm');

    // A fusion pane has the line of the series below, also when the PET was measured last.
    store(2, two);
    mockPanes.pane.series = ['ct', 'pet'];
    mockPanes.pane.group = 2;
    send('data');
    expect(said()).toBe('Dimension group 2L: 50 mmW: 40 mm');
    fireEvent.click(button(container, 'jump'));
    expect(mockSystem.commandsManager.run.mock.calls).toEqual([
      ['jumpToMeasurement', { uid: 'on the CT' }],
    ]);
  });

  it('shows no numbers of a line whose segment changed since, and keeps its actions', () => {
    three = addLine('three', [28, 13], { group: 3, on: 'pet' });
    const elsewhere = addLine('elsewhere', [40, 30], { group: 2, on: 'pet', segmentIndex: 2 });
    store(2, two);
    const { container, unmount } = renderHeader();
    const record = ({ annotationUID }: Line) => annotation.state.getAnnotation(annotationUID);
    const reads = mockSegmentationService.getSegmentation.mock.calls.length;
    act(() => markOutdated([record(elsewhere)]));
    expect(mockSegmentationService.getSegmentation).toHaveBeenCalledTimes(reads);

    act(() => markOutdated([record(two)]));
    const outdated = 'Dimension group 2Segment changedCompute Largest Bidirectional';
    expect(said()).toBe(outdated);
    fireEvent.click(button(container, 'compute'));
    fireEvent.click(button(container, 'jump'));
    expect(mockSystem.commandsManager.run.mock.calls).toEqual([
      ['runSegmentBidirectional', { segmentationId: 'seg-1', segmentIndex: 1 }],
      ['jumpToMeasurement', { uid: 'two' }],
    ]);
    fireEvent.click(container.querySelector('[data-cy="icon-hide"]').closest('button'));
    expect([...mockEyes]).toEqual([['two:pane', false]]);

    // The line of another time point has a mark of its own.
    show(3);
    expect(said()).toBe('Dimension group 3L: 28 mmW: 13 mmDimension group 2');
    show(2);
    expect(said()).toBe(outdated);
    act(() => settleOutdated(record(two), getOutdatedMark(record(two)), true));
    expect(said()).toBe('Dimension group 2L: 16 mmW: 14 mm');

    unmount();
    const readsBefore = mockSegmentationService.getSegmentation.mock.calls.length;
    markOutdated([record(two)]);
    expect(mockSegmentationService.getSegmentation).toHaveBeenCalledTimes(readsBefore);
  });

  it('keeps an outdated line of the time point until its new axes have a size', () => {
    store(2, two);
    const record = annotation.state.getAnnotation('two');
    markOutdated([record]);
    renderHeader();
    const outdated = 'Dimension group 2Segment changedCompute Largest Bidirectional';
    expect(said()).toBe(outdated);
    store(2);
    record.data.cachedStats = {};
    act(() => annotation.state.triggerAnnotationModified(record));
    expect(said()).toBe(outdated);

    // The line names its own group beside statistics of another one, without a size and with it.
    store(3);
    broadcast('seg-1');
    expect(said()).toBe(`${outdated}Dimension group 3`);
    store(3, { ...two, value: { maxMajor: 20, maxMinor: 14 } });
    record.data.cachedStats = { 'imageId:pet:2': { length: 20, width: 14, unit: 'mm' } };
    act(() => settleOutdated(record, getOutdatedMark(record), true));
    broadcast('seg-1');
    expect(said()).toBe('Dimension group 2L: 20 mmW: 14 mmDimension group 3');
  });

  it('offers no measurement of a read-only record whose line is outdated', () => {
    mockReadOnly.add('seg-1');
    store(2, two);
    markOutdated([annotation.state.getAnnotation('two')]);
    renderHeader();
    expect(said()).toBe('Dimension group 2Segment changed');
  });

  it('stops listening when the card closes', () => {
    const { element } = mockPanes.pane;
    const added = jest.spyOn(element, 'addEventListener');
    const removed = jest.spyOn(element, 'removeEventListener');
    store(2, two);
    const { unmount } = renderHeader();
    unmount();
    expect(added).toHaveBeenCalled();
    expect(removed.mock.calls).toEqual(added.mock.calls);
    expect([...mockListeners.values()].map(({ size }) => size)).toEqual(
      [...mockListeners].map(() => 0)
    );
  });
});

describe('the lines of one segment on two series', () => {
  let ct: ReturnType<typeof addLine>;
  const outdate = (...uids: string[]) =>
    act(() => markOutdated(uids.map(uid => annotation.state.getAnnotation(uid))));
  /** The segment keeps the values of the line measured last. */
  const store = (measuredLast?: ReturnType<typeof addLine>) => {
    mockSegmentation.segments[1].cachedStats = { namedStats: {}, bidirectional: measuredLast };
  };
  const OUTDATED = 'Segment changedCompute Largest Bidirectional';

  beforeEach(() => {
    ct = addLine('on the CT', [50, 40]);
    addLine('on the PET', [60, 30], { on: 'pet' });
    store(ct);
  });

  it('shows the outdated line, also of a series that the active pane has not', () => {
    // A stroke in the CT pane: the CT line has the new shape, the PET line does not. The message of
    // the CSV sends the reader to the row of that line, and a jump leaves the CT pane active.
    mockPanes.pane.series = ['ct'];
    const { container } = renderHeader();
    expect(said()).toBe('L: 50 mmW: 40 mm');
    outdate('on the PET');
    expect(said()).toBe(OUTDATED);
    fireEvent.click(button(container, 'compute'));
    fireEvent.click(button(container, 'jump'));
    expect(mockSystem.commandsManager.run.mock.calls).toEqual([
      ['runSegmentBidirectional', { segmentationId: 'seg-1', segmentIndex: 1 }],
      ['jumpToMeasurement', { uid: 'on the PET' }],
    ]);

    // Once it has the new shape, the pane has its own line back.
    const record = annotation.state.getAnnotation('on the PET');
    act(() => settleOutdated(record, getOutdatedMark(record), true));
    expect(said()).toBe('L: 50 mmW: 40 mm');
  });

  it('shows of two outdated lines the one on the series of the pane, the series below first', () => {
    const jumpsTo = (uid: string) => {
      fireEvent.click(button(document.body, 'jump'));
      expect(mockSystem.commandsManager.run).toHaveBeenLastCalledWith('jumpToMeasurement', { uid });
    };
    outdate('on the CT', 'on the PET');
    renderHeader();
    jumpsTo('on the CT');
    mockPanes.pane.series = ['pet'];
    send('data');
    expect(said()).toBe(OUTDATED);
    jumpsTo('on the PET');
  });

  it('shows the line of the pane with its own numbers, whichever was measured last', () => {
    mockPanes.pane.series = ['pet'];
    renderHeader();
    expect(said()).toBe('L: 60 mmW: 30 mm');
  });

  it('shows no numbers that were taken away, as after a calibration, until a pane measures again', () => {
    mockPanes.pane.series = ['pet'];
    store();
    renderHeader();
    expect(said()).toBe('Compute Largest Bidirectional');
  });
});

describe('a segment without statistics, as where the site turned them off', () => {
  const store = (stored?: Record<string, unknown>) => {
    mockSegmentation.segments[1].cachedStats = { ...stored };
  };
  afterEach(() => jest.restoreAllMocks());

  it('offers to measure an outdated line again', () => {
    store({ bidirectional: addLine('bidi-1', [184, 107]) });
    const { container } = renderHeader();
    expect(said()).toBe('L: 184 mmW: 107 mm');

    act(() => markOutdated([annotation.state.getAnnotation('bidi-1')]));
    expect(said()).toBe('Segment changedCompute Largest Bidirectional');
    fireEvent.click(button(container, 'compute'));
    expect(mockSystem.commandsManager.run.mock.calls).toEqual([
      ['runSegmentBidirectional', { segmentationId: 'seg-1', segmentIndex: 1 }],
    ]);
  });

  it('offers to measure in a time point that has no line, and where the line is gone', () => {
    store({ bidirectional: addLine('of 2', [16, 14], { group: 2, on: 'pet' }) });
    jest.spyOn(cache, 'getVolume').mockReturnValue({
      isDynamicVolume: () => true,
      numDimensionGroups: 4,
      dimensionGroupNumber: 1,
    } as never);
    mockPanes.pane.group = 3;
    renderHeader();
    const offered = 'Dimension group 3Compute Largest Bidirectional';
    expect(said()).toBe(offered);
    act(() => void annotation.state.removeAnnotation('of 2'));
    expect(said()).toBe(offered);
  });

  it('says nothing of a segment that nobody measured', () => {
    renderHeader();
    store();
    broadcast('seg-1');
    expect(said()).toBe('');
  });
});

it('keeps the line measured last of a segment without lines in a 4D series, in a pane that has none', () => {
  const measuredLast = addLine('on the CT', [50, 40]);
  addLine('on the MR', [60, 30], { on: 'mr' });
  mockSegmentation.segments[1].cachedStats = { namedStats: {}, bidirectional: measuredLast };
  mockPanes.pane.series = ['ultrasound'];
  renderHeader();
  expect(said()).toBe('L: 50 mmW: 40 mm');

  // Its values are taken away until a pane has measured it again.
  mockSegmentation.segments[1].cachedStats = { namedStats: {} };
  broadcast('seg-1');
  expect(said()).toBe('Compute Largest Bidirectional');
});
