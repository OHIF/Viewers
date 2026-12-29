import type { Types } from '@ohif/core';
import measurements from './commands/measurements';
import tools from './commands/tools';
import segmentation from './commands/segmentation';
import viewports from './commands/viewports';
import volumeRendering from './commands/volumeRendering';
import segmentationTools from './commands/segmentationTools';

export default function commandsModule(
  params: Types.Extensions.ExtensionParams
): Types.Extensions.CommandsModule {
  const modules = [
    measurements,
    tools,
    segmentation,
    viewports,
    volumeRendering,
    segmentationTools,
  ];
  const actions = {};
  const definitions = {};
  for (const createCommands of modules) {
    const group = createCommands(params);
    Object.assign(actions, group.actions);
    Object.assign(definitions, group.definitions);
  }
  return { actions, definitions, defaultContext: 'CORNERSTONE' };
}
