import { EVENTS } from '@cornerstonejs/core';

export default [
  {
    id: 'findingsBadge',
    uiType: 'ohif.findingsBadge',
    props: {
      evaluate: { name: 'evaluate.findingsBadge', hideWhenDisabled: true },
    },
  },
  {
    id: 'ImageSliceSync',
    uiType: 'ohif.toolButton',
    props: {
      icon: 'link',
      commands: { commandName: 'toggleSynchronizer', commandOptions: { type: 'imageSlice' } },
      evaluate: 'evaluate.cornerstone.synchronizer',
    },
  },
];
