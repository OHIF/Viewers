import type { CommandsManager } from '@ohif/core';
import type { Types } from '@cornerstonejs/core';

export type ColorMapPreset = Types.ColormapRegistration & {
  description: string;
  NanColor?: number[];
};

export type ColormapProps = {
  viewportId: string;
  commandsManager: CommandsManager;
  servicesManager: AppTypes.ServicesManager;
  colormaps: Array<ColorMapPreset>;
  displaySets: Array<any>;
};
