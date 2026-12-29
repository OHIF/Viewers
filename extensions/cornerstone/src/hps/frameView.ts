import { Types } from '@ohif/core';
import i18n from 'i18next';

import { usePositionPresentationStore } from '../stores/usePositionPresentationStore';

type InitialImage = { index?: number; useOnce?: boolean };

/**
 * The `frameViewImage` attribute of hanging protocols: the image that a pane of the strip opens on.
 * The first pane continues where the user is, or was, in the series, and each other pane opens at
 * its distance from there. So a pane loads its own image only, and no other image can fail it.
 *
 * `defaultValue` has the image for a strip that starts at the beginning of the series.
 */
export const createFrameViewImage = ({ services }: AppTypes.ServicesManager) =>
  function frameViewImage(
    this: { defaultValue: InitialImage },
    displaySets: unknown
  ): InitialImage | undefined {
    // The attributes of viewport options get the display sets of the viewport.
    const [displaySet] = displaySets as Types.DisplaySet[];
    const { displaySetInstanceUID, imageIds = [], dynamicVolumeInfo } = displaySet ?? {};
    if (!displaySetInstanceUID) {
      return;
    }
    const { getPositionPresentationId, positionPresentationStore } =
      usePositionPresentationStore.getState();
    // The first pane that shows the acquired images of a series takes this position.
    const positionId = getPositionPresentationId({
      viewportOptions: {},
      displaySetInstanceUIDs: [displaySetInstanceUID],
    });
    // The store gets the position of a pane that is on display only when the pane goes.
    const { cornerstoneViewportService, viewportGridService } = services;
    const shown = [...viewportGridService.getState().viewports.values()].find(
      pane => pane.viewportOptions?.presentationIds?.positionPresentationId === positionId
    );
    const position =
      (shown &&
        cornerstoneViewportService.getPaneView(shown.viewportId, displaySetInstanceUID)
          ?.initialViewReference) ??
      positionPresentationStore[positionId]?.viewReference;

    const imageId = position?.referencedImageId;
    // The time points of a 4D series show the same slices.
    const images =
      dynamicVolumeInfo?.dimensionGroups?.find(group => group.includes(imageId)) ?? imageIds;
    const first = images.indexOf(imageId);
    const { defaultValue } = this;
    return first > 0 ? { ...defaultValue, index: first + defaultValue.index } : undefined;
  };

/**
 * A pane of the strip. It opens on the image at its own place, and the
 * `frameview` group keeps that distance to the other panes while they scroll.
 */
const createViewport = (index: number, viewportId?: string): Types.HangingProtocol.Viewport => ({
  viewportOptions: {
    ...(viewportId && { viewportId }),
    toolGroupId: 'default',
    // A series that is dropped on the pane later starts at its own first image.
    initialImageOptions: { custom: 'frameViewImage', defaultValue: { index, useOnce: true } },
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
