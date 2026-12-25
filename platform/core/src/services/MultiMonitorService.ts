import type { CommandsManager } from '../classes/CommandsManager';

type ScreenArea = Pick<Screen, 'width' | 'height'> & { availLeft?: number; availTop?: number };
type ViewerWindow = Window & {
  getScreenDetails?: () => Promise<{ screens: ScreenArea[]; currentScreen: ScreenArea }>;
  multimonitor?: {
    setLaunchWindows: (windows: ViewerWindow[]) => void;
    launchWindows: ViewerWindow[];
    commandsManager: CommandsManager;
  };
};

async function getScreenArea(index?: number | null): Promise<ScreenArea> {
  try {
    const details = await (window as ViewerWindow).getScreenDetails?.();
    const target = index != null && index >= 0 ? details?.screens[index] : undefined;
    return target ?? details?.currentScreen ?? window.screen;
  } catch (_error) {
    // Split windows can still use the current screen when permission is denied.
    return window.screen;
  }
}

/**
 * This service manages multiple monitors or windows.
 */
export class MultiMonitorService {
  public readonly numberOfScreens: number;
  private windowsConfig;
  private screenConfig;
  private launchWindows: ViewerWindow[] = [];
  private basePath: string;

  public readonly screenNumber: number;
  public readonly isMultimonitor: boolean;

  public static readonly SOURCE_SCREEN = {
    id: 'source',
    // This is the primary screen, so don't launch is separately, but use primary
    launch: 'source',
    screen: null,
    location: {
      screen: null,
      width: 1,
      height: 1,
      left: 0,
      top: 0,
    },
  };

  public static REGISTRATION = {
    name: 'multiMonitorService',
    create: ({ configuration, commandsManager }): MultiMonitorService => {
      const service = new MultiMonitorService(configuration, commandsManager);
      return service;
    },
  };

  constructor(configuration, commandsManager) {
    const params = new URLSearchParams(window.location.search);
    const screenNumber = params.get('screenNumber');
    const multimonitor = params.get('multimonitor');
    const testParams = { params, screenNumber, multimonitor };
    this.screenNumber = screenNumber ? Number(screenNumber) : -1;
    this.numberOfScreens = 1;
    this.isMultimonitor = false;
    const viewer = window as ViewerWindow;
    this.launchWindows = viewer.multimonitor?.launchWindows ?? [];
    viewer.multimonitor = {
      setLaunchWindows: this.setLaunchWindows,
      launchWindows: this.launchWindows,
      commandsManager,
    };
    if (this.screenNumber >= 0) {
      this.launchWindows[this.screenNumber] = viewer;
    }
    for (const windowsConfig of Array.isArray(configuration) ? configuration : []) {
      if (windowsConfig.test(testParams) && windowsConfig.screens?.length) {
        this.isMultimonitor = true;
        this.numberOfScreens = windowsConfig.screens.length;
        this.windowsConfig = windowsConfig;
        if (this.screenNumber === -1) {
          this.screenConfig = MultiMonitorService.SOURCE_SCREEN;
        } else {
          this.screenConfig = windowsConfig.screens[this.screenNumber];
          if (!this.screenConfig) {
            throw new Error(`Screen ${screenNumber} not configured in ${this.windowsConfig}`);
          }
          window.name = this.screenConfig.id;
        }
        return;
      }
    }
  }

  private targetScreen(delta: number) {
    const offset = (this.screenNumber + (delta ?? 1)) % this.numberOfScreens;
    return (offset + this.numberOfScreens) % this.numberOfScreens;
  }

  public async run(screenDelta = 1, commands, options) {
    const screenNumber = this.targetScreen(screenDelta);
    const otherWindow = await this.getWindow(screenNumber);
    if (!otherWindow) {
      console.warn('No multimonitor found for screen', screenNumber, commands);
      return;
    }
    if (!otherWindow.multimonitor?.commandsManager) {
      console.warn("Didn't find a commands manager to run in the other window", otherWindow);
      return;
    }
    return otherWindow.multimonitor.commandsManager.runAsync(commands, options);
  }

  /** Sets the launch windows for later use, shared amongst all windows. */
  public setLaunchWindows = (launchWindows: ViewerWindow[]) => {
    this.launchWindows = launchWindows;
    (window as ViewerWindow).multimonitor.launchWindows = launchWindows;
  };

  public async launchWindow(studyUid: string, screenDelta = 1, hashParams = '') {
    const forScreen = this.targetScreen(screenDelta);
    return this.getWindow(forScreen, studyUid ? `StudyInstanceUIDs=${studyUid}${hashParams}` : '');
  }

  public async getWindow(
    screenNumber: number,
    hashParam?: string
  ): Promise<ViewerWindow | undefined> {
    if (!this.isMultimonitor) {
      return;
    }
    if (screenNumber === this.screenNumber) {
      return window;
    }
    if (this.launchWindows[screenNumber] && !this.launchWindows[screenNumber].closed) {
      return this.launchWindows[screenNumber];
    }
    return await this.createWindow(screenNumber, hashParam);
  }

  /**
   * Creates a new window showing the given url by default, or gets an existing
   * window.
   */
  public async createWindow(screenNumber: number, urlToUse?: string) {
    if (screenNumber === this.screenNumber) {
      return window;
    }
    const newScreen = this.windowsConfig?.screens[screenNumber];
    if (!newScreen) {
      return;
    }
    const { width, height, availLeft = 0, availTop = 0 } = await getScreenArea(newScreen.screen);
    const {
      width: widthPercent = 1,
      height: heightPercent = 1,
      top: topPercent = 0,
      left: leftPercent = 0,
    } = newScreen.location || {};

    const useLeft = Math.round(availLeft + leftPercent * width);
    const useTop = Math.round(availTop + topPercent * height);
    const useWidth = Math.round(width * widthPercent);
    const useHeight = Math.round(height * heightPercent);

    const baseFinalUrl = `${this.basePath}&screenNumber=${screenNumber}`;
    const finalUrl = urlToUse ? `${baseFinalUrl}#${urlToUse}` : baseFinalUrl;

    const newId = newScreen.id;
    const options = newScreen.options || '';
    const position = `screenX=${useLeft},screenY=${useTop},width=${useWidth},height=${useHeight},${options}`;

    let newWindow = window.open('', newId, position);
    if (!newWindow?.location.href.startsWith(baseFinalUrl)) {
      newWindow = window.open(finalUrl, newId, position);
    }
    if (!newWindow) {
      console.warn('Unable to launch window', finalUrl, 'called', newId, 'at', position);
      return;
    }

    // Wait for the window to fully load
    await new Promise<void>(resolve => {
      if (newWindow.document.readyState === 'complete') {
        resolve();
      } else {
        newWindow.addEventListener('load', () => resolve());
      }
    });

    this.launchWindows[screenNumber] = newWindow;
    return newWindow;
  }

  /** Launches all the windows using the initial configuration */
  public launchAll() {
    for (let i = 0; i < this.numberOfScreens; i++) {
      this.createWindow(i);
    }
  }

  /**
   * Sets the base path to use for launching other windows, based on the
   * original base path without hash values in order to preserve consistent
   * URLs so that windows are refreshed on relaunch.
   */
  public setBasePath() {
    const url = new URL(window.location.href);
    url.searchParams.delete('screenNumber');
    url.searchParams.delete('protocolId');
    url.searchParams.delete('launchAll');
    url.searchParams.set('multimonitor', url.searchParams.get('multimonitor') || 'split');
    url.hash = '';
    this.basePath = url.toString();
  }

  /**
   * Try moving the screen to the correct location - this will only work with
   * screens opened with openWindow containing no more than 1 tab.
   */
  public onModeEnter() {
    this.setBasePath();

    if (
      this.isMultimonitor &&
      (this.screenNumber === -1 || new URLSearchParams(window.location.search).has('launchAll'))
    ) {
      this.launchAll();
    }
  }
}
