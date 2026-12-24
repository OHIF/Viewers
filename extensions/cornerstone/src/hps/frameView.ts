import { Types } from '@ohif/core';
import i18n from 'i18next';

/**
 * A pane of the strip. It opens on the image at its own place, and the
 * `frameview` group keeps that distance to the other panes while they scroll.
 */
const createViewport = (index: number, viewportId?: string): Types.HangingProtocol.Viewport => ({
  viewportOptions: {
    ...(viewportId && { viewportId }),
    toolGroupId: 'default',
    initialImageOptions: { index },
    syncGroups: [
      {
        type: 'zoompan',
        id: 'zoompansync',
        source: true,
        target: true,
      },
      {
        type: 'voi',
        id: 'wlsync',
        source: true,
        target: true,
        options: {
          syncColormap: true,
        },
      },
      {
        type: 'frameview',
        id: 'frameViewSync',
        source: true,
        target: true,
        options: {
          viewportIndex: index,
        },
      },
    ],
  },
  displaySets: [
    {
      id: 'activeDisplaySet',
    },
  ],
});

/** A grid of consecutive images, row by row. */
const createStage = (
  id: string,
  { rows, columns }: { rows: number; columns: number },
  getViewportId?: (row: number, column: number) => string
): Types.HangingProtocol.ProtocolStage => ({
  name: 'frameView',
  id,
  viewportStructure: {
    layoutType: 'grid',
    properties: {
      rows,
      columns,
    },
  },
  viewports: Array.from({ length: rows * columns }, (_, index) =>
    createViewport(index, getViewportId?.(Math.floor(index / columns), index % columns))
  ),
});

const frameView: Types.HangingProtocol.Protocol = {
  id: '@ohif/frameView',
  description: i18n.t('Hps:Frame view for the active series'),
  name: i18n.t('Hps:Frame View'),
  icon: 'tool-stack-scroll',
  isPreset: true,
  toolGroupIds: ['default'],
  protocolMatchingRules: [],
  displaySetSelectors: {
    activeDisplaySet: {
      seriesMatchingRules: [
        {
          attribute: 'numImageFrames',
          constraint: {
            greaterThanOrEqual: { value: 16 },
          },
          required: true,
        },
        {
          attribute: 'isDisplaySetFromUrl',
          weight: 20,
          constraint: {
            equals: true,
          },
        },
      ],
    },
  },
  defaultViewport: {
    viewportOptions: {
      viewportType: 'planar',
      toolGroupId: 'default',
      allowUnmatchedView: true,
    },
    displaySets: [
      {
        id: 'activeDisplaySet',
      },
    ],
  },
  stages: [
    createStage('4x4', { rows: 4, columns: 4 }, (row, column) => `custom_R${row}_C${column}`),
    createStage('3x3', { rows: 3, columns: 3 }),
    // This ID names the columns first.
    createStage('3x2', { rows: 2, columns: 3 }),
    createStage('2x2', { rows: 2, columns: 2 }),
    createStage('1x3', { rows: 1, columns: 3 }),
    createStage('1x2', { rows: 1, columns: 2 }),
  ],
};

export { frameView };
