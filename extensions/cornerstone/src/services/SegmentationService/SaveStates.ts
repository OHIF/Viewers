/** The identity of a stored DICOM object. Two archives can hold the same UIDs. */
export type StoredInstance = Readonly<{
  SOPInstanceUID?: string;
  SeriesInstanceUID?: string;
  StudyInstanceUID?: string;
  dataSourceName?: string;
}>;

/** The DICOM instance that a segmentation was stored as. */
export type SavedInstance = StoredInstance & Readonly<{ SOPInstanceUID: string; savedAt: number }>;

/** Whether an archive holds the edits of a segmentation. */
export type SaveState = Readonly<{
  /** Edited since it was loaded, created or last stored. */
  dirty: boolean;
  /** The instance it was last stored as in this session. */
  saved?: SavedInstance;
}>;

type Entry = {
  state: SaveState;
  /** The names and colors at the last check. */
  description: string;
  /** Counts the edits, so that a receipt covers only those before its save. */
  revision: number;
  startedSaves: number;
  confirmedSave: number;
  /** Every instance it was stored as. */
  versions: StoredInstance[];
};

const CLEAN: SaveState = Object.freeze({ dirty: false });

export function isSameInstance(a: StoredInstance, b: StoredInstance): boolean {
  return (
    !!a.SOPInstanceUID &&
    a.SOPInstanceUID === b.SOPInstanceUID &&
    a.SeriesInstanceUID === b.SeriesInstanceUID &&
    a.StudyInstanceUID === b.StudyInstanceUID &&
    a.dataSourceName === b.dataSourceName
  );
}

/**
 * Which segmentations have edits that no archive holds. It never reads
 * Cornerstone: the segmentation service reports edits, saves and removals.
 */
export class SaveStates {
  private readonly entries = new Map<string, Entry>();

  constructor(private readonly onChange: (id: string, state: SaveState) => void = () => {}) {}

  /** Start again from data that has nothing to save. */
  track(id: string, description = ''): Entry {
    const entry: Entry = {
      state: CLEAN,
      description,
      revision: 0,
      startedSaves: 0,
      confirmedSave: 0,
      versions: [],
    };
    this.entries.set(id, entry);
    return entry;
  }

  get(id: string): SaveState {
    return this.entries.get(id)?.state ?? CLEAN;
  }

  hasUnsaved(): boolean {
    return [...this.entries.values()].some(({ state }) => state.dirty);
  }

  /** What was stored as this instance, by any of its saves. */
  findStoredAs(instance: StoredInstance): string | undefined {
    for (const [id, { versions }] of this.entries) {
      if (versions.some(version => isSameInstance(version, instance))) {
        return id;
      }
    }
    return undefined;
  }

  /** Counts while dirty too, because a store can be under way. */
  markEdited(id: string): void {
    const entry = this.entries.get(id) ?? this.track(id);
    entry.revision++;
    if (!entry.state.dirty) {
      this.setState(id, entry, { ...entry.state, dirty: true });
    }
  }

  /** Keeps the names and colors. Returns whether they differ from the last ones. */
  describe(id: string, description: string): boolean {
    const entry = this.entries.get(id) ?? this.track(id, description);
    const changed = entry.description !== description;
    entry.description = description;
    return changed;
  }

  /**
   * Call it before the dataset is made, and the returned function once the
   * archive has confirmed that instance. Edits made in between stay unsaved.
   * Of two saves the one that started last counts, whichever reply comes first.
   */
  beginSave(id: string): (instance: Omit<SavedInstance, 'savedAt'>) => boolean {
    const entry = this.entries.get(id) ?? this.track(id);
    const { revision } = entry;
    const save = ++entry.startedSaves;
    return instance => {
      if (!instance?.SOPInstanceUID) {
        throw new Error('A confirmed save needs the SOPInstanceUID of the stored instance');
      }
      // A segmentation that was removed and loaded again has another entry.
      if (this.entries.get(id) !== entry) {
        return false;
      }
      // The archive holds this version too when a later save was confirmed first.
      entry.versions.push(instance);
      if (save <= entry.confirmedSave) {
        return false;
      }
      entry.confirmedSave = save;
      this.setState(id, entry, {
        dirty: entry.revision !== revision,
        saved: Object.freeze({ ...instance, savedAt: Date.now() }),
      });
      return true;
    };
  }

  forget(id: string): void {
    this.entries.delete(id);
  }

  clear(): void {
    this.entries.clear();
  }

  private setState(id: string, entry: Entry, state: SaveState): void {
    entry.state = Object.freeze(state);
    this.onChange(id, entry.state);
  }
}
