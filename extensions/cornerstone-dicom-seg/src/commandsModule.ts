import dcmjs from 'dcmjs';
import { derivedDisplaySets, Types, utils } from '@ohif/core';
import { cache, imageLoader, metaData } from '@cornerstonejs/core';
import {
  annotation as cornerstoneToolsAnnotation,
  segmentation as cornerstoneToolsSegmentation,
} from '@cornerstonejs/tools';
import { adaptersRT, adaptersSEG, version as adaptersVersion } from '@cornerstonejs/adapters';
import { createReportDialogPrompt, useUIStateStore } from '@ohif/extension-default';

import PROMPT_RESPONSES from '../../default/src/utils/_shared/PROMPT_RESPONSES';
import {
  getSegmentationSaveOptions,
  LABELMAP_SEG_SOP_CLASS_UID,
  BITMAP_SEG_SOP_CLASS_UID,
} from './utils/segmentationConfig';
import { writeLabelmapBackground } from './utils/labelmapBackground';
import {
  buildLabelmapExport,
  deduplicateSourceReferences,
  preserveBinarySegments,
  setSourceSliceThickness,
  MAX_DICOM_SEGMENT_NUMBER,
  type ExportCache,
} from './utils/labelmapExport';
import { applyRTStructProvenance, type RTStructExportContext } from './utils/rtStructExport';
import { createImageIdLookup } from '../../cornerstone/src/services/SegmentationService/RTSTRUCT/contourImageReferences';
import { getSegmentLines } from '../../cornerstone/src/services/SegmentationService/RTSTRUCT/heldContours';

/** A segmentation whose editable representation is its contours. */
const CONTOUR = 'Contour';

const {
  Cornerstone3D: {
    Segmentation: { generateSegmentation },
  },
} = adaptersSEG;

const {
  Cornerstone3D: {
    RTSS: { generateRTSSFromRepresentation },
  },
} = adaptersRT;

/** What `createStoreFunction` resolves with (see `createReportStore`). */
type StoreResult =
  | {
      kind: 'stored';
      instance: { StudyInstanceUID: string; SeriesInstanceUID: string; SOPInstanceUID: string };
    }
  | { kind: 'download' | 'copyToClipboard' }
  | undefined;

const imageCache: ExportCache = {
  getImage: imageId => cache.getImage(imageId),
  getVolume: volumeId => cache.getVolume(volumeId),
};

const commandsModule = ({
  servicesManager,
  extensionManager,
  commandsManager,
}: Types.Extensions.ExtensionParams) => {
  const { segmentationService, customizationService } =
    servicesManager.services as AppTypes.Services;

  /** The color that a segment is stored with, else the one it is shown with. */
  const getStoredColor = (segmentationId: string, segmentIndex: number, segment) =>
    (segment?.color as number[] | undefined) ??
    segmentationService.getSegmentColor(undefined, segmentationId, segmentIndex) ?? [0, 0, 0, 255];

  /** The SegmentSequence items, by segment index. */
  const getSegmentMetadata = (segmentation: AppTypes.Segmentation.SegmentationData) => {
    const metadata = [];
    Object.entries(segmentation.segments).forEach(([key, segment]) => {
      const segmentIndex = Number(key);
      if (!segment || !segmentIndex) {
        return;
      }
      const color = getStoredColor(segmentation.segmentationId, segmentIndex, segment);
      const RecommendedDisplayCIELabValue = dcmjs.data.Colors.rgb2DICOMLAB(
        color.slice(0, 3).map(value => value / 255)
      ).map(value => Math.round(value));
      const stats = (segment.cachedStats ?? {}) as {
        algorithmType?: string;
        algorithmName?: string;
      };
      metadata[segmentIndex] = {
        SegmentNumber: String(segmentIndex),
        // Segment Label is Type 1: a cleared label is written as the segment's number.
        SegmentLabel: segment.label || `Segment ${segmentIndex}`,
        SegmentAlgorithmType: stats.algorithmType || 'MANUAL',
        ...(stats.algorithmName
          ? { SegmentAlgorithmName: stats.algorithmName }
          : stats.algorithmType && stats.algorithmType !== 'MANUAL'
            ? { SegmentAlgorithmName: 'Unspecified' }
            : {}),
        RecommendedDisplayCIELabValue,
        SegmentedPropertyCategoryCodeSequence: {
          CodeValue: 'T-D0050',
          CodingSchemeDesignator: 'SRT',
          CodeMeaning: 'Tissue',
        },
        SegmentedPropertyTypeCodeSequence: {
          CodeValue: 'T-D0050',
          CodingSchemeDesignator: 'SRT',
          CodeMeaning: 'Tissue',
        },
      };
    });
    return metadata;
  };

  /** The source images, loaded into the cache when they are not there yet. */
  const loadSourceImages = (imageIds: (string | undefined)[]) =>
    Promise.all(
      imageIds.map(async imageId => {
        if (!imageId) {
          return undefined;
        }
        const cached = cache.getImage(imageId);
        const image = cached ? cached : await imageLoader.loadAndCacheImage(imageId);
        if (!image) {
          throw new Error(`The source image ${imageId} of the segmentation could not be loaded.`);
        }
        return image;
      })
    );

  /** Whether the RTSTRUCT writer writes a segmentation from its contours, as it decides. */
  const isContourSegmentation = (segmentation: AppTypes.Segmentation.SegmentationData) =>
    segmentation.sourceRepresentation === CONTOUR ||
    (!segmentation.representationData?.Labelmap && !!segmentation.representationData?.Contour);

  /** The images of the series that a contour segmentation is drawn on. */
  const getSourceImageIds = (segmentation: AppTypes.Segmentation.SegmentationData): string[] => {
    const listed = segmentation.representationData?.Contour?.referencedImageIds;
    if (listed?.length) {
      return listed;
    }
    const displaySetId = (segmentation.source as { displaySetId?: string } | undefined)
      ?.displaySetId;
    const displaySet = displaySetId
      ? servicesManager.services.displaySetService?.getDisplaySetByUID(displaySetId)
      : undefined;
    return displaySet?.imageIds ?? [];
  };

  /**
   * What an RTSTRUCT export of a contour segmentation looks up: the image of
   * a contour image reference, among the images its contours are drawn on
   * and the images of its source series, the plane of an image, and the
   * lines of a segment that the writer reads.
   */
  const getRTStructExportContext = (
    segmentation: AppTypes.Segmentation.SegmentationData,
    sourceImageIds: string[]
  ): RTStructExportContext => {
    const imageIds = new Set<string>();
    const uidsBySegment = segmentation.representationData?.Contour?.annotationUIDsMap;
    for (const uids of uidsBySegment?.values() ?? []) {
      for (const uid of uids) {
        const imageId =
          cornerstoneToolsAnnotation.state.getAnnotation(uid)?.metadata?.referencedImageId;
        if (imageId) {
          imageIds.add(imageId);
        }
      }
    }
    sourceImageIds.forEach(imageId => imageIds.add(imageId));
    const lookup = createImageIdLookup(imageIds);
    return {
      imageIdOf: reference => lookup.imageIdOf(reference),
      planeOf: imageId => metaData.get('imagePlaneModule', imageId),
      linesOf: segmentIndex => getSegmentLines(segmentation.segmentationId, segmentIndex),
    };
  };

  /** Tells the user what an RTSTRUCT save left out. */
  const showContourSaveWarnings = (warnings: string[] | undefined) => {
    if (!warnings?.length) {
      return;
    }
    const message = warnings.join(' ');
    console.warn(message);
    servicesManager.services.uiNotificationService?.show({
      title: 'Save Contours',
      message,
      type: 'warning',
    });
  };

  const actions = {
    /**
     * Writes a labelmap segmentation as a DICOM SEG dataset.
     *
     * Every layer is written with the segment of each label value (its
     * bindings), and every frame references the exact source image it was
     * drawn on. A segment above 255 is written as a 16-bit LABELMAP SEG, or
     * as its own BINARY frames; label values are never wrapped. Layers that
     * overlap are written as a BINARY SEG, since a LABELMAP frame keeps one
     * segment per voxel.
     *
     * @param params.options.dataSource - the data source the SEG is stored
     *   into, for its `segmentation.store` overrides. Not passed to the adapter.
     */
    generateSegmentation: async ({
      segmentationId,
      options = {},
    }: {
      segmentationId: string;
      options?: { dataSource?: string; predecessorImageId?: string; [key: string]: unknown };
    }) => {
      const { dataSource: dataSourceName, ...generateOptions } = options;
      const segmentation = cornerstoneToolsSegmentation.state.getSegmentation(segmentationId);
      if (!segmentation) {
        throw new Error(`No segmentation ${segmentationId}`);
      }
      const predecessorImageId =
        generateOptions.predecessorImageId ?? segmentation.predecessorImageId;

      // A data source can override the app-wide `segmentation.store.*` defaults.
      const dataSourceDefinition = dataSourceName
        ? extensionManager.getDataSourceDefinition(dataSourceName)
        : extensionManager.getActiveDataSourceDefinition();
      const dataSourceStoreOverride = dataSourceDefinition?.configuration?.segmentation?.store;

      const metadata = getSegmentMetadata(segmentation);
      const exported = buildLabelmapExport(segmentation, metadata, imageCache);
      exported.unboundLabels.forEach((labelValues, labelmapId) =>
        console.warn(
          `Label values ${labelValues.join(', ')} of layer ${labelmapId} of segmentation ` +
            `${segmentationId} have no segment. The SEG export does not include their voxels.`
        )
      );
      if (!exported.labelmaps3D.length) {
        throw new Error('The segmentation has no segment to export');
      }
      if (exported.maxSegmentIndex > MAX_DICOM_SEGMENT_NUMBER) {
        throw new Error(
          `Segment ${exported.maxSegmentIndex} is above ${MAX_DICOM_SEGMENT_NUMBER}, the ` +
            'largest segment number of a DICOM SEG.'
        );
      }

      // `...generateOptions` has the last word on the predecessor: the store
      // dialog sets it to `undefined` to say "a new series".
      const storeIntoSeriesImageId =
        'predecessorImageId' in generateOptions
          ? generateOptions.predecessorImageId
          : predecessorImageId;

      // dcmjs stamps dates and times in UTC; DICOM DA and TM are shown as they
      // are stored, so they are given in the local zone.
      const { date: creationDate, time: creationTime } = utils.getCurrentDicomDateTime();

      const saveOptions = {
        predecessorImageId,
        ContentDate: creationDate,
        ContentTime: creationTime,
        ...(storeIntoSeriesImageId ? {} : { SeriesDate: creationDate, SeriesTime: creationTime }),
        ...getSegmentationSaveOptions(customizationService, dataSourceStoreOverride),
        ...generateOptions,
        ...utils.getOhifWriterHeader(
          '@cornerstonejs/adapters',
          'CS3D',
          adaptersVersion,
          generateOptions as Parameters<typeof utils.getOhifWriterHeader>[3]
        ),
      };

      // The adapter reads `transferSyntaxUid` before `transferSyntaxUID`: a
      // caller's choice under either name applies to both.
      const transferSyntax = (generateOptions.transferSyntaxUid ??
        generateOptions.transferSyntaxUID) as string | undefined;
      if (transferSyntax) {
        saveOptions.transferSyntaxUID = transferSyntax;
        saveOptions.transferSyntaxUid = transferSyntax;
      }

      if (exported.layersOverlap && saveOptions.sopClassUID === LABELMAP_SEG_SOP_CLASS_UID) {
        console.warn(
          'generateSegmentation: overlapping segments cannot be stored as a LABELMAP SEG; ' +
            'switching to the binary SEG encoding for this store.'
        );
        saveOptions.sopClassUID = BITMAP_SEG_SOP_CLASS_UID;
      }

      // A BINARY SEG is derived from every source image; a LABELMAP SEG from
      // the images of its frames.
      const neededIndices =
        saveOptions.sopClassUID === LABELMAP_SEG_SOP_CLASS_UID
          ? new Set(exported.nonEmptyFrameIndices)
          : undefined;
      const referencedImages = await loadSourceImages(
        exported.referencedImageIds.map((imageId, index) =>
          !neededIndices || neededIndices.has(index) ? imageId : undefined
        )
      );

      const generated = await generateSegmentation(
        referencedImages,
        exported.labelmaps3D.length === 1 ? exported.labelmaps3D[0] : exported.labelmaps3D,
        metaData,
        saveOptions
      );
      deduplicateSourceReferences(generated.dataset);
      if (saveOptions.sopClassUID === BITMAP_SEG_SOP_CLASS_UID) {
        preserveBinarySegments(generated.dataset, exported.labelmaps3D);
        setSourceSliceThickness(generated.dataset, exported.referencedImageIds, metaData);
      } else if (saveOptions.sopClassUID === LABELMAP_SEG_SOP_CLASS_UID) {
        const stats = segmentation.cachedStats as
          | { segBackground?: Record<string, unknown> }
          | undefined;
        writeLabelmapBackground(generated.dataset, stats?.segBackground);
      }
      return generated;
    },

    /** Downloads a segmentation as a DICOM SEG file. Nothing is marked saved. */
    downloadSegmentation: async ({ segmentationId }) => {
      const segmentation = segmentationService.getSegmentation(segmentationId);
      const generatedSegmentation = await actions.generateSegmentation({ segmentationId });
      const storeFn = commandsManager.runCommand('createStoreFunction', {
        dataSource: 'download',
        defaultFileName: `${segmentation?.label || 'segmentation'}.dcm`,
      });
      return await storeFn(generatedSegmentation.dataset);
    },

    /**
     * Stores a segmentation as a new SEG or RTSTRUCT instance in the data
     * source the user picks. Its changes count as saved only when the data
     * source confirmed that exact SOP instance, which is then the predecessor of
     * the next save.
     *
     * @returns the result of the store function: the confirmed instance, or a
     *   download or clipboard export; undefined when the user cancels.
     */
    storeSegmentation: async ({ segmentationId, modality = 'SEG' }) => {
      const segmentation = segmentationService.getSegmentation(segmentationId);

      if (!segmentation) {
        throw new Error('No segmentation found');
      }

      const { label, predecessorImageId, labelIsGenerated } = segmentation;
      // Only a name the user chose goes to `itemName`, which the dialog offers
      // first; a generated one goes to `defaultSeriesDescription`, offered last.
      const chosenLabel = labelIsGenerated ? '' : label || '';
      const defaultSeriesDescription =
        (labelIsGenerated && label) || (modality === 'RTSTRUCT' ? 'Contours' : 'Segmentation');

      const {
        value: reportName,
        dataSourceName,
        series,
        seriesNumber,
        action,
      } = await createReportDialogPrompt({
        servicesManager,
        extensionManager,
        predecessorImageId,
        title: modality === 'RTSTRUCT' ? 'Save Contours' : 'Save Segmentation',
        modality,
        itemType: modality,
        itemName: chosenLabel,
        defaultSeriesDescription,
        enableDownload: true,
      });

      if (action !== PROMPT_RESPONSES.CREATE_REPORT) {
        return;
      }

      const defaultFileName =
        modality === 'RTSTRUCT' ? `rtss-${segmentationId}.dcm` : `${label || 'segmentation'}.dcm`;

      const storeFn = commandsManager.runCommand('createStoreFunction', {
        dataSource: dataSourceName,
        defaultFileName,
      });

      if (!storeFn) {
        throw new Error(`No valid store for dataSource: ${dataSourceName}`);
      }

      try {
        const save = segmentationService.beginSave(segmentationId);
        const args = {
          segmentationId,
          options: {
            // Resolve store overrides against the data source we are storing into.
            dataSource: dataSourceName,
            SeriesDescription: series ? undefined : reportName || label || defaultSeriesDescription,
            SeriesNumber: series ? undefined : seriesNumber,
            predecessorImageId: series,
          },
        };
        const generatedData =
          modality === 'RTSTRUCT'
            ? await actions.generateContour(args)
            : await actions.generateSegmentation(args);

        if (!generatedData?.dataset) {
          throw new Error('Error during segmentation generation');
        }
        if (modality === 'RTSTRUCT') {
          showContourSaveWarnings((generatedData as { warnings?: string[] }).warnings);
        }

        const { dataset: naturalizedReport } = generatedData;

        // After the generation, which is what names the series numbered here.
        utils.updateNewInstanceMetadata(naturalizedReport);

        // DCMJS assigns a dummy study id during creation, and this can cause problems, so clearing it out
        if (naturalizedReport.StudyID === 'No Study ID') {
          naturalizedReport.StudyID = '';
        }

        const result = (await storeFn(naturalizedReport)) as StoreResult;
        if (result?.kind === 'stored') {
          const { instance } = result;
          const stored = derivedDisplaySets.findInstanceDisplaySet(
            servicesManager.services.displaySetService,
            instance
          );
          save.confirm({
            dataSourceName: stored?.dataSourceName,
            SOPInstanceUID: instance.SOPInstanceUID,
            SeriesInstanceUID: instance.SeriesInstanceUID,
            StudyInstanceUID: instance.StudyInstanceUID,
            imageId: (instance as { imageId?: string }).imageId ?? stored?.predecessorImageId,
          });
        }
        return result;
      } catch (error) {
        console.debug('Error storing segmentation:', error);
        throw error;
      }
    },

    /**
     * Writes a segmentation as an RTSTRUCT dataset. The segments carry the
     * color they are stored with; the segmentation itself is not changed.
     *
     * A contour segmentation loaded from an RTSTRUCT is written with what that
     * RTSTRUCT said of its ROIs and of the contours that nobody changed (see
     * `applyRTStructProvenance`).
     *
     * @returns the dataset, and the warnings for the user about what it
     *   leaves out
     * @throws when an ROI cannot be written, with a message for the user
     */
    generateContour: async args => {
      const { segmentationId, options } = args;
      // `dataSource` is only used by the SEG store path; keep it out of the RTSS options.
      const { dataSource: _dataSource, ...contourOptions } = options ?? {};
      const segmentation = segmentationService.getSegmentation(segmentationId);
      if (!segmentation) {
        throw new Error(`No segmentation ${segmentationId}`);
      }
      const segments = Object.fromEntries(
        Object.entries(segmentation.segments).map(([key, segment]) => [
          key,
          segment && {
            ...segment,
            color: getStoredColor(segmentationId, Number(key), segment),
          },
        ])
      ) as unknown as typeof segmentation.segments;
      const predecessorImageId =
        contourOptions.predecessorImageId ?? segmentation.predecessorImageId;

      // The structure set date/time is stamped in the local zone; see generateSegmentation.
      const { date: structureSetDate, time: structureSetTime } = utils.getCurrentDicomDateTime();

      const contours = isContourSegmentation(segmentation);
      const source = { ...segmentation, segments };
      const sourceImageIds = contours ? getSourceImageIds(segmentation) : [];
      if (contours && !segmentation.representationData.Contour?.referencedImageIds?.length) {
        // Contours drawn from scratch hold no source image list; the writer
        // takes the study of the structure set from a source image.
        source.representationData = {
          ...segmentation.representationData,
          Contour: {
            ...segmentation.representationData.Contour,
            referencedImageIds: sourceImageIds,
          },
        };
      }

      const dataset = await generateRTSSFromRepresentation(source, {
        predecessorImageId,
        StructureSetDate: structureSetDate,
        StructureSetTime: structureSetTime,
        ...contourOptions,
        ...utils.getOhifWriterHeader(
          '@cornerstonejs/adapters',
          'CS3D',
          adaptersVersion,
          contourOptions
        ),
      });
      if (!contours) {
        return { dataset, warnings: [] as string[] };
      }
      const { warnings } = applyRTStructProvenance(
        dataset,
        source,
        getRTStructExportContext(segmentation, sourceImageIds)
      );
      return { dataset, warnings };
    },

    /** Downloads an RTSTRUCT of a segmentation. Nothing is marked saved. */
    downloadRTSS: async args => {
      const { dataset, warnings } = await actions.generateContour(args);
      showContourSaveWarnings(warnings);
      const { InstanceNumber: instanceNumber = 1, SeriesInstanceUID: seriesUID } = dataset;
      const storeFn = commandsManager.runCommand('createStoreFunction', {
        dataSource: 'download',
        defaultFileName: `rtss-${seriesUID}-${instanceNumber}.dcm`,
      });
      return await storeFn(dataset);
    },

    toggleActiveSegmentationUtility: ({ itemId: buttonId }) => {
      const { uiState, setUIState } = useUIStateStore.getState();
      const isButtonActive = uiState['activeSegmentationUtility'] === buttonId;
      setUIState('activeSegmentationUtility', isButtonActive ? null : buttonId);
    },
  };

  const definitions = {
    generateSegmentation: actions.generateSegmentation,
    downloadSegmentation: actions.downloadSegmentation,
    storeSegmentation: actions.storeSegmentation,
    downloadRTSS: actions.downloadRTSS,
    toggleActiveSegmentationUtility: actions.toggleActiveSegmentationUtility,
  };

  return {
    actions,
    definitions,
    defaultContext: 'SEGMENTATION',
  };
};

export default commandsModule;
