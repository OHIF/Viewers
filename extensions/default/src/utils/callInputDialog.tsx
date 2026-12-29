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
        <InputDialog.ActionsPrimary
          onClick={value => {
            onSave(value);
            hide();
          }}
        >
          Save
        </InputDialog.ActionsPrimary>
      </InputDialog.Actions>
    </InputDialog>
  );
}

type InputOptions = {
  uiDialogService: AppTypes.UIDialogService;
  signal?: AbortSignal;
};

let nextInputId = 0;

/** Closing a dialog and cancelling the drawing both settle the caller's promise. */
function askForLabel(
  { uiDialogService, signal }: InputOptions,
  options: (
    save: (value: string) => void
  ) => Omit<Parameters<AppTypes.UIDialogService['show']>[0], 'id'>
): Promise<string | undefined> {
  if (signal?.aborted) {
    return Promise.resolve(undefined);
  }
  const id = `annotation-label-${++nextInputId}`;
  return new Promise((resolve, reject) => {
    let open = true;
    const close = (value?: string) => {
      if (!open) {
        return;
      }
      open = false;
      signal?.removeEventListener('abort', cancel);
      resolve(value);
      uiDialogService.hide(id);
    };
    const cancel = () => close();
    signal?.addEventListener('abort', cancel, { once: true });
    try {
      uiDialogService.show({ id, ...options(close), shouldCloseOnEsc: true, onClose: cancel });
    } catch (error) {
      signal?.removeEventListener('abort', cancel);
      reject(error);
    }
  });
}

export function callInputDialog({
  defaultValue = '',
  title = 'Annotation',
  placeholder = '',
  submitOnEnter = true,
  ...options
}: InputOptions & {
  defaultValue?: string;
  title?: string;
  placeholder?: string;
  submitOnEnter?: boolean;
}) {
  return askForLabel(options, onSave => ({
    content: InputDialogDefault,
    title,
    contentProps: { onSave, placeholder, defaultValue, submitOnEnter },
  }));
}

export function callInputDialogAutoComplete({
  measurement,
  labelConfig,
  renderContent = LabellingFlow,
  ...options
}: InputOptions & {
  measurement?: { label?: string };
  labelConfig?: { exclusive?: boolean; items?: { label: string; value: string }[] };
  renderContent?: React.ComponentType;
}) {
  return askForLabel(options, labellingDoneCallback => ({
    title: 'Annotation',
    content: renderContent,
    contentProps: {
      labellingDoneCallback,
      measurementData: measurement,
      labelData: labelConfig?.items ?? [],
      exclusive: labelConfig?.exclusive ?? false,
    },
  }));
}

export default callInputDialog;
