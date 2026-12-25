// The roots of @ohif/ui-next, @ohif/i18n and @ohif/extension-default.
import type { StudyBrowserThumbnail, StudyBrowserTab } from '@ohif/ui-next';
import { Button, DragAndDropProvider, cn, utils as uiUtils } from '@ohif/ui-next';
import i18n from '@ohif/i18n';
import defaultExtension, { useUIStateStore, utils as defaultUtils } from '@ohif/extension-default';
import type { Expect, IsNotAny } from './assert';

export function ConfirmButton({ label }: { label: string }) {
  return <Button className={cn('px-2', 'py-1')}>{label}</Button>;
}

export const translate = (key: string) => i18n.t(key);

export const languages = () => [i18n.currentLanguage(), ...i18n.availableLanguages];
export const ready: Promise<void> = i18n.initializing;
export const addTranslations = () => i18n.addLocales({ en: { MyPanel: { open: 'Open' } } });

export type Checks = [
  Expect<IsNotAny<StudyBrowserTab>>,
  Expect<IsNotAny<StudyBrowserThumbnail>>,
  Expect<IsNotAny<ReturnType<typeof i18n.currentLanguage>>>,
  Expect<IsNotAny<typeof Button>>,
  Expect<IsNotAny<ReturnType<typeof DragAndDropProvider>>>,
  Expect<IsNotAny<typeof uiUtils>>,
  Expect<IsNotAny<typeof i18n>>,
  Expect<IsNotAny<typeof i18n.t>>,
  Expect<IsNotAny<ReturnType<typeof translate>>>,
  Expect<IsNotAny<typeof defaultExtension>>,
  Expect<IsNotAny<typeof defaultUtils>>,
  Expect<IsNotAny<typeof useUIStateStore>>,
];
