import { PubSubService } from '../_shared/pubSubServiceInterface';
import { ServiceImplementation } from '../_shared/ServiceImplementation';
import type { ViewportDialog, ViewportDialogImplementation, ViewportDialogOptions } from './types';

/**
 * Shows one prompt at a time inside a viewport pane. The service owns the
 * prompt and `ViewportDialogProvider` renders it. A prompt's handlers act only
 * while it is shown: once a newer prompt replaces it, or it is hidden, or its
 * mode exits, they do nothing, so it can neither answer nor hide the prompt of
 * another pane.
 */
class UIViewportDialogService extends PubSubService {
  public static readonly EVENTS = {};
  public static REGISTRATION = {
    name: 'uiViewportDialogService',
    altName: 'UIViewportDialogService',
    create: (): UIViewportDialogService => new UIViewportDialogService(),
  };

  private dialog: ViewportDialog | null = null;
  private readonly stateListeners = new Set<{ notify: () => void }>();

  // Another renderer may follow the prompt. The service keeps it either way.
  private readonly implementation = new ServiceImplementation<ViewportDialogImplementation>({
    show: () => {},
    hide: () => {},
  });

  constructor() {
    super(UIViewportDialogService.EVENTS);
  }

  /** The shown prompt, or null. */
  public getState = (): ViewportDialog | null => this.dialog;

  /**
   * Calls `notify` after each change of `getState()`. Survives `reset()`, as
   * the provider outlives modes.
   *
   * @returns Removes this subscription only.
   */
  public subscribeToState = (notify: () => void): (() => void) => {
    const listener = { notify };
    this.stateListeners.add(listener);
    return () => {
      this.stateListeners.delete(listener);
    };
  };

  /** Shows a prompt in `options.viewportId` in place of any shown prompt. */
  public show = (options: ViewportDialogOptions): void => {
    const { viewportId, id, type, message, actions, onSubmit, onOutsideClick, onKeyPress } =
      options;
    const whileShown = <A extends unknown[]>(handler?: (...args: A) => void) =>
      handler &&
      ((...args: A) => {
        if (this.dialog === dialog) {
          handler(...args);
        }
      });
    const dialog: ViewportDialog = {
      viewportId,
      id,
      type,
      message,
      actions,
      onSubmit: whileShown(onSubmit),
      onOutsideClick: whileShown(onOutsideClick),
      onKeyPress: whileShown(onKeyPress),
    };
    this.publish(dialog);
    this.implementation.get('show')(dialog);
  };

  /** Hides the shown prompt without calling any of its handlers. */
  public hide = (): void => {
    this.publish(null);
    this.implementation.get('hide')();
  };

  /**
   * A prompt belongs to the mode that showed it: a pane of the next mode with
   * the same id must not show it.
   */
  public onModeExit(): void {
    this.hide();
  }

  /**
   * Lets another renderer follow the prompt with `{ show, hide }`.
   *
   * @returns Releases this binding. A newer binding stays in place.
   */
  public setServiceImplementation = (
    implementation: Partial<ViewportDialogImplementation>
  ): (() => void) => this.implementation.bind(implementation);

  private publish(dialog: ViewportDialog | null): void {
    if (dialog === this.dialog) {
      return;
    }
    this.dialog = dialog;
    this.stateListeners.forEach(listener => listener.notify());
  }
}

export default UIViewportDialogService;
