import { cache, metaData } from '@cornerstonejs/core';
import { segmentation as cstSegmentation } from '@cornerstonejs/tools';
import { SegmentationRepresentations } from '@cornerstonejs/tools/enums';
import SegmentationService from '../services/SegmentationService/SegmentationService';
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

  it('creates over the source the pane draws and makes the pane edit it, in its content', async () => {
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

/** With OHIF's own service and Cornerstone's store: the images that the new mask names. */
describe('createSegmentationForViewport on a 4D series that a pane draws over another one', () => {
  const GROUPS = 4;
  const SLICES = 3;
  const idsOf = (group: number) =>
    Array.from({ length: SLICES }, (_, slice) => `fusion:${group}:${slice}`);
  const dimensionGroups = Array.from({ length: GROUPS }, (_, index) => idsOf(index + 1));
  const provider = (type: string, imageId: string) => {
    if (type !== 'imagePlaneModule' || !String(imageId).startsWith('fusion:')) {
      return undefined;
    }
    return {
      rows: 2,
      columns: 2,
      rowCosines: [1, 0, 0],
      columnCosines: [0, 1, 0],
      imageOrientationPatient: [1, 0, 0, 0, 1, 0],
      imagePositionPatient: [0, 0, Number(imageId.split(':')[2])],
      pixelSpacing: [1, 1],
      rowPixelSpacing: 1,
      columnPixelSpacing: 1,
      sliceThickness: 1,
      frameOfReferenceUID: 'FOR',
    };
  };
  const pet = {
    displaySetInstanceUID: 'pet',
    Modality: 'PT',
    isDynamicVolume: true,
    volumeId: 'pet-volume',
    imageIds: dimensionGroups.flat(),
    dynamicVolumeInfo: { dimensionGroups },
  };
  let service: SegmentationService;

  beforeAll(() => metaData.addProvider(provider, 100000));
  afterAll(() => metaData.removeProvider(provider));
  afterEach(() => {
    service.destroy();
    cstSegmentation.removeAllSegmentations();
    cache.purgeCache();
    jest.restoreAllMocks();
  });

  /** A pane over a CT, or over another 4D series, that draws the PET as a layer. */
  function fusionPane({
    own,
    volume,
    base = { displaySetId: 'ct' },
  }: {
    own?: number;
    volume?: { dimensionGroupNumber: number };
    base?: { displaySetId: string; dimensionGroupNumber?: number };
  }) {
    jest.spyOn(cache, 'getVolume').mockImplementation(id =>
      volume && id === pet.volumeId
        ? (Object.assign(volume, {
            isDynamicVolume: () => true,
            numDimensionGroups: GROUPS,
          }) as never)
        : undefined
    );
    const { servicesManager, assignments } = createServicesManager(true);
    const { services } = servicesManager as { services: Record<string, unknown> };
    const viewport = {
      getViewReference: () => base,
      getViewState: () => ({ dimensionGroupNumber: own }),
    };
    Object.assign(services, {
      displaySetService: { getDisplaySetByUID: () => pet, getActiveDisplaySets: () => [pet] },
      cornerstoneViewportService: { getCornerstoneViewport: () => viewport },
      customizationService: { getCustomization: () => undefined },
      uiNotificationService: { show: () => undefined },
    });
    service = new SegmentationService({ servicesManager });
    service.onModeEnter();
    // Drawing it in the pane is not the subject here.
    jest.spyOn(service, 'addSegmentationRepresentation').mockResolvedValue(undefined);
    jest.spyOn(service, 'setActiveSegmentation').mockReturnValue(undefined);
    services.segmentationService = service;
    assignments.set('vp', { viewportId: 'vp', source: 'ct' });
    const create = async (dimensionGroupScope: 'all' | 'each') => {
      const segmentationId = await createSegmentationForViewport(servicesManager, {
        viewportId: 'vp',
        options: { displaySetInstanceUID: 'pet', dimensionGroupScope },
        segmentationType: SegmentationRepresentations.Labelmap,
      });
      return () =>
        cstSegmentation.state.getSegmentation(segmentationId).representationData.Labelmap
          .referencedImageIds;
    };
    return { create };
  }

  it.each([
    ['follows the volume', undefined, 1],
    ['follows the volume', undefined, 4],
    ['has a group of its own', 2, 4],
  ])(
    'names the images of the group on display, when the pane %s (%s, %s)',
    async (_, own, shared) => {
      const volume = { dimensionGroupNumber: shared };
      const { create } = fusionPane({ own, volume });
      const images = await create('all');
      expect(images()).toEqual(idsOf(own ?? shared));
      // The images stay those it was made over, whatever the pane shows next.
      volume.dimensionGroupNumber = 3;
      expect(images()).toEqual(idsOf(own ?? shared));
    }
  );

  it('names the images of every group when each one gets a mask', async () => {
    const { create } = fusionPane({ volume: { dimensionGroupNumber: 1 } });
    expect((await create('each'))()).toEqual(pet.imageIds);
  });

  it('takes no group from the series below while the 4D series has no volume', async () => {
    const { create } = fusionPane({ base: { displaySetId: 'other4D', dimensionGroupNumber: 1 } });
    // The middle one, as for a series that no pane shows.
    expect((await create('all'))()).toEqual(idsOf(3));
  });
});
