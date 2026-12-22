import { SegmentationRepresentations } from '@cornerstonejs/tools/enums';
import { createSegmentationForViewport } from './createSegmentationForViewport';
import { promptDimensionGroupScope } from './promptDimensionGroupScope';

jest.mock('./promptDimensionGroupScope', () => ({
  promptDimensionGroupScope: jest.fn(),
}));

function createServicesManager(
  isDynamicVolume: boolean,
  { display, dimensionGroupNumber = 3 }: { display?: object; dimensionGroupNumber?: number } = {}
) {
  const segmentationService = {
    getSegmentations: jest.fn(() => []),
    createLabelmapForDisplaySet: jest.fn(async (_ds, { segmentationId }) => segmentationId),
    createContourForDisplaySet: jest.fn(async (_ds, { segmentationId }) => segmentationId),
    addSegmentationRepresentation: jest.fn(),
    setActiveSegmentation: jest.fn(),
  };
  const assignments = new Map<string, Record<string, unknown>>([
    ['vp', { viewportId: 'vp', source: 'ds', ...(display ? { display } : {}) }],
  ]);
  const viewportGridService = {
    isLocked: jest.fn(() => false),
    get: jest.fn((id: string) => assignments.get(id)),
    update: jest.fn((id: string, { display }: { display: object }) => {
      const previous = assignments.get(id);
      assignments.set(id, {
        ...previous,
        display: { ...(previous.display as object), ...display },
      });
    }),
  };
  const servicesManager = {
    services: {
      viewportGridService,
      displaySetService: {
        getDisplaySetByUID: () => ({ displaySetInstanceUID: 'ds', isDynamicVolume }),
      },
      segmentationService,
      uiDialogService: {},
      cornerstoneViewportService: {
        getCornerstoneViewport: () => ({
          getViewReference: () => ({ dimensionGroupNumber }),
        }),
      },
    },
  };
  return {
    servicesManager: servicesManager as never,
    segmentationService,
    viewportGridService,
    assignments,
  };
}

describe('createSegmentationForViewport', () => {
  beforeEach(() => jest.clearAllMocks());

  it('creates over the source the pane draws and makes the pane edit it, in its assignment', async () => {
    const { servicesManager, segmentationService, assignments } = createServicesManager(false, {
      display: { collections: { seg: 'view', default: 'view' }, editing: false },
    });

    const id = await createSegmentationForViewport(servicesManager, {
      viewportId: 'vp',
      options: { segmentationId: 'new' },
      segmentationType: SegmentationRepresentations.Labelmap,
    });

    expect(id).toBe('new');
    expect(segmentationService.createLabelmapForDisplaySet).toHaveBeenCalledWith(
      expect.objectContaining({ displaySetInstanceUID: 'ds' }),
      expect.objectContaining({ segmentationId: 'new', labelIsGenerated: true })
    );
    expect(segmentationService.setActiveSegmentation).toHaveBeenCalledWith('vp', 'new');
    expect(assignments.get('vp').display).toEqual({
      collections: { seg: 'view', default: 'edit' },
      editing: true,
    });
  });

  it('never enables editing in a view-only viewport', async () => {
    const { servicesManager, viewportGridService, segmentationService } =
      createServicesManager(false);
    viewportGridService.isLocked.mockReturnValue(true);
    expect(
      await createSegmentationForViewport(servicesManager, {
        viewportId: 'vp',
        segmentationType: SegmentationRepresentations.Labelmap,
      })
    ).toBeUndefined();
    expect(segmentationService.createLabelmapForDisplaySet).not.toHaveBeenCalled();
    expect(viewportGridService.update).not.toHaveBeenCalled();
  });

  it('creates nothing for a pane without a source', async () => {
    const { servicesManager, segmentationService, assignments } = createServicesManager(false);
    assignments.delete('vp');

    const id = await createSegmentationForViewport(servicesManager, {
      viewportId: 'vp',
      segmentationType: SegmentationRepresentations.Labelmap,
    });

    expect(id).toBeUndefined();
    expect(segmentationService.createLabelmapForDisplaySet).not.toHaveBeenCalled();
  });
});

describe('createSegmentationForViewport on a 4D display set', () => {
  beforeEach(() => jest.clearAllMocks());

  it('creates no segmentation when the user cancels the dialog', async () => {
    (promptDimensionGroupScope as jest.Mock).mockResolvedValue(undefined);
    const { servicesManager, segmentationService } = createServicesManager(true);

    const result = await createSegmentationForViewport(servicesManager, {
      viewportId: 'vp',
      segmentationType: SegmentationRepresentations.Labelmap,
    });

    expect(result).toBeUndefined();
    expect(segmentationService.createLabelmapForDisplaySet).not.toHaveBeenCalled();
  });

  it('creates no segmentation when the pane changes series during the dialog', async () => {
    const { servicesManager, segmentationService, assignments } = createServicesManager(true);
    (promptDimensionGroupScope as jest.Mock).mockImplementation(async () => {
      assignments.set('vp', { viewportId: 'vp', source: 'other' });
      return 'all';
    });

    const result = await createSegmentationForViewport(servicesManager, {
      viewportId: 'vp',
      segmentationType: SegmentationRepresentations.Labelmap,
    });

    expect(result).toBeUndefined();
    expect(segmentationService.createLabelmapForDisplaySet).not.toHaveBeenCalled();
  });

  it('makes one labelmap of the dimension group the pane shows', async () => {
    (promptDimensionGroupScope as jest.Mock).mockResolvedValue('all');
    const { servicesManager, segmentationService } = createServicesManager(true, {
      dimensionGroupNumber: 4,
    });

    await createSegmentationForViewport(servicesManager, {
      viewportId: 'vp',
      options: { segmentationId: 'seg' },
      segmentationType: SegmentationRepresentations.Labelmap,
    });

    expect(segmentationService.createLabelmapForDisplaySet).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ dimensionGroupScope: 'all', dimensionGroupNumber: 4 })
    );
  });

  it('skips the dialog when the caller gives dimensionGroupScope', async () => {
    const { servicesManager, segmentationService } = createServicesManager(true);

    await createSegmentationForViewport(servicesManager, {
      viewportId: 'vp',
      options: { dimensionGroupScope: 'each', segmentationId: 'seg' },
      segmentationType: SegmentationRepresentations.Labelmap,
    });

    expect(promptDimensionGroupScope).not.toHaveBeenCalled();
    const [, options] = segmentationService.createLabelmapForDisplaySet.mock.calls[0];
    expect(options).toEqual(expect.objectContaining({ dimensionGroupScope: 'each' }));
    expect(options).not.toHaveProperty('dimensionGroupNumber');
  });

  it('shows no dialog for a contour', async () => {
    const { servicesManager, segmentationService } = createServicesManager(true);

    await createSegmentationForViewport(servicesManager, {
      viewportId: 'vp',
      options: { segmentationId: 'seg' },
      segmentationType: SegmentationRepresentations.Contour,
    });

    expect(promptDimensionGroupScope).not.toHaveBeenCalled();
    expect(segmentationService.createContourForDisplaySet).toHaveBeenCalled();
  });
});
