jest.mock('@cornerstonejs/ai', () => ({ ONNXSegmentationController: class {} }));
jest.mock('@cornerstonejs/labelmap-interpolation', () => ({}));
jest.mock('./initCornerstoneTools', () => ({
  toolNames: { PlanarFreehandROI: 'PlanarFreehandROI' },
}));
jest.mock('@ohif/extension-default', () => ({
  callInputDialogAutoComplete: jest.fn(),
  createReportAsync: jest.fn(),
  colorPickerDialog: jest.fn(),
  callInputDialog: jest.fn(),
}));

import commandsModule from './commandsModule';

import { annotation, display, segmentation, Enums } from '@cornerstonejs/tools';
import { callInputDialog, callInputDialogAutoComplete } from '@ohif/extension-default';

const uid = 'styling';
const target = { annotationUID: uid };
const measurement = { uid, toolName: 'PlanarFreehandROI' };

function load() {
  const record = {
    ...target,
    metadata: { toolName: measurement.toolName, FrameOfReferenceUID: 'frame' },
    data: { isOpenUShapeContour: true, handles: { points: [] } },
  };
  annotation.state.addAnnotation(record as never);
  return record;
}

function setup(useChoices = false) {
  const record = load();
  const show = jest.fn();
  const update = jest.fn();
  const removeMany = jest.fn();
  const measurementService = {
    removeMany,
    update,
    getMeasurement: () => measurement,
    canChange: () => display.check('edit', target).allowed,
  };
  const customizationService = { getCustomization: () => (useChoices ? {} : null) };
  const segmentationService = {
    getSegmentation: segmentation.state.getSegmentation,
    setSegmentLabel: jest.fn(),
    addOrUpdateSegmentation: jest.fn(),
    getSegmentColor: () => [1, 2, 3, 255],
    setSegmentColor: jest.fn(),
    addSegment: jest.fn(),
    getActiveSegmentation: () => mask,
    getViewportDisplay: jest.fn(),
  };
  const viewportGridService = {
    getActiveViewportId: () => 'pane',
    getState: () => ({ activeViewportId: 'pane' }),
  };
  const { actions } = commandsModule({
    servicesManager: {
      services: {
        uiDialogService: { show },
        measurementService,
        customizationService,
        segmentationService,
        viewportGridService,
      },
    },
    commandsManager: {},
    extensionManager: {},
  } as never) as unknown as { actions: Record<string, (args: unknown) => unknown> };
  return {
    actions,
    segmentationService,
    removeMany,
    open: () => actions.changeMeasurementColor({ uid }),
    update,
    show,
    record,
  };
}

afterEach(() => {
  jest.clearAllMocks();
  annotation.state.removeAllAnnotations();
  segmentation.removeAllSegmentations();
});

it('deletes only the active pane’s editable measurements together, ignoring a held key', () => {
  const { actions, segmentationService, removeMany } = setup();
  const pane = {
    id: 'pane',
    renderingEngineId: 'engine',
    getViewReference: () => ({ FrameOfReferenceUID: 'frame' }),
  };
  const view = display.forViewport(pane as never);
  view.update({ collections: { default: 'edit', other: 'view' } });
  segmentationService.getViewportDisplay.mockReturnValue(view);
  const ids = [uid, 'signed', 'peer', 'second'];
  for (const id of ids.slice(1)) {
    annotation.state.addAnnotation({
      annotationUID: id,
      collectionId: id === 'peer' ? 'other' : 'default',
      metadata: { toolName: 'Length', FrameOfReferenceUID: 'frame' },
      data: {},
    } as never);
  }
  display.setReadOnly({ annotationUID: 'signed' }, true);
  for (const id of ids) annotation.selection.setAnnotationSelected(id, true, true);
  actions.deleteActiveAnnotation({ evt: { repeat: true } });
  expect(removeMany).not.toHaveBeenCalled();
  actions.deleteActiveAnnotation({ evt: { repeat: false } });
  expect(removeMany).toHaveBeenCalledTimes(1);
  expect(removeMany).toHaveBeenCalledWith([uid, 'second']);
});

it('does not cancel a second interaction on a repeated Escape', () => {
  const { actions, segmentationService } = setup();
  const cancel = jest.fn().mockReturnValue(true);
  segmentationService.getViewportDisplay.mockReturnValue({ cancel });
  expect(actions.cancelActiveOperation({ evt: { repeat: true } })).toBe(false);
  expect(cancel).not.toHaveBeenCalled();
  expect(actions.cancelActiveOperation({})).toBe(true);
  expect(cancel).toHaveBeenCalledTimes(1);
});

const mask = { segmentationId: 'mask' };
const segment = { ...mask, segmentIndex: 1 };
function addMask() {
  segmentation.addSegmentations([
    {
      ...mask,
      label: 'Organ',
      segments: { 1: { label: 'Liver' } },
      source: { FrameOfReferenceUID: 'frame' },
      representation: { type: Enums.SegmentationRepresentations.Labelmap, data: { imageIds: [] } },
    },
  ]);
}

describe('measurement appearance', () => {
  it('edits a color without changing the U shape, stroke pattern or other styles', () => {
    const { record, show, update, open } = setup();
    display.setStyle(target, { color: [10, 20, 30, 51], lineDash: '1,2' });
    open();
    const { onSave, value } = show.mock.calls[0][0].contentProps;
    expect(value).toEqual({ r: 10, g: 20, b: 30, a: 0.2 });
    onSave({ r: 120, g: 69, b: 20 });
    expect(display.getStyle(target)).toMatchObject({
      color: 'rgba(120, 69, 20, 1)',
      textBoxColor: 'rgba(120, 69, 20, 1)',
      lineDash: '1,2',
    });
    expect(record.data.isOpenUShapeContour).toBe(true);
    expect(update).toHaveBeenCalledTimes(1);
  });

  it('checks permission before opening and again when saving', () => {
    const { show, update, open } = setup();
    display.setReadOnly(target, true);
    open();
    expect(show).not.toHaveBeenCalled();
    display.setReadOnly(target, false);
    open();
    display.setReadOnly(target, true);
    show.mock.calls[0][0].contentProps.onSave({ r: 64, g: 64, b: 128 });
    expect(update).not.toHaveBeenCalled();
    expect(display.getStyle(target).color).toBeUndefined();
  });

  it('discards an open dialog after a report replaces a measurement with the same UID', () => {
    const { show, update, open } = setup();
    open();
    annotation.state.removeAnnotation(uid);
    load();
    show.mock.calls[0][0].contentProps.onSave({ r: 127, g: 0, b: 0 });
    expect(update).not.toHaveBeenCalled();
    expect(display.getStyle(target).color).toBeUndefined();
  });
});
describe('editing from a panel', () => {
  it.each([false, true])(
    'rechecks the measurement after the label dialog (choices %s)',
    async useChoices => {
      const { actions, update } = setup(useChoices);
      const dialog = jest.mocked(useChoices ? callInputDialogAutoComplete : callInputDialog);
      display.setLocked(target, true);
      await actions.renameMeasurement({ uid });
      expect(dialog).not.toHaveBeenCalled();
      display.setLocked(target, false);
      dialog.mockResolvedValueOnce('Initial');
      await actions.renameMeasurement({ uid });
      expect(update).toHaveBeenCalledWith(uid, { ...measurement, label: 'Initial' }, true);
      dialog.mockResolvedValueOnce('Late');
      const pending = actions.renameMeasurement({ uid });
      annotation.state.removeAnnotation(uid);
      load();
      await pending;
      expect(update).toHaveBeenCalledTimes(1);
    }
  );

  it('never sends a label or color from a dialog on a previous load of the same mask', async () => {
    const { actions, segmentationService, show } = setup();
    addMask();
    jest.mocked(callInputDialog).mockResolvedValueOnce('New').mockResolvedValueOnce('Changed');
    const parent = actions.editSegmentationLabel(mask);
    const child = actions.editSegmentLabel(segment);
    actions.editSegmentColor(segment);
    expect(callInputDialog).toHaveBeenCalledTimes(2);
    segmentation.removeSegmentation(mask.segmentationId);
    addMask();
    show.mock.calls[0][0].contentProps.onSave({ r: 10, g: 20, b: 30, a: 1 });
    await Promise.all([parent, child]);
    expect(segmentationService.setSegmentColor).not.toHaveBeenCalled();
    expect(segmentationService.setSegmentLabel).not.toHaveBeenCalled();
    expect(segmentationService.addOrUpdateSegmentation).not.toHaveBeenCalled();
  });

  it('allows an empty label, ignores cancel and respects a sign-off during editing', async () => {
    const { actions, segmentationService, show } = setup();
    addMask();
    jest
      .mocked(callInputDialog)
      .mockResolvedValueOnce('')
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce('Late');
    await actions.editSegmentLabel(segment);
    expect(segmentationService.setSegmentLabel).toHaveBeenCalledWith('mask', 1, '');
    await actions.editSegmentationLabel(mask);
    expect(segmentationService.addOrUpdateSegmentation).not.toHaveBeenCalled();
    const pending = actions.editSegmentLabel(segment);
    display.setReadOnly(mask, true);
    await pending;
    await actions.editSegmentLabel(segment);
    actions.editSegmentColor(segment);
    expect(callInputDialog).toHaveBeenCalledTimes(3);
    expect(show).not.toHaveBeenCalled();
    expect(segmentationService.setSegmentLabel).toHaveBeenCalledTimes(1);
  });

  it('checks the active pane before creating a segment with the keyboard', () => {
    const { actions, segmentationService } = setup();
    const check = jest
      .fn()
      .mockReturnValueOnce({ allowed: false })
      .mockReturnValueOnce({ allowed: true });
    segmentationService.getViewportDisplay.mockReturnValue({ check });
    actions.addNewSegment({});
    expect(segmentationService.addSegment).not.toHaveBeenCalled();
    actions.addNewSegment({});
    expect(check).toHaveBeenCalledWith('edit', mask);
    expect(segmentationService.addSegment).toHaveBeenCalledWith('mask');
  });
});
