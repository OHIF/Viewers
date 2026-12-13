import React, { useEffect, useState } from 'react';
import { useCine, type CinePlayer } from '@ohif/ui-next';
import { useCustomization } from '@ohif/core';
import { Enums, utilities } from '@cornerstonejs/core';
import type { Types } from '@cornerstonejs/core';
import { useAppConfig } from '@state';

type Props = withAppTypes<{ enabledVPElement: HTMLElement; viewportId: string }>;

function WrappedCinePlayer(props: Props) {
  const player = useCustomization<typeof CinePlayer>('cinePlayer');
  return player ? (
    <ViewportCine
      {...props}
      player={player}
    />
  ) : null;
}

function ViewportCine({
  enabledVPElement,
  viewportId,
  servicesManager,
  player: CinePlayerComponent,
}: Props & { player: typeof CinePlayer }) {
  const { displaySetService, viewportGridService, cornerstoneViewportService, cineService } =
    servicesManager.services;
  const [{ isCineEnabled, cines }] = useCine();
  const [newStackFrameRate, setNewStackFrameRate] = useState(24);
  const [dynamicInfo, setDynamicInfo] = useState(null);
  const [appConfig] = useAppConfig();
  const autoPlay = !!appConfig.autoPlayCine;
  const cine = cines?.[viewportId];
  const isPlaying = !!cine?.isPlaying;
  const fps = cine?.frameRate ?? 24;

  useEffect(() => {
    if (!enabledVPElement || !isCineEnabled) return;
    function readSource() {
      const pane = viewportGridService.getState().viewports.get(viewportId);
      if (!pane) return;
      const sets = pane.displaySetInstanceUIDs
        .map(id => displaySetService.getDisplaySetByUID(id))
        .filter(Boolean);
      const frameTime = sets.find(ds => ds.FrameRate)?.FrameRate;
      const frameRate = frameTime ? Math.round(1000 / frameTime) : 24;
      const playing =
        cineService.getState()?.cines?.[viewportId]?.isPlaying || (frameTime && autoPlay);
      const source = sets.find(ds => ds.isDynamicVolume);
      const volume = source && cornerstoneViewportService.getDynamicVolume(viewportId);
      setDynamicInfo(
        volume
          ? {
              volumeId: volume.volumeId,
              dimensionGroupNumber: utilities.getViewportDimensionGroup(
                cornerstoneViewportService.getCornerstoneViewport(viewportId),
                volume
              ),
              numDimensionGroups: volume.numDimensionGroups,
              label: source.dynamicVolumeInfo?.splittingTag,
            }
          : null
      );
      if (playing) cineService.setIsCineEnabled(true);
      cineService.setCine({ id: viewportId, isPlaying: playing || undefined, frameRate });
      setNewStackFrameRate(frameRate);
    }
    const onSource = (event: Types.EventTypes.DisplaySetsChangedEvent) => {
      if (event.detail.sourceChanged) readSource();
    };
    const onGroup = (event: Types.EventTypes.ViewportDimensionGroupChangedEvent) => {
      const { volumeId, dimensionGroupNumber, numDimensionGroups } = event.detail;
      setDynamicInfo(current =>
        current?.volumeId === volumeId
          ? { ...current, dimensionGroupNumber, numDimensionGroups }
          : current
      );
    };
    readSource();
    enabledVPElement.addEventListener(Enums.Events.DISPLAY_SETS_CHANGED, onSource);
    enabledVPElement.addEventListener(Enums.Events.VIEWPORT_DIMENSION_GROUP_CHANGED, onGroup);
    return () => {
      enabledVPElement.removeEventListener(Enums.Events.DISPLAY_SETS_CHANGED, onSource);
      enabledVPElement.removeEventListener(Enums.Events.VIEWPORT_DIMENSION_GROUP_CHANGED, onGroup);
      cineService.setCine({ id: viewportId, isPlaying: false });
    };
  }, [
    enabledVPElement,
    isCineEnabled,
    viewportId,
    autoPlay,
    cineService,
    viewportGridService,
    displaySetService,
    cornerstoneViewportService,
  ]);

  useEffect(() => {
    if (!enabledVPElement || !isCineEnabled || !isPlaying) return;
    cineService.playClip(enabledVPElement, { framesPerSecond: Math.max(fps, 1), viewportId });
    return () => cineService.stopClip(enabledVPElement, { viewportId });
  }, [enabledVPElement, isCineEnabled, isPlaying, viewportId, fps, cineService]);

  if (!isCineEnabled) return null;
  const updateDynamicInfo = ({ dimensionGroupNumber }) =>
    cornerstoneViewportService.setDimensionGroupNumber(viewportId, dimensionGroupNumber);

  return (
    <CinePlayerComponent
      className="absolute left-1/2 bottom-3 -translate-x-1/2"
      frameRate={newStackFrameRate}
      isPlaying={isPlaying}
      onClose={() => {
        // also stop the clip
        cineService.setCine({
          id: viewportId,
          isPlaying: false,
        });
        cineService.setIsCineEnabled(false);
        cineService.setViewportCineClosed(viewportId);
      }}
      onPlayPauseChange={isPlaying => {
        cineService.setCine({
          id: viewportId,
          isPlaying,
        });
      }}
      onFrameRateChange={frameRate =>
        cineService.setCine({
          id: viewportId,
          frameRate,
        })
      }
      dynamicInfo={dynamicInfo}
      updateDynamicInfo={updateDynamicInfo}
    />
  );
}

export default WrappedCinePlayer;
