import { displaySetRegistry } from '@cornerstonejs/core';
import { display } from '@cornerstonejs/tools';
import { mountCaptureViewport, showSourceView } from './CornerstoneViewportDownloadForm';

jest.mock('html2canvas', () => jest.fn());
jest.mock('@ohif/core', () => ({ useSystem: jest.fn(), utils: { downloadUrl: jest.fn() } }));
jest.mock('../state', () => ({ getEnabledElement: jest.fn() }));

const ctOptions = {
  orientation: 'axial',
  role: 'source',
  volumeId: 'cornerstoneStreamingImageVolume:ct',
};
const ptOptions = {
  orientation: 'axial',
  role: 'overlay',
  volumeId: 'cornerstoneStreamingImageVolume:pt',
};
const labelmapId = 'seg-1-Labelmap-volume';

const viewReference = { viewPlaneNormal: [0, 0, 1], sliceIndex: 40, displaySetId: 'ct' };
const framing = { zoom: 2, pan: [0.1, -0.05], rotation: 30, flipHorizontal: true };

/**
 * A fusion pane as Cornerstone gives it: the CT, the PT over it with a
 * colormap that a user changed, and the labelmap that the tools mounted.
 */
function makeFusionSource() {
  const overrides = {
    ct: { voiRange: { lower: -160, upper: 240 } },
    pt: { colormap: { name: 'hsv' }, opacity: 0.6 },
    [labelmapId]: {},
  };

  return {
    id: 'fusion',
    renderingEngineId: 'source-engine',
    getDisplaySets: () => [
      { displaySetId: 'ct', options: ctOptions },
      { displaySetId: 'pt', options: ptOptions },
      { displaySetId: labelmapId, options: { role: 'overlay' } },
    ],
    getDisplaySetAppearance: jest.fn((displaySetId: string) => overrides[displaySetId]),
    getViewReference: jest.fn(() => viewReference),
    getViewFraming: jest.fn(() => framing),
  };
}

function makeCapture() {
  const calls: string[] = [];

  return {
    calls,
    viewport: {
      id: 'cornerstone-viewport-download-form',
      renderingEngineId: 'capture-engine',
      setDisplaySets: jest.fn(async () => {
        calls.push('setDisplaySets');
      }),
      setViewReference: jest.fn(() => calls.push('setViewReference')),
      setViewFraming: jest.fn(() => calls.push('setViewFraming')),
      setViewState: jest.fn(),
      render: jest.fn(),
    },
  };
}

describe('the capture of a viewport', () => {
  beforeAll(() => {
    displaySetRegistry.add(labelmapId, {
      imageIds: ['labelmap-0'],
      reference: { kind: 'segmentation', segmentationId: 'seg-1' },
    });
  });

  afterAll(() => {
    displaySetRegistry.remove(labelmapId);
  });

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('mounts every layer that is not a segmentation, with its mount options and the appearance a user set', async () => {
    const source = makeFusionSource();
    const capture = makeCapture();

    await mountCaptureViewport(source as never, capture.viewport as never);

    expect(capture.viewport.setDisplaySets).toHaveBeenCalledTimes(1);
    expect(capture.viewport.setDisplaySets).toHaveBeenCalledWith(
      {
        displaySetId: 'ct',
        options: { ...ctOptions, appearance: { voiRange: { lower: -160, upper: 240 } } },
      },
      {
        displaySetId: 'pt',
        options: { ...ptOptions, appearance: { colormap: { name: 'hsv' }, opacity: 0.6 } },
      }
    );
  });

  it('shows the slice of the source, then its framing, which is relative to the fit', async () => {
    const source = makeFusionSource();
    const capture = makeCapture();

    await mountCaptureViewport(source as never, capture.viewport as never);

    expect(capture.calls).toEqual(['setDisplaySets', 'setViewReference', 'setViewFraming']);
    expect(capture.viewport.setViewReference).toHaveBeenCalledWith(viewReference);
    expect(capture.viewport.setViewFraming).toHaveBeenCalledWith(framing);
    expect(capture.viewport.setViewState).not.toHaveBeenCalled();
  });

  it('copies the actual reader settings, phase, visibility and styles without changing the source', async () => {
    const source = makeFusionSource();
    const capture = makeCapture();
    const current = display.forViewport(source as never);
    const output = display.forViewport(capture.viewport as never);
    const marker = { annotationUID: 'line' };
    const segment = { segmentationId: 'seg-1', segmentIndex: 3 };
    const phase = { ...viewReference, dimensionGroupNumber: 20 };
    source.getViewReference.mockReturnValue(phase);
    current.set({
      collections: { reader: 'view' },
      overrides: [
        { target: marker, visible: true },
        { target: segment, visible: false, style: { color: [2, 30, 40] } },
      ],
    });
    await mountCaptureViewport(source as never, capture.viewport as never, false);
    expect(capture.viewport.setViewReference).toHaveBeenCalledWith(phase);
    expect(output.collections).toEqual({ reader: 'view' });
    expect(output.snapshot().overrides).toContainEqual({ target: marker, visible: false });
    expect(output.snapshot().overrides).toContainEqual({
      target: segment,
      visible: false,
      style: { color: [2, 30, 40] },
    });
    expect(current.snapshot().overrides).toContainEqual({ target: marker, visible: true });
    showSourceView(source as never, capture.viewport as never, true);
    expect(output.snapshot().overrides).toContainEqual({ target: marker, visible: true });
  });

  it('shows the view of the source again at another size without mounting again', () => {
    const source = makeFusionSource();
    const capture = makeCapture();

    showSourceView(source as never, capture.viewport as never);

    expect(capture.viewport.setDisplaySets).not.toHaveBeenCalled();
    expect(capture.calls).toEqual(['setViewReference', 'setViewFraming']);
    expect(capture.viewport.render).toHaveBeenCalled();
  });

  it('shows a viewport without a framing by its view reference alone', () => {
    const source = { ...makeFusionSource(), getViewFraming: () => undefined };
    const capture = makeCapture();

    showSourceView(source as never, capture.viewport as never);

    expect(capture.calls).toEqual(['setViewReference']);
  });
});
