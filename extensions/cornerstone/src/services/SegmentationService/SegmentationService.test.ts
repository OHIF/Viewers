import {
  cache,
  Enums as csEnums,
  eventTarget,
  geometryLoader,
  imageLoader,
  Types as csTypes,
  metaData,
  utilities as csUtilities,
} from '@cornerstonejs/core';

import {
  Enums as csToolsEnums,
  segmentation as cstSegmentation,
  display,
  Types as cstTypes,
} from '@cornerstonejs/tools';

import { EasingFunctionEnum, EasingFunctionMap } from '../../utils/transitions';
import * as MapROIContoursToRTStructData from './RTSTRUCT/mapROIContoursToRTStructData';
import SegmentationServiceClass, { SegmentationRepresentation } from './SegmentationService';

jest.mock('@cornerstonejs/core', () => ({
  ...jest.requireActual('@cornerstonejs/core'),
  utilities: {
    ...jest.requireActual('@cornerstonejs/core').utilities,
    getClosestStackImageIndexForPoint: jest.fn(),
  },
  eventTarget: {
    addEventListener: jest.fn(),
    removeEventListener: jest.fn(),
  },
}));

jest.mock('@cornerstonejs/tools', () => ({
  ...jest.requireActual('@cornerstonejs/tools'),
  display: {
    check: jest.fn(),
    set: jest.fn(),
    forViewport: jest.fn(),
    setLocked: jest.fn(),
    setReadOnly: jest.fn(),
    setVisible: jest.fn(),
    setStyle: jest.fn(),
    getStyle: jest.fn(),
    getSegmentColor: jest.fn(),
  },
  segmentation: {
    ...jest.requireActual('@cornerstonejs/tools').segmentation,
    addSegmentations: jest.fn(),
    addSegment: jest.fn(),
    updateSegment: jest.fn(),
    getLabelmapImageIds: jest.fn(),
    helpers: { convertStackToVolumeLabelmap: jest.fn() },
    removeSegment: jest.fn(),
    segmentIndex: {
      setActiveSegmentIndex: jest.fn(),
    },
    removeAllSegmentations: jest.fn(),
    removeSegmentation: jest.fn(),
    state: {
      getSegmentation: jest.fn(),
      getSegmentations: jest.fn(),
    },
  },
}));

const serviceManagerMock = {
  services: {
    cornerstoneViewportService: {
      EVENTS: {
        VIEWPORT_DATA_CHANGED: 'event::cornerstoneViewportService:viewportDataChanged',
      },
      getCornerstoneViewport: jest.fn(),
      getViewportIds: jest.fn(),
      getPresentations: jest.fn(),
      setPresentations: jest.fn(),
      subscribe: jest.fn(),
    },
    displaySetService: {
      getDisplaySetByUID: jest.fn(),
    },
    viewportGridService: {
      EVENTS: {
        GRID_STATE_CHANGED: 'event::gridStateChanged',
      },
      getState: jest.fn(),
      setDisplaySetsForViewport: jest.fn(),
      subscribe: jest.fn(),
    },
  },
};

describe('SegmentationService', () => {
  let service: SegmentationServiceClass;
  const viewportId = 'viewportId';
  const viewportService = serviceManagerMock.services.cornerstoneViewportService;
  const view = {
    inspect: jest.fn(),
    list: jest.fn(),
    getSegmentColor: jest.fn(),
    getStyle: jest.fn(),
    check: jest.fn(),
    setVisible: jest.fn(),
    update: jest.fn(),
    snapshot: jest.fn(),
    setStyle: jest.fn(),
    resetStyles: jest.fn(),
    activeSegmentationId: undefined as string | undefined,
    renderInactiveSegmentations: true,
  };
  const mockCornerstoneSegmentation = {
    segmentationId: '1d6ce0c8-aeae-6890-1cc6-b39560866811',
    label: 'Segmentation',
    cachedStats: {},
    activeSegmentIndex: 1,
    segments: {
      '1': {
        cachedStats: {},
        label: 'Segment 1',
        locked: false,
        segmentIndex: 1,
      },
    },
    representationData: { Labelmap: {} },
  };
  const representations: SegmentationRepresentation[] = [
    {
      segmentationId: mockCornerstoneSegmentation.segmentationId,
      type: csToolsEnums.SegmentationRepresentations.Labelmap,
      visible: true,
      active: true,
      canEdit: true,
      canChange: true,
      canDelete: true,
      viewportId: 'viewportId',
      id: 'test-id',
      label: 'Test Segmentation',
      styles: {},
      segments: {
        1: {
          color: [255, 0, 0, 1],
          opacity: 1,
          canEdit: true,
          canLock: true,
          canChange: true,
          canDelete: true,
          segmentIndex: 1,
          visible: true,
        },
      },
    },
  ];

  beforeEach(() => {
    service = new SegmentationServiceClass({ servicesManager: serviceManagerMock });

    jest.clearAllMocks();
    jest.mocked(display.check).mockReturnValue({ allowed: true });
    viewportService.getViewportIds.mockReturnValue([viewportId]);
    viewportService.getCornerstoneViewport.mockReturnValue({
      id: viewportId,
      renderingEngineId: 'engine',
    });
    jest.mocked(display.forViewport).mockReturnValue(view as unknown as cstTypes.ViewportDisplay);
  });

  it('follows a replaced viewport even when its id stayed the same', () => {
    const notify = jest.fn();
    const first = jest.fn();
    const second = jest.fn();
    const unsubscribe = jest.fn();
    const subscribe = jest.fn().mockReturnValueOnce(first).mockReturnValueOnce(second);
    jest.mocked(display.forViewport).mockReturnValue({ subscribe } as never);
    viewportService.subscribe.mockReturnValue({ unsubscribe });
    const stop = service.subscribeToViewport(viewportId, notify);
    const mounted = viewportService.subscribe.mock.calls.at(-1)[1];
    expect(subscribe).toHaveBeenCalledWith(notify);
    mounted({ viewportId: 'neighbor' });
    expect(notify).not.toHaveBeenCalled();
    expect(first).not.toHaveBeenCalled();
    viewportService.getCornerstoneViewport.mockReturnValue({
      id: viewportId,
      renderingEngineId: 'engine',
    });
    mounted({ viewportId });
    expect(first).toHaveBeenCalledTimes(1);
    expect(subscribe).toHaveBeenCalledTimes(2);
    expect(notify).toHaveBeenCalledTimes(1);
    stop();
    expect(second).toHaveBeenCalledTimes(1);
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });

  it('should instantiate the service properly', () => {
    expect(service).toBeDefined();
    expect(service.servicesManager).toBe(serviceManagerMock);
    expect(service.EVENTS).toBeDefined();
  });

  it('should instantiate service through registration', () => {
    // @ts-expect-error - mock only has a subset of the properties
    const service = SegmentationServiceClass.REGISTRATION.create({
      servicesManager: serviceManagerMock,
    });

    expect(service).toBeDefined();
  });

  describe('onModeEnter', () => {
    it('should add event listeners', () => {
      service.onModeEnter();

      expect(eventTarget.addEventListener).toHaveBeenCalledTimes(6);
      expect(eventTarget.addEventListener).toHaveBeenCalledWith(
        csToolsEnums.Events.DISPLAY_MODIFIED,
        expect.any(Function)
      );

      expect(eventTarget.addEventListener).toHaveBeenCalledWith(
        csToolsEnums.Events.SEGMENTATION_MODIFIED,
        expect.any(Function)
      );
      expect(eventTarget.addEventListener).toHaveBeenCalledWith(
        csToolsEnums.Events.SEGMENTATION_REMOVED,
        expect.any(Function)
      );
      expect(eventTarget.addEventListener).toHaveBeenCalledWith(
        csToolsEnums.Events.SEGMENTATION_DATA_MODIFIED,
        expect.any(Function)
      );
      expect(eventTarget.addEventListener).toHaveBeenCalledWith(
        csToolsEnums.Events.SEGMENTATION_ADDED,
        expect.any(Function)
      );
      expect(eventTarget.addEventListener).toHaveBeenCalledWith(
        csToolsEnums.Events.ANNOTATION_CUT_MERGE_PROCESS_COMPLETED,
        expect.any(Function)
      );
    });
  });

  describe('onModeExit', () => {
    it('should remove event listeners', () => {
      jest.spyOn(service, 'reset');

      service.onModeExit();

      expect(eventTarget.removeEventListener).toHaveBeenCalledTimes(6);
      expect(eventTarget.removeEventListener).toHaveBeenCalledWith(
        csToolsEnums.Events.DISPLAY_MODIFIED,
        expect.any(Function)
      );
      expect(eventTarget.removeEventListener).toHaveBeenCalledWith(
        csToolsEnums.Events.ANNOTATION_CUT_MERGE_PROCESS_COMPLETED,
        expect.any(Function)
      );

      expect(eventTarget.removeEventListener).toHaveBeenCalledWith(
        csToolsEnums.Events.SEGMENTATION_MODIFIED,
        expect.any(Function)
      );
      expect(eventTarget.removeEventListener).toHaveBeenCalledWith(
        csToolsEnums.Events.SEGMENTATION_REMOVED,
        expect.any(Function)
      );
      expect(eventTarget.removeEventListener).toHaveBeenCalledWith(
        csToolsEnums.Events.SEGMENTATION_DATA_MODIFIED,
        expect.any(Function)
      );
      expect(eventTarget.removeEventListener).toHaveBeenCalledWith(
        csToolsEnums.Events.SEGMENTATION_ADDED,
        expect.any(Function)
      );

      expect(service.reset).toHaveBeenCalled();
    });
  });

  describe('getSegmentation', () => {
    it('should call cornerstone to get specific segmentation', () => {
      service.getSegmentation('segmentationId');

      expect(cstSegmentation.state.getSegmentation).toHaveBeenCalledWith('segmentationId');
    });
  });

  describe('getSegmentations', () => {
    it('should call cornerstone to get all segmentations', () => {
      service.getSegmentations();

      expect(cstSegmentation.state.getSegmentations).toHaveBeenCalled();
    });
  });

  describe('the viewport display', () => {
    const { segmentationId } = mockCornerstoneSegmentation;
    const target = { segmentationId };
    const child = { segmentationId, segmentIndex: 1 };
    const eligible = {
      target,
      mode: 'edit',
      eye: true,
      wouldDraw: true,
      eligible: true,
      representation: 'Labelmap',
    };
    beforeEach(() => {
      jest
        .mocked(cstSegmentation.state.getSegmentation)
        .mockReturnValue(mockCornerstoneSegmentation);
      view.list.mockReturnValue([eligible]);
      view.inspect.mockReturnValue({ ...eligible, target: child });
      view.check.mockReturnValue({ allowed: true });
      view.getSegmentColor.mockReturnValue([1, 2, 3, 255]);
      view.getStyle.mockReturnValue({ fillAlpha: 0.6 });
      view.activeSegmentationId = segmentationId;
    });

    it('reflects a closed parent in the panel without changing the child eye', () => {
      view.list.mockReturnValue([{ ...eligible, eye: false, wouldDraw: false }]);
      const [row] = service.getPanelSegmentations(viewportId);
      expect(view.list).toHaveBeenCalledWith('segmentation');
      expect(row).toMatchObject({
        active: true,
        visible: false,
        canEdit: true,
        segmentationId,
        segments: { 1: { color: [1, 2, 3, 255], visible: false, opacity: 255 } },
        styles: { fillAlpha: 0.6 },
      });
      expect(service.getDrawnSegmentations(viewportId)).toEqual([]);
      view.list.mockReturnValue([{ ...eligible, wouldDraw: false, reason: 'inactive' }]);
      expect(service.getPanelSegmentations(viewportId)[0].visible).toBe(true);
      expect(service.getPanelSegmentations(viewportId)[0].segments[1].visible).toBe(true);
      expect(view.setVisible).not.toHaveBeenCalled();
      expect(service.getDrawnSegmentations(viewportId)).toEqual([]);
    });

    it('offers unlock on a locked row, protects its parent from deletion, and respects sign-off', () => {
      jest.mocked(display.check).mockReturnValue({ allowed: false, reason: 'locked' });
      view.inspect.mockReturnValue({ ...eligible, target: child, locked: true });
      expect(service.getPanelSegmentations(viewportId)[0]).toMatchObject({
        canChange: true,
        canDelete: false,
        segments: { 1: { canChange: false, canDelete: false, canLock: true } },
      });
      view.inspect.mockReturnValue({ ...eligible, target: child, readOnly: true });
      expect(service.getPanelSegmentations(viewportId)[0].segments[1].canLock).toBe(false);
    });

    it('does not synthesize panel rows for other readers or the wrong frame', () => {
      view.list.mockReturnValue([]);
      expect(service.getPanelSegmentations(viewportId)).toEqual([]);
      expect(service.getDrawnSegmentations(viewportId)).toEqual([]);
    });

    it.each(['Labelmap', 'Contour', 'Surface'])(
      'uses the actual %s choice and the pane permissions',
      representation => {
        view.list.mockReturnValue([{ ...eligible, mode: 'view', representation }]);
        view.inspect.mockReturnValue({ ...eligible, mode: 'view' });
        view.check.mockReturnValue({ allowed: false, reason: 'view' });
        expect(service.getDrawnSegmentations(viewportId)).toMatchObject([
          {
            type: representation,
            canEdit: false,
            canChange: true,
            segments: { 1: { canEdit: false, canChange: true, canLock: true } },
          },
        ]);
        expect(service.getPanelSegmentations(viewportId, { segmentationId: 'other' })).toEqual([]);
        expect(service.getPanelSegmentations(viewportId, { type: 'other' as never })).toEqual([]);
        expect(view.getStyle).toHaveBeenCalledWith(target, representation);
      }
    );

    it('restores only presentation and selection and never the previous reading policy', () => {
      view.snapshot.mockReturnValue({
        drawTo: 'team',
        collections: { team: 'edit' },
        overrides: [{ target, visible: false }],
        renderInactiveSegmentations: false,
        scope: { contour: [] },
      });
      expect(service.getPresentation(viewportId)).toEqual({
        activeSegmentationId: segmentationId,
        overrides: [{ target, visible: false }],
        renderInactiveSegmentations: false,
        scope: { contour: [] },
      });
    });

    it('retains an explicit choice while the requested overlay loads', () => {
      view.snapshot.mockReturnValue({ activeSegmentationId: 'loading' });
      expect(service.getPresentation(viewportId)).toEqual({ activeSegmentationId: 'loading' });
    });

    it('does not read or write a disabled pane or fall through to shared settings', () => {
      viewportService.getCornerstoneViewport.mockReturnValue(null);
      expect(service.getPresentation(viewportId)).toBeUndefined();
      expect(service.getDrawnSegmentations(viewportId)).toEqual([]);
      expect(service.getActiveSegmentation(viewportId)).toBeNull();
      service.setStyle(
        { viewportId, segmentationId, type: csToolsEnums.SegmentationRepresentations.Labelmap },
        { fillAlpha: 0.9 }
      );
      expect(display.setStyle).not.toHaveBeenCalled();
    });

    it('chooses the active mask even when its eye is closed', () => {
      service.setActiveSegmentation(viewportId, segmentationId);
      expect(view.update).toHaveBeenCalledWith({ activeSegmentationId: segmentationId });
      expect(service.getActiveSegmentation(viewportId)).toBe(mockCornerstoneSegmentation);
      view.activeSegmentationId = undefined;
      expect(service.getActiveSegmentation(viewportId)).toBeNull();
    });

    it('isolates an explicitly shown row after hiding all rows in one pane', () => {
      view.inspect.mockImplementation(target => ({
        ...eligible,
        target,
        eye: !!target.segmentIndex,
        visible: false,
      }));
      service.toggleSegmentVisibility(viewportId, segmentationId, 1);
      expect(view.update).toHaveBeenCalledWith({
        overrides: [
          { target, visible: true },
          ...Object.keys(mockCornerstoneSegmentation.segments)
            .map(Number)
            .filter(Boolean)
            .map(segmentIndex => ({
              target: { segmentationId, segmentIndex },
              visible: segmentIndex === 1,
            })),
        ],
      });
      expect(display.setVisible).not.toHaveBeenCalled();
    });

    it('shows every row when the bulk eye starts in a mixed state', () => {
      const sibling = { segmentationId, segmentIndex: 2 };
      jest.mocked(cstSegmentation.state.getSegmentation).mockReturnValue({
        ...mockCornerstoneSegmentation,
        segments: {
          ...mockCornerstoneSegmentation.segments,
          2: { ...mockCornerstoneSegmentation.segments[1], segmentIndex: 2 },
        },
      });
      view.inspect.mockImplementation(item => ({
        ...eligible,
        target: item,
        eye: item.segmentIndex !== 2,
      }));
      service.toggleSegmentationVisibility(viewportId, segmentationId);
      expect(view.update).toHaveBeenCalledWith({ overrides: [{ target: sibling, visible: true }] });
      expect(view.setVisible).not.toHaveBeenCalled();
    });

    it('toggles only the requested eye', () => {
      view.inspect.mockImplementation(item => ({
        ...eligible,
        target: item,
        eye: !!item.segmentIndex,
      }));
      service.toggleSegmentationVisibility(viewportId, segmentationId);
      expect(view.setVisible).toHaveBeenCalledWith(target, true);
      view.inspect.mockReturnValue({ ...eligible, visible: false, target: child });
      service.toggleSegmentVisibility(viewportId, segmentationId, 1);
      expect(view.setVisible).toHaveBeenLastCalledWith(child, false);
      service.setSegmentVisibility(viewportId, segmentationId, 1, true);
      expect(view.setVisible).toHaveBeenLastCalledWith(child, true);
      expect(display.setVisible).not.toHaveBeenCalled();
    });

    it('keeps inactive and style choices local and supports style reset', () => {
      const type = csToolsEnums.SegmentationRepresentations.Labelmap;
      service.setRenderInactiveSegmentations(viewportId, false);
      expect(view.update).toHaveBeenCalledWith({ renderInactiveSegmentations: false });
      view.renderInactiveSegmentations = false;
      expect(service.getRenderInactiveSegmentations(viewportId)).toBe(false);
      service.setStyle({ viewportId, ...child, type }, { fillAlpha: 0.6 });
      expect(view.setStyle).toHaveBeenCalledWith(child, { fillAlpha: 0.6 }, type);
      expect(service.getStyle({ viewportId, ...child, type })).toEqual({ fillAlpha: 0.6 });
      jest.mocked(display.getStyle).mockReturnValue({ fillAlpha: 0.2 });
      expect(service.hasCustomStyles({ viewportId, ...child, type })).toBe(true);
      service.resetToGlobalStyle();
      expect(view.resetStyles).toHaveBeenCalledTimes(1);
    });

    it('enumerates displayed panes in the OHIF engine only', () => {
      viewportService.getViewportIds.mockReturnValue(['left', 'right']);
      view.inspect
        .mockReturnValueOnce(eligible)
        .mockReturnValueOnce({ ...eligible, wouldDraw: false });
      expect(service.getViewportIdsWithSegmentation(segmentationId)).toEqual(['left']);
    });
  });

  describe('destroy', () => {
    it('should remove event listeners and reset the service', () => {
      jest.spyOn(service, 'reset');

      service.destroy();

      expect(eventTarget.removeEventListener).toHaveBeenCalledTimes(6);
      expect(eventTarget.removeEventListener).toHaveBeenCalledWith(
        csToolsEnums.Events.DISPLAY_MODIFIED,
        expect.any(Function)
      );
      expect(eventTarget.removeEventListener).toHaveBeenCalledWith(
        csToolsEnums.Events.ANNOTATION_CUT_MERGE_PROCESS_COMPLETED,
        expect.any(Function)
      );

      expect(eventTarget.removeEventListener).toHaveBeenCalledWith(
        csToolsEnums.Events.SEGMENTATION_MODIFIED,
        expect.any(Function)
      );
      expect(eventTarget.removeEventListener).toHaveBeenCalledWith(
        csToolsEnums.Events.SEGMENTATION_REMOVED,
        expect.any(Function)
      );
      expect(eventTarget.removeEventListener).toHaveBeenCalledWith(
        csToolsEnums.Events.SEGMENTATION_DATA_MODIFIED,
        expect.any(Function)
      );
      expect(eventTarget.removeEventListener).toHaveBeenCalledWith(
        csToolsEnums.Events.SEGMENTATION_ADDED,
        expect.any(Function)
      );

      expect(service.reset).toHaveBeenCalled();
    });
  });

  describe('createLabelmapForDisplaySet', () => {
    it('should create a labelmap for a non dynamic volume display set', async () => {
      const displaySet = {
        imageIds: ['imageId'],
        isDynamicVolume: false,
        SeriesNumber: 1,
        SeriesDescription: 'Series Description',
        Modality: 'SEG',
      } as unknown as AppTypes.DisplaySet;

      jest
        .spyOn(imageLoader, 'createAndCacheDerivedLabelmapImages')
        .mockReturnValue([{ imageId: 'imageId' }] as csTypes.IImage[]);
      jest
        .spyOn(cstSegmentation.state, 'getSegmentations')
        .mockReturnValue([{ segmentationId: 'segmentationId' }] as cstTypes.Segmentation[]);
      jest.spyOn(service, 'addOrUpdateSegmentation').mockReturnValue(undefined);

      const retrievedSegmentationId = await service.createLabelmapForDisplaySet(displaySet);

      expect(imageLoader.createAndCacheDerivedLabelmapImages).toHaveBeenCalledTimes(1);
      expect(imageLoader.createAndCacheDerivedLabelmapImages).toHaveBeenCalledWith(['imageId']);

      expect(cstSegmentation.state.getSegmentations).toHaveBeenCalledTimes(1);
      expect(cstSegmentation.state.getSegmentations).toHaveBeenCalledWith();

      expect(service.addOrUpdateSegmentation).toHaveBeenCalledTimes(1);
      expect(service.addOrUpdateSegmentation).toHaveBeenCalledWith({
        collectionId: 'default',
        source: {},
        cachedStats: {
          info: 'S1: Series Description',
        },
        label: 'Segmentation 2',
        // The caller gave no label, so the service invented this one.
        labelIsGenerated: true,
        fallbackLabel: 'S:1 SEG',
        segments: {
          '1': {
            label: 'Segment 1',
          },
        },
        representation: {
          data: {
            imageIds: ['imageId'],
            referencedImageIds: ['imageId'],
          },
          type: 'Labelmap',
        },
        segmentationId: expect.any(String),
      });

      expect(retrievedSegmentationId).toEqual(expect.any(String));
    });

    describe('labelIsGenerated', () => {
      // `storeSegmentation` offers the label of a segmentation as the first name
      // for a new series, but only when the user chose that name.  The service
      // marks the label that the service invents, so the save can tell the two
      // apart without a comparison of two strings.  The mark goes into the
      // public input, and `normalizeSegmentationInput` puts the mark on the
      // segmentation; the service writes nothing onto the state afterwards.
      const displaySet = {
        imageIds: ['imageId'],
        isDynamicVolume: false,
        SeriesNumber: 1,
        SeriesDescription: 'Series Description',
        Modality: 'SEG',
      } as unknown as AppTypes.DisplaySet;

      const createWith = async (options?: Record<string, unknown>) => {
        jest
          .spyOn(imageLoader, 'createAndCacheDerivedLabelmapImages')
          .mockReturnValue([{ imageId: 'imageId' }] as csTypes.IImage[]);
        jest
          .spyOn(cstSegmentation.state, 'getSegmentations')
          .mockReturnValue([{ segmentationId: 'segmentationId' }] as cstTypes.Segmentation[]);
        const add = jest.spyOn(service, 'addOrUpdateSegmentation').mockReturnValue(undefined);

        await service.createLabelmapForDisplaySet(displaySet, options);
        return add.mock.calls[0][0] as cstTypes.SegmentationPublicInput;
      };

      it('marks a label that the service invents', async () => {
        const config = await createWith();

        expect(config.label).toBe('Segmentation 2');
        expect(config.labelIsGenerated).toBe(true);
      });

      it('marks nothing for a label that the caller gives', async () => {
        const config = await createWith({ label: 'Liver' });

        expect(config.label).toBe('Liver');
        expect(config.labelIsGenerated).toBe(false);
      });

      it('marks a label that the caller reports as generated', async () => {
        const config = await createWith({ label: 'Segmentation 7', labelIsGenerated: true });

        expect(config.label).toBe('Segmentation 7');
        expect(config.labelIsGenerated).toBe(true);
      });
    });

    it('should create a labelmap for a dynamic volume display set', async () => {
      const segmentationId = 'segmentationId';
      const displaySet = {
        imageIds: ['imageId'],
        isDynamicVolume: true,
        SeriesNumber: 1,
        SeriesDescription: 'Series Description',
        dynamicVolumeInfo: {
          dimensionGroups: ['timePoint1', 'timePoint2', 'timePoint3'],
        },
        Modality: 'SEG',
      } as unknown as AppTypes.DisplaySet;

      jest
        .spyOn(imageLoader, 'createAndCacheDerivedLabelmapImages')
        .mockReturnValue([{ imageId: 'imageId' }] as csTypes.IImage[]);
      jest
        .spyOn(cstSegmentation.state, 'getSegmentations')
        .mockReturnValue([{ segmentationId }] as cstTypes.Segmentation[]);
      jest.spyOn(service, 'addOrUpdateSegmentation').mockReturnValue(undefined);

      const options = {
        segmentationId,
        segments: {
          1: {
            label: 'Custom Segment 1',
          },
        },
        FrameOfReferenceUID: 'frameOfReferenceUID',
        label: 'Segmentation 2',
        timePointScope: 'each' as const,
      };

      const retrievedSegmentationId = await service.createLabelmapForDisplaySet(
        displaySet,
        options
      );

      expect(imageLoader.createAndCacheDerivedLabelmapImages).toHaveBeenCalledTimes(1);
      // One RLE labelmap image for each frame of every time point.
      expect(imageLoader.createAndCacheDerivedLabelmapImages).toHaveBeenCalledWith(['imageId'], {
        voxelRepresentation: csEnums.VoxelManagerEnum.RLE,
      });

      expect(service.addOrUpdateSegmentation).toHaveBeenCalledTimes(1);
      expect(service.addOrUpdateSegmentation).toHaveBeenCalledWith({
        collectionId: 'default',
        source: { FrameOfReferenceUID: 'frameOfReferenceUID' },
        cachedStats: {
          info: 'S1: Series Description',
        },
        label: 'Segmentation 2',
        // The caller gave the label, so the label is not a generated one.
        labelIsGenerated: false,
        fallbackLabel: 'S:1 SEG',
        segments: {
          '1': {
            label: 'Custom Segment 1',
          },
        },
        representation: {
          data: {
            imageIds: ['imageId'],
            referencedImageIds: ['imageId'],
          },
          type: 'Labelmap',
        },
        segmentationId: segmentationId,
      });

      expect(retrievedSegmentationId).toEqual(segmentationId);
    });

    it('creates one labelmap of the middle time point for a dynamic volume by default', async () => {
      const displaySet = {
        imageIds: ['a1', 'a2', 'b1', 'b2', 'c1', 'c2'],
        isDynamicVolume: true,
        dynamicVolumeInfo: {
          dimensionGroups: [
            ['a1', 'a2'],
            ['b1', 'b2'],
            ['c1', 'c2'],
          ],
        },
      } as unknown as AppTypes.DisplaySet;
      jest
        .spyOn(imageLoader, 'createAndCacheDerivedLabelmapImages')
        .mockReturnValue([] as csTypes.IImage[]);
      jest.spyOn(cstSegmentation.state, 'getSegmentations').mockReturnValue([]);
      jest.spyOn(service, 'addOrUpdateSegmentation').mockReturnValue(undefined);

      await service.createLabelmapForDisplaySet(displaySet);
      expect(imageLoader.createAndCacheDerivedLabelmapImages).toHaveBeenLastCalledWith([
        'b1',
        'b2',
      ]);

      await service.createLabelmapForDisplaySet(displaySet, { timePointIndex: 2 });
      expect(imageLoader.createAndCacheDerivedLabelmapImages).toHaveBeenLastCalledWith([
        'c1',
        'c2',
      ]);
    });

    it('keeps segment colors and collection when the caller supplies them', async () => {
      jest.mocked(imageLoader.createAndCacheDerivedLabelmapImages).mockReturnValue([]);
      jest.mocked(cstSegmentation.state.getSegmentations).mockReturnValue([]);
      const add = jest.spyOn(service, 'addOrUpdateSegmentation').mockReturnValue(undefined);
      const segments = { 1: { label: 'A', color: [12, 13, 14, 255] as csTypes.Color } };
      await service.createLabelmapForDisplaySet({ imageIds: ['i'] } as AppTypes.DisplaySet, {
        collectionId: 'reader',
        segments,
      });
      expect(add).toHaveBeenCalledWith(
        expect.objectContaining({ collectionId: 'reader', segments })
      );
    });
  });

  describe('createSegmentationForSEGDisplaySet', () => {
    it('should throw an error if the type is not labelmap', async () => {
      await expect(
        service.createSegmentationForSEGDisplaySet(
          {},
          {
            type: csToolsEnums.SegmentationRepresentations.Contour,
          }
        )
      ).rejects.toThrow('Only labelmap type is supported for SEG display sets right now');
    });

    it('should throw and error if the labelmap images are not found', async () => {
      await expect(
        service.createSegmentationForSEGDisplaySet({
          labelMapImages: [],
        })
      ).rejects.toThrow('SEG reading failed');
    });

    it('should throw an error if the referenced display set is not found', async () => {
      jest
        .spyOn(serviceManagerMock.services.displaySetService, 'getDisplaySetByUID')
        .mockReturnValue({
          instances: [],
        });

      await expect(
        service.createSegmentationForSEGDisplaySet({
          displaySetInstanceUID: 'display-set-uid',
          referencedDisplaySetInstanceUID: 'non-existent-display-set-uid',
          labelMapImages: [{}, {}],
        })
      ).rejects.toThrow('No instances were provided for the referenced display set of the SEG');
    });

    it('it should create a segmentation for a SEG display set', async () => {
      const segmentationId = 'segmentationId';

      const voxelManager = {
        getScalarData: jest.fn().mockReturnValue([1, 0, 0]),
        setScalarData: jest.fn(),
      };

      const segDisplaySet = {
        centroids: new Map([
          [0, { image: { x: 0, y: 0, z: 0 }, world: { x: 0, y: 0, z: 0 } }],
          [2, { image: { x: 200, y: 200, z: 200 }, world: { x: 200, y: 200, z: 200 } }],
        ]),
        displaySetInstanceUID: 'display-set-uid',
        referencedDisplaySetInstanceUID: 'existent-display-set-uid',
        labelMapImages: [
          { imageId: 'imageId1', referencedImageId: 'referencedImageId1', voxelManager },
          { imageId: 'imageId2', referencedImageId: 'referencedImageId2', voxelManager },
        ],
        segMetadata: {
          data: [
            {},
            {
              SegmentedPropertyCategoryCodeSequence: {
                CodeMeaning: 'Segmented Property Category Code Sequence',
              },
              SegmentNumber: '1',
              SegmentLabel: 'Segment 1',
              SegmentAlgorithmType: 'MANUAL',
              SegmentAlgorithmName: 'OHIF Brush',
              SegmentedPropertyTypeCodeSequence: {
                CodeMeaning: 'Segmented Property Category Code Sequence',
              },
              rgba: [255, 0, 0, 255],
            },
            {
              SegmentedPropertyCategoryCodeSequence: {
                CodeMeaning: 'Segmented Property Category Code Sequence',
              },
              SegmentNumber: '2',
              SegmentAlgorithmType: 'MANUAL',
              SegmentAlgorithmName: 'OHIF Brush',
              SegmentedPropertyTypeCodeSequence: {
                CodeMeaning: 'Segmented Property Type Code Sequence',
              },
              rgba: [0, 255, 0, 255],
            },
          ],
        },
        SeriesDate: '2025-01-01',
        SeriesDescription: 'Series Description',
        Modality: 'SEG',
        SeriesNumber: 1,
      };

      const referencedDisplaySet = {
        instances: [{ imageId: 'referencedImageId1' }, { imageId: 'referencedImageId2' }],
      };

      jest
        .spyOn(serviceManagerMock.services.displaySetService, 'getDisplaySetByUID')
        .mockReturnValue(referencedDisplaySet);
      // @ts-expect-error - jest can't handle Array.prototype.flat typing
      jest.spyOn(Array.prototype, 'flat');
      jest.spyOn(metaData, 'get').mockReturnValue({});
      jest.spyOn(service, 'addOrUpdateSegmentation').mockReturnValue(undefined);

      const callback = jest.fn();
      service.subscribe(service.EVENTS.SEGMENTATION_LOADING_COMPLETE, callback);

      const retrievedSegmentationId = await service.createSegmentationForSEGDisplaySet(
        segDisplaySet,
        {
          type: csToolsEnums.SegmentationRepresentations.Labelmap,
          segmentationId,
        }
      );

      expect(
        serviceManagerMock.services.displaySetService.getDisplaySetByUID
      ).toHaveBeenCalledTimes(1);
      expect(serviceManagerMock.services.displaySetService.getDisplaySetByUID).toHaveBeenCalledWith(
        'existent-display-set-uid'
      );

      expect(Array.prototype.flat).toHaveBeenCalledTimes(1);

      expect(metaData.get).toHaveBeenCalledTimes(2);
      expect(metaData.get).toHaveBeenCalledWith('instance', 'referencedImageId1');
      expect(metaData.get).toHaveBeenCalledWith('instance', 'referencedImageId2');

      expect(voxelManager.getScalarData).toHaveBeenCalledTimes(2);
      expect(voxelManager.getScalarData).toHaveBeenCalledWith();
      expect(voxelManager.setScalarData).toHaveBeenCalledTimes(2);
      expect(voxelManager.setScalarData).toHaveBeenCalledWith([1, 0, 0]);

      expect(callback).toHaveBeenCalledTimes(1);
      expect(callback).toHaveBeenCalledWith({
        segmentationId,
        segDisplaySet,
      });

      const expectedSegmentation = {
        collectionId: segDisplaySet.displaySetInstanceUID,
        activeSegmentIndex: 1,
        source: { displaySetId: 'existent-display-set-uid' },
        label: segDisplaySet.SeriesDescription,
        fallbackLabel: 'S:1 SEG',
        segments: {
          '1': {
            cachedStats: {
              algorithmName: 'OHIF Brush',
              algorithmType: 'MANUAL',
              category: 'Segmented Property Category Code Sequence',
              center: {
                image: [0, 0, 0],
                world: [0, 0, 0],
              },
              modifiedTime: '2025-01-01',
              type: 'Segmented Property Category Code Sequence',
            },
            label: 'Segment 1',
            locked: false,
            segmentIndex: 1,
            color: [255, 0, 0, 255],
          },
          '2': {
            cachedStats: {
              algorithmName: 'OHIF Brush',
              algorithmType: 'MANUAL',
              category: 'Segmented Property Category Code Sequence',
              center: {
                image: [200, 200, 200],
                world: [200, 200, 200],
              },
              modifiedTime: '2025-01-01',
              type: 'Segmented Property Type Code Sequence',
            },
            label: 'Segment 2',
            locked: false,
            segmentIndex: 2,
            color: [0, 255, 0, 255],
          },
        },
        representation: {
          data: {
            imageIds: ['imageId1', 'imageId2'],
            referencedImageIds: ['referencedImageId1', 'referencedImageId2'],
          },
          type: csToolsEnums.SegmentationRepresentations.Labelmap,
        },
        segmentationId,
      };

      expect(service.addOrUpdateSegmentation).toHaveBeenCalledTimes(1);
      expect(service.addOrUpdateSegmentation).toHaveBeenCalledWith(expectedSegmentation);

      const expectedSegDisplaySet = {
        ...segDisplaySet,
        firstSegmentedSliceImageId: 'referencedImageId1',
        imageIds: ['imageId1', 'imageId2'],
        images: [
          {
            imageId: 'imageId1',
            referencedImageId: 'referencedImageId1',
            voxelManager,
          },
          {
            imageId: 'imageId2',
            referencedImageId: 'referencedImageId2',
            voxelManager,
          },
        ],
        isLoaded: true,
        labelMapImages: [
          {
            imageId: 'imageId1',
            referencedImageId: 'referencedImageId1',
            voxelManager,
          },
          {
            imageId: 'imageId2',
            referencedImageId: 'referencedImageId2',
            voxelManager,
          },
        ],
      };

      expect(segDisplaySet).toEqual(expectedSegDisplaySet);

      expect(retrievedSegmentationId).toEqual(segmentationId);
    });

    describe('overlap / useSliceRendering', () => {
      const segmentationId = 'segmentationId';

      const segMetadata = {
        data: [
          {},
          { SegmentNumber: '1', SegmentLabel: 'Segment 1', rgba: [255, 0, 0, 255] },
          { SegmentNumber: '2', SegmentLabel: 'Segment 2', rgba: [0, 255, 0, 255] },
        ],
      };
      const centroids = new Map([
        [1, { image: { x: 0, y: 0, z: 0 }, world: { x: 0, y: 0, z: 0 } }],
        [2, { image: { x: 1, y: 1, z: 1 }, world: { x: 1, y: 1, z: 1 } }],
      ]);

      // labelMapImages is the adapter's array-of-GROUPS (one conflict-free group per
      // overlap layer). Two groups whose voxels carry values {1} and {2} respectively.
      const makeOverlapGroups = () => {
        const vm0 = { getScalarData: jest.fn().mockReturnValue([1, 0]), setScalarData: jest.fn() };
        const vm1 = { getScalarData: jest.fn().mockReturnValue([0, 2]), setScalarData: jest.fn() };
        return [
          [
            { imageId: 'g0i1', referencedImageId: 'r1', voxelManager: vm0 },
            { imageId: 'g0i2', referencedImageId: 'r2', voxelManager: vm0 },
          ],
          [
            { imageId: 'g1i1', referencedImageId: 'r1', voxelManager: vm1 },
            { imageId: 'g1i2', referencedImageId: 'r2', voxelManager: vm1 },
          ],
        ];
      };

      const makeSegDisplaySet = (labelMapImages, overlappingSegments) => ({
        centroids,
        displaySetInstanceUID: 'display-set-uid',
        referencedDisplaySetInstanceUID: 'existent-display-set-uid',
        labelMapImages,
        overlappingSegments,
        segMetadata,
        SeriesDate: '2025-01-01',
        SeriesDescription: 'Series Description',
        Modality: 'SEG',
        SeriesNumber: 1,
      });

      const primeMocks = () => {
        jest
          .spyOn(serviceManagerMock.services.displaySetService, 'getDisplaySetByUID')
          .mockReturnValue({ instances: [{ imageId: 'r1' }, { imageId: 'r2' }] });
        jest.spyOn(metaData, 'get').mockReturnValue({});
        jest.spyOn(service, 'addOrUpdateSegmentation').mockReturnValue(undefined);
      };

      it('overlapping SEG builds one labelmap layer per group + segmentBindings', async () => {
        primeMocks();

        await service.createSegmentationForSEGDisplaySet(
          makeSegDisplaySet(makeOverlapGroups(), true),
          { type: csToolsEnums.SegmentationRepresentations.Labelmap, segmentationId }
        );

        const seg = jest.mocked(service.addOrUpdateSegmentation).mock.calls[0][0];
        const data = seg.representation.data as Record<string, any>;

        // one labelmap layer per conflict-free group, under ONE segmentationId
        expect(Object.keys(data.labelmaps)).toEqual([
          'segmentationId-storage-0',
          'segmentationId-storage-1',
        ]);
        expect(data.labelmaps['segmentationId-storage-0'].imageIds).toEqual(['g0i1', 'g0i2']);
        expect(data.labelmaps['segmentationId-storage-1'].imageIds).toEqual(['g1i1', 'g1i2']);
        expect(data.labelmaps['segmentationId-storage-0'].storageKind).toBe('stack');

        // segment->layer bindings recovered from the distinct non-zero voxel values
        expect(data.segmentBindings).toEqual({
          1: { labelmapId: 'segmentationId-storage-0', labelValue: 1 },
          2: { labelmapId: 'segmentationId-storage-1', labelValue: 2 },
        });
        expect(data.primaryLabelmapId).toBe('segmentationId-storage-0');
        // flattened list retained for legacy singular readers
        expect(data.imageIds).toEqual(['g0i1', 'g0i2', 'g1i1', 'g1i2']);
      });

      it('non-overlapping SEG stays a single layer (no multi-layer map)', async () => {
        primeMocks();

        const vm = { getScalarData: jest.fn().mockReturnValue([1, 0]), setScalarData: jest.fn() };
        const singleGroup = [
          [
            { imageId: 'i1', referencedImageId: 'r1', voxelManager: vm },
            { imageId: 'i2', referencedImageId: 'r2', voxelManager: vm },
          ],
        ];

        await service.createSegmentationForSEGDisplaySet(makeSegDisplaySet(singleGroup, false), {
          type: csToolsEnums.SegmentationRepresentations.Labelmap,
          segmentationId,
        });

        const seg = jest.mocked(service.addOrUpdateSegmentation).mock.calls[0][0];
        const data = seg.representation.data as Record<string, any>;
        expect(data.labelmaps).toBeUndefined();
        expect(data.segmentBindings).toBeUndefined();
        expect(data.imageIds).toEqual(['i1', 'i2']);
      });
    });
  });

  describe('loading a shared read', () => {
    const registry = serviceManagerMock.services.displaySetService.getDisplaySetByUID;
    const read = {
      displaySetInstanceUID: 'mask',
      SOPInstanceUID: '1',
      Modality: 'SEG',
      instance: {},
      referencedDisplaySetInstanceUID: 'source',
    } as AppTypes.DisplaySet;
    let register: jest.SpyInstance;
    beforeEach(() => {
      registry.mockImplementation(id => (id === 'mask' ? read : undefined));
      jest.mocked(cstSegmentation.state.getSegmentation).mockReturnValue(undefined);
      register = jest
        .spyOn(service, 'createSegmentationForSEGDisplaySet')
        .mockResolvedValue('mask');
    });
    afterEach(() => {
      registry.mockReset();
      register.mockRestore();
    });
    it('decodes once when a data-only request is joined by two viewports', async () => {
      const decode = jest.fn().mockResolvedValue({ labelMapImages: [[]] });
      const first = service.loadRead(read, decode, false);
      const second = service.loadRead(read, decode);
      expect(service.loadRead(read, decode)).toBe(first);
      expect(first).toBe(second);
      await first;
      expect(decode).toHaveBeenCalledTimes(1);
      expect(register).toHaveBeenCalledTimes(1);
      expect(read.loading).toBe(false);
    });
    it('clears a rejected job and permits retry', async () => {
      const decode = jest
        .fn()
        .mockRejectedValueOnce(new Error('test decoder'))
        .mockResolvedValue({});
      await expect(service.loadRead(read, decode)).rejects.toThrow('test decoder');
      expect(read.loading).toBe(false);
      await service.loadRead(read, decode);
      expect(register).toHaveBeenCalledTimes(1);
    });
    it('discards a late decode after a display set with the same UID replaced it', async () => {
      let finish: (data: object) => void;
      const first = service.loadRead(
        read,
        () =>
          new Promise(resolve => {
            finish = resolve;
          })
      );
      await Promise.resolve();
      registry.mockReturnValue({ ...read });
      finish({ firstSegmentedSliceImageId: 'stale' });
      await expect(first).rejects.toMatchObject({ name: 'AbortError' });
      expect(read.firstSegmentedSliceImageId).toBeUndefined();
      expect(register).not.toHaveBeenCalled();
    });
    it('stops registration if the study changes during decoding', async () => {
      const load = service.loadRead(read, async () => {
        service.onModeExit();
        return {};
      });
      await expect(load).rejects.toMatchObject({ name: 'AbortError' });
      expect(register).not.toHaveBeenCalled();
    });
  });

  describe('createSegmentationForRTDisplaySet', () => {
    it('should throw an error if the type is not contour', async () => {
      await expect(
        service.createSegmentationForRTDisplaySet(
          {
            modality: 'RTSTRUCT',
          },
          {
            type: csToolsEnums.SegmentationRepresentations.Labelmap,
          }
        )
      ).rejects.toThrow('Only contour type is supported for RT display sets right now');
    });

    it('should throw an error if the structureSet is not loaded', async () => {
      await expect(
        service.createSegmentationForRTDisplaySet(
          {
            modality: 'RTSTRUCT',
            displaySetInstanceUID: 'display-set-uid',
          },
          {
            type: csToolsEnums.SegmentationRepresentations.Contour,
          }
        )
      ).rejects.toThrow(
        'To create the contours from RT displaySet, the displaySet should be loaded first. You can perform rtDisplaySet.load() before calling this method.'
      );
    });

    it('should throw and error if structureSet does not contain any ROIContours', async () => {
      const rtStructDisplaySet = {
        modality: 'RTSTRUCT',
        displaySetInstanceUID: 'display-set-uid',
        referencedDisplaySetInstanceUID: 'existent-display-set-uid',
        structureSet: {
          ReferencedSOPInstanceUIDsSet: new Set(['referencedImageId1', 'referencedImageId2']),
          ROIContours: [],
        },
      };

      const referencedDisplaySet = {
        instances: [{ imageId: 'referencedImageId1' }, { imageId: 'referencedImageId2' }],
      };

      jest
        .spyOn(serviceManagerMock.services.displaySetService, 'getDisplaySetByUID')
        .mockReturnValue(referencedDisplaySet);

      await expect(
        service.createSegmentationForRTDisplaySet(rtStructDisplaySet, {
          type: csToolsEnums.SegmentationRepresentations.Contour,
        })
      ).rejects.toThrow(
        'The structureSet does not contain any ROIContours. Please ensure the structureSet is loaded first.'
      );

      expect(
        serviceManagerMock.services.displaySetService.getDisplaySetByUID
      ).toHaveBeenCalledTimes(1);
      expect(serviceManagerMock.services.displaySetService.getDisplaySetByUID).toHaveBeenCalledWith(
        'existent-display-set-uid'
      );
    });

    it('should create a segmentation for a RTSTRUCT display set', async () => {
      const segmentationId = 'segmentationId';
      const rtStructDisplaySet = {
        Modality: 'RTSTRUCT',
        displaySetInstanceUID: 'display-set-uid',
        referencedDisplaySetInstanceUID: 'existent-display-set-uid',
        SeriesDate: '2025-01-01',
        SeriesDescription: 'Series Description',
        structureSet: {
          ReferencedSOPInstanceUIDsSet: new Set(['referencedIsmageId1', 'referencedImageId2']),
          ROIContours: [{}, {}, {}],
          frameOfReferenceUID: 'frameOfReferenceUID',
        },
        SeriesNumber: 1,
      };

      const referencedDisplaySet = {
        instances: [{ imageId: 'referencedImageId1' }, { imageId: 'referencedImageId2' }],
        imageIds: ['referencedImageId1', 'referencedImageId2'],
      };

      const allRTStructData = [
        {
          data: [],
          id: 'id3',
          color: [255, 0, 0, 255],
          group: 'group3',
          segmentIndex: 3,
          geometryId: 'geometryId3',
        },
        {
          data: [],
          id: 'id2',
          color: [0, 255, 0, 255],
          group: 'group2',
          segmentIndex: 2,
          geometryId: 'geometryId2',
        },
        {
          data: [],
          id: 'id1',
          color: [0, 0, 255, 255],
          group: 'group1',
          segmentIndex: 1,
          geometryId: 'geometryId1',
        },
      ];

      jest
        .spyOn(serviceManagerMock.services.displaySetService, 'getDisplaySetByUID')
        .mockReturnValue(referencedDisplaySet);
      jest
        .spyOn(MapROIContoursToRTStructData, 'mapROIContoursToRTStructData')
        .mockReturnValue(allRTStructData);
      jest.spyOn(service, 'addOrUpdateSegmentation').mockReturnValue(undefined);
      jest.spyOn(geometryLoader, 'createAndCacheGeometry').mockReturnValue({
        // @ts-expect-error - only mocking needed properties
        data: { centroid: [0, 0, 0] },
      });

      const segmentLoadingCompleteCallback = jest.fn();
      service.subscribe(service.EVENTS.SEGMENT_LOADING_COMPLETE, segmentLoadingCompleteCallback);

      const segmentationLoadingCompleteCallback = jest.fn();
      service.subscribe(
        service.EVENTS.SEGMENTATION_LOADING_COMPLETE,
        segmentationLoadingCompleteCallback
      );

      const retrievedSegmentationId = await service.createSegmentationForRTDisplaySet(
        rtStructDisplaySet,
        {
          type: csToolsEnums.SegmentationRepresentations.Contour,
          segmentationId,
        }
      );

      expect(MapROIContoursToRTStructData.mapROIContoursToRTStructData).toHaveBeenCalledTimes(1);
      expect(MapROIContoursToRTStructData.mapROIContoursToRTStructData).toHaveBeenCalledWith(
        rtStructDisplaySet.structureSet,
        expect.stringMatching(new RegExp('^' + rtStructDisplaySet.displaySetInstanceUID + ':.+$'))
      );

      expect(geometryLoader.createAndCacheGeometry).toHaveBeenCalledTimes(3);
      allRTStructData.forEach(data => {
        expect(geometryLoader.createAndCacheGeometry).toHaveBeenCalledWith(data.geometryId, {
          geometryData: {
            data: data.data,
            id: data.id,
            color: data.color,
            frameOfReferenceUID: rtStructDisplaySet.structureSet.frameOfReferenceUID,
            segmentIndex: data.segmentIndex,
          },
          type: csEnums.GeometryType.CONTOUR,
        });
      });

      expect(segmentLoadingCompleteCallback).toHaveBeenCalledTimes(3);
      expect(segmentLoadingCompleteCallback).toHaveBeenCalledWith({
        segmentationId,
        percentComplete: expect.any(Number),
        numSegments: 3,
      });

      expect(segmentationLoadingCompleteCallback).toHaveBeenCalledTimes(1);
      expect(segmentationLoadingCompleteCallback).toHaveBeenCalledWith({
        segmentationId,
        rtDisplaySet: rtStructDisplaySet,
      });

      const expectedSegmentation = {
        collectionId: rtStructDisplaySet.displaySetInstanceUID,
        activeSegmentIndex: 1,
        source: {
          displaySetId: 'existent-display-set-uid',
          FrameOfReferenceUID: 'frameOfReferenceUID',
        },
        label: rtStructDisplaySet.SeriesDescription,
        fallbackLabel: 'S:1 RTSTRUCT',
        segments: {
          '1': {
            cachedStats: {
              center: {
                world: [0, 0, 0],
              },
              modifiedTime: rtStructDisplaySet.SeriesDate,
            },
            group: 'group1',
            label: 'id1',
            locked: false,
            segmentIndex: 1,
            color: [0, 0, 255, 255],
          },
          '2': {
            cachedStats: {
              center: {
                world: [0, 0, 0],
              },
              modifiedTime: rtStructDisplaySet.SeriesDate,
            },
            group: 'group2',
            label: 'id2',
            locked: false,
            segmentIndex: 2,
            color: [0, 255, 0, 255],
          },
          '3': {
            cachedStats: {
              center: {
                world: [0, 0, 0],
              },
              modifiedTime: rtStructDisplaySet.SeriesDate,
            },
            group: 'group3',
            label: 'id3',
            locked: false,
            segmentIndex: 3,
            color: [255, 0, 0, 255],
          },
        },
        representation: {
          data: {
            geometryIds: ['geometryId1', 'geometryId2', 'geometryId3'],
            referencedImageIds: ['referencedImageId1', 'referencedImageId2'],
          },
          type: csToolsEnums.SegmentationRepresentations.Contour,
        },
        segmentationId,
      };
      expect(service.addOrUpdateSegmentation).toHaveBeenCalledTimes(1);
      expect(service.addOrUpdateSegmentation).toHaveBeenCalledWith(expectedSegmentation);

      expect(retrievedSegmentationId).toEqual(segmentationId);

      const expectedRtStructDisplaySet = {
        ...rtStructDisplaySet,
        isLoaded: true,
      };

      expect(rtStructDisplaySet).toEqual(expectedRtStructDisplaySet);
    });

    it('rejects the load without a completion event if no contour succeeds', async () => {
      const segmentationId = 'segmentationId';
      const rtStructDisplaySet = {
        modality: 'RTSTRUCT',
        displaySetInstanceUID: 'display-set-uid',
        referencedDisplaySetInstanceUID: 'existent-display-set-uid',
        SeriesDate: '2025-01-01',
        SeriesDescription: 'Series Description',
        structureSet: {
          ReferencedSOPInstanceUIDsSet: new Set(['referencedIsmageId1', 'referencedImageId2']),
          ROIContours: [{}, {}, {}],
          frameOfReferenceUID: 'frameOfReferenceUID',
        },
      };

      const referencedDisplaySet = {
        instances: [{ imageId: 'referencedImageId1' }, { imageId: 'referencedImageId2' }],
      };

      const allRTStructData = [
        {
          data: [],
          id: 'id3',
          color: [255, 0, 0, 255],
          group: 'group3',
          segmentIndex: 3,
          geometryId: 'geometryId3',
        },
      ];

      jest
        .spyOn(serviceManagerMock.services.displaySetService, 'getDisplaySetByUID')
        .mockReturnValue(referencedDisplaySet);
      jest
        .spyOn(MapROIContoursToRTStructData, 'mapROIContoursToRTStructData')
        .mockReturnValue(allRTStructData);
      jest
        .spyOn(geometryLoader, 'createAndCacheGeometry')
        .mockRejectedValue(new Error('Segment Initialization Error') as never);
      jest.spyOn(console, 'warn').mockImplementation(() => {});
      jest.spyOn(service, 'addOrUpdateSegmentation').mockReturnValue(undefined);

      const segmentLoadingCompleteCallback = jest.fn();
      service.subscribe(service.EVENTS.SEGMENT_LOADING_COMPLETE, segmentLoadingCompleteCallback);

      const segmentationLoadingCompleteCallback = jest.fn();
      service.subscribe(
        service.EVENTS.SEGMENTATION_LOADING_COMPLETE,
        segmentationLoadingCompleteCallback
      );

      await expect(
        service.createSegmentationForRTDisplaySet(rtStructDisplaySet, {
          type: csToolsEnums.SegmentationRepresentations.Contour,
          segmentationId,
        })
      ).rejects.toThrow('No contour geometry');

      expect(segmentLoadingCompleteCallback).not.toHaveBeenCalled();

      expect(console.warn).toHaveBeenCalledTimes(1);
      expect(console.warn).toHaveBeenCalledWith(
        `Error initializing contour for segment ${allRTStructData[0].segmentIndex}:`,
        expect.any(Error)
      );

      expect(segmentationLoadingCompleteCallback).not.toHaveBeenCalled();

      expect(service.addOrUpdateSegmentation).not.toHaveBeenCalled();
    });
  });

  describe('addOrUpdateSegmentation', () => {
    it('should add new segmentation if it does not exist', () => {
      const segmentationId = 'segmentationId';
      const segmentationData = {
        segmentationId,
        representation: {
          type: csToolsEnums.SegmentationRepresentations.Labelmap,
          data: {},
        },
        label: 'Segmentation 1',
      };

      jest.spyOn(cstSegmentation.state, 'getSegmentation').mockReturnValue(undefined);
      jest.spyOn(cstSegmentation, 'addSegmentations').mockReturnValue(undefined);

      service.addOrUpdateSegmentation(segmentationData);

      expect(cstSegmentation.state.getSegmentation).toHaveBeenCalledTimes(1);
      expect(cstSegmentation.state.getSegmentation).toHaveBeenCalledWith(segmentationId);

      expect(cstSegmentation.addSegmentations).toHaveBeenCalledTimes(1);
      expect(cstSegmentation.addSegmentations).toHaveBeenCalledWith([segmentationData]);
    });

    it('should update existing segmentation if it exists', () => {
      const segmentationId = 'segmentationId';
      const segmentationData = {
        segmentationId,
        label: 'Segmentation 1',
      };

      jest
        .spyOn(cstSegmentation.state, 'getSegmentation')
        .mockReturnValue(mockCornerstoneSegmentation);
      jest.spyOn(cstSegmentation, 'updateSegmentations').mockReturnValue(undefined);

      service.addOrUpdateSegmentation(segmentationData);

      expect(cstSegmentation.updateSegmentations).toHaveBeenCalledTimes(1);
      expect(cstSegmentation.updateSegmentations).toHaveBeenCalledWith([
        { segmentationId, payload: segmentationData },
      ]);
    });
  });

  describe('jumpToSegmentCenter', () => {
    const jumpViewport = {
      id: viewportId,
      setViewReference: jest.fn(),
      render: jest.fn(),
    };

    /** A segmentation whose segment 1 has this centre in its statistics. */
    const withCenter = (world: number[]) =>
      ({
        segmentationId: 'segmentationId',
        segments: { 1: { segmentIndex: 1, cachedStats: { center: { world } } } },
      }) as unknown as ReturnType<SegmentationServiceClass['getSegmentation']>;

    beforeEach(() => {
      viewportService.getCornerstoneViewport.mockReturnValue(jumpViewport);
    });

    it('moves the viewport to the centre of the segment', () => {
      jest.spyOn(service, 'getSegmentation').mockReturnValue(withCenter([1, 2, 3]));

      service.jumpToSegmentCenter('segmentationId', 1, viewportId, 0.9, false);

      expect(jumpViewport.setViewReference).toHaveBeenCalledWith({ cameraFocalPoint: [1, 2, 3] });
    });

    it('does not move the viewport when the centre of the segment is not a point', () => {
      jest.spyOn(console, 'warn').mockImplementation(() => undefined);
      jest.spyOn(service, 'getSegmentation').mockReturnValue(withCenter([NaN, NaN, NaN]));

      service.jumpToSegmentCenter('segmentationId', 1, viewportId, 0.9, false);

      expect(jumpViewport.setViewReference).not.toHaveBeenCalled();
    });
  });

  describe('getActiveSegment', () => {
    it('should return undefined if no active segmentation', () => {
      const viewportId = 'viewportId';
      jest.spyOn(service, 'getActiveSegmentation').mockReturnValue(null);

      const activeSegment = service.getActiveSegment(viewportId);

      expect(service.getActiveSegmentation).toHaveBeenCalledTimes(1);
      expect(service.getActiveSegmentation).toHaveBeenCalledWith(viewportId);

      expect(activeSegment).toBeUndefined();
    });

    it('should find and return the active segment', () => {
      const viewportId = 'viewportId';
      jest.spyOn(service, 'getActiveSegmentation').mockReturnValue(mockCornerstoneSegmentation);

      const activeSegment = service.getActiveSegment(viewportId);

      expect(activeSegment).toEqual(mockCornerstoneSegmentation.segments['1']);
    });
  });

  describe('editing segments', () => {
    const segmentationId = 'mask';
    const target = { segmentationId, segmentIndex: 1 };
    const color: csTypes.Color = [255, 0, 120, 255];
    beforeEach(() => {
      jest
        .mocked(cstSegmentation.state.getSegmentation)
        .mockReturnValue(mockCornerstoneSegmentation);
    });

    it('reserves zero and asks Cornerstone for one undoable creation', () => {
      expect(() => service.addSegment(segmentationId, { segmentIndex: 0 })).toThrow(
        'index 0 is reserved'
      );
      jest.mocked(cstSegmentation.addSegment).mockReturnValue(2);
      expect(service.addSegment(segmentationId, { label: 'Liver', visibility: false, color })).toBe(
        2
      );
      expect(cstSegmentation.addSegment).toHaveBeenCalledWith(
        segmentationId,
        expect.objectContaining({ segmentIndex: 2, label: 'Liver', color }),
        { recordHistory: true }
      );
      expect(display.setVisible).toHaveBeenCalledWith({ segmentationId, segmentIndex: 2 }, false);
    });

    it('does not change an eye when a guarded creation fails', () => {
      jest.mocked(cstSegmentation.addSegment).mockReturnValue(false);
      expect(service.addSegment(segmentationId, { visibility: true })).toBe(false);
      expect(display.setVisible).not.toHaveBeenCalled();
    });

    it('deletes with one history record unless explicitly skipped', () => {
      service.removeSegment(segmentationId, 1);
      service.removeSegment(segmentationId, 2, { skipRecordingHistory: true });
      expect(cstSegmentation.removeSegment).toHaveBeenNthCalledWith(1, segmentationId, 1, {
        recordHistory: true,
      });
      expect(cstSegmentation.removeSegment).toHaveBeenNthCalledWith(2, segmentationId, 2, {
        recordHistory: false,
      });
    });

    it('uses user locks for both setter and toggle without changing app restrictions', () => {
      service.setSegmentLocked(segmentationId, 1, false);
      service.toggleSegmentLocked(segmentationId, 1);
      expect(display.setLocked).toHaveBeenNthCalledWith(1, target, false);
      expect(display.setLocked).toHaveBeenNthCalledWith(2, target, true);
      expect(display.setReadOnly).not.toHaveBeenCalled();
    });

    it('keeps labels and export colors on the segment after the last viewport closes', () => {
      service.setSegmentLabel(segmentationId, 1, 'Liver');
      service.setSegmentColor(viewportId, segmentationId, 1, color);
      expect(cstSegmentation.updateSegment).toHaveBeenCalledWith(
        target,
        { label: 'Liver' },
        { recordHistory: true }
      );
      expect(cstSegmentation.updateSegment).toHaveBeenCalledWith(
        target,
        { color },
        { recordHistory: true }
      );
      view.getSegmentColor.mockReturnValue([1, 2, 3, 255]);
      expect(service.getSegmentColor(viewportId, segmentationId, 1)).toEqual([1, 2, 3, 255]);
      viewportService.getCornerstoneViewport.mockReturnValue(null);
      jest.mocked(display.getSegmentColor).mockReturnValue(color);
      expect(service.getSegmentColor(viewportId, segmentationId, 1)).toEqual(color);
      expect(display.getSegmentColor).toHaveBeenCalledWith(target);
    });
  });

  describe('getLabelmapVolume', () => {
    it('should get the labelmap volume for the segmentation', () => {
      const segmentationId = 'segmentationId';
      const labelmapVolume = { id: 'volumeId' };
      mockCornerstoneSegmentation.representationData.Labelmap = { volumeId: 'volumeId' };
      jest
        .spyOn(cstSegmentation.state, 'getSegmentation')
        .mockReturnValue(mockCornerstoneSegmentation);
      // @ts-expect-error - no need to mock every property for this test
      jest.spyOn(cache, 'getVolume').mockReturnValue(labelmapVolume);

      const returnedLabelmapVolume = service.getLabelmapVolume(segmentationId);

      expect(cstSegmentation.state.getSegmentation).toHaveBeenCalledTimes(1);
      expect(cstSegmentation.state.getSegmentation).toHaveBeenCalledWith(segmentationId);

      expect(cache.getVolume).toHaveBeenCalledTimes(1);
      expect(cache.getVolume).toHaveBeenCalledWith(labelmapVolume.id);

      expect(returnedLabelmapVolume).toEqual(labelmapVolume);

      mockCornerstoneSegmentation.representationData.Labelmap = {};
    });

    it('should return null if the segmentation does not have a labelmap volume', () => {
      const segmentationId = 'segmentationId';
      jest
        .spyOn(cstSegmentation.state, 'getSegmentation')
        .mockReturnValue(mockCornerstoneSegmentation);

      const returnedLabelmapVolume = service.getLabelmapVolume(segmentationId);

      expect(cstSegmentation.state.getSegmentation).toHaveBeenCalledTimes(1);

      expect(returnedLabelmapVolume).toEqual(null);
    });
  });

  describe('setActiveSegment', () => {
    it('should set the active segment for the segmentation', () => {
      const segmentationId = 'segmentationId';
      const segmentIndex = 1;

      jest.spyOn(cstSegmentation.segmentIndex, 'setActiveSegmentIndex').mockReturnValue(undefined);

      service.setActiveSegment(segmentationId, segmentIndex);

      expect(cstSegmentation.segmentIndex.setActiveSegmentIndex).toHaveBeenCalledTimes(1);
      expect(cstSegmentation.segmentIndex.setActiveSegmentIndex).toHaveBeenCalledWith(
        segmentationId,
        segmentIndex
      );
    });
  });

  describe('setSegmentationGroupStats', () => {
    it('should set the segmentation group stats', () => {
      const segmentationIds = ['segmentationId1', 'segmentationId2'];
      const stats = { key: 'value' };

      service.setSegmentationGroupStats(segmentationIds, stats);

      const returnedStats = service.getSegmentationGroupStats(segmentationIds);

      expect(returnedStats).toEqual(stats);
    });
  });

  describe('getSegmentationGroupStats', () => {
    it('should get the segmentation group stats', () => {
      const segmentationIds = ['segmentationId1', 'segmentationId2'];
      const stats = { key: 'value' };

      let returnedStats = service.getSegmentationGroupStats(segmentationIds);

      expect(returnedStats).toEqual(undefined);

      service.setSegmentationGroupStats(segmentationIds, stats);

      returnedStats = service.getSegmentationGroupStats(segmentationIds);

      expect(returnedStats).toEqual(stats);
    });
  });

  describe('remove', () => {
    it('should remove the segmentation', () => {
      const segmentationId = 'segmentationId';

      jest.spyOn(cstSegmentation, 'removeSegmentation').mockReturnValue(undefined);

      service.remove(segmentationId);

      expect(cstSegmentation.removeSegmentation).toHaveBeenCalledTimes(1);
      expect(cstSegmentation.removeSegmentation).toHaveBeenCalledWith(segmentationId);
    });
  });

  describe('removeAllSegmentations', () => {
    it('should remove all segmentations', () => {
      jest.spyOn(cstSegmentation, 'removeAllSegmentations').mockReturnValue(undefined);

      service.removeAllSegmentations();

      expect(cstSegmentation.removeAllSegmentations).toHaveBeenCalledTimes(1);
      expect(cstSegmentation.removeAllSegmentations).toHaveBeenCalledWith();
    });
  });

  describe('jumpToSegmentCenter', () => {
    it('should early return if the center is not found', () => {
      const segmentationId = 'segmentationId';
      const segmentIndex = 1;

      jest.spyOn(console, 'warn').mockReturnValue(undefined);
      jest.spyOn(cstSegmentation.state, 'getSegmentation').mockReturnValue(null);
      jest.spyOn(service, 'getViewportIdsWithSegmentation');

      service.jumpToSegmentCenter(segmentationId, segmentIndex);

      expect(console.warn).toHaveBeenCalledTimes(1);
      expect(console.warn).toHaveBeenCalledWith(
        'No center found for segmentation',
        segmentationId,
        segmentIndex
      );

      expect(service.getViewportIdsWithSegmentation).not.toHaveBeenCalled();
    });

    it('should correctly handle scenario where viewportId is provided', () => {
      const segmentationId = 'segmentationId';
      const segmentIndex = 1;
      const viewportId = 'viewportId';
      const viewport = { setViewReference: jest.fn(), render: jest.fn() };

      const segmentationWithCenter = {
        ...mockCornerstoneSegmentation,
        segments: {
          ...mockCornerstoneSegmentation.segments,
          [segmentIndex]: {
            ...mockCornerstoneSegmentation.segments[segmentIndex],
            cachedStats: { center: { image: [1, 1, 1], world: [10, 10, 10] } },
          },
        },
      };

      jest.spyOn(cstSegmentation.state, 'getSegmentation').mockReturnValue(segmentationWithCenter);
      jest.spyOn(service, 'getViewportIdsWithSegmentation');
      viewportService.getCornerstoneViewport.mockReturnValue(viewport);
      jest.spyOn(service, 'highlightSegment').mockReturnValue(undefined);

      service.jumpToSegmentCenter(segmentationId, segmentIndex, viewportId);

      expect(cstSegmentation.state.getSegmentation).toHaveBeenCalledTimes(1);
      expect(cstSegmentation.state.getSegmentation).toHaveBeenCalledWith(segmentationId);

      expect(service.getViewportIdsWithSegmentation).not.toHaveBeenCalled();

      expect(viewport.setViewReference).toHaveBeenCalledTimes(1);
      expect(viewport.setViewReference).toHaveBeenCalledWith({ cameraFocalPoint: [10, 10, 10] });

      expect(service.highlightSegment).toHaveBeenCalledTimes(1);
      expect(service.highlightSegment).toHaveBeenCalledWith(
        segmentationId,
        segmentIndex,
        viewportId,
        0.9,
        750,
        false,
        EasingFunctionEnum.EASE_IN_OUT
      );
    });

    it('navigates via setViewReference, renders and still highlights', () => {
      const segmentationId = 'segmentationId';
      const segmentIndex = 1;
      const viewportId = 'viewportId';
      const viewport = {
        setDisplaySets: jest.fn(),
        setDisplaySetAppearance: jest.fn(),
        setViewState: jest.fn(),
        setViewReference: jest.fn(),
        render: jest.fn(),
      };

      const segmentationWithCenter = {
        ...mockCornerstoneSegmentation,
        segments: {
          ...mockCornerstoneSegmentation.segments,
          [segmentIndex]: {
            ...mockCornerstoneSegmentation.segments[segmentIndex],
            cachedStats: { center: { image: [1, 1, 1], world: [10, 10, 10] } },
          },
        },
      };

      jest.spyOn(cstSegmentation.state, 'getSegmentation').mockReturnValue(segmentationWithCenter);
      viewportService.getCornerstoneViewport.mockReturnValue(viewport);
      jest.spyOn(service, 'highlightSegment').mockReturnValue(undefined);

      service.jumpToSegmentCenter(segmentationId, segmentIndex, viewportId);

      // the jump: a view reference centered on the segment world point, then render
      expect(viewport.setViewReference).toHaveBeenCalledTimes(1);
      expect(viewport.setViewReference).toHaveBeenCalledWith({ cameraFocalPoint: [10, 10, 10] });
      expect(viewport.render).toHaveBeenCalledTimes(1);
      // the recenter happened, so the highlight still runs
      expect(service.highlightSegment).toHaveBeenCalledTimes(1);
    });

    it('moves a stack to the image nearest to the centre of the segment', () => {
      const segmentationId = 'segmentationId';
      const segmentIndex = 1;
      const viewportId = 'viewportId';
      const viewport = {
        getCurrentMode: () => 'stack',
        getImageIds: () => ['image0', 'image1', 'image2'],
        getCurrentImageIdIndex: () => 0,
        setViewReference: jest.fn(),
        render: jest.fn(),
      };

      const segmentationWithCenter = {
        ...mockCornerstoneSegmentation,
        segments: {
          ...mockCornerstoneSegmentation.segments,
          [segmentIndex]: {
            ...mockCornerstoneSegmentation.segments[segmentIndex],
            cachedStats: { center: { image: [1, 1, 1], world: [10, 10, 10] } },
          },
        },
      };

      jest.spyOn(cstSegmentation.state, 'getSegmentation').mockReturnValue(segmentationWithCenter);
      viewportService.getCornerstoneViewport.mockReturnValue(viewport);
      jest.spyOn(service, 'highlightSegment').mockReturnValue(undefined);
      (csUtilities.getClosestStackImageIndexForPoint as jest.Mock).mockReturnValue(2);

      service.jumpToSegmentCenter(segmentationId, segmentIndex, viewportId);

      expect(csUtilities.getClosestStackImageIndexForPoint).toHaveBeenCalledWith(
        [10, 10, 10],
        viewport
      );
      expect(viewport.setViewReference).toHaveBeenCalledTimes(1);
      expect(viewport.setViewReference).toHaveBeenCalledWith({ sliceIndex: 2 });
      expect(viewport.render).toHaveBeenCalledTimes(1);
    });

    it('should correctly handle custom animation parameters', () => {
      const segmentationId = 'segmentationId';
      const segmentIndex = 1;
      const viewportId = 'viewportId';
      const viewport = { setViewReference: jest.fn(), render: jest.fn() };

      const segmentationWithNamedStatsCenter = {
        ...mockCornerstoneSegmentation,
        segments: {
          ...mockCornerstoneSegmentation.segments,
          [segmentIndex]: {
            ...mockCornerstoneSegmentation.segments[segmentIndex],
            cachedStats: {
              namedStats: { center: { value: [1, 1, 1] } },
            },
          },
        },
      };

      jest
        .spyOn(cstSegmentation.state, 'getSegmentation')
        .mockReturnValue(segmentationWithNamedStatsCenter);
      jest.spyOn(service, 'getViewportIdsWithSegmentation').mockReturnValue([viewportId]);
      viewportService.getCornerstoneViewport.mockReturnValue(viewport);
      jest.spyOn(service, 'highlightSegment').mockReturnValue(undefined);

      service.jumpToSegmentCenter(
        segmentationId,
        segmentIndex,
        undefined,
        0.8,
        true,
        800,
        false,
        EasingFunctionEnum.LINEAR
      );

      expect(service.getViewportIdsWithSegmentation).toHaveBeenCalledTimes(1);
      expect(service.getViewportIdsWithSegmentation).toHaveBeenCalledWith(segmentationId);

      expect(viewport.setViewReference).toHaveBeenCalledTimes(1);
      expect(viewport.setViewReference).toHaveBeenCalledWith({ cameraFocalPoint: [1, 1, 1] });

      expect(service.highlightSegment).toHaveBeenCalledTimes(1);
      expect(service.highlightSegment).toHaveBeenCalledWith(
        segmentationId,
        segmentIndex,
        viewportId,
        0.8,
        800,
        false,
        EasingFunctionEnum.LINEAR
      );
    });
  });

  describe('highlightSegment', () => {
    const segmentationId = 'example';
    const { Labelmap, Contour } = csToolsEnums.SegmentationRepresentations;
    const target = { segmentationId, segmentIndex: 1 };
    const sibling = { segmentationId, segmentIndex: 2 };
    const views = {
      left: { getStyle: jest.fn(), setHighlight: jest.fn() },
      right: { getStyle: jest.fn(), setHighlight: jest.fn() },
    };
    let panes: { left: { id: string }; right: { id: string } };
    let frames: FrameRequestCallback[];
    let mask;
    let types;
    const advance = (time: number) => {
      const scheduled = frames;
      frames = [];
      for (const frame of scheduled) frame(time);
    };
    const flash = (index = 1, pane: string = 'left', hideOthers = false) =>
      service.highlightSegment(
        segmentationId,
        index,
        pane,
        0.9,
        750,
        hideOthers,
        EasingFunctionEnum.LINEAR
      );
    beforeEach(() => {
      frames = [];
      jest
        .spyOn(window, 'requestAnimationFrame')
        .mockImplementation(callback => frames.push(callback));
      panes = { left: { id: 'left' }, right: { id: 'right' } };
      types = { left: Labelmap, right: Labelmap };
      mask = { segmentationId, segments: { 1: { segmentUID: 'a' }, 2: { segmentUID: 'b' } } };
      jest.mocked(cstSegmentation.state.getSegmentation).mockReturnValue(mask);
      viewportService.getCornerstoneViewport.mockImplementation(id => panes[id]);
      jest
        .mocked(display.forViewport)
        .mockImplementation(pane => views['id' in pane ? pane.id : pane.viewportId]);
      jest.spyOn(service, 'getViewportIdsWithSegmentation').mockReturnValue(['left', 'right']);
      jest.spyOn(service, 'getPanelSegmentations').mockImplementation(
        id =>
          [
            {
              type: types[id],
              segmentationId,
              active: true,
              segments: mask.segments,
            },
          ] as SegmentationRepresentation[]
      );
      views.left.getStyle.mockReturnValue({ fillAlpha: 0.3, outlineWidth: 2 });
      views.right.getStyle.mockReturnValue({ fillAlpha: 0.5, outlineWidth: 1 });
    });
    afterEach(() => {
      expect(display.setStyle).not.toHaveBeenCalled();
      jest.restoreAllMocks();
    });
    it('pulses between the local alpha and the requested value and leaves saved styles alone', () => {
      const ease = jest.spyOn(EasingFunctionMap, 'get');
      flash();
      advance(0);
      expect(views.left.getStyle).toHaveBeenCalledWith(target, Labelmap);
      expect(views.left.setHighlight).toHaveBeenLastCalledWith(
        target,
        expect.objectContaining({ fillAlpha: 0.3 })
      );
      advance(375);
      expect(ease).toHaveBeenCalledWith(EasingFunctionEnum.LINEAR);
      expect(views.left.setHighlight.mock.lastCall[1].fillAlpha).toBeCloseTo(0.9, 3);
      advance(750);
      expect(views.left.setHighlight).toHaveBeenLastCalledWith(target, null);
      expect(views.right.setHighlight).not.toHaveBeenCalled();
      expect(frames).toHaveLength(0);
    });
    it('can hide siblings for the duration of the pulse without touching saved eyes', () => {
      flash(1, 'left', true);
      advance(0);
      expect(views.left.setHighlight).toHaveBeenCalledWith(
        sibling,
        expect.objectContaining({ fillAlpha: 0, renderOutline: false })
      );
      advance(750);
      expect(views.left.setHighlight).toHaveBeenCalledWith(sibling, null);
      expect(display.setVisible).not.toHaveBeenCalled();
    });
    it('pulses the selected contour width on its own pane', () => {
      types.left = Contour;
      flash();
      advance(0);
      advance(375);
      expect(views.left.getStyle).toHaveBeenCalledWith(target, Contour);
      expect(views.left.setHighlight.mock.lastCall[1].outlineWidth).toBeCloseTo(10, 3);
      advance(750);
      expect(views.left.setHighlight).toHaveBeenLastCalledWith(target, null);
    });
    it.each([Labelmap, Contour])('clears a superseded %s before the next frame', type => {
      types.left = type;
      flash();
      advance(0);
      advance(375);
      flash(2);
      expect(views.left.setHighlight).toHaveBeenLastCalledWith(target, null);
      views.left.setHighlight.mockClear();
      advance(500);
      expect(views.left.setHighlight).toHaveBeenCalledTimes(1);
      expect(views.left.setHighlight).toHaveBeenCalledWith(sibling, expect.anything());
    });
    it('keeps an animation in progress if the same selection is repeated', () => {
      flash();
      advance(0);
      flash();
      expect(frames).toHaveLength(1);
      advance(750);
      expect(frames).toHaveLength(0);
    });
    it('reads the true local fill on immediate reselection', () => {
      flash();
      advance(0);
      advance(375);
      flash(2);
      flash();
      advance(500);
      expect(views.left.setHighlight).toHaveBeenLastCalledWith(
        target,
        expect.objectContaining({ fillAlpha: 0.3 })
      );
    });
    it('can retry an animation after an exception', () => {
      flash();
      views.left.setHighlight.mockImplementationOnce(() => {
        throw new Error('frame failed');
      });
      expect(() => advance(0)).toThrow('frame failed');
      flash();
      expect(frames).toHaveLength(1);
    });
    it('clears the temporary style on an error in a later frame', () => {
      flash();
      advance(0);
      views.left.setHighlight.mockImplementationOnce(() => {
        throw new Error('frame failed');
      });
      expect(() => advance(375)).toThrow('frame failed');
      expect(views.left.setHighlight).toHaveBeenLastCalledWith(target, null);
    });
    it('preserves the initial error if cleanup also fails', () => {
      flash();
      advance(0);
      views.left.setHighlight
        .mockImplementationOnce(() => {
          throw new Error('frame failed');
        })
        .mockImplementationOnce(() => {
          throw new Error('reset failed');
        });
      expect(() => advance(375)).toThrow('frame failed');
    });
    it('stops on segmentation removal and accepts a new selection', () => {
      flash();
      advance(0);
      service['_onSegmentationRemovedFromSource'](
        new CustomEvent('removed', { detail: { segmentationId } })
      );
      advance(375);
      expect(frames).toHaveLength(0);
      flash();
      expect(frames).toHaveLength(1);
    });
    it('replays a completed selection', () => {
      flash();
      advance(0);
      advance(750);
      flash();
      expect(frames).toHaveLength(1);
    });
    it('animates two labelmaps with independent fill settings', () => {
      service.highlightSegment(segmentationId, 1);
      advance(0);
      expect(views.left.setHighlight.mock.lastCall[1].fillAlpha).toBe(0.3);
      expect(views.right.setHighlight.mock.lastCall[1].fillAlpha).toBe(0.5);
      flash(2);
      advance(375);
      expect(views.right.setHighlight.mock.lastCall[0]).toEqual(target);
      expect(views.left.setHighlight.mock.lastCall[0]).toEqual(sibling);
    });
    it('animates labelmap and contour appearances of the same data', () => {
      types.right = Contour;
      service.highlightSegment(segmentationId, 1);
      advance(0);
      expect(views.left.setHighlight.mock.lastCall[1]).toHaveProperty('fillAlpha');
      expect(views.right.setHighlight.mock.lastCall[1]).toHaveProperty('outlineWidth');
    });
    it('stops on replacement of a pane or reuse of a segment index', () => {
      service.highlightSegment(segmentationId, 1);
      advance(0);
      panes.left = { id: 'left' };
      advance(250);
      expect(frames).toHaveLength(1);
      mask.segments[1] = { segmentUID: 'replacement' };
      advance(500);
      expect(frames).toHaveLength(0);
    });
  });

  describe('_onSegmentationDataModifiedFromSource', () => {
    it('should broadcast the event', () => {
      jest.spyOn(eventTarget, 'addEventListener').mockReturnValue(undefined);

      const callback = jest.fn();
      service.subscribe(service.EVENTS.SEGMENTATION_DATA_MODIFIED, callback);

      service.onModeEnter();

      const _onSegmentationDataModifiedFromSource = jest
        .mocked(eventTarget.addEventListener)
        .mock.calls.find(([event]) => event === csToolsEnums.Events.SEGMENTATION_DATA_MODIFIED)[1];

      _onSegmentationDataModifiedFromSource({
        detail: {
          segmentationId: 'segmentationId',
        },
      });

      expect(callback).toHaveBeenCalledTimes(1);
      expect(callback).toHaveBeenCalledWith({
        segmentationId: 'segmentationId',
      });
    });
  });

  describe('_onDisplayModified', () => {
    it('should broadcast the event', () => {
      jest.spyOn(eventTarget, 'addEventListener').mockReturnValue(undefined);

      const callback = jest.fn();
      service.subscribe(service.EVENTS.DISPLAY_MODIFIED, callback);

      service.onModeEnter();

      const _onDisplayModified = jest
        .mocked(eventTarget.addEventListener)
        .mock.calls.find(([event]) => event === csToolsEnums.Events.DISPLAY_MODIFIED)[1];

      _onDisplayModified({
        detail: {
          target: { segmentationId: 'segmentationId' },
          viewportId: 'viewportId',
        },
      });

      expect(callback).toHaveBeenCalledTimes(1);
      expect(callback).toHaveBeenCalledWith({
        segmentationId: 'segmentationId',
        viewportId: 'viewportId',
      });
    });
  });

  describe('_onSegmentationModifiedFromSource', () => {
    it('should broadcast the event', () => {
      jest.spyOn(eventTarget, 'addEventListener').mockReturnValue(undefined);

      const callback = jest.fn();
      service.subscribe(service.EVENTS.SEGMENTATION_MODIFIED, callback);

      service.onModeEnter();

      const _onSegmentationModifiedFromSource = jest
        .mocked(eventTarget.addEventListener)
        .mock.calls.find(([event]) => event === csToolsEnums.Events.SEGMENTATION_MODIFIED)[1];

      _onSegmentationModifiedFromSource({
        detail: {
          segmentationId: 'segmentationId',
        },
      });

      expect(callback).toHaveBeenCalledTimes(1);
      expect(callback).toHaveBeenCalledWith({
        segmentationId: 'segmentationId',
      });
    });
  });

  describe('_onSegmentationAddedFromSource', () => {
    it('should broadcast the event', () => {
      jest.spyOn(eventTarget, 'addEventListener').mockReturnValue(undefined);

      const callback = jest.fn();
      service.subscribe(service.EVENTS.SEGMENTATION_ADDED, callback);

      service.onModeEnter();

      const _onSegmentationAddedFromSource = jest
        .mocked(eventTarget.addEventListener)
        .mock.calls.find(([event]) => event === csToolsEnums.Events.SEGMENTATION_ADDED)[1];

      _onSegmentationAddedFromSource({
        detail: {
          segmentationId: 'segmentationId',
        },
      });

      expect(callback).toHaveBeenCalledTimes(1);
      expect(callback).toHaveBeenCalledWith({
        segmentationId: 'segmentationId',
      });
    });
  });
});
