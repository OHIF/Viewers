import type { DisplaySetOptions, HPInfo, ProtocolStage } from '../../types/HangingProtocol';
import type { GridViewport, ViewportGridSnapshot } from '../../types/ViewportGridType';

type Destination = Pick<HPInfo, 'protocolId' | 'stageIndex'>;
type RememberedLayout = { grid: ViewportGridSnapshot; custom: boolean };
type Visit = {
  stageIndex: number;
  layouts: Map<number, RememberedLayout>;
  /** Only unambiguous slots can carry a pane from one stage to another. */
  panesBySelector: Map<string, GridViewport | undefined>;
};

/**
 * Navigation within one viewer mode. A custom layout is restored as a whole.
 * A protocol stage is matched again against the live catalog. Its prior panes
 * supply review and edit state only for cells that still show the same source.
 */
export default class ProtocolHistory {
  private visits = new Map<string, Visit>();
  private choices = new Map<string, Map<string, string>>();
  private returnTo = new Map<string, Destination>();

  remember(
    info: HPInfo,
    stage: ProtocolStage,
    grid: ViewportGridSnapshot,
    selectorKey: (study: string, option: DisplaySetOptions) => string
  ) {
    const { activeStudyUID, protocolId, stageIndex } = info;
    const key = `${activeStudyUID}:${protocolId}`;
    const last = this.visits.get(key);
    const layouts = last?.layouts ?? new Map();
    const { rows, columns } = stage.viewportStructure.properties;
    const custom =
      !grid.isHangingProtocolLayout ||
      stage.viewports.length !== grid.viewports.size ||
      grid.layout.numRows !== rows ||
      grid.layout.numCols !== columns;
    // Keep just one snapshot per stage, in visit order. In particular,
    // a replaced layout must release its generated pane IDs and reviews.
    layouts.delete(stageIndex);
    layouts.set(stageIndex, { grid, custom });
    const panesBySelector = new Map<string, GridViewport | undefined>();
    this.visits.set(key, { stageIndex, layouts, panesBySelector });

    const stageCells = new Map(
      stage.viewports.map(cell => [cell.viewportOptions?.viewportId, cell])
    );
    const choices = this.choices.get(activeStudyUID) ?? new Map();
    for (const pane of grid.viewports.values()) {
      pane.displaySetInstanceUIDs.forEach((id, index) => {
        // An empty slot has no matched options until it is filled manually.
        // Only a single selector can be inferred without guessing a layer.
        const declared = stageCells.get(pane.viewportId)?.displaySets;
        const assigned = pane.displaySetOptions?.[index] as DisplaySetOptions;
        const option = assigned?.id
          ? assigned
          : index === 0 && declared?.length === 1
            ? declared[0]
            : undefined;
        if (id && option?.id && option.id !== 'activeDisplaySet') {
          const slot = selectorKey(activeStudyUID, option);
          choices.set(slot, id);
          if (index === 0 && option.matchedDisplaySetsIndex !== -1) {
            panesBySelector.set(slot, panesBySelector.has(slot) ? undefined : pane);
          }
        }
      });
    }
    this.choices.set(activeStudyUID, choices);
  }

  selectors(
    study: string,
    activeSource: string | undefined,
    isAvailable: (id: string) => boolean,
    reset = false
  ) {
    const selectors: Record<string, string[]> = {};
    for (const [key, id] of reset ? [] : (this.choices.get(study) ?? [])) {
      if (isAvailable(id)) {
        selectors[key] = [id];
      }
    }
    // The active pane belongs to this transition only. Never replay it on
    // entry from another study or when its series has been removed.
    if (activeSource && isAvailable(activeSource)) {
      selectors[`${study}:activeDisplaySet:0`] = [activeSource];
    }
    return selectors;
  }

  lastStage(study: string, protocolId: string) {
    return this.visits.get(`${study}:${protocolId}`)?.stageIndex;
  }

  layout({ activeStudyUID, protocolId, stageIndex }: HPInfo) {
    return this.visits.get(`${activeStudyUID}:${protocolId}`)?.layouts.get(stageIndex);
  }

  origin(info: HPInfo, viewportId: string, selectorKey?: string) {
    const visit = this.visits.get(`${info.activeStudyUID}:${info.protocolId}`);
    if (!visit) {
      return;
    }
    // Repeated slots (e.g. three orientations of one series) have independent
    // display policies. When their selector is ambiguous, use the exact cell.
    const pane = selectorKey && visit.panesBySelector.get(selectorKey);
    if (pane) {
      return pane;
    }
    for (const { grid } of Array.from(visit.layouts.values()).reverse()) {
      const visible = grid.viewports.get(viewportId);
      if (visible) {
        return visible;
      }
      for (const hidden of grid.hiddenByPosition?.values() ?? []) {
        if (hidden.viewportId === viewportId) {
          return hidden;
        }
      }
    }
  }

  toggle(current: HPInfo, protocolId: string, stageIndex?: number) {
    const key = `${current.activeStudyUID}:${protocolId}:${stageIndex ?? '*'}`;
    if (
      current.protocolId === protocolId &&
      (stageIndex == null || current.stageIndex === stageIndex)
    ) {
      const target = this.returnTo.get(key) ?? { protocolId: 'default', stageIndex: undefined };
      this.returnTo.delete(key);
      return { ...target, reset: false };
    }
    this.returnTo.set(key, { protocolId: current.protocolId, stageIndex: current.stageIndex });
    return { protocolId, stageIndex, reset: true };
  }
}
