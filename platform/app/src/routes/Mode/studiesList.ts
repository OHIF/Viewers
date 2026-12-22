import { DicomMetadataStore, Types } from '@ohif/core';

type StudyRow = Pick<Types.DisplaySet, 'StudyInstanceUID'>;

/** Keep explicit URL order. Otherwise order the distinct studies in the catalog
 * by descending date with the study UID as a deterministic tiebreaker. */
export default function getStudies(
  requested: string[] | undefined,
  displaySets: StudyRow[] = []
): Types.StudyMetadata[] {
  const ordered = !!requested?.length;
  const uids = new Set(ordered ? requested : displaySets.map(row => row.StudyInstanceUID));
  const studies = Array.from(uids, uid => DicomMetadataStore.getStudy(uid)).filter(Boolean);
  if (!ordered) {
    studies.sort(
      (a, b) =>
        (b.StudyDate ?? '').localeCompare(a.StudyDate ?? '') ||
        b.StudyInstanceUID.localeCompare(a.StudyInstanceUID)
    );
  }
  return studies;
}
