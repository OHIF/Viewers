import React from 'react';
import { useTranslation } from 'react-i18next';
import { useSystem } from '@ohif/core';
import { AllInOneMenu, Numeric, Switch } from '@ohif/ui-next';
import { useViewportRendering } from '../../hooks/useViewportRendering';
import { opacityRange, volumePreset } from '../../utils/volumeAppearance';

type SliderProps = {
  label: string;
  min: number;
  max: number;
  step: number;
  value: number;
  onChange: (value: number) => void;
};

function Slider({ label, min, max, step, value, onChange }: SliderProps) {
  return (
    <div className="my-1 mt-2 w-full pl-2 pr-1">
      <Numeric.Container
        mode="singleRange"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={value => typeof value === 'number' && onChange(value)}
      >
        <div className="flex flex-row items-center">
          <Numeric.Label className="w-16">{label}</Numeric.Label>
          <Numeric.SingleRange sliderClassName="mx-2 flex-grow" />
        </div>
      </Numeric.Container>
    </div>
  );
}

export function VolumeRenderingOptions({ viewportId }: { viewportId: string }) {
  const { commandsManager } = useSystem();
  const { t } = useTranslation('WindowLevelActionMenu');
  const { volumeAppearance, volumeRenderingPresets, volumeRenderingQualityRange } =
    useViewportRendering(viewportId);
  const preset = volumePreset(volumeAppearance?.preset, volumeRenderingPresets);
  const multiplier = volumeAppearance?.sampleDistanceMultiplier ?? 1;
  const quality = multiplier >= 2 ? 1 : Math.sqrt(4 / multiplier);
  const shade = preset?.shade === '1';
  const initial = preset && (volumePreset(preset.name, volumeRenderingPresets) ?? preset);
  const range = initial && opacityRange(initial);
  const width = range ? range.upper - range.lower : 0;
  const shift = preset && range ? opacityRange(preset).lower - range.lower : 0;
  const setLight = options =>
    commandsManager.runCommand('setVolumeLighting', { viewportId, options });

  return (
    <AllInOneMenu.ItemPanel>
      <Slider
        label={t('Quality')}
        {...volumeRenderingQualityRange}
        value={quality}
        onChange={volumeQuality =>
          commandsManager.runCommand('setVolumeRenderingQuality', { viewportId, volumeQuality })
        }
      />
      {width > 0 && (
        <Slider
          label={t('Shift')}
          min={-width}
          max={width}
          step={10 ** Math.floor(Math.log10(width / 500))}
          value={shift}
          onChange={value =>
            commandsManager.runCommand('shiftVolumeOpacityPoints', {
              viewportId,
              shift: value - shift,
            })
          }
        />
      )}
      {preset && (
        <>
          <div className="text-muted-foreground mt-2 px-2 text-sm">{t('Lighting')}</div>
          <div className="bg-background my-1 h-px w-full" />
          <div className="hover:bg-accent flex h-8 items-center px-2 text-base hover:rounded">
            <span className="flex-grow">{t('Shade')}</span>
            <Switch
              className="ml-2 flex-shrink-0"
              checked={shade}
              onCheckedChange={value => setLight({ shade: value })}
            />
          </div>
          <div className={shade ? '' : 'ohif-disabled !opacity-40'}>
            {(['ambient', 'diffuse', 'specular'] as const).map(key => (
              <Slider
                key={key}
                label={t(key[0].toUpperCase() + key.slice(1))}
                min={0}
                max={1}
                step={0.1}
                value={Number(preset[key])}
                onChange={value => setLight({ [key]: value })}
              />
            ))}
          </div>
        </>
      )}
    </AllInOneMenu.ItemPanel>
  );
}
