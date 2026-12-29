import React, { useEffect, useState } from 'react';
import { useCine, useViewportGrid } from '@ohif/ui-next';
import { utils as cornerstoneUtils } from '@ohif/extension-cornerstone';
import { Enums, eventTarget } from '@cornerstonejs/core';

import DynamicVolumeControls from './DynamicVolumeControls';
import {
  getDynamicVolume,
  getIncompleteDimensionGroups,
  getShownDimensionGroup,
  getUnloadedDimensionGroups,
  paneShows,
  selectDynamicDisplaySet,
  showDimensionGroup,
  type DynamicVolume,
} from '../utils/dynamicVolume';
import {
  computeImageFromDimensionGroups,
  dimensionGroupsOf,
  getComputedDisplaySet,
  type ComputedDisplaySet,
  type ComputedImageOperation,
} from '../utils/computedImages';

const DEFAULT_FRAME_RATE = 20;

type ViewportDimensionGroupEvent = CustomEvent<{ viewportId?: string }>;

/** The display set that computing the image wrote, or the message of the error that it threw. */
function tryComputeImage(compute: () => ComputedDisplaySet): {
  displaySet?: ComputedDisplaySet;
  error?: string;
} {
  try {
    return { displaySet: compute() };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}
type VolumeEvent = CustomEvent<{ volumeId?: string }>;

/** The dimension groups that are not in, and the state of the load that brings them. */
function readLoad(volume: DynamicVolume | undefined) {
  return {
    unloadedDimensionGroups: volume ? getUnloadedDimensionGroups(volume) : [],
    state: volume ? cornerstoneUtils.getVolumeLoadState(volume) : undefined,
  };
}

/**
 * The controls of the 4D series: its playback and its dimension group in the
 * active pane, and the image computed from a range of its dimension groups.
 *
 * A pane that has a dimension group of its own steps alone; a pane that
 * follows the series steps the shared group, as Cornerstone's cine does. The
 * playback is the cine state of the active pane, which its cine player plays.
 *
 * The panes say whether the computed image shows, so the panel tells it the
 * same after a stage change. An operation computes once the dimension groups
 * that it reads have loaded.
 */
export default function PanelGenerateImage({ servicesManager, commandsManager }: withAppTypes) {
  const { cornerstoneViewportService, displaySetService, uiNotificationService } =
    servicesManager.services;

  const [{ cines }, cineService] = useCine();
  const [{ activeViewportId, viewports }] = useViewportGrid();
  const content = viewports.get(activeViewportId)?.content;

  const [dynamicDisplaySet, setDynamicDisplaySet] = useState<AppTypes.DisplaySet | undefined>(() =>
    selectDynamicDisplaySet(displaySetService.getActiveDisplaySets(), content)
  );
  const [volume, setVolume] = useState<DynamicVolume | undefined>(() =>
    getDynamicVolume(dynamicDisplaySet)
  );
  const [computedDisplaySetUID, setComputedDisplaySetUID] = useState<string | undefined>(
    () =>
      dynamicDisplaySet &&
      getComputedDisplaySet(displaySetService, dynamicDisplaySet.displaySetInstanceUID)
        ?.displaySetInstanceUID
  );
  const [dimensionGroupRange, setDimensionGroupRange] = useState<[number, number]>([
    1,
    volume?.numDimensionGroups ?? 1,
  ]);
  const [dimensionGroupNumber, setDimensionGroupNumber] = useState<number | undefined>(undefined);
  const [load, setLoad] = useState(() => readLoad(volume));

  const playback = cines?.[activeViewportId];
  const isPlaying = playback?.isPlaying ?? false;
  const frameRate = playback?.frameRate ?? DEFAULT_FRAME_RATE;
  const isComputedShown =
    !!computedDisplaySetUID &&
    [...viewports.values()].some(pane => paneShows(pane.content, computedDisplaySetUID));

  // The 4D series and its volume, which a pane makes when it mounts the series.
  useEffect(() => {
    let current = volume;
    const update = () => {
      const displaySet = selectDynamicDisplaySet(displaySetService.getActiveDisplaySets(), content);
      const next = getDynamicVolume(displaySet);
      setDynamicDisplaySet(displaySet);
      setComputedDisplaySetUID(
        displaySet &&
          getComputedDisplaySet(displaySetService, displaySet.displaySetInstanceUID)
            ?.displaySetInstanceUID
      );
      if (next === current) {
        return;
      }
      current = next;
      setVolume(next);
      setDimensionGroupRange([1, next?.numDimensionGroups ?? 1]);
    };
    update();
    const { unsubscribe } = cornerstoneViewportService.subscribe(
      cornerstoneViewportService.EVENTS.VIEWPORT_DATA_CHANGED,
      update
    );
    return unsubscribe;
  }, [content, cornerstoneViewportService, displaySetService, volume]);

  // The dimension groups of the 4D series that have not loaded, and whether they still can.
  useEffect(() => {
    if (!volume) {
      return;
    }
    const update = () => setLoad(readLoad(volume));
    const onLoaded = (evt: Event) => {
      if ((evt as VolumeEvent).detail?.volumeId === volume.volumeId) {
        update();
      }
    };
    const events = [
      Enums.Events.DYNAMIC_VOLUME_DIMENSION_GROUP_LOADED,
      Enums.Events.IMAGE_VOLUME_LOADING_COMPLETED,
      Enums.Events.IMAGE_VOLUME_LOADING_CANCELLED,
    ];
    update();
    events.forEach(event => eventTarget.addEventListener(event, onLoaded));
    // A pane that mounts the series again asks for the images that failed.
    const { unsubscribe } = cornerstoneViewportService.subscribe(
      cornerstoneViewportService.EVENTS.VIEWPORT_DATA_CHANGED,
      update
    );
    return () => {
      events.forEach(event => eventTarget.removeEventListener(event, onLoaded));
      unsubscribe();
    };
  }, [volume, cornerstoneViewportService]);

  // The dimension group that the active pane shows: its own, or the shared one.
  useEffect(() => {
    if (!volume) {
      return;
    }
    const update = () => {
      const viewport = activeViewportId
        ? cornerstoneViewportService.getCornerstoneViewport(activeViewportId)
        : null;
      setDimensionGroupNumber(getShownDimensionGroup(viewport ?? undefined, volume));
    };
    const onViewportDimensionGroup = (evt: Event) => {
      if ((evt as ViewportDimensionGroupEvent).detail?.viewportId === activeViewportId) {
        update();
      }
    };
    update();
    eventTarget.addEventListener(
      Enums.Events.VIEWPORT_DIMENSION_GROUP_CHANGED,
      onViewportDimensionGroup
    );
    eventTarget.addEventListener(Enums.Events.DYNAMIC_VOLUME_DIMENSION_GROUP_CHANGED, update);
    const { unsubscribe } = cornerstoneViewportService.subscribe(
      cornerstoneViewportService.EVENTS.VIEWPORT_DATA_CHANGED,
      ({ viewportId }) => {
        if (viewportId === activeViewportId) {
          update();
        }
      }
    );
    return () => {
      eventTarget.removeEventListener(
        Enums.Events.VIEWPORT_DIMENSION_GROUP_CHANGED,
        onViewportDimensionGroup
      );
      eventTarget.removeEventListener(Enums.Events.DYNAMIC_VOLUME_DIMENSION_GROUP_CHANGED, update);
      unsubscribe();
    };
  }, [volume, activeViewportId, cornerstoneViewportService]);

  const onPlayPauseChange = (playing: boolean) => {
    if (!activeViewportId) {
      return;
    }
    cineService.setIsCineEnabled(true);
    cineService.setCine({ id: activeViewportId, isPlaying: playing, frameRate });
  };

  const onFpsChange = (rate: number) => {
    if (activeViewportId) {
      cineService.setCine({ id: activeViewportId, frameRate: rate });
    }
  };

  const onDimensionGroupChange = (groupNumber: number) => {
    if (!volume) {
      return;
    }
    const viewport = activeViewportId
      ? cornerstoneViewportService.getCornerstoneViewport(activeViewportId)
      : null;
    showDimensionGroup(viewport ?? undefined, volume, groupNumber);
  };

  // Computes the image of the range into the computed volume, and shows it in
  // the panes of the 4D series. The computation tells the catalog, so the
  // panes that show it already draw the new values, or mount it again when
  // its volume was made anew.
  const onGenerateImage = (operation: ComputedImageOperation) => {
    if (!dynamicDisplaySet) {
      return;
    }
    const { displaySet, error } = tryComputeImage(() =>
      computeImageFromDimensionGroups({
        dynamicDisplaySet,
        operation,
        dimensionGroupNumbers: dimensionGroupsOf(operation, dimensionGroupRange),
        displaySetService,
      })
    );
    if (!displaySet) {
      uiNotificationService.show({ title: '4D', message: error, type: 'error' });
      return;
    }
    setComputedDisplaySetUID(displaySet.displaySetInstanceUID);
    commandsManager.run('swapDynamicWithComputedDisplaySet', { displaySet });
  };

  const onDynamicClick = () => {
    commandsManager.run('swapComputedWithDynamicDisplaySet');
  };

  return (
    <DynamicVolumeControls
      fps={frameRate}
      isPlaying={isPlaying}
      onPlayPauseChange={onPlayPauseChange}
      minFps={1}
      maxFps={50}
      onFpsChange={onFpsChange}
      currentDimensionGroupNumber={dimensionGroupNumber}
      numDimensionGroups={volume?.numDimensionGroups || 1}
      onDimensionGroupChange={onDimensionGroupChange}
      onGenerate={onGenerateImage}
      isComputedShown={isComputedShown}
      onDynamicClick={isComputedShown ? onDynamicClick : null}
      onDoubleRangeChange={setDimensionGroupRange}
      rangeValues={dimensionGroupRange}
      unloadedDimensionGroups={volume ? load.unloadedDimensionGroups : []}
      incompleteDimensionGroups={volume ? getIncompleteDimensionGroups(volume) : []}
      loadState={load.state}
    />
  );
}
