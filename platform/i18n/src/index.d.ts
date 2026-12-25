import type { i18n, InitOptions, Resource, TFunction } from 'i18next';

type Language = { label: string; value: string };

/** Extensions added to the shared i18next instance in index.js. */
interface OhifI18n extends i18n {
  initializing: Promise<void>;
  initI18n(
    detection?: InitOptions['detection'],
    useLocize?: boolean,
    apiKeyAvailable?: boolean
  ): Promise<void>;
  /** Available after initialization. */
  T?: TFunction;
  addLocales(locales: Resource): void;
  availableLanguages: Language[];
  defaultLanguage: Language;
  currentLanguage(): { label: string | undefined; value: string };
}

declare const instance: OhifI18n;
export default instance;
