import { getRenderingEngine, metaData, utilities as csUtilities } from '@cornerstonejs/core';
import imageSliceSyncCallback from '@cornerstonejs/tools/synchronizers/callbacks/imageSliceSyncCallback';
import calculateViewportRegistrations from './calculateViewportRegistrations';
import toggleImageSliceSync from './toggleImageSliceSync';

jest.mock('@cornerstonejs/core', () => {
  const actualMetaData = jest.requireActual('@cornerstonejs/core/metaData');
  const actualSpatialRegistrationProvider = jest.requireActual(
    '@cornerstonejs/core/utilities/spatialRegistrationMetadataProvider'
  ).default;
  const actualCalculateSpatialRegistration = jest.requireActual(
    '@cornerstonejs/core/utilities/calculateViewportsSpatialRegistration'
  ).default;

  class MockVolumeViewport {}

  return {
    ActorRenderMode: {
      CPU_VOLUME: 'CPU_VOLUME',
      VTK_VOLUME_SLICE: 'VTK_VOLUME_SLICE',
    },
    VolumeViewport: MockVolumeViewport,
    getRenderingEngine: jest.fn(),
    metaData: actualMetaData,
    utilities: {
      spatialRegistrationMetadataProvider: actualSpatialRegistrationProvider,
      calculateViewportsSpatialRegistration: actualCalculateSpatialRegistration,
      viewportIsInVolumeMode: jest.fn(() => false),
      jumpToSlice: jest.fn(),
    },
  };
});

describe('imageSliceSync spatial registration (#6595)', () => {
  const renderingEngineId = 'rendering-engine-1';
  const imagePlanes = new Map<
    string,
    {
      frameOfReferenceUID?: string;
      imageOrientationPatient: number[];
      imagePositionPatient: [number, number, number];
    }
  >();

  const testMetadataProvider = (type: string, imageId: string) => {
    if (type === 'imagePlaneModule') {
      return imagePlanes.get(imageId);
    }
  };

  beforeAll(() => {
    metaData.addProvider(testMetadataProvider, 10000);
  });

  afterAll(() => {
    metaData.removeProvider(testMetadataProvider);
  });

  const clearRegistrations = (ids: string[]) => {
    for (const id1 of ids) {
      for (const id2 of ids) {
        csUtilities.spatialRegistrationMetadataProvider.add([id1, id2], undefined);
      }
    }
  };

  function createMockStackViewport({
    id,
    frameOfReferenceUID,
    zPositions,
    initialIndex = 0,
  }: {
    id: string;
    frameOfReferenceUID?: string;
    zPositions: number[];
    initialIndex?: number;
  }) {
    let currentIndex = initialIndex;
    const element = document.createElement('div');
    const imageIds = zPositions.map((z, idx) => {
      const imageId = `test:${id}:${idx}`;
      imagePlanes.set(imageId, {
        frameOfReferenceUID,
        imageOrientationPatient: [1, 0, 0, 0, 1, 0],
        imagePositionPatient: [0, 0, z],
      });
      return imageId;
    });

    return {
      id,
      element,
      getRenderingEngine: () => ({ id: renderingEngineId }),
      getFrameOfReferenceUID: () => frameOfReferenceUID,
      getCamera: () => ({ viewPlaneNormal: [0, 0, 1] }),
      getImageIds: () => imageIds,
      getCurrentImageIdIndex: () => currentIndex,
      getCurrentImageId: () => imageIds[currentIndex],
      setImageIdIndex: (nextIndex: number) => {
        currentIndex = nextIndex;
      },
    };
  }

  beforeEach(() => {
    jest.clearAllMocks();
    imagePlanes.clear();
    clearRegistrations(['vp-1', 'vp-2', 'vp-3']);
    (csUtilities.jumpToSlice as jest.Mock).mockResolvedValue(undefined);
  });

  it('preserves initial slice offset on the first movement across different Frames of Reference', async () => {
    // Reproduce exact z-positions from issue #6595:
    // vp-1 (FOR-1): image 1 at z = -30, jump to image 41 at z = -130, 5 notches later at z = -142.5
    // vp-2 (FOR-2): lined up at z = -111 (81 mm offset), expected z = -211 after jump and z = -223 5 notches later
    const vp1 = createMockStackViewport({
      id: 'vp-1',
      frameOfReferenceUID: '1.2.840.10008.for.1',
      zPositions: [-30, -130, -142.5],
      initialIndex: 0,
    });
    const vp2 = createMockStackViewport({
      id: 'vp-2',
      frameOfReferenceUID: '1.2.840.10008.for.2',
      zPositions: [-30, -111, -123, -211, -223],
      initialIndex: 1, // z = -111
    });

    const viewportsById: Record<string, any> = {
      'vp-1': vp1,
      'vp-2': vp2,
    };

    (getRenderingEngine as jest.Mock).mockReturnValue({
      id: renderingEngineId,
      getViewport: (id: string) => viewportsById[id],
    });

    const syncGroupService = {
      getSynchronizersForViewport: jest.fn(() => []),
      addViewportToSyncGroup: jest.fn(),
      removeViewportFromSyncGroup: jest.fn(),
    };

    const gridViewports = new Map([
      [
        'vp-1',
        {
          viewportOptions: { viewportId: 'vp-1' },
          displaySetInstanceUIDs: ['ds-1'],
        },
      ],
      [
        'vp-2',
        {
          viewportOptions: { viewportId: 'vp-2' },
          displaySetInstanceUIDs: ['ds-2'],
        },
      ],
    ]);

    const servicesManager = {
      services: {
        syncGroupService,
        viewportGridService: { getState: () => ({ viewports: gridViewports }) },
        displaySetService: { getDisplaySetByUID: () => ({ isReconstructable: true }) },
        cornerstoneViewportService: {
          getCornerstoneViewport: (id: string) => viewportsById[id],
        },
      },
    };

    // Turn on Image Slice Sync while vp-1 is at z = -30 and vp-2 is at z = -111 (81 mm offset)
    toggleImageSliceSync({ servicesManager } as any);

    // First movement in vp-1: jump directly to z = -130
    vp1.setImageIdIndex(1);

    const mockSynchronizer = {
      getOptions: () => ({}),
    };

    await imageSliceSyncCallback(
      mockSynchronizer as any,
      { viewportId: 'vp-1', renderingEngineId },
      { viewportId: 'vp-2', renderingEngineId }
    );

    // vp-2 must follow the very first movement to z = -211 (index 3), keeping the 81 mm offset
    expect(csUtilities.jumpToSlice).toHaveBeenCalledTimes(1);
    expect(csUtilities.jumpToSlice).toHaveBeenCalledWith(vp2.element, {
      imageIndex: 3,
    });
    vp2.setImageIdIndex(3);

    // Subsequent scroll in vp-1 to z = -142.5 moves vp-2 to z = -223 (index 4)
    (csUtilities.jumpToSlice as jest.Mock).mockClear();
    vp1.setImageIdIndex(2);

    await imageSliceSyncCallback(
      mockSynchronizer as any,
      { viewportId: 'vp-1', renderingEngineId },
      { viewportId: 'vp-2', renderingEngineId }
    );

    expect(csUtilities.jumpToSlice).toHaveBeenCalledTimes(1);
    expect(csUtilities.jumpToSlice).toHaveBeenCalledWith(vp2.element, {
      imageIndex: 4,
    });
  });

  it('skips spatial registration for viewports sharing the same Frame of Reference', async () => {
    const sharedFOR = '1.2.840.10008.for.shared';
    const vp1 = createMockStackViewport({
      id: 'vp-1',
      frameOfReferenceUID: sharedFOR,
      zPositions: [-30, -111, -130],
      initialIndex: 0, // z = -30
    });
    const vp2 = createMockStackViewport({
      id: 'vp-2',
      frameOfReferenceUID: sharedFOR,
      zPositions: [-30, -111, -130],
      initialIndex: 1, // z = -111
    });

    const viewportsById: Record<string, any> = {
      'vp-1': vp1,
      'vp-2': vp2,
    };

    (getRenderingEngine as jest.Mock).mockReturnValue({
      id: renderingEngineId,
      getViewport: (id: string) => viewportsById[id],
    });

    calculateViewportRegistrations([
      { viewportId: 'vp-1', renderingEngineId },
      { viewportId: 'vp-2', renderingEngineId },
    ]);

    expect(
      csUtilities.spatialRegistrationMetadataProvider.get(
        'spatialRegistrationModule',
        'vp-2',
        'vp-1'
      )
    ).toBeUndefined();

    // Same-FOR series must synchronize to matching anatomical world z = -130 (index 2), not offset
    vp1.setImageIdIndex(2);
    await imageSliceSyncCallback(
      { getOptions: () => ({}) } as any,
      { viewportId: 'vp-1', renderingEngineId },
      { viewportId: 'vp-2', renderingEngineId }
    );

    expect(csUtilities.jumpToSlice).toHaveBeenCalledWith(vp2.element, {
      imageIndex: 2,
    });
  });

  it('registers only cross-Frame-of-Reference pairs when three viewports have mixed Frames of Reference', () => {
    const vp1 = createMockStackViewport({
      id: 'vp-1',
      frameOfReferenceUID: 'for-a',
      zPositions: [-10],
    });
    const vp2 = createMockStackViewport({
      id: 'vp-2',
      frameOfReferenceUID: 'for-a',
      zPositions: [-50],
    });
    const vp3 = createMockStackViewport({
      id: 'vp-3',
      frameOfReferenceUID: 'for-b',
      zPositions: [-90],
    });

    const viewportsById: Record<string, any> = {
      'vp-1': vp1,
      'vp-2': vp2,
      'vp-3': vp3,
    };

    (getRenderingEngine as jest.Mock).mockReturnValue({
      id: renderingEngineId,
      getViewport: (id: string) => viewportsById[id],
    });

    calculateViewportRegistrations([
      { viewportId: 'vp-1', renderingEngineId },
      { viewportId: 'vp-2', renderingEngineId },
      { viewportId: 'vp-3', renderingEngineId },
    ]);

    expect(
      csUtilities.spatialRegistrationMetadataProvider.get(
        'spatialRegistrationModule',
        'vp-2',
        'vp-1'
      )
    ).toBeUndefined();
    expect(
      csUtilities.spatialRegistrationMetadataProvider.get(
        'spatialRegistrationModule',
        'vp-3',
        'vp-1'
      )
    ).toBeDefined();
    expect(
      csUtilities.spatialRegistrationMetadataProvider.get(
        'spatialRegistrationModule',
        'vp-3',
        'vp-2'
      )
    ).toBeDefined();
  });

  it('safely skips missing rendering engines, missing viewports, or viewports without a current image', () => {
    const unloadedViewport = {
      id: 'vp-1',
      getFrameOfReferenceUID: () => 'for-a',
      getCurrentImageId: () => undefined,
    };
    const loadedViewport = createMockStackViewport({
      id: 'vp-2',
      frameOfReferenceUID: 'for-b',
      zPositions: [-10],
    });

    (getRenderingEngine as jest.Mock).mockImplementation((id: string) => {
      if (id === 'missing-engine') {
        return undefined;
      }
      return {
        id,
        getViewport: (vpId: string) => {
          if (vpId === 'vp-1') {
            return unloadedViewport;
          }
          if (vpId === 'vp-2') {
            return loadedViewport;
          }
          return undefined;
        },
      };
    });

    expect(() =>
      calculateViewportRegistrations([
        { viewportId: 'vp-1', renderingEngineId },
        { viewportId: 'vp-2', renderingEngineId },
        { viewportId: 'vp-missing', renderingEngineId },
        { viewportId: 'vp-2', renderingEngineId: 'missing-engine' },
      ])
    ).not.toThrow();

    expect(
      csUtilities.spatialRegistrationMetadataProvider.get(
        'spatialRegistrationModule',
        'vp-2',
        'vp-1'
      )
    ).toBeUndefined();
  });
});
