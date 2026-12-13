import OHIF from '@ohif/core';
import * as cs from '@cornerstonejs/core';
import * as csTools from '@cornerstonejs/tools';
import { classes } from '@ohif/core';
import i18n from '@ohif/i18n';
import getThresholdValues from './utils/getThresholdValue';
import createAndDownloadTMTVReport from './utils/createAndDownloadTMTVReport';

import dicomRTAnnotationExport from './utils/dicomRTAnnotationExport/RTStructureSet';

import { Enums } from '@cornerstonejs/tools';
import { utils } from '@ohif/core';

const { SegmentationRepresentations } = Enums;
const { formatPN } = utils;

const metadataProvider = classes.MetadataProvider;
const ROI_THRESHOLD_MANUAL_TOOL_IDS = [
  'RectangleROIStartEndThreshold',
  'RectangleROIThreshold',
  'CircleROIStartEndThreshold',
];

const commandsModule = ({ servicesManager, commandsManager, extensionManager }: withAppTypes) => {
  const {
    viewportGridService,
    uiNotificationService,
    displaySetService,
    hangingProtocolService,
    toolGroupService,
    cornerstoneViewportService,
    segmentationService,
  } = servicesManager.services;

  function activeViewport() {
    const { activeViewportId } = viewportGridService.getState();
    return cornerstoneViewportService.getCornerstoneViewport(activeViewportId);
  }

  function selectedROIs(viewport: cs.Types.IViewport) {
    const view = csTools.display.forViewport(viewport);
    return ROI_THRESHOLD_MANUAL_TOOL_IDS.flatMap(name =>
      csTools.annotation.selection.getAnnotationsSelectedByToolName(name)
    ).filter(annotationUID => {
      const item = view.inspect({ annotationUID });
      return item?.eligible && item.eye;
    });
  }

  function setBoundary(field: 'start' | 'end') {
    const viewport = activeViewport();
    const point = viewport?.getViewReference()?.cameraFocalPoint;
    if (!point) return false;
    const [uid] = selectedROIs(viewport);
    if (!uid) return false;
    return csTools.annotation.state.setSliceRange(uid, { [field]: point }, { viewport });
  }

  const actions = {
    getMatchingPTDisplaySet: ({ viewportMatchDetails }) => {
      const { activeViewportId } = viewportGridService.getState();
      let fallback;
      for (const [id, { displaySetsInfo }] of viewportMatchDetails) {
        const pt = displaySetsInfo
          .map(({ displaySetInstanceUID }) =>
            displaySetService.getDisplaySetByUID(displaySetInstanceUID)
          )
          .find(displaySet => displaySet?.Modality === 'PT');
        if (!pt) continue;
        if (id === activeViewportId) return pt;
        fallback ??= pt;
      }
      return fallback;
    },
    getPTMetadata: ({ ptDisplaySet }) => {
      const dataSource = extensionManager.getDataSources()[0];
      const imageIds = dataSource.getImageIdsForDisplaySet(ptDisplaySet);

      const firstImageId = imageIds[0];
      const instance = metadataProvider.get('instance', firstImageId);
      if (instance.Modality !== 'PT') {
        return;
      }

      const metadata = {
        SeriesTime: instance.SeriesTime,
        Modality: instance.Modality,
        PatientSex: instance.PatientSex,
        PatientWeight: instance.PatientWeight,
        RadiopharmaceuticalInformationSequence: {
          RadionuclideTotalDose:
            instance.RadiopharmaceuticalInformationSequence[0].RadionuclideTotalDose,
          RadionuclideHalfLife:
            instance.RadiopharmaceuticalInformationSequence[0].RadionuclideHalfLife,
          RadiopharmaceuticalStartTime:
            instance.RadiopharmaceuticalInformationSequence[0].RadiopharmaceuticalStartTime,
          RadiopharmaceuticalStartDateTime:
            instance.RadiopharmaceuticalInformationSequence[0].RadiopharmaceuticalStartDateTime,
        },
      };

      return metadata;
    },
    createNewLabelmapFromPT: async ({ label }) => {
      const { activeViewportId } = viewportGridService.getState();
      const view = segmentationService.getViewportDisplay(activeViewportId);
      if (!view?.check('create').allowed) return;

      const { viewportMatchDetails } = hangingProtocolService.getMatchDetails();
      const ptDisplaySet = actions.getMatchingPTDisplaySet({ viewportMatchDetails });
      if (!ptDisplaySet) {
        uiNotificationService.show({
          type: 'error',
          title: i18n.t('TMTV'),
          message: 'No matching PT display set found',
        });
        return;
      }

      const currentSegmentations = segmentationService.getPanelSegmentations(activeViewportId);
      return segmentationService.createLabelmapForDisplaySet(ptDisplaySet, {
        collectionId: view.drawTo,
        label: label ?? `Segmentation ${currentSegmentations.length + 1}`,
        labelIsGenerated: label == null,
        segments: { 1: { label: `${i18n.t('Segment')} 1` } },
      });
    },
    thresholdSegmentationByRectangleROITool: ({ segmentationId, config, segmentIndex }) => {
      const viewport = activeViewport();
      if (
        !viewport ||
        csTools.display.forViewport(viewport).activeSegmentationId !== segmentationId
      ) {
        return false;
      }

      const { displaySetMatchDetails: matchDetails } = hangingProtocolService.getMatchDetails();
      const ctDisplaySetMatch = matchDetails.get('ctDisplaySet');
      const ptDisplaySetMatch = matchDetails.get('ptDisplaySet');

      const ctDisplaySet = displaySetService.getDisplaySetByUID(
        ctDisplaySetMatch.displaySetInstanceUID
      );
      const ptDisplaySet = displaySetService.getDisplaySetByUID(
        ptDisplaySetMatch.displaySetInstanceUID
      );

      const labelmapVolume = csTools.utilities.segmentation.getOrCreateSegmentationVolume(
        segmentationId,
        segmentIndex
      );
      if (!labelmapVolume) return false;
      const annotationUIDs = selectedROIs(viewport);

      if (annotationUIDs.length === 0) {
        uiNotificationService.show({
          title: 'Commands Module',
          message: 'No ROIThreshold Tool is Selected',
          type: 'error',
        });
        return;
      }

      const { ptLower, ptUpper, ctLower, ctUpper } = getThresholdValues(
        annotationUIDs,
        ptDisplaySet,
        config,
        viewport
      );

      const { imageIds: ptImageIds } = ptDisplaySet;

      const ptVolumeInfo = cs.cache.getVolumeContainingImageId(ptImageIds[0]);

      if (!ptVolumeInfo) {
        uiNotificationService.show({
          type: 'error',
          title: i18n.t('TMTV'),
          message: 'No PT volume found',
        });
        return;
      }

      const { imageIds: ctImageIds } = ctDisplaySet;
      const ctVolumeInfo = cs.cache.getVolumeContainingImageId(ctImageIds[0]);

      if (!ctVolumeInfo) {
        uiNotificationService.show({
          type: 'error',
          title: i18n.t('TMTV'),
          message: 'No CT volume found',
        });
        return;
      }

      const ptVolume = ptVolumeInfo.volume;
      const ctVolume = ctVolumeInfo.volume;

      return csTools.utilities.segmentation.rectangleROIThresholdVolumeByRange(
        annotationUIDs,
        labelmapVolume,
        [
          { volume: ptVolume, lower: ptLower, upper: ptUpper },
          { volume: ctVolume, lower: ctLower, upper: ctUpper },
        ],
        { overwrite: true, segmentIndex, segmentationId, viewport, recordHistory: true }
      );
    },
    calculateTMTV: async ({ segmentations, viewport = activeViewport() }) => {
      const segmentationIds = segmentations.map(mask => mask.segmentationId);
      if (!segmentationIds.length || !viewport) return;
      const checks = segmentationIds.map(segmentationId =>
        csTools.utilities.captureRevision({ segmentationId }, viewport)
      );
      const stats = await csTools.utilities.segmentation.computeMetabolicStats({
        segmentationIds,
        segmentIndex: 1,
        viewport,
      });
      if (!checks.every(current => current())) return;
      segmentationService.setSegmentationGroupStats(
        segmentationIds,
        stats,
        cs.utilities.getViewportDimensionGroup(viewport)
      );
      return stats;
    },

    exportTMTVReportCSV: async ({ segmentations, config, options }) => {
      const viewport = activeViewport();
      if (!segmentations?.length || !viewport) return false;
      const ids = segmentations.map(mask => mask.segmentationId);
      const checks = ids.map(segmentationId =>
        csTools.utilities.captureRevision({ segmentationId }, viewport)
      );
      try {
        const [totals, rows] = await Promise.all([
          actions.calculateTMTV({ segmentations, viewport }),
          Promise.all(
            ids.map(async segmentationId => {
              const values = await segmentationService.getSegmentStatistics(
                segmentationId,
                viewport.id
              );
              const namedStats = values?.get(1);
              const mask = segmentationService.getSegmentation(segmentationId);
              if (!mask?.segments[1] || !namedStats?.lesionGlycolysis) return;
              return {
                ...mask,
                segments: { 1: { ...mask.segments[1], cachedStats: { namedStats } } },
              };
            })
          ),
        ]);
        if (
          !totals ||
          !rows.every(Boolean) ||
          !checks.every(current => current()) ||
          !Number.isFinite(totals.tmtv) ||
          !Number.isFinite(totals.tlg)
        ) {
          uiNotificationService.show({
            type: 'error',
            title: i18n.t('TMTV'),
            message: i18n.t('The measurements changed or are incomplete. Please retry the export.'),
          });
          return false;
        }
        const report = commandsManager.runCommand('getSegmentationCSVReport', {
          segmentations: rows,
        });
        createAndDownloadTMTVReport(
          report,
          [
            { key: 'Total Metabolic Tumor Volume', value: { tmtv: totals.tmtv } },
            { key: 'Total Lesion Glycolysis', value: { tlg: totals.tlg.toFixed(4) } },
            { key: 'Threshold Configuration', value: { ...config } },
          ],
          options
        );
        return true;
      } catch (error) {
        console.warn('Cannot calculate TMTV for export', error);
        uiNotificationService.show({
          type: 'error',
          title: i18n.t('TMTV'),
          message: i18n.t('The segment statistics could not be calculated.'),
        });
        return false;
      }
    },

    setStartSliceForROIThresholdTool: () => setBoundary('start'),
    setEndSliceForROIThresholdTool: () => setBoundary('end'),
    createTMTVRTReport: ({ collectionId }: { collectionId?: string } = {}) => {
      const viewport = activeViewport();
      if (!viewport) return false;
      const view = csTools.display.forViewport(viewport);
      const owner = collectionId ?? view.drawTo;
      if (!owner) return false;
      const group = cs.utilities.getViewportDimensionGroup(viewport);
      const annotations = view
        .list('measurement')
        .filter(item => item.collectionId === owner)
        .map(item => csTools.annotation.state.getAnnotation(item.target.annotationUID))
        .filter(record => {
          const { toolName, dimensionGroupNumber } = record?.metadata ?? {};
          return (
            ROI_THRESHOLD_MANUAL_TOOL_IDS.includes(toolName) &&
            (dimensionGroupNumber == null || dimensionGroupNumber === group)
          );
        });
      if (!annotations.length) return false;
      return commandsManager.runCommand('exportRTReportForAnnotations', { annotations });
    },
    getSegmentationCSVReport: ({ segmentations }) => {
      if (!segmentations || !segmentations.length) {
        segmentations = segmentationService.getSegmentations();
      }

      const report = {};

      for (const segmentation of segmentations) {
        const { label, segmentationId, representationData } =
          segmentation as csTools.Types.Segmentation;
        const id = segmentationId;

        const segReport = { id, label };

        if (!representationData) {
          report[id] = segReport;
          continue;
        }

        const { cachedStats } = segmentation.segments[1] || {}; // Assuming we want stats from the first segment

        if (cachedStats) {
          Object.entries(cachedStats).forEach(([key, value]) => {
            if (value == null || typeof value !== 'object') {
              segReport[key] = value;
            } else {
              Object.entries(value).forEach(([subKey, subValue]) => {
                const newKey = `${key}_${subKey}`;
                segReport[newKey] = subValue;
              });
            }
          });
        }

        const labelmapVolume =
          segmentation.representationData[SegmentationRepresentations.Labelmap];

        if (!labelmapVolume) {
          report[id] = segReport;
          continue;
        }

        const referencedVolume =
          csTools.utilities.segmentation.getReferenceVolumeForSegmentation(segmentationId);

        if (!referencedVolume) {
          report[id] = segReport;
          continue;
        }

        if (!referencedVolume.imageIds || !referencedVolume.imageIds.length) {
          report[id] = segReport;
          continue;
        }

        const firstImageId = referencedVolume.imageIds[0];
        const instance = OHIF.classes.MetadataProvider.get('instance', firstImageId);

        if (!instance) {
          report[id] = segReport;
          continue;
        }

        report[id] = {
          ...segReport,
          PatientID: instance.PatientID ?? '000000',
          PatientName: formatPN(instance.PatientName),
          StudyInstanceUID: instance.StudyInstanceUID,
          SeriesInstanceUID: instance.SeriesInstanceUID,
          StudyDate: instance.StudyDate,
        };
      }

      return report;
    },
    exportRTReportForAnnotations: ({ annotations }) => dicomRTAnnotationExport(annotations),
    setFusionPTColormap: ({ toolGroupId, colormap }) => {
      const toolGroup = toolGroupService.getToolGroup(toolGroupId);

      if (!toolGroup) {
        return;
      }

      const { viewportMatchDetails } = hangingProtocolService.getMatchDetails();

      const ptDisplaySet = actions.getMatchingPTDisplaySet({
        viewportMatchDetails,
      });

      if (!ptDisplaySet) {
        return;
      }

      const fusionViewportIds = toolGroup.getViewportIds();

      const viewports = [];
      fusionViewportIds.forEach(viewportId => {
        commandsManager.runCommand('setViewportColormap', {
          viewportId,
          displaySetInstanceUID: ptDisplaySet.displaySetInstanceUID,
          colormap: {
            name: colormap,
          },
        });

        viewports.push(cornerstoneViewportService.getCornerstoneViewport(viewportId));
      });

      viewports.forEach(viewport => {
        viewport.render();
      });
    },
  };

  const definitions = {
    setEndSliceForROIThresholdTool: {
      commandFn: actions.setEndSliceForROIThresholdTool,
    },
    setStartSliceForROIThresholdTool: {
      commandFn: actions.setStartSliceForROIThresholdTool,
    },
    getMatchingPTDisplaySet: {
      commandFn: actions.getMatchingPTDisplaySet,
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
    calculateTMTV: {
      commandFn: actions.calculateTMTV,
    },
    exportTMTVReportCSV: {
      commandFn: actions.exportTMTVReportCSV,
    },
    createTMTVRTReport: {
      commandFn: actions.createTMTVRTReport,
    },
    getSegmentationCSVReport: {
      commandFn: actions.getSegmentationCSVReport,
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
