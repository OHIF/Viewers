import { PubSubService } from '../_shared/pubSubServiceInterface';

type CineOptions = { id: string; frameRate?: number; isPlaying?: boolean };

type CineImplementation = {
  getState: () => { isCineEnabled: boolean; cines: Record<string, CineOptions> };
  setCine: (options: CineOptions) => void;
  setIsCineEnabled: (enabled: boolean) => void;
  getSyncedViewports: (id: string) => { viewportId: string }[];
  playClip: (element: HTMLElement, options: object) => void;
  stopClip: (element: HTMLElement, options?: object) => void;
};

class CineService extends PubSubService {
  public static readonly EVENTS = {
    CINE_STATE_CHANGED: 'event::cineStateChanged',
  };

  public static REGISTRATION = {
    name: 'cineService',
    altName: 'CineService',
    create: ({ configuration = {} }) => {
      return new CineService();
    },
  };

  private serviceImplementation: Partial<CineImplementation> = {};
  startedClips = new Map();
  closedViewports = new Set();

  constructor() {
    super(CineService.EVENTS);
  }

  public getState() {
    return this.serviceImplementation.getState();
  }

  public setCine(options: CineOptions) {
    return this.serviceImplementation.setCine(options);
  }

  public setIsCineEnabled(isCineEnabled) {
    this.serviceImplementation.setIsCineEnabled(isCineEnabled);
    // Todo: for some reason i need to do this setTimeout since the
    // reducer state does not get updated right away and if we publish the
    // event and we use the cineService.getState() it will return the old state
    if (isCineEnabled) {
      this.closedViewports.forEach(viewportId => {
        this.clearViewportCineClosed(viewportId);
      });
    }

    queueMicrotask(() => {
      this._broadcastEvent(this.EVENTS.CINE_STATE_CHANGED, { isCineEnabled });
    });
  }

  public playClip(element, playClipOptions) {
    const res = this.serviceImplementation.playClip(element, playClipOptions);

    this.startedClips.set(element, playClipOptions);

    this._broadcastEvent(this.EVENTS.CINE_STATE_CHANGED, { element, isPlaying: true });

    return res;
  }

  public stopClip(element, stopClipOptions) {
    const res = this.serviceImplementation.stopClip(element, stopClipOptions);

    this.startedClips.delete(element);
    this._broadcastEvent(this.EVENTS.CINE_STATE_CHANGED, { element, isPlaying: false });

    return res;
  }

  public onModeExit() {
    this.setIsCineEnabled(false);
    this.closedViewports.clear();
    this.startedClips.forEach((value, key) => {
      this.stopClip(key, value);
    });
  }

  public getSyncedViewports(viewportId) {
    return this.serviceImplementation.getSyncedViewports(viewportId);
  }

  public setViewportCineClosed(viewportId) {
    this.closedViewports.add(viewportId);
  }

  public isViewportCineClosed(viewportId) {
    return this.closedViewports.has(viewportId);
  }

  public clearViewportCineClosed(viewportId) {
    this.closedViewports.delete(viewportId);
  }

  /** The provider owns the controls and the rendering extension owns playback. */
  public setServiceImplementation(implementation: Partial<CineImplementation>) {
    Object.assign(this.serviceImplementation, implementation);
  }
}

export default CineService;
