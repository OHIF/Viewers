import React, { useEffect, useState } from 'react';
import { useViewportGrid } from '@ohif/ui-next';
import { utilities as csUtils, volumeLoader, eventTarget, Enums, cache } from '@cornerstonejs/core';
import { utilities as cstUtils } from '@cornerstonejs/tools';
import DynamicVolumeControls from './DynamicVolumeControls';

const SOPClassHandlerId = '@ohif/extension-default.sopClassHandlerModule.stack';

export default function PanelGenerateImage({ servicesManager, commandsManager }: withAppTypes) {
  const { cornerstoneViewportService, cineService } = servicesManager.services;

  const [{ activeViewportId }] = useViewportGrid();

  //
  const [dimensionGroupRange, setDimensionGroupRange] = useState([1, 1]);
  const [computedDisplaySet, setComputedDisplaySet] = useState(null);
  const [dynamicVolume, setDynamicVolume] = useState(null);
  const [frameRate, setFrameRate] = useState(20);
  const [isPlaying, setIsPlaying] = useState(false);
  const [dimensionGroupNumberRendered, setDimensionGroupNumberRendered] = useState(null);
  const [displayingComputed, setDisplayingComputed] = useState(false);

  const [uuidComputedVolume] = useState(() => csUtils.uuidv4());
  const computedVolumeId = `cornerstoneStreamingImageVolume:${uuidComputedVolume}`;

  useEffect(() => {
    const pane = () => cornerstoneViewportService.getCornerstoneViewport(activeViewportId);
    const refresh = () => {
      const viewport = pane();
      const volume = cornerstoneViewportService.getDynamicVolume(activeViewportId);
      setIsPlaying(!!viewport && cineService.startedClips.has(viewport.element));
      if (!volume) {
        if (!displayingComputed) {
          setDynamicVolume(null);
          setDimensionGroupNumberRendered(null);
          setDimensionGroupRange([1, 1]);
        }
        return;
      }
      setDynamicVolume(volume);
      setDimensionGroupNumberRendered(csUtils.getViewportDimensionGroup(viewport, volume));
      setDimensionGroupRange([1, volume.numDimensionGroups]);
    };
    const groupChanged = event => {
      if (event.detail.element === pane()?.element) {
        setDimensionGroupNumberRendered(event.detail.dimensionGroupNumber);
      }
    };
    const data = cornerstoneViewportService.subscribe(
      cornerstoneViewportService.EVENTS.VIEWPORT_DATA_CHANGED,
      (event: { viewportId: string }) => {
        if (event.viewportId === activeViewportId) refresh();
      }
    );
    const play = cineService.subscribe(
      cineService.EVENTS.CINE_STATE_CHANGED,
      (event: { element?: HTMLElement; isPlaying?: boolean }) => {
        if (event.element && event.element === pane()?.element) setIsPlaying(event.isPlaying);
      }
    );
    eventTarget.addEventListener(Enums.Events.VIEWPORT_DIMENSION_GROUP_CHANGED, groupChanged);
    refresh();
    return () => {
      data.unsubscribe();
      play.unsubscribe();
      eventTarget.removeEventListener(Enums.Events.VIEWPORT_DIMENSION_GROUP_CHANGED, groupChanged);
    };
  }, [activeViewportId, cornerstoneViewportService, cineService, displayingComputed]);

  function renderGeneratedImage(displaySet) {
    commandsManager.runCommand('swapDynamicWithComputedDisplaySet', {
      displaySet,
    });

    setDisplayingComputed(true);
  }

  function renderDynamicImage(displaySet) {
    commandsManager.runCommand('swapComputedWithDynamicDisplaySet');
  }

  // Get computed volume from cache, calculate the data across the time frames,
  // set the scalar data to the computedVolume, and create displaySet
  async function onGenerateImage(operationName) {
    const dynamicVolumeId = dynamicVolume?.volumeId;

    if (!dynamicVolumeId) {
      return;
    }

    let computedVolume = cache.getVolume(computedVolumeId);

    if (!computedVolume) {
      computedVolume = await volumeLoader.createAndCacheDerivedVolume(dynamicVolumeId, {
        volumeId: computedVolumeId,
      });
    }
    const [start, end] = dimensionGroupRange;
    // from start to end, with steps of 1
    const frameNumbers = Array.from({ length: end - start + 1 }, (_, i) => start + i);

    const options = {
      dimensionGroupNumbers: operationName === 'SUBTRACT' ? [start, end] : frameNumbers,
      targetVolume: computedVolume,
    };

    cstUtils.dynamicVolume.updateVolumeFromTimeData(dynamicVolume, operationName, options);

    // If computed display set does not exist, create an object to be used as
    // the displaySet. If it does exist, update the image data and vtkTexture
    if (!computedDisplaySet) {
      const displaySet = {
        volumeLoaderSchema: computedVolume.volumeId.split(':')[0],
        displaySetInstanceUID: uuidComputedVolume,
        SOPClassHandlerId: SOPClassHandlerId,
        Modality: dynamicVolume.metadata.Modality,
        isMultiFrame: false,
        numImageFrames: 1,
        uid: uuidComputedVolume,
        referenceDisplaySetUID: dynamicVolume.volumeId.split(':')[1],
        madeInClient: true,
        FrameOfReferenceUID: dynamicVolume.metadata.FrameOfReferenceUID,
        isDerived: true,
        imageIds: computedVolume.imageIds,
      };
      setComputedDisplaySet(displaySet);
      renderGeneratedImage(displaySet);
    } else {
      commandsManager.runCommand('updateVolumeData', {
        volume: computedVolume,
      });
      cornerstoneViewportService.getRenderingEngine().render();
      renderGeneratedImage(computedDisplaySet);
    }
  }

  function play(fps: number) {
    const element = cornerstoneViewportService.getCornerstoneViewport(activeViewportId)?.element;
    if (element)
      cineService.playClip(element, { framesPerSecond: fps, viewportId: activeViewportId });
  }
  const onPlayPauseChange = playing => {
    if (playing) return play(frameRate);
    const element = cornerstoneViewportService.getCornerstoneViewport(activeViewportId)?.element;
    if (element) cineService.stopClip(element, { viewportId: activeViewportId });
  };
  const handleSetFrameRate = fps => {
    setFrameRate(fps);
    if (isPlaying) play(fps);
  };

  return (
    <DynamicVolumeControls
      fps={frameRate}
      isPlaying={isPlaying}
      onPlayPauseChange={onPlayPauseChange}
      minFps={1}
      maxFps={50}
      onFpsChange={handleSetFrameRate}
      currentDimensionGroupNumber={dimensionGroupNumberRendered}
      numDimensionGroups={dynamicVolume?.numDimensionGroups || 1}
      onDimensionGroupChange={dimensionGroupNumber => {
        cornerstoneViewportService.setDimensionGroupNumber(activeViewportId, dimensionGroupNumber);
      }}
      onGenerate={onGenerateImage}
      onDynamicClick={displayingComputed ? () => renderDynamicImage(computedDisplaySet) : null}
      onDoubleRangeChange={setDimensionGroupRange}
      rangeValues={dimensionGroupRange}
    />
  );
}
