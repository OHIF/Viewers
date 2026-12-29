import React, { useState, createContext, useContext, useCallback, useEffect } from 'react';
import { useServiceComponent } from './useServiceComponent';
import { useTranslation } from 'react-i18next';

interface ModalOptions {
  title?: string;
  shouldCloseOnEsc?: boolean;
  shouldCloseOnOverlayClick?: boolean;
  content?: React.ComponentType<ModalContentProps>;
  contentProps?: Record<string, unknown>;
  containerClassName?: string;
}

/** What the content of a modal may use: its `contentProps`, `show` and `hide`. */
type ModalContentProps = Partial<
  Record<string, unknown> & {
    show: (options: Partial<ModalOptions>) => void;
    hide: () => void;
  }
>;

interface ModalContextType {
  show: (options: Partial<ModalOptions>) => void;
  hide: () => void;
  containerClassName?: string;
}

interface ModalComponentProps {
  isOpen: boolean;
  onClose: () => void;
  title?: string;
  children: React.ReactNode;
}

const ModalContext = createContext<ModalContextType | null>(null);

export const useModal = () => {
  const ctx = useContext(ModalContext);
  if (!ctx) {
    throw new Error('useModal must be used within a ModalProvider');
  }
  return ctx;
};

const DEFAULT_OPTIONS: ModalOptions = {
  title: '',
  shouldCloseOnEsc: true,
};

interface ModalService {
  /** Returns the release of the binding, which the provider calls on unmount. */
  setServiceImplementation: (implementation: ModalContextType) => (() => void) | void;
  subscribeToCustomComponent?: (notify: () => void) => () => void;
  getCustomComponent: () => React.ComponentType<ModalComponentProps> | null;
}

interface ModalProviderProps {
  children: React.ReactNode;
  modal: React.ComponentType<ModalComponentProps>;
  service?: ModalService | null;
}

const ModalProvider: React.FC<ModalProviderProps> = ({
  children,
  modal: ModalComponent,
  service = null,
}) => {
  const { t } = useTranslation('Modals');
  const [options, setOptions] = useState<ModalOptions>(DEFAULT_OPTIONS);

  const ModalContent = options.content;

  const show = useCallback((props: Partial<ModalOptions>) => {
    setOptions(prev => ({ ...prev, ...props }));
  }, []);

  const hide = useCallback(() => {
    setOptions(DEFAULT_OPTIONS);
  }, []);

  // Released on unmount. The release leaves a newer provider's binding alone.
  useEffect(() => service?.setServiceImplementation({ show, hide }), [hide, service, show]);

  const { title } = options;

  const CustomModal = useServiceComponent(service);
  const RenderedModal = CustomModal || ModalComponent;

  return (
    <ModalContext.Provider value={{ show, hide }}>
      {ModalContent &&
        React.createElement(RenderedModal, {
          ...options,
          isOpen: true,
          onClose: hide,
          title: title ? t(title) : title,
          children: (
            <ModalContent
              {...options.contentProps}
              show={show}
              hide={hide}
            />
          ),
        })}
      {children}
    </ModalContext.Provider>
  );
};

export { ModalProvider };
export const ModalConsumer = ModalContext.Consumer;
