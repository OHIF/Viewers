import { Enums as CoreEnums, type Types as CoreTypes } from '@cornerstonejs/core';
import { display, type Types } from '@cornerstonejs/tools';
import { isAutoHydrateViewportType } from '../../utils/autoHydrateViewportTypes';
import { isDisplaySetOverlayable } from '../../utils/isDisplaySetOverlayable';
import type { SegmentationPresentation } from '../../types/Presentation';

type DisplaySet = AppTypes.DisplaySet;
type Reading = {
  displaySets: DisplaySet[];
  viewportType?: string;
  overlayGroupId?: string;
  display?: Types.DisplaySettings;
};
type Pane = Reading & {
  viewport: CoreTypes.IViewport;
  view: Types.ViewportDisplay;
  stop: () => void;
};
type Collections = Record<string, Types.CollectionMode>;

export function isMaskRead(ds?: DisplaySet) {
  return !!ds && !ds.madeInClient && (ds.Modality === 'SEG' || ds.Modality === 'RTSTRUCT');
}

/** The grid keeps the user's order. The image cache may reorder sets or
 * replace a report with its source images, so it cannot tell us what was opened. */
export function paneCollections(
  { displaySets, viewportType, display: protocol }: Reading,
  page: Collections,
  services: AppTypes.Services
): Collections | null {
  const [primary, ...overlays] = displaySets;
  if (isMaskRead(primary)) return { [primary.displaySetInstanceUID]: 'view' };
  const report = primary?.Modality === 'SR';
  const requested = protocol?.collections;
  const collections: Collections = { ...(requested ?? page) };
  const { displaySetService, customizationService } = services;
  const auto = isAutoHydrateViewportType({ viewportType, customizationService });
  const background =
    report && primary.referencedDisplaySetInstanceUID
      ? displaySetService.getDisplaySetByUID(primary.referencedDisplaySetInstanceUID)
      : primary;
  let local = !!requested;
  for (const id of Object.keys(collections)) {
    if (id === 'default' || id === '*') continue;
    const ds = displaySetService.getDisplaySetByUID(id);
    if (!isMaskRead(ds) || requested) continue;
    // Two non-reconstructable stacks can share a frame. Preserve the site's
    // narrower automatic-overlay policy and explicit per-pane additions.
    if (
      !auto ||
      (background &&
        !report &&
        !displaySets.some(
          base =>
            !base.isOverlayDisplaySet &&
            isDisplaySetOverlayable({ displaySet: ds, backgroundDisplaySet: base })
        ))
    ) {
      delete collections[id];
      local = true;
    }
  }
  if (report) {
    for (const id of Object.keys(collections)) {
      if (collections[id] === 'edit') collections[id] = 'view';
    }
    const storedId = primary.instance?.SOPInstanceUID;
    if (storedId) collections[storedId] = 'view';
    return collections;
  }
  for (const ds of overlays) {
    if (!isMaskRead(ds)) continue;
    const id = ds.displaySetInstanceUID;
    if (collections[id] == null && !requested) {
      collections[id] = 'edit';
      local = true;
    }
  }
  return local ? collections : null;
}

/** OHIF owns the distinction between opening a read and accepting it.
 * Cornerstone only sees its collection settings and the source geometry. */
export class ViewportReadings {
  private panes = new Map<string, Pane>();
  private protectedReads = new Map<string, Types.DisplayTarget>();
  private reports = new Map<string, { displaySet: DisplaySet; sop: string; readOnly: boolean }>();

  constructor(private servicesManager: AppTypes.ServicesManager) {}

  // The layout can link menu overlays across series. The other panes keep
  // their own image list, position, phase, eye settings and tools.
  private linkedOverlays(reading: Reading) {
    const { displaySets, overlayGroupId } = reading;
    const base = displaySets[0];
    if (
      !overlayGroupId ||
      !base ||
      base.isOverlayDisplaySet ||
      base.Modality === 'SR' ||
      reading.display?.collections
    )
      return displaySets;
    const sets = new Set(displaySets);
    for (const other of this.panes.values()) {
      const primary = other.displaySets[0];
      if (
        other.viewport.isDestroyed ||
        other.overlayGroupId !== overlayGroupId ||
        other.display?.collections ||
        primary?.isOverlayDisplaySet ||
        primary?.Modality === 'SR'
      )
        continue;
      for (const ds of other.displaySets.slice(1)) {
        if (
          isMaskRead(ds) &&
          isDisplaySetOverlayable({ displaySet: ds, backgroundDisplaySet: base })
        ) {
          sets.add(ds);
        }
      }
    }
    return [...sets];
  }

  private refreshPeers(source: Pane) {
    if (!source?.overlayGroupId || !source.displaySets.slice(1).some(isMaskRead)) return;
    for (const peer of this.panes.values()) {
      if (
        peer !== source &&
        !peer.viewport.isDestroyed &&
        peer.overlayGroupId === source.overlayGroupId
      ) {
        peer.view.update({ collections: this.policy(peer) });
      }
    }
  }

  private policy(reading: Reading) {
    const result = paneCollections(
      { ...reading, displaySets: this.linkedOverlays(reading) },
      display.collections,
      this.servicesManager.services
    );
    if (!result) return null;
    for (const [id, report] of this.reports) {
      if (report.readOnly && (result[id] ?? result['*']) === 'edit') result[id] = 'view';
    }
    return result;
  }

  mount(viewport: CoreTypes.IViewport, reading: Reading, saved?: SegmentationPresentation) {
    this.release(viewport.id);
    const view = display.forViewport(viewport);
    const { display: defaults, displaySets } = reading;
    const first = displaySets[0];
    const isRead = isMaskRead(first) || first?.Modality === 'SR';
    const is3D = viewport.type === CoreEnums.ViewportType.VOLUME_3D;
    const settings: Types.DisplaySettings = {
      ...defaults,
      ...saved,
      collections: this.policy(reading),
      drawTo: isRead ? null : (defaults?.drawTo ?? null),
      representation: saved?.representation ?? defaults?.representation ?? (is3D ? 'Surface' : null),
    };
    view.set(settings);
    // Match the original active-mask behavior. Preserve an explicit pick on
    // mount, even with its eye closed. Only a newly eligible row can change it.
    let known: Set<string>;
    const refresh = () => {
      if (viewport.isDestroyed || viewport.getCurrentMode?.() === 'empty') return;
      const rows = view.list('segmentation');
      const prior = known;
      known = new Set(rows.map(row => row.target.segmentationId));
      if (!prior && settings.activeSegmentationId && known.has(settings.activeSegmentationId))
        return;
      const editable = Object.values(view.collections).includes('edit');
      const added = rows.filter(
        row =>
          row.mode === (editable ? 'edit' : 'view') &&
          (!prior || !prior.has(row.target.segmentationId))
      );
      const id = added.at(-1)?.target.segmentationId;
      if (id) view.update({ activeSegmentationId: id });
    };
    const pane = { ...reading, viewport, view, stop: view.subscribe(refresh) };
    this.panes.set(viewport.id, pane);
    this.refreshPeers(pane);
    refresh();
  }

  /** A row click may navigate the images underneath an open report or mask,
   * but it must not replace the reading. */
  isReview(id: string) {
    const primary = this.panes.get(id)?.displaySets[0];
    return primary?.Modality === 'SR' || (isMaskRead(primary) && !primary.isHydrated);
  }

  /** Only a content replacement cancels the outstanding drawing and fills. */
  beforeChange(id: string, next: DisplaySet[]) {
    const current = this.panes.get(id);
    if (!current || current.viewport.isDestroyed) return;
    const previous = current.displaySets[0];
    const primary = next[0];
    if (
      primary?.displaySetInstanceUID !== previous?.displaySetInstanceUID &&
      (isMaskRead(primary) || primary?.Modality === 'SR' || primary?.Modality === 'PMAP')
    ) {
      current.view.cancel({ all: true });
    }
  }

  release(id: string) {
    const old = this.panes.get(id);
    if (old && !old.viewport.isDestroyed) {
      const { viewportGridService, displaySetService } = this.servicesManager.services;
      const next = viewportGridService?.getState()?.viewports?.get(id)?.displaySetInstanceUIDs?.[0];
      if (next) this.beforeChange(id, [displaySetService.getDisplaySetByUID(next)]);
    }
    old?.stop();
    this.panes.delete(id);
    this.refreshPeers(old);
  }

  private changePage(map: Collections) {
    display.update({ collections: map });
    for (const pane of this.panes.values()) {
      if (pane.viewport.isDestroyed) this.release(pane.viewport.id);
      else pane.view.update({ collections: this.policy(pane) });
    }
  }

  accept(ds: DisplaySet) {
    if (!isMaskRead(ds)) return;
    const id = ds.displaySetInstanceUID;
    if (
      this.servicesManager.services.customizationService?.getCustomization(
        'panelSegmentation.disableEditing'
      )
    ) {
      const target = { collectionId: id };
      if (display.setReadOnly(target, true)) {
        this.protectedReads.set(id, display.inspect(target).target);
      }
    }
    ds.isHydrated = true;
    this.changePage({ ...display.collections, [id]: 'edit' });
  }

  /** Loaded measurements and the stored dashed shapes have different lifetimes.
   * A saved revision in the same display set must not inherit the earlier read. */
  acceptReport(ds: DisplaySet, readOnly: boolean) {
    const sop = ds.instance.SOPInstanceUID;
    const collectionId = JSON.stringify([ds.displaySetInstanceUID, sop]);
    this.reports.set(collectionId, { displaySet: ds, sop, readOnly });
    // Tracking may remove and restore a read. The viewing policy travels
    // with the collection while signed-off source data stays untouched.
    this.changePage({ ...display.collections, [collectionId]: readOnly ? 'view' : 'edit' });
    return collectionId;
  }

  isReport(collectionId: string) {
    return this.reports.has(collectionId);
  }

  isReportReadOnly(collectionId: string) {
    return this.reports.get(collectionId)?.readOnly ?? false;
  }

  updateReport(collectionId: string, loaded: boolean) {
    const report = this.reports.get(collectionId);
    if (!report || report.displaySet.instance?.SOPInstanceUID !== report.sop) return;
    report.displaySet.isHydrated = loaded;
  }

  // In the basic viewer Delete unloads a dedicated, imported SEG or RTSTRUCT.
  // Neither a user lock nor another owner's read-only restriction grants that right.
  private ownsProtection(id: string) {
    const owner = this.protectedReads.get(id);
    return !!owner && display.inspect({ collectionId: id })?.target === owner;
  }

  canUnload(segmentationId: string) {
    if (segmentationId === 'default' || !this.ownsProtection(segmentationId)) return false;
    const mask = display.inspect({ segmentationId });
    return (
      mask?.collectionId === segmentationId &&
      mask.readOnly &&
      !mask.locked &&
      !display
        .list('segmentation')
        .some(
          row => row.collectionId === segmentationId && row.target.segmentationId !== segmentationId
        ) &&
      !display.list('measurement').some(row => row.collectionId === segmentationId)
    );
  }

  unload(collectionId: string) {
    if (!this.canUnload(collectionId)) return false;
    this.protectedReads.delete(collectionId);
    return display.unload({ collectionId });
  }

  dismiss(ds: DisplaySet) {
    if (!isMaskRead(ds)) return;
    const id = ds.displaySetInstanceUID;
    display.cancel({ collectionId: id });
    const page = { ...display.collections };
    delete page[id];
    ds.isHydrated = false;
    this.changePage(page);
  }

  removeLayer(viewportId: string, ds: DisplaySet, unhydrate: boolean) {
    const segmentationId = ds.displaySetInstanceUID;
    if (isMaskRead(ds) && unhydrate) return this.dismiss(ds);
    const pane = this.panes.get(viewportId);
    if (
      isMaskRead(ds) &&
      !display.collections[segmentationId] &&
      pane?.displaySets.some(item => item.displaySetInstanceUID === segmentationId)
    ) {
      display.cancel({ collectionId: segmentationId });
      return;
    }
    this.panes.get(viewportId)?.view.setVisible({ segmentationId }, false);
  }

  /** An explicit Add reopens an eye. Remounting the same layer never does. */
  showLayer(viewportId: string, segmentationId: string) {
    this.panes.get(viewportId)?.view.update({
      activeSegmentationId: segmentationId,
      overrides: [{ target: { segmentationId }, visible: true }],
    });
  }

  clear() {
    for (const id of this.panes.keys()) this.release(id);
    for (const collectionId of this.protectedReads.keys()) {
      if (this.ownsProtection(collectionId)) display.setReadOnly({ collectionId }, false);
    }
    this.protectedReads.clear();
    this.reports.clear();
    display.set({});
  }
}
