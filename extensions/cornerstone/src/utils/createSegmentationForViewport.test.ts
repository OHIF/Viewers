import { SegmentationRepresentations } from '@cornerstonejs/tools/enums';
import { createSegmentationForViewport } from './createSegmentationForViewport';
import { promptTimePointScope } from './promptTimePointScope';

jest.mock('./promptTimePointScope', () => ({
  promptTimePointScope: jest.fn(),
}));

function createServicesManager(isDynamicVolume: boolean) {
  const segmentationService = {
    getSegmentations: jest.fn(() => []),
    createLabelmapForDisplaySet: jest.fn(async (_ds, { segmentationId }) => segmentationId),
    createContourForDisplaySet: jest.fn(async (_ds, { segmentationId }) => segmentationId),
    setActiveSegmentation: jest.fn(),
    getViewportDisplay: jest.fn(() => ({ drawTo: 'reader', check: () => ({ allowed: true }) })),
  };
  const viewports = new Map([['vp', { displaySetInstanceUIDs: ['ds'] }]]);
  const servicesManager = {
    services: {
      viewportGridService: {
        getState: () => ({ viewports }),
      },
      displaySetService: {
        getDisplaySetByUID: () => ({ displaySetInstanceUID: 'ds', isDynamicVolume }),
      },
      segmentationService,
      uiDialogService: {},
      cornerstoneViewportService: { getCornerstoneViewport: () => undefined },
    },
  };
  return { servicesManager: servicesManager as never, segmentationService, viewports };
}

describe('createSegmentationForViewport on a 4D display set', () => {
  beforeEach(() => jest.clearAllMocks());

  it('creates no segmentation when the user cancels the dialog', async () => {
    (promptTimePointScope as jest.Mock).mockResolvedValue(undefined);
    const { servicesManager, segmentationService } = createServicesManager(true);

    const result = await createSegmentationForViewport(servicesManager, {
      viewportId: 'vp',
      segmentationType: SegmentationRepresentations.Labelmap,
    });

    expect(result).toBeUndefined();
    expect(segmentationService.createLabelmapForDisplaySet).not.toHaveBeenCalled();
  });

  it('creates no segmentation when the viewport changes series during the dialog', async () => {
    const { servicesManager, segmentationService, viewports } = createServicesManager(true);
    (promptTimePointScope as jest.Mock).mockImplementation(async () => {
      viewports.set('vp', { displaySetInstanceUIDs: ['other'] });
      return 'all';
    });

    const result = await createSegmentationForViewport(servicesManager, {
      viewportId: 'vp',
      segmentationType: SegmentationRepresentations.Labelmap,
    });

    expect(result).toBeUndefined();
    expect(segmentationService.createLabelmapForDisplaySet).not.toHaveBeenCalled();
  });

  it('skips the dialog when the caller gives timePointScope', async () => {
    const { servicesManager, segmentationService } = createServicesManager(true);

    await createSegmentationForViewport(servicesManager, {
      viewportId: 'vp',
      options: { timePointScope: 'each', segmentationId: 'seg' },
      segmentationType: SegmentationRepresentations.Labelmap,
    });

    expect(promptTimePointScope).not.toHaveBeenCalled();
    expect(segmentationService.createLabelmapForDisplaySet).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ timePointScope: 'each', collectionId: 'reader' })
    );
    expect(segmentationService.setActiveSegmentation).toHaveBeenCalledWith('vp', 'seg');
  });

  it('does not create a mask from a view-only pane', async () => {
    const { servicesManager, segmentationService } = createServicesManager(false);
    segmentationService.getViewportDisplay.mockReturnValue({
      drawTo: undefined,
      check: () => ({ allowed: false }),
    });
    const result = await createSegmentationForViewport(servicesManager, {
      viewportId: 'vp',
      segmentationType: SegmentationRepresentations.Labelmap,
    });
    expect(result).toBeUndefined();
    expect(segmentationService.createLabelmapForDisplaySet).not.toHaveBeenCalled();
    expect(segmentationService.setActiveSegmentation).not.toHaveBeenCalled();
  });

  it('shows no dialog for a contour', async () => {
    const { servicesManager, segmentationService } = createServicesManager(true);

    await createSegmentationForViewport(servicesManager, {
      viewportId: 'vp',
      options: { segmentationId: 'seg' },
      segmentationType: SegmentationRepresentations.Contour,
    });

    expect(promptTimePointScope).not.toHaveBeenCalled();
    expect(segmentationService.createContourForDisplaySet).toHaveBeenCalled();
  });
});
