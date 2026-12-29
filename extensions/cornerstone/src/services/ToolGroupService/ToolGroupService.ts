import {
  ToolGroupManager,
  Enums,
  SegmentBidirectionalTool,
  type Types,
} from '@cornerstonejs/tools';
import { eventTarget } from '@cornerstonejs/core';

import { type Types as OhifTypes, PubSubService } from '@ohif/core';
import i18n from '@ohif/i18n';
import getActiveViewportEnabledElement from '../../utils/getActiveViewportEnabledElement';
import { withOutdatedNote } from '../../utils/outdatedBidirectionals';

const EVENTS = {
  VIEWPORT_ADDED: 'event::cornerstone::toolgroupservice:viewportadded',
  TOOLGROUP_CREATED: 'event::cornerstone::toolgroupservice:toolgroupcreated',
  TOOL_ACTIVATED: 'event::cornerstone::toolgroupservice:toolactivated',
  PRIMARY_TOOL_ACTIVATED: 'event::cornerstone::toolgroupservice:primarytoolactivated',
};

type ToolBindings = Types.IToolBinding[];
type Tool = {
  toolName: string;
  parentTool?: string;
  bindings?: ToolBindings;
  configuration?: Types.ToolConfiguration;
};
const toolModes = ['active', 'passive', 'enabled', 'disabled'] as const;
type Tools = Partial<Record<(typeof toolModes)[number], Tool[]>>;

type PersistedToolBindings = Record<string, Record<string, ToolBindings>>;
type ApplyToolBindingsOptions = {
  replaceExisting?: boolean;
};

export default class ToolGroupService extends PubSubService {
  public static REGISTRATION = {
    name: 'toolGroupService',
    altName: 'ToolGroupService',
    create: ({ servicesManager }: OhifTypes.Extensions.ExtensionParams): ToolGroupService => {
      return new ToolGroupService(servicesManager);
    },
  };

  private readonly cornerstoneViewportService: AppTypes.CornerstoneViewportService;
  private readonly viewportGridService: AppTypes.ViewportGridService;
  private readonly customizationService: AppTypes.CustomizationService;
  private readonly groups = new Map<string, Types.IToolGroup>();
  private readonly toolBindingsMap = new Map<string, Map<string, ToolBindings>>();
  private defaultToolBindingsMap: Map<string, Map<string, ToolBindings>> = new Map();
  /**
   * Service-specific
   */
  constructor({ services }: AppTypes.ServicesManager) {
    super(EVENTS);
    this.cornerstoneViewportService = services.cornerstoneViewportService;
    this.viewportGridService = services.viewportGridService;
    this.customizationService = services.customizationService;
  }

  onModeEnter() {
    eventTarget.addEventListener(Enums.Events.TOOL_ACTIVATED, this._onToolActivated);
  }

  onModeExit() {
    this.destroy();
  }

  public getToolGroup(toolGroupId?: string): Types.IToolGroup | undefined {
    if (toolGroupId) {
      return ToolGroupManager.getToolGroup(toolGroupId);
    }
    const active = getActiveViewportEnabledElement(this.viewportGridService);
    if (active) {
      return ToolGroupManager.getToolGroupForViewport(active.viewportId, active.renderingEngineId);
    }
  }

  public getToolGroupIds(): string[] {
    return Array.from(this.groups.keys());
  }

  public getToolGroupForViewport(viewportId: string): Types.IToolGroup | undefined {
    const renderingEngine = this.cornerstoneViewportService.getRenderingEngine();
    return ToolGroupManager.getToolGroupForViewport(viewportId, renderingEngine.id);
  }

  public getActiveToolForViewport(viewportId: string): string {
    const toolGroup = this.getToolGroupForViewport(viewportId);
    if (!toolGroup) {
      return;
    }

    return toolGroup.getActivePrimaryMouseButtonTool();
  }

  public destroy(): void {
    eventTarget.removeEventListener(Enums.Events.TOOL_ACTIVATED, this._onToolActivated);
    for (const id of this.groups.keys()) {
      this.destroyToolGroup(id);
    }
    this.toolBindingsMap.clear();
    this.defaultToolBindingsMap.clear();
  }

  public destroyToolGroup(toolGroupId: string): void {
    // Cornerstone 6 disables each enabled tool when it destroys the group.
    // Preview and plugin groups have their own lifetimes.
    const group = this.groups.get(toolGroupId);
    if (group && group === ToolGroupManager.getToolGroup(toolGroupId)) {
      ToolGroupManager.destroyToolGroup(toolGroupId);
    }
    this.groups.delete(toolGroupId);
    this.toolBindingsMap.delete(toolGroupId);
    this.defaultToolBindingsMap.delete(toolGroupId);
  }

  public removeViewportFromToolGroup(
    viewportId: string,
    renderingEngineId: string,
    deleteToolGroupIfEmpty?: boolean
  ): void {
    const toolGroup = ToolGroupManager.getToolGroupForViewport(viewportId, renderingEngineId);

    if (!toolGroup) {
      return;
    }

    toolGroup.removeViewports(renderingEngineId, viewportId);

    const viewportIds = toolGroup.getViewportIds();

    if (viewportIds.length === 0 && deleteToolGroupIfEmpty) {
      this.destroyToolGroup(toolGroup.id);
    }
  }

  public addViewportToToolGroup(
    viewportId: string,
    renderingEngineId: string,
    toolGroupId: string
  ): void {
    const toolGroup =
      ToolGroupManager.getToolGroup(toolGroupId) ?? this.createToolGroup(toolGroupId);
    toolGroup.addViewport(viewportId, renderingEngineId);

    this._broadcastEvent(EVENTS.VIEWPORT_ADDED, {
      viewportId,
      toolGroupId,
    });
  }

  public createToolGroup(toolGroupId: string): Types.IToolGroup {
    if (this.getToolGroup(toolGroupId)) {
      throw new Error(`ToolGroup ${toolGroupId} already exists`);
    }

    const toolGroup = ToolGroupManager.createToolGroup(toolGroupId);
    this.groups.set(toolGroupId, toolGroup);

    this._broadcastEvent(EVENTS.TOOLGROUP_CREATED, {
      toolGroupId,
    });

    return toolGroup;
  }

  public addToolsToToolGroup(toolGroupId: string, tools: Tools): void {
    const group = ToolGroupManager.getToolGroup(toolGroupId);
    if (!group) {
      throw new Error('Unknown tool group ' + toolGroupId);
    }

    // Some tools consult peers during activation. Register every instance first.
    for (const mode of toolModes) {
      for (const { toolName, parentTool, configuration } of tools[mode] ?? []) {
        if (parentTool) {
          group.addToolInstance(toolName, parentTool, { ...configuration });
        } else {
          group.addTool(toolName, { ...configuration });
        }
      }
    }
    this._addOutdatedNote(group);
    for (const mode of toolModes) {
      for (const { toolName, bindings } of tools[mode] ?? []) {
        if (bindings) {
          this.setToolBindings(toolGroupId, toolName, bindings);
          this._setDefaultToolBindingsIfMissing(toolGroupId, toolName, bindings);
        }
        switch (mode) {
          case 'active':
            group.setToolActive(toolName, { bindings });
            break;
          case 'passive':
            group.setToolPassive(toolName);
            break;
          case 'enabled':
            group.setToolEnabled(toolName);
            break;
          case 'disabled':
            group.setToolDisabled(toolName);
            break;
        }
      }
    }
    this._loadPersistedBindings(toolGroupId);
  }

  /** The line of a segment also says on the image when its segment changed. */
  private _addOutdatedNote(group: Types.IToolGroup): void {
    const { toolName } = SegmentBidirectionalTool;
    // A missing path gives the whole configuration.
    const getTextLines =
      group.hasTool(toolName) && group.getToolConfiguration(toolName, 'getTextLines');
    if (typeof getTextLines !== 'function') {
      return;
    }
    const withNote = withOutdatedNote(getTextLines as Parameters<typeof withOutdatedNote>[0], () =>
      i18n.t('MeasurementTable:Segment changed')
    );
    // Setting it renders the viewports of the group.
    if (withNote !== getTextLines) {
      group.setToolConfiguration(toolName, { getTextLines: withNote } as Types.ToolConfiguration);
    }
  }

  public createToolGroupAndAddTools(toolGroupId: string, tools: Tools): Types.IToolGroup {
    const toolGroup = this.createToolGroup(toolGroupId);
    this.addToolsToToolGroup(toolGroupId, tools);
    return toolGroup;
  }
  public getActivePrimaryMouseButtonTool(toolGroupId?: string): string {
    return this.getToolGroup(toolGroupId)?.getActivePrimaryMouseButtonTool();
  }

  public getToolBindings(toolGroupId: string, toolName: string): ToolBindings | undefined {
    return this.toolBindingsMap.get(toolGroupId)?.get(toolName);
  }

  public setToolBindings(toolGroupId: string, toolName: string, bindings: ToolBindings): void {
    if (!this.toolBindingsMap.has(toolGroupId)) {
      this.toolBindingsMap.set(toolGroupId, new Map());
    }
    this.toolBindingsMap.get(toolGroupId).set(toolName, this._cloneToolBindings(bindings));
  }

  public getDefaultToolBindings(toolGroupId: string, toolName: string): ToolBindings | undefined {
    const defaultBindings = this.defaultToolBindingsMap.get(toolGroupId)?.get(toolName);
    return defaultBindings ? this._cloneToolBindings(defaultBindings) : undefined;
  }

  public persistToolBindings(toolGroupId: string, toolName: string, bindings: ToolBindings): void {
    const persistedBindings = this._readPersistedToolBindings();
    if (!persistedBindings[toolGroupId]) {
      persistedBindings[toolGroupId] = {};
    }

    persistedBindings[toolGroupId][toolName] = bindings;
    this._writePersistedToolBindings(persistedBindings);
  }

  public removePersistedToolBindings(toolGroupId: string, toolName?: string): void {
    const persistedBindings = this._readPersistedToolBindings();
    if (!persistedBindings[toolGroupId]) {
      return;
    }

    if (toolName) {
      delete persistedBindings[toolGroupId][toolName];
      if (!Object.keys(persistedBindings[toolGroupId]).length) {
        delete persistedBindings[toolGroupId];
      }
    } else {
      delete persistedBindings[toolGroupId];
    }

    this._writePersistedToolBindings(persistedBindings);
  }

  /**
   * Applies the currently tracked bindings to the runtime tool instance.
   *
   * Note: this method may activate tools that are currently Passive or Enabled.
   * Assigning bindings is treated as making the tool interactable.
   */
  public applyToolBindings(
    toolGroupId: string,
    toolName: string,
    options: ApplyToolBindingsOptions = {}
  ): void {
    const toolGroup = ToolGroupManager.getToolGroup(toolGroupId);
    if (!toolGroup || !toolGroup.hasTool(toolName)) {
      return;
    }
    const bindings = this.getToolBindings(toolGroupId, toolName);
    if (!bindings) {
      return;
    }
    const { mode } = toolGroup.getToolOptions(toolName);
    if (
      mode === Enums.ToolModes.Active ||
      mode === Enums.ToolModes.Passive ||
      mode === Enums.ToolModes.Enabled
    ) {
      if (options.replaceExisting) {
        // Opt-in behavior for callers that need replacement semantics.
        toolGroup.setToolDisabled(toolName);
      }
      toolGroup.setToolActive(toolName, { bindings });
    }
  }

  public getAllToolBindings(): Array<{
    toolGroupId: string;
    toolName: string;
    bindings: ToolBindings;
  }> {
    const result = [];
    for (const [toolGroupId, toolMap] of this.toolBindingsMap) {
      for (const [toolName, bindings] of toolMap) {
        result.push({ toolGroupId, toolName, bindings });
      }
    }
    return result;
  }

  private _setDefaultToolBindingsIfMissing(
    toolGroupId: string,
    toolName: string,
    bindings: ToolBindings
  ): void {
    if (!this.defaultToolBindingsMap.has(toolGroupId)) {
      this.defaultToolBindingsMap.set(toolGroupId, new Map());
    }

    const toolMap = this.defaultToolBindingsMap.get(toolGroupId);
    if (!toolMap.has(toolName)) {
      toolMap.set(toolName, this._cloneToolBindings(bindings));
    }
  }

  private _loadPersistedBindings(toolGroupId: string): void {
    const toolGroupBindings = this._readPersistedToolBindings()[toolGroupId];
    if (!toolGroupBindings) {
      return;
    }

    const toolGroup = ToolGroupManager.getToolGroup(toolGroupId);

    for (const [toolName, bindings] of Object.entries(toolGroupBindings)) {
      this.setToolBindings(toolGroupId, toolName, bindings as ToolBindings);

      if (!toolGroup || !toolGroup.hasTool(toolName)) {
        continue;
      }

      const { mode } = toolGroup.getToolOptions(toolName);
      if (mode === Enums.ToolModes.Active) {
        this.applyToolBindings(toolGroupId, toolName, { replaceExisting: true });
      }
    }
  }

  private _readPersistedToolBindings(): PersistedToolBindings {
    try {
      const stored = localStorage.getItem(this._getToolBindingsStorageKey());
      if (!stored) {
        return {};
      }

      const parsed = JSON.parse(stored);
      if (!parsed || typeof parsed !== 'object') {
        return {};
      }

      return parsed as PersistedToolBindings;
    } catch {
      // ignore corrupt localStorage
      return {};
    }
  }

  private _writePersistedToolBindings(bindings: PersistedToolBindings): void {
    const storageKey = this._getToolBindingsStorageKey();
    if (!Object.keys(bindings).length) {
      localStorage.removeItem(storageKey);
      return;
    }

    localStorage.setItem(storageKey, JSON.stringify(bindings));
  }

  private _cloneToolBindings(bindings: ToolBindings): ToolBindings {
    return bindings.map(binding => ({ ...binding }));
  }

  private _getToolBindingsStorageKey(): string {
    const customizationValue = this.customizationService?.getCustomization(
      'ohif.userPreferences.toolBindingsStorageKey'
    );

    return typeof customizationValue === 'string' && customizationValue.length > 0
      ? customizationValue
      : 'user-preferred-tool-bindings';
  }

  private _onToolActivated = (evt: Types.EventTypes.ToolActivatedEventType) => {
    const { toolGroupId, toolName, toolBindingsOptions } = evt.detail;
    const isPrimaryTool = toolBindingsOptions?.bindings?.some(
      binding => binding.mouseButton === Enums.MouseBindings.Primary
    );

    const callbackProps = {
      toolGroupId,
      toolName,
      toolBindingsOptions,
    };

    this._broadcastEvent(EVENTS.TOOL_ACTIVATED, callbackProps);

    if (isPrimaryTool) {
      this._broadcastEvent(EVENTS.PRIMARY_TOOL_ACTIVATED, callbackProps);
    }
  };
}
