import { cache, metaData } from '@cornerstonejs/core';
import { NO_IMAGE_ID, adaptersSR, version as adaptersVersion } from '@cornerstonejs/adapters';
import { DicomMetadataStore, utils } from '@ohif/core';

import { CodeNameCodeSequenceValues } from '../enums';
import {
  codeOf,
  imageLibraryOf,
  imagingMeasurementsOf,
  toList,
} from '../structuredReport/parseMeasurementReport';
import {
  contextByDimension,
  isContextItem,
  meaningKey,
  withContext,
} from '../structuredReport/reportContext';
import {
  EVIDENCE_SEQUENCES,
  categoryOf,
  exportToolTypeOf,
  findingItems,
  findingSiteItems,
  hasContentItemReferences,
  hasSpatialCoordinates3D,
  indexEvidence,
  indexReport,
  labelItems,
  movedGeometryParts,
  referencedSOPInstanceUIDs,
  referencesBySOPInstanceUID,
  replaceGroupParts,
  toPlain,
  topLevelItems,
  withStoredReferences,
} from '../structuredReport/storedFinding';
import type { GroupReplacements } from '../structuredReport/storedFinding';
import type { ContentItem, EvidenceEntry, SourceReport } from '../structuredReport/types';
import getFilteredCornerstoneToolState from './getFilteredCornerstoneToolState';
import type { MeasurementOverride, WrittenFinding } from './getFilteredCornerstoneToolState';

const { MeasurementReport } = adaptersSR.Cornerstone3D;

const COMPREHENSIVE_3D_SR = '1.2.840.10008.5.1.4.1.1.88.34';

/** The SR storage classes, each allowing all the content of those before it. */
const SR_CLASSES = [
  '1.2.840.10008.5.1.4.1.1.88.11', // Basic Text SR
  '1.2.840.10008.5.1.4.1.1.88.22', // Enhanced SR
  '1.2.840.10008.5.1.4.1.1.88.33', // Comprehensive SR
  COMPREHENSIVE_3D_SR,
];

/**
 * The SR storage class of the report: that of the adapters, else of a report
 * whose content it holds as stored, whichever allows more, so the stored
 * content stays valid; a Comprehensive 3D SR for any 3D coordinates.
 */
function reportClassOf(written: string, reports: SourceReport[], content: ContentItem[]): string {
  if (hasSpatialCoordinates3D(content)) {
    return COMPREHENSIVE_3D_SR;
  }
  let sopClass = written;
  for (const { SOPClassUID } of reports) {
    if (SR_CLASSES.indexOf(SOPClassUID) > SR_CLASSES.indexOf(sopClass)) {
      sopClass = SOPClassUID;
    }
  }
  return sopClass;
}

export interface GenerateReportOptions {
  SeriesDescription?: string;
  SeriesInstanceUID?: string;
  SeriesNumber?: number;
  InstanceNumber?: number;
  SeriesDate?: string;
  SeriesTime?: string;
  Manufacturer?: string;
  ManufacturerModelName?: string;
  SoftwareVersions?: string | string[];
  predecessorImageId?: string;
  /** The person who writes the report, its observer (Person Observer Name). */
  PersonName?: string;
  [key: string]: unknown;
}

/** A copy of a content item that dcmjs writes: plain values, typed arrays as lists. */
function toWritable<T = ContentItem>(value: unknown): T {
  return toPlain<T>(value);
}

const trackingUIDOf = (group: ContentItem) =>
  toList<string>(
    toList(group?.ContentSequence).find(item => categoryOf(item) === 'trackingUID')?.UID
  )[0];

/**
 * The tool state that gives the adapters only the patient and the study to
 * derive the report from, for a report whose every finding is written as
 * stored: an image that a finding is on, else the report it came from.
 */
function derivationToolState(findings: WrittenFinding[], options: GenerateReportOptions) {
  const imageId =
    findings.map(finding => finding.annotation.metadata?.referencedImageId).find(Boolean) ??
    findings
      .map(finding => finding.annotation.predecessorImageId as string | undefined)
      .find(Boolean) ??
    options.predecessorImageId;
  if (!imageId) {
    throw new Error(
      'The report has no image and no stored report to take its patient and study from.'
    );
  }
  return { [imageId]: {} };
}

/**
 * The tool state, made to give the report the study of the first report the
 * findings came from: the adapters take the patient and the study from its
 * first image, and a copy of a report is a revision of it, in its study, also
 * when a new finding on another study comes first. The report itself, which
 * the image id of its findings names, then comes first.
 */
function inStudyOfReport(
  toolState: Record<string, unknown>,
  findings: WrittenFinding[],
  reports: SourceReport[],
  sourceInstance?: ContentItem
): Record<string, unknown> {
  const [source] = reports;
  const reportImageId =
    sourceInstance?.imageId ??
    (findings.find(finding => finding.stored?.report.SOPInstanceUID === source?.SOPInstanceUID)
      ?.annotation.predecessorImageId as string | undefined);
  const [first] = Object.keys(toolState);
  if (!source?.StudyInstanceUID || !reportImageId || reportImageId in toolState) {
    return toolState;
  }
  if (metaData.get('instance', first)?.StudyInstanceUID === source.StudyInstanceUID) {
    return toolState;
  }
  if (metaData.get('instance', reportImageId)?.SOPInstanceUID !== source.SOPInstanceUID) {
    throw new Error(
      'Reload the original report before saving a revision with images from another study.'
    );
  }
  return { [reportImageId]: {}, ...toolState };
}

/**
 * The measurement group that the SR adapter of a finding's tool writes for
 * it, on its own: each finding gets its own group, whatever the order in
 * which the adapters write theirs. The image reference is the one the
 * adapters make for the image; a moved 3D finding of a report whose volume is
 * not loaded has none, and its 3D coordinates need none.
 */
function adapterGroupOf(finding: WrittenFinding): ContentItem {
  const { annotation, toolData } = finding;
  const toolType = exportToolTypeOf(annotation.metadata?.toolName);
  const imageId = annotation.metadata?.referencedImageId ?? NO_IMAGE_ID;
  const toolState = { [toolType]: { data: [toolData] } };
  const reference = finding.withoutVolume
    ? undefined
    : MeasurementReport.generateReferencedSOPSequence({
        toolData: toolState,
        toolTypes: [toolType],
        metadataProvider: metaData,
        imageId,
        sopInstanceUIDsToSeriesInstanceUIDMap: {},
        derivationSourceDatasets: [],
      });
  const group = MeasurementReport.getMeasurementGroup(
    toolType,
    toolState,
    reference,
    imageId === NO_IMAGE_ID
  );
  const [written] = toList(group?.contentItem());
  if (!written) {
    throw new Error(`The SR adapter of ${toolType} wrote no measurement group.`);
  }
  const plain = toWritable<ContentItem>(written);
  if (!reference) {
    // The adapters give a 3D text position an image reference, which a
    // finding without one cannot have: SCOORD3D needs none.
    for (const item of toList(plain.ContentSequence)) {
      if (item.ValueType === 'SCOORD3D' && item.ContentSequence) {
        item.ContentSequence = toList(item.ContentSequence).filter(
          child => child?.ValueType !== 'IMAGE' || child.ReferencedSOPSequence
        );
        if (!item.ContentSequence.length) {
          delete item.ContentSequence;
        }
      }
    }
  }
  return plain;
}

/**
 * A finding of a report whose geometry changed: the group the adapter wrote
 * for the parts that changed, in the stored group, whose other items stay.
 * The Tracking Unique Identifier stays, so the finding is still tracked; an
 * image reference to the same image keeps its stored SOP class and frames.
 *
 * @throws when the report measured a value on the old geometry that the
 *   adapter does not measure again: keeping it would give the new geometry a
 *   value it does not have, and leaving it out would lose it unannounced.
 */
function mergeAdapterGroup(finding: WrittenFinding, adapterGroup: ContentItem): ContentItem {
  const { stored, changed, edits } = finding;
  const original = topLevelItems(stored.measurementGroups);
  const written = toList(adapterGroup?.ContentSequence);
  const ofCategory = (category: string) => written.filter(item => categoryOf(item) === category);
  const samePlace = !changed.has('placement');
  const replacements: GroupReplacements = {};
  let categorize: ReturnType<typeof movedGeometryParts>['categorize'];
  if (changed.has('geometry') || !samePlace) {
    const items = ofCategory('measurement');
    const parts = movedGeometryParts(stored.measurementGroups, items);
    if (parts.stale.length) {
      const values = parts.stale
        .map(item => codeOf(item.ConceptNameCodeSequence)?.CodeMeaning ?? item.ValueType)
        .join(', ');
      throw new Error(
        `${finding.name}: its geometry changed, and the report measured ${values} on it, which the viewer does not measure again`
      );
    }
    categorize = parts.categorize;
    replacements.measurement = samePlace ? withStoredReferences(items, original) : items;
  }
  if (changed.has('textPosition') || !samePlace) {
    const items = ofCategory('textPosition');
    replacements.textPosition = samePlace ? withStoredReferences(items, original) : items;
  }
  if (changed.has('trackingIdentifier')) {
    replacements.trackingIdentifier = ofCategory('trackingIdentifier');
  }
  if (changed.has('label')) {
    replacements.label = labelItems(edits.label);
  }
  if (changed.has('finding')) {
    replacements.finding = findingItems(edits.finding, original);
  }
  if (changed.has('findingSites')) {
    replacements.findingSites = findingSiteItems(edits.findingSites, original);
  }
  return replaceGroupParts(stored.measurementGroups, replacements, categorize)[0];
}

/** The distinct reports that the written findings came from. */
function sourceReportsOf(findings: WrittenFinding[], sourceInstance?: ContentItem): SourceReport[] {
  const reports = new Map<string, SourceReport>();
  if (sourceInstance?.SOPInstanceUID) {
    const { report } = indexReport(sourceInstance);
    reports.set(report.SOPInstanceUID, report);
  }
  for (const { stored } of findings) {
    const report = stored?.report;
    if (report?.SOPInstanceUID && !reports.has(report.SOPInstanceUID)) {
      reports.set(report.SOPInstanceUID, report);
    }
  }
  return [...reports.values()];
}

/**
 * Refuses annotations that are copies of one finding of a report: a report
 * writes each finding once, and which copy is the finding is not known. A
 * finding is its Tracking Unique Identifier, else the groups it stored.
 */
function refuseCopiesOfOneFinding(findings: WrittenFinding[]) {
  const holders = new Map<string, { label: string; findings: WrittenFinding[] }>();
  for (const finding of findings) {
    if (!finding.stored) {
      continue;
    }
    const { measurementGroups, report } = finding.stored;
    const uids = [...new Set(measurementGroups.map(trackingUIDOf).filter(Boolean))];
    const keys = uids.length
      ? uids.map(uid => ({ key: `uid|${uid}`, label: `tracking UID ${uid}` }))
      : [{ key: `groups|${meaningKey(measurementGroups)}`, label: 'no tracking UID' }];
    for (const { key, label } of keys) {
      const reportKey = `${report.SOPInstanceUID}|${key}`;
      const holder = holders.get(reportKey) ?? { label, findings: [] };
      holder.findings.push(finding);
      holders.set(reportKey, holder);
    }
  }
  const copies = [...holders.values()].filter(holder => holder.findings.length > 1);
  if (copies.length) {
    throw new Error(
      `These measurements are copies of one finding of a report, which a report holds once: ${copies
        .map(
          ({ label, findings: list }) =>
            `${list.map(finding => finding.name).join(' and ')} (${label})`
        )
        .join('; ')}.`
    );
  }
}

/** The context and the content of a report that the written findings came from. */
type SourceContext = {
  report: SourceReport;
  language: ContentItem[];
  observer: ContentItem[];
  procedureReported: ContentItem[];
  /** The rest of its context: the procedure, the subject, the time point, any other. */
  rest: ContentItem[];
  /** The context items of its Imaging Measurements container, for every observation in it. */
  measurementsModifiers: ContentItem[];
  /** Its Imaging Measurements container's content that is not a measurement group. */
  measurementsContent: ContentItem[];
};

function sourceContextOf(report: SourceReport): SourceContext {
  const context = contextByDimension(toList(report.context));
  const measurementsContent = toList(report.measurementsContent);
  return {
    report,
    language: context.language,
    observer: context.observer,
    procedureReported: context.procedureReported,
    rest: toList(report.context).filter(
      item =>
        !context.language.includes(item) &&
        !context.observer.includes(item) &&
        !context.procedureReported.includes(item)
    ),
    measurementsModifiers: measurementsContent.filter(isContextItem),
    measurementsContent: measurementsContent.filter(item => !isContextItem(item)),
  };
}

/** The study of the image (or of the volume) that a new finding is on, when it is known. */
function studyOf(finding: WrittenFinding): string | undefined {
  const { metadata } = finding.annotation;
  let imageId = metadata?.referencedImageId as string | undefined;
  if (!imageId && metadata?.volumeId) {
    try {
      imageId = cache.getVolume(metadata.volumeId)?.imageIds?.[0];
    } catch {
      imageId = undefined;
    }
  }
  return imageId ? metaData.get('instance', imageId)?.StudyInstanceUID : undefined;
}

const codeIdOfItem = (item: ContentItem) => meaningKey([{ ...item, ContentSequence: undefined }]);

/**
 * How the context of the reports that the findings came from is written.
 *
 * The root of the new report keeps its writer as its observer: the person
 * who saves it. The language and the procedures reported are those of the
 * reports, when they agree. The rest of their context (the subject, the
 * procedure, the time point) is that of the root when every report has the
 * same and every new finding is on the study of a report; else each report's
 * context goes with its own findings and content.
 *
 * The observers of a report observed only what the save keeps as they
 * stored it: each unchanged finding and the report's own content keep their
 * observers, which a finding that was edited, now the editor's, does not.
 * The modifiers of a report's Imaging Measurements container (an algorithm
 * identification) apply to its unchanged findings the same way.
 */
function contextPlanOf(
  writerRoot: ContentItem[],
  findings: WrittenFinding[],
  reports: SourceReport[]
) {
  const writer = contextByDimension(writerRoot.filter(isContextItem));
  const sources = reports.map(sourceContextOf);
  const bySOP = new Map(sources.map(source => [source.report.SOPInstanceUID, source]));

  const sameKey = (pick: (source: SourceContext) => ContentItem[]) =>
    sources.length > 0 &&
    sources.every(source => meaningKey(pick(source)) === meaningKey(pick(sources[0])));
  const sourceStudies = new Set(sources.map(source => source.report.StudyInstanceUID));
  const restAtRoot =
    sameKey(source => source.rest) &&
    findings.every(finding => finding.stored || sourceStudies.has(studyOf(finding)));

  const language =
    sameKey(source => source.language) && sources[0].language.length
      ? sources[0].language
      : writer.language;
  const procedures: ContentItem[] = [];
  const procedureKeys = new Set<string>();
  for (const item of sources.flatMap(source => source.procedureReported)) {
    const key = codeIdOfItem(item);
    if (!procedureKeys.has(key)) {
      procedureKeys.add(key);
      procedures.push(item);
    }
  }

  const languageKey = meaningKey(language);
  const writerObserverKey = meaningKey(writer.observer);
  /** The context that the content of a report keeps, edited or not. */
  const contextOf = (source: SourceContext, unchanged: boolean): ContentItem[] => [
    ...(unchanged && meaningKey(source.observer) !== writerObserverKey ? source.observer : []),
    ...(restAtRoot ? [] : source.rest),
    ...(source.language.length && meaningKey(source.language) !== languageKey
      ? source.language
      : []),
  ];
  const place = (item: ContentItem, context: ContentItem[]) =>
    item?.ValueType === 'CONTAINER' ? withContext(item, context, toWritable) : item;
  const contentSource = contentSourceOf(sources);

  return {
    /** The root of the new report: the writer's observer, the reports' language, procedures and context. */
    root: (rest: ContentItem[]) => [
      ...language,
      ...writer.observer,
      ...(restAtRoot ? sources[0].rest : []),
      ...writer.procedure,
      ...writer.subject,
      ...writer.timePoint,
      ...writer.other,
      ...(procedures.length ? procedures : writer.procedureReported),
      ...rest,
    ],
    /** A group of a written finding, with the context of its report that it does not inherit. */
    group: (finding: WrittenFinding, group: ContentItem) => {
      const source = finding.stored && bySOP.get(finding.stored.report.SOPInstanceUID);
      if (!source) {
        return group;
      }
      const unchanged = !!finding.groups && finding.changed.size === 0;
      return place(group, [
        ...contextOf(source, unchanged),
        ...(unchanged ? source.measurementsModifiers : []),
      ]);
    },
    /** The root content of the reports, as stored, with the context of its report. */
    content: (): ContentItem[] =>
      (contentSource?.report.content ?? []).map(item =>
        place(toWritable(item), contextOf(contentSource, true))
      ),
    /** The Imaging Measurements content of the reports that is not a group, with its context. */
    measurementsContent: (): ContentItem[] =>
      (contentSource?.measurementsContent ?? []).map(item =>
        place(toWritable(item), [
          ...contextOf(contentSource, true),
          ...contentSource.measurementsModifiers,
        ])
      ),
  };
}

/**
 * The report whose report-level content the new report holds: the one
 * report of the findings that has any. Reports that say the same hold it once.
 *
 * @throws for several reports that each hold their own: a report holds one
 *   set of report-level evaluations, and which applies to the findings of the
 *   other reports is not known. And for content that refers to other content
 *   by its position in the tree, which a new tree does not keep.
 */
function contentSourceOf(sources: SourceContext[]): SourceContext | undefined {
  const holders = sources.filter(
    source => source.report.content.length || source.measurementsContent.length
  );
  const keys = new Set(
    holders.map(source => meaningKey([...source.report.content, ...source.measurementsContent]))
  );
  if (keys.size > 1) {
    throw new Error(
      `The findings come from reports that each hold their own report-level content (${holders
        .map(source => source.report.SOPInstanceUID)
        .join(
          ', '
        )}), which one report cannot hold together. Save the findings of each report on their own.`
    );
  }
  const [holder] = holders;
  if (
    holder &&
    hasContentItemReferences([...holder.report.content, ...holder.measurementsContent])
  ) {
    throw new Error(
      `The report ${holder.report.SOPInstanceUID} refers to its content by position (a by-reference relationship) in content the viewer does not read, which a new report cannot keep.`
    );
  }
  return holder;
}

/**
 * The evidence of instances that the written content references and that
 * neither the adapters nor a stored report list: from the metadata of the
 * images of the written annotations, then from the studies the viewer loaded.
 */
function evidenceFromMetadata(
  findings: WrittenFinding[],
  unlisted: string[]
): Map<string, EvidenceEntry> {
  const entries = new Map<string, EvidenceEntry>();
  const add = (instance: Record<string, any> | undefined) => {
    if (
      !instance?.SOPInstanceUID ||
      !instance.SOPClassUID ||
      !instance.StudyInstanceUID ||
      !instance.SeriesInstanceUID ||
      entries.has(instance.SOPInstanceUID)
    ) {
      return;
    }
    entries.set(instance.SOPInstanceUID, {
      sequence: 'CurrentRequestedProcedureEvidenceSequence',
      StudyInstanceUID: instance.StudyInstanceUID,
      series: { SeriesInstanceUID: instance.SeriesInstanceUID },
      sop: {
        ReferencedSOPClassUID: instance.SOPClassUID,
        ReferencedSOPInstanceUID: instance.SOPInstanceUID,
      },
    });
  };
  for (const { annotation } of findings) {
    const imageId = annotation.metadata?.referencedImageId;
    add(imageId ? metaData.get('instance', imageId) : undefined);
  }
  const wanted = new Set(unlisted.filter(uid => !entries.has(uid)));
  if (!wanted.size) {
    return entries;
  }
  for (const StudyInstanceUID of DicomMetadataStore.getStudyInstanceUIDs() ?? []) {
    for (const series of DicomMetadataStore.getStudy(StudyInstanceUID)?.series ?? []) {
      for (const instance of series?.instances ?? []) {
        if (wanted.has(instance?.SOPInstanceUID)) {
          add({ StudyInstanceUID, SeriesInstanceUID: series.SeriesInstanceUID, ...instance });
        }
      }
    }
  }
  return entries;
}

/** Evidence entries as the Hierarchical SOP Instance Reference Macro: by study, then series. */
function hierarchicalReferences(entries: EvidenceEntry[]): ContentItem[] {
  const studies: ContentItem[] = [];
  for (const entry of entries) {
    let study = studies.find(item => item.StudyInstanceUID === entry.StudyInstanceUID);
    if (!study) {
      study = { StudyInstanceUID: entry.StudyInstanceUID, ReferencedSeriesSequence: [] };
      studies.push(study);
    }
    const SeriesInstanceUID = toList<string>(entry.series.SeriesInstanceUID)[0];
    let series = study.ReferencedSeriesSequence.find(
      item => item.SeriesInstanceUID === SeriesInstanceUID
    );
    if (!series) {
      series = { ...toPlain<ContentItem>(entry.series), ReferencedSOPSequence: [] };
      study.ReferencedSeriesSequence.push(series);
    }
    series.ReferencedSOPSequence.push(toPlain(entry.sop));
  }
  return studies;
}

/**
 * The stored datasets of the reports that the findings came from, as the
 * metadata of the image id that a finding names as its predecessor gives
 * them, when it is that report. A report stays in the metadata while the
 * viewer shows it; its findings do not each keep all of it.
 */
function storedDatasetsOf(findings: WrittenFinding[]): Map<string, ContentItem> {
  const datasets = new Map<string, ContentItem>();
  for (const { annotation, stored } of findings) {
    const uid = stored?.report?.SOPInstanceUID;
    const imageId = annotation.predecessorImageId as string | undefined;
    if (!uid || !imageId || datasets.has(uid)) {
      continue;
    }
    const instance = metaData.get('instance', imageId);
    if (instance?.SOPInstanceUID === uid) {
      datasets.set(uid, instance);
    }
  }
  return datasets;
}

const isImageLibraryGroup = (item: ContentItem) =>
  codeOf(item?.ConceptNameCodeSequence)?.CodeValue === CodeNameCodeSequenceValues.ImageLibraryGroup;

/**
 * The items of the image libraries of the reports, as they stored them: what
 * they say of each image, and of each group of images (TID 1600). An image
 * stays listed while the content references it, or when no finding of its
 * report referenced it (an image the report lists for itself, such as a
 * source image of a segmentation); the image of a deleted finding does not.
 * An image that an earlier report lists is listed once.
 */
function storedImageLibraries(
  reports: SourceReport[],
  datasets: Map<string, ContentItem>,
  referenced: Set<string>
) {
  const items: ContentItem[] = [];
  const listed = new Set<string>();
  const uidOf = (image: ContentItem) => referencedSOPInstanceUIDs([image])[0];
  const isImage = (item: ContentItem) => item?.ValueType === 'IMAGE';
  for (const report of reports) {
    const stored = datasets.get(report.SOPInstanceUID);
    if (!stored) {
      console.warn(
        `Structured report: the report ${report.SOPInstanceUID} is not loaded; its image library lists only the images of its findings.`
      );
      continue;
    }
    const root = toList(stored.ContentSequence);
    const ofFindings = new Set(
      referencedSOPInstanceUIDs(toList(imagingMeasurementsOf(root)?.ContentSequence))
    );
    const keeps = (image: ContentItem) => {
      const uid = uidOf(image);
      return !listed.has(uid) && (referenced.has(uid) || !ofFindings.has(uid));
    };
    for (const item of toList(imageLibraryOf(root)?.ContentSequence)) {
      const copy = toPlain<ContentItem>(item);
      const children = isImageLibraryGroup(copy) ? toList(copy.ContentSequence) : [copy];
      const kept = children.filter(child => !isImage(child) || keeps(child));
      if (!kept.some(isImage)) {
        continue;
      }
      kept.filter(isImage).forEach(image => listed.add(uidOf(image)));
      items.push(isImageLibraryGroup(copy) ? { ...copy, ContentSequence: kept } : copy);
    }
  }
  return { items, listed };
}

/**
 * Lists every instance that the content references in the evidence of the
 * report, and keeps the image libraries of the reports the findings came
 * from, with every referenced image that they do not list: what the stored
 * reports listed, as they listed it, then what the adapters and the metadata
 * say, as current evidence for the report's own study and as other evidence
 * for another study.
 *
 * @throws when the study and series of a referenced instance are not known:
 *   the report would be invalid, and they are not made up.
 */
function writeEvidence(
  dataset: ContentItem,
  content: ContentItem[],
  findings: WrittenFinding[],
  reports: SourceReport[],
  sourceInstance?: ContentItem
) {
  const written = indexEvidence(dataset);
  const stored = new Map<string, EvidenceEntry>();
  const storedLibrary = new Map<string, ContentItem>();
  const store = (entries: EvidenceEntry[], library: ContentItem[]) => {
    entries.forEach(entry => {
      const uid = toList<string>(entry.sop?.ReferencedSOPInstanceUID)[0];
      if (uid && !stored.has(uid)) {
        stored.set(uid, entry);
      }
    });
    library.forEach(item => {
      const uid = toList<string>(
        toList(item.ReferencedSOPSequence)[0]?.ReferencedSOPInstanceUID
      )[0];
      if (uid && !storedLibrary.has(uid)) {
        storedLibrary.set(uid, item);
      }
    });
  };
  findings.forEach(
    ({ stored: finding }) => finding && store(finding.evidence, finding.imageLibrary)
  );
  reports.forEach(report => store(report.evidence, report.imageLibrary));
  const datasets = storedDatasetsOf(findings);
  if (sourceInstance?.SOPInstanceUID) {
    datasets.set(sourceInstance.SOPInstanceUID, sourceInstance);
  }
  datasets.forEach(stored => store([...indexEvidence(stored).values()], []));
  const libraries = storedImageLibraries(
    reports,
    datasets,
    new Set(referencedSOPInstanceUIDs(content))
  );

  const uids = referencedSOPInstanceUIDs([...content, ...libraries.items]);
  const fromMetadata = evidenceFromMetadata(
    findings,
    uids.filter(uid => !stored.has(uid) && !written.has(uid))
  );
  const entries: EvidenceEntry[] = [];
  const unknown: string[] = [];
  for (const uid of uids) {
    const storedEntry = stored.get(uid);
    const entry = written.get(uid) ?? fromMetadata.get(uid);
    if (storedEntry) {
      entries.push(storedEntry);
    } else if (entry) {
      entries.push({
        ...entry,
        sequence:
          entry.StudyInstanceUID === dataset.StudyInstanceUID
            ? 'CurrentRequestedProcedureEvidenceSequence'
            : 'PertinentOtherEvidenceSequence',
      });
    } else {
      unknown.push(uid);
    }
  }
  if (unknown.length) {
    throw new Error(
      `The report references instances whose study and series are not known, which its evidence must list: ${unknown.join(', ')}. Load the studies they are in, or remove the measurements on them.`
    );
  }
  for (const sequence of EVIDENCE_SEQUENCES) {
    const listed = entries.filter(entry => entry.sequence === sequence);
    if (listed.length) {
      dataset[sequence] = hierarchicalReferences(listed);
    } else {
      delete dataset[sequence];
    }
  }

  // The image library of the report: those of the reports, then a group, as
  // the adapters write one, of the referenced images that they do not list.
  const root = toList(dataset.ContentSequence);
  const library = imageLibraryOf(root);
  const group = toList(library?.ContentSequence).find(isImageLibraryGroup);
  if (!library || !group) {
    return;
  }
  const images = toList(group.ContentSequence).filter(
    image => !libraries.listed.has(referencedSOPInstanceUIDs([image])[0])
  );
  const listedImages = new Set([...libraries.listed, ...referencedSOPInstanceUIDs(images)]);
  for (const [uid, reference] of referencesBySOPInstanceUID(content, 'IMAGE')) {
    if (listedImages.has(uid)) {
      continue;
    }
    listedImages.add(uid);
    const storedImage = storedLibrary.get(uid);
    images.push(
      storedImage
        ? toPlain<ContentItem>(storedImage)
        : {
            RelationshipType: 'CONTAINS',
            ValueType: 'IMAGE',
            ReferencedSOPSequence: {
              ReferencedSOPClassUID: reference.ReferencedSOPClassUID,
              ReferencedSOPInstanceUID: uid,
            },
          }
    );
  }
  group.ContentSequence = images;
  library.ContentSequence = [...libraries.items, ...(images.length ? [group] : [])];
  if (!library.ContentSequence.length) {
    // An image library lists at least one image (TID 1600).
    dataset.ContentSequence = root.filter(item => item !== library);
  }
}

/**
 * Names each report that the written findings came from as a predecessor
 * of this one, whose content it includes, besides the one it revises.
 */
function writePredecessors(dataset: ContentItem, reports: SourceReport[]) {
  const entries: EvidenceEntry[] = [];
  const listed = new Set<string>();
  for (const study of toList(dataset.PredecessorDocumentsSequence)) {
    for (const series of toList(study?.ReferencedSeriesSequence)) {
      const { ReferencedSOPSequence: sops, ...seriesAttributes } = series ?? {};
      for (const sop of toList(sops)) {
        const uid = toList<string>(sop?.ReferencedSOPInstanceUID)[0];
        if (uid && !listed.has(uid)) {
          listed.add(uid);
          entries.push({
            sequence: 'CurrentRequestedProcedureEvidenceSequence',
            StudyInstanceUID: study.StudyInstanceUID,
            series: toPlain(seriesAttributes),
            sop: toPlain(sop),
          });
        }
      }
    }
  }
  let added = false;
  for (const report of reports) {
    if (!report.StudyInstanceUID || !report.SeriesInstanceUID || !report.SOPClassUID) {
      continue;
    }
    if (listed.has(report.SOPInstanceUID) || report.SOPInstanceUID === dataset.SOPInstanceUID) {
      continue;
    }
    listed.add(report.SOPInstanceUID);
    added = true;
    entries.push({
      sequence: 'CurrentRequestedProcedureEvidenceSequence',
      StudyInstanceUID: report.StudyInstanceUID,
      series: { SeriesInstanceUID: report.SeriesInstanceUID },
      sop: {
        ReferencedSOPClassUID: report.SOPClassUID,
        ReferencedSOPInstanceUID: report.SOPInstanceUID,
      },
    });
  }
  if (added) {
    dataset.PredecessorDocumentsSequence = hierarchicalReferences(entries);
  }
}

/**
 * Builds the naturalized SR dataset of the given annotations.
 *
 * A finding of a loaded report is written as the report stored it (its
 * measurement groups: coded values, Tracking Unique Identifier, precision,
 * image and frame references, the items no tool reads), as long as it is
 * unchanged; hidden findings and findings that show nowhere too. An edit of
 * its label, finding or finding sites changes only those items. An edit of
 * its geometry is written by the SR adapter of its tool, and the stored items
 * that the adapter does not write stay. New annotations are written by the
 * SR adapters, each finding in its own group.
 *
 * The report keeps the context of the reports the findings came from (see
 * `contextPlanOf`): their language, the procedures they report, the subject,
 * procedure and time point of their observations, and their observers for
 * what the save keeps unchanged; its own observer is its writer
 * (`options.PersonName`). Their report-level content is written after the
 * measurements, and the content of their Imaging Measurements container that
 * is no measurement group after the measurement groups. The evidence and the
 * image library list every instance the content references; the reports the
 * findings came from are named as predecessors.
 *
 * @param annotations The Cornerstone annotations to write, hidden ones included.
 * @param sourceInstance The catalog instance that a working copy revises. Its
 *   context and evidence are independent of which findings the editor retained.
 * @param options Naturalized DICOM JSON headers to merge into the displaySet.
 * The writer header (`Manufacturer`, `ManufacturerModelName`, `SoftwareVersions`)
 * defaults to OHIF and the adapters version; a value in `options` wins.
 * @param overrides What the UI says about measurements: label, finding, sites.
 * @throws when the report cannot be written without losing or making up
 *   content: an annotation that cannot be written, copies of one finding,
 *   report-level content of several reports, a value measured on a moved
 *   geometry that the viewer does not measure again, a referenced instance
 *   whose study is not known. Nothing is left out silently.
 */
export default function generateReport(
  annotations,
  options: GenerateReportOptions = {},
  overrides: MeasurementOverride[] = [],
  sourceInstance?: ContentItem
) {
  if (!annotations?.length) {
    throw new Error('There are no measurements to write to a structured report.');
  }
  const filtered = getFilteredCornerstoneToolState(annotations, overrides);
  const { toolState, findings } = filtered;
  refuseCopiesOfOneFinding(findings);

  // Each finding's groups: as stored, edited, or as its adapter writes it.
  const refused: string[] = [];
  const groupsOf = new Map<WrittenFinding, ContentItem[]>();
  for (const finding of findings) {
    if (finding.groups) {
      groupsOf.set(finding, finding.groups);
      continue;
    }
    try {
      const group = adapterGroupOf(finding);
      groupsOf.set(finding, [finding.stored ? mergeAdapterGroup(finding, group) : group]);
    } catch (error) {
      const message = (error as Error).message;
      refused.push(message.startsWith(finding.name) ? message : `${finding.name}: ${message}`);
    }
  }
  if (refused.length) {
    throw new Error(
      `These measurements cannot be written to a structured report: ${refused.join('; ')}.`
    );
  }

  const reports = sourceReportsOf(findings, sourceInstance);
  const report = MeasurementReport.generateReport(
    inStudyOfReport(
      Object.keys(toolState).length ? toolState : derivationToolState(findings, options),
      findings,
      reports,
      sourceInstance
    ),
    metaData,
    {
      ...options,
      ...utils.getOhifWriterHeader('@cornerstonejs/adapters', 'CS3D', adaptersVersion, options),
    }
  );
  const { dataset } = report;
  const writerRoot = toList(dataset.ContentSequence);
  const container = imagingMeasurementsOf(writerRoot);
  if (!container) {
    throw new Error('The report has no Imaging Measurements container for its findings.');
  }

  const plan = contextPlanOf(writerRoot, findings, reports);

  // The findings in the order of the annotations: the order of the report.
  container.ContentSequence = [
    ...findings.flatMap(finding =>
      groupsOf.get(finding).map(group => toWritable(plan.group(finding, group)))
    ),
    ...plan.measurementsContent(),
  ];
  const carried = plan.content();
  dataset.ContentSequence = plan.root([
    ...writerRoot.filter(item => !isContextItem(item)),
    ...carried,
  ]);

  const content = [...toList(container.ContentSequence), ...carried];
  writeEvidence(dataset, content, findings, reports, sourceInstance);
  writePredecessors(dataset, reports);
  dataset.SOPClassUID = reportClassOf(dataset.SOPClassUID, reports, content);

  // Set the default character set as UTF-8
  // https://dicom.innolitics.com/ciods/nm-image/sop-common/00080005
  if (typeof dataset.SpecificCharacterSet === 'undefined') {
    dataset.SpecificCharacterSet = 'ISO_IR 192';
  }

  return dataset;
}
