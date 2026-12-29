import { EVENTS } from '@cornerstonejs/core';

export default [
  {
    id: 'modalityLoadBadge',
    uiType: 'ohif.modalityLoadBadge',
    props: {
      evaluate: { name: 'evaluate.modalityLoadBadge', hideWhenDisabled: true },
    },
  },
  {
    id: 'ImageSliceSync',
    uiType: 'ohif.toolButton',
    props: {
      icon: 'link',
      commands: { commandName: 'toggleSynchronizer', commandOptions: { type: 'imageSlice' } },
      listeners: {
        [EVENTS.VIEWPORT_NEW_IMAGE_SET]: {
          commandName: 'toggleImageSliceSync',
          commandOptions: { toggledState: true },
        },
      },
      evaluate: 'evaluate.cornerstone.synchronizer',
    },
  },
];
