import type { ComponentType, ReactNode } from 'react';
import { ServiceImplementation } from '../_shared/ServiceImplementation';

const name = 'uiModalService';

/** What `uiModalService.show` takes. */
export interface ModalOptions {
  /**
   * The component the modal shows, of any props: it receives `contentProps`
   * and the provider's `show` and `hide`.
   */
  content?: ComponentType<any> | null;
  contentProps?: Record<string, unknown> | null;
  title?: string | null;
  className?: string | null;
  shouldCloseOnEsc?: boolean;
  shouldCloseOnOverlayClick?: boolean;
  containerClassName?: string | null;
}

/** What a custom modal component receives from the provider. */
export interface ModalComponentProps {
  isOpen: boolean;
  onClose: () => void;
  title?: string;
  children: ReactNode;
}

/** What a modal provider lends to `uiModalService`. */
export interface ModalImplementation {
  /** Receives every option, unset ones as `null` or their default. */
  show: (options: Required<ModalOptions>) => void;
  hide: () => void;
  /** Renders the modal in place of the provider's default component. */
  customComponent: ComponentType<ModalComponentProps> | null;
}

class UIModalService {
  static REGISTRATION = {
    name,
    altName: 'UIModalService',
    create: (): UIModalService => {
      return new UIModalService();
    },
  };

  readonly name = name;

  private readonly implementation = new ServiceImplementation<ModalImplementation>({
    hide: () => console.warn('hide() NOT IMPLEMENTED'),
    show: () => console.warn('show() NOT IMPLEMENTED'),
    customComponent: null,
  });

  // The methods are bound to this service: a caller may keep `show` or `hide`
  // and call it later. They always reach the provider bound at call time.

  /**
   * Show a new UI modal;
   *
   * @param options - { content, contentProps, shouldCloseOnEsc, title, className, shouldCloseOnOverlayClick, containerClassName }
   */
  show = ({
    content = null,
    contentProps = null,
    title = null,
    className = null,
    shouldCloseOnEsc = true,
    shouldCloseOnOverlayClick = true,
    containerClassName = null,
  }: ModalOptions): void => {
    return this.implementation.get('show')({
      content,
      contentProps,
      shouldCloseOnEsc,
      title,
      className,
      shouldCloseOnOverlayClick,
      containerClassName,
    });
  };

  /**
   * Hides/dismisses the modal, if currently shown
   *
   * @returns void
   */
  hide = (): void => this.implementation.get('hide')();

  onModeExit(): void {
    if (this.implementation.has('hide')) {
      this.hide();
    }
  }

  /**
   * This provides flexibility in customizing the Modal's default component
   *
   * @returns The custom component, or null
   */
  getCustomComponent = (): ComponentType<ModalComponentProps> | null =>
    this.implementation.get('customComponent');

  subscribeToCustomComponent = this.implementation.subscribe;

  /**
   * Lends the service a provider's implementation, such as
   * `{ hide, show }` or `{ customComponent }`. Members left unset keep their
   * current binding.
   *
   * @returns Releases this binding. A newer binding stays in place.
   */
  setServiceImplementation = (implementation: Partial<ModalImplementation>): (() => void) =>
    this.implementation.bind(implementation);
}

export default UIModalService;
