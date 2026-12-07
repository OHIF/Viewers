import React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import GpuMemoryFailureModal from '../components/GpuMemoryFailureModal';
import WebGLBlockedBanner from '../components/WebGLBlockedBanner';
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

let attached = false;
let bannerRoot: Root | null = null;
let bannerHost: HTMLDivElement | null = null;
let lastShown: GpuMemoryFailureDetail | null = null;
let modalReady = false;
let queuedFailure: GpuMemoryFailureDetail | null = null;
let unwrapSetImplementation: (() => void) | null = null;
let readyPromise: Promise<void> | null = null;

function ensureBannerHost(): HTMLDivElement {
  if (bannerHost && document.body.contains(bannerHost)) {
    return bannerHost;
  }
  bannerHost = document.createElement('div');
  bannerHost.id = 'ohif-webgl-blocked-banner';
  document.body.appendChild(bannerHost);
  bannerRoot = createRoot(bannerHost);
  return bannerHost;
}

function showBanner(until?: number): void {
  ensureBannerHost();
  bannerRoot?.render(
    React.createElement(WebGLBlockedBanner, {
      until,
      onDismiss: hideBanner,
    })
  );
}

function hideBanner(): void {
  bannerRoot?.render(null);
}

/**
 * Show the failure dialog. Modal-open is set by GpuMemoryFailureModal on mount,
 * not here — so a no-op stub show cannot suppress the other-tab banner.
 */
function showFailureModal(
  uiModalService: UiModalService,
  detail: GpuMemoryFailureDetail
): void {
  lastShown = detail;
  hideBanner();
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

function flushQueuedFailure(uiModalService: UiModalService): void {
  if (!queuedFailure) {
    return;
  }
  const detail = queuedFailure;
  queuedFailure = null;
  showFailureModal(uiModalService, detail);
}

function isUiModalShowBound(uiModalService: UiModalService): boolean {
  return uiModalService.hasShowImplementation?.() === true;
}

function showFailureWhenReady(
  uiModalService: UiModalService,
  detail: GpuMemoryFailureDetail
): void {
  // ModalProvider may bind show after attach (child effects run before parent).
  // Re-check at event time so we do not queue forever.
  if (modalReady || isUiModalShowBound(uiModalService)) {
    modalReady = true;
    showFailureModal(uiModalService, detail);
    return;
  }

  // Keep only the latest pending failure until the modal service is ready.
  queuedFailure = detail;
  void whenUiModalShowReady(uiModalService).then(() => {
    flushQueuedFailure(uiModalService);
  });
}

/**
 * Wire CS3D GPU memory failure UI to uiModalService. Call once from cornerstone init.
 */
export function attachGpuMemoryFailureUi(uiModalService: UiModalService): () => void {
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
      flushQueuedFailure(uiModalService);
    });
  }

  const unsubFailure = subscribeGpuMemoryFailure(detail => {
    showFailureWhenReady(uiModalService, detail);
  });

  const unsubWebGL = subscribeWebGLAvailability(detail => {
    if (detail.blocked && detail.sourceTab === 'other' && !isGpuMemoryFailureModalOpen()) {
      showBanner(detail.until);
      return;
    }

    if (!detail.blocked) {
      hideBanner();

      if (lastShown?.mustReload && isGpuMemoryFailureModalOpen()) {
        void whenWebGLAvailable().then(() => {
          window.location.reload();
        });
      }
    }
  });

  const waiting = getLastGpuMemoryFailure();
  if (waiting) {
    showFailureWhenReady(uiModalService, waiting);
  }

  return () => {
    unsubFailure();
    unsubWebGL();
    unwrapSetImplementation?.();
    unwrapSetImplementation = null;
    readyPromise = null;
    queuedFailure = null;
    modalReady = false;
    hideBanner();
    bannerRoot?.unmount();
    bannerRoot = null;
    bannerHost?.remove();
    bannerHost = null;
    attached = false;
    lastShown = null;
    setGpuMemoryFailureModalOpen(false);
  };
}

export default attachGpuMemoryFailureUi;
