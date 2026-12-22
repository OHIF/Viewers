import type { ComponentType } from 'react';
import { ServiceImplementation } from '../_shared/ServiceImplementation';
import type { DialogOptions } from './types';

const name = 'uiDialogService';

type Position = { x: number; y: number };

/** What a dialog provider lends to `uiDialogService`. */
export interface DialogImplementation {
  show: (options: DialogOptions) => string;
  hide: (id: string) => void;
  hideAll: () => void;
  isEmpty: () => boolean;
  updatePosition: (id: string, position: Position) => void;
  /** Renders each dialog in place of the provider's default component. */
  customComponent: ComponentType<DialogOptions> | null;
}

class UIDialogService {
  static REGISTRATION = {
    name,
    altName: 'UIDialogService',
    create: (): UIDialogService => {
      return new UIDialogService();
    },
  };

  readonly name = name;

  private readonly implementation = new ServiceImplementation<DialogImplementation>({
    show: () => {
      console.warn('show() NOT IMPLEMENTED');
      return '';
    },
    hide: () => console.warn('hide() NOT IMPLEMENTED'),
    hideAll: () => console.warn('hideAll() NOT IMPLEMENTED'),
    isEmpty: () => {
      console.warn('isEmpty() NOT IMPLEMENTED');
      return true;
    },
    updatePosition: () => console.warn('updatePosition() NOT IMPLEMENTED'),
    customComponent: null,
  });

  // The methods are bound to this service: a caller may keep `show` or `hide`
  // and call it later. They always reach the provider bound at call time.

  /**
   * Show a new UI dialog
   *
   * @param options - The dialog options
   * @returns The dialog id
   */
  show = (options: DialogOptions): string => this.implementation.get('show')(options);

  /**
   * Hide a specific dialog by id
   *
   * @param id - The dialog id to hide
   */
  hide = (id: string): void => this.implementation.get('hide')(id);

  /**
   * Hide all currently shown dialogs
   */
  hideAll = (): void => this.implementation.get('hideAll')();

  onModeExit(): void {
    if (this.implementation.has('hideAll')) {
      this.hideAll();
    }
  }

  /**
   * Check if there are any dialogs currently shown
   *
   * @returns True if no dialogs are shown
   */
  isEmpty = (): boolean => this.implementation.get('isEmpty')();

  /**
   * Update the position of a specific dialog by id
   *
   * @param id - The dialog id to update
   * @param position - The new position
   */
  updatePosition = (id: string, position: Position): void =>
    this.implementation.get('updatePosition')(id, position);

  /**
   * This provides flexibility in customizing the Dialog's default component
   *
   * @returns The custom component, or null
   */
  getCustomComponent = (): ComponentType<DialogOptions> | null =>
    this.implementation.get('customComponent');

  subscribeToCustomComponent = this.implementation.subscribe;

  /**
   * Lends the service a provider's implementation. Members left unset keep
   * their current binding.
   *
   * @returns Releases this binding. A newer binding stays in place.
   */
  setServiceImplementation = (implementation: Partial<DialogImplementation>): (() => void) =>
    this.implementation.bind(implementation);
}

export default UIDialogService;
