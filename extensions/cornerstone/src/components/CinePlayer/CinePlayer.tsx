import React, { useEffect, useSyncExternalStore } from 'react';
import { CinePlayer as DefaultPlayer, useCine, useViewportGrid } from '@ohif/ui-next';
import { EVENTS, PlanarViewport } from '@cornerstonejs/core';
import { utilities } from '@cornerstonejs/tools';
import { useCustomization } from '@ohif/core';
import { useAppConfig } from '@state';
import { dynamicSource, videoFrameRate } from '../../initCineService';
import { useViewportDisplaySets } from '../../hooks/useViewportDisplaySets';

export default function CinePlayer({
  enabledVPElement: element,
  viewportId,
}: {
  enabledVPElement: HTMLDivElement;
  viewportId: string;
  servicesManager: AppTypes.ServicesManager;
}) {
  const [{ isCineEnabled, cines }, service] = useCine();
  const [{ activeViewportId }] = useViewportGrid();
  const [config] = useAppConfig();
  const { viewport, backgroundDisplaySet } = useViewportDisplaySets(viewportId);
  const sourceId = backgroundDisplaySet?.displaySetInstanceUID;
  const dynamic = sourceId && dynamicSource(viewport);
  const group = useSyncExternalStore(
    notify => {
      element?.addEventListener(EVENTS.VIEWPORT_DIMENSION_GROUP_CHANGED, notify);
      return () => element?.removeEventListener(EVENTS.VIEWPORT_DIMENSION_GROUP_CHANGED, notify);
    },
    () => dynamicSource(viewport)?.group
  );
  const modalities = useCustomization<string[]>('autoCineModalities');
  const Player = useCustomization<typeof DefaultPlayer>('cinePlayer') ?? DefaultPlayer;
  const autoEnable = !!dynamic || modalities?.includes(backgroundDisplaySet?.Modality);
  const duration = Number(backgroundDisplaySet?.FrameTime);
  const hasFrameTime = Number.isFinite(duration) && duration > 0;
  // A pane keeps its viewport for the next video, so the speed follows the source too.
  const videoRate = sourceId && videoFrameRate(viewport);
  const defaultRate = videoRate || (hasFrameTime ? Math.max(1, Math.round(1000 / duration)) : 24);
  const autoPlay = hasFrameTime && config.autoPlayCine;
  const playback = cines[viewportId];
  const frameRate = playback?.frameRate ?? defaultRate;
  const playing = playback?.isPlaying ?? false;
  const ownsTimer = playing && playback.owner === viewportId;

  useEffect(() => {
    if (
      sourceId &&
      autoEnable &&
      viewportId === activeViewportId &&
      !service.isViewportCineClosed(viewportId)
    ) {
      service.setIsCineEnabled(true);
    }
  }, [activeViewportId, autoEnable, viewportId, service, sourceId]);

  useEffect(() => {
    if (sourceId && element && isCineEnabled && autoPlay) {
      service.setCine({ id: viewportId, frameRate: defaultRate, isPlaying: true });
    }
  }, [service, viewportId, element, sourceId, isCineEnabled, autoPlay, defaultRate]);

  useEffect(() => () => service.releaseViewport(viewportId), [service, viewportId]);

  useEffect(() => {
    if (!element || !sourceId || !isCineEnabled || !ownsTimer) {
      return;
    }
    // A frame step, a tool or a frame that does not decode can stop playback outside the player.
    const stopped = utilities.cine.Events.CLIP_STOPPED;
    const onStop = () => service.setCine({ id: viewportId, isPlaying: false });
    element.addEventListener(stopped, onStop);
    element.addEventListener('error', onStop, true);
    service.playClip(element, { framesPerSecond: frameRate, viewportId });
    return () => {
      element.removeEventListener(stopped, onStop);
      element.removeEventListener('error', onStop, true);
      service.stopClip(element, { viewportId });
    };
  }, [element, sourceId, service, isCineEnabled, ownsTimer, viewportId, frameRate]);

  if (
    !isCineEnabled ||
    !sourceId ||
    !element ||
    (!dynamic && !videoRate && !(viewport instanceof PlanarViewport))
  ) {
    return null;
  }
  return React.createElement(Player, {
    key: sourceId,
    className: 'absolute left-1/2 bottom-3 -translate-x-1/2',
    frameRate,
    // The slowest speed that a browser plays is 1/16 of the normal one.
    minFrameRate: videoRate ? Math.ceil(videoRate / 16) : undefined,
    isPlaying: playing,
    onClose: () => {
      service.setViewportCineClosed(viewportId);
      service.setIsCineEnabled(false);
    },
    onPlayPauseChange: isPlaying => service.setCine({ id: viewportId, frameRate, isPlaying }),
    onFrameRateChange: rate => service.setCine({ id: viewportId, frameRate: rate }),
    dynamicInfo: dynamic && {
      dimensionGroupNumber: group,
      numDimensionGroups: dynamic.volume.numDimensionGroups,
      label: dynamic.volume.splittingTag,
    },
    updateDynamicInfo: ({ dimensionGroupNumber }) => {
      // As the viewport is now: a pin to the group on display draws nothing here.
      const current = viewport?.isDestroyed ? undefined : dynamicSource(viewport);
      if (!current || current.volume !== dynamic?.volume) {
        return;
      }
      if (current.independent) {
        current.viewport.setViewState({ dimensionGroupNumber });
        current.viewport.render();
      } else {
        current.volume.dimensionGroupNumber = dimensionGroupNumber;
      }
    },
  });
}
