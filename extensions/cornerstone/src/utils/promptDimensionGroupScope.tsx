import React from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Card, CardDescription, CardFooter, CardHeader, CardTitle } from '@ohif/ui-next';
import i18n from '@ohif/i18n';

/**
 * Where a labelmap of a 4D series applies: `each` keeps its own labels for
 * every dimension group, `all` is one labelmap shown on every dimension group.
 */
export type DimensionGroupScope = 'all' | 'each';

function DimensionGroupScopeDialog({ hide, onChoose }) {
  const { t } = useTranslation('Tools');
  const choose = (scope: DimensionGroupScope) => {
    onChoose(scope);
    hide();
  };
  return (
    <div className="text-foreground text-base">
      <p className="mb-3">{t('This series has multiple dimension groups.')}</p>
      <div className="grid grid-cols-2 gap-3">
        <Card className="flex flex-col shadow-none">
          <CardHeader className="space-y-1 p-3">
            <CardTitle className="text-base font-normal leading-snug tracking-normal">
              {t('Create a segmentation for each dimension group')}
            </CardTitle>
            <CardDescription className="leading-snug">
              {t('Changes apply only to the dimension group shown.')}
            </CardDescription>
          </CardHeader>
          <CardFooter className="mt-auto p-3 pt-0">
            <Button
              variant="default"
              className="w-full"
              dataCY="dimension-group-scope-each"
              onClick={() => choose('each')}
            >
              {t('Each dimension group')}
            </Button>
          </CardFooter>
        </Card>
        <Card className="flex flex-col shadow-none">
          <CardHeader className="space-y-1 p-3">
            <CardTitle className="text-base font-normal leading-snug tracking-normal">
              {t('Create one segmentation, shown on every dimension group')}
            </CardTitle>
            <CardDescription className="leading-snug">
              {t('Changes apply to every dimension group.')}
            </CardDescription>
          </CardHeader>
          <CardFooter className="mt-auto p-3 pt-0">
            <Button
              variant="default"
              className="w-full"
              dataCY="dimension-group-scope-all"
              onClick={() => choose('all')}
            >
              {t('All dimension groups')}
            </Button>
          </CardFooter>
        </Card>
      </div>
    </div>
  );
}

/**
 * Asks whether a new labelmap of a 4D series applies to each dimension group
 * or to all of them. Resolves to undefined when the user closes the dialog.
 */
export function promptDimensionGroupScope(
  uiDialogService: AppTypes.UIDialogService
): Promise<DimensionGroupScope | undefined> {
  return new Promise(resolve => {
    uiDialogService.show({
      id: 'dimension-group-scope',
      title: i18n.t('Tools:Segmentation dimension groups'),
      content: DimensionGroupScopeDialog,
      shouldCloseOnEsc: true,
      contentProps: { onChoose: resolve },
      onClose: id => {
        uiDialogService.hide(id);
        resolve(undefined);
      },
    });
  });
}
