import type { Types } from '@cornerstonejs/core';

export type ViewportPreset = Types.ViewportPreset;

export type VolumeRenderingPresetsProps = {
  viewportId: string;
  volumeRenderingPresets: ViewportPreset[];
};

export type VolumeRenderingPresetsContentProps = {
  presets: ViewportPreset[];
  onClose: () => void;
  viewportId: string;
};

export type VolumeRenderingOptionsProps = {
  viewportId: string;
  volumeRenderingQualityRange: VolumeRenderingQualityRange;
};

export type VolumeRenderingQualityRange = {
  min: number;
  max: number;
  step: number;
};
