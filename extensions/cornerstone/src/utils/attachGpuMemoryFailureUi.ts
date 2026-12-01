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
 * Wire mock GPU memory failure UI to uiModalService. Call once from cornerstone init.
 * When CS3D #3167 lands, keep this attach point; swap the facade implementation.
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
        console.info(
          '[attachGpuMemoryFailureUi] WebGL available again; mock would reload the failed page'
        );
        // Real path: await whenWebGLAvailable then location.reload().
        // Mock keeps the modal open so reviewers can still press Reload.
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
