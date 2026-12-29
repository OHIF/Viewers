import { codeOf, toList } from './parseMeasurementReport';
import type { CodedConcept, ContentItem } from './types';

/**
 * The context of a report (PS3.16 TID 1500 rows 2 to 4): what its content is
 * written in, who observed it, what procedure and subject it is about, at
 * which time point, and which procedures it reports. A dimension restated on
 * a content item replaces the inherited one whole for that item and its
 * descendants (TID 1001, TID 1002).
 */
export type ContextDimension =
  | 'language'
  | 'observer'
  | 'procedure'
  | 'subject'
  | 'timePoint'
  | 'procedureReported'
  | 'other';

const conceptsOf = (dimension: ContextDimension, concepts: string[]) =>
  concepts.map(concept => [concept, dimension] as const);

/** The dimension of each concept that the context templates name. */
const DIMENSION_BY_CONCEPT = new Map<string, ContextDimension>([
  ['DCM:121049', 'language'], // TID 1204
  ['DCM:121058', 'procedureReported'], // TID 1500 row 4
  ...conceptsOf('observer', [
    'DCM:121005', // TID 1002 Observer Type
    // TID 1003 Person Observer Identifying Attributes
    'DCM:121008',
    'DCM:128774',
    'DCM:121009',
    'DCM:121010',
    'DCM:121011',
    'DCM:128775',
    // TID 1004 Device Observer Identifying Attributes
    'DCM:121012',
    'DCM:121013',
    'DCM:121014',
    'DCM:121015',
    'DCM:121016',
    'DCM:121017',
    'DCM:113876',
    'DCM:110119',
    'DCM:121061',
    'DCM:121000',
    'LN:74711-3',
    'DCM:120999',
    // TID 1015 Person Observer Description
    'DCM:128003',
    'NCIt:C54627',
  ]),
  // TID 1005 Procedure Study Context
  ...conceptsOf('procedure', [
    'DCM:121018',
    'DCM:121019',
    'DCM:121020',
    'DCM:121021',
    'DCM:121022',
    'DCM:121023',
  ]),
  ...conceptsOf('subject', [
    'DCM:121024', // TID 1006 Subject Class
    // TID 1007 patient
    'DCM:121028',
    'DCM:121029',
    'DCM:121030',
    'DCM:121031',
    'DCM:121032',
    'DCM:131233',
    'DCM:131234',
    'DCM:131235',
    'DCM:121033',
    'DCM:121034',
    'DCM:121035',
    'SCT:415229000',
    // TID 1008 fetus
    'DCM:121036',
    'LN:11951-1',
    'LN:11878-6',
    'LN:55281-0',
    // TID 1009 specimen
    'DCM:121039',
    'DCM:121041',
    'DCM:111724',
    'SCT:371439000',
    'DCM:111700',
    // TID 1010 device
    'DCM:121193',
    'DCM:121198',
    'DCM:121194',
    'DCM:121195',
    'DCM:121196',
    'DCM:121197',
  ]),
  // TID 1502 Time Point Context
  ...conceptsOf('timePoint', [
    'DCM:126070',
    'DCM:126071',
    'UMLS:C2348792',
    'DCM:126072',
    'DCM:126073',
    'DCM:128740',
  ]),
]);

/** Scheme and value of a code: the same concept whatever its meaning says. */
function codeIdOf(code: (CodedConcept & Record<string, unknown>) | undefined): string {
  if (!code) {
    return '';
  }
  const value = code.CodeValue ?? code.LongCodeValue ?? code.URNCodeValue ?? '';
  return `${code.CodingSchemeDesignator ?? ''}:${value}`;
}

const conceptIdOf = (item: ContentItem) => codeIdOf(codeOf(item?.ConceptNameCodeSequence));

/**
 * The dimension of each context item. An item that the templates do not name
 * belongs to the observer that it follows, as the attributes of an observer
 * follow its first item (TID 1002); else it is `other`.
 */
export function contextDimensions(items: ContentItem[]): ContextDimension[] {
  let previous: ContextDimension | undefined;
  return items.map(item => {
    const named = DIMENSION_BY_CONCEPT.get(conceptIdOf(item));
    const dimension =
      named ??
      (previous === 'observer' && item?.RelationshipType === 'HAS OBS CONTEXT'
        ? 'observer'
        : 'other');
    previous = dimension;
    return dimension;
  });
}

/** The context items of a list, by dimension, in order. */
export function contextByDimension(items: ContentItem[]): Record<ContextDimension, ContentItem[]> {
  const byDimension: Record<ContextDimension, ContentItem[]> = {
    language: [],
    observer: [],
    procedure: [],
    subject: [],
    timePoint: [],
    procedureReported: [],
    other: [],
  };
  const dimensions = contextDimensions(items);
  items.forEach((item, index) => byDimension[dimensions[index]].push(item));
  return byDimension;
}

/** True for an item that is context, not content: it modifies or gives context to its parent. */
export function isContextItem(item: ContentItem): boolean {
  return (
    item?.RelationshipType === 'HAS CONCEPT MOD' ||
    item?.RelationshipType === 'HAS OBS CONTEXT' ||
    item?.RelationshipType === 'HAS ACQ CONTEXT'
  );
}

/** The text of a person name, as dcmjs gives it from a file or as a writer sets it. */
function personNameText(value: unknown): string {
  const first = toList<unknown>(value)[0];
  if (first && typeof first === 'object') {
    return String((first as { Alphabetic?: string }).Alphabetic ?? '');
  }
  return first === undefined || first === null ? '' : String(first);
}

const firstText = (value: unknown) => {
  const first = toList<unknown>(value)[0];
  return first === undefined || first === null ? '' : String(first);
};

/** What a content item says, without how a reader or a writer holds it. */
function meaningOf(item: ContentItem): unknown {
  let value: unknown;
  switch (item?.ValueType) {
    case 'CODE':
      value = codeIdOf(codeOf(item.ConceptCodeSequence));
      break;
    case 'PNAME':
      value = personNameText(item.PersonName);
      break;
    case 'NUM': {
      const measured = toList(item.MeasuredValueSequence)[0];
      value = [
        toList(measured?.NumericValue).map(Number),
        codeIdOf(codeOf(measured?.MeasurementUnitsCodeSequence)),
      ];
      break;
    }
    case 'UIDREF':
      value = firstText(item.UID);
      break;
    case 'DATETIME':
      value = firstText(item.DateTime);
      break;
    case 'DATE':
      value = firstText(item.Date);
      break;
    case 'TIME':
      value = firstText(item.Time);
      break;
    case 'SCOORD':
    case 'SCOORD3D':
      value = [
        firstText(item.GraphicType),
        toList(item.GraphicData).map(number => Math.round(Number(number) * 1e4) / 1e4),
        firstText(item.ReferencedFrameOfReferenceUID),
      ];
      break;
    case 'IMAGE':
    case 'COMPOSITE':
    case 'WAVEFORM':
      value = toList(item.ReferencedSOPSequence).map(reference => [
        firstText(reference?.ReferencedSOPInstanceUID),
        toList(reference?.ReferencedFrameNumber).map(Number),
        toList(reference?.ReferencedSegmentNumber).map(Number),
      ]);
      break;
    case 'CONTAINER':
      value = firstText(item.ContinuityOfContent);
      break;
    default:
      value = firstText(item?.TextValue);
  }
  return [
    item?.RelationshipType ?? '',
    item?.ValueType ?? '',
    conceptIdOf(item),
    value,
    toList(item?.ContentSequence).map(meaningOf),
  ];
}

/**
 * Text that is the same for two lists of content items that say the same,
 * whether a writer made them or a reader read them from a file.
 */
export function meaningKey(items: ContentItem[]): string {
  return JSON.stringify(items.map(meaningOf));
}

/**
 * A copy of a container with context items that it does not restate itself:
 * a dimension that the container holds is its own and stays (a restated
 * dimension replaces the inherited one whole), and an item of no dimension is
 * added unless the container holds the same concept. The items go after the
 * container's leading context items (a measurement group's tracking
 * identifiers).
 *
 * @param copy Copies a content item for the result.
 */
export function withContext(
  container: ContentItem,
  items: ContentItem[],
  copy: (item: ContentItem) => ContentItem
): ContentItem {
  const own = toList(container?.ContentSequence);
  const ownDimensions = new Set(contextDimensions(own.filter(isContextItem)));
  ownDimensions.delete('other');
  const ownConcepts = new Set(own.map(conceptIdOf));
  const dimensions = contextDimensions(items);
  const added = items.filter((item, index) =>
    dimensions[index] === 'other'
      ? !ownConcepts.has(conceptIdOf(item))
      : !ownDimensions.has(dimensions[index])
  );
  if (!added.length) {
    return container;
  }
  let at = 0;
  while (at < own.length && isContextItem(own[at])) {
    at++;
  }
  return {
    ...container,
    ContentSequence: [...own.slice(0, at), ...added.map(copy), ...own.slice(at)],
  };
}
