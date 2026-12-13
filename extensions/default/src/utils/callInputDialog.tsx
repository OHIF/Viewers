import React from 'react';
import { InputDialog, LabellingFlow } from '@ohif/ui-next';

interface InputDialogDefaultProps {
  hide: () => void;
  onSave: (value: string) => void;
  placeholder: string;
  defaultValue: string;
  submitOnEnter: boolean;
}

function InputDialogDefault({
  hide,
  onSave,
  placeholder = 'Enter value',
  defaultValue = '',
  submitOnEnter,
}: InputDialogDefaultProps) {
  return (
    <InputDialog
      submitOnEnter={submitOnEnter}
      defaultValue={defaultValue}
    >
      <InputDialog.Field>
        <InputDialog.Input placeholder={placeholder} />
      </InputDialog.Field>
      <InputDialog.Actions>
        <InputDialog.ActionsSecondary onClick={hide}>Cancel</InputDialog.ActionsSecondary>
        <InputDialog.ActionsPrimary onClick={onSave}>Save</InputDialog.ActionsPrimary>
      </InputDialog.Actions>
    </InputDialog>
  );
}

type DialogOptions = Parameters<AppTypes.UIDialogService['show']>[0];
type Prompt = {
  uiDialogService: Pick<AppTypes.UIDialogService, 'show' | 'hide'>;
  signal?: AbortSignal;
};

/** Cancel, Escape and a discarded drawing settle the same promise. Only a
 * Save may return a string, including an intentionally empty label. */
function showPrompt(
  { uiDialogService, signal }: Prompt,
  id: string,
  options: (save: (value: string) => void) => Omit<DialogOptions, 'id'>
) {
  return new Promise<string | undefined>(resolve => {
    if (signal?.aborted) {
      resolve(undefined);
      return;
    }
    let open = true;
    const close = (value?: string) => {
      if (!open) return;
      open = false;
      signal?.removeEventListener('abort', cancel);
      uiDialogService.hide(id);
      resolve(value);
    };
    const cancel = () => close();
    signal?.addEventListener('abort', cancel, { once: true });
    uiDialogService.show({ id, ...options(close), shouldCloseOnEsc: true, onClose: cancel });
  });
}

export function callInputDialog({
  defaultValue = '',
  title = 'Annotation',
  placeholder = '',
  submitOnEnter = true,
  ...prompt
}: Prompt & {
  defaultValue?: string;
  title?: string;
  placeholder?: string;
  submitOnEnter?: boolean;
}) {
  return showPrompt(prompt, 'dialog-enter-annotation', onSave => ({
    content: InputDialogDefault,
    title,
    contentProps: { onSave, placeholder, defaultValue, submitOnEnter },
  }));
}

export function callInputDialogAutoComplete({
  measurement,
  labelConfig,
  renderContent = LabellingFlow,
  ...prompt
}: Prompt & {
  measurement?: object;
  labelConfig?: AppTypes.Customizations['measurementLabels'];
  renderContent?: AppTypes.Customizations['ui.labellingComponent'];
}) {
  return showPrompt(prompt, 'select-annotation', labellingDoneCallback => ({
    title: 'Annotation',
    content: renderContent,
    contentProps: {
      labellingDoneCallback,
      measurementData: measurement,
      componentClassName: {},
      labelData: labelConfig?.items ?? [],
      exclusive: labelConfig?.exclusive ?? false,
    },
  }));
}

export default callInputDialog;
