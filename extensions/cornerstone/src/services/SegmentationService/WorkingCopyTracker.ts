/**
 * What a working copy came from. Identifiers only; the data stays in Cornerstone.
 */
export type WorkingCopyProvenance = Readonly<{
  /** The segmentation id, or the collection id, that was copied. */
  sourceId: string;
  /** The collection of the copied item. */
  sourceCollectionId?: string;
  /** The display set of a loaded DICOM object, when the source is one. */
  displaySetInstanceUID?: string;
  StudyInstanceUID?: string;
  SeriesInstanceUID?: string;
  SOPInstanceUID?: string;
  /** Annotation copies: the original UID of each copied annotation, to its copy. */
  annotationUIDs?: Readonly<Record<string, string>>;
}>;

/** The DICOM instance a working copy was last stored as. */
export type SavedInstance = Readonly<{
  SOPInstanceUID: string;
  SeriesInstanceUID?: string;
  StudyInstanceUID?: string;
  savedAt: number;
}>;

export type WorkingCopyKind = 'segmentation' | 'annotation';

/**
 * An editable copy made next to a loaded original. `id` is the copy's
 * segmentation id for a segmentation, and its collection id for annotations.
 */
export type WorkingCopy = Readonly<{
  id: string;
  kind: WorkingCopyKind;
  collectionId: string;
  provenance: WorkingCopyProvenance;
  createdAt: number;
  /** True after an edit since the copy was made or last saved. */
  dirty: boolean;
  saved?: SavedInstance;
}>;

export type WorkingCopyChange = 'created' | 'dirty' | 'saved' | 'removed';

type Entry = {
  copy: WorkingCopy;
  fingerprint?: string;
  revision: number;
  nextSave: number;
  confirmedSave: number;
};

/**
 * Session bookkeeping for working copies: provenance, the dirty flag and the
 * saved instance. It holds no image data and no annotation data, and it never
 * reads Cornerstone itself. The owner reports edits and removals.
 */
export class WorkingCopyTracker {
  private readonly entries = new Map<string, Entry>();

  constructor(
    private readonly onChange: (copy: WorkingCopy, change: WorkingCopyChange) => void = () => {}
  ) {}

  add(
    copy: Omit<WorkingCopy, 'createdAt' | 'dirty' | 'saved'> & { createdAt?: number },
    fingerprint?: string
  ): WorkingCopy {
    if (this.entries.has(copy.id)) {
      throw new Error(`Working copy ${copy.id} already exists`);
    }
    const record: WorkingCopy = Object.freeze({
      ...copy,
      provenance: Object.freeze({ ...copy.provenance }),
      createdAt: copy.createdAt ?? Date.now(),
      dirty: false,
    });
    this.entries.set(copy.id, {
      copy: record,
      fingerprint,
      revision: 0,
      nextSave: 0,
      confirmedSave: 0,
    });
    this.onChange(record, 'created');
    return record;
  }

  get(id: string): WorkingCopy | undefined {
    return this.entries.get(id)?.copy;
  }

  list(kind?: WorkingCopyKind): WorkingCopy[] {
    const copies = [...this.entries.values()].map(entry => entry.copy);
    return kind ? copies.filter(copy => copy.kind === kind) : copies;
  }

  /** The copies made from a segmentation id or a collection id. */
  forSource(sourceId: string): WorkingCopy[] {
    return this.list().filter(copy => copy.provenance.sourceId === sourceId);
  }

  /** The copy that owns a collection. */
  forCollection(collectionId: string): WorkingCopy | undefined {
    return this.list().find(copy => copy.collectionId === collectionId);
  }

  /** Mark the copy edited. Returns true when the flag changed. */
  markDirty(id: string): boolean {
    const entry = this.entries.get(id);
    if (!entry) {
      return false;
    }
    // Continue counting while dirty. A store may already be in flight.
    entry.revision++;
    if (entry.copy.dirty) {
      return false;
    }
    this.replace(entry, { dirty: true }, 'dirty');
    return true;
  }

  /**
   * Compare a fingerprint of the copy's descriptive fields (not its pixels or
   * points) with the previous one, and mark the copy dirty only when it differs.
   */
  checkFingerprint(id: string, fingerprint: string): boolean {
    const entry = this.entries.get(id);
    if (!entry || entry.fingerprint === undefined || entry.fingerprint === fingerprint) {
      return false;
    }
    entry.fingerprint = fingerprint;
    return this.markDirty(id);
  }

  /**
   * Start before producing the dataset. The receipt only clears edits in
   * that version. A later confirmed store wins even when replies arrive out
   * of order. Removing a copy invalidates all outstanding receipts for it.
   */
  beginSave(id: string) {
    const entry = this.entries.get(id);
    if (!entry) {
      throw new Error(`Unknown working copy ${id}`);
    }
    const { revision } = entry;
    const sequence = ++entry.nextSave;
    return (
      saved: Omit<SavedInstance, 'savedAt'> & { savedAt?: number }
    ): WorkingCopy | undefined => {
      if (this.entries.get(id) !== entry || sequence <= entry.confirmedSave) {
        return;
      }
      if (!saved?.SOPInstanceUID) {
        throw new Error('A saved working copy needs the SOPInstanceUID it was stored as');
      }
      entry.confirmedSave = sequence;
      return this.replace(
        entry,
        {
          dirty: entry.revision !== revision,
          saved: Object.freeze({ ...saved, savedAt: saved.savedAt ?? Date.now() }),
        },
        'saved'
      );
    };
  }

  /** Forget a copy. Returns the record that was removed. */
  remove(id: string): WorkingCopy | undefined {
    const entry = this.entries.get(id);
    if (!entry) {
      return undefined;
    }
    this.entries.delete(id);
    this.onChange(entry.copy, 'removed');
    return entry.copy;
  }

  /** Forget every copy without notifying, at the end of a session. */
  clear(): WorkingCopy[] {
    const copies = this.list();
    this.entries.clear();
    return copies;
  }

  private replace(entry: Entry, patch: Partial<WorkingCopy>, change: WorkingCopyChange) {
    entry.copy = Object.freeze({ ...entry.copy, ...patch });
    this.onChange(entry.copy, change);
    return entry.copy;
  }
}
