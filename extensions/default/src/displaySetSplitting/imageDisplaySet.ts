import { getDisplaySetDataSource, utils, type Types } from '@ohif/core';
import { metaData, utilities } from '@cornerstonejs/core';
import { id } from '../id';
import getDisplaySetMessages from '../getDisplaySetMessages';

const { isDisplaySetReconstructable } = utils;

const DEFAULT_VOLUME_LOADER_SCHEME = 'cornerstoneStreamingImageVolume';
const DYNAMIC_VOLUME_LOADER_SCHEME = 'cornerstoneStreamingDynamicImageVolume';

/**
 * The registered module name of the image SOP class handler, and the resulting
 * fully-qualified `SOPClassHandlerId`.
 *
 * Both live here rather than in `getSopClassHandlerModule` because that module
 * imports this one (the reverse would be a cycle).  The handler imports the
 * name back for its registration so the id and the registration can never
 * disagree about what the handler is called.
 */
export const IMAGE_SOP_CLASS_HANDLER_NAME = 'image';
export const IMAGE_SOP_CLASS_HANDLER_ID = `${id}.sopClassHandlerModule.${IMAGE_SOP_CLASS_HANDLER_NAME}`;

export type DisplaySetFactoryContext = {
  servicesManager: AppTypes.ServicesManager;
  extensionManager: AppTypes.ExtensionManager;
  appConfig?: AppTypes.Config;
};

/** Compute geometry for the current list, including local multiframe sources. */
export function getImageDisplaySetInfo(
  displaySet: Types.DisplaySet,
  context: DisplaySetFactoryContext,
  ruleIsReconstructable?: boolean
) {
  const { instances } = displaySet;
  const dataSource = getDisplaySetDataSource(displaySet, context.extensionManager);
  if (!dataSource) {
    throw new Error(
      `Data source "${displaySet.dataSourceName}" is unavailable for this image series.`
    );
  }
  const imageIds = dataSource.getImageIdsForDisplaySet(displaySet);
  const dynamicVolumeInfo = utilities.getDynamicVolumeInfo(imageIds);
  const { isDynamicVolume, dimensionGroups } = dynamicVolumeInfo;
  let displaySetInfo;

  const { appConfig } = context;

  if (isDynamicVolume) {
    const firstGroup = dimensionGroups[0];
    const instancesMap = new Map();

    let firstGroupInstances;

    if (Number(instances[0].NumberOfFrames) > 1 && dimensionGroups.length > 1) {
      // Handle multiframe dynamic volumes. Local file frame imageIds do not
      // always resolve to a frame-level instance object, so keep resolved
      // entries and fall back to the source multiframe instance when needed.
      firstGroupInstances = dimensionGroups[0]
        .map(imageId => metaData.get('instance', imageId))
        .filter(Boolean);

      if (!firstGroupInstances.length) {
        firstGroupInstances = [instances[0]];
      }
    } else {
      // O(n) to convert it into a map and O(1) to find each instance
      instances.forEach(instance => instancesMap.set(instance.imageId, instance));
      firstGroupInstances = firstGroup.map(imageId => instancesMap.get(imageId)).filter(Boolean);
    }
    displaySetInfo = isDisplaySetReconstructable(firstGroupInstances, appConfig);
  } else {
    displaySetInfo = isDisplaySetReconstructable(instances, appConfig);
  }

  return {
    imageIds,
    dynamicVolumeInfo,
    isReconstructable: ruleIsReconstructable ?? displaySetInfo.value,
    averageSpacingBetweenFrames: displaySetInfo.averageSpacingBetweenFrames,
  };
}

/** Apply order-dependent fields and request the thumbnail once, after ordering. */
export function applyImageAttributes(
  displaySet: Types.DisplaySet,
  context: DisplaySetFactoryContext,
  {
    imageIds,
    dynamicVolumeInfo,
    isReconstructable,
    averageSpacingBetweenFrames,
  }: ReturnType<typeof getImageDisplaySetInfo>
) {
  const { instances } = displaySet;
  const [instance] = instances;
  const isMultiFrame = Number(instance.NumberOfFrames) > 1;
  const { isDynamicVolume } = dynamicVolumeInfo;
  const dataSource = getDisplaySetDataSource(displaySet, context.extensionManager);
  const imageId = getImageIdForThumbnail({ dynamicVolumeInfo }, imageIds);
  const thumbnailInstance =
    instances.find(item => item.imageId === imageId) ?? instances[Math.floor(instances.length / 2)];
  Object.assign(displaySet, {
    FrameTime: instance.FrameTime,
    SOPClassHandlerId: IMAGE_SOP_CLASS_HANDLER_ID,
    supportsWindowLevel: true,
    FrameOfReferenceUID: instance.FrameOfReferenceUID,
    isMultiFrame,
    volumeLoaderSchema: isDynamicVolume
      ? DYNAMIC_VOLUME_LOADER_SCHEME
      : DEFAULT_VOLUME_LOADER_SCHEME,
    numImageFrames: isMultiFrame ? Number(instance.NumberOfFrames) : instances.length,
    countIcon: isReconstructable ? 'icon-mpr' : undefined,
    isReconstructable,
    messages: getDisplaySetMessages(instances, isReconstructable, isDynamicVolume),
    averageSpacingBetweenFrames: averageSpacingBetweenFrames || null,
    isDynamicVolume,
    dynamicVolumeInfo,
    getThumbnailSrc: dataSource.retrieve.getGetThumbnailSrc?.(thumbnailInstance, imageId),
  });
}

/** The middle slice of the middle group supplies the thumbnail at every load. */
export function getImageIdForThumbnail(displaySet, imageIds: string[]): string | undefined {
  const groups = displaySet.dynamicVolumeInfo?.dimensionGroups;
  const frames = groups?.length > 1 ? groups[Math.floor(groups.length / 2)] : imageIds;
  return frames[Math.floor(frames.length / 2)];
}
