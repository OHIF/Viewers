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

type UiModalService = {
  show: (options: {
    content: React.ComponentType;
    contentProps?: Record<string, unknown>;
    title?: string;
    containerClassName?: string;
  }) => void;
  hide: () => void;
};

let attached = false;
let bannerRoot: Root | null = null;
let bannerHost: HTMLDivElement | null = null;
let lastShown: GpuMemoryFailureDetail | null = null;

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

function showFailureModal(
  uiModalService: UiModalService,
  detail: GpuMemoryFailureDetail
): void {
  lastShown = detail;
  hideBanner();
  setGpuMemoryFailureModalOpen(true);
  uiModalService.show({
    title: 'GPU memory failure',
    content: GpuMemoryFailureModal as React.ComponentType,
    contentProps: { detail },
    containerClassName: 'max-w-lg',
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

  const unsubFailure = subscribeGpuMemoryFailure(detail => {
    showFailureModal(uiModalService, detail);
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
    showFailureModal(uiModalService, waiting);
  }

  return () => {
    unsubFailure();
    unsubWebGL();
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
