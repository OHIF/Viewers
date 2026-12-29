import { annotation as csAnnotation } from '@cornerstonejs/tools';

import { fingerprintOf } from './storedFinding';

type Annotation = Parameters<typeof fingerprintOf>[0] & { annotationUID: string };

/** The annotations of a collection that a report writes: its measurements, hidden ones too. */
export function annotationsOfReport(collectionId: string): Annotation[] {
  return csAnnotation.state
    .getAnnotations({ collectionId })
    .filter(
      record => !record.data?.segmentation && !record.metadata?.segmentationId
    ) as Annotation[];
}

/** What a save writes of an annotation, as text to compare. */
const contentOf = (annotation: Annotation) => JSON.stringify(fingerprintOf(annotation));

const contentsOf = (collectionId: string) =>
  new Map(annotationsOfReport(collectionId).map(item => [item.annotationUID, contentOf(item)]));

/**
 * The edits of a loaded report, against what the archive holds of it. They are
 * unsaved while a save would write something else: after an edit, a deletion or
 * a new measurement, and after the undo of one that was saved. Nothing counts
 * events, so an undo back to the stored findings leaves nothing to save.
 */
export class ReportEdits {
  private stored: Map<string, string>;
  private saves = 0;
  private confirmed = 0;

  /**
   * @param predecessorImageId - the stored report that the next save revises:
   *   the one that was loaded, then the one that was last saved
   */
  constructor(
    private readonly collectionId: string,
    public predecessorImageId: string | undefined
  ) {
    this.stored = contentsOf(collectionId);
  }

  public hasUnsavedChanges(): boolean {
    const current = contentsOf(this.collectionId);
    return (
      current.size !== this.stored.size ||
      [...current].some(([uid, content]) => this.stored.get(uid) !== content)
    );
  }

  /**
   * Call it before the report is written. The function that it returns confirms
   * the store: what changed since then stays unsaved. A receipt that arrives
   * after that of a later save changes nothing.
   */
  public beginSave(): (predecessorImageId?: string) => void {
    const written = contentsOf(this.collectionId);
    const save = ++this.saves;
    return predecessorImageId => {
      if (save <= this.confirmed) {
        return;
      }
      this.confirmed = save;
      this.stored = written;
      this.predecessorImageId = predecessorImageId ?? this.predecessorImageId;
    };
  }

  /**
   * One finding, drawn by another annotation now that its images arrived.
   * That is no edit: it stays saved, or unsaved.
   */
  public replace(previous: Annotation, next: Annotation): void {
    const isStored = this.stored.get(previous.annotationUID) === contentOf(previous);
    this.stored.delete(previous.annotationUID);
    if (isStored) {
      this.stored.set(next.annotationUID, contentOf(next));
    }
  }
}
