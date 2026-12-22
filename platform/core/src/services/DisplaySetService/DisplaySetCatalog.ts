import type { DisplaySet, DisplaySetIdentity } from '../../types';

/**
 * What the catalog keeps about a row besides the display set itself.
 */
export type DisplaySetRowInfo = {
  /** The identity of a row that the split rules made, or that carries one. */
  identity?: DisplaySetIdentity;
  identityKey?: string;
  /** The data source of the series of the row, when the service knows it. */
  dataSourceName?: string;
  /** True while `displaySetRegistry` holds this row because the service added it. */
  registered: boolean;
};

/**
 * The key of an identity in the catalog. The data source, the series and the
 * split key, and the SOP instance of a derived object kept per SOP instance.
 */
export function getIdentityKey(identity: DisplaySetIdentity): string {
  return JSON.stringify([
    identity.dataSourceName ?? '',
    identity.StudyInstanceUID,
    identity.SeriesInstanceUID,
    identity.splitKey,
    identity.SOPInstanceUID ?? null,
  ]);
}

/**
 * The OHIF catalog of the display sets of one viewer session: every display
 * set the service knows, image and non-image, supported or not, in the order
 * they were added, and the index of their identities.
 *
 * The rows are the same objects that `displaySetRegistry` of
 * `@cornerstonejs/metadata` holds for the image display sets; the catalog
 * never copies a display set.
 */
export class DisplaySetCatalog {
  private readonly rows = new Map<string, DisplaySet>();
  private readonly infos = new Map<string, DisplaySetRowInfo>();
  private readonly byIdentity = new Map<string, string>();

  public get size(): number {
    return this.rows.size;
  }

  public get(displaySetId: string): DisplaySet | undefined {
    return this.rows.get(displaySetId);
  }

  public has(displaySetId: string): boolean {
    return this.rows.has(displaySetId);
  }

  /** Every row, in the order the rows were first added. */
  public all(): DisplaySet[] {
    return [...this.rows.values()];
  }

  public infoOf(displaySetId: string): DisplaySetRowInfo | undefined {
    return this.infos.get(displaySetId);
  }

  public getByIdentityKey(identityKey: string): DisplaySet | undefined {
    const displaySetId = this.byIdentity.get(identityKey);
    return displaySetId === undefined ? undefined : this.rows.get(displaySetId);
  }

  /** The rows whose identity has these fields, whatever their data source. */
  public findByIdentity(identity: Omit<DisplaySetIdentity, 'dataSourceName'>): DisplaySet[] {
    const found: DisplaySet[] = [];
    for (const [displaySetId, info] of this.infos) {
      const known = info.identity;
      if (
        known &&
        known.StudyInstanceUID === identity.StudyInstanceUID &&
        known.SeriesInstanceUID === identity.SeriesInstanceUID &&
        known.splitKey === identity.splitKey &&
        (known.SOPInstanceUID ?? null) === (identity.SOPInstanceUID ?? null)
      ) {
        found.push(this.rows.get(displaySetId));
      }
    }
    return found;
  }

  /**
   * Adds a row, or replaces the row of the same id and keeps its place.
   * A row keeps the identity it has unless `identity` names another one; an
   * identity that another row already holds stays with that row.
   *
   * @returns the display set that the row held before, when it was another one.
   */
  public put(
    displaySet: DisplaySet,
    { identity, dataSourceName }: { identity?: DisplaySetIdentity; dataSourceName?: string } = {}
  ): DisplaySet | undefined {
    const displaySetId = displaySet.displaySetInstanceUID;
    const previous = this.rows.get(displaySetId);
    let info = this.infos.get(displaySetId);
    if (!info || previous !== displaySet) {
      // A new object under the id starts with nothing that the old one owned.
      info = {
        registered: false,
        identity: info?.identity,
        identityKey: info?.identityKey,
        dataSourceName: info?.dataSourceName,
      };
      this.infos.set(displaySetId, info);
    }
    if (dataSourceName !== undefined) {
      info.dataSourceName = dataSourceName;
    }
    if (identity) {
      const identityKey = getIdentityKey(identity);
      const holder = this.byIdentity.get(identityKey);
      if (holder === undefined || holder === displaySetId || !this.rows.has(holder)) {
        if (info.identityKey && info.identityKey !== identityKey) {
          this.byIdentity.delete(info.identityKey);
        }
        this.byIdentity.set(identityKey, displaySetId);
        info.identity = identity;
        info.identityKey = identityKey;
      }
    }
    this.rows.set(displaySetId, displaySet);
    return previous !== displaySet ? previous : undefined;
  }

  /** Removes a row and its identity. @returns the display set it held. */
  public remove(displaySetId: string): DisplaySet | undefined {
    const displaySet = this.rows.get(displaySetId);
    const info = this.infos.get(displaySetId);
    if (info?.identityKey && this.byIdentity.get(info.identityKey) === displaySetId) {
      this.byIdentity.delete(info.identityKey);
    }
    this.rows.delete(displaySetId);
    this.infos.delete(displaySetId);
    return displaySet;
  }

  /** Removes every row. @returns the rows with what the catalog kept of each. */
  public clear(): { displaySet: DisplaySet; info: DisplaySetRowInfo }[] {
    const removed = [...this.rows].map(([displaySetId, displaySet]) => ({
      displaySet,
      info: this.infos.get(displaySetId),
    }));
    this.rows.clear();
    this.infos.clear();
    this.byIdentity.clear();
    return removed;
  }
}
