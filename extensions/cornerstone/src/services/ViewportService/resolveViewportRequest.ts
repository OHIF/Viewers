import { vec3 } from 'gl-matrix';
import { Enums, metaData, utilities } from '@cornerstonejs/core';
import type { Types as csTypes } from '@cornerstonejs/core';
import type { Types as OhifTypes } from '@ohif/core';

import type { LutPresentation } from '../../types/Presentation';
import modalityColorMapCustomization from '../../customizations/modalityColorMapCustomization';
import getCornerstoneBlendMode from '../../utils/getCornerstoneBlendMode';
import type {
  ViewportAssignment,
  ViewportAssignmentInput,
  ViewportDisplayPolicy,
  ViewportFamily,
  ViewportLayer,
  ViewportOrientation,
} from './types';

const DEFAULT_TOOL_GROUP_ID = 'default';

type Appearance = Record<string, unknown>;

/** What the host gives a request besides its assignment. */
export type ViewportRequestDefaults = {
  /**
   * The look of a scalar layer by the `Modality` of its display set, in the
   * keys of the protocol options of a display set (`colormap`, `opacity`, ...):
   * the `defaultSettings` of the `cornerstone.modalityOverlayDefaultColorMaps`
   * customization.
   */
  layerSettingsByModality?: Record<string, Record<string, unknown>>;
};

/**
 * The defaults of a request whose host passes none: the layer looks that the
 * extension ships, before a customization of the site changes them.
 */
const SHIPPED_DEFAULTS: ViewportRequestDefaults = {
  layerSettingsByModality:
    modalityColorMapCustomization['cornerstone.modalityOverlayDefaultColorMaps'].defaultSettings,
};

/** The view state keys a pane can start with, besides its slice and orientation. */
const INITIAL_VIEW_STATE_KEYS = ['rotation', 'flipHorizontal', 'flipVertical', 'displayArea'];

/**
 * One pane request, resolved from an assignment. Everything the lifecycle
 * compares or mounts is here; nothing in it is a live Cornerstone object.
 */
export type ViewportRequest = {
  viewportId: string;
  family: ViewportFamily;
  assignment: ViewportAssignment;
  source: string;
  sourceAppearance?: Appearance;
  /** Snapshot at assignment time, before an edit can change the metadata. */
  petUnits: LutPresentation['petUnits'];
  /** Image layers over the source, in draw order. */
  layers: ViewportLayer[];
  /** `ACQUISITION` when the assignment names none. Planar only. */
  orientation?:
    | Enums.OrientationAxis
    | { viewPlaneNormal: csTypes.Point3; viewUp?: csTypes.Point3 };
  centerPlane: boolean;
  initialImageIdIndex?: number;
  initialViewReference?: csTypes.ViewReference;
  /** Rotation, flips and display area the pane starts with. */
  initialViewState?: Record<string, unknown>;
  display?: ViewportDisplayPolicy;
  toolGroupId: string;
  syncGroups: Array<AppTypes.ViewportGrid.SyncGroup | string>;
  background?: csTypes.Point3;
  presentationIds?: AppTypes.PresentationIds;
  /** Same value: the same display sets in the same family. */
  contentKey: string;
  /** Same value: a mount would get the same entries. */
  mountKey: string;
};

/**
 * The appearance of a layer is what the protocol options of its display set
 * give, under what its assignment entry gives. A layer of a planar pane that
 * names no look, no colormap and no opacity, takes the look of its modality
 * from `defaults` (see {@link withModalityLook}); the source never does.
 *
 * @param defaults - The host's defaults, read when the request is made; the
 * shipped ones when not given.
 * @returns undefined when the input names no source display set.
 */
export function resolveViewportRequest(
  viewportId: string,
  input: ViewportAssignmentInput,
  defaults: ViewportRequestDefaults = SHIPPED_DEFAULTS
): ViewportRequest | undefined {
  const { viewportOptions = {} as AppTypes.ViewportGrid.GridViewportOptions } = input;
  const { assignment } = input;
  if (!assignment?.source) {
    return undefined;
  }

  const sourceDisplaySet = findDisplaySet(input.displaySets, assignment.source);
  const family = resolveViewportFamily(sourceDisplaySet, viewportOptions);
  // The grid aligns protocol options with the *mounted* display sets. A
  // pending parametric map may already be in the assignment, but its index
  // must not be used to read a subsequent PET layer's settings.
  const petUnits: ViewportRequest['petUnits'] = {};
  const mounted = new Map(
    (input.displaySets ?? []).filter(Boolean).map((displaySet, index) => {
      const id = displaySet.displaySetInstanceUID;
      if (displaySet.Modality === 'PT') {
        petUnits[id] = petUnit(displaySet);
      }
      const options = input.displaySetOptions?.[index];
      return [id, appearanceFromOptions(options, displaySet, family)] as const;
    })
  );
  function appearanceFor(id: string, override?: Appearance) {
    return nonEmpty({ ...mounted.get(id), ...override });
  }
  const sourceLayer = assignment.layers?.find(layer => layer.displaySetId === assignment.source);
  const layers = uniqueLayers(assignment.layers ?? [])
    .filter(
      layer =>
        layer.displaySetId !== assignment.source &&
        (!input.displaySets || mounted.has(layer.displaySetId))
    )
    .map(layer => ({
      displaySetId: layer.displaySetId,
      appearance: withModalityLook(
        appearanceFor(layer.displaySetId, layer.appearance),
        findDisplaySet(input.displaySets, layer.displaySetId),
        family,
        defaults.layerSettingsByModality
      ),
    }));
  const view = {
    ...viewFromOptions(viewportOptions, sourceDisplaySet),
    ...assignment.view,
  };
  const orientation =
    family === 'planar' || family === 'volume3d'
      ? normalizeOrientation(view.orientation)
      : undefined;
  const initialViewState = pick(view, INITIAL_VIEW_STATE_KEYS);

  // A manual VOI group follows the pane. Partition it at mount time so
  // replacing CT with PET cannot feed PET values into the CT windows.
  const syncGroups: ViewportRequest['syncGroups'] = [];
  for (const group of viewportOptions.syncGroups ?? []) {
    if (typeof group !== 'string' && group.groupBy === 'modality') {
      if (family === 'planar' && sourceDisplaySet?.Modality) {
        syncGroups.push({
          ...group,
          id: (group.id ?? group.type) + '_' + sourceDisplaySet.Modality,
        });
      }
    } else {
      syncGroups.push(group);
    }
  }
  const request: ViewportRequest = {
    viewportId,
    family,
    assignment,
    source: assignment.source,
    petUnits,
    sourceAppearance: appearanceFor(assignment.source, sourceLayer?.appearance),
    layers,
    orientation,
    centerPlane:
      family === 'planar' &&
      orientation !== Enums.OrientationAxis.ACQUISITION &&
      (viewportOptions.initialImageOptions as { preset?: string })?.preset === 'middle' &&
      view.initialImageIdIndex === undefined &&
      !view.initialViewReference,
    initialImageIdIndex: Number.isInteger(view.initialImageIdIndex)
      ? view.initialImageIdIndex
      : undefined,
    initialViewReference: view.initialViewReference ?? undefined,
    initialViewState,
    display: assignment.display,
    toolGroupId: viewportOptions.toolGroupId || DEFAULT_TOOL_GROUP_ID,
    syncGroups,
    background: viewportOptions.background as csTypes.Point3 | undefined,
    presentationIds: viewportOptions.presentationIds,
    contentKey: '',
    mountKey: '',
  };

  // Cornerstone reads a registration at the mount: a series that grew mounts again.
  const imageCount = (displaySetId: string) =>
    imageIdsOf(
      findDisplaySet(input.displaySets, displaySetId) ??
        ({ displaySetInstanceUID: displaySetId } as OhifTypes.DisplaySet)
    ).length;
  request.contentKey = stableStringify([
    family,
    [request.source, imageCount(request.source)],
    layers.map(layer => [layer.displaySetId, imageCount(layer.displaySetId)]),
  ]);
  request.mountKey = stableStringify([
    request.contentKey,
    petUnits,
    orientation,
    request.centerPlane,
    request.initialImageIdIndex,
    request.initialViewReference,
    request.sourceAppearance,
    layers.map(layer => layer.appearance),
    initialViewState,
  ]);

  return request;
}

/**
 * The Cornerstone family of a pane. Video, whole slide and ECG come from the
 * data, 3D from the hanging protocol. Everything else is planar.
 */
export function resolveViewportFamily(
  sourceDisplaySet: OhifTypes.DisplaySet | undefined,
  viewportOptions: AppTypes.ViewportGrid.GridViewportOptions = {}
): ViewportFamily {
  const fromData = familyOf(sourceDisplaySet?.viewportType);

  if (fromData && fromData !== 'planar') {
    return fromData;
  }

  return familyOf(viewportOptions.viewportType) ?? 'planar';
}

/** The Cornerstone `ViewportType` that enables a family. */
export function viewportTypeOf(family: ViewportFamily): Enums.ViewportType {
  switch (family) {
    case 'volume3d':
      return Enums.ViewportType.VOLUME_3D;
    case 'video':
      return Enums.ViewportType.VIDEO;
    case 'wholeSlide':
      return Enums.ViewportType.WHOLE_SLIDE;
    case 'ecg':
      return Enums.ViewportType.ECG;
    default:
      return Enums.ViewportType.PLANAR;
  }
}

function familyOf(type: unknown): ViewportFamily | undefined {
  if (typeof type !== 'string') {
    return undefined;
  }

  switch (type.toLowerCase()) {
    case 'planar':
      return 'planar';
    case 'volume3d':
      return 'volume3d';
    case 'video':
      return 'video';
    case 'wholeslide':
      return 'wholeSlide';
    case 'ecg':
      return 'ecg';
    default:
      return undefined;
  }
}

const ORIENTATIONS = Object.values(Enums.OrientationAxis) as string[];

/**
 * A planar orientation from a name (any case) or from view vectors. A missing
 * or unknown name is the acquisition plane, which draws the acquired images.
 */
export function normalizeOrientation(
  orientation: ViewportOrientation | undefined
): ViewportRequest['orientation'] {
  if (orientation && typeof orientation === 'object') {
    if (Array.isArray(orientation.viewPlaneNormal)) {
      return orientation;
    }
    return Enums.OrientationAxis.ACQUISITION;
  }

  if (typeof orientation === 'string') {
    const name = orientation.toLowerCase();
    const match = ORIENTATIONS.find(value => value.toLowerCase() === name);

    if (match) {
      return match as Enums.OrientationAxis;
    }

    console.warn(`[CornerstoneViewportService] Unknown orientation "${orientation}"`);
  }

  return Enums.OrientationAxis.ACQUISITION;
}

function viewFromOptions(
  viewportOptions: AppTypes.ViewportGrid.GridViewportOptions,
  source: OhifTypes.DisplaySet | undefined
): ViewportAssignment['view'] {
  const { orientation, initialImageOptions } = viewportOptions;
  // An anatomical plane has its own slice order and count. Cornerstone centers
  // it when setting the orientation, both on mount and when reusing a pane.
  const centerPlane =
    orientation &&
    orientation !== 'acquisition' &&
    (initialImageOptions as { preset?: string })?.preset === 'middle';
  const initialImageIdIndex =
    source && !centerPlane
      ? initialIndexFromOptions(
          initialImageOptions,
          source.dynamicVolumeInfo?.dimensionGroups?.[0]?.length ?? imageIdsOf(source).length
        )
      : undefined;
  const view: Record<string, unknown> = {
    orientation,
    initialImageIdIndex,
    initialViewReference: viewportOptions.viewReference,
  };

  for (const key of INITIAL_VIEW_STATE_KEYS) {
    if (viewportOptions[key] !== undefined) {
      view[key] = viewportOptions[key];
    }
  }

  return dropUndefined(view);
}

/**
 * The index of the first image that the hanging protocol's
 * `initialImageOptions` names: an index, or a preset of `first`, `middle` or
 * `last`. It addresses the acquired images; a reformat starts at its middle.
 */
export function initialIndexFromOptions(
  initialImageOptions: unknown,
  numberOfImages: number
): number | undefined {
  const { index, preset } = (initialImageOptions ?? {}) as { index?: number; preset?: string };
  const last = Math.max(numberOfImages - 1, 0);

  if (Number.isInteger(index)) {
    return Math.min(Math.max(index, 0), last);
  }

  switch (preset) {
    case 'first':
      return 0;
    case 'last':
      return last;
    case 'middle':
      // The middle that a reset of the view returns to.
      return last % 2 === 0 ? last / 2 : (last + 1) / 2;
    default:
      return undefined;
  }
}

/**
 * The appearance that the hanging protocol options of one display set give:
 * a window, an inversion, a colormap, a projection and a 3D preset.
 */
export function appearanceFromOptions(
  options: Record<string, unknown> | undefined,
  displaySet: OhifTypes.DisplaySet,
  family: ViewportFamily
): Appearance | undefined {
  if (!options) {
    return undefined;
  }

  // A protocol supplies a selector { id, options }. Programmatic
  // assignments can supply the appearance options directly.
  const settings = (options.options ?? options) as Record<string, unknown>;
  const { voi, voiInverted, colormap, blendMode, slabThickness, displayPreset } = settings as {
    voi?: { windowWidth?: number; windowCenter?: number };
    voiInverted?: boolean;
    colormap?: unknown;
    blendMode?: string;
    slabThickness?: number | string;
    displayPreset?: string | Record<string, string>;
  };
  const appearance: Appearance = {};
  const imageIds = imageIdsOf(displaySet);

  if (voi?.windowWidth > 0 && Number.isFinite(voi.windowCenter)) {
    const voiLUTFunction = imageIds[0]
      ? metaData.get('voiLutModule', imageIds[0])?.voiLUTFunction
      : undefined;
    appearance.voiRange = utilities.windowLevel.toLowHighRange(
      voi.windowWidth,
      voi.windowCenter,
      voiLUTFunction
    );
  }

  if (voiInverted !== undefined) {
    appearance.invert = voiInverted;
  }

  if (colormap && typeof colormap === 'object') {
    appearance.colormap = colormap;
  } else if (typeof colormap === 'string') {
    appearance.colormap = { name: colormap };
  }
  if (settings.opacity !== undefined) {
    appearance.opacity = settings.opacity;
  }

  if (blendMode) {
    appearance.blendMode = getCornerstoneBlendMode(blendMode);

    if (family === 'planar' && slabThickness !== undefined) {
      const thickness =
        typeof slabThickness === 'number'
          ? slabThickness
          : String(slabThickness).toLowerCase() === 'fullvolume'
            ? fullVolumeThickness(imageIds)
            : undefined;
      if (thickness !== undefined) {
        appearance.slabThickness = thickness;
      }
    }
  }

  if (displayPreset !== undefined && family === 'volume3d') {
    const modality = (displaySet as { Modality?: string }).Modality;
    appearance.preset =
      typeof displayPreset === 'string'
        ? displayPreset
        : (displayPreset[modality] ?? displayPreset.default);
  }

  return nonEmpty(appearance);
}

/**
 * The appearance of a scalar layer, with the look of its modality when it
 * names none. A colormap or an opacity is the whole look: a layer whose caller
 * or protocol names either keeps the look it names, as a fusion protocol with
 * an opacity ramp and no opacity does. Otherwise the settings of its modality
 * (`colormap`, `opacity`, as `appearanceFromOptions` reads them) go under
 * what it names, such as a window. A layer of a modality without settings,
 * and a layer of another family than planar, keep Cornerstone's defaults.
 */
export function withModalityLook(
  appearance: Appearance | undefined,
  displaySet: OhifTypes.DisplaySet | undefined,
  family: ViewportFamily,
  settingsByModality: ViewportRequestDefaults['layerSettingsByModality']
): Appearance | undefined {
  const modality = (displaySet as { Modality?: string } | undefined)?.Modality;
  const settings = modality ? settingsByModality?.[modality] : undefined;

  if (
    family !== 'planar' ||
    !settings ||
    appearance?.colormap !== undefined ||
    appearance?.opacity !== undefined
  ) {
    return appearance;
  }

  return nonEmpty({ ...appearanceFromOptions(settings, displaySet, family), ...appearance });
}

/**
 * The diagonal of the volume of the images, the slab that a `fullVolume`
 * projection of an older protocol asked for.
 */
function fullVolumeThickness(imageIds: string[]): number | undefined {
  if (!imageIds.length) {
    return undefined;
  }

  const first = metaData.get('imagePlaneModule', imageIds[0]);
  const last = metaData.get('imagePlaneModule', imageIds[imageIds.length - 1]);

  if (!first?.rows || !first?.columns) {
    return undefined;
  }

  const width = first.columns * (first.columnPixelSpacing ?? 1);
  const height = first.rows * (first.rowPixelSpacing ?? 1);
  const depth =
    first.imagePositionPatient && last?.imagePositionPatient
      ? vec3.distance(first.imagePositionPatient, last.imagePositionPatient)
      : 0;

  return Math.sqrt(width * width + height * height + depth * depth);
}

/** Take the scaling the incoming pixels will use, even when old pixels are cached. */
function petUnit(displaySet: OhifTypes.DisplaySet): 'SUV' | 'native' {
  const imageId = imageIdsOf(displaySet)[0];
  const scale = imageId && metaData.get('scalingModule', imageId)?.suvbw;
  return Number.isFinite(scale) && scale > 0 ? 'SUV' : 'native';
}

/** The row itself is the descriptor. Never read frames from another owner of the same id. */
export function imageIdsOf(displaySet: OhifTypes.DisplaySet | undefined): string[] {
  if (!displaySet) {
    return [];
  }

  return (
    displaySet.imageIds ??
    (displaySet.images as Array<{ imageId?: string }> | undefined)
      ?.map(image => image?.imageId)
      .filter(Boolean) ??
    []
  );
}

function findDisplaySet(
  displaySets: OhifTypes.DisplaySet[] | undefined,
  displaySetId: string
): OhifTypes.DisplaySet | undefined {
  return displaySets?.find(displaySet => displaySet?.displaySetInstanceUID === displaySetId);
}

function uniqueLayers(layers: ViewportLayer[]): ViewportLayer[] {
  const seen = new Set<string>();
  return layers.filter(layer => {
    if (!layer?.displaySetId || seen.has(layer.displaySetId)) {
      return false;
    }
    seen.add(layer.displaySetId);
    return true;
  });
}

function pick(
  source: Record<string, unknown>,
  keys: string[]
): Record<string, unknown> | undefined {
  const picked: Record<string, unknown> = {};
  for (const key of keys) {
    if (source[key] !== undefined) {
      picked[key] = source[key];
    }
  }
  return nonEmpty(picked);
}

function nonEmpty<T extends Record<string, unknown>>(value: T | undefined): T | undefined {
  return value && Object.keys(value).length ? value : undefined;
}

function dropUndefined<T extends Record<string, unknown>>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as T;
}

/**
 * JSON with sorted object keys, so two equal values give the same string
 * whatever order their keys were written in. Typed arrays read as arrays.
 */
export function stableStringify(value: unknown): string {
  return JSON.stringify(value, (_key, item) => {
    if (ArrayBuffer.isView(item)) {
      return Array.from(item as unknown as ArrayLike<number>);
    }
    if (item && typeof item === 'object' && !Array.isArray(item)) {
      return Object.fromEntries(
        Object.keys(item)
          .sort()
          .map(key => [key, item[key]])
      );
    }
    return item;
  });
}
