import { create } from 'zustand';
import { devtools } from 'zustand/middleware';
import { PositionPresentation } from '../types/Presentation';
import { JOIN_STR } from './presentationUtils';

const PRESENTATION_TYPE_ID = 'positionPresentationId';
const DEBUG_STORE = false;

/**
 * Represents the state and actions for managing position presentations.
 */
type PositionPresentationState = {
  /**
   * Type identifier for the store.
   */
  type: string;

  /**
   * Stores position presentations indexed by their presentation ID.
   */
  positionPresentationStore: Record<string, PositionPresentation>;

  /**
   * Sets the position presentation for a given key.
   *
   * @param key - The key identifying the position presentation.
   * @param value - The `PositionPresentation` to associate with the key.
   */
  setPositionPresentation: (key: string, value: PositionPresentation) => void;

  /**
   * Clears all position presentations from the store.
   */
  clearPositionPresentationStore: () => void;

  /**
   * Retrieves the presentation ID based on the provided parameters.
   *
   * @param id - The ID to check.
   * @param options - Configuration options.
   * @param options.viewport - The current viewport.
   * @param options.viewports - All available viewports.
   * @param options.isUpdatingSameViewport - Indicates if the same viewport is being updated.
   * @returns The position presentation ID or undefined.
   */
  getPresentationId: (
    id: string,
    options: {
      viewport: any;
      viewports: any;
      isUpdatingSameViewport: boolean;
    }
  ) => string | undefined;

  getPositionPresentationId: (
    viewport: any,
    viewports?: any,
    isUpdatingSameViewport?: boolean
  ) => string | undefined;
};

/**
 * Generates a position presentation ID based on the viewport configuration.
 *
 * @param id - The ID to check.
 * @param options - Configuration options.
 * @param options.viewport - The current viewport.
 * @param options.viewports - All available viewports.
 * @param options.isUpdatingSameViewport - Indicates if the same viewport is being updated.
 * @returns The position presentation ID or undefined.
 */
const getPresentationId = (
  id: string,
  {
    viewport,
    viewports,
    isUpdatingSameViewport,
  }: {
    viewport: any;
    viewports: any;
    isUpdatingSameViewport: boolean;
  }
): string | undefined => {
  if (id !== PRESENTATION_TYPE_ID) {
    return;
  }

  if (!viewport?.viewportOptions || !viewport.displaySetInstanceUIDs?.length) {
    return;
  }

  return getPositionPresentationId(viewport, viewports, isUpdatingSameViewport);
};

/**
 * The position presentation id of a pane: where its source shows in its plane.
 * The image layers of a pane draw at the plane of its source, so they are no
 * part of the id, and adding or removing a layer keeps the position. The last
 * part tells apart the panes of the grid that show the same source in the same
 * plane; a pane keeps its own while it changes, so it never takes the position
 * that another pane kept.
 */
function getPositionPresentationId(viewport, viewports?, isUpdatingSameViewport?) {
  const { viewportOptions = {}, displaySetInstanceUIDs = [], displaySetOptions = [] } = viewport;
  const { id: viewportOptionId, orientation } = viewportOptions;

  const positionPresentationArr = [orientationKeyOf(orientation)];
  if (viewportOptionId) {
    positionPresentationArr.push(viewportOptionId);
  }

  if (displaySetOptions?.some(ds => ds.options?.blendMode || ds.options?.displayPreset)) {
    positionPresentationArr.push(`custom`);
  }

  if (displaySetInstanceUIDs[0]) {
    positionPresentationArr.push(displaySetInstanceUIDs[0]);
  }

  const panes: AppTypes.ViewportGrid.Viewport[] =
    viewports instanceof Map ? [...viewports.values()] : Array.isArray(viewports) ? viewports : [];
  if (!panes.length || isUpdatingSameViewport === undefined) {
    return [...positionPresentationArr, 0].join(JOIN_STR);
  }

  const base = positionPresentationArr.join(JOIN_STR);
  const idOf = (pane: AppTypes.ViewportGrid.Viewport) =>
    pane?.viewportOptions?.presentationIds?.[PRESENTATION_TYPE_ID];
  const taken = new Set(
    panes
      .filter(pane => pane?.viewportId !== viewport.viewportId)
      .map(idOf)
      .filter(Boolean)
  );
  const own = idOf(panes.find(pane => pane?.viewportId === viewport.viewportId));
  if (
    own?.startsWith(base + JOIN_STR) &&
    /^\d+$/.test(own.slice(base.length + JOIN_STR.length)) &&
    !taken.has(own)
  ) {
    return own;
  }
  // More than the panes a grid shows at once.
  for (let index = 0; index < 128; index++) {
    const id = `${base}${JOIN_STR}${index}`;
    if (!taken.has(id)) {
      return id;
    }
  }
  return `${base}${JOIN_STR}0`;
}

/** A plane by its name, or by its normal for a plane that a view reference turned the pane to. */
function orientationKeyOf(orientation: unknown): string {
  if (typeof orientation === 'string' && orientation) {
    return orientation;
  }
  const normal = (orientation as { viewPlaneNormal?: number[] } | undefined)?.viewPlaneNormal;
  return Array.isArray(normal)
    ? `plane(${normal.map(value => Math.round(value * 1000) / 1000).join(',')})`
    : 'acquisition';
}

/**
 * Creates the Position Presentation store.
 *
 * @param set - The zustand set function.
 * @returns The Position Presentation store state and actions.
 */
const createPositionPresentationStore = set => ({
  type: PRESENTATION_TYPE_ID,
  positionPresentationStore: {},

  /**
   * Sets the position presentation for a given key.
   */
  setPositionPresentation: (key, value) =>
    set(
      state => ({
        positionPresentationStore: {
          ...state.positionPresentationStore,
          [key]: value,
        },
      }),
      false,
      'setPositionPresentation'
    ),

  /**
   * Clears all position presentations from the store.
   */
  clearPositionPresentationStore: () =>
    set({ positionPresentationStore: {} }, false, 'clearPositionPresentationStore'),

  /**
   * Retrieves the presentation ID based on the provided parameters.
   */
  getPresentationId,
  getPositionPresentationId: getPositionPresentationId,
});

/**
 * Zustand store for managing position presentations.
 * Applies devtools middleware when DEBUG_STORE is enabled.
 */
export const usePositionPresentationStore = create<PositionPresentationState>()(
  DEBUG_STORE
    ? devtools(createPositionPresentationStore, { name: 'PositionPresentationStore' })
    : createPositionPresentationStore
);
