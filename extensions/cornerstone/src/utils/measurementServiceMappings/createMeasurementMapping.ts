import { displaySetRegistry } from '@cornerstonejs/core';
import { annotation as csAnnotation, type Types as ToolTypes } from '@cornerstonejs/tools';
import { utils } from '@ohif/core';

import getSOPInstanceAttributes from './utils/getSOPInstanceAttributes';
import getDisplayUnit from './utils/getDisplayUnit';

type Annotation = ToolTypes.Annotation;
type DisplaySet = AppTypes.DisplaySet & {
  instances?: Array<{ SOPInstanceUID?: string; InstanceNumber?: number }>;
  isMultiFrame?: boolean;
  SeriesNumber?: number;
};

/** One current result of a measurement, as `annotation.get(uid).getMeasurements()` gives it. */
export type MeasurementResultValues = Readonly<Record<string, unknown>> & {
  readonly toolName: string;
  readonly targetId: string;
};

/** What a mapping knows about one stored annotation. */
export type MeasurementContext = {
  annotation: Annotation;
  /** The current results, one per measured target. Empty until the tool measured it. */
  results: readonly MeasurementResultValues[];
  displaySet?: DisplaySet;
  SOPInstanceUID?: string;
  SeriesInstanceUID?: string;
  StudyInstanceUID?: string;
  frameNumber: number;
  customizationService?: AppTypes.CustomizationService;
};

export type MeasurementMappingSpec = {
  /** The type in the CSV report, such as `Cornerstone:Length`. */
  reportType: string;
  /** The world points of the measurement; the handles by default. */
  points?: (annotation: Annotation) => unknown;
  /** The first lines of the panel row; `context.results` is empty until the tool measured. */
  primary: (context: MeasurementContext) => string[];
  /** The report columns of the measurement, between its type and its frame of reference. */
  report?: (context: MeasurementContext) => { columns: string[]; values: unknown[] };
  /**
   * The lines of the row while the values of the annotation are out of date, in place of
   * them and of the image. It has no report then. Undefined while the values are right.
   */
  outdatedMessage?: (annotationUID: string) => string[] | undefined;
};

type ValueTypeOf = (toolName: string) => string | undefined;

/**
 * Resolve only identities the annotation carries. A spatial frame can cover
 * many CT, MR and PET series. It identifies where to draw, not which series
 * should be credited with the measurement.
 */
export function getAnnotationDisplaySet(
  annotation: Annotation,
  displaySetService: AppTypes.DisplaySetService
) {
  const { displaySetId, referencedImageId, volumeId, sourceStudyInstanceUID } =
    annotation.metadata as Annotation['metadata'] & { sourceStudyInstanceUID?: string };
  const image = getSOPInstanceAttributes(referencedImageId);
  let displaySet =
    typeof displaySetId === 'string'
      ? (displaySetService.getDisplaySetByUID(displaySetId) as DisplaySet)
      : undefined;
  const source = referencedImageId ?? volumeId;
  if (!displaySet && source) {
    const matches = displaySetRegistry
      .findIds(source)
      .map(id => displaySetService.getDisplaySetByUID(id))
      .filter(Boolean);
    if (matches.length === 1) {
      displaySet = matches[0] as DisplaySet;
    } else if (!matches.length && image.SOPInstanceUID) {
      displaySet = displaySetService.getDisplaySetForSOPInstanceUID(
        image.SOPInstanceUID,
        image.SeriesInstanceUID,
        image.frameNumber
      ) as DisplaySet;
    }
  }

  // A fusion measurement can name the PET display set on an image of
  // the CT. Never pair the CT's SOP with the PET's identity.
  const sameSeries =
    !displaySet?.SeriesInstanceUID ||
    !image.SeriesInstanceUID ||
    displaySet.SeriesInstanceUID === image.SeriesInstanceUID;
  return {
    displaySet,
    SOPInstanceUID: sameSeries ? image.SOPInstanceUID : undefined,
    SeriesInstanceUID: displaySet?.SeriesInstanceUID ?? image.SeriesInstanceUID,
    StudyInstanceUID:
      displaySet?.StudyInstanceUID ?? image.StudyInstanceUID ?? sourceStudyInstanceUID,
    frameNumber: sameSeries ? (image.frameNumber ?? 1) : 1,
  };
}

/** `S: 2 I: 14 F: 3` for the series, instance and frame of a measurement. */
export function seriesText({ displaySet, SOPInstanceUID, frameNumber }: MeasurementContext) {
  if (!displaySet) {
    return undefined;
  }
  const instance = displaySet.instances?.find(image => image.SOPInstanceUID === SOPInstanceUID);
  const instanceText = instance?.InstanceNumber ? ` I: ${instance.InstanceNumber}` : '';
  const frameText = displaySet.isMultiFrame ? ` F: ${frameNumber}` : '';
  return `S: ${displaySet.SeriesNumber ?? ''}${instanceText}${frameText}`;
}

export const round = (value: unknown, digits = 2) =>
  Array.isArray(value)
    ? value.map(item => utils.roundNumber(item, digits)).join(', ')
    : utils.roundNumber(value as number, digits);

export const isNumber = (value: unknown): value is number | number[] =>
  (typeof value === 'number' && Number.isFinite(value)) ||
  (Array.isArray(value) && value.length > 0 && value.every(Number.isFinite));

/** `Max: 120 HU` */
export function statistic(name: string, value: unknown, unit: unknown) {
  return `${name}: ${round(value)} ${getDisplayUnit(unit)}`;
}

/**
 * The modality of a measured target, so that a fusion ROI shows one line per
 * modality. Undefined when the target does not say.
 */
export function targetModality(targetId: string): string | undefined {
  const separator = targetId.indexOf(':');
  const kind = targetId.slice(0, separator);
  const id = targetId.slice(separator + 1);
  if (kind === 'imageId') {
    return getSOPInstanceAttributes(id).Modality;
  }
  return undefined;
}

/** The results, one per modality: two targets of one modality show once. */
export function resultsByModality(results: readonly MeasurementResultValues[]) {
  const seen = new Set<string>();
  return results.filter(result => {
    const modality = targetModality(result.targetId);
    if (!modality) {
      return true;
    }
    if (seen.has(modality)) {
      return false;
    }
    seen.add(modality);
    return true;
  });
}

function pointsText(points: unknown): string | undefined {
  return Array.isArray(points) && points.every(Array.isArray)
    ? points.map(point => point.join(' ')).join(';')
    : undefined;
}

/**
 * A mapping of one Cornerstone tool. Its measurement reads the annotation and
 * its current results from Cornerstone each time: nothing is copied into the
 * measurement service.
 */
export function createMeasurementMapping(spec: MeasurementMappingSpec) {
  return {
    spec,
    toMeasurement(
      { annotation }: { annotation: Annotation },
      displaySetService: AppTypes.DisplaySetService,
      _cornerstoneViewportService?: unknown,
      getValueTypeFromToolType?: ValueTypeOf,
      customizationService?: AppTypes.CustomizationService
    ) {
      const { metadata, data, annotationUID } = annotation ?? {};
      if (!metadata || !data) {
        return null;
      }
      const { toolName, referencedImageId, FrameOfReferenceUID } = metadata;
      const reference = getAnnotationDisplaySet(annotation, displaySetService);
      // A SCOORD3D finding references the spatial frame alone. Looking up
      // the first series in that frame attributes it to unrelated images.
      const spatialFinding =
        FrameOfReferenceUID &&
        !referencedImageId &&
        !metadata.volumeId &&
        !metadata.displaySetId &&
        reference.StudyInstanceUID;
      if (!reference.displaySet && !spatialFinding) {
        throw new Error(`No display set shows ${toolName} ${annotationUID}`);
      }

      const outdatedMessage = spec.outdatedMessage?.(annotationUID);
      const isOutdated = outdatedMessage !== undefined;
      const results = (
        isOutdated ? [] : (csAnnotation.get(annotationUID)?.getMeasurements() ?? [])
      ) as readonly MeasurementResultValues[];
      const context: MeasurementContext = {
        annotation,
        results,
        customizationService,
        ...reference,
      };
      const points = spec.points ? spec.points(annotation) : data.handles?.points;

      return {
        uid: annotationUID,
        SOPInstanceUID: reference.SOPInstanceUID,
        FrameOfReferenceUID,
        points,
        textBox: data.handles?.textBox,
        metadata,
        referenceSeriesUID: reference.SeriesInstanceUID,
        referenceStudyUID: reference.StudyInstanceUID,
        referencedImageId,
        frameNumber: reference.frameNumber,
        toolName,
        displaySetInstanceUID: reference.displaySet?.displaySetInstanceUID,
        label: data.label,
        displayText: {
          primary: isOutdated ? outdatedMessage : spec.primary(context),
          // The image of the old values is not where the new ones will be.
          secondary: !reference.displaySet
            ? []
            : [isOutdated ? `S: ${reference.displaySet.SeriesNumber ?? ''}` : seriesText(context)],
        },
        results,
        type: getValueTypeFromToolType?.(toolName),
        getReport: () => {
          // Asked again: a caller can keep the measurement while its values go out of date.
          if (isOutdated || spec.outdatedMessage?.(annotationUID) !== undefined) {
            throw new Error(`${toolName} ${annotationUID} is outdated: measure it again first.`);
          }
          const columns = ['AnnotationType'];
          const values: unknown[] = [spec.reportType];
          const own = spec.report?.(context);
          if (own) {
            columns.push(...own.columns);
            values.push(...own.values);
          }
          if (FrameOfReferenceUID) {
            columns.push('FrameOfReferenceUID');
            values.push(FrameOfReferenceUID);
          }
          const text = pointsText(points);
          if (text) {
            columns.push('points');
            values.push(text);
          }
          return { columns, values };
        },
      };
    },
  };
}

export type CornerstoneMeasurementMapping = ReturnType<typeof createMeasurementMapping>;
