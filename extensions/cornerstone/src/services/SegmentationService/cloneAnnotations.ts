import { utilities as csUtils } from '@cornerstonejs/core';
import { annotation as cstAnnotation, type Types as cstTypes } from '@cornerstonejs/tools';

/**
 * Clone whole annotation families into a collection under new UIDs. The
 * originals stay in their own collection, untouched; `annotation.state.copyAnnotations`
 * is not used for that reason. A contour of a segmentation is copied with its
 * segmentation, never here.
 *
 * Returns the clones, parents first, and the map from each original UID to its clone.
 */
export function cloneAnnotationFamilies(
  annotationUIDs: readonly string[],
  collectionId: string
): { records: cstTypes.Annotation[]; uidMap: Map<string, string> } {
  const originals = new Map<string, cstTypes.Annotation>();
  const uidMap = new Map<string, string>();

  const include = (annotationUID: string) => {
    if (originals.has(annotationUID)) {
      return;
    }
    const source = cstAnnotation.state.getAnnotation(annotationUID);
    if (!source) {
      throw new Error(`Unknown annotation ${annotationUID}`);
    }
    if (source.data?.segmentation || source.metadata?.segmentationId) {
      throw new Error(
        `Annotation ${annotationUID} belongs to a segmentation; copy the segmentation instead`
      );
    }
    originals.set(annotationUID, source);
    uidMap.set(annotationUID, csUtils.uuidv4());
    if (source.parentAnnotationUID) {
      include(source.parentAnnotationUID);
    }
    for (const child of source.childAnnotationUIDs ?? []) {
      include(child);
    }
  };
  annotationUIDs.forEach(include);

  const records = [...originals.values()].map(source => {
    const clone = csUtils.deepClone(source) as cstTypes.Annotation;
    clone.annotationUID = uidMap.get(source.annotationUID);
    clone.collectionId = collectionId;
    // Hole ids are local to one stored region; the store assigns new ones.
    for (const hole of clone.data?.contour?.holes ?? []) {
      delete (hole as { holeId?: string }).holeId;
    }
    clone.isLocked = false;
    clone.isSelected = false;
    clone.highlighted = false;
    clone.isVisible = true;
    // predecessorImageId stays: a working copy is saved as a revision of the loaded instance.
    if (source.parentAnnotationUID) {
      clone.parentAnnotationUID = uidMap.get(source.parentAnnotationUID);
    }
    if (source.childAnnotationUIDs) {
      clone.childAnnotationUIDs = source.childAnnotationUIDs.map(uid => uidMap.get(uid));
    }
    return clone;
  });

  // Parents before children, as addAnnotations installs them.
  const ordered: cstTypes.Annotation[] = [];
  const placed = new Set<string>();
  const place = (record: cstTypes.Annotation) => {
    if (placed.has(record.annotationUID)) {
      return;
    }
    const parent = records.find(item => item.annotationUID === record.parentAnnotationUID);
    if (parent) {
      place(parent);
    }
    placed.add(record.annotationUID);
    ordered.push(record);
  };
  records.forEach(place);

  return { records: ordered, uidMap };
}
