import { PubSubService } from '../_shared/pubSubServiceInterface';

type Playback = {
  id: string;
  isPlaying: boolean;
  frameRate: number;
  /** One timer advances all panes that follow the same phase of a volume. */
  owner: string;
};

type CineState = {
  isCineEnabled: boolean;
  cines: Record<string, Playback>;
};

type CineImplementation = {
  getSyncedViewports: (id: string) => Array<{ viewportId: string }>;
  playClip: (
    element: HTMLDivElement,
    options: { framesPerSecond: number; viewportId: string }
  ) => void;
  stopClip: (element: HTMLDivElement, options?: { viewportId?: string }) => void;
};

export default class CineService extends PubSubService {
  public static readonly EVENTS = { CINE_STATE_CHANGED: 'event::cineStateChanged' };

  public static REGISTRATION = {
    name: 'cineService',
    altName: 'CineService',
    create: () => new CineService(),
  };

  private state: CineState = { isCineEnabled: false, cines: {} };
  private implementation?: CineImplementation;
  private startedClips = new Map<HTMLDivElement, string>();
  private closedViewports = new Set<string>();

  constructor() {
    super(CineService.EVENTS);
  }

  public getState = () => this.state;

  public subscribeToState = (notify: () => void) =>
    this.subscribe(CineService.EVENTS.CINE_STATE_CHANGED, notify).unsubscribe;

  private publish(state: CineState) {
    this.state = state;
    this._broadcastEvent(CineService.EVENTS.CINE_STATE_CHANGED, {
      isCineEnabled: state.isCineEnabled,
      isPlaying: Object.values(state.cines).some(cine => cine.isPlaying),
    });
  }

  public setCine({
    id,
    frameRate,
    isPlaying,
  }: {
    id: string;
    frameRate?: number;
    isPlaying?: boolean;
  }) {
    const cines = { ...this.state.cines };
    const previous = cines[id];
    const playing = isPlaying ?? previous?.isPlaying ?? false;
    const rate =
      Number.isFinite(frameRate) && frameRate > 0 ? frameRate : (previous?.frameRate ?? 24);
    const ids = new Set([id, ...this.getSyncedViewports(id).map(pane => pane.viewportId)]);
    const owner = previous?.isPlaying && ids.has(previous.owner) ? previous.owner : id;
    let changed = false;
    for (const key of ids) {
      const current = cines[key];
      if (current?.frameRate === rate && current.isPlaying === playing && current.owner === owner) {
        continue;
      }
      cines[key] = { id: key, isPlaying: playing, frameRate: rate, owner };
      changed = true;
    }
    if (changed) {
      this.publish({ isCineEnabled: this.state.isCineEnabled || playing, cines });
    }
  }

  public setIsCineEnabled(enabled: boolean) {
    if (enabled) {
      this.closedViewports.clear();
    }
    if (enabled === this.state.isCineEnabled) {
      return;
    }
    if (!enabled) {
      this.stopAll();
    }
    this.publish({ isCineEnabled: enabled, cines: enabled ? this.state.cines : {} });
  }

  public playClip(
    element: HTMLDivElement,
    options: { framesPerSecond: number; viewportId: string }
  ) {
    this.implementation?.playClip(element, options);
    this.startedClips.set(element, options.viewportId);
  }

  public stopClip(element: HTMLDivElement, options?: { viewportId?: string }) {
    if (this.startedClips.delete(element)) {
      this.implementation?.stopClip(element, options);
    }
  }

  public releaseViewport(id: string) {
    this.closedViewports.delete(id);
    if (!this.state.cines[id]) {
      return;
    }
    const cines = { ...this.state.cines };
    delete cines[id];
    for (const [key, playback] of Object.entries(cines)) {
      if (playback.owner === id) {
        cines[key] = { ...playback, owner: key, isPlaying: false };
      }
    }
    this.publish({ ...this.state, cines });
  }

  private stopAll() {
    this.startedClips.forEach((viewportId, element) => this.stopClip(element, { viewportId }));
  }

  public onModeExit() {
    this.stopAll();
    this.closedViewports.clear();
    this.publish({ isCineEnabled: false, cines: {} });
  }

  public getSyncedViewports(viewportId: string) {
    return this.implementation?.getSyncedViewports(viewportId) ?? [];
  }

  public setViewportCineClosed(viewportId: string) {
    this.closedViewports.add(viewportId);
  }

  public isViewportCineClosed(viewportId: string) {
    return this.closedViewports.has(viewportId);
  }

  public clearViewportCineClosed(viewportId: string) {
    this.closedViewports.delete(viewportId);
  }

  public setServiceImplementation(implementation: CineImplementation) {
    this.implementation = implementation;
  }
}
