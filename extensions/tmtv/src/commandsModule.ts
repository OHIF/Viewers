import { utilities as csUtils, type Types as csTypes } from '@cornerstonejs/core';
import * as csTools from '@cornerstonejs/tools';
import { asArray } from '@cornerstonejs/utils';
import { classes } from '@ohif/core';
import { utils as cornerstoneUtils } from '@ohif/extension-cornerstone';

import { getAssignedSeries } from './utils/getAssignedSeries';
import getThresholdValues, { type ThresholdConfig } from './utils/getThresholdValue';
import { getDisplaySetVolume, getPetUnit } from './utils/petVolume';
import dicomRTAnnotationExport from './utils/dicomRTAnnotationExport/RTStructureSet';

const metadataProvider = classes.MetadataProvider;

/** The naturalized instance of an image id. */
const getInstance = (imageId: string) => metadataProvider.get('instance', imageId);

/** The ROIs whose slices a start and an end bound, and the rectangle that thresholds a volume. */
const ROI_THRESHOLD_MANUAL_TOOL_IDS = [
  'RectangleROIStartEndThreshold',
  'RectangleROIThreshold',
  'CircleROIStartEndThreshold',
];

/** The ROIs that `rectangleROIThresholdVolumeByRange` thresholds inside. */
const RECTANGLE_THRESHOLD_TOOL_IDS = ['RectangleROIStartEndThreshold', 'RectangleROIThreshold'];

const NOTIFICATION_TITLE = 'TMTV';

const commandsModule = ({ servicesManager, commandsManager, extensionManager }: withAppTypes) => {
  const {
    viewportGridService,
    uiNotificationService,
    toolGroupService,
    cornerstoneViewportService,
    segmentationService,
  } = servicesManager.services;

  /**
   * Tells why a command did nothing. Each of these answers a click, so a repeat has to show too:
   * it updates the message on display, or brings it back.
   */
  const notifyError = (message: string) =>
    uiNotificationService.show({
      title: NOTIFICATION_TITLE,
      message,
      type: 'error',
      id: 'tmtv-refused',
      allowDuplicates: true,
    });

  /** The live Cornerstone viewport of the active pane, or null. */
  function getActiveViewport(): csTypes.IViewport | null {
    const viewportId = viewportGridService.getActiveViewportId();
    return viewportId ? cornerstoneViewportService.getCornerstoneViewport(viewportId) : null;
  }

  function getAnnotationsSelectedByToolNames(toolNames: string[]): string[] {
    return toolNames.flatMap(toolName =>
      csTools.annotation.selection.getAnnotationsSelectedByToolName(toolName)
    );
  }

  /**
   * Why a threshold cannot read a source volume now; undefined when it can.
   * A voxel whose image is not in reads as zero, which a range can include,
   * and a threshold replaces the mask. Of a 4D series only the dimension group
   * that the pane reads has to be in, with an image of each slice of the ROIs.
   */
  function describeUnreadableSource(
    volume: csTypes.IImageVolume,
    name: 'PET' | 'CT',
    annotationUIDs: string[],
    viewport: csTypes.IViewport
  ): string | undefined {
    const group = volume.isDynamicVolume?.()
      ? csUtils.getViewportDimensionGroup(viewport, volume)
      : undefined;
    const state = cornerstoneUtils.getVolumeLoadState(volume, group);
    if (state === 'incomplete') {
      return `Some images of the ${name} are not loaded. Select Retry in a viewport that shows it, then run the threshold`;
    }
    if (state === 'stopped') {
      return `Some images of the ${name} are not loaded, because its load was stopped. The threshold needs all of them`;
    }
    if (state !== 'complete') {
      return `The ${name} has not finished loading. Run the threshold when it has`;
    }
    if (!cornerstoneUtils.lacksSlices(volume, group)) {
      return undefined;
    }
    const bounds = csTools.utilities.rectangleROITool.getBoundsIJKFromRectangleAnnotations(
      annotationUIDs
        .map(annotationUID => csTools.annotation.state.getAnnotation(annotationUID))
        .filter(Boolean),
      volume
    );
    return !bounds || cornerstoneUtils.lacksSlices(volume, group, bounds[2])
      ? `The ${name} has no image of a slice of the selected ROI at this time point`
      : undefined;
  }

  /** Sets the start or the end slice of the selected threshold ROI to the slice the active pane shows. */
  function setSliceOfSelectedROI(boundary: 'start' | 'end') {
    const viewport = getActiveViewport();
    const focalPoint = viewport?.getViewReference()?.cameraFocalPoint;
    const [annotationUID] = getAnnotationsSelectedByToolNames(ROI_THRESHOLD_MANUAL_TOOL_IDS);
    if (!viewport || !focalPoint || !annotationUID) {
      return false;
    }
    const changed = csTools.annotation.state.setSliceRange(
      annotationUID,
      { [boundary]: focalPoint },
      { viewport }
    );
    if (changed) {
      viewport.render();
    }
    return changed;
  }

  const actions = {
    getPTMetadata: ({ ptDisplaySet }) => {
      const firstImageId =
        ptDisplaySet.imageIds?.[0] ??
        extensionManager.getActiveDataSource()[0].getImageIdsForDisplaySet(ptDisplaySet)[0];
      const instance = firstImageId && getInstance(firstImageId);
      if (instance?.Modality !== 'PT') {
        return;
      }

      // One item object, or a plain object (no [0]) after an SUV panel edit
      const radiopharmaceuticalInfo =
        asArray(instance.RadiopharmaceuticalInformationSequence)[0] ?? {};
      return {
        SeriesTime: instance.SeriesTime,
        Modality: instance.Modality,
        PatientSex: instance.PatientSex,
        PatientWeight: instance.PatientWeight,
        RadiopharmaceuticalInformationSequence: {
          RadionuclideTotalDose: radiopharmaceuticalInfo.RadionuclideTotalDose,
          RadionuclideHalfLife: radiopharmaceuticalInfo.RadionuclideHalfLife,
          RadiopharmaceuticalStartTime: radiopharmaceuticalInfo.RadiopharmaceuticalStartTime,
          RadiopharmaceuticalStartDateTime:
            radiopharmaceuticalInfo.RadiopharmaceuticalStartDateTime,
        },
      };
    },
    /**
     * Creates an empty labelmap over the matched PT, with its first segment,
     * and makes the active pane edit it. Every pane whose source is eligible
     * for the PT (the CT, the fusion and the MIP of the study) shows it.
     */
    createNewLabelmapFromPT: async ({ label }: { label?: string } = {}) => {
      const ptDisplaySet = getAssignedSeries(servicesManager.services, 'PT');
      if (!ptDisplaySet) {
        notifyError('No matching PT display set found');
        return;
      }

      return commandsManager.run('createLabelmapForViewport', {
        viewportId: viewportGridService.getActiveViewportId(),
        options: {
          displaySetInstanceUID: ptDisplaySet.displaySetInstanceUID,
          label,
        },
      });
    },
    /**
     * Fills a segment with the voxels of the selected rectangle ROIs whose PT
     * and CT values are in the ranges of the configuration, or whose PT value
     * is at least a fraction of the largest one. It replaces the mask, so it is
     * refused, with one message, until each source that it reads is all there.
     */
    thresholdSegmentationByRectangleROITool: ({
      segmentationId,
      config,
      segmentIndex,
    }: {
      segmentationId: string;
      config: ThresholdConfig;
      segmentIndex: number;
    }) => {
      const annotationUIDs = getAnnotationsSelectedByToolNames(RECTANGLE_THRESHOLD_TOOL_IDS);
      if (annotationUIDs.length === 0) {
        notifyError('No ROIThreshold Tool is Selected');
        return;
      }

      // Never fall back to a data-only write when the pane has gone away.
      const viewportId = viewportGridService.getActiveViewportId();
      const viewport = getActiveViewport();
      if (
        !viewport ||
        !segmentationService.checkAccess('edit', { segmentationId, segmentIndex }, viewportId)
          .allowed
      ) {
        notifyError('Choose a segment you can edit in the active pane');
        return;
      }
      const labelmapVolume = segmentationService.getLabelmapVolume(segmentationId);
      if (!labelmapVolume) {
        notifyError('The segmentation has no labelmap to threshold');
        return;
      }

      const pt = getAssignedSeries(servicesManager.services, 'PT');
      const mask = segmentationService.getSegmentation(segmentationId);
      if (!pt || mask?.source?.displaySetId !== pt.displaySetInstanceUID) {
        notifyError('Select a segmentation drawn on the current PET series');
        return;
      }
      const ptVolume = getDisplaySetVolume(pt);
      if (!ptVolume) {
        notifyError('No PT volume found');
        return;
      }
      // Only a range reads the values of the CT. A fraction of the PET maximum takes every one, so
      // it needs no image of the CT, and no CT. Where there is one, the mask ends with its extent.
      const readsCT = config.strategy === 'range';
      const ctVolume = getDisplaySetVolume(getAssignedSeries(servicesManager.services, 'CT'));
      if (readsCT && !ctVolume) {
        notifyError('No CT volume found');
        return;
      }

      const unreadable =
        describeUnreadableSource(ptVolume, 'PET', annotationUIDs, viewport) ??
        (readsCT ? describeUnreadableSource(ctVolume, 'CT', annotationUIDs, viewport) : undefined);
      if (unreadable) {
        notifyError(unreadable);
        return;
      }
      if (getPetUnit(ptVolume.imageIds, ptVolume) === 'mixed') {
        notifyError(
          'The PET images are on different SUV scales. Use Reload Data in the PET SUV panel, then run the threshold'
        );
        return;
      }

      // The pane chooses the dimension group of a 4D PT.
      const thresholds = getThresholdValues(annotationUIDs, ptVolume, config, viewport);
      if (!thresholds) {
        notifyError('Check the selected ROI and enter valid thresholds in the current PET units');
        return;
      }
      const { ptLower, ptUpper, ctLower, ctUpper } = thresholds;

      return csTools.utilities.segmentation.rectangleROIThresholdVolumeByRange(
        annotationUIDs,
        labelmapVolume,
        [
          { volume: ptVolume, lower: ptLower, upper: ptUpper },
          ...(ctVolume ? [{ volume: ctVolume, lower: ctLower, upper: ctUpper }] : []),
        ],
        { overwrite: true, segmentIndex, segmentationId, viewport }
      );
    },
    setStartSliceForROIThresholdTool: () => setSliceOfSelectedROI('start'),
    setEndSliceForROIThresholdTool: () => setSliceOfSelectedROI('end'),

    createTMTVRTReport: () => {
      const annotations = csTools.annotation.state
        .getAnnotations()
        .filter(annotation =>
          ROI_THRESHOLD_MANUAL_TOOL_IDS.includes(annotation.metadata?.toolName)
        );
      if (!annotations.length) {
        notifyError('No threshold ROI to export');
        return;
      }

      commandsManager.runCommand('exportRTReportForAnnotations', {
        annotations,
      });
    },
    exportRTReportForAnnotations: ({ annotations }) => {
      dicomRTAnnotationExport(annotations);
    },
    /** Sets the colormap of the PT that each fusion pane of the tool group shows. */
    setFusionPTColormap: ({ toolGroupId, colormap }) => {
      const toolGroup = toolGroupService.getToolGroup(toolGroupId);

      if (!toolGroup) {
        return;
      }

      for (const viewportId of toolGroup.getViewportIds()) {
        const ptDisplaySet = cornerstoneViewportService
          .getViewportDisplaySets(viewportId)
          .find(displaySet => displaySet.Modality === 'PT');
        if (!ptDisplaySet) {
          continue;
        }
        commandsManager.runCommand('setViewportColormap', {
          viewportId,
          displaySetInstanceUID: ptDisplaySet.displaySetInstanceUID,
          colormap: {
            name: colormap,
          },
        });
        cornerstoneViewportService.getCornerstoneViewport(viewportId)?.render();
      }
    },
  };

  const definitions = {
    setEndSliceForROIThresholdTool: {
      commandFn: actions.setEndSliceForROIThresholdTool,
    },
    setStartSliceForROIThresholdTool: {
      commandFn: actions.setStartSliceForROIThresholdTool,
    },
    getPTMetadata: {
      commandFn: actions.getPTMetadata,
    },
    createNewLabelmapFromPT: {
      commandFn: actions.createNewLabelmapFromPT,
    },
    thresholdSegmentationByRectangleROITool: {
      commandFn: actions.thresholdSegmentationByRectangleROITool,
    },
    createTMTVRTReport: {
      commandFn: actions.createTMTVRTReport,
    },
    exportRTReportForAnnotations: {
      commandFn: actions.exportRTReportForAnnotations,
    },
    setFusionPTColormap: {
      commandFn: actions.setFusionPTColormap,
    },
  };

  return {
    actions,
    definitions,
    defaultContext: 'TMTV:CORNERSTONE',
  };
};

export default commandsModule;
