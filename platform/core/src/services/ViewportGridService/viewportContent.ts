/**
 * Pure helpers of the viewport grid: the role of
 * a display set in a pane, the sharing of collections, and the conversion of
 * hanging protocol matches (`displaySetInstanceUIDs`, `viewportOptions`,
 * `displaySetOptions`) to viewport content.
 */
import type {
  CollectionAccess,
  GridViewportOptions,
  ViewportContent,
  ViewportDisplay,
  ViewportLayer,
  ViewportView,
} from '../../types/ViewportGridType';

/**
 * How a display set takes part in a pane:
 *
 * - `source`: the pane draws it. Images, and the display sets that have a
 *   viewport of their own (video, PDF, a text SR, a whole slide, an ECG).
 * - `layer`: a scalar layer over the images that it references, such as a
 *   parametric map.
 * - `collection`: findings that show on the images that they reference: a
 *   SEG, an RTSTRUCT, a measurement SR.
 */
export type OpenRole = 'source' | 'layer' | 'collection';

/** The role of each SOP class handler name that is not a source. */
export const DEFAULT_OPEN_ROLES: Readonly<Record<string, OpenRole>> = Object.freeze({
  segmentation: 'collection',
  rtStructureSet: 'collection',
  structuredReport: 'collection',
  parametricMap: 'layer',
});

/** The collection of a pane that has none of its own. */
export const DEFAULT_COLLECTION_ID = 'default';

/** Merges plain objects deeply; arrays and other values replace. */
export function mergeOptions<T extends object>(...sources: Array<T | undefined | null>): T {
  const result = {} as Record<string, unknown>;
  for (const source of sources) {
    if (!source) {
      continue;
    }
    for (const [key, value] of Object.entries(source as Record<string, unknown>)) {
      if (value === undefined) {
        continue;
      }
      const current = result[key];
      result[key] =
        isPlainObject(value) && isPlainObject(current)
          ? mergeOptions(current as Record<string, unknown>, value as Record<string, unknown>)
          : isPlainObject(value)
            ? mergeOptions(value as Record<string, unknown>)
            : value;
    }
  }
  return result as T;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/** The view of a pane from the protocol viewport options. */
export function viewFromViewportOptions(
  viewportOptions: GridViewportOptions | undefined
): ViewportView | undefined {
  if (!viewportOptions) {
    return undefined;
  }
  const view: ViewportView = {};
  if (viewportOptions.orientation !== undefined) {
    view.orientation = viewportOptions.orientation;
  }
  const index = (viewportOptions.initialImageOptions as { index?: unknown } | undefined)?.index;
  if (typeof index === 'number' && Number.isFinite(index)) {
    view.initialImageIdIndex = index;
  }
  if (viewportOptions.viewReference !== undefined) {
    view.initialViewReference = viewportOptions.viewReference;
  }
  return Object.keys(view).length ? view : undefined;
}

/** The display sets of the content: the source, then the layers. */
export function getContentDisplaySetIds(content: ViewportContent | undefined): string[] {
  if (!content?.source) {
    return [];
  }
  const layerIds = (content.layers || [])
    .map(layer => layer.displaySetId)
    .filter(id => id && id !== content.source);
  return [content.source, ...Array.from(new Set(layerIds))];
}

/**
 * Removes duplicate layers, and drops empty fields, so that two requests
 * that show the same thing compare equal. A layer whose display set is the
 * source sets the appearance of the source and adds no layer; it stays only
 * with an appearance.
 */
export function normalizeContent(content: ViewportContent): ViewportContent {
  const { viewportId, opened, source } = content;
  const seen = new Set<string>();
  const layers: ViewportLayer[] = [];
  for (const layer of content.layers || []) {
    if (!layer?.displaySetId || seen.has(layer.displaySetId)) {
      continue;
    }
    if (layer.displaySetId === source && layer.appearance === undefined) {
      continue;
    }
    seen.add(layer.displaySetId);
    layers.push(
      layer.appearance === undefined
        ? { displaySetId: layer.displaySetId }
        : { displaySetId: layer.displaySetId, appearance: layer.appearance }
    );
  }
  const result: ViewportContent = { viewportId, source };
  if (opened && opened !== source) {
    result.opened = opened;
  }
  if (layers.length) {
    result.layers = layers;
  }
  const view = dropUndefined(content.view);
  if (view) {
    result.view = view;
  }
  const display = dropUndefined(content.display);
  if (display) {
    result.display = display;
  }
  return result;
}

function dropUndefined<T extends object>(value: T | undefined): T | undefined {
  if (!value) {
    return undefined;
  }
  const entries = Object.entries(value).filter(([, v]) => v !== undefined);
  return entries.length ? (Object.fromEntries(entries) as T) : undefined;
}

/**
 * Remove an unavailable source or just its affected overlays. Never move a layer
 * into the source slot, and keep independent tools and collections intact. What
 * the pane had open ends with its collection: see `PaneReviews.settle`.
 */
export function withoutPaneContent(
  content: ViewportContent,
  removed: Pick<ReadonlySet<string>, 'has'>
): ViewportContent | undefined {
  if (removed.has(content.source)) {
    return;
  }
  const display = { ...content.display };
  if (display.collections) {
    const remaining = Object.entries(display.collections).filter(([id]) => !removed.has(id));
    if (remaining.length) {
      display.collections = Object.fromEntries(remaining);
    } else {
      delete display.collections;
    }
  }
  for (const target of ['drawTo', 'activeSegmentationId'] as const) {
    if (removed.has(display[target])) {
      delete display[target];
      if (display.editing) {
        delete display.editing;
      }
    }
  }
  if (Array.isArray(display.scope?.exclude)) {
    const exclude = display.scope.exclude.filter(item => !removed.has(item?.segmentationId));
    if (exclude.length !== display.scope.exclude.length) {
      const { exclude: ignored, ...scope } = display.scope;
      display.scope = exclude.length
        ? { ...scope, exclude }
        : Object.keys(scope).length
          ? scope
          : undefined;
    }
  }
  return normalizeContent({
    ...content,
    layers: content.layers?.filter(layer => !removed.has(layer.displaySetId)),
    display,
  });
}

/** Gives what a pane shows read-only the access that it was loaded with, if it was. */
export function withLoadedAccess(
  display: ViewportDisplay | undefined,
  getAccess: (collectionId: string) => CollectionAccess | undefined
): ViewportDisplay | undefined {
  if (!display?.collections) {
    return display;
  }
  const collections = Object.fromEntries(
    Object.entries(display.collections).map(([id, access]) => [
      id,
      (access === 'view' && getAccess(id)) || access,
    ])
  );
  return { ...display, collections };
}

/**
 * The display of a pane without the collections that the grid added for its
 * shares: what the caller of the pane asked for.
 *
 * `display` can be the display that a caller passes back after it read the
 * pane: an entry that the grid shares, with the access that the grid gave it,
 * is the grid's and not the caller's, so it is dropped too. An entry with
 * another access is the caller's choice.
 *
 * @param display - the display to take the caller's part of
 * @param effective - the display that the grid gave the pane
 * @param sharedCollectionIds - the collections of `effective` that the grid added
 * @param opened - what the pane has open: its entry is the pane's own
 */
export function explicitDisplayOf(
  display: ViewportDisplay | undefined,
  effective: ViewportDisplay | undefined,
  sharedCollectionIds: readonly string[] | undefined,
  opened?: string
): ViewportDisplay | undefined {
  if (!display?.collections || !sharedCollectionIds?.length) {
    return display;
  }
  const collections = { ...display.collections };
  for (const id of sharedCollectionIds) {
    if (id !== opened && collections[id] === effective?.collections?.[id]) {
      delete collections[id];
    }
  }
  const result: ViewportDisplay = { ...display, collections };
  if (!Object.keys(collections).length) {
    delete result.collections;
  }
  return Object.keys(result).length ? result : undefined;
}

/**
 * Adds the shared collections to the display that a caller asked for. An
 * entry of the caller wins over a share, including `hide`.
 *
 * Cornerstone replaces its `{ default: 'edit' }` with the map of a pane, and
 * leaves out what the map does not name, so a map that the grid makes starts
 * with `default: 'edit'`: the findings of the reader stay in the pane. A
 * caller that names `default` decides it (`default: 'hide'` leaves the
 * default collection out of the pane).
 *
 * @returns the display, and the collections that the grid added
 */
export function withSharedCollections(
  explicit: ViewportDisplay | undefined,
  shared: Record<string, Exclude<CollectionAccess, 'hide'>>
): { display: ViewportDisplay | undefined; sharedCollectionIds: string[] } {
  const explicitCollections = explicit?.collections;
  const added: Record<string, CollectionAccess> = {};
  for (const [collectionId, access] of Object.entries(shared)) {
    if (!explicitCollections || !(collectionId in explicitCollections)) {
      added[collectionId] = access;
    }
  }
  const addedIds = Object.keys(added);
  if (!explicitCollections && !addedIds.length) {
    return { display: explicit, sharedCollectionIds: [] };
  }

  const needsDefault =
    !(explicitCollections && DEFAULT_COLLECTION_ID in explicitCollections) &&
    !(DEFAULT_COLLECTION_ID in added);

  const collections: Record<string, CollectionAccess> = {};
  const sharedCollectionIds: string[] = [];
  if (needsDefault) {
    collections[DEFAULT_COLLECTION_ID] = 'edit';
    sharedCollectionIds.push(DEFAULT_COLLECTION_ID);
  }
  Object.assign(collections, explicitCollections);
  for (const collectionId of addedIds) {
    collections[collectionId] = added[collectionId];
    sharedCollectionIds.push(collectionId);
  }
  return { display: { ...(explicit || {}), collections }, sharedCollectionIds };
}

/**
 * The display settings of a pane for Cornerstone: the collections without the
 * `hide` entries (Cornerstone leaves out a collection that its map does not
 * name), and the keys that the pane sets. `scope` goes to
 * `view.scope.configure`, the others to `view.configure`.
 */
export function getCornerstoneDisplay(display: ViewportDisplay | undefined): {
  collections?: Record<string, 'view' | 'edit'>;
  editing?: boolean;
  drawTo?: string;
  activeSegmentationId?: string;
  scope?: ViewportDisplay['scope'];
} {
  if (!display) {
    return {};
  }
  const result: ReturnType<typeof getCornerstoneDisplay> = {};
  if (display.collections) {
    const collections: Record<string, 'view' | 'edit'> = {};
    for (const [collectionId, access] of Object.entries(display.collections)) {
      if (access === 'view' || access === 'edit') {
        collections[collectionId] = access;
      }
    }
    result.collections = collections;
  }
  for (const key of ['editing', 'drawTo', 'activeSegmentationId', 'scope'] as const) {
    if (display[key] !== undefined) {
      (result as Record<string, unknown>)[key] = display[key];
    }
  }
  if (result.drawTo && result.collections && result.collections[result.drawTo] !== 'edit') {
    // A destination that the pane does not edit is no destination.
    delete result.drawTo;
  }
  return result;
}

/**
 * Builds the content of a pane from a protocol list of display sets.
 *
 * The first display set that is a source is the source; the other sources and
 * the layers are the layers, in their order; the collections show with `view`
 * access, or with the access that they were loaded with. Returns undefined when
 * the list has no source: the source of its first display set has to be resolved.
 *
 * When the source of the pane stays, the pane keeps what the list cannot
 * say: the display set it opened, its display settings, the appearance of its
 * layers, and the layers that it has not mounted yet.
 */
export function contentFromDisplaySetIds({
  viewportId,
  displaySetIds,
  getRole,
  getAccess = () => 'view',
  view,
  policy,
  previous,
  mountedIds,
}: {
  viewportId: string;
  displaySetIds: string[];
  getRole: (displaySetId: string) => OpenRole;
  getAccess?: (collectionId: string) => CollectionAccess;
  view?: ViewportView;
  policy?: ViewportDisplay;
  previous?: ViewportContent;
  /** The display sets that the pane mounted, for `previous`. */
  mountedIds?: readonly string[];
}): ViewportContent | undefined {
  const ids = (displaySetIds || []).filter(Boolean);
  const roles = ids.map(id => getRole(id));
  const sourceIndex = roles.indexOf('source');
  if (sourceIndex === -1) {
    return undefined;
  }
  const source = ids[sourceIndex];
  const sameSource = previous?.source === source;
  const previousLayers = new Map(
    (previous?.layers || []).map(layer => [layer.displaySetId, layer])
  );

  const layers: ViewportLayer[] = [];
  const collections: Record<string, CollectionAccess> = {};
  ids.forEach((id, index) => {
    if (index === sourceIndex) {
      return;
    }
    if (roles[index] === 'collection') {
      collections[id] = getAccess(id);
      return;
    }
    layers.push(
      sameSource && previousLayers.get(id) ? previousLayers.get(id) : { displaySetId: id }
    );
  });

  if (sameSource) {
    // A caller lists the layers that the pane mounted; one that is still
    // loading stays, and so does the appearance of the source.
    const mounted = new Set(mountedIds || []);
    for (const layer of previous.layers || []) {
      const keeps = layer.displaySetId === source || !mounted.has(layer.displaySetId);
      if (keeps && !layers.some(l => l.displaySetId === layer.displaySetId)) {
        layers.push(layer);
      }
    }
  }

  let display: ViewportDisplay | undefined = sameSource ? previous.display : undefined;
  if (policy) {
    display = { ...display, ...policy };
    if (policy.collections && sameSource && previous.display?.collections) {
      display.collections = { ...policy.collections, ...previous.display.collections };
    }
  }
  if (Object.keys(collections).length) {
    display = {
      ...(display || {}),
      collections: { ...(display?.collections || {}), ...collections },
    };
  }

  const opened = sameSource ? previous.opened : undefined;
  return normalizeContent({ viewportId, opened, source, layers, view, display });
}
