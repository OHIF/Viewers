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
  copies = {},
}: {
  segmentations?: Record<string, Record<string, unknown>>;
  rows?: Record<string, Row[]>;
  imports?: Record<string, Record<string, unknown>>;
  copies?: Record<string, Record<string, unknown>>;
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
    getAssignment: (id: string) => assignments.get(id),
    setDisplays: jest.fn((next: Record<string, any>[]) =>
      next.forEach(assignment =>
        assignments.set(assignment.viewportId as string, {
          ...assignments.get(assignment.viewportId as string),
          ...assignment,
        })
      )
    ),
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
    getWorkingCopy: jest.fn((id: string) => copies[id]),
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
      return true;
    }),
    setActiveSegment: jest.fn(),
    jumpToSegment: jest.fn(),
    removeRepresentationsFromViewport: jest.fn(),
    remove: jest.fn((id: string) => {
      delete segmentations[id];
      return true;
    }),
    discardWorkingCopy: jest.fn((id: string) => {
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

  it('respects the pane on a review-only copy even when invoked directly', async () => {
    const { actions, segmentationService, uiDialogService } = setup({
      segmentations: {
        copy: { segmentationId: 'copy', label: 'Copy', segments: { 1: { label: 'Test' } } },
      },
      copies: { copy: { id: 'copy', kind: 'segmentation', dirty: true } },
    });
    segmentationService.checkAccess.mockReturnValue({ allowed: false });
    const target = { segmentationId: 'copy', viewportId: 'b', segmentIndex: 1 };
    await expect(actions.editSegmentationLabel(target)).resolves.toBe(false);
    await expect(actions.editSegmentLabel(target)).resolves.toBe(false);
    await expect(actions.deleteSegmentationCommand(target)).resolves.toBe(false);
    expect(segmentationService.checkAccess).toHaveBeenCalledWith(
      'edit',
      { segmentationId: 'copy', segmentIndex: 1 },
      'b'
    );
    expect(uiDialogService.show).not.toHaveBeenCalled();
    expect(callInputDialog).not.toHaveBeenCalled();
    expect(segmentationService.discardWorkingCopy).not.toHaveBeenCalled();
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
    it.each(['segmentation', 'annotation'])(
      'confirms a dirty %s copy and cancels on dismissal',
      async kind => {
        const copy = {
          id: 'copy',
          kind,
          dirty: true,
          collectionId: 'copy',
          provenance: { sourceId: 'original', sourceCollectionId: 'original' },
        };
        const { actions, uiDialogService, segmentationService, viewportGridService } = setup({
          copies: { copy },
        });
        const cancel = actions.discardCopyCommand({ id: copy.id });
        const prompt = uiDialogService.show.mock.calls[0][0];
        expect(prompt.modal).toBe(true);
        prompt.onClose(prompt.id);
        await expect(cancel).resolves.toBe(false);
        expect(segmentationService.discardWorkingCopy).not.toHaveBeenCalled();
        expect(viewportGridService.forgetCollection).not.toHaveBeenCalled();

        const proceed =
          kind === 'segmentation'
            ? actions.deleteSegmentationCommand({ segmentationId: copy.id })
            : actions.discardCopyCommand({ id: copy.id });
        uiDialogService.show.mock.calls[1][0].contentProps.onDecision(true);
        await expect(proceed).resolves.toBe(true);
        expect(viewportGridService.forgetCollection).toHaveBeenCalledWith('copy', 'original');
      }
    );

    it('disregards a late confirmation after a copy has been removed or replaced', async () => {
      const copies = { copy: { id: 'copy', kind: 'annotation', dirty: true } };
      const { actions, uiDialogService, segmentationService } = setup({ copies });
      const pending = actions.discardCopyCommand({ id: 'copy' });
      copies.copy = { ...copies.copy };
      uiDialogService.show.mock.calls[0][0].contentProps.onDecision(true);
      await expect(pending).resolves.toBe(false);
      expect(segmentationService.discardWorkingCopy).not.toHaveBeenCalled();
    });
    it('discards a working copy and what the panes kept about it', async () => {
      const segmentations = {
        copy: { segmentationId: 'copy', collectionId: 'copy' },
        seg: { segmentationId: 'seg', collectionId: 'seg' },
      };
      const { actions, segmentationService, viewportGridService, assignments } = setup({
        segmentations,
        copies: {
          copy: {
            id: 'copy',
            kind: 'segmentation',
            collectionId: 'copy',
            provenance: { sourceId: 'seg' },
          },
        },
      });
      assignments.set('a', {
        viewportId: 'a',
        source: 'ct',
        display: { collections: { copy: 'edit', seg: 'view' }, activeSegmentationId: 'copy' },
      });

      expect(await actions.deleteSegmentationCommand({ segmentationId: 'copy' })).toBe(true);

      expect(segmentationService.discardWorkingCopy).toHaveBeenCalledWith('copy');
      expect(segmentationService.remove).not.toHaveBeenCalled();
      expect(viewportGridService.forgetCollection).toHaveBeenCalledWith('copy', undefined);
    });

    it('never deletes a loaded record: it leaves the active pane only', async () => {
      const { actions, segmentationService, viewportGridService } = setup({
        segmentations: { seg: { segmentationId: 'seg', collectionId: 'seg' } },
        imports: { seg: { segmentationId: 'seg', collectionId: 'seg' } },
      });

      await actions.deleteSegmentationCommand({ segmentationId: 'seg' });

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
    it('keeps a scratch segmentation editable and names the stored instance as its predecessor', async () => {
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
      expect(nativeSegmentation.updateSegmentations).toHaveBeenCalledWith([
        {
          segmentationId: 's1',
          payload: { predecessorImageId: 'wadors:stored' },
        },
      ]);
    });

    it('leaves a working copy to the store, which marks it saved', async () => {
      const { actions, segmentationService } = setup({
        segmentations: { copy: { segmentationId: 'copy' } },
        copies: { copy: { id: 'copy', kind: 'segmentation' } },
      });
      (createReportAsync as jest.Mock).mockResolvedValue(['stored']);

      await actions.saveSegmentationCommand({ segmentationId: 'copy' });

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

  it('editCopy tells the user why no copy was made', async () => {
    const { actions, uiNotificationService } = setup();

    const result = await actions.editCopyCommand({ segmentationId: 'missing' });

    expect(result.status).toBe('rejected');
    expect(uiNotificationService.show).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'warning' })
    );
  });

  it('rejects a copy when the mode disables segmentation editing', async () => {
    const { actions, segmentationService, customizationService } = setup({
      segmentations: { s1: { segmentationId: 's1' } },
    });
    const createWorkingCopy = jest.fn();
    Object.assign(segmentationService, { createWorkingCopy });
    Object.assign(customizationService, {
      getCustomization: (key: string) => key === 'panelSegmentation.disableEditing',
    });
    await expect(actions.editCopyCommand({ segmentationId: 's1' })).resolves.toEqual({
      status: 'rejected',
      reason: 'Segmentation editing is disabled in this mode',
    });
    expect(createWorkingCopy).not.toHaveBeenCalled();
  });

  it('loadFindings keeps stored findings where the mode turns editing off, and says when it cannot', async () => {
    const {
      actions,
      segmentationService,
      customizationService,
      uiNotificationService,
      viewportGridService,
    } = setup({ segmentations: { s1: { segmentationId: 's1' } } });
    const createWorkingCopy = jest.fn();
    const keepReview = jest.fn().mockReturnValueOnce(true).mockReturnValueOnce(false);
    Object.assign(segmentationService, { createWorkingCopy });
    Object.assign(customizationService, {
      getCustomization: (key: string) => key === 'panelSegmentation.disableEditing',
    });
    Object.assign(viewportGridService, { getReview: () => 's1', keepReview });
    await expect(actions.loadFindingsCommand({})).resolves.toEqual({
      status: 'loaded',
      editable: false,
    });
    expect(keepReview).toHaveBeenCalledWith('a', 's1');
    expect(uiNotificationService.show).not.toHaveBeenCalled();

    await expect(
      actions.loadFindingsCommand({ viewportId: 'b', segmentationId: 's1' })
    ).resolves.toMatchObject({ status: 'rejected' });
    expect(uiNotificationService.show).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'warning' })
    );
    expect(createWorkingCopy).not.toHaveBeenCalled();
  });

  it('loadFindings edits a report through its command, and reports a failure instead of throwing', async () => {
    const {
      actions,
      commandsManager,
      uiNotificationService,
      viewportGridService,
      displaySetService,
    } = setup();
    Object.assign(viewportGridService, { getReview: () => 'sr' });
    Object.assign(displaySetService, {
      getDisplaySetByUID: () => ({ Modality: 'SR', canEdit: () => true }),
    });
    commandsManager.runCommand.mockImplementationOnce(async () => ({ workingCopyId: 'copy' }));
    await expect(actions.loadFindingsCommand({ viewportId: 'a' })).resolves.toEqual({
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
    await expect(actions.loadFindingsCommand({ viewportId: 'a' })).resolves.toEqual({
      status: 'rejected',
      reason: 'The report contains no editable findings.',
    });
    expect(uiNotificationService.show).toHaveBeenCalledTimes(1);
  });

  it('editCopy reports a copy that Cornerstone refuses instead of throwing', async () => {
    const { actions, segmentationService, uiNotificationService } = setup({
      segmentations: { s1: { segmentationId: 's1' } },
    });
    Object.assign(segmentationService, {
      createWorkingCopy: jest.fn(async () => {
        throw new Error('Segmentation copy was refused');
      }),
    });

    await expect(actions.editCopyCommand({ segmentationId: 's1' })).resolves.toEqual({
      status: 'rejected',
      reason: 'Segmentation copy was refused',
    });
    expect(uiNotificationService.show).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'Segmentation copy was refused' })
    );
  });
});
