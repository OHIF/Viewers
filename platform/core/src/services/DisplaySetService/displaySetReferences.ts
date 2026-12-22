import type { DisplaySet } from '../../types';

export const IMAGE_HANDLER_NAME = 'image';

/**
 * Resolving a DICOM reference does not change which source owns either
 * object. A configured merge explicitly joins series of one study. Two
 * unrelated archives may contain the same UIDs and must stay separate.
 */
export function canReferenceDisplaySet(
  derived: DisplaySet,
  candidate: DisplaySet,
  dataSourceOf: (row: DisplaySet) => string | undefined = row => row.dataSourceName
): boolean {
  const owner = dataSourceOf(derived);
  const source = dataSourceOf(candidate);
  if (!owner || !source || owner === source) {
    return true;
  }
  return (
    !!derived.mergedDataSourceName &&
    derived.mergedDataSourceName === candidate.mergedDataSourceName &&
    !!derived.StudyInstanceUID &&
    derived.StudyInstanceUID === candidate.StudyInstanceUID
  );
}

/**
 * Whether a display set is an image display set, which the service registers
 * in `displaySetRegistry` of `@cornerstonejs/metadata` with the frame image
 * ids and the volume id that it computes, so a viewport mounts it by its id.
 * It is also a source that a derived object can reference.
 *
 * Not one: a display set of another handler (video, ECG, whole slide, PDF,
 * ...), a derived or overlay display set (SEG, RTSTRUCT, SR, PMAP, a computed
 * volume), a display set with its own `load` and an unsupported one. The
 * service registers such a display set as it is only when it carries the
 * fields a viewport mounts it by (`imageId`, `imageIds`, `volumeId`,
 * `geometryId`), and never an overlay.
 */
export function isImageDisplaySet(displaySet: DisplaySet | undefined): boolean {
  if (!displaySet || displaySet.unsupported || displaySet.isDisplayable === false) {
    return false;
  }
  if (displaySet.isOverlayDisplaySet || displaySet.isDerivedDisplaySet || displaySet.isDerived) {
    return false;
  }
  if (displaySet.handler !== undefined && displaySet.handler !== IMAGE_HANDLER_NAME) {
    return false;
  }
  return typeof displaySet.load !== 'function';
}

export function isSourceDisplaySet(row: DisplaySet | undefined): boolean {
  return isImageDisplaySet(row) && !(row as { isCompositeStack?: boolean }).isCompositeStack;
}

/**
 * The images of one series that a derived object names. No SOP instance UID
 * means the object names the whole series.
 */
export type SeriesReference = {
  SeriesInstanceUID: string;
  SOPInstanceUIDs: string[];
};

type Item = Record<string, unknown>;

/** A naturalized sequence is an array, or one item, or absent. */
export const asArray = (value: unknown): Item[] =>
  value == null ? [] : ((Array.isArray(value) ? value : [value]) as Item[]);

/** A naturalized UID: a string, or a one-element array of one. */
export const uidOf = (value: unknown): string | undefined => {
  const uid = Array.isArray(value) ? value[0] : value;
  return typeof uid === 'string' && uid ? uid : undefined;
};

const sopUidsOf = (references: unknown): string[] =>
  asArray(references)
    .map(reference => uidOf(reference?.ReferencedSOPInstanceUID))
    .filter((uid): uid is string => uid !== undefined);

/** The instances that a series item of a reference sequence names. */
const sopUidsOfSeriesItem = (item: Item): string[] => [
  ...sopUidsOf(item.ReferencedInstanceSequence),
  ...sopUidsOf(item.ReferencedImageSequence),
  ...sopUidsOf(item.ReferencedSOPSequence),
];

/**
 * The images that a derived instance names, from its metadata:
 *
 * - `ReferencedSeriesSequence` (SEG, PMAP, KO, presentation states), and
 *   `StudiesContainingOtherReferencedInstancesSequence`;
 * - the contour images of `ReferencedFrameOfReferenceSequence` (RTSTRUCT);
 * - `CurrentRequestedProcedureEvidenceSequence` (SR): the instances that
 *   the report was made from.
 *
 * `PertinentOtherEvidenceSequence` is not read: it lists other evidence, not
 * the source of the object. The study of a reference is not compared: a
 * SeriesInstanceUID names one series.
 */
export function getInstanceReferences(instance: Item | undefined): SeriesReference[] {
  const bySeries = new Map<string, Set<string>>();
  const add = (seriesInstanceUID: string | undefined, sopInstanceUIDs: string[]) => {
    if (!seriesInstanceUID) {
      return;
    }
    const sops = bySeries.get(seriesInstanceUID) ?? new Set<string>();
    bySeries.set(seriesInstanceUID, sops);
    sopInstanceUIDs.forEach(sop => sops.add(sop));
  };
  if (!instance) {
    return [];
  }

  for (const item of asArray(instance.ReferencedSeriesSequence)) {
    add(uidOf(item.SeriesInstanceUID), sopUidsOfSeriesItem(item));
  }
  for (const study of asArray(instance.StudiesContainingOtherReferencedInstancesSequence)) {
    for (const item of asArray(study.ReferencedSeriesSequence)) {
      add(uidOf(item.SeriesInstanceUID), sopUidsOfSeriesItem(item));
    }
  }
  for (const frameOfReference of asArray(instance.ReferencedFrameOfReferenceSequence)) {
    for (const study of asArray(frameOfReference.RTReferencedStudySequence)) {
      for (const series of asArray(study.RTReferencedSeriesSequence)) {
        add(uidOf(series.SeriesInstanceUID), sopUidsOf(series.ContourImageSequence));
      }
    }
  }
  for (const study of asArray(instance.CurrentRequestedProcedureEvidenceSequence)) {
    for (const item of asArray(study.ReferencedSeriesSequence)) {
      add(uidOf(item.SeriesInstanceUID), sopUidsOfSeriesItem(item));
    }
  }

  return [...bySeries].map(([SeriesInstanceUID, sops]) => ({
    SeriesInstanceUID,
    SOPInstanceUIDs: [...sops],
  }));
}

/**
 * The references of a display set: those of the instance it shows, else of
 * each of its instances.
 */
export function getDisplaySetReferences(displaySet: DisplaySet): SeriesReference[] {
  const shown = displaySet.instance as Item | undefined;
  const instances = (shown ? [shown] : (displaySet.instances ?? [])) as Item[];
  const bySeries = new Map<string, Set<string>>();
  for (const instance of instances) {
    for (const { SeriesInstanceUID, SOPInstanceUIDs } of getInstanceReferences(instance)) {
      const sops = bySeries.get(SeriesInstanceUID) ?? new Set<string>();
      bySeries.set(SeriesInstanceUID, sops);
      SOPInstanceUIDs.forEach(sop => sops.add(sop));
    }
  }
  return [...bySeries].map(([SeriesInstanceUID, sops]) => ({
    SeriesInstanceUID,
    SOPInstanceUIDs: [...sops],
  }));
}

/** The images that a derived object names. */
export type DerivedReferences = {
  /** Referenced SOP instance UIDs by series. An empty set names the whole series. */
  series: Map<string, Set<string>>;
  /** Referenced SOP instance UIDs whose series the object does not name. */
  instances: Set<string>;
};

export function referencesOfSeries(series: SeriesReference[]): DerivedReferences {
  return {
    series: new Map(series.map(row => [row.SeriesInstanceUID, new Set(row.SOPInstanceUIDs)])),
    instances: new Set(),
  };
}

function seriesNamesImages(references: DerivedReferences): boolean {
  return Array.from(references.series.values()).some(sops => sops.size > 0);
}

/** Use per-frame source images when the series references name no instance. */
export function getImageDerivedReferences(instance: Item | undefined): DerivedReferences {
  const references = referencesOfSeries(getInstanceReferences(instance));
  if (!instance || seriesNamesImages(references)) {
    return references;
  }
  for (const frame of [
    ...asArray(instance.SharedFunctionalGroupsSequence),
    ...asArray(instance.PerFrameFunctionalGroupsSequence),
  ]) {
    for (const derivation of asArray(frame?.DerivationImageSequence)) {
      sopUidsOf(derivation.SourceImageSequence).forEach(sop => references.instances.add(sop));
    }
  }
  sopUidsOf(instance.SourceImageSequence).forEach(sop => references.instances.add(sop));
  return references;
}

/** Contour references can arrive with the full RT structure set after discovery. */
export function getStructureSetReferences(
  instance: Item | undefined,
  loadedSopInstanceUIDs: Iterable<string> = []
): DerivedReferences {
  const references = referencesOfSeries(getInstanceReferences(instance));
  if (!instance || seriesNamesImages(references)) {
    return references;
  }
  for (const roiContour of asArray(instance.ROIContourSequence)) {
    for (const contour of asArray(roiContour?.ContourSequence)) {
      sopUidsOf(contour?.ContourImageSequence).forEach(sop => references.instances.add(sop));
    }
  }
  for (const sop of loadedSopInstanceUIDs) {
    if (sop) {
      references.instances.add(sop);
    }
  }
  return references;
}

/** What the references of a derived display set resolve to. */
export type ReferenceResolution = {
  /** The display sets that hold the referenced images, in reference order. */
  displaySets: DisplaySet[];
  /** Referenced instances, or whole series, that no display set holds. */
  missing: string[];
  /** Referenced instances, or whole series, that more than one display set holds. */
  ambiguous: string[];
};

/**
 * Resolves the references of a derived display set to the display sets that
 * hold the referenced images, and never guesses:
 *
 * - a referenced SOP instance names the one source display set that holds it
 *   (in its series, when the reference names one); held by more than one, it
 *   names none and is `ambiguous`;
 * - a reference to a whole series names its one source display set; a series
 *   that is split into more than one names none.
 */
export function resolveReferencedDisplaySets(
  derived: DisplaySet,
  references: DerivedReferences,
  displaySets: DisplaySet[],
  dataSourceOf: (displaySet: DisplaySet) => string | undefined = row => row.dataSourceName
): ReferenceResolution {
  const candidates = displaySets.filter(
    row =>
      row !== derived &&
      isSourceDisplaySet(row) &&
      canReferenceDisplaySet(derived, row, dataSourceOf)
  );
  const holdersOf = new Map<string, DisplaySet[]>();
  const wanted = new Set(references.instances);
  for (const sops of references.series.values()) {
    sops.forEach(sop => wanted.add(sop));
  }
  for (const candidate of candidates) {
    if (
      !wanted.size ||
      (!references.instances.size && !references.series.has(candidate.SeriesInstanceUID))
    ) {
      continue;
    }
    for (const instance of (candidate.instances ?? []) as Item[]) {
      const sop = uidOf(instance?.SOPInstanceUID);
      if (!sop || !wanted.has(sop)) {
        continue;
      }
      const holders = holdersOf.get(sop) ?? [];
      if (!holders.includes(candidate)) {
        holders.push(candidate);
      }
      holdersOf.set(sop, holders);
    }
  }

  const named = new Set<DisplaySet>();
  const missing: string[] = [];
  const ambiguous: string[] = [];
  const name = (holders: DisplaySet[], what: string) => {
    if (holders.length === 1) {
      named.add(holders[0]);
    } else if (holders.length > 1) {
      ambiguous.push(what);
    } else {
      missing.push(what);
    }
  };

  for (const [seriesInstanceUID, sops] of references.series) {
    if (!sops.size) {
      // A series-only reference must not make an exact frame reference
      // ambiguous, or cause another part of a split series to be chosen.
      if (references.instances.size) {
        continue;
      }
      name(
        candidates.filter(candidate => candidate.SeriesInstanceUID === seriesInstanceUID),
        `series ${seriesInstanceUID}`
      );
      continue;
    }
    for (const sop of sops) {
      name(
        (holdersOf.get(sop) ?? []).filter(holder => holder.SeriesInstanceUID === seriesInstanceUID),
        `instance ${sop}`
      );
    }
  }
  for (const sop of references.instances) {
    const holders = holdersOf.get(sop) ?? [];
    name(
      references.series.size
        ? holders.filter(row => references.series.has(row.SeriesInstanceUID))
        : holders,
      `instance ${sop}`
    );
  }

  return {
    displaySets: [...named],
    missing,
    ambiguous,
  };
}

const memo = new WeakMap<
  object,
  {
    references: DerivedReferences;
    rows: { row: DisplaySet; instances: DisplaySet['instances']; size: number }[];
    resolution: ReferenceResolution;
  }
>();

/**
 * {@link resolveReferencedDisplaySets}, kept until the references object or
 * the display sets change, for the readers that ask on every render.
 */
export function resolveReferencedDisplaySetsCached(
  derived: DisplaySet,
  references: DerivedReferences,
  displaySets: DisplaySet[]
): ReferenceResolution {
  const cached = memo.get(derived);
  if (
    cached &&
    cached.references === references &&
    cached.rows.length === displaySets.length &&
    cached.rows.every(
      ({ row, instances, size }, i) =>
        displaySets[i] === row &&
        row.instances === instances &&
        (row.instances?.length ?? 0) === size
    )
  ) {
    return cached.resolution;
  }
  const resolution = resolveReferencedDisplaySets(derived, references, displaySets);
  const rows = displaySets.map(row => ({
    row,
    instances: row.instances,
    size: row.instances?.length ?? 0,
  }));
  memo.set(derived, { references, rows, resolution });
  return resolution;
}

/**
 * The one display set that a derived object is loaded over. A derived object
 * whose references no display set holds, or that spans several display sets,
 * is not loaded: the loader does not choose for it.
 */
export function requireOneReferencedDisplaySet(
  resolution: ReferenceResolution,
  what: string
): DisplaySet {
  const { displaySets, missing, ambiguous } = resolution;
  if (displaySets.length === 1 && !ambiguous.length && !missing.length) {
    return displaySets[0];
  }
  if (displaySets.length > 1) {
    const names = displaySets
      .map(displaySet => displaySet.SeriesDescription || displaySet.displaySetInstanceUID)
      .join(', ');
    throw new Error(
      `${what} references images in ${displaySets.length} display sets (${names}). ` +
        'Loading an object over more than one display set is not supported.'
    );
  }
  const reason = ambiguous.length
    ? `more than one display set holds ${ambiguous[0]}`
    : missing.length
      ? `no display set holds ${missing[0]}`
      : 'it names no referenced images';
  throw new Error(`The images that ${what} references are not in the viewer: ${reason}.`);
}
