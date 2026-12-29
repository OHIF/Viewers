import React from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '../Button';
import { DialogDescription, DialogFooter } from './Dialog';

type Props = {
  message: string;
  onDecision: (discard: boolean) => void;
  hide?: () => void;
};

/** Keep the non-destructive action first for keyboard users. */
export function DiscardChanges({ message, onDecision, hide }: Props) {
  const { t } = useTranslation('Common');
  const choose = (discard: boolean) => {
    onDecision(discard);
    hide?.();
  };
  return (
    <>
      <DialogDescription>{message}</DialogDescription>
      <DialogFooter>
        <Button
          dataCY="keep-editing"
          variant="outline"
          onClick={() => choose(false)}
        >
          {t('Keep editing')}
        </Button>
        <Button
          dataCY="discard-changes"
          variant="destructive"
          onClick={() => choose(true)}
        >
          {t('Discard changes')}
        </Button>
      </DialogFooter>
    </>
  );
}
