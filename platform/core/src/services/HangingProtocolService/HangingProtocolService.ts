import cloneDeep from 'lodash.clonedeep';

import { PubSubService } from '../_shared/pubSubServiceInterface';
import sortBy from '../../utils/sortBy';
import ProtocolEngine from './ProtocolEngine';
import ProtocolHistory from './ProtocolHistory';
import type { GridViewport } from '../../types/ViewportGridType';
import { StudyMetadata } from '../../types/StudyMetadata';
import type { DisplaySet } from '../../types/DisplaySet';
import { CommandsManager } from '../../classes';
import * as HangingProtocol from '../../types/HangingProtocol';
import { isDisplaySetFromUrl, sopInstanceLocation } from './custom-attribute/isDisplaySetFromUrl';
import numberOfDisplaySetsWithImages from './custom-attribute/numberOfDisplaySetsWithImages';
import seriesDescriptionsFromDisplaySets from './custom-attribute/seriesDescriptionsFromDisplaySets';
import uuidv4 from '../../utils/uuidv4';
import { getUniqueAttributeFromList } from './lib/getUniqueAttributeFromList';
import { hpLog } from '../../logging';

type Protocol = HangingProtocol.Protocol | HangingProtocol.ProtocolGenerator;

const DEFAULT_VIEWPORT_OPTIONS: HangingProtocol.ViewportOptions = {
  toolGroupId: 'default',
  viewportType: 'planar',
};

export default class HangingProtocolService extends PubSubService {
  static EVENTS = {
    // The PROTOCOL_CHANGED event is fired when the protocol changes
    // and should be immediately applied
    PROTOCOL_CHANGED: 'event::hanging_protocol_changed',
    // The PROTOCOL_RESTORED event is fired instead of a changed event to indicate
    // that an earlier state has been restored as part of a state update, but
    // is not being directly re-applied, but just restored.
    PROTOCOL_RESTORED: 'event::hanging_protocol_restore',
    // Fired when the stages within the current protocol are known to have
    // the status set - that is, they are activated (or deactivated).
    STAGE_ACTIVATION: 'event::hanging_protocol_stage_activation',
  };

  public static REGISTRATION = {
    name: 'hangingProtocolService',
    altName: 'HangingProtocolService',
    create: ({ configuration = {}, commandsManager, servicesManager }) => {
      return new HangingProtocolService(commandsManager, servicesManager);
    },
  };

  private history: ProtocolHistory;
  studies: StudyMetadata[];
  // stores all the protocols (object or function that returns an object) in a map
  protocols: Map<string, Protocol>;
  // Contains the list of currently active keys
  activeProtocolIds: string[];
  // the current protocol that is being applied to the viewports in object format
  protocol: HangingProtocol.Protocol;
  // The version of the protocol that must not be modified with customizations
  // if it was defined in the protocol definition. This is a copy of the protocol
  // that is used to recompute the computedOptions when necessary as we override
  // the computedOptions in the protocol object itself.
  _originalProtocol: HangingProtocol.Protocol;

  stageIndex = 0;
  _commandsManager: CommandsManager;
  _servicesManager: AppTypes.ServicesManager;
  protocolEngine: ProtocolEngine;
  customViewportSettings = [];
  displaySets: DisplaySet[] = [];
  private fixedDisplaySets?: DisplaySet[];
  activeStudy: StudyMetadata;
  /** @deprecated Set the level of the `ohif.core.services.HangingProtocolService` logger. */
  debugLogging: false;

  customAttributeRetrievalCallbacks = {
    NumberOfStudyRelatedSeries: {
      name: 'The number of series in the study',
      callback: metadata => metadata.NumberOfStudyRelatedSeries ?? metadata.series?.length,
    },
    NumberOfSeriesRelatedInstances: {
      name: 'The number of instances in the display set',
      callback: metadata => metadata.numImageFrames,
    },
    ModalitiesInStudy: {
      name: 'Gets the array of the modalities for the series',
      callback: metadata => {
        if (metadata.ModalitiesInStudy?.length > 0) {
          return metadata.ModalitiesInStudy;
        }
        if (Array.isArray(metadata.series)) {
          return getUniqueAttributeFromList(metadata.series, 'Modality');
        }
        return [];
      },
    },
    isReconstructable: {
      name: 'Checks if the display set is reconstructable',
      // we can add more advanced checking here
      callback: displaySet => displaySet.isReconstructable ?? false,
    },
    isDisplaySetFromUrl: {
      name: 'Checks if the display set is as specified in the URL',
      callback: isDisplaySetFromUrl,
    },
    sopInstanceLocation: {
      name: 'Gets the position of the specified sop instance',
      callback: sopInstanceLocation,
    },
    seriesDescriptions: {
      name: 'seriesDescriptions',
      description: 'List of Series Descriptions',
      callback: seriesDescriptionsFromDisplaySets,
    },
    numberOfDisplaySetsWithImages: {
      name: 'numberOfDisplaySetsWithImages',
      description: 'Number of displays sets with images',
      callback: numberOfDisplaySetsWithImages,
    },
  };
  listeners = {};

  /**
   * displaySetMatchDetails = <displaySetId, match>
   * DisplaySetId is the id defined in the hangingProtocol object itself
   * and match is an object that contains information about
   */
  displaySetMatchDetails: Map<
    string, // protocol displaySetId in the displayset selector
    HangingProtocol.DisplaySetMatchDetails
  > = new Map();

  /**
   * An array that contains for each viewport (viewportId) specified in the
   * hanging protocol, an object of the form
   */
  viewportMatchDetails: Map<
    string, // viewportId
    HangingProtocol.ViewportMatchDetails
  > = new Map();

  constructor(commandsManager: CommandsManager, servicesManager: AppTypes.ServicesManager) {
    super(HangingProtocolService.EVENTS);
    this._commandsManager = commandsManager;
    this._servicesManager = servicesManager;
    this.protocols = new Map();
    this.reset();
  }

  public destroy(): void {
    this.reset();
    this.protocols = new Map();
  }

  public reset(): void {
    this.history = new ProtocolHistory();
    this.activeStudy = undefined;
    this.displaySets = [];
    this.fixedDisplaySets = undefined;
    this._originalProtocol = undefined;
    this.studies = [];
    this.viewportMatchDetails = new Map();
    this.displaySetMatchDetails = new Map();
    this.protocol = undefined;
    this.stageIndex = undefined;
    this.protocolEngine = undefined;
  }

  /** Leave the hanging protocol in the initialized state */
  public onModeEnter(): void {
    this.reset();
  }

  public onModeExit(): void {
    this.reset();
  }

  /**
   * Gets the active protocol information directly, including the direct
   * protocol, stage and active study objects.
   * Should NOT be stored longer term as the protocol
   * object can change internally or be regenerated.
   * Can be used to store the state to recover from exceptions.
   *
   * @returns protocol, stage, activeStudy
   */
  public getActiveProtocol(): {
    protocol: HangingProtocol.Protocol;
    _originalProtocol: HangingProtocol.Protocol;
    stage: HangingProtocol.ProtocolStage;
    stageIndex: number;
    activeStudy?: StudyMetadata;
    viewportMatchDetails: Map<string, HangingProtocol.ViewportMatchDetails>;
    displaySetMatchDetails: Map<string, HangingProtocol.DisplaySetMatchDetails>;
  } {
    return {
      protocol: this.protocol,
      _originalProtocol: this._originalProtocol,
      stage: this.protocol?.stages?.[this.stageIndex],
      stageIndex: this.stageIndex,
      activeStudy: this.activeStudy,
      viewportMatchDetails: this.viewportMatchDetails,
      displaySetMatchDetails: this.displaySetMatchDetails,
    };
  }

  /** Gets the hanging protocol state information, which is a storable
   * state information for the hanging protocol consisting of the:
   * protocolId, stageIndex, stageId and activeStudyUID
   */
  public getState(): HangingProtocol.HPInfo {
    if (!this.protocol) {
      return;
    }
    return {
      protocolId: this.protocol.id,
      stageIndex: this.stageIndex,
      stageId: this.protocol.stages[this.stageIndex].id,
      activeStudyUID: this.activeStudy?.StudyInstanceUID,
    };
  }

  /**
   * Filters the series required for running a hanging protocol.
   *
   * This can be extended in the future with more complex selection rules e.g.
   * N series of a given type, and M of a different type, such as all CT series,
   * and all SR, and then everything else.
   *
   * @param protocolId - The ID of the hanging protocol.
   * @param seriesPromises - An array of promises representing the series.
   * @returns An object containing the required series and the remaining series.
   */
  public filterSeriesRequiredForRun(protocolId, seriesPromises) {
    if (Array.isArray(protocolId)) {
      protocolId = protocolId[0];
    }
    const minSeriesLoadedToRunHP =
      this.getProtocolById(protocolId)?.hpInitiationCriteria?.minSeriesLoaded ||
      seriesPromises.length;
    const requiredSeries = seriesPromises.slice(0, minSeriesLoadedToRunHP);
    const remaining = seriesPromises.slice(minSeriesLoadedToRunHP);
    return {
      requiredSeries,
      remaining,
    };
  }

  /** Gets the protocol with id 'default' */
  public getDefaultProtocol(): HangingProtocol.Protocol {
    return this.getProtocolById('default');
  }

  /** The default protocol, for a grid that works without one too. */
  private _findDefaultProtocol(): HangingProtocol.Protocol | undefined {
    try {
      return this.getDefaultProtocol();
    } catch (error) {
      hpLog.warn('New viewports stay empty without a default protocol', error);
    }
  }

  /** Gets the viewport match details.
   * @deprecated because this method is expected to go away as the HP service
   *    becomes more stateless.
   */
  public getMatchDetails(): HangingProtocol.HangingProtocolMatchDetails {
    return {
      viewportMatchDetails: this.viewportMatchDetails,
      displaySetMatchDetails: this.displaySetMatchDetails,
    };
  }

  /**
   * It loops over the protocols map object, and checks whether the protocol
   * is a function, if so, it executes it and returns the result as a protocol object
   * otherwise it returns the protocol object itself
   *
   * @returns all the hanging protocol registered in the HangingProtocolService
   */
  public getProtocols(): HangingProtocol.Protocol[] {
    // this.protocols is a map of protocols with the protocol id as the key
    // and the protocol or a function that returns a protocol as the value
    const protocols = [];
    const keys = this.activeProtocolIds || this.protocols.keys();
    for (const protocolId of keys) {
      const protocol = this.getProtocolById(protocolId);
      if (protocol) {
        protocols.push(protocol);
      }
    }

    return protocols;
  }

  /**
   * Returns the protocol with the given id, it will get the protocol from the
   * protocols map object and if it is a function, it will execute it and return
   * the result as a protocol object
   *
   * @param protocolId - the id of the protocol
   * @returns protocol - the protocol with the given id
   */
  public getProtocolById(protocolId: string, caseInsensitive = true): HangingProtocol.Protocol {
    if (!protocolId) {
      return;
    }
    if (protocolId === this.protocol?.id) {
      return this.protocol;
    }

    let protocol = this._getCustomizedProtocol(protocolId) ?? this.protocols.get(protocolId);
    if (!protocol && caseInsensitive) {
      const lowerCaseId = protocolId.toLowerCase();
      for (const [key] of this.protocols) {
        if (key.toLowerCase() === lowerCaseId) {
          protocol = this.getProtocolById(key);
          break;
        }
      }
    }

    if (!protocol) {
      throw new Error(`No protocol ${protocolId} found`);
    }

    if (protocol instanceof Function) {
      try {
        const { protocol: generatedProtocol } = this._getProtocolFromGenerator(protocol);

        return generatedProtocol;
      } catch (error) {
        hpLog.warn(`Error while executing protocol generator for protocol ${protocolId}: ${error}`);
      }
    } else {
      return this._validateProtocol(protocol);
    }
  }

  /**
   * The `hangingProtocols.<id>` customization defines the protocol with that id.
   * Thus a JSONC customization can add a protocol, or change one with `$set` or
   * `$merge`. The order of precedence:
   * 1. A global or mode customization.
   * 2. A protocol that `addProtocol` registered.
   * 3. A default customization, for example the built-in `@ohif/mnGrid`.
   */
  private _getCustomizedProtocol(protocolId: string): HangingProtocol.Protocol | undefined {
    const { customizationService } = this._servicesManager.services;
    const customizationId = `hangingProtocols.${protocolId}`;
    if (this.protocols.has(protocolId) && !customizationService.hasCustomization(customizationId)) {
      return;
    }
    return customizationService.getCustomization(customizationId) as HangingProtocol.Protocol;
  }

  /**
   * It adds a protocol to the protocols map object. If a protocol with the given
   * id already exists, warn the user and overwrite it.  This can be used to
   * set a new "default" protocol.
   *
   * @param {string} protocolId - The id of the protocol.
   * @param {Protocol} protocol - Protocol - This is the protocol that you want to
   * add to the protocol manager.
   */
  public addProtocol(protocolId: string, protocol: Protocol): void {
    if (!(protocol instanceof Function)) {
      protocol = this._validateProtocol(protocol as HangingProtocol.Protocol);
      // Validation reports the error. Keep the menu and any existing protocol usable.
      if (!protocol) {
        return;
      }
    }

    if (this.protocols.has(protocolId)) {
      hpLog.warn(`A protocol with id ${protocolId} already exists. It will be overwritten.`);
    }
    this.protocols.set(protocolId, protocol);
  }

  /**
   * Add a given protocol object as active.
   * If active protocols ids is null right now, then the specified
   * protocol will become the only active protocol.
   */
  public addActiveProtocolId(id: string): void {
    if (!id) {
      return;
    }
    if (!this.activeProtocolIds) {
      this.activeProtocolIds = [];
    }
    this.activeProtocolIds.push(id);
  }

  /**
   * Sets the active hanging protocols to use, by name.  If the value is empty,
   * then resets the active protocols to all the named items.
   */
  public setActiveProtocolIds(protocolId?: string[] | string): void {
    if (!protocolId || !protocolId.length) {
      this.activeProtocolIds = null;
      hpLog.debug('No active protocols, setting all to active');
      return;
    }
    if (typeof protocolId === 'string') {
      this.setActiveProtocolIds([protocolId]);
      return;
    }
    this.activeProtocolIds = [...protocolId];
  }

  /**
   * Sets the active study.
   * This is the study that the hanging protocol will consider active and
   * may or may not be the study that is being shown by the protocol currently,
   * for example, a prior view hanging protocol will NOT show the active study
   * specifically, but will show another study instead.
   */
  public setActiveStudyUID(activeStudyUID: string) {
    if (!activeStudyUID || activeStudyUID === this.activeStudy?.StudyInstanceUID) {
      return;
    }
    this.activeStudy = this.studies.find(it => it.StudyInstanceUID === activeStudyUID);
    return this.activeStudy;
  }

  public hasStudyUID(studyUID: string): boolean {
    return this.studies.some(it => it.StudyInstanceUID === studyUID);
  }

  public addStudy(study) {
    if (!this.hasStudyUID(study.StudyInstanceUID)) {
      this.studies.push(study);
    }
  }

  /**
   * Take a snapshot for one matching operation. Metadata can arrive after
   * the first stage, and entries can leave the catalog. Neither event should
   * re-hang a grid that a reader has already changed.
   */
  private _readCandidates() {
    const sets =
      this.fixedDisplaySets ?? this._servicesManager.services.displaySetService.getDisplaySets();
    this.displaySets = sets.filter(set => !set.excludeFromHangingProtocol);
  }

  /**
   * Run the hanging protocol decisions tree on the active study,
   * studies list and display sets, firing a PROTOCOL_CHANGED event when
   * complete to indicate the hanging protocol is ready, and which stage
   * got applied/activated.
   *
   * Also fires a STAGES_ACTIVE event to indicate which stages are able to be
   * activated.
   *
   * @param params is the dataset to run the hanging protocol on.
   * @param params.activeStudy is the "primary" study to hang  This may or may
   *        not be displayed by the actual viewports.
   * @param params.studies is the list of studies to hang.  If absent, will reuse the previous set.
   * @param params.displaySets optionally limits matching to an explicit list.
   *        Omit to use the current catalog on each layout or protocol change.
   * @param protocol is a specific protocol to apply.
   */
  public run(
    {
      studies,
      displaySets,
      activeStudy,
    }: {
      studies?: StudyMetadata[];
      displaySets?: DisplaySet[];
      activeStudy?: StudyMetadata;
    },
    protocolId?: string | string[],
    options: HangingProtocol.SetProtocolOptions = {}
  ) {
    this.studies = [...(studies || this.studies)];
    this.fixedDisplaySets = displaySets;
    this._readCandidates();
    this.setActiveStudyUID(
      activeStudy?.StudyInstanceUID || (activeStudy || this.studies[0])?.StudyInstanceUID
    );

    this.protocolEngine = new ProtocolEngine(
      this.getProtocols(),
      this.customAttributeRetrievalCallbacks
    );

    // Resets the full protocol status here.
    this.protocol = null;

    if (protocolId && typeof protocolId === 'string') {
      const protocol = this.getProtocolById(protocolId);
      this._setProtocol(protocol, options);
    } else {
      const matchedProtocol = this.protocolEngine.run({
        studies: this.studies,
        activeStudy,
        displaySets: this.displaySets,
      });
      this._setProtocol(matchedProtocol);
    }

    if (this.protocol?.callbacks?.onProtocolEnter) {
      this._commandsManager.run(this.protocol?.callbacks?.onProtocolEnter);
    }
  }

  /**
   * Adds a custom attribute to be used in the HangingProtocol UI and matching rules, including a
   * callback that will be used to calculate the attribute value.
   *
   * @param attributeId The ID used to refer to the attribute (e.g. 'timepointType')
   * @param attributeName The name of the attribute to be displayed (e.g. 'Timepoint Type')
   * @param callback The function used to calculate the attribute value from the other attributes at its level (e.g. study/series/image)
   * @param options to add to the "this" object for the custom attribute retriever
   */
  public addCustomAttribute(
    attributeId: string,
    attributeName: string,
    callback: (metadata: Record<string, unknown>, extraData?: Record<string, unknown>) => unknown,
    options: Record<string, unknown> = {}
  ): void {
    this.customAttributeRetrievalCallbacks[attributeId] = {
      ...options,
      id: attributeId,
      name: attributeName,
      callback,
    };
  }

  _validateProtocol(protocol: HangingProtocol.Protocol): HangingProtocol.Protocol {
    protocol.name = protocol.name ?? protocol.id;
    const { stages } = protocol;

    if (!stages) {
      hpLog.warn('Protocol has not stages:', protocol.id, protocol);
      return;
    }

    for (const id of Object.keys(protocol.displaySetSelectors)) {
      const selector = protocol.displaySetSelectors[id];
      selector.id = id;
      const { seriesMatchingRules } = selector;
      if (!seriesMatchingRules) {
        hpLog.warn('Selector has no series matching rules', protocol.id, id);
        return;
      }
    }

    // Generate viewports automatically as required.
    stages.forEach(stage => {
      if (!stage.viewports) {
        stage.name = stage.name || stage.id;
        stage.viewports = [];
        const { rows, columns } = stage.viewportStructure.properties;

        for (let i = 0; i < rows * columns; i++) {
          const defaultViewport = stage.defaultViewport ?? protocol.defaultViewport;
          stage.viewports.push({
            viewportOptions: {
              ...defaultViewport?.viewportOptions,
              viewportId: i === 0 ? 'default' : uuidv4(),
            },
            displaySets: [],
          });
        }
      } else {
        // Clone each viewport to ensure independent objects
        stage.viewports = stage.viewports.map((viewport, index) => {
          const defaultViewport = stage.defaultViewport ?? protocol.defaultViewport;
          const existingViewportId = viewport.viewportOptions?.viewportId;

          return {
            ...viewport,
            viewportOptions: {
              ...defaultViewport?.viewportOptions,
              ...viewport.viewportOptions,
              viewportId: existingViewportId
                ? existingViewportId
                : index === 0
                  ? 'default'
                  : uuidv4(),
            },
            displaySets: viewport.displaySets || [],
          };
        });
        stage.viewports.forEach(viewport => {
          viewport.displaySets.forEach(displaySet => {
            displaySet.options = displaySet.options || {};
          });
        });
      }
    });

    return protocol;
  }

  private _getProtocolFromGenerator(protocolGenerator: HangingProtocol.ProtocolGenerator): {
    protocol: HangingProtocol.Protocol;
  } {
    const { protocol } = protocolGenerator({
      servicesManager: this._servicesManager,
      commandsManager: this._commandsManager,
    });

    const validatedProtocol = this._validateProtocol(protocol);

    return {
      protocol: validatedProtocol,
    };
  }

  /**
   * Returns the viewports to update when `displaySetInstanceUID` goes into the
   * viewport `viewportId`, with their display sets and their options.
   *
   * In a hanging protocol layout, the display set replaces the display set of
   * one display set selector of the viewport: the first selector whose
   * required rules it satisfies, the source first, so that a CT dropped on a
   * fusion viewport replaces the CT and a PET replaces the PET. Every viewport
   * of the stage that shows the same selector at the same match index takes
   * it too (an MPR), with its options computed again from the protocol; the
   * other display sets of those viewports stay.
   *
   * Outside a hanging protocol layout (a custom grid layout), only the given
   * viewport changes.
   *
   * @param viewportId - the id of the viewport that needs to be updated
   * @param displaySetInstanceUID - the displaySetInstanceUID that needs to be updated
   * @param isHangingProtocolLayout - whether the layout is a hanging protocol layout
   * @throws when the display set satisfies the required rules of no selector of the viewport
   */
  getViewportsRequireUpdate(
    viewportId: string,
    displaySetInstanceUID: string,
    isHangingProtocolLayout = true
  ): HangingProtocol.ViewportUpdate[] {
    const newDisplaySetInstanceUID = displaySetInstanceUID;
    const defaultReturn = [
      {
        viewportId,
        displaySetInstanceUIDs: [newDisplaySetInstanceUID],
      },
    ];

    if (!isHangingProtocolLayout) {
      return defaultReturn;
    }

    const { displaySetService } = this._servicesManager.services;
    const displaySet = displaySetService.getDisplaySetByUID(displaySetInstanceUID);
    if (displaySet?.unsupported) {
      throw new Error('Unsupported displaySet');
    }
    // Overlays (SEG, RTSTRUCT) share selectors with referenced volumes but must not
    // sync to every matched viewport (would replace e.g. 3D primary).
    if (displaySet?.isOverlayDisplaySet) {
      return defaultReturn;
    }

    const protocol = this.protocol;
    const protocolViewports = protocol?.stages?.[this.stageIndex]?.viewports;
    if (!protocolViewports) {
      return defaultReturn;
    }

    const protocolViewport = protocolViewports.find(
      pv => pv.viewportOptions.viewportId === viewportId
    );

    // if no viewport, then we can assume there is no predefined set of
    // rules that should be applied to this viewport while matching
    if (!protocolViewport || protocolViewport.displaySets.length === 0) {
      return defaultReturn;
    }

    // If the viewport options says to allow any instance, then we can assume
    // it just updates this viewport.  This is deprecated and will be removed
    if (protocolViewport.viewportOptions.allowUnmatchedView) {
      return defaultReturn;
    }

    const selectorIndex = this._findReplacedSelectorIndex(protocolViewport, displaySet);
    if (selectorIndex === -1) {
      throw new Error(
        `The displaySetInstanceUID ${displaySetInstanceUID} does not satisfy the required seriesMatching criteria for the protocol`
      );
    }
    const replaced = protocolViewport.displaySets[selectorIndex];
    const { id: displaySetSelectorId } = replaced;
    const matchedDisplaySetsIndex = replaced.matchedDisplaySetsIndex || 0;
    const displaySetSelector = protocol.displaySetSelectors[displaySetSelectorId];
    const isSingle = protocolViewport.displaySets.length === 1;

    // A selector that allows any view, or that matched nothing, is the choice
    // of this viewport alone.
    if (
      !displaySetSelector ||
      displaySetSelector.allowUnmatchedView ||
      !this.displaySetMatchDetails.get(displaySetSelectorId)
    ) {
      if (isSingle) {
        return defaultReturn;
      }
      const displaySetInstanceUIDs = this._getViewportDisplaySetUIDs(viewportId, protocolViewport);
      displaySetInstanceUIDs[selectorIndex] = newDisplaySetInstanceUID;
      return [
        {
          viewportId,
          displaySetInstanceUIDs: displaySetInstanceUIDs.filter(Boolean),
        },
      ];
    }

    // The match details remember the choice for a stage change.
    if (matchedDisplaySetsIndex === 0) {
      this.displaySetMatchDetails.get(displaySetSelectorId).displaySetInstanceUID =
        newDisplaySetInstanceUID;
    }

    const originalProtocolStage =
      this._originalProtocol instanceof Function
        ? undefined
        : this._originalProtocol?.stages?.[this.stageIndex];

    const viewportsToUpdate: HangingProtocol.ViewportUpdate[] = [];
    protocolViewports.forEach((viewport, index) => {
      const usesSelector = viewport.displaySets.some(
        it =>
          it.id === displaySetSelectorId &&
          (it.matchedDisplaySetsIndex || 0) === matchedDisplaySetsIndex
      );
      if (!usesSelector) {
        return;
      }
      const id = viewport.viewportOptions.viewportId;
      const displaySetInstanceUIDs = this._getViewportDisplaySetUIDs(id, viewport);
      viewport.displaySets.forEach((it, position) => {
        if (
          it.id === displaySetSelectorId &&
          (it.matchedDisplaySetsIndex || 0) === matchedDisplaySetsIndex
        ) {
          displaySetInstanceUIDs[position] = newDisplaySetInstanceUID;
        }
      });

      // The options are computed again for the new display sets, from the
      // options of the protocol before any computation. The protocol itself
      // does not change.
      const original = originalProtocolStage?.viewports?.[index] ?? viewport;
      const displaySetUIDs = displaySetInstanceUIDs.filter(Boolean);
      const viewportOptions = this.getComputedOptions(
        original.viewportOptions,
        displaySetUIDs
      ) as HangingProtocol.ViewportOptions;
      const displaySetOptions = this.getComputedOptions(
        original.displaySets,
        displaySetUIDs
      ) as HangingProtocol.DisplaySetOptions[];

      viewportsToUpdate.push({
        viewportId: id,
        displaySetInstanceUIDs: displaySetUIDs,
        viewportOptions: { ...viewportOptions, viewportId: id },
        displaySetOptions: displaySetOptions.filter(
          (_, position) => !!displaySetInstanceUIDs[position]
        ),
      });
    });

    return viewportsToUpdate.length ? viewportsToUpdate : defaultReturn;
  }

  public runMatchingRules(metadataArray, matchingRules, options) {
    return this.protocolEngine.findMatch(metadataArray, matchingRules, options);
  }

  /**
   * Returns the index of the display set of a protocol viewport that a display
   * set replaces: the first selector whose required rules the display set
   * satisfies, or that allows any view. -1 when there is none.
   */
  private _findReplacedSelectorIndex(
    protocolViewport: HangingProtocol.Viewport,
    displaySet: DisplaySet | undefined
  ): number {
    const { displaySetSelectors = {} } = this.protocol;
    return protocolViewport.displaySets.findIndex(({ id }) => {
      const selector = displaySetSelectors[id];
      if (!selector || selector.allowUnmatchedView) {
        return true;
      }
      if (!displaySet) {
        return false;
      }
      try {
        this._validateRequiredSelectors(selector, displaySet);
        return true;
      } catch {
        return false;
      }
    });
  }

  /**
   * Returns the display sets that a viewport of the protocol shows now, one
   * for each of its display set selectors, in the order of the protocol: the
   * display set of the viewport grid for the selector, else the display set
   * that the selector matched. An entry is undefined when neither has one.
   */
  private _getViewportDisplaySetUIDs(
    viewportId: string,
    protocolViewport: HangingProtocol.Viewport
  ): string[] {
    const gridViewport = this._servicesManager.services.viewportGridService
      ?.getLayoutState()
      ?.viewports?.get(viewportId);
    const gridUIDs = gridViewport?.displaySetInstanceUIDs || [];
    const gridOptions = (gridViewport?.displaySetOptions || []) as Array<{
      id?: string;
      matchedDisplaySetsIndex?: number;
    }>;

    return protocolViewport.displaySets.map(displaySetOptions => {
      const { id } = displaySetOptions;
      const index = displaySetOptions.matchedDisplaySetsIndex || 0;
      const position = gridOptions.findIndex(
        it => it?.id === id && (it.matchedDisplaySetsIndex || 0) === index
      );
      if (position !== -1 && gridUIDs[position]) {
        return gridUIDs[position];
      }
      const match = this.findDeduplicatedMatchDetails(this.displaySetMatchDetails.get(id), index);
      return match?.displaySetInstanceUID;
    });
  }

  /**
   *  Gets a computed options value, or a copy of the options
   * This allows computing values such as the initial image index to use
   * based on custom attribute functions, the same as the validators.
   * Computing individual values is something that can be declared statically
   * as long as the named functions are provided ahead of time, which is much
   * simpler than recomputing the entire protocol.
   */
  public getComputedOptions(options: unknown, displaySetUIDs: string[]): any {
    // Base case: if options is an array, map over the array and recursively call getComputedOptions
    if (Array.isArray(options)) {
      return options.map(option => this.getComputedOptions(option, displaySetUIDs));
    }

    if (options === null) {
      return options;
    }
    if (typeof options !== 'object') {
      return options;
    }

    // If options is an object with a custom attribute, compute a new options object
    if ('custom' in options && options.custom) {
      const displaySets = this.displaySets.filter(displaySet =>
        displaySetUIDs.includes(displaySet.displaySetInstanceUID)
      );

      const customKey = options.custom as string;
      if (!(customKey in this.customAttributeRetrievalCallbacks)) {
        throw new Error(
          `Custom key "${customKey}" not found in customAttributeRetrievalCallbacks.`
        );
      }

      const callback = this.customAttributeRetrievalCallbacks[customKey].callback;
      let newOptions = callback.call(options, displaySets);

      if (newOptions === undefined) {
        newOptions = 'defaultValue' in options ? options.defaultValue : undefined;
      }

      return this.getComputedOptions(newOptions, displaySetUIDs);
    }

    // If options is an object without a custom attribute, recursively call getComputedOptions on its properties
    const newOptions = {} as Record<string, unknown>;
    for (const [key, value] of Object.entries(options)) {
      if (value !== undefined) {
        newOptions[key] = this.getComputedOptions(value, displaySetUIDs);
      }
    }

    return newOptions;
  }

  /**
   * Move to a protocol or stage on a loaded study. Remember the whole grid
   * behind one-up, but carry only the active pane into an activeDisplaySet selector.
   */
  public setProtocol(
    protocolId = this.protocol?.id,
    options: HangingProtocol.SetProtocolOptions = {},
    errorCallback?: (error: unknown) => void
  ): void {
    this._navigate(protocolId, options, errorCallback);
  }

  private _navigate(
    protocolId: string,
    options: HangingProtocol.SetProtocolOptions,
    errorCallback?: (error: unknown) => void,
    direction?: 1 | -1
  ): boolean {
    const previousStudy = this.activeStudy;
    const previousSets = this.displaySets;
    try {
      const { viewportGridService } = this._servicesManager.services;
      const current = this.getState();
      const grid =
        viewportGridService?.captureLayout?.() ?? viewportGridService?.getLayoutState?.();
      if (current && grid) {
        this.history.remember(current, this._getCurrentStageModel(), grid, (study, option) =>
          this.getDisplaySetSelectorMapKey(study, option)
        );
      }

      const study =
        options.activeStudyUID || current?.activeStudyUID || previousStudy?.StudyInstanceUID;
      const changingStudy = study !== previousStudy?.StudyInstanceUID;
      if (changingStudy) {
        if (!this.hasStudyUID(study)) {
          throw new Error(`Study ${study} is not available`);
        }
        this.setActiveStudyUID(study);
      }

      const found = this._getCustomizedProtocol(protocolId) ?? this.protocols.get(protocolId);
      if (!found) {
        throw new Error(`No protocol ${protocolId} found`);
      }
      const protocol =
        typeof found === 'function'
          ? this._getProtocolFromGenerator(found).protocol
          : this._validateProtocol(found);
      this._validateOptions(options);
      this._readCandidates();
      const available = new Set(this.displaySets.map(set => set.displaySetInstanceUID));

      const stageIndex =
        options.stageIndex ??
        (options.stageId == null && !options.reset
          ? this.history.lastStage(study, protocolId)
          : undefined);
      const active = changingStudy ? undefined : grid?.viewports.get(grid.activeViewportId);
      // A preset applies to its selected source. Additional layers use their
      // own protocol selectors and must not inherit the source's 3D preset.
      const activeSource = active?.assignment?.source ?? active?.displaySetInstanceUIDs?.[0];
      const selectors = this.history.selectors(
        study,
        activeSource,
        id => available.has(id),
        options.reset
      );

      const applied = this._setProtocol(
        protocol,
        {
          ...options,
          stageIndex,
          displaySetSelectorMap: { ...selectors, ...options.displaySetSelectorMap },
          restoreCachedLayout:
            !options.reset &&
            options.restoreCachedLayout !== false &&
            (direction != null ||
              changingStudy ||
              current?.protocolId !== protocolId ||
              options.stageId != null ||
              stageIndex !== current?.stageIndex),
        },
        changingStudy || options.reset,
        active,
        direction
      );
      if (!applied) {
        return false;
      }
    } catch (error) {
      this.activeStudy = previousStudy;
      this.displaySets = previousSets;
      errorCallback?.(error);
      throw error;
    }
    this._commandsManager.run(this.protocol?.callbacks?.onProtocolEnter);
    return true;
  }

  public toggleProtocol(protocolId: string, stageIndex?: number) {
    const target = this.history.toggle(this.getState(), protocolId, stageIndex);
    this.setProtocol(target.protocolId, { stageIndex: target.stageIndex, reset: target.reset });
  }

  protected matchActivation(
    matchedViewports: number,
    activation: HangingProtocol.StageActivation = {},
    minViewportsMatched: number,
    matches = this.displaySetMatchDetails
  ): boolean {
    const { displaySetSelectors } = this.protocol;

    const { displaySetSelectorsMatched = [] } = activation;
    for (const dsName of displaySetSelectorsMatched) {
      const displaySetSelector = displaySetSelectors[dsName];
      if (!displaySetSelector) {
        hpLog.warn('No display set selector for', dsName);
        return false;
      }
      const { bestMatch } = this._matchImages(displaySetSelector, this.protocol, matches);
      if (!bestMatch) {
        return false;
      }
    }
    const min = activation.minViewportsMatched ?? minViewportsMatched;

    return matchedViewports >= min;
  }
  /**
   * Updates the stage activation, setting the stageActivation values to
   * 'disabled', 'active', 'passive' where:
   * * disabled means there are insufficient viewports filled to show this
   * * passive means there aren't enough preferred viewports filled to show
   * this stage by default, but it can be manually selected
   * * enabled means there are enough viewports to select this viewport by default
   *
   * The logic is currently simple, just count how many viewports would be
   * filled, and compare to the required/preferred count, but the intent is
   * to allow more complex rules in the future as required.
   *
   * @returns the stage number to apply initially, given the options.
   */
  private _updateStageStatus(options = null as HangingProtocol.SetProtocolOptions) {
    const stages = this.protocol.stages;
    for (let i = 0; i < stages.length; i++) {
      const stage = stages[i];

      const { matchedViewports, displaySetMatchDetails } = this._matchAllViewports(
        stage,
        options,
        new Map(),
        new Map()
      );
      const activation = stage.stageActivation || {};
      if (this.matchActivation(matchedViewports, activation.passive, 0, displaySetMatchDetails)) {
        if (this.matchActivation(matchedViewports, activation.enabled, 1, displaySetMatchDetails)) {
          stage.status = 'enabled';
        } else {
          stage.status = 'passive';
        }
      } else {
        stage.status = 'disabled';
      }
    }

    this._broadcastEvent(this.EVENTS.STAGE_ACTIVATION, {
      protocol: this.protocol,
      stages: this.protocol.stages,
    });
  }

  /**
   * Returns the index of the stage that `options` asks for. When `options` gives
   * no stage, or the stage it gives is `disabled` for this study, returns the
   * first `enabled` stage, or else the first `passive` stage.
   */
  private _findStageIndex(options = null as HangingProtocol.SetProtocolOptions): number | void {
    const stageId = options?.stageId;
    const protocol = this.protocol;
    const stages = protocol.stages;

    const requestedIndex = stageId
      ? stages.findIndex(stage => stage.id === stageId)
      : options?.stageIndex;
    const requested = stages[requestedIndex ?? -1];
    if (requested && requested.status !== 'disabled') {
      return requestedIndex;
    }
    if (requested) {
      hpLog.warn(
        `Stage ${requested.id ?? requestedIndex} of ${protocol.id} is disabled for this study, so the first applicable stage opens`
      );
    }

    let firstNotDisabled: number;

    for (let i = 0; i < stages.length; i++) {
      if (stages[i].status === 'enabled') {
        return i;
      }
      if (firstNotDisabled === undefined && stages[i].status !== 'disabled') {
        firstNotDisabled = i;
      }
    }

    return firstNotDisabled;
  }

  private _setProtocol(
    protocol: HangingProtocol.Protocol,
    options = null as HangingProtocol.SetProtocolOptions,
    rematch = false,
    activePane?: GridViewport,
    direction?: 1 | -1
  ): boolean {
    const old = this.getActiveProtocol();

    try {
      if (rematch || !this.protocol || this.protocol.id !== protocol.id) {
        this.stageIndex = options?.stageIndex || 0;
        //Reset load performed to false to re-fire loading strategy at new study opening
        this._originalProtocol = this._copyProtocol(protocol);

        // before reassigning the protocol, we need to check if there is a callback
        // on the old protocol that needs to be called
        // Send the notification about updating the state
        if (this.protocol?.callbacks?.onProtocolExit) {
          this._commandsManager.run(this.protocol.callbacks.onProtocolExit);
        }

        this.protocol = protocol;
      }
      // Catalog rows grow in place. Re-evaluate eligibility once at navigation
      // time even when the identities and number of display sets did not change.
      this._updateStageStatus(options);
      const stage = direction ? this._adjacentStage(direction) : this._findStageIndex(options);
      if (stage === undefined) {
        if (direction) {
          return false;
        }
        throw new Error(`Protocol ${protocol.id} has no applicable stage for this study`);
      }
      this.stageIndex = stage as number;

      if (this.protocol?.callbacks?.onStageChange) {
        this._commandsManager.run(this.protocol.callbacks.onStageChange);
      }

      this._updateViewports(options);
    } catch (error) {
      hpLog.debug(error);
      Object.assign(this, old);
      throw error;
    }

    const saved = options?.restoreCachedLayout ? this.history.layout(this.getState()) : undefined;
    const commands = this.protocol.callbacks?.onViewportDataInitialized;
    const onReady = commands?.length ? () => this._commandsManager.run(commands) : undefined;
    if (!saved?.custom) {
      this._applyStage(activePane, options?.restoreCachedLayout, onReady);
    } else {
      this._servicesManager.services.viewportGridService.restoreLayout(saved.grid, onReady);
      this._broadcastEvent(HangingProtocolService.EVENTS.PROTOCOL_RESTORED, {
        protocol: this.protocol,
        stageIdx: this.stageIndex,
        stage: this.protocol.stages[this.stageIndex],
        activeStudyUID: this.activeStudy?.StudyInstanceUID,
      });
    }
    return true;
  }

  private _adjacentStage(direction: 1 | -1): number | undefined {
    const { stages } = this.protocol;
    for (let index = this.stageIndex + direction; stages[index]; index += direction) {
      if (stages[index].status !== 'disabled') {
        return index;
      }
    }
  }

  /**
   * Returns the index of the given stageId or stageIndex.  With neither, returns
   * undefined, so that setProtocol opens the first applicable stage.
   */
  public getStageIndex(protocolId: string, options): number | undefined {
    const protocol = this.getProtocolById(protocolId);
    const { stageId, stageIndex } = options;
    if (stageId !== undefined) {
      return protocol.stages.findIndex(it => it.id === stageId);
    }
    return stageIndex;
  }

  /**
   * Retrieves the number of Stages in the current Protocol or
   * undefined if no protocol or stages are set
   */
  _getNumProtocolStages() {
    if (!this.protocol || !this.protocol.stages || !this.protocol.stages.length) {
      return;
    }

    return this.protocol.stages.length;
  }

  /**
   * Retrieves the current Stage from the current Protocol and stage index
   *
   * @returns {*} The Stage model for the currently displayed Stage
   */
  _getCurrentStageModel() {
    return this.protocol.stages[this.stageIndex];
  }

  /**
   * Create a matcher for one grid resize. Rank the candidates once, on demand.
   * Using the default template must never activate a different protocol or
   * replace the active stage's selector matches.
   *
   * @internal `viewportGridService.resizeLayout` asks for it.
   */
  public createViewportMatcher({ useActiveProtocol = false } = {}): (
    inDisplay: string[]
  ) => Partial<GridViewport> {
    const matches = new Map<string, HangingProtocol.DisplaySetMatchDetails>();
    let template: HangingProtocol.Viewport;
    return (inDisplay: string[]) => {
      if (!template) {
        const protocol = useActiveProtocol ? this.protocol : this._findDefaultProtocol();
        const stage = protocol?.stages[useActiveProtocol ? this.stageIndex : 0];
        template = stage?.defaultViewport ?? protocol?.defaultViewport;
        if (!template) {
          return {};
        }
        this._readCandidates();
        this._matchSelectors(template, matches, protocol);
      }
      const viewport = this._layoutViewport(
        this._resolveViewportMatch(template, { inDisplay }, matches)
      );
      // A repeatable template must not give every new cell the same id.
      delete viewport.viewportOptions.viewportId;
      return viewport;
    };
  }

  /**
   * Gets a sort function that is consistent with the display set sorting performed
   * to match display sets to viewports.
   * @returns a display set sort function
   */
  public getDisplaySetSortFunction(): (displaySetA: DisplaySet, displaySetB: DisplaySet) => number {
    return (displaySetA, displaySetB) => {
      const seriesA = this._getSeriesSortInfoForDisplaySetSort(displaySetA);
      const seriesB = this._getSeriesSortInfoForDisplaySetSort(displaySetB);

      return sortBy(this._getSeriesFieldForDisplaySetSort())(seriesA, seriesB);
    };
  }

  /**
   * Updates the viewports with the selected protocol stage.
   */
  _updateViewports(options = null as HangingProtocol.SetProtocolOptions): void {
    // Make sure we have an active protocol with a non-empty array of display sets
    if (!this._getNumProtocolStages()) {
      throw new Error('No protocol or stages found');
    }

    // each time we are updating the viewports, we need to reset the
    // matching applied
    this.viewportMatchDetails = new Map();
    this.displaySetMatchDetails = new Map();

    // Retrieve the current stage
    const stageModel = this._getCurrentStageModel();

    // If the current stage does not fulfill the requirements to be displayed,
    // stop here.
    if (
      !stageModel ||
      !stageModel.viewportStructure ||
      !stageModel.viewports ||
      !stageModel.viewports.length
    ) {
      hpLog.debug('Stage cannot be applied', stageModel);
      return;
    }

    // Retrieve the properties associated with the current display set's viewport structure template
    // If no such layout properties exist, stop here.
    const layoutProps = stageModel.viewportStructure.properties;
    if (!layoutProps) {
      hpLog.warn('No viewportStructure.properties in', stageModel);
      return;
    }

    // Loop through each viewport
    this._matchAllViewports(this.protocol.stages[this.stageIndex], options);
  }

  private _matchAllViewports(
    stageModel: HangingProtocol.ProtocolStage,
    options?: HangingProtocol.SetProtocolOptions,
    viewportMatchDetails = this.viewportMatchDetails,
    displaySetMatchDetails = this.displaySetMatchDetails
  ): {
    matchedViewports: number;
    viewportMatchDetails: Map<string, HangingProtocol.ViewportMatchDetails>;
    displaySetMatchDetails: Map<string, HangingProtocol.DisplaySetMatchDetails>;
  } {
    this.activeStudy ||= this.studies[0];
    let matchedViewports = 0;
    stageModel.viewports.forEach(viewport => {
      const viewportId = viewport.viewportOptions.viewportId;
      this._matchSelectors(viewport, displaySetMatchDetails, this.protocol);
      const matchDetails = this._resolveViewportMatch(viewport, options, displaySetMatchDetails);
      if (matchDetails) {
        if (
          matchDetails.displaySetsInfo?.length &&
          matchDetails.displaySetsInfo[0].displaySetInstanceUID
        ) {
          matchedViewports++;
        } else {
          hpLog.debug('Adding an empty set of display sets for mapping purposes');
          matchDetails.displaySetsInfo = viewport.displaySets.map(it => ({
            displaySetOptions: it,
          }));
        }
        viewportMatchDetails.set(viewportId, matchDetails);
      }
    });
    return {
      matchedViewports,
      viewportMatchDetails,
      displaySetMatchDetails,
    };
  }

  protected findDeduplicatedMatchDetails(
    matchDetails: HangingProtocol.DisplaySetMatchDetails,
    offset: number,
    options: HangingProtocol.SetProtocolOptions = {}
  ): HangingProtocol.DisplaySetMatchDetails {
    if (!matchDetails) {
      return;
    }
    if (offset === 0) {
      return matchDetails;
    }
    const { matchingScores = [] } = matchDetails;
    if (offset === -1) {
      const { inDisplay } = options;
      if (!inDisplay) {
        return matchDetails;
      }
      for (let i = 0; i < matchDetails.matchingScores.length; i++) {
        if (inDisplay.indexOf(matchDetails.matchingScores[i].displaySetInstanceUID) === -1) {
          const match = matchDetails.matchingScores[i];
          return match.matchingScore > 0
            ? {
                matchingScores,
                ...matchDetails.matchingScores[i],
              }
            : null;
        }
      }
      return;
    }
    const matchFound = matchingScores[offset];
    return matchFound ? { ...matchFound, matchingScores } : undefined;
  }

  protected validateDisplaySetSelectMatch(
    match: HangingProtocol.DisplaySetMatchDetails,
    id: string,
    displaySetUID: string
  ): void {
    if (match.displaySetInstanceUID === displaySetUID) {
      return;
    }
    if (!match.matchingScores) {
      throw new Error('No matchingScores found in ' + match);
    }
    for (const subMatch of match.matchingScores) {
      if (subMatch.displaySetInstanceUID === displaySetUID) {
        return;
      }
    }
    throw new Error(`Reused viewport details ${id} with ds ${displaySetUID} not valid`);
  }

  private _matchSelectors(
    viewport: HangingProtocol.Viewport,
    displaySetMatchDetails: Map<string, HangingProtocol.DisplaySetMatchDetails>,
    protocol: HangingProtocol.Protocol
  ) {
    const { displaySetSelectors = {} } = protocol;

    // Matching the displaySets
    for (const displaySet of viewport.displaySets) {
      const { id: displaySetId } = displaySet;

      const displaySetSelector = displaySetSelectors[displaySetId];

      if (!displaySetSelector) {
        hpLog.warn('No display set selector for', displaySetId);
        continue;
      }
      const { bestMatch, matchingScores } = this._matchImages(
        displaySetSelector,
        protocol,
        displaySetMatchDetails
      );
      displaySetMatchDetails.set(displaySetId, bestMatch);

      if (bestMatch) {
        bestMatch.matchingScores = matchingScores;
      }
    }
  }

  private _resolveViewportMatch(
    viewport: HangingProtocol.Viewport,
    options: HangingProtocol.SetProtocolOptions,
    displaySetMatchDetails: Map<string, HangingProtocol.DisplaySetMatchDetails>
  ): HangingProtocol.ViewportMatchDetails {
    const displaySetSelectorMap = options?.displaySetSelectorMap || {};
    const { viewportOptions = DEFAULT_VIEWPORT_OPTIONS } = viewport;
    // DisplaySets for the viewport, Note: this is not the actual displaySet,
    // but it is a info to locate the displaySet from the displaySetService
    const displaySetsInfo = [];
    const { StudyInstanceUID: activeStudyUID } = this.activeStudy;
    viewport.displaySets.forEach(displaySetOptions => {
      const { id, matchedDisplaySetsIndex = 0 } = displaySetOptions;
      const reuseDisplaySetUIDs =
        id &&
        displaySetSelectorMap[this.getDisplaySetSelectorMapKey(activeStudyUID, displaySetOptions)];
      const viewportDisplaySetMain = displaySetMatchDetails.get(id);

      const viewportDisplaySet = this.findDeduplicatedMatchDetails(
        viewportDisplaySetMain,
        matchedDisplaySetsIndex,
        options
      );

      // Use the display set provided instead
      if (reuseDisplaySetUIDs) {
        reuseDisplaySetUIDs.forEach(reuseDisplaySetUID => {
          // This display set should have already been validated
          const displaySetInfo: HangingProtocol.DisplaySetInfo = {
            displaySetInstanceUID: reuseDisplaySetUID,
            displaySetOptions,
          };

          displaySetsInfo.push(displaySetInfo);
        });

        return;
      }

      // Use the display set index to allow getting the "next" match, eg
      // matching all display sets, and get the matchedDisplaySetsIndex'th item
      if (viewportDisplaySet) {
        const { displaySetInstanceUID } = viewportDisplaySet;

        const displaySetInfo: HangingProtocol.DisplaySetInfo = {
          displaySetInstanceUID: displaySetInstanceUID,
          displaySetOptions,
        };

        displaySetsInfo.push(displaySetInfo);
      } else {
        hpLog.warn(
          `
             The hanging protocol viewport is requesting to display ${id} displaySet that is not
             matched based on the provided criteria (e.g. matching rules).
            `
        );
      }
    });
    return {
      viewportOptions,
      displaySetsInfo,
    };
  }

  public areRequiredSelectorsValid(
    displaySetSelectors: HangingProtocol.DisplaySetSelector[],
    displaySet: DisplaySet
  ): boolean {
    let pass = true;
    for (const displaySetSelector of displaySetSelectors) {
      try {
        this._validateRequiredSelectors(displaySetSelector, displaySet);
      } catch (error) {
        pass = false;
        break;
      }
    }
    return pass;
  }

  private _validateRequiredSelectors(
    displaySetSelector: HangingProtocol.DisplaySetSelector,
    displaySet: DisplaySet
  ) {
    const { seriesMatchingRules } = displaySetSelector;

    // only match the required rules
    const requiredRules = seriesMatchingRules.filter(rule => rule.required);
    if (requiredRules.length) {
      const matched = this.protocolEngine.findMatch(
        displaySet,
        requiredRules,
        this._getSeriesMatchOptions(displaySet)
      );

      if (!matched || matched.score === 0) {
        throw new Error(
          `The displaySetInstanceUID ${displaySet.displaySetInstanceUID} does not satisfy the required seriesMatching criteria for the protocol`
        );
      }
    }
  }

  /**
   * Returns the displaySetSelectorMap key that remembers the user's display set
   * for the given viewport display set options of the active protocol.  It uses
   * the selector's `selectorMapId` when set, so that stages using different
   * selectors for the same viewport share the user's choice.
   */
  public getDisplaySetSelectorMapKey(
    studyInstanceUID: string,
    displaySetOptions: HangingProtocol.DisplaySetOptions
  ): string {
    const { id, matchedDisplaySetsIndex } = displaySetOptions;
    const mapId = this.protocol?.displaySetSelectors?.[id]?.selectorMapId ?? id;
    return `${studyInstanceUID}:${mapId}:${matchedDisplaySetsIndex || 0}`;
  }

  /** Returns the supported display sets of the given study. */
  private _getStudyDisplaySets(studyInstanceUID: string): DisplaySet[] {
    return this.displaySets.filter(
      it => it.StudyInstanceUID === studyInstanceUID && !it?.unsupported
    );
  }

  /**
   * Returns the options that series matching rules get.  Both the series
   * matching and the validation of the required series rules use it, so that a
   * custom attribute or a `from` rule gets the same data in both.
   */
  private _getSeriesMatchOptions(
    displaySet: DisplaySet,
    studyDisplaySets = this._getStudyDisplaySets(displaySet.StudyInstanceUID),
    displaySetMatchDetails = this.displaySetMatchDetails
  ) {
    return {
      studies: this.studies,
      instance: displaySet.images?.[0],
      displaySetMatchDetails,
      displaySets: studyDisplaySets,
    };
  }

  _validateOptions(options: HangingProtocol.SetProtocolOptions): void {
    const { displaySetService } = this._servicesManager.services;
    const { displaySetSelectorMap } = options;
    if (displaySetSelectorMap) {
      Object.entries(displaySetSelectorMap).forEach(([key, displaySetInstanceUIDs]) => {
        displaySetInstanceUIDs.forEach(displaySetInstanceUID => {
          const displaySet = displaySetService.getDisplaySetByUID(displaySetInstanceUID);

          if (!displaySet) {
            throw new Error(
              `The displaySetInstanceUID ${displaySetInstanceUID} is not found in the displaySetService`
            );
          }
        });
      });
    }
  }

  // Match images given a list of Studies and a Viewport's image matching reqs
  protected _matchImages(
    displaySetRules,
    protocol = this.protocol,
    displaySetMatchDetails = this.displaySetMatchDetails
  ) {
    // TODO: matching is applied on study and series level, instance
    // level matching needs to be added in future

    // Todo: handle fusion viewports by not taking the first displaySet rule for the viewport
    const { id, studyMatchingRules = [], seriesMatchingRules } = displaySetRules;

    const matchingScores = [];
    let highestSeriesMatchingScore = 0;

    hpLog.debug('ProtocolEngine::matchImages', studyMatchingRules, seriesMatchingRules);
    const matchActiveOnly = protocol.numberOfPriorsReferenced === -1;
    this.studies.forEach((study, studyInstanceUIDsIndex) => {
      // Skip non-active if active only
      if (matchActiveOnly && this.activeStudy !== study) {
        return;
      }

      const studyDisplaySets = this._getStudyDisplaySets(study.StudyInstanceUID);

      const studyMatchDetails = this.protocolEngine.findMatch(study, studyMatchingRules, {
        studies: this.studies,
        displaySets: studyDisplaySets,
        allDisplaySets: this.displaySets,
        displaySetMatchDetails,
        studyInstanceUIDsIndex,
      });

      // Prevent bestMatch from being updated if the matchDetails' required attribute check has failed
      if (studyMatchDetails.requiredFailed === true) {
        return;
      }

      this.debug('study', study.StudyInstanceUID, 'display sets #', studyDisplaySets.length);
      studyDisplaySets.forEach(displaySet => {
        const { StudyInstanceUID, SeriesInstanceUID, displaySetInstanceUID } = displaySet;
        const seriesMatchDetails = this.protocolEngine.findMatch(
          displaySet,
          seriesMatchingRules,
          this._getSeriesMatchOptions(displaySet, studyDisplaySets, displaySetMatchDetails)
        );

        // Prevent bestMatch from being updated if the matchDetails' required attribute check has failed
        if (seriesMatchDetails.requiredFailed === true) {
          this.debug('Display set required failed', displaySet, seriesMatchingRules);
          return;
        }

        this.debug('Found displaySet for rules', displaySet);
        highestSeriesMatchingScore = Math.max(seriesMatchDetails.score, highestSeriesMatchingScore);

        const matchDetails = {
          passed: [],
          failed: [],
        };

        matchDetails.passed = matchDetails.passed.concat(seriesMatchDetails.details.passed);
        matchDetails.passed = matchDetails.passed.concat(studyMatchDetails.details.passed);

        matchDetails.failed = matchDetails.failed.concat(seriesMatchDetails.details.failed);
        matchDetails.failed = matchDetails.failed.concat(studyMatchDetails.details.failed);

        const totalMatchScore = seriesMatchDetails.score + studyMatchDetails.score;

        const imageDetails = {
          StudyInstanceUID,
          SeriesInstanceUID,
          displaySetInstanceUID,
          matchingScore: totalMatchScore,
          matchDetails: matchDetails,
          sortingInfo: {
            score: totalMatchScore,
            study: study.StudyInstanceUID,
            ...this._getSeriesSortInfoForDisplaySetSort(displaySet),
          },
        };

        this.debug('Adding display set', displaySet, imageDetails);
        matchingScores.push(imageDetails);
      });
    });

    if (matchingScores.length === 0) {
      hpLog.debug('No match found', id);
    }

    // Sort the matchingScores
    const sortingFunction = sortBy(
      {
        name: 'score',
        reverse: true,
      },
      {
        name: 'study',
        reverse: true,
      },
      this._getSeriesFieldForDisplaySetSort()
    );
    matchingScores.sort((a, b) => sortingFunction(a.sortingInfo, b.sortingInfo));

    const bestMatch = matchingScores[0];

    hpLog.debug('ProtocolEngine::matchImages bestMatch', bestMatch, matchingScores);

    return {
      bestMatch,
      matchingScores,
    };
  }

  private _getSeriesSortInfoForDisplaySetSort(displaySet) {
    return {
      [this._getSeriesFieldForDisplaySetSort().name]:
        displaySet.SeriesNumber != null
          ? parseInt(displaySet.SeriesNumber)
          : parseInt(displaySet.seriesNumber),
    };
  }

  private _getSeriesFieldForDisplaySetSort() {
    return { name: 'series' };
  }

  /** Step over disabled stages, using the same restoration rules as direct navigation. */
  public changeStage(direction: 1 | -1): boolean {
    if (direction !== 1 && direction !== -1) {
      return false;
    }
    return this._navigate(this.protocol.id, {}, undefined, direction);
  }

  private _layoutViewport(
    match: HangingProtocol.ViewportMatchDetails
  ): Pick<GridViewport, 'displaySetInstanceUIDs' | 'displaySetOptions' | 'viewportOptions'> {
    if (!match) {
      return;
    }
    const matched = match.displaySetsInfo.filter(item => item.displaySetInstanceUID);
    const ids = matched.map(item => item.displaySetInstanceUID);
    return {
      displaySetInstanceUIDs: ids,
      displaySetOptions: this.getComputedOptions(
        matched.map(item => item.displaySetOptions),
        ids
      ),
      viewportOptions: this.getComputedOptions(match.viewportOptions, ids),
    };
  }

  private _applyStage(activePane?: GridViewport, useHistory = false, onReady?: () => void): void {
    const { viewportGridService } = this._servicesManager.services;
    const stage = this.protocol.stages[this.stageIndex];
    const { layoutType, properties } = stage.viewportStructure;
    const info = this.getState();
    const matches = Array.from(this.viewportMatchDetails.values());
    const origins = new Map<string, { pane: GridViewport; keepAddedLayers: boolean }>();
    for (const match of matches) {
      const first = match.displaySetsInfo.find(item => item.displaySetInstanceUID);
      const slot = first?.displaySetOptions;
      const viewportId = match.viewportOptions.viewportId;
      const usesActive = slot?.id === 'activeDisplaySet';
      const key = slot?.id
        ? this.getDisplaySetSelectorMapKey(info.activeStudyUID, slot)
        : undefined;
      const saved = useHistory ? this.history.origin(info, viewportId, key) : undefined;
      const sameSource = !!saved && saved.assignment?.source === first?.displaySetInstanceUID;
      const pane = sameSource ? saved : usesActive ? activePane : undefined;
      if (pane?.assignment && pane.assignment.source === first?.displaySetInstanceUID) {
        origins.set(viewportId, { pane, keepAddedLayers: sameSource });
      }
    }
    viewportGridService?.setLayout({
      numRows: properties.rows,
      numCols: properties.columns,
      layoutOptions: properties.layoutOptions,
      layoutType,
      isHangingProtocolLayout: true,
      findOrCreateViewport: position => this._layoutViewport(matches[position]),
      origins,
      onReady,
    });
    this._broadcastEvent(this.EVENTS.PROTOCOL_CHANGED, {
      viewportMatchDetails: this.viewportMatchDetails,
      displaySetMatchDetails: this.displaySetMatchDetails,
      protocol: this.protocol,
      stageIdx: this.stageIndex,
      stage,
      activeStudyUID: this.activeStudy?.StudyInstanceUID,
    });
  }

  /**
   * Logs at the debug level of the `ohif.core.services.HangingProtocolService`
   * logger, which shows why a hanging protocol applies or does not apply.
   */
  debug(...args): void {
    hpLog.debug(...args);
  }

  _copyProtocol(protocol: Protocol) {
    return cloneDeep(protocol);
  }
}
