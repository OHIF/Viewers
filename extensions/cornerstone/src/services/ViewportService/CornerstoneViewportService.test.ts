import { useSegmentationPresentationStore } from '../../stores/useSegmentationPresentationStore';
import { Enums, displaySetRegistry, utilities } from '@cornerstonejs/core';
import type { PlanarViewport } from '@cornerstonejs/core';
import { utilities as csToolsUtils, annotation, display } from '@cornerstonejs/tools';
import { ViewportReadings } from '../SegmentationService/ViewportReadings';
import CornerstoneViewportService from './CornerstoneViewportService';
import * as viewportMounts from './viewportMounts';
import type { StackMountContext } from './viewportMounts';
import type ViewportInfo from './Viewport';
import type { StackViewportData, VolumeViewportData } from '../../types/CornerstoneCacheService';
import type { ViewportShape } from '../../utils/viewportDataShape';
import type { LutPresentation } from '../../types/Presentation';

jest.mock('@cornerstonejs/core', () => {
  const actual = jest.requireActual('@cornerstonejs/core');

  return {
    ...actual,
    utilities: { ...actual.utilities, jumpToSlice: jest.fn() },
  };
});

const { ViewportType } = Enums;

const imageIds = ['image-0', 'image-1', 'image-2', 'image-3', 'image-4'];

function makeServicesManager() {
  return {
    services: {
      displaySetService: { getDisplaySetByUID: jest.fn().mockReturnValue({}) },
      segmentationService: {
        readings: {
          mount: jest.fn(),
          release: jest.fn(),
          beforeChange: jest.fn(),
          isReview: () => false,
        },
      },
      syncGroupService: { getSynchronizersForViewport: jest.fn().mockReturnValue([]) },
      viewportGridService: {
        getState: () => ({ viewports: new Map() }),
        getDisplaySetsUIDsForViewport: jest.fn().mockReturnValue(['display-set']),
      },
    },
  } as unknown as AppTypes.ServicesManager;
}

function makeElement() {
  return { clientWidth: 100, clientHeight: 100 } as HTMLDivElement;
}

function makeViewportData(shape: ViewportShape): StackViewportData | VolumeViewportData {
  if (shape === 'stack') {
    return {
      viewportType: ViewportType.PLANAR,
      dataShapeType: 'stack',
      data: [{ StudyInstanceUID: 'study', displaySetInstanceUID: 'display-set', imageIds }],
    };
  }

  return {
    viewportType: shape === 'volume3d' ? ViewportType.VOLUME_3D : ViewportType.PLANAR,
    dataShapeType: shape,
    data: [{ studyInstanceUID: 'study', displaySetInstanceUID: 'display-set', imageIds }],
  };
}

/** A service with one enabled viewport that has the options and the data of the shape. */
function makeServiceWithViewport(shape: ViewportShape, viewportOptions = {}) {
  const service = new CornerstoneViewportService(makeServicesManager());
  service.enableViewport('viewport-1', makeElement());

  const viewportInfo = service.getViewportInfo('viewport-1');
  const viewportData = makeViewportData(shape);
  viewportInfo.setPublicViewportOptions(viewportOptions, viewportData.viewportType);
  viewportInfo.setViewportData(viewportData);

  return { service, viewportInfo, viewportData };
}

function addViewports(service: CornerstoneViewportService, shape: ViewportShape, count: number) {
  for (let index = 0; index < count; index++) {
    const viewportId = `${shape}-${index}`;
    service.enableViewport(viewportId, makeElement());
    service.getViewportInfo(viewportId).setViewportData(makeViewportData(shape));
  }
}

describe('navigation to a measurement', () => {
  const metadata = {
    FrameOfReferenceUID: 'frame',
    toolName: 'Length',
    displaySetId: 'ct',
    dimensionGroupNumber: 20,
  };
  const measurement = { uid: 'line', displaySetInstanceUID: 'ct', metadata };
  let readings: ViewportReadings;
  function setup(...modalities: string[]) {
    const servicesManager = makeServicesManager();
    readings = new ViewportReadings(servicesManager);
    Object.assign(servicesManager.services.segmentationService, { readings });
    const service = new CornerstoneViewportService(servicesManager);
    const viewports = new Map();
    jest.spyOn(service, 'getCornerstoneViewport').mockImplementation(id => viewports.get(id));
    annotation.state.addAnnotation({
      annotationUID: 'line',
      metadata,
      data: { handles: { points: [] } },
    } as never);
    modalities.forEach((Modality, index) => {
      const id = 'pane' + index;
      service.enableViewport(id, makeElement());
      const reference = {
        FrameOfReferenceUID: 'frame',
        displaySetId: 'ct',
        dimensionGroupNumber: index === 0 ? 10 : 20,
        viewPlaneNormal: [0, 0, 1],
      };
      const viewport = {
        id,
        renderingEngineId: 'engine',
        type: 'planar',
        getViewReference: () => reference,
        getFrameOfReferenceUID: () => 'frame',
        getDisplaySets: () => [{ displaySetId: 'ct' }],
        isReferenceViewable: jest.fn().mockReturnValue(true),
      };
      viewports.set(id, viewport);
      readings.mount(viewport as never, {
        displaySets: [{ Modality, displaySetInstanceUID: Modality } as never],
      });
    });
    return { service, viewports };
  }
  afterEach(() => {
    readings.clear();
    annotation.state.removeAllAnnotations();
  });
  it('prefers the pane displaying group 20 and skips hidden collections for every fallback', () => {
    const { service, viewports } = setup('CT', 'CT');
    const find = () =>
      service.findNavigationCompatibleViewportId('pane0', metadata, measurement.uid);
    const fallback = () => service.findUpdateableViewportConfiguration('pane0', measurement);
    expect(find()).toBe('pane1');
    display.forViewport(viewports.get('pane0')).set({ collections: {} });
    expect(fallback()?.viewportId).toBe('pane1');
    display.forViewport(viewports.get('pane1')).set({ collections: {} });
    expect(find()).toBeNull();
    expect(fallback()).toBeNull();
  });
  it.each(['SR', 'SEG', 'RTSTRUCT'])(
    'moves the sole %s pane without replacing the reading',
    Modality => {
      const { service, viewports } = setup(Modality);
      const find = () =>
        service.findNavigationCompatibleViewportId('pane0', metadata, measurement.uid);
      expect(find()).toBe('pane0');
      viewports.get('pane0').isReferenceViewable.mockReturnValue(false);
      expect(find()).toBeNull();
      expect(service.findUpdateableViewportConfiguration('pane0', measurement)).toBeNull();
    }
  );
});

describe('CornerstoneViewportService and the shape of the data', () => {
  afterEach(() => {
    jest.restoreAllMocks();
    (utilities.jumpToSlice as jest.Mock).mockClear();
  });

  describe('the initial image of a hanging protocol', () => {
    const getInitialImageIndex = (
      service: CornerstoneViewportService,
      viewportInfo: ViewportInfo,
      ids?: string[]
    ) =>
      (
        service as unknown as {
          _getInitialImageIndexForViewport: (info: ViewportInfo, ids?: string[]) => number;
        }
      )._getInitialImageIndexForViewport(viewportInfo, ids);

    it('a stack takes the preset from the number of its images', () => {
      const { service, viewportInfo } = makeServiceWithViewport('stack', {
        initialImageOptions: { preset: 'middle' },
      });

      expect(getInitialImageIndex(service, viewportInfo, imageIds)).toBe(2);
    });

    it('a stack takes the index, clipped to its images', () => {
      const { service, viewportInfo } = makeServiceWithViewport('stack', {
        initialImageOptions: { index: 99 },
      });

      expect(getInitialImageIndex(service, viewportInfo, imageIds)).toBe(4);
    });

    it('a stack mount gets the initial image of the preset', async () => {
      const { service, viewportInfo, viewportData } = makeServiceWithViewport('stack', {
        initialImageOptions: { preset: 'last' },
      });
      const mountStack = jest.spyOn(viewportMounts, 'mountStack').mockResolvedValue(undefined);
      const viewport = {
        id: 'viewport-1',
        element: { addEventListener: jest.fn() },
      } as unknown as PlanarViewport;

      await service._setStackViewport(viewport, viewportData as StackViewportData, viewportInfo);

      expect(mountStack).toHaveBeenCalledTimes(1);
      expect(mountStack.mock.calls[0][1].initialImageIndex).toBe(4);
    });

    it('a stack mount on the image of its position does not set that view reference again, and gives the framing back', async () => {
      const { service, viewportInfo, viewportData } = makeServiceWithViewport('stack', {});
      const mountStack = jest.spyOn(viewportMounts, 'mountStack').mockResolvedValue(undefined);
      const viewport = {
        id: 'viewport-1',
        type: ViewportType.PLANAR,
        element: { addEventListener: jest.fn() },
        isReferenceViewable: jest.fn().mockReturnValue(true),
        setViewReference: jest.fn(),
        setViewFraming: jest.fn(),
        getDisplaySets: () => [],
      } as unknown as PlanarViewport;
      jest.spyOn(service, 'getCornerstoneViewport').mockReturnValue(viewport);
      const viewReference = {
        FrameOfReferenceUID: 'frame-of-reference',
        referencedImageId: imageIds[3],
      };
      const viewFraming = { zoom: 1.5 };

      await service._setStackViewport(viewport, viewportData as StackViewportData, viewportInfo, {
        positionPresentation: { viewportType: 'stack', viewReference, viewFraming },
      } as never);

      expect(mountStack.mock.calls[0][1].initialImageIndex).toBe(3);
      expect(viewport.setViewReference).not.toHaveBeenCalled();
      expect(viewport.setViewFraming).toHaveBeenCalledWith(viewFraming);
    });

    it('a volume takes the preset from the number of slices of its viewport', () => {
      const { service, viewportInfo } = makeServiceWithViewport('volume', {
        viewportType: 'volume',
        initialImageOptions: { preset: 'last' },
      });
      jest
        .spyOn(service, 'getCornerstoneViewport')
        .mockReturnValue({ getNumberOfSlices: () => 11 } as unknown as PlanarViewport);

      expect(getInitialImageIndex(service, viewportInfo)).toBe(10);
    });

    it('a 3D volume has no initial image', () => {
      const { service, viewportInfo } = makeServiceWithViewport('volume3d', {
        viewportType: 'volume3d',
        initialImageOptions: { preset: 'last' },
      });

      expect(getInitialImageIndex(service, viewportInfo)).toBeUndefined();
    });

    /** Mounts a volume of 11 slices on the viewport of a service, the mount itself stubbed. */
    const mountVolume = async (
      viewportOptions: object,
      presentations: object,
      viewportProps: object = {}
    ) => {
      const { service } = makeServiceWithViewport('volume', {
        viewportType: 'volume',
        ...viewportOptions,
      });
      const viewport = {
        id: 'viewport-1',
        element: {},
        getNumberOfSlices: () => 11,
        isReferenceViewable: () => false,
        render: jest.fn(),
        ...viewportProps,
      } as unknown as PlanarViewport;
      const mountVolumes = jest.spyOn(viewportMounts, 'mountVolumes').mockResolvedValue(undefined);
      jest.spyOn(service, 'getCornerstoneViewport').mockReturnValue(viewport);

      await service.setVolumesForViewport(
        viewport,
        [{ volumeId: 'volume-1', displaySetInstanceUID: 'display-set', imageIds }],
        presentations
      );

      return { viewport, mountVolumes };
    };

    it('a volume mount jumps to the initial image of the preset', async () => {
      const { viewport, mountVolumes } = await mountVolume(
        { initialImageOptions: { preset: 'middle' } },
        {}
      );

      expect(mountVolumes).toHaveBeenCalledTimes(1);
      expect(utilities.jumpToSlice).toHaveBeenCalledTimes(1);
      expect(utilities.jumpToSlice).toHaveBeenCalledWith(viewport.element, { imageIndex: 5 });
    });

    it('a volume mount jumps to the initial image of the index', async () => {
      const { viewport } = await mountVolume({ initialImageOptions: { index: 3 } }, {});

      expect(utilities.jumpToSlice).toHaveBeenCalledWith(viewport.element, { imageIndex: 3 });
    });

    it('a volume mount with a position presentation keeps its position', async () => {
      await mountVolume(
        { initialImageOptions: { preset: 'middle' } },
        { positionPresentation: { viewportType: 'planar', viewReference: {} } }
      );

      expect(utilities.jumpToSlice).not.toHaveBeenCalled();
    });

    it('a volume mount with a position presentation starts its source at the view reference of that position', async () => {
      const viewReference = {
        FrameOfReferenceUID: 'frame-of-reference',
        viewPlaneNormal: [1, 0, 0],
        cameraFocalPoint: [12, 0, 0],
        referencedImageId: imageIds[1],
      };
      const { mountVolumes } = await mountVolume(
        { orientation: 'sagittal' },
        { positionPresentation: { viewportType: 'planar', viewReference } }
      );

      expect(mountVolumes.mock.calls[0][1].initialViewReference).toEqual(viewReference);
    });

    it('a volume mount does not start at a reference that its position presentation names by an image alone (the first segmented slice of an RT or SEG viewport)', async () => {
      const { mountVolumes } = await mountVolume(
        {},
        {
          positionPresentation: {
            viewportType: 'stack',
            viewReference: { referencedImageId: imageIds[1] },
          },
        }
      );

      expect(mountVolumes).toHaveBeenCalledTimes(1);
      expect(mountVolumes.mock.calls[0][1].initialViewReference).toBeUndefined();
    });

    it('a volume mount that started at the view reference of its position does not set it again, and gives the framing back', async () => {
      const viewReference = {
        FrameOfReferenceUID: 'frame-of-reference',
        viewPlaneNormal: [0, -1, 0],
        cameraFocalPoint: [0, 40, 0],
      };
      const viewFraming = { zoom: 2 };
      const { viewport } = await mountVolume(
        { orientation: 'coronal' },
        { positionPresentation: { viewportType: 'planar', viewReference, viewFraming } },
        {
          type: ViewportType.PLANAR,
          isReferenceViewable: jest.fn().mockReturnValue(true),
          setViewReference: jest.fn(),
          setViewFraming: jest.fn(),
          getDisplaySets: () => [],
        }
      );

      expect(viewport.setViewReference).not.toHaveBeenCalled();
      expect(viewport.setViewFraming).toHaveBeenCalledWith(viewFraming);
    });

    it('a volume mount that could not start at the view reference of its position sets it after the mount', async () => {
      const viewReference = {
        FrameOfReferenceUID: 'frame-of-reference',
        viewPlaneNormal: [0, 0, -1],
        cameraFocalPoint: [0, 0, 7],
      };
      const { viewport } = await mountVolume(
        { orientation: 'coronal' },
        { positionPresentation: { viewportType: 'planar', viewReference } },
        {
          type: ViewportType.PLANAR,
          isReferenceViewable: jest.fn((_ref, options) => Boolean(options?.withOrientation)),
          setViewReference: jest.fn(),
          setViewFraming: jest.fn(),
          getDisplaySets: () => [],
        }
      );

      expect(viewport.setViewReference).toHaveBeenCalledWith(viewReference);
    });

    it('a volume mount without initial image options does not jump', async () => {
      await mountVolume({}, {});

      expect(utilities.jumpToSlice).not.toHaveBeenCalled();
    });
  });

  describe('resize', () => {
    const spyOnResize = (service: CornerstoneViewportService) => {
      const internals = service as unknown as {
        performResize: () => void;
        enqueueViewportResizeRequest: () => void;
      };
      const performResize = jest.spyOn(internals, 'performResize').mockImplementation(() => {});
      const enqueue = jest
        .spyOn(internals, 'enqueueViewportResizeRequest')
        .mockImplementation(() => {});

      return { performResize, enqueue };
    };

    it('resizes at once with 12 stack viewports and 6 volume viewports', () => {
      const service = new CornerstoneViewportService(makeServicesManager());
      addViewports(service, 'stack', 12);
      addViewports(service, 'volume', 6);
      const { performResize, enqueue } = spyOnResize(service);

      service.resize();

      expect(performResize).toHaveBeenCalledTimes(1);
      expect(enqueue).not.toHaveBeenCalled();
      clearTimeout(service.gridResizeTimeOut);
    });

    it('queues the resize with 13 stack viewports', () => {
      const service = new CornerstoneViewportService(makeServicesManager());
      addViewports(service, 'stack', 13);
      const { performResize, enqueue } = spyOnResize(service);

      service.resize();

      expect(enqueue).toHaveBeenCalledTimes(1);
      expect(performResize).not.toHaveBeenCalled();
    });

    it('queues the resize with 7 volume viewports', () => {
      const service = new CornerstoneViewportService(makeServicesManager());
      addViewports(service, 'volume', 7);
      const { performResize, enqueue } = spyOnResize(service);

      service.resize();

      expect(enqueue).toHaveBeenCalledTimes(1);
      expect(performResize).not.toHaveBeenCalled();
    });

    it('a resize gives each viewport its framing back and leaves its slice to Cornerstone3D', () => {
      const { service } = makeServiceWithViewport('volume', { viewportType: 'volume' });
      const framing = { zoom: 1, pan: [0, 0] };
      const viewport = {
        id: 'viewport-1',
        type: Enums.ViewportType.PLANAR,
        getViewReference: () => ({
          FrameOfReferenceUID: 'frame-of-reference',
          viewPlaneNormal: [1, 0, 0],
          cameraFocalPoint: [-2.344, 0, 0],
          sliceIndex: 63,
        }),
        getViewFraming: () => framing,
        isReferenceViewable: () => true,
        setViewReference: jest.fn(),
        setViewFraming: jest.fn(),
      };
      const renderingEngine = {
        getViewports: () => [viewport],
        getViewport: () => viewport,
        resize: jest.fn(),
        render: jest.fn(),
        hasBeenDestroyed: false,
      };
      (service as unknown as { renderingEngine: unknown }).renderingEngine = renderingEngine;
      jest.spyOn(service, 'getRenderingEngine').mockReturnValue(renderingEngine as never);

      (service as unknown as { performResize: () => void }).performResize();

      expect(renderingEngine.resize).toHaveBeenCalledTimes(2);
      expect(viewport.setViewReference).not.toHaveBeenCalled();
      expect(viewport.setViewFraming).toHaveBeenCalledWith(framing);
    });

    it('does not count 3D viewports as volume viewports', () => {
      const service = new CornerstoneViewportService(makeServicesManager());
      addViewports(service, 'volume3d', 7);
      const { performResize, enqueue } = spyOnResize(service);

      service.resize();

      expect(performResize).toHaveBeenCalledTimes(1);
      expect(enqueue).not.toHaveBeenCalled();
      clearTimeout(service.gridResizeTimeOut);
    });
  });

  describe('the stored LUT presentation', () => {
    it('holds what a user set on each display set that the viewport shows, by its UID', () => {
      const { service } = makeServiceWithViewport('volume', { viewportType: 'volume' });
      const overrides = { ct: { voiRange: { lower: -160, upper: 240 } }, pt: { opacity: 0.4 } };
      const viewport = {
        type: Enums.ViewportType.PLANAR,
        getDisplaySets: () => [{ displaySetId: 'ct' }, { displaySetId: 'pt' }],
        getDisplaySetAppearance: jest.fn((displaySetId: string) => overrides[displaySetId]),
        getEffectiveDisplaySetAppearance: jest.fn(),
      };
      jest.spyOn(service, 'getCornerstoneViewport').mockReturnValue(viewport as never);

      const lutPresentation = (
        service as unknown as { _getLutPresentation: (id: string) => LutPresentation }
      )._getLutPresentation('viewport-1');

      expect(lutPresentation.appearances).toEqual(overrides);
      expect(viewport.getEffectiveDisplaySetAppearance).not.toHaveBeenCalled();
    });

    /** Mounts a stack with the options and the presentations given; gives the mount context. */
    const mountStack = async (displaySetOptions: object, presentations: object) => {
      const { service, viewportInfo, viewportData } = makeServiceWithViewport('stack');
      viewportInfo.setPublicDisplaySetOptions([displaySetOptions]);
      const mountStack = jest.spyOn(viewportMounts, 'mountStack').mockResolvedValue(undefined);
      const viewport = {
        id: 'viewport-1',
        element: { addEventListener: jest.fn() },
      } as unknown as PlanarViewport;

      await service._setStackViewport(
        viewport,
        viewportData as StackViewportData,
        viewportInfo,
        presentations
      );

      return mountStack.mock.calls[0][1] as StackMountContext;
    };

    const protocolOptions = {
      voi: { windowWidth: 400, windowCenter: 40 },
      colormap: { name: 'hsv' },
      opacity: 0.6,
    };

    it('a stack takes the window, the colormap and the opacity of its display set options', async () => {
      const context = await mountStack(protocolOptions, {});

      expect(context.appearance).toEqual({
        voiRange: utilities.windowLevel.toLowHighRange(400, 40),
        colormap: { name: 'hsv' },
        opacity: 0.6,
      });
    });

    it('a stack takes the stored appearance of its display set in place of the options', async () => {
      const stored = { voiRange: { lower: 0, upper: 10 }, invert: true };
      const context = await mountStack(protocolOptions, {
        lutPresentation: { viewportType: 'stack', appearances: { 'display-set': stored } },
      });

      expect(context.appearance).toEqual(stored);
    });

    it('a stack whose stored appearance was reset keeps the window of its images', async () => {
      const context = await mountStack(protocolOptions, {
        lutPresentation: { viewportType: 'stack', appearances: { 'display-set': {} } },
      });

      expect(context.appearance).toEqual({});
    });
  });

  describe('setViewportData', () => {
    it('does not enable a viewport for a stack without images', () => {
      const service = new CornerstoneViewportService(makeServicesManager());
      service.enableViewport('viewport-1', makeElement());
      const enableElement = jest.fn();
      jest
        .spyOn(service, 'getRenderingEngine')
        .mockReturnValue({ id: 'engine', enableElement } as never);

      service.setViewportData(
        'viewport-1',
        {
          viewportType: ViewportType.PLANAR,
          dataShapeType: 'stack',
          data: [{ StudyInstanceUID: 'study', displaySetInstanceUID: 'display-set', imageIds: [] }],
        },
        { viewportType: 'stack' },
        [{ voiInverted: false }]
      );

      expect(enableElement).not.toHaveBeenCalled();
    });

    it('determines the stack word for a measurement on an image that is not reconstructable', () => {
      const service = new CornerstoneViewportService(makeServicesManager());

      expect(
        service.determineTargetViewportType(
          { isReconstructable: false },
          { referencedImageId: 'image-0' }
        )
      ).toBe('stack');
      expect(
        service.determineTargetViewportType({ isReconstructable: true }, { volumeId: 'volume-1' })
      ).toBe('volume');
    });
  });

  describe('a pane that mounts again the display set that it shows (an RTSTRUCT or a SEG loaded into it)', () => {
    const shownReference = {
      FrameOfReferenceUID: 'frame-of-reference',
      viewPlaneNormal: [0, 0, 1],
      cameraFocalPoint: [0, 0, -22],
      sliceIndex: 100,
      referencedImageId: 'image-1',
    };
    const shownFraming = { zoom: 1.5, pan: [10, 0] };
    const firstSegmentedSlice = { viewReference: { referencedImageId: 'image-3' } };

    /**
     * A service whose pane shows the display set `ct` at `shownReference`, and
     * the presentations that the mount of `nextData` is given.
     */
    function mountAgain({
      shape = 'volume' as ViewportShape,
      orientation = 'axial',
      nextOrientation = orientation,
      nextDisplaySets = ['ct', 'rt'],
      readingDisplaySetUID = undefined as string | undefined,
      presentations = {},
      storeOnUpdate = false,
      released = false,
    } = {}) {
      const { service } = makeServiceWithViewport(shape, { viewportType: shape, orientation });
      const displaySetService = service.servicesManager.services.displaySetService as unknown as {
        getDisplaySetByUID: jest.Mock;
      };
      displaySetService.getDisplaySetByUID.mockImplementation(uid => ({
        displaySetInstanceUID: uid,
        isOverlayDisplaySet: uid === 'rt',
        firstSegmentedSliceImageId: uid === 'rt' ? 'image-3' : undefined,
      }));
      service.viewportsDisplaySets.set('viewport-1', ['ct']);
      const shownViewport = {
        id: 'viewport-1',
        type: ViewportType.PLANAR,
        getViewReference: () => shownReference,
        getViewFraming: () => shownFraming,
      };
      const getCornerstoneViewport = jest
        .spyOn(service, 'getCornerstoneViewport')
        .mockReturnValue(shownViewport as never);
      jest.spyOn(service, 'getRenderingEngine').mockReturnValue({
        id: 'engine',
        enableElement: jest.fn(),
        getViewport: jest.fn(),
      } as never);

      if (released) {
        service.storePresentation({ viewportId: 'viewport-1' });
        service.disableElement('viewport-1');
        getCornerstoneViewport.mockReturnValue(null);
        service.enableViewport('viewport-1', makeElement());
      }
      const setDisplaySets = jest
        .spyOn(
          service as unknown as { _setDisplaySets: (...args: unknown[]) => Promise<void> },
          '_setDisplaySets'
        )
        .mockResolvedValue(undefined);

      const presentationIds = storeOnUpdate ? { segmentationPresentationId: 'overlay' } : undefined;
      if (storeOnUpdate) {
        jest.spyOn(service, 'storePresentation').mockImplementation(() => {
          useSegmentationPresentationStore
            .getState()
            .setSegmentationPresentation('overlay', { activeSegmentationId: 'just-added' });
          return null;
        });
      }
      service.setViewportData(
        'viewport-1',
        {
          viewportType: ViewportType.PLANAR,
          dataShapeType: shape,
          data: nextDisplaySets.map(displaySetInstanceUID => ({
            displaySetInstanceUID,
            imageIds,
          })),
        } as never,
        {
          viewportType: shape,
          orientation: nextOrientation,
          readingDisplaySetUID,
          presentationIds,
        } as never,
        [{ voiInverted: false }],
        storeOnUpdate ? undefined : presentations
      );

      if (storeOnUpdate) {
        const { readings } = service.servicesManager.services.segmentationService;
        const mounted = (readings.mount as jest.Mock).mock.calls[0][2];
        useSegmentationPresentationStore.getState().clearSegmentationPresentationStore();
        expect(mounted).toEqual({ activeSegmentationId: 'just-added' });
        expect(setDisplaySets.mock.calls[0][3]).not.toHaveProperty('segmentationPresentation');
      }
      return (setDisplaySets.mock.calls[0][3] as { positionPresentation?: unknown })
        .positionPresentation;
    }

    it('saves the current pane before looking up the presentation of the next mount', () => {
      mountAgain({ storeOnUpdate: true });
    });

    it('starts a stack on the read, while a bare image reference leaves the MPR plane intact', () => {
      const options = { readingDisplaySetUID: 'rt', nextDisplaySets: ['ct'], released: true };
      expect(mountAgain({ ...options, shape: 'stack' })).toMatchObject(firstSegmentedSlice);
      expect(mountAgain({ ...options, shape: 'volume' })).toEqual(shownPosition);
    });

    const shownPosition = expect.objectContaining({
      viewReference: shownReference,
      viewFraming: shownFraming,
    });

    it.each(['axial', 'sagittal', 'coronal'])(
      'an MPR pane (%s) keeps the slice and the framing that it shows',
      orientation => {
        expect(mountAgain({ orientation })).toEqual(shownPosition);
      }
    );

    it('a pane whose element was released for the component of the RT or SEG keeps its position', () => {
      expect(mountAgain({ released: true })).toEqual(shownPosition);
      expect(mountAgain({ shape: 'stack', released: true })).toEqual(shownPosition);
    });

    it('an MPR pane keeps its position over the first segmented slice, which names an image only', () => {
      expect(mountAgain({ presentations: { positionPresentation: firstSegmentedSlice } })).toEqual(
        shownPosition
      );
    });

    it('a stored position of the pane wins', () => {
      const stored = {
        viewportType: 'volume',
        viewReference: { ...shownReference, sliceIndex: 7 },
      };

      expect(mountAgain({ presentations: { positionPresentation: stored } })).toBe(stored);
    });

    it('a stack pane keeps its image when the mount brings no position', () => {
      expect(mountAgain({ shape: 'stack' })).toEqual(shownPosition);
    });

    it('a stack pane goes to the first segmented slice that the RT or SEG viewport asks for', () => {
      expect(
        mountAgain({ shape: 'stack', presentations: { positionPresentation: firstSegmentedSlice } })
      ).toBe(firstSegmentedSlice);
    });

    it('a pane that mounts another display set, or another orientation, does not keep its position', () => {
      expect(mountAgain({ nextDisplaySets: ['mr'] })).toBeUndefined();
      expect(mountAgain({ nextOrientation: 'sagittal' })).toBeUndefined();
    });
  });

  describe('a viewport that could show a measurement as a volume', () => {
    const measurementMetadata = {
      volumeId: 'cornerstoneStreamingImageVolume:measured',
      FrameOfReferenceUID: 'frame-measured',
      referencedImageId: 'image-0',
    };

    function findWithDisplaySet(displaySet: Record<string, unknown>) {
      const servicesManager = makeServicesManager();
      (servicesManager.services.displaySetService.getDisplaySetByUID as jest.Mock).mockReturnValue(
        displaySet
      );
      const service = new CornerstoneViewportService(servicesManager);
      service.enableViewport('viewport-1', makeElement());
      const isReferenceViewable = jest.fn().mockReturnValue(true);
      jest
        .spyOn(service, 'getCornerstoneViewport')
        .mockReturnValue({ isReferenceViewable } as never);

      const found = service.findViewportConvertibleToVolume(
        measurementMetadata,
        'measured',
        'volume'
      );

      return { found, reference: isReferenceViewable.mock.calls[0][0] };
    }

    it('asks with the volume id of the display set that the viewport shows', () => {
      const { found, reference } = findWithDisplaySet({
        displaySetInstanceUID: 'display-set',
        FrameOfReferenceUID: 'frame-shown',
      });

      expect(reference.volumeId).toBe('cornerstoneStreamingImageVolume:display-set');
      expect(reference.FrameOfReferenceUID).toBe('frame-shown');
      expect(reference.referencedImageId).toBeNull();
      expect(found).toEqual({
        viewportId: 'viewport-1',
        displaySetInstanceUID: 'measured',
        viewportOptions: { viewportType: 'volume' },
      });
    });

    it('takes the volume loader of a display set that names one', () => {
      const { reference } = findWithDisplaySet({
        displaySetInstanceUID: 'display-set',
        FrameOfReferenceUID: 'frame-shown',
        volumeLoaderSchema: 'cornerstoneStreamingDynamicImageVolume',
      });

      expect(reference.volumeId).toBe('cornerstoneStreamingDynamicImageVolume:display-set');
    });
  });

  describe('the events of a mount', () => {
    it('a stack mount adds no listener to the element of its viewport, however often it mounts', async () => {
      const { service, viewportInfo, viewportData } = makeServiceWithViewport('stack');
      jest.spyOn(viewportMounts, 'mountStack').mockResolvedValue(undefined);
      const addEventListener = jest.fn();
      const viewport = {
        id: 'viewport-1',
        element: { addEventListener },
      } as unknown as PlanarViewport;

      for (let mount = 0; mount < 5; mount++) {
        await service._setStackViewport(viewport, viewportData as StackViewportData, viewportInfo);
      }

      expect(addEventListener).not.toHaveBeenCalled();
    });

    it('mounts an ECG and a video or whole slide display set by its UID only', async () => {
      const service = new CornerstoneViewportService(makeServicesManager());
      const ecgViewport = {
        id: 'ecg',
        type: ViewportType.ECG,
        setDisplaySets: jest.fn().mockResolvedValue(undefined),
      };
      const videoViewport = {
        id: 'video',
        type: ViewportType.VIDEO,
        setDisplaySets: jest.fn().mockResolvedValue(undefined),
        setViewReference: jest.fn(),
      };
      const dataOf = (displaySetInstanceUID: string) =>
        ({
          viewportType: ViewportType.PLANAR,
          data: [{ displaySetInstanceUID, imageIds: ['image-0'] }],
        }) as unknown as StackViewportData;
      const videoInfo = { getViewReference: () => undefined } as unknown as ViewportInfo;

      await service._setEcgViewport(ecgViewport as never, dataOf('ecg-1'));
      await service._setOtherViewport(videoViewport as never, dataOf('video-1'), videoInfo);

      expect(ecgViewport.setDisplaySets).toHaveBeenCalledWith({ displaySetId: 'ecg-1' });
      expect(videoViewport.setDisplaySets).toHaveBeenCalledWith({ displaySetId: 'video-1' });
      expect(service.viewportsDisplaySets.get('ecg')).toEqual(['ecg-1']);
      expect(service.viewportsDisplaySets.get('video')).toEqual(['video-1']);
      expect(displaySetRegistry.has('ecg-1')).toBe(false);
      expect(displaySetRegistry.has('video-1')).toBe(false);
    });

    it('has no event of its own for the volumes of a viewport: DISPLAY_SETS_CHANGED says it', () => {
      const service = new CornerstoneViewportService(makeServicesManager());

      expect(Object.keys(service.EVENTS)).toEqual(['VIEWPORT_DATA_CHANGED']);
    });
  });

  describe('a layout change', () => {
    it('keeps a display set in the store when the viewports that showed it are released', async () => {
      jest.spyOn(csToolsUtils.stackContextPrefetch, 'enable').mockImplementation(() => undefined);
      const displaySet = { displaySetInstanceUID: 'display-set', imageIds, Modality: 'CT' };
      displaySetRegistry.add('display-set', displaySet);
      const { service } = makeServiceWithViewport('stack');
      const viewport = {
        id: 'viewport-1',
        element: {},
        setDisplaySets: jest.fn().mockResolvedValue(undefined),
        setViewState: jest.fn(),
      };

      await viewportMounts.mountStack(viewport as unknown as PlanarViewport, {
        displaySetInstanceUID: 'display-set',
        initialImageIndex: 0,
        appearance: {},
      });
      service.disableElement('viewport-1');

      expect(displaySetRegistry.get('display-set')).toBe(displaySet);
      displaySetRegistry.remove('display-set');
    });
  });
});
