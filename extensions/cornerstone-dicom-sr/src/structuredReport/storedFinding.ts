import { adaptersSR } from '@cornerstonejs/adapters';

import toolNames from '../tools/toolNames';
import { CodeNameCodeSequenceValues, CodingSchemeDesignators } from '../enums';
import {
  codeOf,
  imageLibraryOf,
  imagingMeasurementsOf,
  isMeasurementGroup,
  toList,
} from './parseMeasurementReport';
import type {
  CodedConcept,
  ContentCategory,
  ContentItem,
  EvidenceEntry,
  EvidenceSequenceName,
  FindingFingerprint,
  SourceReport,
  StoredFinding,
} from './types';

const {
  MeasurementReport,
  COMMENT_CODE,
  TEXT_ANNOTATION_POSITION,
  CodeScheme: Cornerstone3DCodeScheme,
} = adaptersSR.Cornerstone3D;

type Annotation = {
  annotationUID?: string;
  metadata?: Record<string, any>;
  data?: Record<string, any>;
  [key: string]: unknown;
};

/** SR display sub-types have no SR adapter of their own; they are written as the base tool. */
const EXPORT_TOOL_TYPE: Record<string, string> = {
  SRPoint: 'Probe',
  SRRectangleROI: 'RectangleROI',
};

/** The tool type whose SR adapter writes an annotation of this tool. */
export function exportToolTypeOf(toolName: string): string {
  return EXPORT_TOOL_TYPE[toolName] ?? toolName;
}

/** The SR adapter that writes an annotation of this tool, if there is one. */
export function adapterOf(toolName: string) {
  return MeasurementReport.measurementAdapterByToolType.get(exportToolTypeOf(toolName));
}

export const EVIDENCE_SEQUENCES: EvidenceSequenceName[] = [
  'CurrentRequestedProcedureEvidenceSequence',
  'PertinentOtherEvidenceSequence',
];

const FINDING_CONCEPT = {
  CodeValue: '121071',
  CodingSchemeDesignator: 'DCM',
  CodeMeaning: 'Finding',
};
const FINDING_SITE_CONCEPT = {
  CodeValue: CodeNameCodeSequenceValues.FindingSiteSCT,
  CodingSchemeDesignator: CodingSchemeDesignators.SCT,
  CodeMeaning: 'Finding Site',
};
const COMMENT_CONCEPT = {
  CodeValue: COMMENT_CODE.value,
  CodingSchemeDesignator: COMMENT_CODE.schemeDesignator,
  CodeMeaning: COMMENT_CODE.meaning,
};

/** The coded concept attributes that a written code keeps. */
const CODE_ATTRIBUTES = [
  'CodeValue',
  'CodingSchemeDesignator',
  'CodingSchemeVersion',
  'CodeMeaning',
  'LongCodeValue',
  'URNCodeValue',
  'ContextIdentifier',
  'ContextUID',
  'MappingResource',
  'MappingResourceUID',
  'MappingResourceName',
  'ContextGroupVersion',
  'ContextGroupExtensionFlag',
  'ContextGroupLocalVersion',
  'ContextGroupExtensionCreatorUID',
];

/**
 * A copy of a value with plain data only: typed arrays become lists, and a
 * naturalized one-item sequence loses its list accessors (its non-enumerable
 * `0` refers to itself). Every copy of an annotation keeps such a value as it
 * is, whatever it uses: `structuredClone`, a property copy or JSON.
 */
export function toPlain<T = unknown>(value: unknown, path: Set<object> = new Set()): T {
  if (typeof value === 'function') {
    return undefined;
  }
  if (value === null || typeof value !== 'object') {
    return value as T;
  }
  if (ArrayBuffer.isView(value)) {
    return Array.from(value as unknown as ArrayLike<number>) as T;
  }
  if (value instanceof ArrayBuffer) {
    return value.slice(0) as T;
  }
  if (path.has(value)) {
    throw new Error('The content of the structured report refers to itself.');
  }
  path.add(value);
  try {
    if (Array.isArray(value)) {
      return value.map(item => toPlain(item, path)) as T;
    }
    const copy: Record<string, unknown> = {};
    for (const key of Object.keys(value)) {
      const item = toPlain(value[key], path);
      if (item !== undefined) {
        copy[key] = item;
      }
    }
    return copy as T;
  } finally {
    path.delete(value);
  }
}

const conceptOf = (item: ContentItem) => codeOf(item?.ConceptNameCodeSequence);

const isConcept = (
  item: ContentItem,
  code: { CodeValue: string; CodingSchemeDesignator: string }
) => {
  const concept = conceptOf(item);
  return (
    concept?.CodeValue === code.CodeValue &&
    concept?.CodingSchemeDesignator === code.CodingSchemeDesignator
  );
};

const isFindingSiteConcept = (item: ContentItem) => {
  const concept = conceptOf(item);
  return (
    (concept?.CodingSchemeDesignator === CodingSchemeDesignators.SCT &&
      concept?.CodeValue === CodeNameCodeSequenceValues.FindingSiteSCT) ||
    (concept?.CodingSchemeDesignator === CodingSchemeDesignators.SRT &&
      concept?.CodeValue === CodeNameCodeSequenceValues.FindingSite)
  );
};

/** A label that Cornerstone stores as a code: the free text of its own coding scheme. */
export function isFreeTextCode(code: CodedConcept | undefined): boolean {
  return (
    !!code &&
    CodingSchemeDesignators.CornerstoneCodeSchemes.includes(code.CodingSchemeDesignator) &&
    (code.CodeValue === Cornerstone3DCodeScheme.codeValues.CORNERSTONEFREETEXT ||
      code.CodeValue === Cornerstone3DCodeScheme.codeValues.FREE_TEXT_CODE_VALUE)
  );
}

/**
 * The part of a measurement group that a content item belongs to. The SR
 * adapters write every item that is not `other`: a save that changes one part
 * replaces that part's items, and keeps every `other` item as stored.
 */
export function categoryOf(item: ContentItem): ContentCategory {
  if (isConcept(item, { CodeValue: '112039', CodingSchemeDesignator: 'DCM' })) {
    return 'trackingIdentifier';
  }
  if (isConcept(item, { CodeValue: '112040', CodingSchemeDesignator: 'DCM' })) {
    return 'trackingUID';
  }
  const concept = conceptOf(item);
  if (concept?.CodingSchemeDesignator === TEXT_ANNOTATION_POSITION.schemeDesignator) {
    // 99CS3D: the text position, or what the adapters write with the geometry
    // (control points, contour rings, hole controls, spline type).
    return concept.CodeValue === TEXT_ANNOTATION_POSITION.value ? 'textPosition' : 'measurement';
  }
  if (isConcept(item, COMMENT_CONCEPT)) {
    return 'label';
  }
  if (isConcept(item, FINDING_CONCEPT)) {
    return isFreeTextCode(codeOf(item.ConceptCodeSequence)) ? 'label' : 'finding';
  }
  if (isFindingSiteConcept(item)) {
    return isFreeTextCode(codeOf(item.ConceptCodeSequence)) ? 'label' : 'findingSites';
  }
  if (item?.ValueType === 'NUM' || item?.ValueType === 'SCOORD' || item?.ValueType === 'SCOORD3D') {
    return 'measurement';
  }
  return 'other';
}

/** The code of a coded concept as text: scheme, value and meaning. */
export function codeKey(code: CodedConcept & Record<string, any>): string {
  if (!code) {
    return '';
  }
  const value = code.CodeValue ?? code.LongCodeValue ?? code.URNCodeValue ?? '';
  return `${code.CodingSchemeDesignator ?? ''}|${value}|${code.CodeMeaning ?? ''}`;
}

/** A code as DICOM writes it: the coded concept attributes, nothing of the viewer's. */
export function writableCode(code: Record<string, any>): CodedConcept & Record<string, unknown> {
  const value = code?.CodeValue ?? code?.LongCodeValue ?? code?.URNCodeValue;
  if (!value || !code.CodingSchemeDesignator) {
    throw new Error(
      `The code ${JSON.stringify(code?.ref ?? code?.text ?? code)} has no code value and coding scheme to write.`
    );
  }
  const written: Record<string, unknown> = {};
  for (const attribute of CODE_ATTRIBUTES) {
    if (code[attribute] !== undefined && code[attribute] !== null && code[attribute] !== '') {
      written[attribute] = toPlain(code[attribute]);
    }
  }
  if (written.CodeMeaning === undefined) {
    written.CodeMeaning = code.text ?? '';
  }
  return written;
}

/** The Comment item that holds a label, as the SR adapters write it. */
export function labelItems(label: string | undefined): ContentItem[] {
  if (!label) {
    return [];
  }
  return [
    {
      RelationshipType: 'CONTAINS',
      ValueType: 'TEXT',
      ConceptNameCodeSequence: { ...COMMENT_CONCEPT },
      TextValue: label,
    },
  ];
}

const codedItem = (concept: CodedConcept, code: Record<string, any>): ContentItem => ({
  RelationshipType: 'CONTAINS',
  ValueType: 'CODE',
  ConceptNameCodeSequence: { ...concept },
  ConceptCodeSequence: writableCode(code),
});

/**
 * The Finding items of a finding code: the stored item of the same code,
 * with all it holds, or a new one.
 */
export function findingItems(finding: Record<string, any> | undefined, stored: ContentItem[]) {
  if (!finding) {
    return [];
  }
  const same = stored.find(
    item =>
      categoryOf(item) === 'finding' &&
      codeKey(codeOf(item.ConceptCodeSequence)) === codeKey(finding)
  );
  return [same ? toPlain<ContentItem>(same) : codedItem(FINDING_CONCEPT, finding)];
}

/** The Finding Site items of finding site codes: a stored item of the same code, or a new one. */
export function findingSiteItems(sites: Record<string, any>[] | undefined, stored: ContentItem[]) {
  const unused = stored.filter(item => categoryOf(item) === 'findingSites');
  return (sites ?? []).filter(Boolean).map(site => {
    const index = unused.findIndex(
      item => codeKey(codeOf(item.ConceptCodeSequence)) === codeKey(site)
    );
    if (index === -1) {
      return codedItem(FINDING_SITE_CONCEPT, site);
    }
    const [same] = unused.splice(index, 1);
    return toPlain<ContentItem>(same);
  });
}

/** The content items of a group and of every content item in it, depth first. */
function* contentTree(items: ContentItem[]): Generator<ContentItem> {
  for (const item of items) {
    if (!item || typeof item !== 'object') {
      continue;
    }
    yield item;
    yield* contentTree(toList(item.ContentSequence));
  }
}

/** The SOP instance UIDs that content items reference, in order, each once. */
export function referencedSOPInstanceUIDs(items: ContentItem[]): string[] {
  const uids: string[] = [];
  for (const item of contentTree(items)) {
    for (const reference of toList(item.ReferencedSOPSequence)) {
      const uid = toList<string>(reference?.ReferencedSOPInstanceUID)[0];
      if (uid && !uids.includes(uid)) {
        uids.push(uid);
      }
    }
  }
  return uids;
}

/**
 * The first SOP reference of each SOP instance that content items reference;
 * with `valueType`, only the references of items of that value type (`IMAGE`).
 */
export function referencesBySOPInstanceUID(
  items: ContentItem[],
  valueType?: string
): Map<string, ContentItem> {
  const references = new Map<string, ContentItem>();
  for (const item of contentTree(items)) {
    if (valueType && item.ValueType !== valueType) {
      continue;
    }
    for (const reference of toList(item.ReferencedSOPSequence)) {
      const uid = toList<string>(reference?.ReferencedSOPInstanceUID)[0];
      if (uid && !references.has(uid)) {
        references.set(uid, reference);
      }
    }
  }
  return references;
}

/** True when content items hold 3D coordinates, which only a Comprehensive 3D SR may hold. */
export function hasSpatialCoordinates3D(items: ContentItem[]): boolean {
  for (const item of contentTree(items)) {
    if (item.ValueType === 'SCOORD3D') {
      return true;
    }
  }
  return false;
}

/**
 * True when content items refer to other content items by their position in
 * the tree (a by-reference relationship), which a new tree does not keep.
 */
export function hasContentItemReferences(items: ContentItem[]): boolean {
  for (const item of contentTree(items)) {
    if (item.ReferencedContentItemIdentifier !== undefined) {
      return true;
    }
  }
  return false;
}

// ---------------------------------------------------------------------------
// What a save writes of an annotation, by part.

const PLACEHOLDER_REFERENCE = {
  ReferencedSOPClassUID: '0',
  ReferencedSOPInstanceUID: '0',
};

/** A number to compare: rounded far below what an edit moves. */
const rounded = (value: unknown) => {
  const number = Number(value);
  if (!Number.isFinite(number)) {
    return String(value);
  }
  const result = Math.round(number * 1e4) / 1e4;
  return result === 0 ? 0 : result;
};

/** Stable text of a value: keys sorted, numbers rounded. */
function canonical(value: unknown): string {
  if (value === undefined) {
    return '';
  }
  return JSON.stringify(sortedRounded(value));
}

function sortedRounded(value: unknown): unknown {
  if (typeof value === 'number') {
    return rounded(value);
  }
  if (ArrayBuffer.isView(value)) {
    return Array.from(value as unknown as ArrayLike<number>).map(rounded);
  }
  if (Array.isArray(value)) {
    return value.map(sortedRounded);
  }
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map(key => [key, sortedRounded(value[key])])
    );
  }
  return value;
}

/** What the geometry of a written content item is: its coordinates, not its values. */
function geometryParts(item: ContentItem): string[] {
  if (item.ValueType === 'SCOORD' || item.ValueType === 'SCOORD3D') {
    return [
      canonical({
        ValueType: item.ValueType,
        GraphicType: toList(item.GraphicType)[0],
        GraphicData: item.GraphicData,
        concept: codeKey(conceptOf(item)),
        frameOfReference: toList(item.ReferencedFrameOfReferenceUID)[0],
      }),
    ];
  }
  if (item.ValueType === 'NUM') {
    // A NUM is a value of the geometry: only the coordinates it is inferred from.
    return toList(item.ContentSequence)
      .filter(child => child?.ValueType === 'SCOORD' || child?.ValueType === 'SCOORD3D')
      .flatMap(geometryParts);
  }
  // A 99CS3D item of the geometry: the contour rings, the spline type.
  return [canonical({ concept: codeKey(conceptOf(item)), value: item.TextValue ?? item.UID })];
}

/** The data of an annotation that the viewer changes all the time, which a save does not write. */
const VOLATILE_DATA = new Set([
  'cachedStats',
  'label',
  'finding',
  'findingSites',
  'storedFinding',
  'invalidated',
]);

/** The geometry of an annotation from its data, for one that no adapter writes. */
function dataGeometry(data: Record<string, any> = {}): string {
  const kept: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(data)) {
    if (VOLATILE_DATA.has(key) || (value && typeof value === 'object' && 'CodeValue' in value)) {
      continue;
    }
    if (key === 'handles' && value && typeof value === 'object') {
      const {
        activeHandleIndex: _active,
        textBox: _textBox,
        ...handles
      } = value as Record<string, unknown>;
      kept.handles = handles;
      continue;
    }
    kept[key] = value;
  }
  return `data:${canonical(kept)}`;
}

/**
 * The content items that the SR adapter of an annotation's tool writes for
 * its geometry: no label, finding or finding site, and a placeholder image
 * reference.
 */
function adapterGeometryContent(annotation: Annotation): ContentItem[] {
  const { metadata = {}, data = {} } = annotation;
  const adapter = adapterOf(metadata.toolName);
  if (!adapter) {
    throw new Error(`No SR adapter writes ${metadata.toolName}.`);
  }
  const tool = {
    ...annotation,
    finding: undefined,
    findingSites: [],
    data: { ...data, label: undefined },
  };
  const written = MeasurementReport.getTID300ContentItem(
    tool,
    PLACEHOLDER_REFERENCE,
    adapter,
    !metadata.referencedImageId
  );
  return toList(written.contentItem());
}

/** The label, finding and finding sites that a save writes for an annotation. */
export type FindingEdits = {
  label?: string;
  finding?: Record<string, any>;
  findingSites?: Record<string, any>[];
};

/**
 * What a save writes of an annotation, by part, as text to compare with the
 * fingerprint of the annotation as loaded. The geometry is what the SR
 * adapter of the tool writes, without the measured values: a viewport that
 * measures the same geometry again changes nothing. Never throws: an
 * annotation that the adapter cannot write is compared by its data.
 */
export function fingerprintOf(annotation: Annotation, edits?: FindingEdits): FindingFingerprint {
  const { metadata = {}, data = {} } = annotation;
  const label = edits && 'label' in edits ? edits.label : data.label;
  const finding = edits && 'finding' in edits ? edits.finding : data.finding;
  const findingSites = edits && 'findingSites' in edits ? edits.findingSites : data.findingSites;

  let geometry: string;
  let textPosition = '';
  let trackingIdentifier = '';
  if (metadata.toolName === toolNames.DICOMSRDisplay) {
    geometry = canonical(data.handles?.points ?? []);
  } else {
    try {
      const content = adapterGeometryContent(annotation);
      const parts = new Set<string>();
      for (const item of content) {
        const category = categoryOf(item);
        if (category === 'measurement') {
          geometryParts(item).forEach(part => parts.add(part));
        } else if (category === 'textPosition') {
          textPosition = canonical(item.GraphicData);
        } else if (category === 'trackingIdentifier') {
          trackingIdentifier = String(toList(item.TextValue)[0] ?? '');
        }
      }
      geometry = [...parts].sort().join('\n');
    } catch {
      geometry = dataGeometry(data);
    }
  }

  return {
    placement: metadata.referencedImageId
      ? `image:${metadata.referencedImageId}`
      : `frameOfReference:${metadata.FrameOfReferenceUID ?? ''}`,
    geometry,
    textPosition,
    trackingIdentifier,
    label: label ? String(label) : '',
    finding: finding ? codeKey(finding as CodedConcept) : '',
    findingSites: (Array.isArray(findingSites) ? findingSites : [])
      .filter(Boolean)
      .map(site => codeKey(site))
      .sort()
      .join('\n'),
  };
}

/** The parts of a finding that differ from the fingerprint of the finding as loaded. */
export function changedParts(
  stored: FindingFingerprint,
  current: FindingFingerprint
): Set<keyof FindingFingerprint> {
  const changed = new Set<keyof FindingFingerprint>();
  for (const key of Object.keys(stored) as (keyof FindingFingerprint)[]) {
    if (stored[key] !== current[key]) {
      changed.add(key);
    }
  }
  return changed;
}

// ---------------------------------------------------------------------------
// A loaded report, as its findings keep it.

/** What a report gives each of its findings: itself, its evidence and its image library. */
export type ReportIndex = {
  report: SourceReport;
  evidenceBySOPInstanceUID: Map<string, EvidenceEntry>;
  imageLibraryBySOPInstanceUID: Map<string, ContentItem>;
};

const conceptValue = (item: ContentItem) => conceptOf(item)?.CodeValue;

/** The evidence entries of a report header, by SOP instance UID; the first entry of each wins. */
export function indexEvidence(dataset: ContentItem): Map<string, EvidenceEntry> {
  const evidenceBySOPInstanceUID = new Map<string, EvidenceEntry>();
  for (const sequence of EVIDENCE_SEQUENCES) {
    for (const study of toList(dataset?.[sequence])) {
      const StudyInstanceUID = toList<string>(study?.StudyInstanceUID)[0];
      for (const seriesItem of toList(study?.ReferencedSeriesSequence)) {
        const series = toPlain<ContentItem>(seriesItem);
        delete series.ReferencedSOPSequence;
        for (const sop of toList(seriesItem?.ReferencedSOPSequence)) {
          const uid = toList<string>(sop?.ReferencedSOPInstanceUID)[0];
          if (uid && StudyInstanceUID && !evidenceBySOPInstanceUID.has(uid)) {
            evidenceBySOPInstanceUID.set(uid, {
              sequence,
              StudyInstanceUID,
              series,
              sop: toPlain(sop),
            });
          }
        }
      }
    }
  }
  return evidenceBySOPInstanceUID;
}

/** Indexes a loaded report for its findings. */
export function indexReport(instance: ContentItem): ReportIndex {
  const evidenceBySOPInstanceUID = indexEvidence(instance);

  const root = toList(instance?.ContentSequence);
  const imageLibraryBySOPInstanceUID = new Map<string, ContentItem>();
  const imageLibrary = imageLibraryOf(root);
  for (const entry of toList(imageLibrary?.ContentSequence)) {
    const isGroup = conceptValue(entry) === CodeNameCodeSequenceValues.ImageLibraryGroup;
    for (const image of isGroup ? toList(entry.ContentSequence) : [entry]) {
      const uid = toList<string>(
        toList(image?.ReferencedSOPSequence)[0]?.ReferencedSOPInstanceUID
      )[0];
      if (uid && !imageLibraryBySOPInstanceUID.has(uid)) {
        imageLibraryBySOPInstanceUID.set(uid, toPlain(image));
      }
    }
  }

  // Every saved report writes its own image library and the measurements it
  // reads (the first Imaging Measurements container); the rest of the root is
  // the report's context and content, which a save keeps.
  const measurements = imagingMeasurementsOf(root);
  const context = root.filter(item => item?.RelationshipType !== 'CONTAINS');
  const content = root.filter(
    item => item?.RelationshipType === 'CONTAINS' && item !== imageLibrary && item !== measurements
  );
  const measurementsContent = toList(measurements?.ContentSequence).filter(
    item => !isMeasurementGroup(item)
  );
  const references = referencedSOPInstanceUIDs([...content, ...measurementsContent]);
  const report: SourceReport = {
    StudyInstanceUID: instance?.StudyInstanceUID,
    SeriesInstanceUID: instance?.SeriesInstanceUID,
    SOPInstanceUID: instance?.SOPInstanceUID,
    SOPClassUID: instance?.SOPClassUID,
    context: context.map(item => toPlain<ContentItem>(item)),
    content: content.map(item => toPlain<ContentItem>(item)),
    measurementsContent: measurementsContent.map(item => toPlain<ContentItem>(item)),
    evidence: references.map(uid => evidenceBySOPInstanceUID.get(uid)).filter(Boolean),
    imageLibrary: references.map(uid => imageLibraryBySOPInstanceUID.get(uid)).filter(Boolean),
  };
  return { report, evidenceBySOPInstanceUID, imageLibraryBySOPInstanceUID };
}

/**
 * What the annotation of a finding keeps of it: its measurement groups as
 * stored, its report, the evidence of what it references, and the
 * fingerprint of the annotation as loaded.
 */
export function createStoredFinding(
  measurementGroups: ContentItem[],
  annotation: Annotation,
  index: ReportIndex
): StoredFinding {
  const groups = measurementGroups.map(group => toPlain<ContentItem>(group));
  const references = referencedSOPInstanceUIDs(groups);
  return {
    measurementGroups: groups,
    fingerprint: fingerprintOf(annotation),
    report: index.report,
    evidence: references.map(uid => index.evidenceBySOPInstanceUID.get(uid)).filter(Boolean),
    imageLibrary: references
      .map(uid => index.imageLibraryBySOPInstanceUID.get(uid))
      .filter(Boolean),
  };
}

/** The stored finding of an annotation, when it has a valid one. */
export function storedFindingOf(annotation: Annotation): StoredFinding | undefined {
  const stored = annotation?.data?.storedFinding as StoredFinding | undefined;
  if (
    !stored ||
    !Array.isArray(stored.measurementGroups) ||
    !stored.measurementGroups.length ||
    !stored.fingerprint ||
    !stored.report
  ) {
    return undefined;
  }
  return stored;
}

// ---------------------------------------------------------------------------
// Edits of stored measurement groups.

/** The order in which the SR adapters write the parts of a group. */
const CATEGORY_RANK: Record<Exclude<ContentCategory, 'other'>, number> = {
  trackingIdentifier: 0,
  trackingUID: 1,
  finding: 2,
  findingSites: 3,
  measurement: 4,
  label: 5,
  textPosition: 6,
};

export type GroupReplacements = Partial<Record<Exclude<ContentCategory, 'other'>, ContentItem[]>>;

/**
 * The part of each item of a finding's groups, where the label is the item
 * that the viewer reads it from: the first comment, and the free text codes
 * that Cornerstone writes a label as. A second comment is the report's own
 * (`other`), and stays when the label changes.
 */
export function categorizerOf(groups: ContentItem[]): (item: ContentItem) => ContentCategory {
  const comments = topLevelItems(groups).filter(
    item => categoryOf(item) === 'label' && isConcept(item, COMMENT_CONCEPT)
  );
  const laterComments = new Set(comments.slice(1));
  return item => (laterComments.has(item) ? 'other' : categoryOf(item));
}

/**
 * The measurement groups of a finding with some of their parts replaced.
 * Every other item stays as stored, in its place. A replaced part goes where
 * the first group holds it; the other groups lose theirs. A part that no
 * group holds goes into the first group, where the adapters write it.
 */
export function replaceGroupParts(
  groups: ContentItem[],
  replacements: GroupReplacements,
  categorize: (item: ContentItem) => ContentCategory = categorizerOf(groups)
): ContentItem[] {
  const categories = Object.keys(replacements) as Exclude<ContentCategory, 'other'>[];
  if (!categories.length) {
    return groups.map(group => toPlain(group));
  }
  const holder = new Map<string, number>();
  groups.forEach((group, groupIndex) => {
    for (const item of toList(group.ContentSequence)) {
      const category = categorize(item);
      if (categories.includes(category as never) && !holder.has(category)) {
        holder.set(category, groupIndex);
      }
    }
  });

  return groups.map((group, groupIndex) => {
    const written: ContentItem[] = [];
    const placed = new Set<string>();
    // The parts that no group holds go into the first group, before the
    // first stored part that the adapters write after them.
    const missing =
      groupIndex === 0
        ? categories
            .filter(category => !holder.has(category))
            .sort((a, b) => CATEGORY_RANK[a] - CATEGORY_RANK[b])
        : [];
    const placeMissingBefore = (rank: number) => {
      while (missing.length && CATEGORY_RANK[missing[0]] < rank) {
        written.push(...replacements[missing.shift()]);
      }
    };
    for (const item of toList(group.ContentSequence)) {
      const category = categorize(item);
      if (category !== 'other') {
        placeMissingBefore(CATEGORY_RANK[category]);
      }
      if (!categories.includes(category as never)) {
        written.push(toPlain(item));
        continue;
      }
      if (holder.get(category) === groupIndex && !placed.has(category)) {
        written.push(...replacements[category]);
        placed.add(category);
      }
    }
    placeMissingBefore(Infinity);
    return { ...toPlain<ContentItem>(group), ContentSequence: written };
  });
}

const isGraphic = (item: ContentItem) =>
  item?.ValueType === 'SCOORD' || item?.ValueType === 'SCOORD3D';

/** The value type and concept of a content item: where a writer puts what it writes. */
const slotOf = (item: ContentItem) => {
  const concept = conceptOf(item);
  return `${item?.ValueType}|${concept?.CodingSchemeDesignator ?? ''}:${concept?.CodeValue ?? ''}`;
};

/** The coordinates of the SCOORD and SCOORD3D items of a content item and its descendants. */
function coordinatesIn(item: ContentItem): string[] {
  return [...contentTree([item])]
    .filter(isGraphic)
    .map(graphic => canonical(toList(graphic.GraphicData)));
}

/**
 * The coordinates that the SR adapters read a finding's geometry from: those
 * of its first NUM, else those of its group, a text position last.
 */
function readGeometryOf(items: ContentItem[]): ContentItem | undefined {
  const num = items.find(item => item?.ValueType === 'NUM');
  const graphics = toList(num ? num.ContentSequence : items).filter(isGraphic);
  return graphics.find(item => categoryOf(item) !== 'textPosition') ?? graphics[0];
}

/** True for content items of a Cornerstone SR adapter: their tracking identifier is one of theirs. */
function isAdapterContent(items: ContentItem[]): boolean {
  const text = toList<string>(
    items.find(item => categoryOf(item) === 'trackingIdentifier')?.TextValue
  )[0];
  return typeof text === 'string' && !!MeasurementReport.getAdapterForTrackingIdentifier(text);
}

/**
 * How a save of a moved finding treats the measurement items of its stored
 * groups, given the items that its SR adapter writes now.
 *
 * In groups that a Cornerstone SR adapter wrote, every measurement item is
 * the adapter's, and the adapter writes it again. In groups of another writer
 * that an adapter reads, the items of the value types and concepts that the
 * adapter writes and the coordinates that it read are replaced; an item that
 * is not a graphic and holds those coordinates was measured on the old
 * geometry, and is `stale` unless the adapter writes it again; every other
 * item is the writer's own, which the move does not change, and stays as
 * `other`.
 */
export function movedGeometryParts(
  groups: ContentItem[],
  adapterItems: ContentItem[]
): { categorize: (item: ContentItem) => ContentCategory; stale: ContentItem[] } {
  const categorize = categorizerOf(groups);
  const items = topLevelItems(groups);
  if (isAdapterContent(items)) {
    return { categorize, stale: [] };
  }
  const slots = new Set(
    adapterItems.filter(item => categoryOf(item) === 'measurement').map(slotOf)
  );
  const isAdapters = (item: ContentItem) =>
    slots.has(slotOf(item)) ||
    conceptOf(item)?.CodingSchemeDesignator === TEXT_ANNOTATION_POSITION.schemeDesignator;
  const measurement = items.filter(item => categorize(item) === 'measurement');
  const read = readGeometryOf(items);
  const geometry = new Set(
    [...measurement.filter(isAdapters), ...(read ? [read] : [])].flatMap(coordinatesIn)
  );
  const kept = new Set<ContentItem>();
  const stale: ContentItem[] = [];
  for (const item of measurement) {
    if (isAdapters(item)) {
      continue;
    }
    if (!coordinatesIn(item).some(coordinates => geometry.has(coordinates))) {
      kept.add(item);
    } else if (!isGraphic(item)) {
      stale.push(item);
    }
  }
  return { categorize: item => (kept.has(item) ? 'other' : categorize(item)), stale };
}

/**
 * The image references of new content, made the stored ones for the same
 * SOP instance: the same SOP class, and the same list of frames.
 */
export function withStoredReferences(items: ContentItem[], stored: ContentItem[]): ContentItem[] {
  const storedReferences = referencesBySOPInstanceUID(stored);
  const copy = items.map(item => toPlain<ContentItem>(item));
  for (const item of contentTree(copy)) {
    if (!item.ReferencedSOPSequence) {
      continue;
    }
    const references = toList(item.ReferencedSOPSequence).map(reference => {
      const uid = toList<string>(reference?.ReferencedSOPInstanceUID)[0];
      const same = uid && storedReferences.get(uid);
      return same ? toPlain(same) : reference;
    });
    item.ReferencedSOPSequence = Array.isArray(item.ReferencedSOPSequence)
      ? references
      : references[0];
  }
  return copy;
}

/** The items of a group of one part. */
export function itemsOf(group: ContentItem | undefined, category: ContentCategory): ContentItem[] {
  return toList(group?.ContentSequence).filter(item => categoryOf(item) === category);
}

/** Every content item of measurement groups, at their top level. */
export function topLevelItems(groups: ContentItem[]): ContentItem[] {
  return groups.flatMap(group => toList(group?.ContentSequence));
}

/** A finding code and finding site codes of stored measurement groups, as the viewer holds them. */
export function codesOfGroups(groups: ContentItem[]): {
  finding?: CodedConcept;
  findingSites: CodedConcept[];
} {
  const items = topLevelItems(groups);
  const findingItem = items.find(item => categoryOf(item) === 'finding');
  const findingSites = items
    .filter(item => categoryOf(item) === 'findingSites')
    .map(item => codeOf(item.ConceptCodeSequence))
    .filter(Boolean);
  return { finding: codeOf(findingItem?.ConceptCodeSequence), findingSites };
}
