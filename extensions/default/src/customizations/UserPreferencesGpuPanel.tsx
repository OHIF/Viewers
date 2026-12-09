import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  INTERACTIVE_FIDELITY_TARGET_FPS_MAX,
  INTERACTIVE_FIDELITY_TARGET_FPS_MIN,
  USER_SELECTABLE_GPU_SETTINGS_PRESETS,
  clampTargetFps,
  getGpuMemoryStatus,
  requestCpuRendering,
  type InteractiveFidelityPreference,
  GpuMemoryLimitControls,
} from '@ohif/extension-cornerstone';
import {
  Button,
  Checkbox,
  Input,
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Separator,
  UserPreferencesModal,
} from '@ohif/ui-next';

const GPU_PRESET_DEFAULT_VALUE = 'default';

function getGpuPresetOptions() {
  // `auto` is the CS3D automatic preset; Preferences shows it as Default.
  return [
    { value: GPU_PRESET_DEFAULT_VALUE, labelKey: 'GpuPresetDefault' },
    ...USER_SELECTABLE_GPU_SETTINGS_PRESETS.filter(value => value !== 'auto').map(value => ({
      value,
      labelKey: `GpuPreset.${value}`,
    })),
  ];
}

type Props = {
  gpuSettingsPreset: string;
  onGpuSettingsPresetChange: (value: string) => void;
  interactiveFidelity: InteractiveFidelityPreference;
  onInteractiveFidelityChange: (value: InteractiveFidelityPreference) => void;
  memoryLimitBytes: number;
  onMemoryLimitBytesChange: (bytes: number) => void;
  memoryLimitHard: boolean;
  onMemoryLimitHardChange: (hard: boolean) => void;
};

/**
 * Preferences → GPU tab: named preset, memory panel, interactive fidelity UI.
 */
function UserPreferencesGpuPanel({
  gpuSettingsPreset,
  onGpuSettingsPresetChange,
  interactiveFidelity,
  onInteractiveFidelityChange,
  memoryLimitBytes,
  onMemoryLimitBytesChange,
  memoryLimitHard,
  onMemoryLimitHardChange,
}: Props) {
  const { t } = useTranslation('UserPreferencesModal');
  const [targetFpsDraft, setTargetFpsDraft] = useState(() =>
    String(interactiveFidelity.targetFps)
  );
  // Keep the draft in sync when Save/Reset updates the preference without an effect
  // (avoids react-hooks/set-state-in-effect).
  const [syncedTargetFps, setSyncedTargetFps] = useState(interactiveFidelity.targetFps);
  if (interactiveFidelity.targetFps !== syncedTargetFps) {
    setSyncedTargetFps(interactiveFidelity.targetFps);
    setTargetFpsDraft(String(interactiveFidelity.targetFps));
  }
  const [showCpu, setShowCpu] = useState(() => {
    const status = getGpuMemoryStatus();
    return status.cpuRecommended || status.noGpuSizeWorks;
  });
  const gpuPresetOptions = getGpuPresetOptions();

  useEffect(() => {
    const timer = setInterval(() => {
      const status = getGpuMemoryStatus();
      setShowCpu(status.cpuRecommended || status.noGpuSizeWorks);
    }, 1000);
    return () => clearInterval(timer);
  }, []);

  const updateFidelity = (patch: Partial<InteractiveFidelityPreference>) => {
    onInteractiveFidelityChange({
      ...interactiveFidelity,
      ...patch,
      targetFps: clampTargetFps(
        patch.targetFps !== undefined ? patch.targetFps : interactiveFidelity.targetFps
      ),
    });
  };

  const commitTargetFpsDraft = () => {
    const parsed = Number(targetFpsDraft);
    const next = clampTargetFps(parsed);
    setTargetFpsDraft(String(next));
    if (next !== interactiveFidelity.targetFps) {
      updateFidelity({ targetFps: next });
    }
  };

  const targetFpsControlsEnabled = interactiveFidelity.targetFpsEnabled;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
          <UserPreferencesModal.SubHeading>
            {t('GpuHardwareClass', { defaultValue: 'Hardware class' })}
          </UserPreferencesModal.SubHeading>
          <Select
            value={gpuSettingsPreset}
            onValueChange={onGpuSettingsPresetChange}
          >
            <SelectTrigger
              className="w-60"
              aria-label={t('GpuHardwareClass', { defaultValue: 'Hardware class' })}
            >
              <SelectValue placeholder={t('SelectGpuPreset')} />
            </SelectTrigger>
            <SelectContent>
              {gpuPresetOptions.map(option => (
                <SelectItem
                  key={option.value}
                  value={option.value}
                >
                  {t(option.labelKey)}
                </SelectItem>
              ))}
              {!gpuPresetOptions.some(option => option.value === gpuSettingsPreset) && (
                <SelectItem value={gpuSettingsPreset}>{gpuSettingsPreset}</SelectItem>
              )}
            </SelectContent>
          </Select>
          {showCpu ? (
            <Button
              size="sm"
              variant="secondary"
              onClick={() => {
                requestCpuRendering();
                setShowCpu(true);
              }}
            >
              {t('SwitchToCpu', { defaultValue: 'Switch to CPU rendering' })}
            </Button>
          ) : null}
        </div>
      </div>

      <Separator />

      <GpuMemoryLimitControls
        showActions={false}
        value={memoryLimitBytes}
        onValueChange={onMemoryLimitBytesChange}
        hard={memoryLimitHard}
        onHardChange={onMemoryLimitHardChange}
        heading={
          <UserPreferencesModal.SubHeading>
            {t('GpuMemoryLimit', { defaultValue: 'Memory limit' })}
          </UserPreferencesModal.SubHeading>
        }
      />

      <Separator />

      <div className="flex flex-col gap-3">
        <div className="flex items-start space-x-14">
          <UserPreferencesModal.SubHeading>
            {t('Interactive3DQuality', { defaultValue: 'Interactive 3D quality' })}
          </UserPreferencesModal.SubHeading>
          <div className="flex min-w-0 flex-1 flex-col gap-2">
            <label className="text-foreground flex items-center gap-2 text-sm">
              <Checkbox
                checked={interactiveFidelity.targetFpsEnabled}
                onCheckedChange={value =>
                  updateFidelity({
                    targetFpsEnabled: value === true,
                    // Keep interactive LOD on so off = fixed sample-distance factor path.
                    interactiveLod: true,
                  })
                }
              />
              <span>
                {t('UseTargetFps', {
                  defaultValue: 'Use Target FPS',
                })}
              </span>
            </label>
            <p className="text-muted-foreground text-sm">
              {t('Interactive3DQualityDescription', {
                defaultValue:
                  'While you rotate or pan, the viewer can lower detail to keep this frame rate. Full detail returns when you stop.',
              })}
            </p>
          </div>
        </div>

        <div
          className={`flex flex-col gap-2 ${!targetFpsControlsEnabled ? 'opacity-50' : ''}`}
        >
          <Label className="text-foreground">
            {t('TargetFps', { defaultValue: 'Target FPS' })}
          </Label>
          <div className="flex items-center gap-3">
            <Input
              type="number"
              className="w-24"
              min={INTERACTIVE_FIDELITY_TARGET_FPS_MIN}
              max={INTERACTIVE_FIDELITY_TARGET_FPS_MAX}
              disabled={!targetFpsControlsEnabled}
              value={targetFpsDraft}
              onChange={event => setTargetFpsDraft(event.target.value)}
              onBlur={commitTargetFpsDraft}
              onKeyDown={event => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  commitTargetFpsDraft();
                }
              }}
            />
            <input
              type="range"
              className="w-48"
              min={INTERACTIVE_FIDELITY_TARGET_FPS_MIN}
              max={INTERACTIVE_FIDELITY_TARGET_FPS_MAX}
              disabled={!targetFpsControlsEnabled}
              value={interactiveFidelity.targetFps}
              onChange={event =>
                updateFidelity({ targetFps: Number(event.target.value) })
              }
            />
          </div>
        </div>
      </div>
    </div>
  );
}

export default UserPreferencesGpuPanel;
export { GPU_PRESET_DEFAULT_VALUE };
