import React, { useState, useEffect } from 'react';
import { useSystem, hotkeys as hotkeysModule } from '@ohif/core';
import {
  FooterAction,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  UserPreferencesModal,
} from '@ohif/ui-next';
import { useTranslation } from 'react-i18next';
import i18n from '@ohif/i18n';
import {
  DEFAULT_INTERACTIVE_FIDELITY,
  GPU_SETTINGS_PRESET_CUSTOMIZATION_ID,
  applyInteractiveFidelityPreference,
  applySuggestedGpuMemoryLimit,
  getGpuMemoryStatus,
  isUserSelectableGpuSettingsPreset,
  nearestGpuMemoryLimitStep,
  resetGpuMemoryLimit,
  readInteractiveFidelityPreference,
  writeInteractiveFidelityPreference,
  writeUserGpuSettingsPreset,
  type InteractiveFidelityPreference,
} from '@ohif/extension-cornerstone';
import UserPreferencesGpuPanel, {
  GPU_PRESET_DEFAULT_VALUE,
} from './UserPreferencesGpuPanel';

const DEFAULT_GPU_MEMORY_LIMIT_BYTES = 2 * 1024 ** 3;

const { availableLanguages, defaultLanguage, currentLanguage: currentLanguageFn } = i18n;

interface HotkeyDefinition {
  keys: string;
  label: string;
}

interface HotkeyDefinitions {
  [key: string]: HotkeyDefinition;
}

const MODIFIER_OPTIONS = [
  { value: '16', label: 'Shift' },
  { value: '17', label: 'Ctrl' },
  { value: '18', label: 'Alt' },
  { value: '91', label: 'Meta' },
];

const DEFAULT_TOOL_BINDINGS_STORAGE_KEY = 'user-preferred-tool-bindings';

function getToolModifier(
  toolGroupService: any,
  toolGroupId: string,
  toolName: string,
  mouseButton: number
): string | null {
  if (!toolGroupService) {
    return null;
  }
  const bindings = toolGroupService.getToolBindings(toolGroupId, toolName);
  if (!bindings?.length) {
    return null;
  }
  const modifierBinding = bindings.find(
    binding =>
      binding.mouseButton === mouseButton &&
      binding.modifierKey != null &&
      binding.numTouchPoints == null
  );

  return modifierBinding?.modifierKey != null ? String(modifierBinding.modifierKey) : null;
}

function getModifierFromBindings(
  bindings: Array<Record<string, unknown>> | undefined,
  mouseButton: number
): string | null {
  if (!bindings?.length) {
    return null;
  }

  const modifierBinding = bindings.find(
    binding =>
      binding.mouseButton === mouseButton &&
      binding.modifierKey != null &&
      binding.numTouchPoints == null
  );

  return modifierBinding?.modifierKey != null ? String(modifierBinding.modifierKey) : null;
}

/**
 * Resolves a localized language name, or null when Intl cannot produce one that
 * differs from the raw locale code.
 *
 * Module scope on purpose: the conditional inside this try/catch is a React
 * Compiler limitation ("value blocks within a try/catch") that bails the whole
 * component when inlined. Plain functions are never compiled.
 */
function resolveLocalizedLanguageName(
  displayNames: Intl.DisplayNames,
  languageValue: string
): string | null {
  try {
    // Fake QA locales (e.g. test-LNG) are not BCP-47 tags; treat as a miss.
    Intl.getCanonicalLocales(languageValue);
    const localized = displayNames.of(languageValue);
    if (localized && localized.toLowerCase() !== languageValue.toLowerCase()) {
      return localized.charAt(0).toUpperCase() + localized.slice(1);
    }
  } catch {
    // Invalid locale or DisplayNames miss — caller uses the static label.
  }

  return null;
}

function resolveGpuPresetSelectValue(customizationService: {
  getValue: (id: string) => unknown;
}): string {
  const current = customizationService?.getValue?.(GPU_SETTINGS_PRESET_CUSTOMIZATION_ID) ?? null;
  // CS3D `auto` (and unset) map to the Preferences Automatic option.
  if (current === 'auto' || current == null || current === '') {
    return GPU_PRESET_DEFAULT_VALUE;
  }
  if (typeof current === 'string' && current.length > 0) {
    return current;
  }
  return GPU_PRESET_DEFAULT_VALUE;
}

function UserPreferencesModalDefault({ hide }: { hide: () => void }) {
  const { hotkeysManager, servicesManager } = useSystem();
  const { t, i18n: i18nextInstance } = useTranslation('UserPreferencesModal');
  const toolGroupService = (servicesManager as any)?.services?.toolGroupService;
  const customizationService = (servicesManager as any)?.services?.customizationService;

  const { hotkeyDefinitions = {}, hotkeyDefaults = {} } = hotkeysManager;

  const fallbackHotkeyDefinitions = hotkeysManager.getValidHotkeyDefinitions(
    hotkeysModule.defaults.hotkeyBindings
  ) as HotkeyDefinitions;

  // Do not depend on fallbackHotkeyDefinitions: it is a new object every render.
  useEffect(() => {
    if (!Object.keys(hotkeyDefaults).length) {
      hotkeysManager.setDefaultHotKeys(hotkeysModule.defaults.hotkeyBindings);
    }

    if (!Object.keys(hotkeyDefinitions).length) {
      hotkeysManager.setHotkeys(
        hotkeysManager.getValidHotkeyDefinitions(hotkeysModule.defaults.hotkeyBindings)
      );
    }
  }, [hotkeysManager, hotkeyDefaults, hotkeyDefinitions]);

  const resolvedHotkeyDefaults = Object.keys(hotkeyDefaults).length
    ? (hotkeyDefaults as HotkeyDefinitions)
    : fallbackHotkeyDefinitions;

  const initialHotkeyDefinitions = Object.keys(hotkeyDefinitions).length
    ? (hotkeyDefinitions as HotkeyDefinitions)
    : resolvedHotkeyDefaults;

  const currentLanguage = currentLanguageFn();

  const defaultCrosshairBindings = toolGroupService?.getDefaultToolBindings?.(
    'mpr',
    'Crosshairs'
  );

  const [state, setState] = useState(() => ({
    hotkeyDefinitions: initialHotkeyDefinitions,
    languageValue: currentLanguage.value,
    crosshairModifier: getToolModifier(toolGroupService, 'mpr', 'Crosshairs', 1),
    gpuSettingsPreset: resolveGpuPresetSelectValue(customizationService),
    interactiveFidelity: readInteractiveFidelityPreference(),
    memoryLimitBytes: nearestGpuMemoryLimitStep(
      getGpuMemoryStatus().limitBytes ?? DEFAULT_GPU_MEMORY_LIMIT_BYTES
    ),
    memoryLimitHard: Boolean(getGpuMemoryStatus().hard),
  }));

  const onLanguageChangeHandler = (value: string) => {
    setState(state => ({ ...state, languageValue: value }));
  };

  const onHotkeyChangeHandler = (id: string, newKeys: string) => {
    setState(state => ({
      ...state,
      hotkeyDefinitions: {
        ...state.hotkeyDefinitions,
        [id]: {
          ...state.hotkeyDefinitions[id],
          keys: newKeys,
        },
      },
    }));
  };

  const onResetHandler = () => {
    resetGpuMemoryLimit();
    setState(state => ({
      ...state,
      languageValue: defaultLanguage.value,
      hotkeyDefinitions: resolvedHotkeyDefaults,
      crosshairModifier: getModifierFromBindings(defaultCrosshairBindings, 1),
      gpuSettingsPreset: GPU_PRESET_DEFAULT_VALUE,
      interactiveFidelity: { ...DEFAULT_INTERACTIVE_FIDELITY },
      memoryLimitBytes: nearestGpuMemoryLimitStep(DEFAULT_GPU_MEMORY_LIMIT_BYTES),
      memoryLimitHard: false,
    }));

    hotkeysManager.restoreDefaultBindings();
    if (toolGroupService && defaultCrosshairBindings?.length) {
      toolGroupService.setToolBindings('mpr', 'Crosshairs', defaultCrosshairBindings);
      toolGroupService.applyToolBindings('mpr', 'Crosshairs', {
        replaceExisting: true,
      });
    }
    toolGroupService?.removePersistedToolBindings('mpr', 'Crosshairs');
  };

  const displayNames = React.useMemo(() => {
    if (typeof Intl === 'undefined' || typeof Intl.DisplayNames !== 'function') {
      return null;
    }

    const locales = [state.languageValue, currentLanguage.value, i18nextInstance.language, 'en'];
    const uniqueLocales = Array.from(new Set(locales.filter(Boolean)));

    try {
      return new Intl.DisplayNames(uniqueLocales, { type: 'language', fallback: 'none' });
    } catch (error) {
      console.warn('Intl.DisplayNames not supported for locales', uniqueLocales, error);
    }

    return null;
  }, [state.languageValue, currentLanguage.value, i18nextInstance.language]);

  const getLanguageLabel = React.useCallback(
    (languageValue: string, fallbackLabel: string) => {
      const translationKey = `LanguageName.${languageValue}`;
      if (i18nextInstance.exists(translationKey, { ns: 'UserPreferencesModal' })) {
        return t(translationKey);
      }

      if (displayNames) {
        const localized = resolveLocalizedLanguageName(displayNames, languageValue);
        if (localized) {
          return localized;
        }
      }

      return fallbackLabel;
    },
    [displayNames, i18nextInstance, t]
  );

  return (
    <UserPreferencesModal
      aria-label={t('User preferences', { defaultValue: 'User preferences' })}
    >
      <Tabs
        defaultValue="general"
        className="flex min-h-0 flex-col"
      >
        <div className="mb-2 flex items-center justify-end gap-4 pr-8">
          <TabsList>
            <TabsTrigger value="general">
              {t('TabGeneral', { defaultValue: 'General' })}
            </TabsTrigger>
            <TabsTrigger value="gpu">{t('TabGpu', { defaultValue: 'GPU' })}</TabsTrigger>
          </TabsList>
        </div>

        <UserPreferencesModal.Body className="flex-none overflow-y-visible">
          <TabsContent
            value="general"
            className="mt-0"
          >
            <div className="mb-3 flex items-center space-x-14">
              <UserPreferencesModal.SubHeading>{t('Language')}</UserPreferencesModal.SubHeading>
              <Select
                defaultValue={state.languageValue}
                onValueChange={onLanguageChangeHandler}
              >
                <SelectTrigger
                  className="w-60"
                  aria-label="Language"
                >
                  <SelectValue placeholder={t('Select language')} />
                </SelectTrigger>
                <SelectContent>
                  {availableLanguages.map(lang => (
                    <SelectItem
                      key={lang.value}
                      value={lang.value}
                    >
                      {getLanguageLabel(lang.value, lang.label)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <UserPreferencesModal.SubHeading>{t('Hotkeys')}</UserPreferencesModal.SubHeading>
            <UserPreferencesModal.HotkeysGrid>
              {Object.entries(state.hotkeyDefinitions).map(([id, definition]) => (
                <UserPreferencesModal.Hotkey
                  key={id}
                  label={t(definition.label)}
                  value={definition.keys}
                  onChange={newKeys => onHotkeyChangeHandler(id, newKeys)}
                  placeholder={definition.keys}
                  hotkeys={hotkeysModule}
                />
              ))}
            </UserPreferencesModal.HotkeysGrid>

            {state.crosshairModifier != null && (
              <>
                <UserPreferencesModal.SubHeading>
                  {t('ModifierKeys', { defaultValue: 'Modifier Keys' })}
                </UserPreferencesModal.SubHeading>
                <UserPreferencesModal.HotkeysGrid>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-foreground text-base">
                      {t('CrosshairsModifier', { defaultValue: 'Crosshairs' })}
                    </span>
                    <div className="flex items-center gap-1.5">
                      <span className="text-muted-foreground text-sm">
                        {t('PlusLeftClick', { defaultValue: 'Left Click +' })}
                      </span>
                      <Select
                        value={state.crosshairModifier}
                        onValueChange={val => setState(s => ({ ...s, crosshairModifier: val }))}
                      >
                        <SelectTrigger className="w-16">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {MODIFIER_OPTIONS.map(opt => (
                            <SelectItem
                              key={opt.value}
                              value={opt.value}
                            >
                              {opt.label}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                  </div>
                </UserPreferencesModal.HotkeysGrid>
              </>
            )}
          </TabsContent>

          <TabsContent
            value="gpu"
            className="mt-0 max-h-[calc(80vh-12rem)] overflow-y-auto"
          >
            <UserPreferencesGpuPanel
              gpuSettingsPreset={state.gpuSettingsPreset}
              onGpuSettingsPresetChange={value =>
                setState(s => ({ ...s, gpuSettingsPreset: value }))
              }
              interactiveFidelity={state.interactiveFidelity}
              onInteractiveFidelityChange={(value: InteractiveFidelityPreference) =>
                setState(s => ({ ...s, interactiveFidelity: value }))
              }
              memoryLimitBytes={state.memoryLimitBytes}
              onMemoryLimitBytesChange={value =>
                setState(s => ({ ...s, memoryLimitBytes: value }))
              }
              memoryLimitHard={state.memoryLimitHard}
              onMemoryLimitHardChange={value =>
                setState(s => ({ ...s, memoryLimitHard: value }))
              }
            />
          </TabsContent>
        </UserPreferencesModal.Body>
        <FooterAction>
        <FooterAction.Left>
          <FooterAction.Auxiliary onClick={onResetHandler}>
            {t('Reset to defaults')}
          </FooterAction.Auxiliary>
        </FooterAction.Left>
        <FooterAction.Right>
          <FooterAction.Secondary
            onClick={() => {
              hotkeysModule.stopRecord();
              hotkeysModule.unpause();
              hide();
            }}
          >
            {t('Cancel')}
          </FooterAction.Secondary>
          <FooterAction.Primary
            onClick={() => {
              const languageChanged = state.languageValue !== currentLanguage.value;
              // Preferences Automatic is CS3D `auto` so the memory-limit budget applies
              // and survives reload (overrides config bootstrap named presets).
              const nextGpuPreset =
                state.gpuSettingsPreset === GPU_PRESET_DEFAULT_VALUE
                  ? 'auto'
                  : isUserSelectableGpuSettingsPreset(state.gpuSettingsPreset)
                    ? state.gpuSettingsPreset
                    : typeof state.gpuSettingsPreset === 'string' &&
                        state.gpuSettingsPreset.length > 0
                      ? state.gpuSettingsPreset
                      : 'auto';
              const currentGpuPreset =
                customizationService?.getValue?.(GPU_SETTINGS_PRESET_CUSTOMIZATION_ID) ?? null;
              const normalizedCurrentGpuPreset =
                currentGpuPreset === 'auto' || currentGpuPreset == null || currentGpuPreset === ''
                  ? 'auto'
                  : currentGpuPreset;
              const gpuPresetChanged = nextGpuPreset !== normalizedCurrentGpuPreset;
              const priorStatus = getGpuMemoryStatus();
              const priorLimitBytes = nearestGpuMemoryLimitStep(
                priorStatus.limitBytes ?? DEFAULT_GPU_MEMORY_LIMIT_BYTES
              );
              const memoryLimitChanged =
                state.memoryLimitBytes !== priorLimitBytes ||
                state.memoryLimitHard !== Boolean(priorStatus.hard);

              if (languageChanged) {
                i18n.changeLanguage(state.languageValue);
              }

              hotkeysManager.setHotkeys(state.hotkeyDefinitions);

              if (toolGroupService && state.crosshairModifier != null) {
                const bindings = [
                  { mouseButton: 1, modifierKey: Number(state.crosshairModifier) },
                ];
                toolGroupService.setToolBindings('mpr', 'Crosshairs', bindings);
                toolGroupService.applyToolBindings('mpr', 'Crosshairs', {
                  replaceExisting: true,
                });
                toolGroupService.persistToolBindings('mpr', 'Crosshairs', bindings);
              }

              let gpuPresetPersisted = true;
              if (gpuPresetChanged) {
                gpuPresetPersisted = writeUserGpuSettingsPreset(
                  isUserSelectableGpuSettingsPreset(nextGpuPreset) ? nextGpuPreset : null
                );
                if (!gpuPresetPersisted) {
                  console.warn(
                    'Failed to persist GPU settings preset preference; skipping reload.'
                  );
                } else {
                  customizationService?.setCustomizations?.(
                    { [GPU_SETTINGS_PRESET_CUSTOMIZATION_ID]: nextGpuPreset },
                    customizationService.Scope.Global
                  );
                }
              }

              if (memoryLimitChanged) {
                applySuggestedGpuMemoryLimit(
                  state.memoryLimitBytes,
                  state.memoryLimitHard
                );
              }

              writeInteractiveFidelityPreference(state.interactiveFidelity);
              applyInteractiveFidelityPreference(state.interactiveFidelity);

              if (
                languageChanged ||
                (gpuPresetChanged && gpuPresetPersisted) ||
                memoryLimitChanged
              ) {
                window.location.reload();
                return;
              }

              hotkeysModule.stopRecord();
              hotkeysModule.unpause();
              hide();
            }}
          >
            {t('Save')}
          </FooterAction.Primary>
        </FooterAction.Right>
        </FooterAction>
      </Tabs>
    </UserPreferencesModal>
  );
}

export default {
  'ohif.userPreferencesModal': UserPreferencesModalDefault,
  'ohif.userPreferences.toolBindingsStorageKey': DEFAULT_TOOL_BINDINGS_STORAGE_KEY,
};
