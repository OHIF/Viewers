import {
  segmentation as nativeSegmentation,
  SegmentBidirectionalTool,
  utilities as cstUtils,
} from '@cornerstonejs/tools';
import * as cornerstoneTools from '@cornerstonejs/tools';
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
jest.mock('@cornerstonejs/tools', () => ({
  Enums: jest.requireActual('@cornerstonejs/tools').Enums,
  SegmentBidirectionalTool: { toolName: 'SegmentBidirectional', hydrate: jest.fn() },
  // The segment bidirectional annotations that Cornerstone stores.
  annotation: { state: { getAllAnnotations: jest.fn(() => []) } },
  segmentation: { updateSegmentations: jest.fn() },
  utilities: {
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
  const services = {
    viewportGridService,
    segmentationService,
    uiNotificationService,
    displaySetService,
    customizationService,
    uiDialogService: { show: jest.fn(), hide: jest.fn() },
    cornerstoneViewportService: { getCornerstoneViewport: () => ({ id: 'a' }) },
  };
  const { actions } = segmentationCommands({
    servicesManager: { services },
    commandsManager,
  } as never);
  return { actions, assignments, active, ...services, commandsManager };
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

  it('setActiveSegmentation chooses the pane edit target now and in its assignment', () => {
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
    /** A segment bidirectional of segment 2 of `s1` that Cornerstone stores, with these handles. */
    const stored = (points: number[][]) => ({
      annotationUID: 'bidi',
      metadata: { toolName: 'SegmentBidirectional', segmentationId: 's1', segmentIndex: 2 },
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
    });

    describe('updateSegmentBidirectional', () => {
      const target = { segmentationId: 's1', segmentIndex: 2, viewportId: 'b' };

      it('moves the annotation to new axes without moving a pane or saying anything', async () => {
        const { actions, commandsManager, uiNotificationService } = setup({
          segmentations: segmentations(),
        });
        (cornerstoneTools.annotation.state.getAllAnnotations as jest.Mock).mockReturnValueOnce([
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
        (cornerstoneTools.annotation.state.getAllAnnotations as jest.Mock).mockReturnValueOnce([
          stored([...largest.majorAxis, ...largest.minorAxis].map(point => [...point])),
        ]);

        await actions.updateSegmentBidirectional(target);

        expect(SegmentBidirectionalTool.hydrate).not.toHaveBeenCalled();
      });

      it('draws nothing for a segment without a bidirectional, or with no pixels in the pane', async () => {
        const { actions, uiNotificationService } = setup({ segmentations: segmentations() });

        await actions.updateSegmentBidirectional(target);
        (cornerstoneTools.annotation.state.getAllAnnotations as jest.Mock).mockReturnValueOnce([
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
