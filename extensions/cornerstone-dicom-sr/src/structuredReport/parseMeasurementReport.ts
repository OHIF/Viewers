import { adaptersSR } from '@cornerstonejs/adapters';

import { CodeNameCodeSequenceValues, CodingSchemeDesignators } from '../enums';
import type {
  CodedConcept,
  ContentItem,
  FindingCoordinates,
  ParsedMeasurementReport,
  ReferencedImage,
  ReportedValue,
  StructuredReportFinding,
} from './types';

const {
  TEXT_ANNOTATION_POSITION,
  COMMENT_CODE,
  CodeScheme: Cornerstone3DCodeScheme,
} = adaptersSR.Cornerstone3D;

/** A naturalized sequence is a list, one item, or absent. */
export function toList<T = ContentItem>(value: unknown): T[] {
  if (value === undefined || value === null) {
    return [];
  }
  return (Array.isArray(value) ? value : [value]) as T[];
}

/** The first item of a naturalized code sequence. */
export function codeOf(sequence: unknown): CodedConcept | undefined {
  return toList<CodedConcept>(sequence)[0];
}

const conceptValue = (item: ContentItem) => codeOf(item?.ConceptNameCodeSequence)?.CodeValue;

/** True for a content item whose concept is a DCM code. */
function isDCMConcept(item: ContentItem, codeValue: string): boolean {
  const concept = codeOf(item?.ConceptNameCodeSequence);
  return concept?.CodeValue === codeValue && concept?.CodingSchemeDesignator === 'DCM';
}

/** The Imaging Measurements container of a report's root, by its code (DCM 126010). */
export function imagingMeasurementsOf(root: ContentItem[]): ContentItem | undefined {
  return root.find(item => isDCMConcept(item, CodeNameCodeSequenceValues.ImagingMeasurements));
}

/** The Image Library container of a report's root, by its code (DCM 111028). */
export function imageLibraryOf(root: ContentItem[]): ContentItem | undefined {
  return root.find(item => isDCMConcept(item, CodeNameCodeSequenceValues.ImageLibrary));
}

/** True for a measurement group (DCM 125007). */
export function isMeasurementGroup(item: ContentItem): boolean {
  return isDCMConcept(item, CodeNameCodeSequenceValues.MeasurementGroup);
}

const isScoord = (item: ContentItem) =>
  item?.ValueType === 'SCOORD' || item?.ValueType === 'SCOORD3D';

function isTextPosition(item: ContentItem) {
  const concept = codeOf(item?.ConceptNameCodeSequence);
  return (
    !!concept &&
    concept.CodeValue === TEXT_ANNOTATION_POSITION.value &&
    concept.CodingSchemeDesignator === TEXT_ANNOTATION_POSITION.schemeDesignator
  );
}

/**
 * Parses the measurements of a TID 1500 Imaging Measurement Report: one
 * finding for each Tracking Unique Identifier, its measurement groups merged,
 * and one finding for each measurement group without one. Nothing is
 * dropped: a group without geometry is a finding without coordinates.
 */
export function parseMeasurementReport(instance: ContentItem): ParsedMeasurementReport {
  const root = toList(instance?.ContentSequence);
  return {
    findings: parseFindings(root),
    referencedImages: parseReferencedImages(root),
  };
}

function parseFindings(root: ContentItem[]): StructuredReportFinding[] {
  const groups = toList(imagingMeasurementsOf(root)?.ContentSequence).filter(isMeasurementGroup);

  // Groups with the same tracking unique identifier describe one finding.
  const byTrackingUID = new Map<string, ContentItem[]>();
  const ordered: ContentItem[][] = [];
  for (const group of groups) {
    const trackingUID = trackingUniqueIdentifierOf(toList(group.ContentSequence));
    const known = trackingUID === undefined ? undefined : byTrackingUID.get(trackingUID);
    if (known) {
      known.push(group);
      continue;
    }
    const findingGroups = [group];
    if (trackingUID !== undefined) {
      byTrackingUID.set(trackingUID, findingGroups);
    }
    ordered.push(findingGroups);
  }

  return ordered.map((measurementGroups, index) => parseFinding(measurementGroups, index));
}

function trackingUniqueIdentifierOf(content: ContentItem[]): string | undefined {
  const item = content.find(
    contentItem => conceptValue(contentItem) === CodeNameCodeSequenceValues.TrackingUniqueIdentifier
  );
  const uid = toList<string>(item?.UID)[0];
  return typeof uid === 'string' && uid ? uid : undefined;
}

function parseFinding(measurementGroups: ContentItem[], index: number): StructuredReportFinding {
  const content = measurementGroups.flatMap(group => toList(group.ContentSequence));
  const trackingIdentifierItem = content.find(
    item => conceptValue(item) === CodeNameCodeSequenceValues.TrackingIdentifier
  );
  const TrackingIdentifier = toList<string>(trackingIdentifierItem?.TextValue)[0];

  const finding: StructuredReportFinding = {
    index,
    TrackingUniqueIdentifier: trackingUniqueIdentifierOf(content),
    TrackingIdentifier: typeof TrackingIdentifier === 'string' ? TrackingIdentifier : undefined,
    measurementGroups,
    coords: [],
    reportedValues: [],
    labels: [],
    is3DMeasurement: false,
    status: 'pending',
  };

  // TID 1410: the geometry at the top level of the group. Otherwise each NUM
  // is INFERRED FROM its own SCOORD.
  const topLevelGraphic = content.find(item => isScoord(item) && !isTextPosition(item));
  if (topLevelGraphic) {
    addGraphic(finding, topLevelGraphic);
  }

  for (const item of content) {
    if (item.ValueType === 'NUM') {
      addNumericValue(finding, item, !topLevelGraphic);
    }
  }
  addTextLabels(finding, content);
  return finding;
}

function addGraphic(finding: StructuredReportFinding, graphicItem: ContentItem) {
  const coords = coordinatesOf(graphicItem);
  const concept = codeOf(graphicItem.ConceptNameCodeSequence);
  finding.coords.push(coords);
  finding.graphicType = coords.GraphicType;
  finding.graphicCode = concept
    ? `${concept.CodingSchemeDesignator}:${concept.CodeValue}`
    : undefined;
  finding.is3DMeasurement = coords.ValueType === 'SCOORD3D';
  const data = coords.GraphicData as ArrayLike<number> | undefined;
  if (data && typeof data.length === 'number') {
    finding.pointsLength = data.length / (finding.is3DMeasurement ? 3 : 2);
  }
}

/** The coordinates of a SCOORD or SCOORD3D content item. */
export function coordinatesOf(graphicItem: ContentItem): FindingCoordinates {
  const { ValueType, GraphicType, GraphicData } = graphicItem;
  return {
    ValueType,
    GraphicType: toList<string>(GraphicType)[0],
    GraphicData,
    ReferencedSOPSequence: toList(graphicItem.ContentSequence).find(
      item => item?.ReferencedSOPSequence
    )?.ReferencedSOPSequence,
    ReferencedFrameOfReferenceSequence:
      toList<string>(graphicItem.ReferencedFrameOfReferenceUID)[0] ??
      toList(graphicItem.ContentSequence).find(item => item?.ReferencedFrameOfReferenceSequence)
        ?.ReferencedFrameOfReferenceSequence,
  };
}

function addNumericValue(
  finding: StructuredReportFinding,
  item: ContentItem,
  takeGeometry: boolean
) {
  const concept = codeOf(item.ConceptNameCodeSequence);
  if (takeGeometry) {
    // The geometry of a NUM is a SCOORD without a concept name; a named one
    // is a control point list.
    const scoords = toList(item.ContentSequence).filter(isScoord);
    const scoord = scoords.find(child => !child.ConceptNameCodeSequence) ?? scoords[0];
    if (scoord) {
      if (!finding.coords.length) {
        addGraphic(finding, scoord);
      } else {
        finding.coords.push(coordinatesOf(scoord));
      }
    }
  }

  // An empty MeasuredValueSequence marks a value as not available.
  const measuredValue = toList(item.MeasuredValueSequence)[0];
  const values = toList<number | string>(measuredValue?.NumericValue).filter(
    value => value !== null && value !== undefined && value !== ''
  );
  const unit = codeOf(measuredValue?.MeasurementUnitsCodeSequence);
  finding.reportedValues.push({ name: concept?.CodeMeaning, concept, values, unit });
  if (values.length) {
    finding.labels.push({
      label: concept?.CodeMeaning ?? '',
      value: [values.join(', '), unitText(unit)].filter(Boolean).join(' '),
    });
  }
}

/** The unit as a reader writes it: the UCUM code, or its meaning for a unity code. */
function unitText(unit: CodedConcept | undefined): string {
  if (!unit) {
    return '';
  }
  if (unit.CodeValue === '1') {
    return unit.CodeMeaning && unit.CodeMeaning !== 'no units' ? unit.CodeMeaning : '';
  }
  return unit.CodeValue ?? unit.CodeMeaning ?? '';
}

function addTextLabels(finding: StructuredReportFinding, content: ContentItem[]) {
  for (const item of content) {
    const concept = codeOf(item.ConceptNameCodeSequence);
    if (
      concept?.CodingSchemeDesignator === COMMENT_CODE.schemeDesignator &&
      concept?.CodeValue === COMMENT_CODE.value &&
      item.TextValue
    ) {
      finding.labels.push({ label: String(item.TextValue), value: '' });
    }
  }

  const findingItem = content.find(
    item => conceptValue(item) === CodeNameCodeSequenceValues.Finding
  );
  const findingCode = codeOf(findingItem?.ConceptCodeSequence);
  if (findingCode?.CodeMeaning) {
    finding.labels.push({
      label: isFreeText(findingCode)
        ? Cornerstone3DCodeScheme.codeValues.CORNERSTONEFREETEXT
        : 'Finding',
      value: findingCode.CodeMeaning,
    });
  }

  for (const item of content) {
    const concept = codeOf(item.ConceptNameCodeSequence);
    const isSite =
      (concept?.CodingSchemeDesignator === CodingSchemeDesignators.SCT &&
        concept?.CodeValue === CodeNameCodeSequenceValues.FindingSiteSCT) ||
      (concept?.CodingSchemeDesignator === CodingSchemeDesignators.SRT &&
        concept?.CodeValue === CodeNameCodeSequenceValues.FindingSite);
    const site = isSite ? codeOf(item.ConceptCodeSequence) : undefined;
    if (site?.CodeMeaning) {
      finding.labels.push({
        label: isFreeText(site)
          ? Cornerstone3DCodeScheme.codeValues.CORNERSTONEFREETEXT
          : 'Finding Site',
        value: site.CodeMeaning,
      });
    }
  }
}

function isFreeText(code: CodedConcept) {
  return (
    CodingSchemeDesignators.CornerstoneCodeSchemes.includes(code.CodingSchemeDesignator) &&
    code.CodeValue === Cornerstone3DCodeScheme.codeValues.CORNERSTONEFREETEXT
  );
}

function parseReferencedImages(root: ContentItem[]): ReferencedImage[] {
  const referencedImages: ReferencedImage[] = [];
  for (const group of toList(imageLibraryOf(root)?.ContentSequence)) {
    const isGroup = conceptValue(group) === CodeNameCodeSequenceValues.ImageLibraryGroup;
    for (const entry of isGroup ? toList(group.ContentSequence) : [group]) {
      for (const reference of toList(entry?.ReferencedSOPSequence)) {
        if (reference?.ReferencedSOPClassUID && reference?.ReferencedSOPInstanceUID) {
          referencedImages.push({
            ReferencedSOPClassUID: reference.ReferencedSOPClassUID,
            ReferencedSOPInstanceUID: reference.ReferencedSOPInstanceUID,
          });
        }
      }
    }
  }
  return referencedImages;
}

/**
 * The frames that a ReferencedSOPSequence item lists, from 1. Absent or empty
 * (an invalid but seen value) means the single frame of the image: `[]`.
 * Undefined when a listed value is not a frame number.
 */
export function referencedFramesOf(referencedSOPSequence: ContentItem): number[] | undefined {
  const listed = toList<unknown>(referencedSOPSequence?.ReferencedFrameNumber).filter(
    value => value !== null && value !== undefined && value !== ''
  );
  const frames = listed.map(value => Number(value));
  return frames.every(frame => Number.isInteger(frame) && frame >= 1) ? frames : undefined;
}
