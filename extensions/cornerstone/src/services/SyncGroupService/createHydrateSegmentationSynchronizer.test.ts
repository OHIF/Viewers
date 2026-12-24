import { getEnabledElementByViewportId } from '@cornerstonejs/core';
import { SynchronizerManager } from '@cornerstonejs/tools';
import createHydrateSegmentationSynchronizer from './createHydrateSegmentationSynchronizer';

jest.mock('@cornerstonejs/core', () => ({
  ...jest.requireActual('@cornerstonejs/core'),
  getEnabledElementByViewportId: jest.fn(),
}));

jest.mock('@cornerstonejs/tools', () => ({
  ...jest.requireActual('@cornerstonejs/tools'),
  SynchronizerManager: {
    createSynchronizer: jest.fn(),
  },
}));

describe('createHydrateSegmentationSynchronizer', () => {
  const createSynchronizerMock = SynchronizerManager.createSynchronizer as jest.Mock;
  const getEnabledElementMock = getEnabledElementByViewportId as jest.Mock;

  const displaySets: Record<
    string,
    { displaySetInstanceUID: string; isReconstructable?: boolean }
  > = {
    'ds-localizer': { displaySetInstanceUID: 'ds-localizer', isReconstructable: false },
    'ds-axial': { displaySetInstanceUID: 'ds-axial', isReconstructable: true },
    'ds-lung': { displaySetInstanceUID: 'ds-lung', isReconstructable: true },
    'ds-unknown': { displaySetInstanceUID: 'ds-unknown' },
  };

  let mockServicesManager: AppTypes.ServicesManager;
  let callback: (
    synchronizerInstance: unknown,
    sourceViewport: { viewportId: string },
    targetViewport: { viewportId: string },
    sourceEvent: Event
  ) => Promise<void>;

  beforeEach(() => {
    jest.clearAllMocks();

    mockServicesManager = {
      services: {
        segmentationService: {
          getSegmentationRepresentations: jest.fn().mockReturnValue([]),
          addSegmentationRepresentation: jest.fn().mockResolvedValue(undefined),
          isSegmentationReconstructable: jest.fn().mockReturnValue(true),
        },
        cornerstoneViewportService: {
          getViewportInfo: jest.fn((vpId: string) => ({
            getViewportData: () => ({
              data: [
                {
                  displaySetInstanceUID: vpId.startsWith('vp-localizer')
                    ? 'ds-localizer'
                    : vpId === 'vp-lung'
                      ? 'ds-lung'
                      : vpId === 'vp-unknown'
                        ? 'ds-unknown'
                        : 'ds-axial',
                },
              ],
            }),
          })),
        },
        displaySetService: {
          getDisplaySetByUID: jest.fn((uid: string) => displaySets[uid]),
        },
      },
    } as unknown as AppTypes.ServicesManager;

    getEnabledElementMock.mockImplementation(() => ({
      viewport: {
        getFrameOfReferenceUID: () => 'shared-for-uid',
        type: 'orthographic',
      },
    }));

    createHydrateSegmentationSynchronizer('hydrate-seg', {
      servicesManager: mockServicesManager,
      options: {},
    });

    callback = createSynchronizerMock.mock.calls[0][2];
  });

  it('skips synchronizing a non-reconstructable source display set onto a different reconstructable target', async () => {
    await callback(
      {},
      { viewportId: 'vp-localizer' },
      { viewportId: 'vp-axial' },
      new CustomEvent('SEGMENTATION_REPRESENTATION_MODIFIED', {
        detail: { segmentationId: 'seg-1', type: 'Labelmap' },
      })
    );

    expect(
      mockServicesManager.services.segmentationService.addSegmentationRepresentation
    ).not.toHaveBeenCalled();
  });

  it('skips synchronizing a reconstructable source display set onto a non-reconstructable target', async () => {
    await callback(
      {},
      { viewportId: 'vp-axial' },
      { viewportId: 'vp-localizer' },
      new CustomEvent('SEGMENTATION_REPRESENTATION_MODIFIED', {
        detail: { segmentationId: 'seg-1', type: 'Labelmap' },
      })
    );

    expect(
      mockServicesManager.services.segmentationService.addSegmentationRepresentation
    ).not.toHaveBeenCalled();
  });

  it('synchronizes across different reconstructable display sets sharing FrameOfReferenceUID', async () => {
    await callback(
      {},
      { viewportId: 'vp-axial' },
      { viewportId: 'vp-lung' },
      new CustomEvent('SEGMENTATION_REPRESENTATION_MODIFIED', {
        detail: { segmentationId: 'seg-1', type: 'Labelmap' },
      })
    );

    expect(
      mockServicesManager.services.segmentationService.addSegmentationRepresentation
    ).toHaveBeenCalledTimes(1);
    expect(
      mockServicesManager.services.segmentationService.addSegmentationRepresentation
    ).toHaveBeenCalledWith('vp-lung', {
      segmentationId: 'seg-1',
      type: 'Labelmap',
      config: { blendMode: undefined },
    });
  });

  it('synchronizes two distinct non-reconstructable viewports that share the same display set', async () => {
    await callback(
      {},
      { viewportId: 'vp-localizer-1' },
      { viewportId: 'vp-localizer-2' },
      new CustomEvent('SEGMENTATION_REPRESENTATION_MODIFIED', {
        detail: { segmentationId: 'seg-1', type: 'Labelmap' },
      })
    );

    expect(
      mockServicesManager.services.segmentationService.addSegmentationRepresentation
    ).toHaveBeenCalledTimes(1);
    expect(
      mockServicesManager.services.segmentationService.addSegmentationRepresentation
    ).toHaveBeenCalledWith('vp-localizer-2', {
      segmentationId: 'seg-1',
      type: 'Labelmap',
      config: { blendMode: undefined },
    });
  });

  it('fails open when display set isReconstructable metadata is undefined', async () => {
    await callback(
      {},
      { viewportId: 'vp-axial' },
      { viewportId: 'vp-unknown' },
      new CustomEvent('SEGMENTATION_REPRESENTATION_MODIFIED', {
        detail: { segmentationId: 'seg-1', type: 'Labelmap' },
      })
    );

    expect(
      mockServicesManager.services.segmentationService.addSegmentationRepresentation
    ).toHaveBeenCalledTimes(1);
  });

  it('preserves pure contour synchronization across different display sets sharing FrameOfReferenceUID', async () => {
    await callback(
      {},
      { viewportId: 'vp-localizer' },
      { viewportId: 'vp-axial' },
      new CustomEvent('SEGMENTATION_REPRESENTATION_MODIFIED', {
        detail: { segmentationId: 'contour-seg', type: 'Contour' },
      })
    );

    expect(
      mockServicesManager.services.segmentationService.addSegmentationRepresentation
    ).toHaveBeenCalledTimes(1);
    expect(
      mockServicesManager.services.segmentationService.addSegmentationRepresentation
    ).toHaveBeenCalledWith('vp-axial', {
      segmentationId: 'contour-seg',
      type: 'Contour',
      config: { blendMode: undefined },
    });
  });
});
