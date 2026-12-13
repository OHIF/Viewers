import { callInputDialog, callInputDialogAutoComplete } from './callInputDialog';
import promptLabelAnnotation from './promptLabelAnnotation';

jest.mock('@ohif/ui-next', () => ({ InputDialog: () => null, LabellingFlow: () => null }));

function service() {
  const uiDialogService = { show: jest.fn(), hide: jest.fn() };
  const dialog = () => uiDialogService.show.mock.calls[0][0];
  return { uiDialogService, dialog };
}

describe.each(['input', 'list'])('%s prompt', kind => {
  function open() {
    const { uiDialogService, dialog } = service();
    const controller = new AbortController();
    const options = { uiDialogService, signal: controller.signal };
    const response =
      kind === 'input' ? callInputDialog(options) : callInputDialogAutoComplete(options);
    const { contentProps } = dialog();
    return {
      response,
      controller,
      uiDialogService,
      dialog: dialog(),
      save: contentProps.onSave ?? contentProps.labellingDoneCallback,
    };
  }
  it('settles once on Cancel, Escape or the close button', async () => {
    const { response, uiDialogService, dialog, save } = open();
    expect(dialog.shouldCloseOnEsc).toBe(true);
    dialog.onClose(dialog.id);
    save('late reply');
    expect(await response).toBeUndefined();
    expect(uiDialogService.hide).toHaveBeenCalledTimes(1);
  });
  it('preserves a saved empty string and returns the chosen label', async () => {
    for (const label of ['', 'Liver']) {
      const { response, dialog, save } = open();
      save(label);
      dialog.onClose(dialog.id);
      expect(await response).toBe(label);
    }
  });
  it('closes when the owning drawing is canceled', async () => {
    const { response, uiDialogService, controller, save } = open();
    controller.abort();
    save('late reply');
    expect(await response).toBeUndefined();
    expect(uiDialogService.hide).toHaveBeenCalledTimes(1);
  });
});

it('retains measurement identity and source and applies the label exactly once', async () => {
  const { uiDialogService, dialog } = service();
  const row = { uid: 'a', source: { name: 'CS' }, label: 'old' };
  const measurementService = {
    getMeasurement: () => row,
    canChange: () => true,
    update: jest.fn(),
  };
  const services = {
    uiDialogService,
    measurementService,
    customizationService: { getCustomization: () => undefined },
    toolGroupService: { getToolGroupForViewport: () => ({ getToolConfiguration: () => ({}) }) },
  };
  const result = promptLabelAnnotation({ servicesManager: { services } }, null, {
    measurementId: 'a',
    viewportId: 'left',
  });
  dialog().contentProps.labellingDoneCallback('Liver');
  await result;
  expect(measurementService.update).toHaveBeenCalledTimes(1);
  expect(measurementService.update).toHaveBeenCalledWith('a', { ...row, label: 'Liver' }, true);
});
