import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  GPU_MEMORY_FAILURE_FIXTURE_IDS,
  INTERACTIVE_FIDELITY_TARGET_FPS_MAX,
  INTERACTIVE_FIDELITY_TARGET_FPS_MIN,
  USER_SELECTABLE_GPU_SETTINGS_PRESETS,
  canRunGpuMemoryCalibration,
  clampTargetFps,
  formatGpuBytes,
  runGpuMemoryCalibration,
  simulateGpuMemoryFailure,
  simulateOtherTabWebGLBlock,
  simulatePendingCrashFailure,
  type GpuMemoryFailureFixtureId,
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
  return [
    { value: GPU_PRESET_DEFAULT_VALUE, labelKey: 'GpuPresetDefault' },
    ...USER_SELECTABLE_GPU_SETTINGS_PRESETS.map(value => ({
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
  hide: () => void;
};

/**
 * Preferences → GPU tab: named preset, FPSD UI (#2922 pending), memory panel, simulate.
 */
function UserPreferencesGpuPanel({
  gpuSettingsPreset,
  onGpuSettingsPresetChange,
  interactiveFidelity,
  onInteractiveFidelityChange,
  hide,
}: Props) {
  const { t } = useTranslation('UserPreferencesModal');
  const [simulateFixture, setSimulateFixture] =
    useState<GpuMemoryFailureFixtureId>('contextLost');
  const [message, setMessage] = useState('');
  const [controlsKey, setControlsKey] = useState(0);
  const [targetFpsDraft, setTargetFpsDraft] = useState(() =>
    String(interactiveFidelity.targetFps)
  );
  const gpuPresetOptions = getGpuPresetOptions();

  useEffect(() => {
    setMessage('');
  }, [gpuSettingsPreset]);

  useEffect(() => {
    setTargetFpsDraft(String(interactiveFidelity.targetFps));
  }, [interactiveFidelity.targetFps]);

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
        <div className="flex items-center space-x-14">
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
        </div>
      </div>

      <Separator />

      <GpuMemoryLimitControls
        key={controlsKey}
        heading={
          <UserPreferencesModal.SubHeading>
            {t('GpuMemoryLimit', { defaultValue: 'Memory limit' })}
          </UserPreferencesModal.SubHeading>
        }
        onApplied={() =>
          setMessage(
            t('LimitApplied', {
              defaultValue: 'Limit applied (mock). Save still reloads if the named preset changed.',
            })
          )
        }
        onReset={() => {
          setControlsKey(k => k + 1);
          setMessage(
            t('LimitReset', { defaultValue: 'GPU memory mock state reset to default.' })
          );
        }}
      />

      <Separator />

      <div className="flex flex-col gap-3">
        <div className="flex items-center space-x-14">
          <UserPreferencesModal.SubHeading>
            {t('Interactive3DQuality', { defaultValue: 'Interactive 3D quality' })}
          </UserPreferencesModal.SubHeading>
          <label className="text-foreground flex items-center gap-2 text-sm">
            <Checkbox
              checked={interactiveFidelity.targetFpsEnabled}
              onCheckedChange={value =>
                updateFidelity({
                  targetFpsEnabled: value === true,
                  // Keep interactive LOD on so off = fixed-factor path when CS3D #2922 lands.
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

      <Separator />

      <div className="border-border rounded border border-dashed p-3">
        <p className="text-foreground mb-1 text-sm font-medium">
          {t('GpuSimulateHeading', { defaultValue: 'Simulate (mock / review)' })}
        </p>
        <p className="text-muted-foreground mb-2 text-xs">
          {t('GpuMockHelp', {
            defaultValue:
              'Simulate controls exercise the failure dialog before Cornerstone3D #3167. They do not stress the real GPU.',
          })}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <Select
            value={simulateFixture}
            onValueChange={value => setSimulateFixture(value as GpuMemoryFailureFixtureId)}
          >
            <SelectTrigger
              className="w-44"
              aria-label={t('SimulateFailure', { defaultValue: 'Simulate GPU failure' })}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {GPU_MEMORY_FAILURE_FIXTURE_IDS.map(id => (
                <SelectItem
                  key={id}
                  value={id}
                >
                  {t(`GpuFixture.${id}`, { defaultValue: id })}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button
            size="sm"
            variant="secondary"
            onClick={() => {
              hide();
              simulateGpuMemoryFailure(simulateFixture);
            }}
          >
            {t('SimulateFailure', { defaultValue: 'Simulate GPU failure' })}
          </Button>
          <Button
            size="sm"
            variant="secondary"
            onClick={() => {
              simulateOtherTabWebGLBlock();
              setControlsKey(k => k + 1);
              setMessage(
                t('OtherTabSimulated', {
                  defaultValue: 'Other-tab WebGL block started (mock).',
                })
              );
            }}
          >
            {t('SimulateOtherTab', { defaultValue: 'Simulate other-tab WebGL block' })}
          </Button>
          <Button
            size="sm"
            variant="secondary"
            disabled={!canRunGpuMemoryCalibration()}
            onClick={() => {
              const ok = window.confirm(
                t('CalibrationConfirm', {
                  defaultValue:
                    'The calibration allocates GPU memory until the GPU fails. The browser then blocks WebGL for this site for about two minutes, in every tab. Run it?',
                })
              );
              if (!ok) {
                return;
              }
              runGpuMemoryCalibration()
                .then(result => {
                  setControlsKey(k => k + 1);
                  setMessage(
                    t('CalibrationResult', {
                      size: formatGpuBytes(result.largestSuccessBytes),
                      defaultValue: `Calibration: ${formatGpuBytes(result.largestSuccessBytes)} worked`,
                    })
                  );
                })
                .catch(error => {
                  setMessage(error?.message ?? String(error));
                });
            }}
          >
            {t('RunCalibration', { defaultValue: 'Run calibration' })}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              simulatePendingCrashFailure();
              setMessage(
                t('PendingCrashReady', {
                  defaultValue: 'Pending crash stored. Reload the page to open the dialog.',
                })
              );
            }}
          >
            {t('SimulatePendingCrash', { defaultValue: 'Queue crash for next load' })}
          </Button>
        </div>
      </div>

      {message ? <p className="text-muted-foreground text-xs">{message}</p> : null}
    </div>
  );
}

export default UserPreferencesGpuPanel;
export { GPU_PRESET_DEFAULT_VALUE };
