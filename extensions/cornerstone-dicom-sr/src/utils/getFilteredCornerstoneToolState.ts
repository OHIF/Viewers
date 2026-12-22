import { NO_IMAGE_ID } from '@cornerstonejs/adapters';
import { cache } from '@cornerstonejs/core';

import toolNames from '../tools/toolNames';
import {
  adapterOf,
  changedParts,
  exportToolTypeOf,
  findingItems,
  findingSiteItems,
  fingerprintOf,
  hasContentItemReferences,
  labelItems,
  replaceGroupParts,
  storedFindingOf,
  topLevelItems,
  writableCode,
} from '../structuredReport/storedFinding';
import type { FindingEdits, GroupReplacements } from '../structuredReport/storedFinding';
import type { ContentItem, FindingFingerprint, StoredFinding } from '../structuredReport/types';

/** What the UI says about a measurement, which overrides the stored label and codes. */
export type MeasurementOverride = {
  uid: string;
  label?: string;
  finding?: unknown;
  findingSites?: unknown[];
};

type Annotation = {
  annotationUID: string;
  metadata?: Record<string, any>;
  data?: Record<string, any>;
  [key: string]: unknown;
};

/** The parts of a finding whose change only an SR adapter can write. */
const GEOMETRY_PARTS: (keyof FindingFingerprint)[] = [
  'placement',
  'geometry',
  'textPosition',
  'trackingIdentifier',
];

/** How a save writes one annotation. */
export type WrittenFinding = {
  annotation: Annotation;
  /** How an error names the annotation: its label first, so a user can tell which it is. */
  name: string;
  /** The finding as its report stored it, for an annotation of a loaded report. */
  stored?: StoredFinding;
  /** The parts of a stored finding that changed since its report loaded. */
  changed: Set<keyof FindingFingerprint>;
  /** The label, the finding and the finding sites to write. */
  edits: FindingEdits;
  /**
   * The measurement groups to write, for a finding whose geometry did not
   * change: as stored, or with its label and codes edited.
   */
  groups?: ContentItem[];
  /** What the SR adapter of the tool writes, for a new finding or a moved one. */
  toolData?: Record<string, unknown>;
  /**
   * A moved 3D finding of a report whose volume is not loaded: the SR adapters
   * take the evidence of a 3D measurement from its volume, so it is not in the
   * tool state; its 3D coordinates reference no image, and its evidence is
   * the stored one.
   */
  withoutVolume?: boolean;
};

export type FilteredToolState = {
  /** The annotations that the SR adapters write, by referenced image id and tool type. */
  toolState: Record<string, Record<string, { data: Record<string, unknown>[] }>>;
  /** Every annotation, in the order given, and how it is written. */
  findings: WrittenFinding[];
};

/** The label and codes to write: those of the UI, else the stored ones. */
function editsOf(annotation: Annotation, override?: MeasurementOverride): FindingEdits {
  const data = annotation.data ?? {};
  return {
    label: override?.label ?? data.label,
    finding: (override?.finding ?? data.finding) as FindingEdits['finding'],
    findingSites: (override?.findingSites ?? data.findingSites) as FindingEdits['findingSites'],
  };
}

/** The stored groups of a finding with its edited label and codes. */
function editStoredGroups(
  stored: StoredFinding,
  changed: Set<keyof FindingFingerprint>,
  edits: FindingEdits
): ContentItem[] {
  const original = topLevelItems(stored.measurementGroups);
  const replacements: GroupReplacements = {};
  if (changed.has('label')) {
    replacements.label = labelItems(edits.label);
  }
  if (changed.has('finding')) {
    replacements.finding = findingItems(edits.finding, original);
  }
  if (changed.has('findingSites')) {
    replacements.findingSites = findingSiteItems(edits.findingSites, original);
  }
  return replaceGroupParts(stored.measurementGroups, replacements);
}

/** True when the volume that the SR adapters take a 3D annotation's evidence from is cached. */
function hasCachedVolume(annotation: Annotation): boolean {
  const volumeId = annotation.metadata?.volumeId;
  try {
    return !!volumeId && !!cache.getVolume(volumeId);
  } catch {
    return false;
  }
}

/**
 * Decides how a save writes each annotation, and sorts those that the SR
 * adapters write. A finding of a loaded report (`data.storedFinding`) is
 * written as stored while it is unchanged, hidden or not. An edit of its
 * label, finding or finding sites changes only those items; an edit of its
 * geometry goes through the adapter of its tool, and the stored items that
 * the adapter does not write stay. A new annotation goes through its adapter.
 * Labels are written as a Comment (DCM 121106), the CS3D adapters' encoding.
 *
 * @throws when an annotation cannot be written: a tool without an SR adapter,
 *   a display of a report finding without its content or with changed
 *   geometry, a new 3D measurement without its volume (a moved 3D finding of
 *   a report keeps its stored evidence instead). A report never leaves a
 *   measurement out silently.
 */
function getFilteredCornerstoneToolState(
  annotations: Annotation[],
  overrides: MeasurementOverride[] = []
): FilteredToolState {
  const toolState: FilteredToolState['toolState'] = {};
  const findings: WrittenFinding[] = [];
  const overrideByUID = new Map(overrides.map(override => [override.uid, override]));
  const unsupported: string[] = [];

  for (const annotation of annotations) {
    const toolName = annotation.metadata?.toolName;
    const edits = editsOf(annotation, overrideByUID.get(annotation.annotationUID));
    // The label first, so a user can tell which measurement it is.
    const name = edits.label
      ? `"${edits.label}" ${annotation.annotationUID} (${toolName})`
      : `${annotation.annotationUID} (${toolName})`;
    const stored = storedFindingOf(annotation);
    const adapter = toolName === toolNames.DICOMSRDisplay ? undefined : adapterOf(toolName);

    if (!stored && !adapter) {
      unsupported.push(
        toolName === toolNames.DICOMSRDisplay
          ? `${name}: a display of a report finding without the content the report stored`
          : `${name}: no SR adapter writes this tool`
      );
      continue;
    }

    let changed = new Set<keyof FindingFingerprint>();
    if (stored) {
      if (hasContentItemReferences(stored.measurementGroups)) {
        unsupported.push(
          `${name}: the report refers to its content by position (a by-reference relationship), which a new report cannot keep`
        );
        continue;
      }
      changed = changedParts(stored.fingerprint, fingerprintOf(annotation, edits));
      if (!GEOMETRY_PARTS.some(part => changed.has(part))) {
        try {
          const groups = editStoredGroups(stored, changed, edits);
          findings.push({ annotation, name, stored, changed, edits, groups });
        } catch (error) {
          unsupported.push(`${name}: ${(error as Error).message}`);
        }
        continue;
      }
      if (!adapter) {
        unsupported.push(
          `${name}: its geometry changed, and no SR adapter writes this finding of the report`
        );
        continue;
      }
      if (stored.measurementGroups.length !== 1) {
        unsupported.push(
          `${name}: its geometry changed, and the report stored it in ${stored.measurementGroups.length} measurement groups`
        );
        continue;
      }
    }

    const imageId = annotation.metadata?.referencedImageId ?? NO_IMAGE_ID;
    const withoutVolume = imageId === NO_IMAGE_ID && !hasCachedVolume(annotation);
    if (withoutVolume && !stored) {
      unsupported.push(
        `${name}: a 3D measurement whose volume is not loaded, which the SR adapters take its evidence from`
      );
      continue;
    }
    let codes: Pick<FindingEdits, 'finding' | 'findingSites'>;
    try {
      codes = {
        finding: edits.finding ? writableCode(edits.finding) : undefined,
        findingSites: (Array.isArray(edits.findingSites) ? edits.findingSites : [])
          .filter(Boolean)
          .map(writableCode),
      };
    } catch (error) {
      unsupported.push(`${name}: ${(error as Error).message}`);
      continue;
    }
    const toolType = exportToolTypeOf(toolName);
    const toolData = {
      ...annotation,
      // The adapters write the label of the data, as a Comment.
      data: { ...annotation.data, label: edits.label },
      ...codes,
    };
    if (withoutVolume) {
      findings.push({ annotation, name, stored, changed, edits, toolData, withoutVolume });
      continue;
    }
    const forImage = (toolState[imageId] ??= {});
    const forTool = (forImage[toolType] ??= { data: [] });
    forTool.data.push(toolData);
    findings.push({ annotation, name, stored, changed, edits, toolData });
  }

  if (unsupported.length) {
    throw new Error(
      `These measurements cannot be written to a structured report: ${unsupported.join('; ')}.`
    );
  }
  return { toolState, findings };
}

export default getFilteredCornerstoneToolState;
