import { cache } from '@cornerstonejs/core';
import {
  displaySetRegistry,
  displaySetRuleOrder as defaultDisplaySetRuleOrder,
  displaySetRules as defaultDisplaySetRules,
  groupInstancesBySplitRules,
  setMetadataContext,
} from '@cornerstonejs/metadata';
import type {
  CreateDisplaySetSplitRulesOptions,
  GroupInstancesOptions,
  InstanceGroup,
  NaturalizedInstance,
  SplitRuleSet,
} from '@cornerstonejs/metadata';
import type { ExtensionManager } from '../../extensions';
import type {
  DisplaySet,
  DisplaySetIdentity,
  DisplaySetLoadOptions,
  DisplaySetUpdate,
  InstanceMetadata,
  ReferencedSeriesSequence,
  SopClassHandler,
} from '../../types';
import { PubSubService } from '../_shared/pubSubServiceInterface';
import { DicomMetadataStore } from '../DicomMetadataStore';
import metadataProvider from '../../classes/MetadataProvider';
import EVENTS from './EVENTS';
import { compileSplitRules, SplitRuleRunError } from './compileSplitRules';
import type {
  CompiledSplitRules,
  SplitRuleCompileError,
  SplitRuleCustomizationEntry,
} from './compileSplitRules';
import { DisplaySetCatalog, getIdentityKey } from './DisplaySetCatalog';
import { createAbortError, DisplaySetLoads } from './DisplaySetLoads';
import { getDisplaySetDataSource } from './getDisplaySetDataSource';
import { createDefaultDisplaySet } from './createDefaultDisplaySet';
import {
  getDisplaySetReferences,
  isImageDisplaySet,
  canReferenceDisplaySet,
  resolveReferencedDisplaySets,
  referencesOfSeries,
  IMAGE_HANDLER_NAME,
} from './displaySetReferences';
export { isImageDisplaySet } from './displaySetReferences';
import { compare, seriesSortCriteria } from '../../utils/sortStudy';
import { getDateTimeSortKey } from '../../utils/latestInstanceDateTime';

export type DisplaySetSort = {
  sortFn: (a: DisplaySet, b: DisplaySet) => number;
  direction: 'ascending' | 'descending';
};

/**
 * A named display set order:
 * - `default`: the system default order, the `sortingCriteria` customization.
 * - `thumbnailTray`: the thumbnail tray order. The studies are newest first, and
 *   the series of a study follow the sort picked in the study browser.
 */
export type DisplaySetOrder = 'default' | 'thumbnailTray';

type DisplaySetComparator = (a: DisplaySet, b: DisplaySet) => number;

/**
 * The series order once a sort has been picked: the picked sort in the picked
 * direction, with ties broken by the default order. Only the picked sort
 * reverses, so the display sets of one split series keep their default order
 * in both directions. Without a picked sort it is the default order.
 */
export function sortCriteriaFor(
  displaySetSort: DisplaySetSort | null,
  defaultSortCriteria?: DisplaySetComparator
): DisplaySetComparator | undefined {
  if (!displaySetSort) {
    return defaultSortCriteria;
  }
  const sign = displaySetSort.direction === 'descending' ? -1 : 1;
  return (a, b) => sign * displaySetSort.sortFn(a, b) || defaultSortCriteria?.(a, b) || 0;
}

const studyDateTimeKey = (displaySet: DisplaySet) => {
  const instance = displaySet.instance ?? displaySet.instances?.[0];
  return getDateTimeSortKey(instance?.StudyDate, instance?.StudyTime);
};

/**
 * The study order of the thumbnail tray: newest study first. Each study gets one
 * key (its earliest display set date/time), because a derived object of a study
 * can carry another `StudyTime`, and a key per display set would split the study.
 */
function compareTrayStudyFor(displaySets: DisplaySet[]): DisplaySetComparator {
  const studyKeys = new Map<string, string>();
  for (const displaySet of displaySets) {
    const key = studyDateTimeKey(displaySet);
    const known = studyKeys.get(displaySet.StudyInstanceUID);
    // A display set with no date does not make the study the oldest one.
    if (known === undefined || (key && (!known || key < known))) {
      studyKeys.set(displaySet.StudyInstanceUID, key);
    }
  }
  const keyOf = (displaySet: DisplaySet) =>
    studyKeys.get(displaySet.StudyInstanceUID) ?? studyDateTimeKey(displaySet);
  return (a, b) =>
    a.StudyInstanceUID === b.StudyInstanceUID
      ? 0
      : compare(keyOf(b), keyOf(a)) || compare(a.StudyInstanceUID, b.StudyInstanceUID);
}

/**
 * Memoizes compiled split rules by the identity of the `displaySetRules`,
 * `displaySetRuleOrder` and `metadataContext` values. A mode that defines other
 * rules, another order or another context gives a new object, and that object
 * compiles again. `source` stands for the registry and the order together.
 */
const compiledSplitRulesCache = new WeakMap<
  object,
  {
    registry: unknown;
    order: unknown;
    context: unknown;
    compiled: CompiledSplitRules;
    source: object;
  }
>();

/** The cache key of a `displaySetRules` value that is not an object. */
const INVALID_REGISTRY_KEY = {};

/** The handler name of the unsupported display set. */
const UNSUPPORTED_HANDLER_NAME = 'unsupported';

/** The title of the notification that reports a split rule error. */
const SPLIT_RULE_ERROR_TITLE = 'Display set split rules';

/**
 * The split-rule handlers whose display sets each hold one SOP instance: a
 * SEG, RTSTRUCT, parametric map or SR is a display set of its
 * own, with the SOP instance in their identity. A new instance of the series
 * gives a new display set; it never changes what an existing one shows. The
 * rules still decide which instances are of these kinds, and their groups.
 */
export const PER_SOP_INSTANCE_HANDLERS: ReadonlySet<string> = new Set([
  'segmentation',
  'rtStructureSet',
  'parametricMap',
  'structuredReport',
]);

const isPerSopInstanceHandler = (handler: string | undefined): boolean =>
  handler !== undefined && PER_SOP_INSTANCE_HANDLERS.has(handler);

const isId = (value: unknown): value is string => typeof value === 'string' && value.length > 0;

/**
 * Whether a display set that is not an image display set is registered as it
 * is: a display set shown on its own that carries a field a Cornerstone
 * viewport mounts it by - `imageId` (a video, an ECG), `imageIds` (a whole
 * slide), `volumeId` (a loaded parametric map, a computed volume) or
 * `geometryId`. Its handler or its load gives it these fields; the service
 * reads no modality and changes none of them.
 *
 * An overlay is drawn over the display set it references, never mounted by
 * its own id.
 */
function hasOwnMountFields(displaySet: DisplaySet): boolean {
  if (
    displaySet.unsupported ||
    displaySet.isDisplayable === false ||
    displaySet.isOverlayDisplaySet
  ) {
    return false;
  }
  const { imageId, imageIds, volumeId, geometryId } = displaySet;
  return (
    isId(imageId) ||
    (Array.isArray(imageIds) && imageIds.length > 0) ||
    isId(volumeId) ||
    isId(geometryId)
  );
}

/** Whether the image index of the registry can read the image ids of a display set. */
function hasIndexableImageIds(displaySet: DisplaySet): boolean {
  const { imageId, imageIds } = displaySet;
  return (
    (imageId == null || isId(imageId)) &&
    (imageIds == null || (Array.isArray(imageIds) && imageIds.every(isId)))
  );
}

/**
 * The `imageIds` and `volumeId` that the service gave a display set, by
 * display set. A display set whose field still holds the value the service
 * gave gets a new value when it grows; one that another owner set keeps it.
 */
const assignedImageIds = new WeakMap<object, string[]>();
const assignedVolumeIds = new WeakMap<object, string>();

/**
 * A split rule that failed at run time for a study (SP-SAFE-3). While the
 * record exists, the service creates no further display sets for the study.
 */
type SplitRuleFailure = {
  /** The rule registry and order that failed; a different value clears the record. */
  ruleSource: object;
  ruleId?: string;
  field?: string;
  seriesInstanceUID?: string;
  message: string;
};

/**
 * What `createDisplaySetFromGroup` is told about the group it builds.
 */
export type CreateDisplaySetFromGroupContext = {
  /** The source of the series, available before computing image ids. */
  dataSourceName?: string;
  /**
   * Position of the group in the engine's group list for this split. It
   * changes when the series gets a new group: never an identity.
   */
  splitNumber: number;
  /**
   * The host comparator the engine used to order the group (the customization's
   * `compareInstances`). A factory that re-sorts the display set must apply it
   * again, or the re-sort discards the order the engine computed.
   */
  compareInstances?: GroupInstancesOptions['compareInstances'];
};

/**
 * Value shape of the `useMetadataDisplaySet` customization: the
 * `@cornerstonejs/metadata` split rules that make every display set.
 *
 * The split rules are the only way display sets are made. A rule with a
 * `handler` name gives its display sets to the `extendDisplaySet` of the SOP
 * class handler of the mode that declares that name in `handlerNames`. An
 * instance that no rule claims gets no display set (the default order ends
 * with the catch-all `unsupported` rule). A display set of a handler of
 * {@link PER_SOP_INSTANCE_HANDLERS} holds one SOP instance.
 *
 * A rule error stops display set creation:
 *
 * - a rule that does not compile, or an id of the order that is not in the
 *   registry (SP-SAFE-7): no display sets at all - SEG and SR included - while
 *   that registry and order are in effect;
 * - a rule that throws at run time, in the engine or in
 *   `createDisplaySetFromGroup` / `extendInstances` (SP-SAFE-3): no further
 *   display sets for the study. The display sets that exist stay.
 *
 * Either error shows one persistent error notification that names the rule
 * (and the series, for a run-time error).
 */
export type UseMetadataDisplaySetCustomization = {
  /**
   * The rule registry, keyed by rule id. A rule is used only when
   * `displaySetRuleOrder` names it. A customization changes a rule by its id
   * with the immutability-helper commands, and the rule keeps its place.
   * Absent, the `@cornerstonejs/metadata` defaults apply.
   *
   * An entry is a `@cornerstonejs/metadata` raw rule; a raw field can hold a
   * function. A rule that the compiler has already compiled is not a valid
   * entry. Every rule of the order is compiled by `createDisplaySetSplitRules`
   * (see {@link compileSplitRules}), which keeps a function as is. A rule that
   * does not compile is not dropped: it stops display set creation.
   */
  displaySetRules?: Record<string, SplitRuleCustomizationEntry>;
  /**
   * The rule ids in evaluation order; the first rule that matches an instance
   * claims it. A customization adds, removes or replaces an id with
   * `$spliceById`, which takes a rule id as the position. Absent, the
   * `@cornerstonejs/metadata` default order applies.
   */
  displaySetRuleOrder?: string[];
  /**
   * Set by `CustomizationService`: the URL modules that changed this
   * customization and did not apply. Not empty means: create no display sets.
   */
  moduleErrors?: string[];
  /**
   * Named series functions that a context group references with
   * `{ function: '<name>' }`, in addition to the built-in `planeGeometry` and
   * `timeClusters`. Code, supplied by an extension.
   */
  seriesFunctions?: CreateDisplaySetSplitRulesOptions['seriesFunctions'];
  /** Named comparators that a `sortBy` entry references with `{ sortFunction }`. */
  sortFunctions?: CreateDisplaySetSplitRulesOptions['sortFunctions'];
  /**
   * Factory converting a matched instance group into an OHIF display set. A
   * display set with a `handler` name then goes to the `extendDisplaySet` of
   * the SOP class handler of the mode that declares that name. Absent, the
   * service builds a plain display set (see `createDefaultDisplaySet`).
   */
  createDisplaySetFromGroup?: (
    group: InstanceGroup,
    context: CreateDisplaySetFromGroupContext
  ) => DisplaySet | undefined;
  /**
   * The base instance order the engine applies to every rule, before any rule's
   * own `compareInstances`. A whole-list sort, because OHIF's default order is
   * one — `sortImagesByPatientPosition` picks a reference instance and projects
   * onto its normal, which no pairwise comparator expresses.
   *
   * Optional. The display set factory applies OHIF's default order itself (it
   * needs `isReconstructable`, which only exists once the display set is built),
   * so supplying this changes the order of the instances in each group, not
   * which display sets the rules produce: only `groupBy` groups. Unset, the
   * engine's acquisition order applies.
   */
  sortInstances?: GroupInstancesOptions['sortInstances'];
  /**
   * A comparator the engine consults after a rule's own `compareInstances` and
   * before falling back to the base order. Returning 0 declines to have an
   * opinion rather than asserting equality.
   */
  compareInstances?: GroupInstancesOptions['compareInstances'];
};

/** The customization after {@link compileSplitRules}: the rules the engine takes. */
type CompiledSplitConfig = Omit<
  UseMetadataDisplaySetCustomization,
  'displaySetRules' | 'displaySetRuleOrder'
> & {
  splitRules?: SplitRuleSet;
  /** Stands for the registry and the order that the rules came from. */
  splitRulesSource?: object;
  /** The rules that did not compile. Not empty means: create no display sets. */
  compileErrors?: SplitRuleCompileError[];
};

/** The options of {@link DisplaySetService.makeDisplaySets}. */
export type MakeDisplaySetsOptions = {
  /** The input is a list of instance lists. */
  batch?: boolean;
  /** Passed on in the `DISPLAY_SETS_ADDED` event. */
  madeInClient?: boolean;
  /** Fields written onto each new display set. */
  settings?: Record<string, unknown>;
  /**
   * The data source of the instances, part of the identity of their display
   * sets. Absent, the service takes the data source it saw first for the
   * series in this session, else the one `DicomMetadataStore` names for the
   * series, else the active data source.
   */
  dataSourceName?: string;
};

export default class DisplaySetService extends PubSubService {
  public static REGISTRATION = {
    altName: 'DisplaySetService',
    name: 'displaySetService',
    create: ({ servicesManager }) => {
      return new DisplaySetService({ servicesManager });
    },
  };

  /** The rows of the catalog, in the default order. Do not change it. */
  public activeDisplaySets: DisplaySet[] = [];
  public unsupportedSOPClassHandler: string;
  extensionManager: ExtensionManager;
  protected servicesManager?: AppTypes.ServicesManager;

  protected activeDisplaySetsMap = new Map<string, DisplaySet>();

  // Record if the active display sets changed - used to group change events so
  // that fewer events need to be fired when creating multiple display sets
  protected activeDisplaySetsChanged = false;

  /** The sort picked in the study browser; it sets the `thumbnailTray` order only. */
  protected displaySetSort: DisplaySetSort | null = null;

  /** The display set added last; `activeDisplaySets` is in default order, not add order. */
  protected mostRecentDisplaySetUID: string | undefined;

  /**
   * The split rule failures at run time, by StudyInstanceUID (SP-SAFE-3). A
   * study in this map gets no further display sets. A record clears when the
   * registry or the order changes, and on `onModeExit`.
   */
  protected splitRuleFailures = new Map<string, SplitRuleFailure>();

  /**
   * The rule sources whose compile errors this mode already reported,
   * so that the notification shows once and not once per series.
   */
  protected reportedSplitRuleSets = new WeakSet<object>();

  /**
   * The SOP class handler for each split-rule handler name, in the order of
   * the mode's handlers: the first handler that declares a name serves it.
   */
  protected handlersByName = new Map<string, SopClassHandler>();

  /** The handler names with no handler in the mode, warned once each. */
  protected warnedHandlerNames = new Set<string>();

  /** The `metadataContext` value that is the active `@cornerstonejs/metadata` context. */
  protected activeMetadataContext: CreateDisplaySetSplitRulesOptions['context'];

  /** The customization subscriptions of the mode, removed at mode exit. */
  protected customizationSubscriptions: { unsubscribe: () => void }[] = [];

  /**
   * The catalog of the session: every display set, image or not, and the
   * index of their identities. The rows that a viewport mounts by their id
   * are the objects that `displaySetRegistry` holds, and the service is the
   * one that registers them (see {@link _refreshRegistration}); a SOP class
   * handler or a load only gives a row its fields. A registration ends with
   * its row: when the row is removed or replaced, and when the session ends.
   */
  protected catalog = new DisplaySetCatalog();

  /** The loads of the session; see {@link load}. */
  protected loads = new DisplaySetLoads();

  /**
   * Counts the sessions. `init` starts one and `onModeExit` ends it; what an
   * earlier session started does not report into a later one.
   */
  protected session = 0;

  /** The data source of each series, as the session first saw it. */
  protected seriesDataSources = new Map<string, string>();

  /** The series whose instances no rule claimed, warned once each. */
  protected warnedUnmatchedSeries = new Set<string>();

  /** The ids that the service cannot register, warned once each. */
  protected warnedRegistrations = new Set<string>();

  constructor({ servicesManager }: { servicesManager?: AppTypes.ServicesManager } = {}) {
    super(EVENTS);
    this.servicesManager = servicesManager;
    this.unsupportedSOPClassHandler =
      '@ohif/extension-default.sopClassHandlerModule.not-supported-display-sets-handler';
  }

  /**
   * Starts a session: registers the mode's SOP class handlers, in order. The
   * order decides which handler serves a split-rule handler name that two
   * handlers declare. Nothing of an earlier session stays: its display sets
   * leave the catalog and the registry, and its loads are aborted.
   *
   * @throws when the mode lists a missing or invalid SOP class handler.
   */
  public init(extensionManager, SOPClassHandlerIds: string[]): void {
    this._endSession('A new viewer session started.');
    this.extensionManager = extensionManager;
    this.handlersByName = new Map();
    this.warnedHandlerNames.clear();
    for (const id of SOPClassHandlerIds) {
      this._registerHandlerNames(id, extensionManager.getModuleEntry(id));
    }
    this._subscribeToMetadataContext();
  }

  /**
   * Ends the session's display sets: aborts their loads, removes the
   * registration of each row, and empties the catalog. Sends no event.
   *
   * A registration goes when the registry still holds the row's object,
   * whoever registered it, so the session does not rely on the metadata cache
   * being cleared; another object registered under a reused id stays.
   */
  private _endSession(reason: string): void {
    this.session += 1;
    this.loads.abortAll(createAbortError(reason));
    for (const { displaySet } of this.catalog.clear()) {
      this._releaseRow(displaySet);
    }
    this.activeDisplaySets = [];
    this.activeDisplaySetsMap.clear();
    this.activeDisplaySetsChanged = false;
    this.mostRecentDisplaySetUID = undefined;
    this.seriesDataSources.clear();
    this.warnedUnmatchedSeries.clear();
    this.warnedRegistrations.clear();
  }

  /**
   * Makes the `metadataContext` customization the active `@cornerstonejs/metadata`
   * context now, and again each time a customization changes, so that
   * `isImageInstance` and the other code tests read the same lists as the
   * split rules. `onModeExit` removes the subscriptions.
   */
  private _subscribeToMetadataContext(): void {
    this._unsubscribeFromMetadataContext();
    const customizationService = this.servicesManager?.services?.customizationService;
    this._applyMetadataContext();
    if (typeof customizationService?.subscribe !== 'function') {
      return;
    }
    const { EVENTS: CUSTOMIZATION_EVENTS } = customizationService;
    this.customizationSubscriptions = [
      CUSTOMIZATION_EVENTS.MODE_CUSTOMIZATION_MODIFIED,
      CUSTOMIZATION_EVENTS.GLOBAL_CUSTOMIZATION_MODIFIED,
      CUSTOMIZATION_EVENTS.DEFAULT_CUSTOMIZATION_MODIFIED,
    ].map(event => customizationService.subscribe(event, () => this._applyMetadataContext()));
  }

  private _unsubscribeFromMetadataContext(): void {
    this.customizationSubscriptions.forEach(({ unsubscribe }) => unsubscribe());
    this.customizationSubscriptions = [];
  }

  /**
   * Reads the `metadataContext` customization, and sets it as the active
   * `@cornerstonejs/metadata` context when the value changed.
   *
   * @returns the context, which the split rules compile with as well.
   */
  private _applyMetadataContext(): CreateDisplaySetSplitRulesOptions['context'] {
    const context = this.servicesManager?.services?.customizationService?.getCustomization(
      'metadataContext'
    ) as CreateDisplaySetSplitRulesOptions['context'];
    if (context !== this.activeMetadataContext) {
      this.activeMetadataContext = context;
      setMetadataContext(context);
    }
    return context;
  }

  /** Maps each `handlerNames` entry of a handler that no earlier handler took. */
  private _registerHandlerNames(id: string, handler: SopClassHandler | undefined): void {
    if (!handler) {
      const hint =
        id === '@ohif/extension-default.sopClassHandlerModule.stack'
          ? " Use '@ohif/extension-default.sopClassHandlerModule.image' instead."
          : " Check the mode's sopClassHandlers and extension dependencies.";
      throw new Error("DisplaySetService: missing SOP class handler '" + id + "'." + hint);
    }
    if (
      !Array.isArray(handler.handlerNames) ||
      !handler.handlerNames.length ||
      handler.handlerNames.some(name => typeof name !== 'string' || !name.trim())
    ) {
      throw new Error(
        "DisplaySetService: the SOP class handler '" +
          id +
          "' must provide handlerNames (a non-empty list of split rule handler names) and extendDisplaySet."
      );
    }
    if (typeof handler.extendDisplaySet !== 'function') {
      throw new Error(
        `DisplaySetService: the SOP class handler '${id}' declares handlerNames ` +
          `${JSON.stringify(handler.handlerNames)} and has no extendDisplaySet function.`
      );
    }
    for (const name of handler.handlerNames) {
      if (!this.handlersByName.has(name)) {
        this.handlersByName.set(name, handler);
      }
    }
  }

  /**
   * The handler for a split-rule handler name. A name with no handler in the
   * mode gets the unsupported handler, and one console warning for each name.
   */
  private _getHandlerForName(name: string): SopClassHandler | undefined {
    const handler = this.handlersByName.get(name);
    if (handler) {
      return handler;
    }
    if (name !== UNSUPPORTED_HANDLER_NAME && !this.warnedHandlerNames.has(name)) {
      this.warnedHandlerNames.add(name);
      console.warn(
        `DisplaySetService: no SOP class handler of the mode declares the handler name ` +
          `'${name}'; its display sets are unsupported display sets.`
      );
    }
    const unsupported = this.extensionManager?.getModuleEntry(this.unsupportedSOPClassHandler) as
      | SopClassHandler
      | undefined;
    if (unsupported) {
      this._registerHandlerNames(this.unsupportedSOPClassHandler, unsupported);
    }
    return unsupported;
  }

  /**
   * Step 3 of a split-rule display set (SP-PIPE-17): the `extendDisplaySet`
   * of the handler that serves the display set's `handler` name. A display set
   * with no `handler` is an image display set: it gets the step of the `image`
   * handler when the mode declares one, and no step otherwise.
   *
   * @returns false when the handler rejects the display set.
   */
  private _extendWithHandler(
    displaySet: DisplaySet,
    addedInstances?: InstanceMetadata[]
  ): void | boolean {
    const name = displaySet.handler;
    const handler = name
      ? this._getHandlerForName(name)
      : this.handlersByName.get(IMAGE_HANDLER_NAME);
    return handler?.extendDisplaySet(displaySet, {
      addedInstances,
      servicesManager: this.servicesManager,
      extensionManager: this.extensionManager,
    });
  }

  /**
   * Puts a display set in the catalog, or in place of the row of its id, and
   * registers it when a viewport mounts it by its id. A display set that
   * another object replaces leaves the registry, and its load is aborted.
   *
   * @returns false when the display set has no id and is not added.
   */
  private _putRow(
    displaySet: DisplaySet,
    options: { identity?: DisplaySetIdentity; dataSourceName?: string } = {}
  ): boolean {
    const displaySetId = this._normalizeId(displaySet);
    if (!displaySetId) {
      return false;
    }
    const dataSourceName =
      options.dataSourceName ??
      displaySet.dataSourceName ??
      this.catalog.infoOf(displaySetId)?.dataSourceName;
    if (dataSourceName !== undefined) {
      displaySet.dataSourceName = dataSourceName;
    }
    // Capture merge membership at catalog entry, before any consumer can
    // resolve a reference. A later active-source switch cannot widen it.
    const active = this.extensionManager?.getActiveDataSourceDefinition?.();
    const members = active?.configuration?.seriesMerge?.dataSourceNames;
    if (
      dataSourceName &&
      Array.isArray(members) &&
      (dataSourceName === active.sourceName || members.includes(dataSourceName))
    ) {
      displaySet.mergedDataSourceName = active.sourceName;
    } else if (displaySet.mergedDataSourceName) {
      delete displaySet.mergedDataSourceName;
    }
    const previous = this.catalog.put(displaySet, {
      identity: options.identity ?? this._identityFromFields(displaySet, dataSourceName),
      dataSourceName,
    });
    if (previous) {
      this.loads.abort(
        displaySetId,
        createAbortError(`The display set "${displaySetId}" was replaced.`)
      );
      this._releaseRow(previous);
    }
    this._refreshRegistration(displaySet);
    return true;
  }

  /**
   * Keeps `displaySetId` equal to `displaySetInstanceUID`: the id of the
   * display set in the registry and on a viewport mount.
   */
  private _normalizeId(displaySet: DisplaySet): string | undefined {
    const displaySetId = displaySet?.displaySetInstanceUID ?? displaySet?.displaySetId;
    if (typeof displaySetId !== 'string' || !displaySetId) {
      console.error(
        'DisplaySetService: a display set with no displaySetInstanceUID is not added',
        displaySet
      );
      return undefined;
    }
    displaySet.displaySetInstanceUID = displaySetId;
    if (displaySet.displaySetId !== displaySetId) {
      if (displaySet.displaySetId !== undefined) {
        console.warn(
          `DisplaySetService: the display set "${displaySetId}" had the displaySetId ` +
            `"${displaySet.displaySetId}"; its displaySetId is now its displaySetInstanceUID.`
        );
      }
      displaySet.displaySetId = displaySetId;
    }
    return displaySetId;
  }

  /**
   * The identity of a display set that comes back in with its split fields,
   * for example a mode that keeps its display sets over a mode change.
   */
  private _identityFromFields(
    displaySet: DisplaySet,
    dataSourceName: string | undefined
  ): DisplaySetIdentity | undefined {
    const { splitKey, StudyInstanceUID, SeriesInstanceUID } = displaySet;
    if (!splitKey || !StudyInstanceUID || !SeriesInstanceUID || dataSourceName === undefined) {
      return undefined;
    }
    const SOPInstanceUID = isPerSopInstanceHandler(displaySet.handler)
      ? (displaySet.SOPInstanceUID ??
        displaySet.instance?.SOPInstanceUID ??
        displaySet.instances?.[0]?.SOPInstanceUID)
      : undefined;
    return { dataSourceName, StudyInstanceUID, SeriesInstanceUID, splitKey, SOPInstanceUID };
  }

  /**
   * Registers a row of the catalog in `displaySetRegistry` under its id, so
   * that a viewport mounts it by that id. The registry keeps the object
   * itself. The service is the one registration path:
   *
   * - an image display set gets its frame image ids in display order, and
   *   the volume id `${volumeLoaderSchema}:${displaySetId}`;
   * - any other row is registered as it is when its handler or its load gave
   *   it the fields a viewport mounts it by (see {@link hasOwnMountFields}).
   *
   * Called again when the display set grows, is invalidated, or its load
   * ends: the image ids that the service gave are computed again, and the
   * registration is replaced, so the image index of the registry follows the
   * frames.
   *
   * A row that has (or no longer has) nothing to mount leaves the registry.
   * An id under which another owner registered another descriptor is left to
   * that owner.
   */
  private _refreshRegistration(displaySet: DisplaySet): void {
    const displaySetId = displaySet.displaySetInstanceUID;
    const info = this.catalog.infoOf(displaySetId);
    if (!info || this.catalog.get(displaySetId) !== displaySet) {
      return;
    }
    const release = () => {
      if (info.registered) {
        this._unregisterObject(displaySet);
        info.registered = false;
      }
    };
    if (isImageDisplaySet(displaySet)) {
      this._assignImageFields(displaySet);
      if (!displaySet.imageIds?.length) {
        release();
        return;
      }
    } else if (!hasOwnMountFields(displaySet)) {
      release();
      return;
    }
    if (!hasIndexableImageIds(displaySet)) {
      this._warnNotRegistered(
        displaySetId,
        'its imageId or imageIds hold a value that is no image id'
      );
      release();
      return;
    }

    const current = displaySetRegistry.get(displaySetId);
    if (current !== undefined && current !== displaySet) {
      this._warnNotRegistered(
        displaySetId,
        'displaySetRegistry holds another descriptor under its id'
      );
      info.registered = false;
      return;
    }
    displaySetRegistry.add(displaySetId, displaySet);
    info.registered = true;
  }

  /** Warns once for each display set id that the service does not register. */
  private _warnNotRegistered(displaySetId: string, reason: string): void {
    if (this.warnedRegistrations.has(displaySetId)) {
      return;
    }
    this.warnedRegistrations.add(displaySetId);
    console.warn(
      `DisplaySetService: the display set "${displaySetId}" is not registered: ${reason}.`
    );
  }

  /**
   * Gives an image display set the `imageIds` and `volumeId` that the service
   * owns: computed again each time, unless another owner set the field.
   */
  private _assignImageFields(displaySet: DisplaySet): void {
    // The split rules made this display set: its image ids follow its images,
    // whoever wrote the field since.
    const splitMade = !!displaySet.splitKey;
    const ownImageIds =
      splitMade ||
      !(Array.isArray(displaySet.imageIds) && displaySet.imageIds.length) ||
      assignedImageIds.get(displaySet) === displaySet.imageIds;
    if (ownImageIds) {
      const imageIds = this._computeFrameImageIds(displaySet);
      displaySet.imageIds = imageIds;
      assignedImageIds.set(displaySet, imageIds);
    }
    const ownVolumeId =
      splitMade ||
      displaySet.volumeId === undefined ||
      assignedVolumeIds.get(displaySet) === displaySet.volumeId;
    if (ownVolumeId) {
      const { volumeLoaderSchema } = displaySet as { volumeLoaderSchema?: unknown };
      if (typeof volumeLoaderSchema === 'string' && volumeLoaderSchema) {
        displaySet.volumeId = `${volumeLoaderSchema}:${displaySet.displaySetInstanceUID}`;
        assignedVolumeIds.set(displaySet, displaySet.volumeId);
      } else {
        delete displaySet.volumeId;
      }
    }
  }

  private _releaseRow(row: DisplaySet): void {
    const owner = displaySetRegistry.get(row.displaySetInstanceUID);
    const volumeId = assignedVolumeIds.get(row);
    this._unregisterObject(row);
    // The standard image volume uses the display set ID as its cache key.
    // A replacement must not inherit its pixels. Individual frames may be
    // shared by other series and remain subject to normal cache eviction.
    if (volumeId && (!owner || owner === row)) {
      try {
        if (cache.getVolumeLoadObject(volumeId)) {
          cache.removeVolumeLoadObject(volumeId);
        }
      } catch (error) {
        console.warn(`DisplaySetService: could not release volume "${volumeId}"`, error);
      }
    }
    try {
      row.release?.();
    } catch (error) {
      // A faulty extension must not stop other rows from being released.
      console.warn(`DisplaySetService: could not release "${row.displaySetInstanceUID}"`, error);
    }
  }

  /** Removes the registration of a display set, when it still holds that object. */
  private _unregisterObject(displaySet: DisplaySet): void {
    const displaySetId = displaySet.displaySetInstanceUID;
    if (displaySetId && displaySetRegistry.get(displaySetId) === displaySet) {
      displaySetRegistry.remove(displaySetId);
    }
  }

  /**
   * The frame image ids of an image display set, in the order of its images:
   * those of its data source, else the image id of each instance.
   */
  private _computeFrameImageIds(displaySet: DisplaySet): string[] {
    const isImageId = (imageId: unknown): imageId is string =>
      typeof imageId === 'string' && imageId.length > 0;
    const images = (displaySet.images ?? displaySet.instances ?? []) as { imageId?: unknown }[];
    if (!images.length) {
      return [];
    }
    const dataSource = getDisplaySetDataSource(displaySet, this.extensionManager);
    if (displaySet.images?.length && typeof dataSource?.getImageIdsForDisplaySet === 'function') {
      try {
        const imageIds = dataSource.getImageIdsForDisplaySet(displaySet);
        if (Array.isArray(imageIds) && imageIds.length) {
          return imageIds.filter(isImageId);
        }
      } catch (error) {
        console.warn(
          `DisplaySetService: the data source gave no image ids for the display set ` +
            `"${displaySet.displaySetInstanceUID}"`,
          error
        );
      }
    }
    return images.map(image => image?.imageId).filter(isImageId);
  }

  /**
   * The data source of the series of an instance, for the identity of its
   * display sets. A series keeps the data source that the session first saw
   * for it, so its identity does not change when a merge data source names
   * the source later. A caller that names the data source wins.
   */
  private _dataSourceNameFor(instance: InstanceMetadata, explicit?: string): string {
    const { StudyInstanceUID, SeriesInstanceUID } = instance;
    const key = JSON.stringify([StudyInstanceUID, SeriesInstanceUID]);
    const known = this.seriesDataSources.get(key);
    if (explicit) {
      if (known === undefined) {
        this.seriesDataSources.set(key, explicit);
      }
      return explicit;
    }
    if (known !== undefined) {
      return known;
    }
    const series = DicomMetadataStore.getSeries(StudyInstanceUID, SeriesInstanceUID) as
      | { dataSourceName?: string }
      | undefined;
    const name =
      series?.dataSourceName ??
      this.extensionManager?.getActiveDataSourceDefinition?.()?.sourceName ??
      '';
    this.seriesDataSources.set(key, name);
    return name;
  }

  /** Adds display sets of the catalog to the active list, or puts a new object in place. */
  _addActiveDisplaySets(displaySets: DisplaySet[]) {
    const { activeDisplaySetsMap } = this;
    let activeDisplaySets = this.activeDisplaySets;

    for (const displaySet of displaySets) {
      if (!displaySet) {
        continue;
      }
      const displaySetId = displaySet.displaySetInstanceUID;
      const current = activeDisplaySetsMap.get(displaySetId);
      if (current === displaySet) {
        continue;
      }
      // Copy on the first write. A subscriber may still hold the previous list.
      if (activeDisplaySets === this.activeDisplaySets) {
        activeDisplaySets = activeDisplaySets.slice();
      }
      const index = current ? activeDisplaySets.indexOf(current) : -1;
      if (index !== -1) {
        activeDisplaySets[index] = displaySet;
      } else {
        activeDisplaySets.push(displaySet);
        this.mostRecentDisplaySetUID = displaySetId;
      }
      activeDisplaySetsMap.set(displaySetId, displaySet);
      this.activeDisplaySetsChanged = true;
    }
    if (activeDisplaySets !== this.activeDisplaySets) {
      this.activeDisplaySets = activeDisplaySets.sort(this.getSortCriteria('default'));
    }
  }

  /**
   * Sets the handler for unsupported sop classes
   * @param sopClassHandlerUID
   */
  public setUnsuportedSOPClassHandler(sopClassHandler) {
    this.unsupportedSOPClassHandler = sopClassHandler;
  }

  /**
   * Adds display sets that were made elsewhere - a segmentation made in the
   * viewer, a key image stack, the display sets a mode keeps over a mode
   * change. A display set whose id is in the catalog replaces that row. A
   * display set that a viewport mounts by its id is registered in
   * `displaySetRegistry` with the fields it has; no handler step runs again.
   * Its `displaySetId` becomes its `displaySetInstanceUID`.
   *
   * @returns the display sets that were added.
   */
  public addDisplaySets(...displaySets: DisplaySet[]): DisplaySet[] {
    const added = displaySets.filter(displaySet => this._putRow(displaySet));
    // A different object under a client-provided ID starts a new lifetime.
    // Tell panes about the previous owner only once the catalog is consistent.
    const replacedDisplaySetInstanceUIDs: string[] = [];
    for (const row of added) {
      const previous = this.activeDisplaySetsMap.get(row.displaySetInstanceUID);
      if (previous && previous !== row) {
        replacedDisplaySetInstanceUIDs.push(row.displaySetInstanceUID);
      }
    }
    this._addActiveDisplaySets(added);

    // This path publishes the addition directly. Keep the change flag
    // local to the next makeDisplaySets batch.
    this.activeDisplaySetsChanged = false;
    if (!added.length) {
      return added;
    }
    this._broadcastEvent(EVENTS.DISPLAY_SETS_ADDED, {
      displaySetsAdded: added,
      replacedDisplaySetInstanceUIDs,
      options: { madeInClient: (added[0] as { madeInClient?: boolean }).madeInClient },
    });
    return added;
  }

  public getMostRecentDisplaySet(): DisplaySet {
    return this.activeDisplaySetsMap.get(this.mostRecentDisplaySetUID);
  }

  /**
   * The list stays stable between changes. Rows are live display sets shared
   * with the registry. Do not mutate the list. Use `getDisplaySets({ order })`
   * for another order.
   */
  public getActiveDisplaySets(): DisplaySet[] {
    return this.activeDisplaySets;
  }

  /**
   * Gets the set of display sets with this series instance UID
   *
   * <b>WARNING: Do not use this method when you have a referenced series sequence
   * as this method does NOT check sop instances.  Instead, use getDisplaySetsForReference
   * to get those with the correct sop instances in them.</b>
   */
  public getDisplaySetsForSeries = (seriesInstanceUID: string): DisplaySet[] => {
    return this.catalog
      .all()
      .filter(displaySet => displaySet.SeriesInstanceUID === seriesInstanceUID);
  };

  /**
   * Given a reference to a series/sop, returns the set of display sets
   * containing an instance from the references.
   */
  public getDisplaySetsForReferences = (
    references: ReferencedSeriesSequence | ReferencedSeriesSequence[]
  ): DisplaySet[] => {
    const sopsBySeries = new Map<string, Set<string>>();
    const referenceList = Array.isArray(references) ? references : [references];
    for (const seriesReference of referenceList) {
      if (!seriesReference) {
        continue;
      }
      const { SeriesInstanceUID, ReferencedInstanceSequence } = seriesReference;
      const sops = sopsBySeries.get(SeriesInstanceUID) ?? new Set<string>();
      sopsBySeries.set(SeriesInstanceUID, sops);
      const instanceReferences = ReferencedInstanceSequence ?? [];
      for (const sopReference of Array.isArray(instanceReferences)
        ? instanceReferences
        : [instanceReferences]) {
        sops.add(sopReference?.ReferencedSOPInstanceUID);
      }
    }

    return this.catalog.all().filter(displaySet => {
      const sops = sopsBySeries.get(displaySet.SeriesInstanceUID);
      return !!sops && !!displaySet.instances?.some(instance => sops.has(instance.SOPInstanceUID));
    });
  };

  /**
   * Resolves an instance, optionally a one-based frame. Prefer an original
   * split over a composite (key images). Duplicated instances in two data
   * sources or unresolved splits must not depend on catalog insertion order.
   */
  public getDisplaySetForSOPInstanceUID(
    sopInstanceUID: string,
    seriesInstanceUID?: string,
    frameNumber?: number
  ): DisplaySet | undefined {
    if (
      !sopInstanceUID ||
      (frameNumber !== undefined && (!Number.isSafeInteger(frameNumber) || frameNumber < 1))
    ) {
      return undefined;
    }
    const displaySets = seriesInstanceUID
      ? this.getDisplaySetsForSeries(seriesInstanceUID)
      : this.catalog.all();
    const holders = displaySets.filter(displaySet => {
      const instance = displaySet.instances?.find(item => item.SOPInstanceUID === sopInstanceUID);
      if (!instance || frameNumber === undefined) {
        return !!instance;
      }
      const frames = Number(instance.NumberOfFrames ?? 1);
      if (frameNumber > frames || !Number.isSafeInteger(frames)) {
        return false;
      }
      if (frames === 1) {
        return true;
      }
      // A display set can include only some frames of this instance.
      let indexed = false;
      for (const imageId of displaySet.imageIds ?? []) {
        const image = metadataProvider.getUIDsFromImageID(imageId);
        if (image?.SOPInstanceUID !== sopInstanceUID) {
          continue;
        }
        indexed = true;
        if (Number(image.frameNumber ?? 1) === frameNumber) {
          return true;
        }
      }
      // A whole-instance catalog row may not have frame image ids yet.
      return !indexed && !displaySet.imageIds?.length;
    });
    const originals = holders.filter(displaySet => displaySet.splitKey);
    const candidates = originals.length ? originals : holders;
    return candidates.length === 1 ? candidates[0] : undefined;
  }

  /**
   * The display set of an identity (see {@link DisplaySetIdentity}). Without a
   * `dataSourceName`, the one display set of any data source that has the
   * other fields; undefined when there are several.
   */
  public getDisplaySetByIdentity(identity: DisplaySetIdentity): DisplaySet | undefined {
    if (!identity?.splitKey || !identity.StudyInstanceUID || !identity.SeriesInstanceUID) {
      return undefined;
    }
    if (identity.dataSourceName !== undefined) {
      return this.catalog.getByIdentityKey(getIdentityKey(identity));
    }
    const found = this.catalog.findByIdentity(identity);
    return found.length === 1 ? found[0] : undefined;
  }

  /**
   * Refresh the catalog and tell consumers what changed. Use 'pixels' for an
   * in-place write, 'remount' for replacement buffers and 'reload' only when
   * the backing source needs to be read again.
   */
  public notifyDisplaySetUpdated(
    displaySetInstanceUID: string,
    change: DisplaySetUpdate['change']
  ): void {
    const displaySet = this.getDisplaySetByUID(displaySetInstanceUID);

    if (!displaySet) {
      return;
    }
    this._refreshRegistration(displaySet);
    // Metadata can change both the contents of an existing row and its sort keys.
    this.activeDisplaySets = [...this.activeDisplaySets].sort(this.getSortCriteria('default'));

    this._broadcastEvent(EVENTS.DISPLAY_SET_UPDATED, {
      displaySetInstanceUID,
      change,
    } satisfies DisplaySetUpdate);
  }

  /**
   * Removes a display set from the catalog and its registration from the
   * registry (whoever made it, when the registry still holds this object),
   * and aborts its load.
   */
  public deleteDisplaySet(displaySetInstanceUID) {
    if (!displaySetInstanceUID) {
      return;
    }
    const { activeDisplaySets, activeDisplaySetsMap } = this;

    const removed = this.catalog.remove(displaySetInstanceUID);
    if (removed) {
      this.loads.abort(
        displaySetInstanceUID,
        createAbortError(`The display set "${displaySetInstanceUID}" was removed.`)
      );
      this._releaseRow(removed);
    }
    const activeDisplaySetsIndex = activeDisplaySets.findIndex(
      ds => ds.displaySetInstanceUID === displaySetInstanceUID
    );
    if (activeDisplaySetsIndex !== -1) {
      this.activeDisplaySets = activeDisplaySets.filter(
        (_, index) => index !== activeDisplaySetsIndex
      );
    }
    activeDisplaySetsMap.delete(displaySetInstanceUID);

    this._broadcastEvent(EVENTS.DISPLAY_SETS_CHANGED, this.activeDisplaySets);
    this._broadcastEvent(EVENTS.DISPLAY_SETS_REMOVED, {
      displaySetInstanceUIDs: [displaySetInstanceUID],
    });
  }

  /**
   * @param {string} displaySetInstanceUID
   * @returns {object} displaySet
   */
  public getDisplaySetByUID = (displaySetInstanceUid: string): DisplaySet => {
    if (typeof displaySetInstanceUid !== 'string') {
      throw new Error(
        `getDisplaySetByUID: displaySetInstanceUid must be a string, you passed ${displaySetInstanceUid}`
      );
    }

    return this.catalog.get(displaySetInstanceUid);
  };

  /**
   * Loads the data of a display set, for every caller at once:
   *
   * - a display set with no `load` (such as an image series) has
   *   nothing to load: it resolves at once, after making sure that its
   *   registration is in `displaySetRegistry`;
   * - one `displaySet.load({ signal, onProgress })` runs at a time,
   *   and every caller that asks while it runs waits for it and gets its
   *   progress;
   * - when the load ends, the display set is registered with the fields that
   *   the load gave it (a `volumeId`, for example) before its callers hear of
   *   it: a load does not register its display set itself;
   * - a caller whose `signal` aborts gets the signal's reason; the load is
   *   aborted when no caller is left, and the next call starts it again;
   * - a load that fails rejects every caller, and the next call tries again;
   * - when the display set leaves the catalog, or the session ends, the load
   *   is aborted and its callers get an `AbortError`.
   *
   * The data source owns authentication. A load that finishes after an abort
   * never registers its result, even if the id has since been reused.
   *
   * @returns resolves with the display set when its data is loaded.
   */
  public async load(
    displaySetId: string,
    { signal, onProgress }: DisplaySetLoadOptions = {}
  ): Promise<DisplaySet> {
    if (signal?.aborted) {
      throw signal.reason ?? createAbortError('The display set load was cancelled.');
    }
    const displaySet =
      typeof displaySetId === 'string' ? this.catalog.get(displaySetId) : undefined;
    if (!displaySet) {
      throw new Error(`DisplaySetService.load: no display set has the id "${displaySetId}"`);
    }
    // A handler may create a volume keyed by the same ID. Do not start that
    // work when the ID belongs to a different descriptor in the host.
    const registered = this._hasRegistration(displaySet);
    if (typeof displaySet.load !== 'function') {
      if (!registered) {
        this._refreshRegistration(displaySet);
      }
      return displaySet;
    }
    return this.loads.load(
      displaySetId,
      displaySet,
      { signal, onProgress },
      ({ signal: loadSignal, onProgress: reportProgress }) =>
        Promise.resolve(
          displaySet.load({
            signal: loadSignal,
            onProgress: reportProgress,
          })
        ).then(() => {
          // A load that ended for no one registers nothing. The registration
          // also checks that the row is still this object.
          if (!loadSignal.aborted) {
            this._hasRegistration(displaySet);
            this._refreshRegistration(displaySet);
          }
        })
    );
  }

  /**
   * Verify ownership just before a viewport mounts a source or a layer.
   * Cornerstone may have cleared its registry since the row was loaded.
   * Restore that row, but never replace a descriptor from a different owner.
   */
  public requireRegisteredDisplaySet(displaySetId: string): DisplaySet {
    const row = this.catalog.get(displaySetId);
    if (!row) {
      throw new Error(`Display set "${displaySetId}" is no longer in the catalog.`);
    }
    if (!this._hasRegistration(row)) {
      this._refreshRegistration(row);
      if (!this._hasRegistration(row)) {
        throw new Error(`Display set "${displaySetId}" has no mountable descriptor.`);
      }
    }
    return row;
  }

  private _hasRegistration(row: DisplaySet): boolean {
    const id = row.displaySetInstanceUID;
    const registered = displaySetRegistry.get(id);
    if (registered && registered !== row) {
      throw new Error(`Display set "${id}" is already registered by another owner.`);
    }
    return registered === row;
  }

  /**
   * The ids of the display sets that a display set was made from (the source
   * images of a SEG, an RTSTRUCT, an SR, a PMAP, a computed volume):
   *
   * 1. When the display set has `resolveReferences()` and it answers with an
   *    array, that answer, without the ids that are not in the catalog.
   * 2. Else, for a display set that is not an image display set, the
   *    references in the metadata of the instance it shows:
   *    `ReferencedSeriesSequence`, the contour images of an RTSTRUCT and the
   *    evidence of an SR, among the image display sets of the same data
   *    source. A referenced SOP instance that more than one display set
   *    holds, or a whole series that is split into more than one display
   *    set, names none: the service does not guess.
   * 3. Else the `referencedDisplaySetInstanceUID` or `referenceDisplaySetUID`
   *    that its handler set, when it is in the catalog.
   *
   * It answers from what the catalog holds now: a referenced series that has
   * not arrived yet names nothing. Ask again on `DISPLAY_SETS_ADDED`.
   *
   * @throws (rejects) when no display set has the id, and with an
   *   `AbortError` when the display set leaves the catalog or the session
   *   ends while its own `resolveReferences` runs.
   */
  public async resolveReferences(displaySetId: string): Promise<string[]> {
    const displaySet =
      typeof displaySetId === 'string' ? this.catalog.get(displaySetId) : undefined;
    if (!displaySet) {
      throw new Error(
        `DisplaySetService.resolveReferences: no display set has the id "${displaySetId}"`
      );
    }
    const session = this.session;
    if (typeof displaySet.resolveReferences === 'function') {
      const answer = await displaySet.resolveReferences();
      if (session !== this.session || this.catalog.get(displaySetId) !== displaySet) {
        throw createAbortError(
          `The display set "${displaySetId}" left the catalog while its references were resolved.`
        );
      }
      if (Array.isArray(answer)) {
        return this._knownDisplaySetIds(answer, displaySetId);
      }
    }

    if (!isImageDisplaySet(displaySet)) {
      const references = getDisplaySetReferences(displaySet);
      if (references.length) {
        const resolution = resolveReferencedDisplaySets(
          displaySet,
          referencesOfSeries(references),
          this.catalog.all(),
          row => this.catalog.infoOf(row.displaySetInstanceUID)?.dataSourceName
        );
        return resolution.displaySets.map(row => row.displaySetInstanceUID);
      }
    }
    const stated = displaySet as {
      referencedDisplaySetInstanceUID?: unknown;
      referenceDisplaySetUID?: unknown;
    };
    return this._knownDisplaySetIds(
      [stated.referencedDisplaySetInstanceUID, stated.referenceDisplaySetUID],
      displaySetId
    );
  }

  /** The ids of the list that the catalog holds, once each, without `selfId`. */
  private _knownDisplaySetIds(ids: unknown[], selfId: string): string[] {
    const known: string[] = [];
    const self = this.catalog.get(selfId);
    if (!self) {
      return known;
    }
    for (const id of ids) {
      if (typeof id !== 'string' || id === selfId || known.includes(id)) {
        continue;
      }
      const candidate = this.catalog.get(id);
      if (candidate && canReferenceDisplaySet(self, candidate)) {
        known.push(id);
      }
    }
    return known;
  }

  /**
   * Makes the display sets of instances with the split rules, and sends
   * `DISPLAY_SETS_CHANGED` and `DISPLAY_SETS_ADDED`.
   *
   * @param input - the instances, or with `batch` a list of instance lists.
   * @returns the display sets that were added, or undefined when none was.
   */
  makeDisplaySets = (
    input,
    {
      batch = false,
      madeInClient = false,
      settings = {},
      dataSourceName,
    }: MakeDisplaySetsOptions = {}
  ): DisplaySet[] | undefined => {
    if (!input || !input.length) {
      throw new Error('No instances were provided.');
    }

    if (batch && !input[0].length) {
      throw new Error('Batch displaySet creation does not contain array of array of instances.');
    }

    const displaySetsAdded = new Array<DisplaySet>();
    for (const instances of batch ? input : [input]) {
      displaySetsAdded.push(
        ...this.makeDisplaySetForInstances(instances, settings, { dataSourceName })
      );
    }

    const options: { madeInClient?: boolean } = {};

    if (madeInClient) {
      options.madeInClient = true;
    }

    if (this.activeDisplaySetsChanged) {
      this.activeDisplaySetsChanged = false;
      this._broadcastEvent(EVENTS.DISPLAY_SETS_CHANGED, this.activeDisplaySets);
    }
    if (displaySetsAdded.length) {
      // The response from displaySetsAdded will only contain newly added
      // display sets.
      this._broadcastEvent(EVENTS.DISPLAY_SETS_ADDED, {
        displaySetsAdded,
        options,
      });

      return displaySetsAdded;
    }
  };

  /**
   * Ends the session: the service goes back to the initial state, with no
   * display sets. The registration of each display set leaves
   * `displaySetRegistry`, whoever made it, and the loads are aborted. The
   * mode specific onModeExit is called before this method, so a mode that
   * wants to keep its display sets stores them there and adds them again
   * with `addDisplaySets`, which registers them again.
   *
   * It also clears the split rule errors: the next mode starts with no
   * blocked study, and reports a rule set that still has compile errors again.
   * And it sets the `@cornerstonejs/metadata` default context as the active
   * context again.
   */
  public onModeExit(): void {
    this._endSession('The viewer session ended.');
    // A sort picked for one study does not carry over to the next one.
    this.displaySetSort = null;
    this.splitRuleFailures.clear();
    this.reportedSplitRuleSets = new WeakSet();
    this._unsubscribeFromMetadataContext();
    this.activeMetadataContext = undefined;
    setMetadataContext(undefined);
  }

  /**
   * Makes the display sets of instances with the `@cornerstonejs/metadata`
   * split rules of the `useMetadataDisplaySet` customization: the only way
   * display sets are made. A rule error stops display set creation:
   *
   * - a rule set with a compile error creates no display sets (SP-SAFE-7);
   * - a study with a rule that failed at run time gets no further display sets
   *   (SP-SAFE-3).
   *
   * @returns the display sets that were added.
   */
  public makeDisplaySetForInstances(
    instancesSrc: InstanceMetadata[],
    settings: Record<string, unknown> = {},
    { dataSourceName }: { dataSourceName?: string } = {}
  ): DisplaySet[] {
    const splitConfig = this._getMetadataSplitCustomization();
    this._clearStaleSplitRuleFailures(splitConfig.splitRulesSource);
    if (splitConfig.compileErrors?.length) {
      this._reportSplitRuleCompileErrors(splitConfig);
      return [];
    }

    const remaining = this._withoutFailedStudies(instancesSrc);
    if (!remaining.length) {
      return [];
    }
    return this._makeDisplaySetsWithSplitRules(
      remaining,
      splitConfig,
      settings ?? {},
      dataSourceName
    );
  }

  /**
   * Reads the `useMetadataDisplaySet` customization, with its split rules
   * compiled by the `@cornerstonejs/metadata` raw selector compiler (see
   * {@link compileSplitRules}). With no registry or no order, the
   * `@cornerstonejs/metadata` defaults apply. The compile errors come back in
   * `compileErrors`; the caller must not split with an incomplete rule set.
   */
  private _getMetadataSplitCustomization(): CompiledSplitConfig {
    const config = (this.servicesManager?.services?.customizationService?.getCustomization(
      'useMetadataDisplaySet'
    ) ?? {}) as UseMetadataDisplaySetCustomization;
    const {
      displaySetRules: configuredRegistry,
      displaySetRuleOrder: configuredOrder,
      ...rest
    } = config;
    const registry =
      configuredRegistry === undefined
        ? (defaultDisplaySetRules as Record<string, SplitRuleCustomizationEntry>)
        : configuredRegistry;
    const order = configuredOrder === undefined ? defaultDisplaySetRuleOrder : configuredOrder;
    // A registry that is not an object is a compile error, not the defaults (SP-SAFE-7).
    const key = registry && typeof registry === 'object' ? registry : INVALID_REGISTRY_KEY;
    const context = this._applyMetadataContext();
    let cached = compiledSplitRulesCache.get(key);
    if (
      !cached ||
      cached.registry !== registry ||
      cached.order !== order ||
      cached.context !== context
    ) {
      const sameSource = cached?.registry === registry && cached?.order === order;
      cached = {
        registry,
        order,
        context,
        compiled: compileSplitRules(registry, order, {
          context,
          seriesFunctions: config.seriesFunctions,
          sortFunctions: config.sortFunctions,
        }),
        // A new context compiles again, but it is the same rule source.
        source: sameSource ? cached.source : { registry, order },
      };
      compiledSplitRulesCache.set(key, cached);
    }
    const { moduleErrors = [], ...settings } = rest;
    return {
      ...settings,
      splitRules: cached.compiled.rules,
      splitRulesSource: cached.source,
      compileErrors: [...cached.compiled.errors, ...moduleErrors.map(message => ({ message }))],
    };
  }

  /**
   * Shows the compile errors of a rule set, once for each rule source
   * in a mode (SP-SAFE-7, SP-PIPE-13). The message names every rule that
   * failed, because {@link compileSplitRules} compiles each rule alone.
   */
  private _reportSplitRuleCompileErrors(config: CompiledSplitConfig): void {
    const source = config.splitRulesSource;
    if (!source || this.reportedSplitRuleSets.has(source)) {
      return;
    }
    this.reportedSplitRuleSets.add(source);
    const details = config.compileErrors
      .map(({ ruleId, message }) => (ruleId === undefined ? message : `'${ruleId}': ${message}`))
      .join('; ');
    const ruleIds = config.compileErrors
      .map(({ ruleId }) => ruleId)
      .filter(ruleId => ruleId !== undefined);
    const names = ruleIds.length
      ? `${ruleIds.length === 1 ? 'split rule' : 'split rules'} ${ruleIds
          .map(ruleId => `'${ruleId}'`)
          .join(', ')} ${ruleIds.length === 1 ? 'has an error' : 'have errors'}`
      : 'split rules have an error';
    const message =
      `No display sets were created, because the useMetadataDisplaySet ${names}. ` +
      `Correct or remove the rule, then load the study again. ${details}`;
    console.error(`DisplaySetService: ${message}`, config.compileErrors);
    this._showSplitRuleError(message);
  }

  /**
   * Records a split rule failure at run time for the study of the series, and
   * shows it once (SP-SAFE-3, SP-PIPE-9). The study then gets no further
   * display sets; the display sets that exist stay (SP-DET-3).
   *
   * @param failedRuleId - the rule of the group that the service placed when
   *   the error happened, for an error that does not name its rule itself.
   * @param failedStep - the service step that failed, for the same case.
   */
  private _recordSplitRuleFailure(
    seriesInstances: InstanceMetadata[],
    config: CompiledSplitConfig,
    error: unknown,
    failedRuleId?: string,
    failedStep?: string
  ): void {
    const { StudyInstanceUID, SeriesInstanceUID } = seriesInstances[0] ?? {};
    if (this.splitRuleFailures.has(StudyInstanceUID)) {
      return;
    }
    const named = error instanceof SplitRuleRunError;
    const ruleId = named ? error.ruleId : failedRuleId;
    const field = named ? error.field : failedStep;
    const reason = named
      ? error.cause instanceof Error
        ? error.cause.message
        : String(error.cause)
      : error instanceof Error
        ? error.message
        : String(error);
    const where = ruleId
      ? `The split rule '${ruleId}' failed${field ? ` in '${field}'` : ''}`
      : `The split rules failed${field ? ` in '${field}'` : ''}`;
    const message =
      `${where} for series ${SeriesInstanceUID}: ${reason}. ` +
      `No further display sets are created for study ${StudyInstanceUID}.`;
    this.splitRuleFailures.set(StudyInstanceUID, {
      ruleSource: config.splitRulesSource,
      ruleId,
      field,
      seriesInstanceUID: SeriesInstanceUID,
      message,
    });
    console.error(`DisplaySetService: ${message}`, error);
    this._showSplitRuleError(message);
  }

  /**
   * Removes the run-time failures of a rule set that is no longer in effect:
   * the corrected rules get a new chance for the study.
   */
  private _clearStaleSplitRuleFailures(currentSource: object | undefined): void {
    for (const [studyInstanceUID, failure] of this.splitRuleFailures) {
      if (failure.ruleSource !== currentSource) {
        this.splitRuleFailures.delete(studyInstanceUID);
      }
    }
  }

  /** The instances whose study has no split rule failure. */
  private _withoutFailedStudies(instances: InstanceMetadata[]): InstanceMetadata[] {
    if (!instances?.length || !this.splitRuleFailures.size) {
      return instances ?? [];
    }
    return instances.filter(instance => !this.splitRuleFailures.has(instance.StudyInstanceUID));
  }

  /**
   * Shows a split rule error that stays on screen until the user closes it.
   * The notification service is absent in some unit tests.
   */
  private _showSplitRuleError(message: string): void {
    this.servicesManager?.services?.uiNotificationService?.show({
      title: SPLIT_RULE_ERROR_TITLE,
      message,
      type: 'error',
      // Sonner keeps a toast with an infinite duration until the user closes it.
      duration: Infinity,
      autoClose: false,
      // The service shows each failure once; do not let the provider hide it.
      allowDuplicates: true,
    });
  }

  /**
   * Splits `instancesSrc` into display sets using the split rules, reconciling
   * with display sets created by earlier calls for the same series.
   *
   * **Existing display sets only grow.** An instance that already has a display
   * set stays in it. A later call - with new instances, or after the rules
   * changed - only places the instances that are new to the series:
   *
   * - into the existing display set that holds the other instances of their
   *   group (via its `extendInstances` attribute), else the one with their
   *   group's identity; that display set is registered again and invalidated;
   * - otherwise into a new display set of their own.
   *
   * So the result can differ from a split of the complete series from the
   * start: for example a late image that joins two time sweeps goes into the
   * display set of its own group, and the display set of the other sweep keeps
   * its instances. Repeated calls with the same instances add nothing.
   *
   * A group of a handler of {@link PER_SOP_INSTANCE_HANDLERS} never grows: each
   * of its SOP instances is a display set of its own.
   *
   * Splitting is performed one series at a time: the splitter is handed a
   * whole series so rules can aggregate series-level facts, and both the
   * identity and the rules' `series()` facts are series-scoped.
   *
   * ### Identity
   *
   * The identity of a display set is its data source, its study and series,
   * and the split key of its group, which is the rule id and the rule's
   * `groupBy` values; plus the SOP instance for a display set per SOP
   * instance. It holds no position: `splitNumber` is only an index into the
   * engine's group list and shifts when a new group appears.
   *
   * ### A rule that fails at run time
   *
   * When a rule throws for a series - in the engine, or in the display set
   * factory, which calls the rule's `customAttributes` - the service records
   * the failure for the study and shows it (see {@link _recordSplitRuleFailure});
   * the later series of the study in this call, and its later calls, create
   * no display sets. The display sets that exist stay, including those the
   * failing series created before the error.
   *
   * @returns the newly created display sets.
   */
  private _makeDisplaySetsWithSplitRules(
    instancesSrc: InstanceMetadata[],
    config: CompiledSplitConfig,
    settings: Record<string, unknown>,
    dataSourceName: string | undefined
  ): DisplaySet[] {
    const bySeries = new Map<string, InstanceMetadata[]>();
    for (const instance of instancesSrc) {
      const key = JSON.stringify([instance.StudyInstanceUID, instance.SeriesInstanceUID]);
      const series = bySeries.get(key);
      if (series) {
        series.push(instance);
      } else {
        bySeries.set(key, [instance]);
      }
    }

    const displaySets: DisplaySet[] = [];
    for (const seriesInstances of bySeries.values()) {
      if (this.splitRuleFailures.has(seriesInstances[0].StudyInstanceUID)) {
        // An earlier series of this call failed: no further display sets.
        continue;
      }
      displaySets.push(
        ...this._splitSeriesIntoDisplaySets(seriesInstances, config, settings, dataSourceName)
      );
    }
    return displaySets;
  }

  /**
   * Splits the instances of a SINGLE series. See
   * {@link _makeDisplaySetsWithSplitRules} for the reconciliation semantics,
   * and for what happens when a rule fails.
   */
  private _splitSeriesIntoDisplaySets(
    instancesSrc: InstanceMetadata[],
    config: CompiledSplitConfig,
    settings: Record<string, unknown>,
    dataSourceName: string | undefined
  ): DisplaySet[] {
    const added: DisplaySet[] = [];
    // The group and the step in progress, to name the rule of an error that
    // the display set factory throws without a rule name.
    let currentRuleId: string | undefined;
    let currentStep: string | undefined;
    try {
      const unmatched = this._placeSeriesGroups(
        instancesSrc,
        config,
        settings,
        added,
        (ruleId, step) => {
          currentRuleId = ruleId;
          currentStep = step;
        },
        dataSourceName
      );
      this._warnUnmatched(instancesSrc[0], unmatched.length);
    } catch (error) {
      // The display sets made before the error stay.
      this._recordSplitRuleFailure(instancesSrc, config, error, currentRuleId, currentStep);
    }
    return added;
  }

  /**
   * The body of {@link _splitSeriesIntoDisplaySets}: groups the series, and
   * places each group. It pushes each new display set into `added` as soon as
   * the service stores it, so the caller keeps them when a later group throws.
   * `onStep` receives the rule and the service step before each factory call.
   *
   * @returns the instances that no rule claimed and no display set holds.
   */
  private _placeSeriesGroups(
    instancesSrc: InstanceMetadata[],
    config: CompiledSplitConfig,
    settings: Record<string, unknown>,
    added: DisplaySet[],
    onStep: (ruleId: string | undefined, step: string | undefined) => void,
    explicitDataSourceName: string | undefined
  ): InstanceMetadata[] {
    const unmatched: InstanceMetadata[] = [];
    const groups: InstanceGroup[] = groupInstancesBySplitRules(
      instancesSrc as unknown as NaturalizedInstance[],
      config.splitRules,
      instance => unmatched.push(instance as unknown as InstanceMetadata),
      // Ordering the engine applies to the instances of every group. Optional:
      // with neither supplied the engine's own acquisition order applies.
      {
        sortInstances: config.sortInstances,
        compareInstances: config.compareInstances,
      }
    );

    const [first] = instancesSrc;
    const { StudyInstanceUID, SeriesInstanceUID } = first;
    const dataSourceName = this._dataSourceNameFor(first, explicitDataSourceName);
    const uidOf = (instance: { SOPInstanceUID?: string }) => instance.SOPInstanceUID;

    // Where each instance already lives. An instance never moves: a re-split
    // only places the instances that are new to the series. The display sets
    // of the same series from another data source are another identity.
    const homeOf = new Map<string, DisplaySet>();
    const taken = new Set<string>();
    for (const displaySet of this.catalog.all()) {
      if (
        displaySet.SeriesInstanceUID !== SeriesInstanceUID ||
        (displaySet.StudyInstanceUID && displaySet.StudyInstanceUID !== StudyInstanceUID)
      ) {
        continue;
      }
      const rowSource = this.catalog.infoOf(displaySet.displaySetInstanceUID)?.dataSourceName;
      if (rowSource !== undefined && rowSource !== dataSourceName) {
        continue;
      }
      for (const instance of displaySet.instances ?? []) {
        const uid = uidOf(instance);
        if (!displaySet.splitKey) {
          taken.add(uid);
        } else if (!homeOf.has(uid)) {
          homeOf.set(uid, displaySet);
        }
      }
    }
    const isNew = (instance: InstanceMetadata) =>
      !homeOf.has(uidOf(instance)) && !taken.has(uidOf(instance));
    const identityOf = (group: InstanceGroup, SOPInstanceUID?: string): DisplaySetIdentity => ({
      dataSourceName,
      StudyInstanceUID,
      SeriesInstanceUID,
      splitKey: group.splitKey,
      SOPInstanceUID,
    });

    groups.forEach((group, splitNumber) => {
      const groupInstances = group.instances as unknown as InstanceMetadata[];
      const newInstances = groupInstances.filter(isNew);

      if (!newInstances.length) {
        // Idempotent re-run: every instance already has a display set.
        const homes = new Set(groupInstances.map(instance => homeOf.get(uidOf(instance))));
        homes.delete(undefined);
        this._addActiveDisplaySets([...homes]);
        return;
      }

      if (isPerSopInstanceHandler(group.matchedRule.handler)) {
        // One display set for each stored object, which a later object of the
        // series never changes.
        for (const instance of newInstances) {
          const identity = identityOf(group, uidOf(instance));
          const home =
            this.catalog.getByIdentityKey(getIdentityKey(identity)) ??
            this._createSplitDisplaySet(
              { ...group, instances: [instance] as unknown as NaturalizedInstance[] },
              { splitNumber, config, settings, onStep, identity, added }
            );
          if (home) {
            homeOf.set(uidOf(instance), home);
          }
        }
        return;
      }

      // The display set that already holds the group's other instances, else
      // the one with the group's identity (a caller that passed only the new
      // instances). Either way the existing display set only grows.
      const identity = identityOf(group);
      const target =
        groupInstances.map(instance => homeOf.get(uidOf(instance))).find(Boolean) ??
        this.catalog.getByIdentityKey(getIdentityKey(identity));
      onStep(group.matchedRule.id, 'extendInstances');
      let home = target && this._extendSplitDisplaySet(target, newInstances, group, config);

      if (!home) {
        // No display set to extend: the new instances form a display set of
        // their own. The group's older instances stay where they are.
        home = this._createSplitDisplaySet(
          { ...group, instances: newInstances as unknown as NaturalizedInstance[] },
          { splitNumber, config, settings, onStep, identity, added }
        );
        if (!home) {
          return;
        }
      }
      newInstances.forEach(instance => homeOf.set(uidOf(instance), home));
    });

    // An instance that already has a display set stays there, even when the
    // rules no longer match it.
    return unmatched.filter(instance => isNew(instance));
  }

  /**
   * Builds the display set of a group (steps 1 and 2 in the factory, step 3
   * here), puts it in the catalog with its identity, and registers it.
   *
   * @returns undefined when the factory gives nothing or the handler rejects it.
   */
  private _createSplitDisplaySet(
    group: InstanceGroup,
    {
      splitNumber,
      config,
      settings,
      onStep,
      identity,
      added,
    }: {
      splitNumber: number;
      config: CompiledSplitConfig;
      settings: Record<string, unknown>;
      onStep: (ruleId: string | undefined, step: string | undefined) => void;
      identity: DisplaySetIdentity;
      added: DisplaySet[];
    }
  ): DisplaySet | undefined {
    onStep(group.matchedRule.id, 'createDisplaySetFromGroup');
    const createDisplaySet = config.createDisplaySetFromGroup ?? createDefaultDisplaySet;
    const displaySet = createDisplaySet(group, {
      dataSourceName: identity.dataSourceName,
      splitNumber,
      compareInstances: config.compareInstances,
    });
    if (!displaySet) {
      return undefined;
    }
    // Custom factories may only construct the row. Handlers still need its owner.
    displaySet.dataSourceName = identity.dataSourceName;
    onStep(group.matchedRule.id, 'extendDisplaySet');
    if (this._extendWithHandler(displaySet) === false) {
      // The handler cannot show it.
      return undefined;
    }
    // applying hp-defined viewport settings to the displaysets
    Object.keys(settings).forEach(key => {
      displaySet[key] = settings[key];
    });
    if (!this._putRow(displaySet, { identity, dataSourceName: identity.dataSourceName })) {
      return undefined;
    }
    this._addActiveDisplaySets([displaySet]);
    added.push(displaySet);
    return displaySet;
  }

  /**
   * Adds new instances to an existing split-rule display set, through its
   * `extendInstances` hook, then the handler step with the new instances as
   * `addedInstances`; registers it again and publishes the change.
   *
   * The series context of the re-split goes with the instances. Every rule of
   * the split shares one context, so the context fits the display set even
   * when another rule placed the new instances.
   *
   * @returns the display set, or undefined when it has no `extendInstances`
   *   hook or the hook declines the instances.
   */
  private _extendSplitDisplaySet(
    displaySet: DisplaySet,
    newInstances: InstanceMetadata[],
    group: InstanceGroup,
    config: CompiledSplitConfig
  ): DisplaySet | undefined {
    const updated = displaySet.extendInstances?.(
      newInstances,
      {
        series: group.series,
        compareInstances: config.compareInstances,
      },
      this
    );
    if (!updated) {
      return undefined;
    }
    this._extendWithHandler(updated, newInstances);
    this.activeDisplaySetsChanged = true;
    if (this.catalog.get(updated.displaySetInstanceUID) !== updated) {
      // The hook gave another object: it takes the row and the identity.
      const info = this.catalog.infoOf(displaySet.displaySetInstanceUID);
      const sameId = updated.displaySetInstanceUID === displaySet.displaySetInstanceUID;
      this._putRow(updated, {
        identity: sameId ? info?.identity : undefined,
        dataSourceName: info?.dataSourceName,
      });
    }
    this._addActiveDisplaySets([updated]);
    this.notifyDisplaySetUpdated(updated.displaySetInstanceUID, 'reload');
    return updated;
  }

  /** Warns once for each series whose instances no rule claimed. */
  private _warnUnmatched(instance: InstanceMetadata, count: number): void {
    if (!count) {
      return;
    }
    const key = JSON.stringify([instance.StudyInstanceUID, instance.SeriesInstanceUID]);
    if (this.warnedUnmatchedSeries.has(key)) {
      return;
    }
    this.warnedUnmatchedSeries.add(key);
    console.warn(
      `DisplaySetService: ${count} instance(s) of series ${instance.SeriesInstanceUID} ` +
        `match no split rule and get no display set. The default rule order ends with ` +
        `the 'unsupported' rule, which lists such instances.`
    );
  }

  /** Select a snapshot of the active display sets in their default order. */
  public getDisplaySetsBy(predicate: (displaySet: DisplaySet) => boolean): DisplaySet[] {
    return this.activeDisplaySets.filter(predicate);
  }

  /**
   * Sets the series sort of the thumbnail tray (the `thumbnailTray` order).
   * It does not change `activeDisplaySets`, which keeps the default order, so
   * the hanging protocols and the other users of the default order see no
   * change. Ties under `sortFn` keep the default order.
   *
   * @param sortFn compares two display sets, ascending; returns 0 on a tie
   * @param direction `descending` reverses `sortFn`, but not the default order
   *    that breaks its ties
   * @param suppressEvent true to send no `DISPLAY_SET_ORDER_CHANGED` and no
   *    `DISPLAY_SETS_CHANGED`
   */
  public sortDisplaySets(
    sortFn: (a: DisplaySet, b: DisplaySet) => number,
    direction: 'ascending' | 'descending' = 'ascending',
    suppressEvent = false
  ): void {
    this.displaySetSort = { sortFn, direction };
    if (!suppressEvent) {
      // Consumers of this snapshot can also be reading the thumbnail tray order.
      this.activeDisplaySets = this.activeDisplaySets.slice();
      this._broadcastEvent(EVENTS.DISPLAY_SET_ORDER_CHANGED, { order: 'thumbnailTray' });
      this._broadcastEvent(EVENTS.DISPLAY_SETS_CHANGED, this.activeDisplaySets);
    }
  }

  /**
   * @returns the sort last applied with sortDisplaySets, or null while the
   *    thumbnail tray uses the default order.
   */
  public getDisplaySetSort(): DisplaySetSort | null {
    return this.displaySetSort;
  }

  /**
   * @returns the comparator of the named order. `default` is the
   *    `sortingCriteria` customization (or `seriesSortCriteria.default` without
   *    one). `thumbnailTray` orders the studies newest first, then applies the
   *    picked sort with the default order as the tie-break.
   */
  public getSortCriteria(order: DisplaySetOrder = 'default'): DisplaySetComparator {
    const defaultSortCriteria: DisplaySetComparator =
      this.servicesManager?.services?.customizationService?.getCustomization('sortingCriteria') ??
      seriesSortCriteria.default;
    if (order === 'default') {
      return defaultSortCriteria;
    }
    const seriesCriteria = sortCriteriaFor(this.displaySetSort, defaultSortCriteria);
    const compareStudy = compareTrayStudyFor(this.activeDisplaySets);
    return (a, b) => compareStudy(a, b) || seriesCriteria(a, b);
  }

  /**
   * @returns a new array of the active display sets in the named order. The
   *    caller can sort or change the array; the store does not change.
   */
  public getDisplaySets({ order = 'default' }: { order?: DisplaySetOrder } = {}): DisplaySet[] {
    return [...this.activeDisplaySets].sort(this.getSortCriteria(order));
  }
}
