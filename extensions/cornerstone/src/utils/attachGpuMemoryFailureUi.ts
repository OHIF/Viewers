import React from 'react';
import { setGpuFailureErrorBoundarySuppress } from '@ohif/ui-next';
import GpuMemoryFailureModal from '../components/GpuMemoryFailureModal';
import {
  getLastGpuMemoryFailure,
  isGpuMemoryFailureModalOpen,
  setGpuMemoryFailureModalOpen,
  subscribeGpuMemoryFailure,
  subscribeWebGLAvailability,
  whenWebGLAvailable,
} from './gpuMemoryFacade';
import type { GpuMemoryFailureDetail } from './gpuMemoryTypes';

type ModalShowOptions = {
  content: React.ComponentType;
  contentProps?: Record<string, unknown>;
  title?: string;
  containerClassName?: string;
};

type UiModalService = {
  show: (options: ModalShowOptions) => void;
  hide: () => void;
  hasShowImplementation?: () => boolean;
  setServiceImplementation?: (implementation: {
    show?: (options: ModalShowOptions) => void;
    hide?: () => void;
    customComponent?: unknown;
  }) => void;
};

type UiNotificationService = {
  show: (notification: {
    id?: string;
    title: string;
    message: string;
    type?: 'success' | 'error' | 'info' | 'warning' | 'loading';
    position?: string;
    autoClose?: boolean;
    duration?: number;
    action?: { label: string; onClick: () => void };
  }) => string | void;
  hide: (id: string) => void;
};

const WEBGL_BLOCKED_BANNER_ID = 'ohif-webgl-blocked-banner';

let attached = false;
let bannerNotificationId: string | null = null;
let lastShown: GpuMemoryFailureDetail | null = null;
let modalReady = false;
let queuedFailure: GpuMemoryFailureDetail | null = null;
let unwrapSetImplementation: (() => void) | null = null;
let readyPromise: Promise<void> | null = null;

function showBanner(uiNotificationService: UiNotificationService | undefined, until?: number): void {
  if (!uiNotificationService?.show) {
    return;
  }

  const untilText = until ? new Date(until).toLocaleTimeString() : 'WebGL is available';

  // Dismiss any previous banner before showing an updated countdown.
  if (bannerNotificationId) {
    uiNotificationService.hide(bannerNotificationId);
    bannerNotificationId = null;
  }

  const id = uiNotificationService.show({
    id: WEBGL_BLOCKED_BANNER_ID,
    title: 'WebGL blocked',
    message: `Another tab of this site had a GPU failure. Large loads wait until ${untilText}.`,
    type: 'warning',
    position: 'bottom-right',
    autoClose: false,
    action: {
      label: 'Dismiss',
      onClick: () => hideBanner(uiNotificationService),
    },
  });

  bannerNotificationId = typeof id === 'string' ? id : WEBGL_BLOCKED_BANNER_ID;
}

function hideBanner(uiNotificationService: UiNotificationService | undefined): void {
  if (!uiNotificationService?.hide || !bannerNotificationId) {
    bannerNotificationId = null;
    return;
  }
  uiNotificationService.hide(bannerNotificationId);
  bannerNotificationId = null;
}

/**
 * Show the failure dialog. Modal-open is set by GpuMemoryFailureModal on mount,
 * not here — so a no-op stub show cannot suppress the other-tab banner.
 */
function showFailureModal(
  uiModalService: UiModalService,
  uiNotificationService: UiNotificationService | undefined,
  detail: GpuMemoryFailureDetail
): void {
  lastShown = detail;
  // Suppress the generic ErrorBoundary toast before React mounts the modal.
  setGpuFailureErrorBoundarySuppress(true);
  hideBanner(uiNotificationService);
  uiModalService.show({
    title: 'GPU memory failure',
    content: GpuMemoryFailureModal as React.ComponentType,
    contentProps: { detail },
    containerClassName: 'max-w-lg',
  });
}

/**
 * ModalProvider registers show/hide in a mount effect after init. Hook
 * setServiceImplementation so a restored crash (or an early failure event)
 * waits for a real show before opening.
 */
function whenUiModalShowReady(uiModalService: UiModalService): Promise<void> {
  if (modalReady) {
    return Promise.resolve();
  }

  if (readyPromise) {
    return readyPromise;
  }

  if (!uiModalService.setServiceImplementation) {
    modalReady = true;
    return Promise.resolve();
  }

  readyPromise = new Promise(resolve => {
    const previousSet = uiModalService.setServiceImplementation.bind(uiModalService);

    const finish = () => {
      modalReady = true;
      readyPromise = null;
      unwrapSetImplementation?.();
      unwrapSetImplementation = null;
      resolve();
    };

    unwrapSetImplementation = () => {
      uiModalService.setServiceImplementation = previousSet;
    };

    uiModalService.setServiceImplementation = implementation => {
      previousSet(implementation);
      if (implementation?.show) {
        finish();
      }
    };
  });

  return readyPromise;
}

function flushQueuedFailure(
  uiModalService: UiModalService,
  uiNotificationService: UiNotificationService | undefined
): void {
  if (!queuedFailure) {
    return;
  }
  const detail = queuedFailure;
  queuedFailure = null;
  showFailureModal(uiModalService, uiNotificationService, detail);
}

function isUiModalShowBound(uiModalService: UiModalService): boolean {
  return uiModalService.hasShowImplementation?.() === true;
}

function showFailureWhenReady(
  uiModalService: UiModalService,
  uiNotificationService: UiNotificationService | undefined,
  detail: GpuMemoryFailureDetail
): void {
  // ModalProvider may bind show after attach (child effects run before parent).
  // Re-check at event time so we do not queue forever.
  if (modalReady || isUiModalShowBound(uiModalService)) {
    modalReady = true;
    showFailureModal(uiModalService, uiNotificationService, detail);
    return;
  }

  // Keep only the latest pending failure until the modal service is ready.
  queuedFailure = detail;
  void whenUiModalShowReady(uiModalService).then(() => {
    flushQueuedFailure(uiModalService, uiNotificationService);
  });
}

/**
 * Wire CS3D GPU memory failure UI to uiModalService / uiNotificationService.
 * Call once from cornerstone init.
 */
export function attachGpuMemoryFailureUi(
  uiModalService: UiModalService,
  uiNotificationService?: UiNotificationService
): () => void {
  if (attached || !uiModalService) {
    return () => undefined;
  }
  attached = true;
  modalReady = isUiModalShowBound(uiModalService);
  queuedFailure = null;

  // Hook before ModalProvider's setServiceImplementation when attach runs first
  // (Mode child effect before ModalProvider parent effect).
  if (!modalReady) {
    void whenUiModalShowReady(uiModalService).then(() => {
      flushQueuedFailure(uiModalService, uiNotificationService);
    });
  }

  const unsubFailure = subscribeGpuMemoryFailure(detail => {
    // Before the modal mounts — covers the race with window error/rejection.
    setGpuFailureErrorBoundarySuppress(true);
    showFailureWhenReady(uiModalService, uiNotificationService, detail);
  });

  const unsubWebGL = subscribeWebGLAvailability(detail => {
    if (detail.blocked && detail.sourceTab === 'other' && !isGpuMemoryFailureModalOpen()) {
      showBanner(uiNotificationService, detail.until);
      return;
    }

    if (!detail.blocked) {
      hideBanner(uiNotificationService);

      if (lastShown?.mustReload && isGpuMemoryFailureModalOpen()) {
        void whenWebGLAvailable().then(() => {
          window.location.reload();
        });
      }
    }
  });

  const waiting = getLastGpuMemoryFailure();
  if (waiting) {
    setGpuFailureErrorBoundarySuppress(true);
    showFailureWhenReady(uiModalService, uiNotificationService, waiting);
  }

  return () => {
    unsubFailure();
    unsubWebGL();
    unwrapSetImplementation?.();
    unwrapSetImplementation = null;
    readyPromise = null;
    queuedFailure = null;
    modalReady = false;
    hideBanner(uiNotificationService);
    attached = false;
    lastShown = null;
    setGpuMemoryFailureModalOpen(false);
    setGpuFailureErrorBoundarySuppress(false);
  };
}

export default attachGpuMemoryFailureUi;
