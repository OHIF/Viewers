import React, { useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { EVENTS } from '@cornerstonejs/core';
import { Button } from '@ohif/ui-next';
import { hasFailedVideo } from '../utils/hasFailedVideo';

const VIDEO_FAILED =
  'Could not display the requested video frame. The previous frame is still shown.';
const MISSING_IMAGES = {
  some: 'Some images are not loaded.',
  all: 'The images are not loaded.',
};

/**
 * A mount can fail, and a video can stop, while the previous picture remains on screen. A pane can
 * also show its series without some or all of the images.
 */
export default function ViewportMountStatus({
  viewportId,
  element,
  service,
}: {
  viewportId: string;
  element: HTMLDivElement | null;
  service: AppTypes.CornerstoneViewportService;
}) {
  const { t } = useTranslation('ViewportGrid');
  const status = useSyncExternalStore(
    notify => {
      const { unsubscribe } = service.subscribe(service.EVENTS.RENDER_STATE_CHANGED, notify);
      // The error of a video does not bubble.
      element?.addEventListener('error', notify, true);
      element?.addEventListener(EVENTS.DISPLAY_SETS_CHANGED, notify);
      return () => {
        unsubscribe();
        element?.removeEventListener('error', notify, true);
        element?.removeEventListener(EVENTS.DISPLAY_SETS_CHANGED, notify);
      };
    },
    () => {
      const { status, missingImages } = service.getRenderState(viewportId) ?? {};
      if (status === 'requested' || status === 'failed') {
        return status;
      }
      return hasFailedVideo(element) ? 'videoFailed' : missingImages;
    }
  );

  if (status === 'requested') {
    return (
      <span
        className="pointer-events-none absolute left-1/2 top-1/2 z-10 -translate-x-1/2 rounded bg-black/70 px-3 py-1 text-sm text-white"
        role="status"
      >
        {t('Loading images', 'Loading images…')}
      </span>
    );
  }
  if (status === 'some' || status === 'all') {
    // A picture can be there, also in a small pane: one line over the window level text, and only
    // the button takes the pointer.
    return (
      <div
        className="pointer-events-none absolute inset-x-1 bottom-[52px] z-10 flex justify-center"
        data-cy="viewport-missing-images"
        role="alert"
      >
        <div className="bg-black/85 flex items-center gap-1.5 rounded px-1.5 py-0.5 text-xs text-white">
          {t(`Messages:${MISSING_IMAGES[status]}`, MISSING_IMAGES[status])}
          <Button
            size="sm"
            className="pointer-events-auto"
            onClick={() => service.retryImages(viewportId)}
          >
            {t('Messages:Retry', 'Retry')}
          </Button>
        </div>
      </div>
    );
  }
  if (status !== 'failed' && status !== 'videoFailed') {
    return null;
  }
  const isVideo = status === 'videoFailed';
  return (
    <div
      className="bg-black/85 absolute inset-x-2 top-1/2 z-10 flex items-center justify-center gap-2 rounded p-2 text-sm text-white"
      data-cy={isVideo ? 'viewport-video-error' : 'viewport-mount-error'}
      role="alert"
    >
      {isVideo
        ? t(`Messages:${VIDEO_FAILED}`, VIDEO_FAILED)
        : t('Could not display the requested images', 'Could not display the requested images.')}
      <Button
        size="sm"
        onClick={() => service.retryMount(viewportId)}
      >
        {isVideo ? t('Messages:Retry', 'Retry') : t('Retry')}
      </Button>
    </div>
  );
}
