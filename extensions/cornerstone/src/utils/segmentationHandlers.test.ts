import * as cornerstoneTools from '@cornerstonejs/tools';
import { setupSegmentationModifiedHandler } from './segmentationHandlers';

jest.mock('@cornerstonejs/tools', () => ({
  annotation: {
    state: {
      getAllAnnotations: jest.fn(),
      removeAnnotation: jest.fn(),
    },
  },
  SegmentBidirectionalTool: {
    toolName: 'SegmentBidirectional',
  },
}));

// The data-modified handler runs against real segmentation state in segmentStatistics.test.ts.
describe('setupSegmentationModifiedHandler', () => {
  const mockSegmentationService = {
    EVENTS: {
      SEGMENTATION_MODIFIED: 'SEGMENTATION_MODIFIED',
    },
    subscribe: jest.fn(),
    getSegmentation: jest.fn(),
  };

  const mockUnsubscribe = jest.fn();

  const defaultParameters = {
    segmentationService: mockSegmentationService,
  };

  beforeEach(() => {
    jest.clearAllMocks();
    mockSegmentationService.subscribe.mockReturnValue({
      unsubscribe: mockUnsubscribe,
    });
    (cornerstoneTools.annotation.state.getAllAnnotations as jest.Mock).mockReturnValue([]);
  });

  it('should subscribe to SEGMENTATION_MODIFIED event', () => {
    setupSegmentationModifiedHandler(defaultParameters);

    expect(mockSegmentationService.subscribe).toHaveBeenCalledWith(
      mockSegmentationService.EVENTS.SEGMENTATION_MODIFIED,
      expect.any(Function)
    );
  });

  it('should return unsubscribe function', () => {
    const result = setupSegmentationModifiedHandler(defaultParameters);

    expect(result).toEqual({
      unsubscribe: mockUnsubscribe,
    });
  });

  it('should return early when segmentation is null', async () => {
    mockSegmentationService.getSegmentation.mockReturnValue(null);

    setupSegmentationModifiedHandler(defaultParameters);

    const callback = mockSegmentationService.subscribe.mock.calls[0][1];
    await callback({ segmentationId: 'test-id' });

    expect(cornerstoneTools.annotation.state.getAllAnnotations).not.toHaveBeenCalled();
    expect(cornerstoneTools.annotation.state.removeAnnotation).not.toHaveBeenCalled();
  });

  it('should remove bidirectional annotations for non-existent segments', async () => {
    const mockSegmentation = {
      segments: {
        1: { segmentIndex: 1 },
        3: { segmentIndex: 3 },
      },
    };

    const mockAnnotations = [
      {
        annotationUID: 'annotation-1',
        metadata: {
          toolName: 'SegmentBidirectional',
          segmentationId: 'test-id',
          segmentIndex: 1,
        },
      },
      {
        annotationUID: 'annotation-2',
        metadata: {
          toolName: 'SegmentBidirectional',
          segmentationId: 'test-id',
          segmentIndex: 2,
        },
      },
      {
        annotationUID: 'annotation-3',
        metadata: {
          toolName: 'SegmentBidirectional',
          segmentationId: 'other-id',
          segmentIndex: 2,
        },
      },
      {
        annotationUID: 'annotation-4',
        metadata: {
          toolName: 'OtherTool',
          segmentationId: 'test-id',
          segmentIndex: 2,
        },
      },
    ];

    mockSegmentationService.getSegmentation.mockReturnValue(mockSegmentation);
    (cornerstoneTools.annotation.state.getAllAnnotations as jest.Mock).mockReturnValue(
      mockAnnotations
    );

    setupSegmentationModifiedHandler(defaultParameters);

    const callback = mockSegmentationService.subscribe.mock.calls[0][1];
    await callback({ segmentationId: 'test-id' });

    expect(cornerstoneTools.annotation.state.removeAnnotation).toHaveBeenCalledTimes(1);
    expect(cornerstoneTools.annotation.state.removeAnnotation).toHaveBeenCalledWith('annotation-2');
  });

  it('should not remove annotations for existing segments', async () => {
    const mockSegmentation = {
      segments: {
        1: { segmentIndex: 1 },
        2: { segmentIndex: 2 },
      },
    };

    const mockAnnotations = [
      {
        annotationUID: 'annotation-1',
        metadata: {
          toolName: 'SegmentBidirectional',
          segmentationId: 'test-id',
          segmentIndex: 1,
        },
      },
      {
        annotationUID: 'annotation-2',
        metadata: {
          toolName: 'SegmentBidirectional',
          segmentationId: 'test-id',
          segmentIndex: 2,
        },
      },
    ];

    mockSegmentationService.getSegmentation.mockReturnValue(mockSegmentation);
    (cornerstoneTools.annotation.state.getAllAnnotations as jest.Mock).mockReturnValue(
      mockAnnotations
    );

    setupSegmentationModifiedHandler(defaultParameters);

    const callback = mockSegmentationService.subscribe.mock.calls[0][1];
    await callback({ segmentationId: 'test-id' });

    expect(cornerstoneTools.annotation.state.removeAnnotation).not.toHaveBeenCalled();
  });

  it('should handle empty segments object', async () => {
    const mockSegmentation = {
      segments: {},
    };

    const mockAnnotations = [
      {
        annotationUID: 'annotation-1',
        metadata: {
          toolName: 'SegmentBidirectional',
          segmentationId: 'test-id',
          segmentIndex: 1,
        },
      },
    ];

    mockSegmentationService.getSegmentation.mockReturnValue(mockSegmentation);
    (cornerstoneTools.annotation.state.getAllAnnotations as jest.Mock).mockReturnValue(
      mockAnnotations
    );

    setupSegmentationModifiedHandler(defaultParameters);

    const callback = mockSegmentationService.subscribe.mock.calls[0][1];
    await callback({ segmentationId: 'test-id' });

    expect(cornerstoneTools.annotation.state.removeAnnotation).toHaveBeenCalledWith('annotation-1');
  });

  it('should filter out segment index 0', async () => {
    const mockSegmentation = {
      segments: {
        0: { segmentIndex: 0 },
        1: { segmentIndex: 1 },
      },
    };

    const mockAnnotations = [
      {
        annotationUID: 'annotation-0',
        metadata: {
          toolName: 'SegmentBidirectional',
          segmentationId: 'test-id',
          segmentIndex: 0,
        },
      },
      {
        annotationUID: 'annotation-1',
        metadata: {
          toolName: 'SegmentBidirectional',
          segmentationId: 'test-id',
          segmentIndex: 1,
        },
      },
    ];

    mockSegmentationService.getSegmentation.mockReturnValue(mockSegmentation);
    (cornerstoneTools.annotation.state.getAllAnnotations as jest.Mock).mockReturnValue(
      mockAnnotations
    );

    setupSegmentationModifiedHandler(defaultParameters);

    const callback = mockSegmentationService.subscribe.mock.calls[0][1];
    await callback({ segmentationId: 'test-id' });

    expect(cornerstoneTools.annotation.state.removeAnnotation).toHaveBeenCalledWith('annotation-0');
  });

  it('should handle no bidirectional annotations', async () => {
    const mockSegmentation = {
      segments: {
        1: { segmentIndex: 1 },
      },
    };

    const mockAnnotations = [
      {
        annotationUID: 'annotation-1',
        metadata: {
          toolName: 'OtherTool',
          segmentationId: 'test-id',
          segmentIndex: 1,
        },
      },
    ];

    mockSegmentationService.getSegmentation.mockReturnValue(mockSegmentation);
    (cornerstoneTools.annotation.state.getAllAnnotations as jest.Mock).mockReturnValue(
      mockAnnotations
    );

    setupSegmentationModifiedHandler(defaultParameters);

    const callback = mockSegmentationService.subscribe.mock.calls[0][1];
    await callback({ segmentationId: 'test-id' });

    expect(cornerstoneTools.annotation.state.removeAnnotation).not.toHaveBeenCalled();
  });

  it('should handle mixed annotation types and segmentation IDs', async () => {
    const mockSegmentation = {
      segments: {
        1: { segmentIndex: 1 },
      },
    };

    const mockAnnotations = [
      {
        annotationUID: 'keep-1',
        metadata: {
          toolName: 'SegmentBidirectional',
          segmentationId: 'test-id',
          segmentIndex: 1,
        },
      },
      {
        annotationUID: 'remove-1',
        metadata: {
          toolName: 'SegmentBidirectional',
          segmentationId: 'test-id',
          segmentIndex: 2,
        },
      },
      {
        annotationUID: 'keep-2',
        metadata: {
          toolName: 'SegmentBidirectional',
          segmentationId: 'other-id',
          segmentIndex: 2,
        },
      },
      {
        annotationUID: 'keep-3',
        metadata: {
          toolName: 'OtherTool',
          segmentationId: 'test-id',
          segmentIndex: 2,
        },
      },
    ];

    mockSegmentationService.getSegmentation.mockReturnValue(mockSegmentation);
    (cornerstoneTools.annotation.state.getAllAnnotations as jest.Mock).mockReturnValue(
      mockAnnotations
    );

    setupSegmentationModifiedHandler(defaultParameters);

    const callback = mockSegmentationService.subscribe.mock.calls[0][1];
    await callback({ segmentationId: 'test-id' });

    expect(cornerstoneTools.annotation.state.removeAnnotation).toHaveBeenCalledTimes(1);
    expect(cornerstoneTools.annotation.state.removeAnnotation).toHaveBeenCalledWith('remove-1');
  });
});
