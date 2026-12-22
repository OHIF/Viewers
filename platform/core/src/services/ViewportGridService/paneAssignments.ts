/**
 * Pure helpers of the viewport grid: the role of
 * a display set in a pane, the sharing of collections, and the conversion of
 * hanging protocol matches (`displaySetInstanceUIDs`, `viewportOptions`,
 * `displaySetOptions`) to pane assignments.
 */
import type {
  CollectionAccess,
  GridViewportOptions,
  PaneAssignment,
  PaneDisplay,
  PaneLayer,
  PaneView,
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
export type PaneRole = 'source' | 'layer' | 'collection';

/** The role of each SOP class handler name that is not a source. */
export const DEFAULT_OPEN_ROLES: Readonly<Record<string, PaneRole>> = Object.freeze({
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
): PaneView | undefined {
  if (!viewportOptions) {
    return undefined;
  }
  const view: PaneView = {};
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

/** The display sets of the assignment: the source, then the layers. */
export function getAssignmentDisplaySetIds(assignment: PaneAssignment | undefined): string[] {
  if (!assignment?.source) {
    return [];
  }
  const layerIds = (assignment.layers || [])
    .map(layer => layer.displaySetId)
    .filter(id => id && id !== assignment.source);
  return [assignment.source, ...Array.from(new Set(layerIds))];
}

/**
 * Removes duplicate layers, and drops empty fields, so that two assignments
 * that show the same thing compare equal. A layer whose display set is the
 * source sets the appearance of the source and adds no layer; it stays only
 * with an appearance.
 */
export function normalizeAssignment(assignment: PaneAssignment): PaneAssignment {
  const { viewportId, opened, source } = assignment;
  const seen = new Set<string>();
  const layers: PaneLayer[] = [];
  for (const layer of assignment.layers || []) {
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
  const result: PaneAssignment = { viewportId, source };
  if (opened && opened !== source) {
    result.opened = opened;
  }
  if (layers.length) {
    result.layers = layers;
  }
  const view = dropUndefined(assignment.view);
  if (view) {
    result.view = view;
  }
  const display = dropUndefined(assignment.display);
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
 * Remove an unavailable source or just its affected overlays. Collection ids
 * may differ from display set ids, as with editable copies. Never move a layer
 * into the source slot, and keep independent tools and collections intact. The
 * end of a review makes its pane editable again, unless the pane is `locked`.
 *
 * @param replacedByCopy - by discarded copy, whether it took the place of a
 *   stored collection
 */
export function withoutPaneContent(
  assignment: PaneAssignment,
  removed: Pick<ReadonlySet<string>, 'has'>,
  replacedByCopy: ReadonlyMap<string, (collectionId: string) => boolean> = new Map(),
  locked = false
): PaneAssignment | undefined {
  if (removed.has(assignment.source)) {
    return;
  }
  const dropsReview = removed.has(assignment.opened);
  const display = { ...assignment.display };
  if (display.collections) {
    const collections = { ...display.collections };
    for (const id of Object.keys(collections)) {
      const isReplaced = removed.has(id) && replacedByCopy.get(id);
      if (!isReplaced) {
        continue;
      }
      // A sibling is governed by sharing again, so remove the overrides
      // installed by the copy.
      for (const original of Object.keys(collections)) {
        if (collections[original] === 'hide' && isReplaced(original)) {
          delete collections[original];
        }
      }
      const { opened } = assignment;
      const edits = display.drawTo === id || display.activeSegmentationId === id;
      if (edits && opened && isReplaced(opened)) {
        // Return the editor to the stored finding.
        collections[opened] = 'view';
        display.editing = false;
      }
    }
    display.collections = collections;
    const remaining = Object.entries(display.collections).filter(([id]) => !removed.has(id));
    if (remaining.length) {
      display.collections = Object.fromEntries(remaining);
    } else {
      delete display.collections;
    }
  }
  if (
    display.editing &&
    (removed.has(display.drawTo) || removed.has(display.activeSegmentationId))
  ) {
    delete display.editing;
  }
  if (removed.has(display.drawTo)) {
    delete display.drawTo;
    delete display.activeSegmentationId;
  }
  if (removed.has(display.activeSegmentationId)) {
    delete display.activeSegmentationId;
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
  if (dropsReview && display.editing === false && !locked) {
    delete display.editing;
  }
  return normalizeAssignment({
    ...assignment,
    opened: dropsReview ? undefined : assignment.opened,
    layers: assignment.layers?.filter(layer => !removed.has(layer.displaySetId)),
    display,
  });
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
 */
export function explicitDisplayOf(
  display: PaneDisplay | undefined,
  effective: PaneDisplay | undefined,
  sharedCollectionIds: readonly string[] | undefined
): PaneDisplay | undefined {
  if (!display?.collections || !sharedCollectionIds?.length) {
    return display;
  }
  const collections = { ...display.collections };
  for (const id of sharedCollectionIds) {
    // Choosing a shared copy as the pen makes it explicit in this pane.
    if (display.editing && (id === display.drawTo || id === display.activeSegmentationId)) {
      continue;
    }
    if (id in collections && collections[id] === effective?.collections?.[id]) {
      delete collections[id];
    }
  }
  const result: PaneDisplay = { ...display, collections };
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
  explicit: PaneDisplay | undefined,
  shared: Record<string, Exclude<CollectionAccess, 'hide'>>
): { display: PaneDisplay | undefined; sharedCollectionIds: string[] } {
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
export function getCornerstoneDisplay(display: PaneDisplay | undefined): {
  collections?: Record<string, 'view' | 'edit'>;
  editing?: boolean;
  drawTo?: string;
  activeSegmentationId?: string;
  scope?: PaneDisplay['scope'];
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
 * Builds the assignment of a pane from a protocol list of display sets.
 *
 * The first display set that is a source is the source; the other sources and
 * the layers are the layers, in their order; the collections show with `view`
 * access. Returns undefined when the list has no source: the source of its
 * first display set has to be resolved.
 *
 * When the source of the pane stays, the pane keeps what the list cannot
 * say: the display set it opened, its display settings, the appearance of its
 * layers, and the layers that it has not mounted yet.
 */
export function assignmentFromDisplaySetIds({
  viewportId,
  displaySetIds,
  getRole,
  view,
  policy,
  previous,
  mountedIds,
}: {
  viewportId: string;
  displaySetIds: string[];
  getRole: (displaySetId: string) => PaneRole;
  view?: PaneView;
  policy?: PaneDisplay;
  previous?: PaneAssignment;
  /** The display sets that the pane mounted, for `previous`. */
  mountedIds?: readonly string[];
}): PaneAssignment | undefined {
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

  const layers: PaneLayer[] = [];
  const collections: Record<string, CollectionAccess> = {};
  ids.forEach((id, index) => {
    if (index === sourceIndex) {
      return;
    }
    if (roles[index] === 'collection') {
      collections[id] = 'view';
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

  let display: PaneDisplay | undefined = sameSource ? previous.display : undefined;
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

  let opened: string | undefined;
  if (sameSource && previous.opened) {
    const openedRole = getRole(previous.opened);
    if (openedRole !== 'layer' || layers.some(layer => layer.displaySetId === previous.opened)) {
      opened = previous.opened;
    }
  }

  return normalizeAssignment({ viewportId, opened, source, layers, view, display });
}
