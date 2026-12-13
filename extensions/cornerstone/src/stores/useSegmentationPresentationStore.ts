import { create } from 'zustand';
import type { SegmentationPresentation } from '../types/Presentation';

const type = 'segmentationPresentationId';
type Viewport = AppTypes.ViewportGrid.Viewport;
type Context = {
  viewport: Viewport;
  viewports?: Map<string, Viewport> | Viewport[];
  servicesManager: AppTypes.ServicesManager;
  isUpdatingSameViewport?: boolean;
};

function sourceKey(viewport: Viewport, servicesManager: AppTypes.ServicesManager) {
  const ids = viewport?.displaySetInstanceUIDs;
  if (!ids?.length || !viewport.viewportOptions) return;
  const { displaySetService } = servicesManager.services;
  const { orientation, viewportType, id } = viewport.viewportOptions;
  const sets = ids.map(uid => displaySetService.getDisplaySetByUID(uid));
  const primary = sets[0];
  // A read opened alone has a different lifetime from an overlay on a
  // series. Adding an overlay must not discard that series' other eyes.
  const sources =
    primary?.isOverlayDisplaySet || primary?.Modality === 'SR'
      ? [ids[0], primary?.instance?.SOPInstanceUID]
      : ids.filter((uid, index) => !sets[index]?.isOverlayDisplaySet);
  return JSON.stringify([id, orientation ?? 'acquisition', viewportType, ...sources]);
}

/** Distinguish duplicate axial panes even when the protocol supplies no IDs.
 * Reuse the existing slot during an in-place update. For a fresh layout pick
 * the first unused slot for this source and orientation. */
function getSegmentationPresentationId({ viewport, viewports, servicesManager }: Context) {
  const key = sourceKey(viewport, servicesManager);
  if (!key) return;
  const taken = new Set<string>();
  for (const pane of viewports?.values() ?? []) {
    const saved = pane.viewportOptions?.presentationIds?.[type];
    if (saved && pane.viewportId === viewport.viewportId && saved.startsWith(key + '#'))
      return saved;
    if (saved) taken.add(saved);
  }
  let slot = 0;
  while (taken.has(key + '#' + slot)) slot++;
  return key + '#' + slot;
}

type Store = {
  type: string;
  segmentationPresentationStore: Record<string, SegmentationPresentation>;
  setSegmentationPresentation: (id: string, presentation: SegmentationPresentation) => void;
  clearSegmentationPresentationStore: () => void;
  forgetSegmentation: (id: string) => void;
  getPresentationId: (id: string, context: Context) => string | undefined;
  getSegmentationPresentationId: typeof getSegmentationPresentationId;
};

export const useSegmentationPresentationStore = create<Store>()(set => ({
  type,
  segmentationPresentationStore: {},
  setSegmentationPresentation: (id, presentation) =>
    set(state => ({
      segmentationPresentationStore: { ...state.segmentationPresentationStore, [id]: presentation },
    })),
  forgetSegmentation: id =>
    set(state => ({
      segmentationPresentationStore: Object.fromEntries(
        Object.entries(state.segmentationPresentationStore).map(([key, value]) => [
          key,
          {
            ...value,
            activeSegmentationId:
              value.activeSegmentationId === id ? undefined : value.activeSegmentationId,
            overrides: value.overrides?.filter(
              ({ target }) => target.segmentationId !== id && target.collectionId !== id
            ),
          },
        ])
      ),
    })),
  clearSegmentationPresentationStore: () => set({ segmentationPresentationStore: {} }),
  getPresentationId: (id, context) =>
    id === type ? getSegmentationPresentationId(context) : undefined,
  getSegmentationPresentationId,
}));
