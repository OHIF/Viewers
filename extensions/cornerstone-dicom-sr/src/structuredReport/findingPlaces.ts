import { utilities as csUtils } from '@cornerstonejs/core';
import { classes, derivedDisplaySets, getDisplaySetDataSource } from '@ohif/core';

import { referencedFramesOf, toList } from './parseMeasurementReport';
import type { StructuredReportFinding } from './types';

const { MetadataProvider: metadataProvider } = classes;

type DisplaySet = AppTypes.DisplaySet & Record<string, any>;

/** One image of a display set that a finding can reference. */
type ImageLocation = { displaySet: DisplaySet; imageId: string };

/**
 * Where a finding shows. `displaySetInstanceUID` is set when the finding is
 * on an image that one display set holds; a SCOORD3D names a frame of
 * reference only, and shows on every display set of that frame.
 */
export type FindingPlace =
  | {
      status: 'shown';
      imageId?: string;
      ReferencedSOPInstanceUID?: string;
      frameNumber?: number;
      frameNumbers?: number[];
      FrameOfReferenceUID?: string;
      displaySetInstanceUID?: string;
      dimensionGroupNumber?: number;
      /**
       * The image lists whose headers have not all arrived, so that nobody
       * knows yet whether the image has a time point. The finding shows on its
       * image meanwhile; ask again once they are known (`areTimePointsKnown`).
       */
      unindexedImageIds?: string[][];
      /** The display sets the finding can show on. */
      displaySetInstanceUIDs: string[];
    }
  | { status: 'pending' | 'unrenderable'; reason: string; displaySetInstanceUIDs: string[] };

/**
 * The images that one report can reference, by `${SOPInstanceUID}:${frame}`:
 * those of the source display sets that `canReferenceDisplaySet` gives the
 * report. Two archives can hold images with the same UIDs, so a display set
 * of another data source is not one of them, unless a merge joins both data
 * sources in the study of the report. A frame of an image id without a frame
 * is 1. An image id that the metadata provider does not know is skipped.
 */
export class ImageIndex {
  /** The data source of the report, whose images a finding prefers. */
  public readonly dataSourceName: string | undefined;
  private readonly locations = new Map<string, ImageLocation[]>();
  private readonly byFrameOfReference = new Map<string, DisplaySet[]>();
  /** The source display sets that the report cannot reference. */
  private readonly others: DisplaySet[] = [];

  constructor(
    report: DisplaySet,
    displaySets: DisplaySet[],
    getImageIds: (displaySet: DisplaySet) => string[] | undefined
  ) {
    this.dataSourceName = report.dataSourceName;
    for (const displaySet of displaySets) {
      if (!derivedDisplaySets.isSourceDisplaySet(displaySet)) {
        continue;
      }
      if (!derivedDisplaySets.canReferenceDisplaySet(report, displaySet)) {
        this.others.push(displaySet);
        continue;
      }
      const { FrameOfReferenceUID } = displaySet;
      if (FrameOfReferenceUID) {
        const list = this.byFrameOfReference.get(FrameOfReferenceUID) ?? [];
        list.push(displaySet);
        this.byFrameOfReference.set(FrameOfReferenceUID, list);
      }
      let imageIds: string[] | undefined;
      try {
        imageIds = getImageIds(displaySet);
      } catch (error) {
        console.warn(
          'Structured report: no image ids for',
          displaySet.displaySetInstanceUID,
          error
        );
        continue;
      }
      for (const imageId of imageIds ?? []) {
        if (typeof imageId !== 'string') {
          continue;
        }
        const uids = metadataProvider.getUIDsFromImageID(imageId);
        if (!uids?.SOPInstanceUID) {
          continue;
        }
        const frame = Number(uids.frameNumber) || 1;
        const key = `${uids.SOPInstanceUID}:${frame}`;
        const list = this.locations.get(key) ?? [];
        if (!list.some(location => location.displaySet === displaySet)) {
          list.push({ displaySet, imageId });
        }
        this.locations.set(key, list);
      }
    }
  }

  public find(SOPInstanceUID: string, frame: number): ImageLocation[] {
    return this.locations.get(`${SOPInstanceUID}:${frame}`) ?? [];
  }

  public withFrameOfReference(FrameOfReferenceUID: string): DisplaySet[] {
    return this.byFrameOfReference.get(FrameOfReferenceUID) ?? [];
  }

  /** The data sources of the display sets that the report cannot reference and that `holds`. */
  public otherDataSources(holds: (displaySet: DisplaySet) => boolean): string[] {
    return [...new Set(this.others.filter(holds).map(displaySet => displaySet.dataSourceName))];
  }
}

/** Prefer the report's own source, then rows made by the split rules. */
function preferredLocations(locations: ImageLocation[], dataSourceName?: string): ImageLocation[] {
  const sameSource = dataSourceName
    ? locations.filter(location => location.displaySet.dataSourceName === dataSourceName)
    : [];
  const pool = sameSource.length ? sameSource : locations;
  const splitMade = pool.filter(location => location.displaySet.splitKey);
  return splitMade.length ? splitMade : pool;
}

/**
 * Places a finding on the images that it references, among those of the
 * index: the images that its report can reference.
 *
 * @param options.requirePoints - false to place a finding whose points are
 *   not retrieved yet (a bulk data reference), to name its references.
 */
export function placeFinding(
  finding: StructuredReportFinding,
  index: ImageIndex,
  { requirePoints = true }: { requirePoints?: boolean } = {}
): FindingPlace {
  const coords = finding.coords[0];
  if (!coords) {
    return {
      status: 'unrenderable',
      reason: 'The finding has no coordinates.',
      displaySetInstanceUIDs: [],
    };
  }
  const graphicData = coords.GraphicData as ArrayLike<number> | undefined;
  const hasPoints =
    !!graphicData && typeof graphicData.length === 'number' && graphicData.length > 0;
  if (requirePoints && !hasPoints) {
    return {
      status: 'unrenderable',
      reason: 'The coordinates of the finding have no points.',
      displaySetInstanceUIDs: [],
    };
  }

  if (coords.ValueType === 'SCOORD3D') {
    const FrameOfReferenceUID = coords.ReferencedFrameOfReferenceSequence;
    if (!FrameOfReferenceUID) {
      return {
        status: 'unrenderable',
        reason: 'The 3D coordinates name no frame of reference.',
        displaySetInstanceUIDs: [],
      };
    }
    const displaySets = index.withFrameOfReference(FrameOfReferenceUID);
    if (!displaySets.length) {
      const others = index.otherDataSources(
        displaySet => displaySet.FrameOfReferenceUID === FrameOfReferenceUID
      );
      return {
        status: 'pending',
        reason: others.length
          ? `The series of the frame of reference ${FrameOfReferenceUID} are loaded only from another data source (${others.join(', ')}).`
          : `No series of the frame of reference ${FrameOfReferenceUID} is loaded.`,
        displaySetInstanceUIDs: [],
      };
    }
    return {
      status: 'shown',
      FrameOfReferenceUID,
      displaySetInstanceUIDs: displaySets.map(ds => ds.displaySetInstanceUID),
    };
  }

  const reference = toList(coords.ReferencedSOPSequence)[0];
  const ReferencedSOPInstanceUID = toList<string>(reference?.ReferencedSOPInstanceUID)[0];
  if (!ReferencedSOPInstanceUID) {
    return {
      status: 'unrenderable',
      reason: 'The coordinates reference no image.',
      displaySetInstanceUIDs: [],
    };
  }
  const frames = referencedFramesOf(reference);
  if (!frames) {
    return {
      status: 'unrenderable',
      reason: `The referenced frame number ${JSON.stringify(reference.ReferencedFrameNumber)} is not valid.`,
      displaySetInstanceUIDs: [],
    };
  }
  // A list of frames shows on the first one; every frame stays on the finding.
  const frameNumber = frames[0] ?? 1;
  const image = `The image ${ReferencedSOPInstanceUID} (frame ${frameNumber})`;
  const locations = index.find(ReferencedSOPInstanceUID, frameNumber);
  if (!locations.length) {
    const others = index.otherDataSources(displaySet =>
      (displaySet.instances ?? []).some(
        instance => instance?.SOPInstanceUID === ReferencedSOPInstanceUID
      )
    );
    return {
      status: 'pending',
      reason: others.length
        ? `${image} is loaded only from another data source (${others.join(', ')}).`
        : `${image} is not loaded.`,
      displaySetInstanceUIDs: [],
    };
  }
  const candidates = preferredLocations(locations, index.dataSourceName);
  const { displaySet, imageId } = candidates[0];
  const differentImages = candidates.some(item => item.imageId !== imageId);
  // Group numbers are relative to each subset of a dynamic series.
  // Only bind a shared image when the candidates agree about its group.
  const unindexedImageIds = candidates
    .map(item => item.displaySet.imageIds)
    .filter(imageIds => !areTimePointsKnown(imageIds));
  const isTimed = !unindexedImageIds.length;
  const dimensionGroupNumber = isTimed ? dimensionGroupOf(displaySet, imageId) : undefined;
  if (
    differentImages ||
    (isTimed &&
      candidates.some(
        item =>
          item.displaySet !== displaySet &&
          dimensionGroupOf(item.displaySet, imageId) !== dimensionGroupNumber
      ))
  ) {
    const sources = new Set(candidates.map(item => item.displaySet.dataSourceName || '-'));
    const conflict = differentImages ? 'image IDs' : 'dimension groups';
    return {
      status: 'pending',
      reason: `${image} has conflicting ${conflict} across display sets (${[...sources].join(', ')}).`,
      displaySetInstanceUIDs: [],
    };
  }
  return {
    status: 'shown',
    imageId,
    ReferencedSOPInstanceUID,
    frameNumber,
    frameNumbers: frames.length > 1 ? frames : undefined,
    FrameOfReferenceUID: displaySet.FrameOfReferenceUID,
    displaySetInstanceUID: candidates.length === 1 ? displaySet.displaySetInstanceUID : undefined,
    dimensionGroupNumber,
    ...(isTimed ? {} : { unindexedImageIds }),
    displaySetInstanceUIDs: candidates.map(item => item.displaySet.displaySetInstanceUID),
  };
}

/**
 * Whether it is known if, and how, a list of images splits into time points.
 * Not before the header of each image is there, which some loaders read from
 * the file: no time point is then no answer.
 */
export function areTimePointsKnown(imageIds: string[] | undefined): boolean {
  if (!Array.isArray(imageIds) || !imageIds.length) {
    return true;
  }
  try {
    return csUtils.areDimensionGroupsKnown(imageIds);
  } catch {
    // The images cannot be split at all: `dimensionGroupOf` says so.
    return true;
  }
}

/**
 * The dimension group (phase) of an image in its display set; undefined for a
 * static series. Ask `areTimePointsKnown` first.
 */
function dimensionGroupOf(displaySet: DisplaySet, imageId: string): number | undefined {
  const imageIds = displaySet.imageIds;
  if (!Array.isArray(imageIds) || !imageIds.length) {
    return undefined;
  }
  try {
    return csUtils.getImageDimensionGroup(imageIds, imageId);
  } catch (error) {
    console.warn('Structured report: no dimension group for', imageId, error);
    return undefined;
  }
}

/**
 * The image ids of a display set: those the catalog registered, else those of
 * the data source that owns it (the active one for a display set that names
 * none), never those of the report's data source.
 */
export function imageIdsGetter(extensionManager: AppTypes.ExtensionManager) {
  return (displaySet: DisplaySet): string[] | undefined => {
    if (Array.isArray(displaySet.imageIds) && displaySet.imageIds.length) {
      return displaySet.imageIds;
    }
    const dataSource = getDisplaySetDataSource(displaySet, extensionManager);
    return dataSource?.getImageIdsForDisplaySet?.(displaySet);
  };
}
