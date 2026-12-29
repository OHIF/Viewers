import { EVENTS } from '@cornerstonejs/core';

export default [
  {
    id: 'openedBadge',
    uiType: 'ohif.openedBadge',
    props: {
      evaluate: { name: 'evaluate.openedBadge', hideWhenDisabled: true },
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
