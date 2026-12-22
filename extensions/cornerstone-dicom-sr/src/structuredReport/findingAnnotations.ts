import { metaData, utilities as csUtils } from '@cornerstonejs/core';
import type { Types as ToolTypes } from '@cornerstonejs/tools';
import { adaptersSR } from '@cornerstonejs/adapters';

import toolNames from '../tools/toolNames';
import getRenderableData from '../utils/getRenderableData';
import getLabelFromDCMJSImportedToolData from '../utils/getLabelFromDCMJSImportedToolData';
import { CodeNameCodeSequenceValues } from '../enums';
import { toList } from './parseMeasurementReport';
import type { FindingPlace } from './findingPlaces';
import { codesOfGroups, createStoredFinding, indexReport } from './storedFinding';
import type { ReportIndex } from './storedFinding';
import type { ContentItem, ReportedValue, StructuredReportFinding } from './types';

const { MeasurementReport, CodeScheme: Cornerstone3DCodeScheme } = adaptersSR.Cornerstone3D;

type Annotation = ToolTypes.Annotation & Record<string, any>;

/** What builds the annotation of a finding. */
export type FindingAnnotationContext = {
  srInstance: ContentItem;
  /** The report as its findings keep it; made from `srInstance` when absent. */
  reportIndex?: ReportIndex;
  predecessorImageId?: string;
  /**
   * The tool names whose annotations the viewer can edit and list. A finding
   * whose adapter gives another tool shows as a display of the report.
   * Undefined accepts every tool that an adapter gives.
   */
  editableToolNames?: ReadonlySet<string>;
  codingValues?: Record<string, unknown>;
  /**
   * The `onBeforeSRImport` customization: changes the tool state that the SR
   * adapters read from a finding, before it becomes an annotation.
   */
  onBeforeSRImport?: (props: { storedMeasurementByAnnotationType; displaySet }) => unknown;
  /** The `onBeforeSRAddMeasurement` customization: changes a finding before its display. */
  onBeforeSRAddMeasurement?: (props: {
    measurement: StructuredReportFinding;
    StudyInstanceUID: string;
    SeriesInstanceUID: string;
  }) => StructuredReportFinding | undefined;
  displaySet: AppTypes.DisplaySet;
};

/**
 * The statistics that an SR adapter restores, and the concepts that report
 * each one. An adapter that restores one the report does not give invents
 * it (a zero length or area), so it is removed: the tool measures it again.
 */
const REPORTED_BY: Record<string, string[]> = {
  length: ['Length', 'Long Axis'],
  width: ['Width', 'Short Axis'],
  area: ['Area'],
  perimeter: ['Perimeter'],
  radius: ['Radius', 'Perimeter'],
  mean: ['Mean'],
  stdDev: ['Standard Deviation'],
  max: ['Maximum'],
  min: ['Minimum'],
};

function keepReportedResults(cachedStats: unknown, reportedValues: ReportedValue[]) {
  if (!cachedStats || typeof cachedStats !== 'object') {
    return {};
  }
  const reported = new Set(
    reportedValues.filter(value => value.values.length).map(value => value.name)
  );
  const result: Record<string, unknown> = {};
  for (const [targetId, stats] of Object.entries(cachedStats as Record<string, unknown>)) {
    if (!stats || typeof stats !== 'object') {
      result[targetId] = stats;
      continue;
    }
    const kept = { ...(stats as Record<string, unknown>) };
    for (const [key, concepts] of Object.entries(REPORTED_BY)) {
      if (key in kept && !concepts.some(concept => reported.has(concept))) {
        delete kept[key];
      }
    }
    result[targetId] = kept;
  }
  return result;
}

const convertCode = (codingValues: Record<string, any> = {}, code) => {
  if (!code || code.CodingSchemeDesignator === 'CORNERSTONEJS') {
    return undefined;
  }
  const ref = `${code.CodingSchemeDesignator}:${code.CodeValue}`;
  return { ...codingValues[ref], ref, ...code, text: code.CodeMeaning };
};

const convertSites = (codingValues: Record<string, any> = {}, sites) => {
  const result = toList(sites)
    .map(site => convertCode(codingValues, Array.isArray(site) ? site[0] : site))
    .filter(Boolean);
  return result.length ? result : undefined;
};

/**
 * The tool state of one finding from the SR adapters: one tool annotation,
 * or undefined when no adapter reads it.
 */
function convertFinding(
  finding: StructuredReportFinding,
  place: Extract<FindingPlace, { status: 'shown' }>,
  context: FindingAnnotationContext
): { toolName: string; toolData: Record<string, any> } | undefined {
  if (finding.measurementGroups.length !== 1) {
    // Groups merged by their tracking identifier give one tool each.
    return undefined;
  }
  const { srInstance } = context;
  const dataset = {
    ContentTemplateSequence: srInstance.ContentTemplateSequence,
    imageId: context.predecessorImageId,
    ContentSequence: [
      {
        ValueType: 'CONTAINER',
        ConceptNameCodeSequence: {
          CodeValue: CodeNameCodeSequenceValues.ImagingMeasurements,
          CodingSchemeDesignator: 'DCM',
          CodeMeaning: 'Imaging Measurements',
        },
        ContentSequence: finding.measurementGroups,
      },
    ],
  };
  const imageIdBySOP: Record<string, string> = {};
  if (place.imageId && place.ReferencedSOPInstanceUID) {
    imageIdBySOP[`${place.ReferencedSOPInstanceUID}:${place.frameNumber ?? 1}`] = place.imageId;
  }
  let byType: Record<string, Record<string, any>[]>;
  try {
    byType = MeasurementReport.generateToolState(dataset, imageIdBySOP, metaData, undefined);
  } catch (error) {
    console.warn('Structured report: the adapters cannot read finding', finding.index, error);
    return undefined;
  }
  if (typeof context.onBeforeSRImport === 'function') {
    byType =
      (context.onBeforeSRImport({
        storedMeasurementByAnnotationType: byType,
        displaySet: context.displaySet,
      }) as typeof byType) ?? byType;
  }
  const entries = Object.entries(byType ?? {}).flatMap(([toolName, list]) =>
    toList(list).map(toolData => ({ toolName, toolData }))
  );
  if (entries.length !== 1) {
    return undefined;
  }
  const [entry] = entries;
  const points = entry.toolData?.annotation?.data?.handles?.points;
  if (!Array.isArray(points) || !points.length) {
    return undefined;
  }
  if (place.imageId && !entry.toolData.annotation.metadata?.referencedImageId) {
    return undefined;
  }
  if (context.editableToolNames && !context.editableToolNames.has(entry.toolName)) {
    return undefined;
  }
  return entry;
}

/** The metadata that places an annotation: its source display set, its image and its phase. */
function placeMetadata(place: FindingPlace) {
  if (place.status !== 'shown') {
    return {};
  }
  const metadata: Record<string, unknown> = {};
  if (place.FrameOfReferenceUID) {
    metadata.FrameOfReferenceUID = place.FrameOfReferenceUID;
  }
  if (place.imageId) {
    metadata.referencedImageId = place.imageId;
  }
  if (place.displaySetInstanceUID) {
    metadata.displaySetId = place.displaySetInstanceUID;
  }
  if (place.dimensionGroupNumber !== undefined) {
    metadata.dimensionGroupNumber = place.dimensionGroupNumber;
  }
  return metadata;
}

/** The label that a report gives a finding: a comment, or a free text finding or site. */
function freeTextLabel(finding: StructuredReportFinding): string | undefined {
  const label = finding.labels.find(
    entry =>
      entry.value === '' || entry.label === Cornerstone3DCodeScheme.codeValues.CORNERSTONEFREETEXT
  );
  if (!label) {
    return undefined;
  }
  return label.value === '' ? label.label : label.value;
}

/** A tool annotation of a finding that the adapters read, with the results it reports. */
function createToolAnnotation(
  finding: StructuredReportFinding,
  place: FindingPlace,
  { toolName, toolData }: { toolName: string; toolData: Record<string, any> },
  context: FindingAnnotationContext
): Annotation {
  const { annotation } = toolData;
  const data = { ...annotation.data };
  delete data.annotationUID;
  const finding_ = convertCode(context.codingValues, toList(toolData.finding)[0]);
  const findingSites = convertSites(context.codingValues, toolData.findingSites);
  const record: Annotation = {
    annotationUID: csUtils.uuidv4(),
    highlighted: false,
    // The results arrive with the report: they are current for these handles.
    invalidated: false,
    isLocked: false,
    isVisible: true,
    predecessorImageId: context.predecessorImageId,
    metadata: {
      ...annotation.metadata,
      ...placeMetadata(place),
      toolName,
    },
    data: {
      ...data,
      cachedStats: keepReportedResults(data.cachedStats, finding.reportedValues),
      label: getLabelFromDCMJSImportedToolData(toolData),
      finding: finding_,
      findingSites,
      TrackingUniqueIdentifier: finding.TrackingUniqueIdentifier,
      TrackingIdentifier: finding.TrackingIdentifier,
    },
  } as Annotation;
  findingSites?.forEach(site => {
    if (site.type) {
      record.data[site.type] = site;
    }
  });
  if (record.data.handles?.points?.length) {
    csUtils.updatePlaneRestriction(record.data.handles.points, record.metadata);
  }
  return record;
}

/**
 * A display of a finding as the report draws it, with the values it reports:
 * a finding that no adapter reads, and a finding that shows nowhere. Its
 * finding and finding sites are the codes of the report, which an edit can
 * change; the report's content stays on the annotation for a save.
 */
function createReportDisplayAnnotation(
  finding: StructuredReportFinding,
  place: FindingPlace,
  context: FindingAnnotationContext,
  storedGroups: ContentItem[]
): Annotation {
  const shown = place.status === 'shown';
  const imageId = shown ? place.imageId : undefined;
  const renderableData: Record<string, unknown[]> = {};
  let points: unknown[] = [];
  if (shown) {
    for (const coords of finding.coords) {
      const data = getRenderableData({ ...coords, imageId } as never);
      if (!Array.isArray(data) || !data.length) {
        continue;
      }
      (renderableData[coords.GraphicType] ??= []).push(data);
      if (!points.length) {
        points = data;
      }
    }
  }
  const metadata: Record<string, unknown> = {
    ...placeMetadata(place),
    toolName: toolNames.DICOMSRDisplay,
    valueType: finding.coords[0]?.ValueType,
    graphicType: finding.graphicType,
  };
  if (points.length) {
    csUtils.updatePlaneRestriction(points as never, metadata as never);
  }
  const codes = codesOfGroups(storedGroups);
  return {
    annotationUID: csUtils.uuidv4(),
    highlighted: false,
    invalidated: false,
    isLocked: false,
    isVisible: true,
    predecessorImageId: context.predecessorImageId,
    metadata,
    data: {
      label: freeTextLabel(finding),
      finding: convertCode(context.codingValues, codes.finding),
      findingSites: convertSites(context.codingValues, codes.findingSites),
      handles: { points, textBox: {} },
      cachedStats: {},
      frameNumber: shown ? place.frameNumber : undefined,
      renderableData,
      TrackingUniqueIdentifier: finding.TrackingUniqueIdentifier,
      TrackingIdentifier: finding.TrackingIdentifier,
      labels: finding.labels,
      reportedValues: finding.reportedValues,
      status: shown ? (points.length ? 'shown' : 'unrenderable') : place.status,
      reason:
        place.status === 'shown'
          ? points.length
            ? undefined
            : `The graphic type ${finding.graphicType} cannot be drawn.`
          : place.reason,
    },
  } as unknown as Annotation;
}

/**
 * The annotation of a finding in the report's collection, and the finding
 * as it is placed. Each annotation has a new UID: two reports can carry the
 * same tracking unique identifier.
 *
 * Every annotation keeps the finding as the report stored it
 * (`data.storedFinding`): a save writes it unchanged while nobody edits it,
 * and changes only the edited parts of it otherwise.
 */
export function createFindingAnnotation(
  finding: StructuredReportFinding,
  place: FindingPlace,
  context: FindingAnnotationContext
): { annotation: Annotation; finding: StructuredReportFinding } {
  const converted = place.status === 'shown' ? convertFinding(finding, place, context) : undefined;
  let annotation: Annotation;
  let displayed = finding;
  if (converted) {
    annotation = createToolAnnotation(finding, place, converted, context);
  } else {
    if (typeof context.onBeforeSRAddMeasurement === 'function') {
      displayed =
        context.onBeforeSRAddMeasurement({
          measurement: finding,
          StudyInstanceUID: context.displaySet.StudyInstanceUID,
          SeriesInstanceUID: context.displaySet.SeriesInstanceUID,
        }) ?? finding;
    }
    annotation = createReportDisplayAnnotation(
      displayed,
      place,
      context,
      finding.measurementGroups
    );
  }
  // SCOORD3D carries a spatial frame without naming any image series. Keep
  // the report study for grouping even if this finding has no image source.
  Object.assign(annotation.metadata, {
    sourceStudyInstanceUID: context.displaySet.StudyInstanceUID,
  });
  annotation.data.storedFinding = createStoredFinding(
    finding.measurementGroups,
    annotation,
    context.reportIndex ?? indexReport(context.srInstance)
  );

  const status: StructuredReportFinding['status'] = converted
    ? 'shown'
    : (annotation.data.status as StructuredReportFinding['status']);
  const placed: StructuredReportFinding = {
    ...displayed,
    status,
    reason: converted ? undefined : (annotation.data.reason as string | undefined),
    annotationUID: annotation.annotationUID,
    isNative: !!converted,
  };
  if (place.status === 'shown') {
    Object.assign(placed, {
      displaySetInstanceUID: place.displaySetInstanceUID,
      imageId: place.imageId,
      ReferencedSOPInstanceUID: place.ReferencedSOPInstanceUID,
      frameNumber: place.frameNumber,
      frameNumbers: place.frameNumbers,
      FrameOfReferenceUID: place.FrameOfReferenceUID ?? annotation.metadata?.FrameOfReferenceUID,
      dimensionGroupNumber: place.dimensionGroupNumber,
      viewReference: viewReferenceOf(annotation),
    });
  }
  return { annotation, finding: placed };
}

/** A view reference that shows an annotation: its image, or the center of its points. */
function viewReferenceOf(annotation: Annotation): Record<string, unknown> | undefined {
  const { metadata, data } = annotation;
  if (metadata.referencedImageId) {
    return {
      referencedImageId: metadata.referencedImageId,
      FrameOfReferenceUID: metadata.FrameOfReferenceUID,
      ...(metadata.displaySetId ? { displaySetId: metadata.displaySetId } : {}),
      ...(metadata.dimensionGroupNumber !== undefined
        ? { dimensionGroupNumber: metadata.dimensionGroupNumber }
        : {}),
    };
  }
  const points = (data?.handles?.points ?? []) as number[][];
  if (!metadata.FrameOfReferenceUID || !points.length) {
    return undefined;
  }
  const center = [0, 0, 0];
  for (const point of points) {
    center[0] += point[0] / points.length;
    center[1] += point[1] / points.length;
    center[2] += point[2] / points.length;
  }
  return {
    FrameOfReferenceUID: metadata.FrameOfReferenceUID,
    cameraFocalPoint: center,
    planeRestriction: metadata.planeRestriction,
  };
}
