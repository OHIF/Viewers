import {
  segmentation as nativeSegmentation,
  SegmentBidirectionalTool,
  utilities as cstUtils,
} from '@cornerstonejs/tools';
import * as cornerstoneTools from '@cornerstonejs/tools';
import { cache, metaData } from '@cornerstonejs/core';
import { interpolate } from '@cornerstonejs/labelmap-interpolation';
import { callInputDialog, createReportAsync } from '@ohif/extension-default';
import segmentationCommands from './segmentation';

jest.mock('@ohif/ui-next', () => ({ DiscardChanges: () => null }));
jest.mock('@ohif/i18n', () => ({ t: (key: string) => key }));
jest.mock('@ohif/extension-default', () => ({
  createReportAsync: jest.fn(),
  colorPickerDialog: () => null,
  callInputDialog: jest.fn(),
}));
jest.mock('@cornerstonejs/labelmap-interpolation', () => ({ interpolate: jest.fn() }));
// The dialog is React UI; these tests never reach it.
jest.mock('../utils/promptDimensionGroupScope', () => ({ promptDimensionGroupScope: jest.fn() }));
const mockUnchanged = jest.fn(() => true);
const mockCheck = jest.fn((_action: string, _target: object) => ({ allowed: true }));
jest.mock('@cornerstonejs/tools', () => ({
  Enums: jest.requireActual('@cornerstonejs/tools').Enums,
  context: { forViewport: () => ({ check: mockCheck }) },
  SegmentBidirectionalTool: { toolName: 'SegmentBidirectional', hydrate: jest.fn() },
  // The segment bidirectional annotations that Cornerstone stores.
  annotation: { state: { getAnnotations: jest.fn(() => []) } },
  segmentation: { updateSegmentations: jest.fn(), getOverwriteMode: () => 'all' },
  utilities: {
    captureRevision: jest.fn(() => mockUnchanged),
    segmentation: {
      getUniqueSegmentIndices: jest.fn(),
      getSegmentLargestBidirectional: jest.fn(),
    },
  },
}));

type Row = {
  segmentationId: string;
  type: string;
  mode: string;
  readOnly: boolean;
  active?: boolean;
};

/**
 * A grid of panes `a` (active) and `b`, and a segmentation service that lists
 * the given rows in each pane.
 */
function setup({
  segmentations = {},
  rows = {},
  imports = {},
  saves = {},
}: {
  segmentations?: Record<string, Record<string, unknown>>;
  rows?: Record<string, Row[]>;
  imports?: Record<string, Record<string, unknown>>;
  saves?: Record<string, Record<string, unknown>>;
} = {}) {
  const assignments = new Map<string, Record<string, any>>([
    ['a', { viewportId: 'a', source: 'ct' }],
    ['b', { viewportId: 'b', source: 'ct' }],
  ]);
  const active = new Map<string, string | undefined>();
  const viewportGridService = {
    getActiveViewportId: () => 'a',
    getState: () => ({ viewports: new Map([...assignments.keys()].map(id => [id, {}])) }),
    isLocked: () => false,
    get: (id: string) => assignments.get(id),
    update: jest.fn((id: string, { display }: { display: object }) => {
      const current = assignments.get(id);
      assignments.set(id, { ...current, display: { ...current.display, ...display } });
    }),
    setCollectionAccess: jest.fn((id: string, collectionId: string, access: string) => {
      const pane = assignments.get(id);
      assignments.set(id, {
        ...pane,
        display: {
          ...pane.display,
          collections: { ...pane.display?.collections, [collectionId]: access },
        },
      });
    }),
    forgetCollection: jest.fn(),
  };
  const segmentationService = {
    checkAccess: jest.fn(() => ({ allowed: true })),
    setSegmentationLabel: jest.fn(),
    setSegmentLabel: jest.fn(),
    addSegment: jest.fn(),
    removeSegment: jest.fn(),
    getSegmentation: jest.fn((id: string) => segmentations[id]),
    getSegmentations: jest.fn(() => Object.values(segmentations)),
    getImport: jest.fn((id: string) => imports[id]),
    unlockSegmentation: jest.fn(),
    getSaveState: jest.fn((id: string) => saves[id]),
    getSegmentationRepresentations: jest.fn((id: string) =>
      (rows[id] ?? []).map(row => ({ ...row, active: active.get(id) === row.segmentationId }))
    ),
    getViewportIdsWithSegmentation: jest.fn((segmentationId: string) =>
      Object.keys(rows).filter(id => rows[id].some(row => row.segmentationId === segmentationId))
    ),
    getActiveSegmentation: jest.fn((id: string) => {
      const segmentationId = active.get(id);
      return segmentationId ? segmentations[segmentationId] : null;
    }),
    setActiveSegmentation: jest.fn((id: string, segmentationId?: string) => {
      active.set(id, segmentationId);
      viewportGridService.update(id, { display: { activeSegmentationId: segmentationId } });
      return true;
    }),
    setActiveSegment: jest.fn(),
    jumpToSegment: jest.fn(),
    removeRepresentationsFromViewport: jest.fn(),
    remove: jest.fn((id: string) => {
      delete segmentations[id];
      return true;
    }),
    setSegmentCachedStats: jest.fn(),
  };
  const uiNotificationService = { show: jest.fn() };
  const displaySetService = {
    getDisplaySetByUID: jest.fn((id: string) =>
      id === 'stored'
        ? { displaySetInstanceUID: 'stored', instance: { imageId: 'wadors:stored' } }
        : undefined
    ),
  };
  const customizationService = {
    getCustomization: jest.fn((key: string) =>
      key === 'panelSegmentation.segmentHighlight' ? { opacity: 0.5, durationMs: 10 } : undefined
    ),
  };
  const commandsManager = { run: jest.fn(), runCommand: jest.fn() };
  /** What the panes show. */
  const shown = {
    group: 4,
    viewport: {
      id: 'a',
      isDestroyed: false,
      // The plane of the images, as in a stack.
      isInAcquisitionPlane: () => true,
      getViewReference: () => ({ dimensionGroupNumber: shown.group }),
    },
  };
  const services = {
    viewportGridService,
    segmentationService,
    uiNotificationService,
    displaySetService,
    customizationService,
    uiDialogService: { show: jest.fn(), hide: jest.fn() },
    cornerstoneViewportService: {
      getCornerstoneViewport: () => shown.viewport,
    },
  };
  const { actions } = segmentationCommands({
    servicesManager: { services },
    commandsManager,
  } as never);
  return { actions, assignments, active, shown, ...services, commandsManager };
}

const labelmapRow = (segmentationId: string, extra: Partial<Row> = {}): Row => ({
  segmentationId,
  type: 'Labelmap',
  mode: 'edit',
  readOnly: false,
  ...extra,
});

describe('segmentation commands', () => {
  beforeEach(() => jest.clearAllMocks());

  it('setActiveSegmentation chooses the pane edit target now and in its content', () => {
    const { actions, segmentationService, assignments } = setup({
      segmentations: { s1: { segmentationId: 's1' } },
    });

    actions.setActiveSegmentation({ segmentationId: 's1' });

    expect(segmentationService.setActiveSegmentation).toHaveBeenCalledWith('a', 's1');
    expect(assignments.get('a').display).toEqual({ activeSegmentationId: 's1' });
    expect(assignments.get('b').display).toBeUndefined();
  });

  it('setActiveSegmentAndCenter selects the segment and jumps forward with the customized highlight', () => {
    const { actions, segmentationService } = setup({
      segmentations: { s1: { segmentationId: 's1' } },
    });

    actions.setActiveSegmentAndCenterCommand({ segmentationId: 's1', segmentIndex: 2 });

    expect(segmentationService.setActiveSegment).toHaveBeenCalledWith('s1', 2);
    expect(segmentationService.jumpToSegment).toHaveBeenCalledWith('s1', 2, {
      highlight: { opacity: 0.5, durationMs: 10 },
    });
  });

  it('respects a view-only viewport even when invoked directly', async () => {
    const { actions, segmentationService, uiDialogService } = setup({
      segmentations: {
        seg: { segmentationId: 'seg', label: 'Liver', segments: { 1: { label: 'Test' } } },
      },
      saves: { seg: { id: 'seg', kind: 'segmentation', dirty: true } },
    });
    segmentationService.checkAccess.mockReturnValue({ allowed: false });
    const target = { segmentationId: 'seg', viewportId: 'b', segmentIndex: 1 };
    await expect(actions.editSegmentationLabel(target)).resolves.toBe(false);
    await expect(actions.editSegmentLabel(target)).resolves.toBe(false);
    await expect(actions.deleteSegmentationCommand(target)).resolves.toBe(false);
    expect(segmentationService.checkAccess).toHaveBeenCalledWith(
      'edit',
      { segmentationId: 'seg', segmentIndex: 1 },
      'b'
    );
    expect(uiDialogService.show).not.toHaveBeenCalled();
    expect(callInputDialog).not.toHaveBeenCalled();
    expect(segmentationService.remove).not.toHaveBeenCalled();
  });

  it('does not rename a segment replaced while the editor is open', async () => {
    const segments = { 1: { label: 'First', segmentUID: 'before' } };
    const { actions, segmentationService } = setup({
      segmentations: { seg: { segmentationId: 'seg', segments } },
    });
    (callInputDialog as jest.Mock).mockResolvedValueOnce('New label');
    const rename = actions.editSegmentLabel({
      segmentationId: 'seg',
      segmentIndex: 1,
      viewportId: 'b',
    });
    segments[1] = { label: 'First', segmentUID: 'after' };
    await expect(rename).resolves.toBe(false);
    expect(segmentationService.setSegmentLabel).not.toHaveBeenCalled();
  });

  describe('deleteSegmentation', () => {
    it.each([true, false])(
      'requires confirmation for dirty segmentations (imported: %s)',
      async imported => {
        const { actions, uiDialogService, segmentationService, viewportGridService } = setup({
          segmentations: {
            seg: { segmentationId: 'seg', collectionId: imported ? 'seg' : 'default' },
          },
          imports: imported ? { seg: { segmentationId: 'seg', collectionId: 'seg' } } : {},
          saves: { seg: { dirty: true } },
        });
        const remove = () => actions.deleteSegmentationCommand({ segmentationId: 'seg' });
        const cancel = remove();
        const prompt = uiDialogService.show.mock.calls[0][0];
        expect(prompt.modal).toBe(true);
        prompt.onClose(prompt.id);
        await expect(cancel).resolves.toBe(false);
        expect(segmentationService.remove).not.toHaveBeenCalled();
        expect(viewportGridService.forgetCollection).not.toHaveBeenCalled();

        const proceed = remove();
        uiDialogService.show.mock.calls[1][0].contentProps.onDecision(true);
        await expect(proceed).resolves.toBe(true);
        expect(segmentationService.remove).toHaveBeenCalledWith('seg', 'a');
        // The service owns import cleanup, including clearing shared access.
        expect(viewportGridService.forgetCollection).not.toHaveBeenCalled();
      }
    );

    it('disregards a late confirmation after a segmentation is replaced', async () => {
      const segmentations = { seg: { segmentationId: 'seg' } };
      const { actions, uiDialogService, segmentationService } = setup({
        segmentations,
        saves: { seg: { dirty: true } },
      });
      const pending = actions.deleteSegmentationCommand({ segmentationId: 'seg' });
      segmentations.seg = { ...segmentations.seg };
      uiDialogService.show.mock.calls[0][0].contentProps.onDecision(true);
      await expect(pending).resolves.toBe(false);
      expect(segmentationService.remove).not.toHaveBeenCalled();
    });

    it('removes a stored record locally in just one viewport when requested', async () => {
      const { actions, segmentationService, viewportGridService } = setup({
        segmentations: { seg: { segmentationId: 'seg', collectionId: 'seg' } },
        imports: { seg: { segmentationId: 'seg', collectionId: 'seg' } },
      });
      actions.removeSegmentationFromViewportCommand({ segmentationId: 'seg' });
      expect(segmentationService.remove).not.toHaveBeenCalled();
      expect(viewportGridService.setCollectionAccess).toHaveBeenCalledWith('a', 'seg', 'hide');
      expect(viewportGridService.setCollectionAccess).toHaveBeenCalledTimes(1);
    });

    it('deletes a segmentation made from scratch and hands its panes another edit target', async () => {
      const segmentations = {
        s1: { segmentationId: 's1', collectionId: 'default' },
        s2: { segmentationId: 's2', collectionId: 'default' },
      };
      const { actions, segmentationService, assignments, active } = setup({
        segmentations,
        rows: { a: [labelmapRow('s1'), labelmapRow('s2')] },
      });
      active.set('a', 's1');
      assignments.set('a', {
        viewportId: 'a',
        source: 'ct',
        display: { activeSegmentationId: 's1', scope: { exclude: [{ segmentationId: 's1' }] } },
      });

      expect(await actions.deleteSegmentationCommand({ segmentationId: 's1' })).toBe(true);

      expect(segmentationService.remove).toHaveBeenCalledWith('s1', 'a');
      expect(active.get('a')).toBe('s2');
      expect(assignments.get('a').display).toEqual({ activeSegmentationId: 's2' });
    });
  });

  it('removeSegmentationFromViewport excludes a scratch segmentation from the given pane only', async () => {
    const { actions, segmentationService, assignments } = setup({
      segmentations: { s1: { segmentationId: 's1', collectionId: 'default' } },
    });

    actions.removeSegmentationFromViewportCommand({ segmentationId: 's1', viewportId: 'b' });

    expect(segmentationService.removeRepresentationsFromViewport).toHaveBeenCalledWith('b', {
      segmentationId: 's1',
    });
    expect(assignments.get('b').display).toEqual({
      scope: { exclude: [{ segmentationId: 's1' }] },
    });
    expect(assignments.get('a').display).toBeUndefined();
  });

  describe('activateSelectedSegmentationOfType', () => {
    it('makes the pane edit the first editable segmentation of the tool type', () => {
      const { actions, segmentationService, active } = setup({
        segmentations: { lm: {}, c1: {}, c2: {} },
        rows: {
          a: [
            labelmapRow('lm'),
            labelmapRow('c1', { type: 'Contour', readOnly: true, mode: 'view' }),
            labelmapRow('c2', { type: 'Contour' }),
          ],
        },
      });
      active.set('a', 'lm');

      actions.activateSelectedSegmentationOfType({ segmentationRepresentationType: 'Contour' });

      expect(segmentationService.setActiveSegmentation).toHaveBeenLastCalledWith('a', 'c2');
    });

    it('keeps an edit target of the tool type', () => {
      const { actions, segmentationService, active } = setup({
        segmentations: { lm: {}, lm2: {} },
        rows: { a: [labelmapRow('lm'), labelmapRow('lm2')] },
      });
      active.set('a', 'lm2');

      actions.activateSelectedSegmentationOfType({ segmentationRepresentationType: 'Labelmap' });

      expect(segmentationService.setActiveSegmentation).not.toHaveBeenCalled();
    });
  });

  describe.each([
    ['locked', ['cornerstone-refused-locked']],
    ['view', []],
  ])('refused by the pane (%s)', (reason, messages) => {
    it.each([
      ['editSegmentLabel', 'edit'],
      ['editSegmentationLabel', 'edit'],
      ['addSegmentCommand', 'edit'],
      ['deleteSegmentCommand', 'delete'],
      ['deleteSegmentationCommand', 'delete'],
    ] as const)('%s changes nothing and says why once', async (command, action) => {
      const { actions, segmentationService, uiDialogService, uiNotificationService } = setup({
        segmentations: { s1: { segmentationId: 's1', label: 'CT', segments: { 2: {} } } },
      });
      (segmentationService.checkAccess as jest.Mock).mockReturnValue({ allowed: false, reason });

      expect(await actions[command]({ segmentationId: 's1', segmentIndex: 2 } as never)).toBe(
        false
      );

      expect(segmentationService.checkAccess).toHaveBeenCalledWith(
        action,
        expect.objectContaining({ segmentationId: 's1' }),
        'a'
      );
      for (const change of ['addSegment', 'removeSegment', 'remove', 'setSegmentLabel']) {
        expect(segmentationService[change]).not.toHaveBeenCalled();
      }
      expect(callInputDialog).not.toHaveBeenCalled();
      expect(uiDialogService.show).not.toHaveBeenCalled();
      expect(uiNotificationService.show.mock.calls.map(([{ id }]) => id)).toEqual(messages);
    });
  });

  describe('interpolateLabelmap', () => {
    const target = { segmentationId: 's1', segmentIndex: 2 };
    // Two slices at two times. An image id is `group/slice`.
    const headers = (type: string, imageId: string) => {
      // `1/1b` is a second image at the place of `1/1`.
      const [group, slice] = String(imageId)
        .split('/')
        .map(part => parseInt(part, 10));
      if (!slice) {
        return undefined;
      }
      const ImagePositionPatient = [0, 0, slice];
      return {
        instance: { ImagePositionPatient, TemporalPositionIdentifier: group },
        imagePlaneModule: { imagePositionPatient: ImagePositionPatient },
      }[type];
    };
    beforeAll(() => metaData.addProvider(headers, 10000));
    afterAll(() => metaData.removeProvider(headers));

    const interpolateMaskOf = async (
      referencedImageIds: string[] | undefined,
      shownGroup: number | null = 4
    ) => {
      const representationData = { Labelmap: { referencedImageIds } };
      const { actions, shown } = setup({
        segmentations: { s1: { segmentationId: 's1', representationData } },
      });
      shown.group = shownGroup;
      await actions.interpolateLabelmap(target);
      return (interpolate as jest.Mock).mock.lastCall[0];
    };

    it('stays in the dimension group shown at the start, for a mask of each group', async () => {
      expect(await interpolateMaskOf(['1/1', '1/2', '2/1', '2/2'])).toEqual({
        ...target,
        viewport: expect.objectContaining({ id: 'a' }),
        dimensionGroupNumber: 4,
      });
    });

    it('names no group and no pane for one mask that all groups share', async () => {
      // Cornerstone refuses the group, and with the pane a result after cine moved on.
      expect(await interpolateMaskOf(['1/1', '1/2'])).toEqual(target);
    });

    it.each([
      ['each group', ['1/1', '1/2', '2/1', '2/2'], { dimensionGroupNumber: 2 }],
      ['all groups', ['1/1', '1/2'], undefined],
    ])('asks for the group of a PET over a CT, for a mask of %s', async (_, ids, group) => {
      const source = { displaySetId: 'pt' };
      const representationData = { Labelmap: { referencedImageIds: ids } };
      const { actions, shown, displaySetService } = setup({
        segmentations: { s1: { segmentationId: 's1', source, representationData } },
      });
      // The pane refers to the CT, which has no groups.
      shown.group = undefined;
      displaySetService.getDisplaySetByUID.mockReturnValue({
        displaySetInstanceUID: 'pt',
        volumeId: 'pet',
      } as never);
      const volume = {
        isDynamicVolume: () => true,
        numDimensionGroups: 4,
        dimensionGroupNumber: 2,
      };
      const getVolume = jest.spyOn(cache, 'getVolume').mockReturnValue(volume as never);
      await actions.interpolateLabelmap(target);
      expect(getVolume).toHaveBeenCalledWith('pet');
      getVolume.mockRestore();
      expect((interpolate as jest.Mock).mock.lastCall[0]).toEqual({
        ...target,
        ...(group && { viewport: expect.objectContaining({ id: 'a' }), ...group }),
      });
    });

    it('keeps the pane for a series without groups', async () => {
      expect(await interpolateMaskOf(['1/1', '1/2'], null)).toEqual({
        ...target,
        viewport: expect.objectContaining({ id: 'a' }),
      });
    });

    it.each([
      ['a header is missing', ['1/1', '1/2', 'not loaded']],
      ['two images lie at one place and no header tells them apart', ['1/1', '1/2', '1/1b']],
      ['the mask names no images', undefined],
    ])('keeps the pane when %s', async (_, imageIds) => {
      expect(await interpolateMaskOf(imageIds)).toEqual({
        ...target,
        viewport: expect.objectContaining({ id: 'a' }),
      });
    });

    it.each([
      ['hidden', ['cornerstone-refused-hidden']],
      ['view', []],
      ['editingDisabled', []],
    ])('edits nothing in a pane that may not paint (%s)', async (reason, messages) => {
      const { actions, uiNotificationService } = setup();
      mockCheck.mockReturnValueOnce({ allowed: false, reason } as never);
      expect(await actions.interpolateLabelmap(target)).toBe(false);
      expect(mockCheck).toHaveBeenCalledWith('paint', target);
      expect(interpolate).not.toHaveBeenCalled();
      expect(uiNotificationService.show.mock.calls.map(([{ id }]) => id)).toEqual(messages);
    });

    it.each([
      ['missing', { current: undefined }],
      ['gone', { current: { isDestroyed: true } }],
    ])('edits nothing when the pane is %s', async (_, { current }) => {
      const { actions, shown } = setup();
      shown.viewport = current as never;
      expect(await actions.interpolateLabelmap(target)).toBe(false);
      expect(mockCheck).not.toHaveBeenCalled();
      expect(interpolate).not.toHaveBeenCalled();
    });
  });

  describe('saveSegmentation', () => {
    it('leaves confirmation and the predecessor to the store command', async () => {
      const { actions, segmentationService, commandsManager } = setup({
        segmentations: { s1: { segmentationId: 's1' } },
      });
      (createReportAsync as jest.Mock).mockImplementation(async ({ getReport }) => {
        await getReport();
        return ['stored'];
      });

      await expect(
        actions.saveSegmentationCommand({ segmentationId: 's1', modality: 'SEG' })
      ).resolves.toEqual(['stored']);

      expect(commandsManager.runCommand).toHaveBeenCalledWith('storeSegmentation', {
        segmentationId: 's1',
        modality: 'SEG',
      });
      expect(segmentationService.remove).not.toHaveBeenCalled();
      expect(nativeSegmentation.updateSegmentations).not.toHaveBeenCalled();
    });

    it('does not acknowledge a save for a cancelled export', async () => {
      const { actions, commandsManager } = setup({
        segmentations: { s1: { segmentationId: 's1' } },
      });
      (createReportAsync as jest.Mock).mockResolvedValue(undefined);
      await actions.saveSegmentationCommand({ segmentationId: 's1' });
      expect(commandsManager.runCommand).not.toHaveBeenCalled();
      expect(nativeSegmentation.updateSegmentations).not.toHaveBeenCalled();
    });

    it('names the segmentation and the format, so that errors of other saves stay', async () => {
      const { actions } = setup();
      (createReportAsync as jest.Mock).mockResolvedValue(undefined);
      await actions.saveSegmentationCommand({ segmentationId: 's1' });
      await actions.saveSegmentationCommand({ segmentationId: 's1', modality: 'SEG' });
      await actions.saveSegmentationCommand({ segmentationId: 's1', modality: 'RTSTRUCT' });
      await actions.saveSegmentationCommand({ segmentationId: 's2' });

      const [first, again, contours, other] = (createReportAsync as jest.Mock).mock.calls.map(
        ([options]) => options.saveKey
      );
      expect(first).toBeTruthy();
      expect(again).toBe(first);
      expect(new Set([first, contours, other]).size).toBe(3);
    });
  });

  describe('segment bidirectional', () => {
    // The worker's axes, in world millimetres of the image's own pixel spacing.
    const largest = {
      segmentIndex: 2,
      majorAxis: [
        [0, 0, 0],
        [9, 0, 0],
      ],
      minorAxis: [
        [4, -2, 0],
        [4, 2, 0],
      ],
      maxMajor: 9,
      maxMinor: 4,
    };
    /** A segment bidirectional of segment 2 of `s1` on the group that the panes show. */
    const stored = (points: number[][]) => ({
      annotationUID: 'bidi',
      metadata: {
        toolName: 'SegmentBidirectional',
        segmentationId: 's1',
        segmentIndex: 2,
        dimensionGroupNumber: 4,
      },
      data: { handles: { points } },
    });
    const segmentations = () => ({
      s1: {
        segmentationId: 's1',
        activeSegmentIndex: 2,
        segments: { 2: { cachedStats: { a: 1 } } },
      },
    });

    beforeEach(() => {
      (cstUtils.segmentation.getUniqueSegmentIndices as jest.Mock).mockReturnValue([2]);
      (cstUtils.segmentation.getSegmentLargestBidirectional as jest.Mock).mockResolvedValue([
        largest,
      ]);
      (SegmentBidirectionalTool.hydrate as jest.Mock).mockReturnValue({ annotationUID: 'bidi' });
    });

    describe('runSegmentBidirectional', () => {
      it('draws the largest bidirectional of the pane edit target and shows it', async () => {
        const { actions, segmentationService, active, commandsManager } = setup({
          segmentations: segmentations(),
        });
        active.set('a', 's1');

        await actions.runSegmentBidirectional();

        expect(SegmentBidirectionalTool.hydrate).toHaveBeenCalledWith(
          'a',
          [largest.majorAxis, largest.minorAxis],
          { segmentIndex: 2, segmentationId: 's1' }
        );
        expect(commandsManager.run).toHaveBeenCalledWith('jumpToMeasurement', { uid: 'bidi' });
        // The statistics show what the annotation measures once drawn, in the calibration of its
        // image (`setupSegmentBidirectionalHandler`), not the worker's millimetres.
        expect(segmentationService.setSegmentCachedStats).not.toHaveBeenCalled();
      });

      it('shows nothing when Cornerstone refuses the measurement', async () => {
        const { actions, commandsManager } = setup({ segmentations: segmentations() });
        (SegmentBidirectionalTool.hydrate as jest.Mock).mockReturnValue(undefined);

        await actions.runSegmentBidirectional({ segmentationId: 's1', segmentIndex: 2 });

        expect(commandsManager.run).not.toHaveBeenCalled();
      });

      it('asks for a drawing when the segment is empty', async () => {
        const { actions, uiNotificationService } = setup({ segmentations: segmentations() });
        (cstUtils.segmentation.getUniqueSegmentIndices as jest.Mock).mockReturnValue([]);

        await actions.runSegmentBidirectional({ segmentationId: 's1', segmentIndex: 2 });

        expect(uiNotificationService.show).toHaveBeenCalled();
        expect(cstUtils.segmentation.getSegmentLargestBidirectional).not.toHaveBeenCalled();
        expect(SegmentBidirectionalTool.hydrate).not.toHaveBeenCalled();
      });

      it('says after each failed try that the segment could not be measured, and draws on a good one', async () => {
        const { actions, commandsManager, uiNotificationService } = setup({
          segmentations: segmentations(),
        });
        const error = new Error('Worker failed (error)');
        const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
        (cstUtils.segmentation.getSegmentLargestBidirectional as jest.Mock)
          .mockRejectedValueOnce(error)
          .mockRejectedValueOnce(error);
        const measure = () =>
          actions.runSegmentBidirectional({ segmentationId: 's1', segmentIndex: 2 });

        // Resolved: a rejection would reach the error boundary, which cannot name the task.
        await expect(measure()).resolves.toBeUndefined();
        await expect(measure()).resolves.toBeUndefined();

        const message = {
          id: 'segment-bidirectional-failed',
          title: 'SegmentationPanel:Segment Bidirectional',
          message: 'SegmentationPanel:Could not measure this segment. Try again.',
          type: 'error',
          allowDuplicates: true,
        };
        expect(uiNotificationService.show.mock.calls).toEqual([[message], [message]]);
        expect(warn.mock.calls.map(call => call.at(-1))).toEqual([error, error]);
        expect(SegmentBidirectionalTool.hydrate).not.toHaveBeenCalled();
        expect(commandsManager.run).not.toHaveBeenCalled();
        warn.mockRestore();

        await measure();
        expect(SegmentBidirectionalTool.hydrate).toHaveBeenCalledTimes(1);
        expect(commandsManager.run).toHaveBeenCalledWith('jumpToMeasurement', { uid: 'bidi' });
        expect(uiNotificationService.show).toHaveBeenCalledTimes(2);
      });

      it('takes an error of anything but the measurement for what it is', async () => {
        const { actions, uiNotificationService } = setup({ segmentations: segmentations() });
        (SegmentBidirectionalTool.hydrate as jest.Mock).mockImplementationOnce(() => {
          throw new Error('not the worker');
        });

        await expect(
          actions.runSegmentBidirectional({ segmentationId: 's1', segmentIndex: 2 })
        ).rejects.toThrow('not the worker');
        expect(uiNotificationService.show).not.toHaveBeenCalled();
      });
    });

    // What makes a search stale is Cornerstone's to say: `bidirectionalRace.test.ts` runs it.
    describe.each(['runSegmentBidirectional', 'updateSegmentBidirectional'] as const)(
      '%s, with a search that takes a while',
      command => {
        /** Runs the command, and lets `meanwhile` happen before the worker answers. */
        async function during(meanwhile: (context: ReturnType<typeof setup>) => void) {
          let answer: (found: unknown[]) => void;
          (cstUtils.segmentation.getSegmentLargestBidirectional as jest.Mock).mockReturnValueOnce(
            new Promise(resolve => (answer = resolve))
          );
          (cornerstoneTools.annotation.state.getAnnotations as jest.Mock).mockReturnValue([
            stored([[1, 1, 1]]),
          ]);
          const context = setup({ segmentations: segmentations() });
          const running = context.actions[command]({
            segmentationId: 's1',
            segmentIndex: 2,
            viewportId: 'a',
          });
          meanwhile(context);
          answer([largest]);
          await running;
          (cornerstoneTools.annotation.state.getAnnotations as jest.Mock).mockReturnValue([]);
          return context.uiNotificationService.show;
        }
        afterEach(() => mockUnchanged.mockReturnValue(true));

        it('draws what it found while nothing changed', async () => {
          const show = await during(() => undefined);
          expect(cstUtils.captureRevision).toHaveBeenCalledWith(
            { segmentationId: 's1', segmentIndex: 2 },
            expect.objectContaining({ id: 'a' })
          );
          expect(SegmentBidirectionalTool.hydrate).toHaveBeenCalledTimes(1);
          expect(show).not.toHaveBeenCalled();
        });

        it('draws nothing after a change, and tells only a reader who asked', async () => {
          const show = await during(() => mockUnchanged.mockReturnValue(false));
          expect(SegmentBidirectionalTool.hydrate).not.toHaveBeenCalled();
          expect(show).toHaveBeenCalledTimes(command === 'runSegmentBidirectional' ? 1 : 0);
        });

        it('says nothing once the pane is gone', async () => {
          const show = await during(({ shown }) => {
            mockUnchanged.mockReturnValue(false);
            shown.viewport.isDestroyed = true;
          });
          expect(SegmentBidirectionalTool.hydrate).not.toHaveBeenCalled();
          expect(show).not.toHaveBeenCalled();
        });
      }
    );

    describe('updateSegmentBidirectional', () => {
      const target = { segmentationId: 's1', segmentIndex: 2, viewportId: 'b' };
      afterEach(() =>
        (cornerstoneTools.annotation.state.getAnnotations as jest.Mock).mockReturnValue([])
      );

      it('moves the annotation to new axes without moving a pane or saying anything', async () => {
        const { actions, commandsManager, uiNotificationService } = setup({
          segmentations: segmentations(),
        });
        (cornerstoneTools.annotation.state.getAnnotations as jest.Mock).mockReturnValue([
          stored([
            [0, 0, 0],
            [5, 0, 0],
            [2, -1, 0],
            [2, 1, 0],
          ]),
        ]);

        await actions.updateSegmentBidirectional(target);

        expect(SegmentBidirectionalTool.hydrate).toHaveBeenCalledWith(
          'b',
          [largest.majorAxis, largest.minorAxis],
          { segmentIndex: 2, segmentationId: 's1' }
        );
        expect(commandsManager.run).not.toHaveBeenCalled();
        expect(uiNotificationService.show).not.toHaveBeenCalled();
      });

      it('leaves the annotation, and the measurement it shows, when the axes are the same', async () => {
        const { actions } = setup({ segmentations: segmentations() });
        (cornerstoneTools.annotation.state.getAnnotations as jest.Mock).mockReturnValue([
          stored([...largest.majorAxis, ...largest.minorAxis].map(point => [...point])),
        ]);

        await actions.updateSegmentBidirectional(target);

        expect(SegmentBidirectionalTool.hydrate).not.toHaveBeenCalled();
      });

      it.each([
        ['segment', 'segmentIndex'],
        ['measurement', 'annotationUID'],
      ])('says nothing when the %s is hidden or locked: nobody asked for it', async (_, key) => {
        const { actions } = setup({ segmentations: segmentations() });
        (cornerstoneTools.annotation.state.getAnnotations as jest.Mock).mockReturnValue([
          stored([[1, 1, 1]]),
        ]);
        mockCheck.mockImplementation((_action, denied) => ({ allowed: !(key in denied) }));

        await actions.updateSegmentBidirectional(target);
        mockCheck.mockImplementation(() => ({ allowed: true }));

        // Cornerstone would refuse this one with an event, which the reader sees.
        expect(SegmentBidirectionalTool.hydrate).not.toHaveBeenCalled();
        expect(cstUtils.segmentation.getSegmentLargestBidirectional).not.toHaveBeenCalled();
      });

      it('draws nothing for a segment without a bidirectional, or with no pixels in the pane', async () => {
        const { actions, uiNotificationService } = setup({ segmentations: segmentations() });

        await actions.updateSegmentBidirectional(target);
        (cornerstoneTools.annotation.state.getAnnotations as jest.Mock).mockReturnValue([
          stored([]),
        ]);
        (cstUtils.segmentation.getUniqueSegmentIndices as jest.Mock).mockReturnValue([]);
        await actions.updateSegmentBidirectional(target);

        expect(cstUtils.segmentation.getSegmentLargestBidirectional).not.toHaveBeenCalled();
        expect(SegmentBidirectionalTool.hydrate).not.toHaveBeenCalled();
        expect(uiNotificationService.show).not.toHaveBeenCalled();
      });
    });
  });

  it('rejects a stale load request without unlocking an unrelated record', async () => {
    const { actions, uiNotificationService, segmentationService } = setup();
    await expect(actions.loadOpenedCommand({ segmentationId: 'gone' })).resolves.toMatchObject({
      status: 'rejected',
    });
    expect(segmentationService.unlockSegmentation).not.toHaveBeenCalled();
    expect(uiNotificationService.show).toHaveBeenCalledTimes(1);
  });

  it('loadOpened keeps stored findings where the mode turns editing off, and says when it cannot', async () => {
    const {
      actions,
      segmentationService,
      customizationService,
      uiNotificationService,
      viewportGridService,
    } = setup({ segmentations: { s1: { segmentationId: 's1' } } });
    const keepReview = jest.fn().mockReturnValueOnce(true).mockReturnValueOnce(false);
    Object.assign(customizationService, {
      getCustomization: (key: string) => key === 'panelSegmentation.disableEditing',
    });
    Object.assign(viewportGridService, {
      get: (id: string) =>
        id === 'a' ? { opened: 's1', display: { collections: { s1: 'view' } } } : undefined,
      keepReview,
    });
    await expect(actions.loadOpenedCommand({})).resolves.toEqual({
      status: 'loaded',
      editable: false,
    });
    expect(keepReview).toHaveBeenCalledWith('a', 's1');
    expect(uiNotificationService.show).not.toHaveBeenCalled();

    await expect(
      actions.loadOpenedCommand({ viewportId: 'b', segmentationId: 's1' })
    ).resolves.toMatchObject({ status: 'rejected' });
    expect(uiNotificationService.show).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'warning' })
    );
    expect(segmentationService.unlockSegmentation).not.toHaveBeenCalled();
  });

  it('loadOpened edits a report through its command, and reports a failure instead of throwing', async () => {
    const {
      actions,
      commandsManager,
      uiNotificationService,
      viewportGridService,
      displaySetService,
    } = setup();
    Object.assign(viewportGridService, {
      get: () => ({ opened: 'sr', display: { collections: { sr: 'view' } } }),
    });
    Object.assign(displaySetService, {
      getDisplaySetByUID: () => ({ Modality: 'SR', canEdit: () => true }),
    });
    commandsManager.runCommand.mockImplementationOnce(async () => ({ collectionId: 'sr' }));
    await expect(actions.loadOpenedCommand({ viewportId: 'a' })).resolves.toEqual({
      status: 'loaded',
      editable: true,
    });
    expect(commandsManager.runCommand).toHaveBeenCalledWith('editStructuredReport', {
      viewportId: 'a',
      displaySetInstanceUID: 'sr',
    });

    commandsManager.runCommand.mockImplementationOnce(async () => {
      throw new Error('The report contains no editable findings.');
    });
    await expect(actions.loadOpenedCommand({ viewportId: 'a' })).resolves.toEqual({
      status: 'rejected',
      reason: 'The report contains no editable findings.',
    });
    expect(uiNotificationService.show).toHaveBeenCalledTimes(1);
  });

  it('reports an unlock failure once without claiming that the record is loaded', async () => {
    const { actions, segmentationService, uiNotificationService, assignments } = setup({
      imports: { s1: { displaySetInstanceUID: 's1' } },
    });
    assignments.get('a').display = { collections: { s1: 'view' } };
    segmentationService.unlockSegmentation.mockImplementation(() => {
      throw new Error('Segmentation was refused');
    });
    await expect(actions.loadOpenedCommand({ segmentationId: 's1' })).resolves.toEqual({
      status: 'rejected',
      reason: 'Segmentation was refused',
    });
    expect(uiNotificationService.show).toHaveBeenCalledTimes(1);
    expect(uiNotificationService.show).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'Segmentation was refused' })
    );
  });
});
