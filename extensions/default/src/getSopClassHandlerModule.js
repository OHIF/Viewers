import { extendUnsupportedDisplaySet } from './SOPClassHandlers/unsupported';
import { chartHandler } from './SOPClassHandlers/chartSOPClassHandler';
import { IMAGE_SOP_CLASS_HANDLER_NAME } from './displaySetSplitting/imageDisplaySet';
import { IMAGE_SOP_CLASS_UIDS } from './displaySetSplitting/imageSopClassUids';

/** Recompute per-instance fields when more images arrive in a split series. */
function extendImageDisplaySet(displaySet) {
  const images = displaySet.images ?? displaySet.instances;
  if (!images?.length) {
    return;
  }
  const [instance] = images;
  if (
    images.length === 1 &&
    (instance.NumberOfFrames > 1 || ['CR', 'MG', 'DX'].includes(instance.Modality))
  ) {
    Object.assign(displaySet, {
      instanceNumber: instance.InstanceNumber,
      acquisitionDatetime: instance.AcquisitionDateTime,
    });
  } else {
    delete displaySet.instanceNumber;
    delete displaySet.acquisitionDatetime;
    displaySet.studyInstanceUid = instance.StudyInstanceUID;
  }
}

export default function getSopClassHandlerModule() {
  return [
    {
      name: IMAGE_SOP_CLASS_HANDLER_NAME,
      sopClassUids: IMAGE_SOP_CLASS_UIDS,
      handlerNames: ['image'],
      extendDisplaySet: extendImageDisplaySet,
    },
    {
      name: 'not-supported-display-sets-handler',
      sopClassUids: [],
      handlerNames: ['unsupported'],
      extendDisplaySet: extendUnsupportedDisplaySet,
    },
    chartHandler,
  ];
}
