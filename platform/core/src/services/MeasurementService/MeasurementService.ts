import log from '../../log';
import guid from '../../utils/guid';
import { PubSubService } from '../_shared/pubSubServiceInterface';
import { DicomMetadataStore } from '../DicomMetadataStore/DicomMetadataStore';
import type {
  Measurement,
  MeasurementChanges,
  MeasurementFilter,
  MeasurementMapping,
  MeasurementSource,
  MeasurementSourceChange,
  MeasurementSourceProvider,
  MeasurementState,
  MeasurementViewportDisplay,
} from './types';

const EVENTS = {
  /** A user finished drawing a measurement: `{ source, measurement }`. */
  MEASUREMENT_ADDED: 'event::measurement_added',
  /** A measurement arrived complete, from a report, a restore or an undo: `{ source, measurement }`. */
  RAW_MEASUREMENT_ADDED: 'event::raw_measurement_added',
  /** A measurement changed, or a drawing started: `{ source, measurement }`. */
  MEASUREMENT_UPDATED: 'event::measurement_updated',
  /** A measurement left the source: `{ source, measurement: uid, uid }`. */
  MEASUREMENT_REMOVED: 'event::measurement_removed',
  /** A clear, a group delete or the mode exit removed these: `{ measurements, ...metadata }`. */
  MEASUREMENTS_CLEARED: 'event::measurements_cleared',
  /** A viewer should show a measurement: `{ viewportId, measurement }`. One handler decides the pane. */
  JUMP_TO_MEASUREMENT: 'event:jump_to_measurement',
};

const VALUE_TYPES = {
  ANGLE: 'value_type::polyline',
  POLYLINE: 'value_type::polyline',
  POINT: 'value_type::point',
  BIDIRECTIONAL: 'value_type::shortAxisLongAxis',
  ELLIPSE: 'value_type::ellipse',
  RECTANGLE: 'value_type::rectangle',
  MULTIPOINT: 'value_type::multipoint',
  CIRCLE: 'value_type::circle',
  ROI_THRESHOLD: 'value_type::roiThreshold',
  ROI_THRESHOLD_MANUAL: 'value_type::roiThresholdManual',
};

const UNMAPPED_TOOLTIP = 'This measurement is not compatible with this application';

type Revision = {
  /** The annotation that changed, which an undo of its delete puts back. */
  annotation?: unknown;
  dirty: boolean;
  confirmedSave: number;
};

type Connection = {
  source: MeasurementSource;
  provider: MeasurementSourceProvider;
  /**
   * By uid. Identity changes on content edits. Presentation, selection and
   * computed stats leave it alone.
   */
  revisions: Map<string, Revision>;
  /** Undo restores the same object. Only the source's history keeps it alive. */
  removedUnsaved: WeakSet<object>;
};

export type { MeasurementFilter };

/**
 * The measurements of the viewer, read from their source.
 *
 * The service holds no measurement. A source - the Cornerstone annotation
 * store in OHIF - keeps the annotations, their locks, eyes and collections;
 * its provider reads them and runs the user commands on them. A mapping of
 * each annotation type turns an annotation into the measurement the panels
 * show. Each read maps the stored annotations again, so a measurement is
 * never stale and never outlives its annotation.
 *
 * The events tell what changed, whoever changed it: a tool, an undo, a
 * report import or a command of this service.
 */
class MeasurementService extends PubSubService {
  public static REGISTRATION = {
    name: 'measurementService',
    altName: 'MeasurementService',
    create: _options => {
      return new MeasurementService();
    },
  };

  public static readonly EVENTS = EVENTS;
  public static VALUE_TYPES = VALUE_TYPES;
  public readonly VALUE_TYPES = VALUE_TYPES;

  private sources = new Map<string, MeasurementSource>();
  private mappings = new Map<string, MeasurementMapping[]>();
  private connections = new Map<string, Connection & { disconnect: () => void }>();
  private saveSequence = 0;
  private deletedIndividually = false;
  /** Collects the removals of a clear, which publishes them in one event. */
  private clearing: string[] | null = null;

  constructor() {
    super(EVENTS);
  }

  // ---------------------------------------------------------------------------
  // Sources and mappings

  /** The source of this name and version, made on first use. */
  public createSource(name: string, version: string): MeasurementSource {
    if (!name) {
      throw new Error('Source name not provided.');
    }
    if (!version) {
      throw new Error('Source version not provided.');
    }
    const existing = this.getSource(name, version);
    if (existing) {
      return existing;
    }
    const source = Object.freeze({ uid: guid(), name, version });
    this.sources.set(source.uid, source);
    log.info(`New '${name}@${version}' source added.`);
    return source;
  }

  public getSource(name: string, version: string): MeasurementSource | undefined {
    for (const source of this.sources.values()) {
      if (source.name === name && source.version === version) {
        return source;
      }
    }
  }

  public getSourceMappings(name: string, version: string): MeasurementMapping[] | undefined {
    const source = this.getSource(name, version);
    return source ? this.mappings.get(source.uid) : undefined;
  }

  /**
   * Maps an annotation type of a source to measurements. The newest mapping
   * of a type wins, so an extension can replace a mapping of another.
   *
   * @param toMeasurementSchema - called with `{ annotation }`; null or undefined leaves the annotation out
   */
  public addMapping(
    source: MeasurementSource,
    annotationType: string,
    matchingCriteria: unknown,
    toAnnotationSchema: MeasurementMapping['toAnnotationSchema'],
    toMeasurementSchema: MeasurementMapping['toMeasurementSchema']
  ): void {
    if (!this.isSource(source)) {
      throw new Error('Invalid source.');
    }
    if (!matchingCriteria) {
      throw new Error('Matching criteria not provided.');
    }
    if (!annotationType) {
      throw new Error('annotationType not provided.');
    }
    if (!toAnnotationSchema) {
      throw new Error('Mapping function to source schema not provided.');
    }
    if (!toMeasurementSchema) {
      throw new Error('Measurement mapping function not provided.');
    }
    const mappings = this.mappings.get(source.uid) ?? [];
    this.mappings.set(source.uid, [
      ...mappings.filter(mapping => mapping.annotationType !== annotationType),
      { annotationType, matchingCriteria, toAnnotationSchema, toMeasurementSchema },
    ]);
  }

  /** Adds value types for the mappings of an extension; existing ones stay. */
  public addValueType(valueType: Record<string, string>): void {
    if (!valueType || typeof valueType !== 'object') {
      log.warn(`MeasurementService: addValueType: invalid valueType: ${valueType}`);
      return;
    }
    for (const [key, value] of Object.entries(valueType)) {
      VALUE_TYPES[key] ??= value;
    }
  }

  /**
   * Connects the store of a source. From now on the service reads the
   * source's measurements and runs the commands through the provider, and
   * publishes the changes the provider reports. Returns the function that
   * disconnects it.
   */
  public connectSource(source: MeasurementSource, provider: MeasurementSourceProvider): () => void {
    if (!this.isSource(source)) {
      throw new Error('Invalid source.');
    }
    this.connections.get(source.uid)?.disconnect();
    const connection = {
      source,
      provider,
      revisions: new Map<string, Revision>(),
      removedUnsaved: new WeakSet<object>(),
      disconnect: undefined as () => void,
    };
    const unsubscribe = provider.subscribe(change => this.onSourceChange(connection, change));
    connection.disconnect = () => {
      unsubscribe();
      if (this.connections.get(source.uid) === connection) {
        this.connections.delete(source.uid);
      }
    };
    this.connections.set(source.uid, connection);
    return connection.disconnect;
  }

  // ---------------------------------------------------------------------------
  // Reads

  /** Every measurement of the connected sources, hidden ones and every collection included. */
  public getMeasurements(filter?: MeasurementFilter): Measurement[] {
    const measurements: Measurement[] = [];
    for (const connection of this.connections.values()) {
      for (const annotation of connection.provider.getAnnotations()) {
        const measurement = this.read(connection, annotation);
        if (measurement && (!filter || filter.call(this, measurement))) {
          measurements.push(measurement);
        }
      }
    }
    return measurements;
  }

  /**
   * Captures a report selection just before export. Only a confirmed remote
   * store can mark it saved. A later edit, deletion, source replacement or
   * newly added measurement keeps the full selection in the tracking workflow.
   */
  public beginSave(filter: MeasurementFilter) {
    const measurements = this.getMeasurements(filter);
    const sequence = ++this.saveSequence;
    // Each revision belongs to one connection. A UID alone can name a
    // different measurement in another source.
    const selected = new Set(
      measurements.map(({ uid, source }) => {
        const connection = this.connections.get(source.uid);
        const revision = connection.revisions.get(uid) ?? { dirty: false, confirmedSave: 0 };
        connection.revisions.set(uid, revision);
        return revision;
      })
    );
    const confirm = (): boolean => {
      const now = this.getMeasurements(filter);
      if (
        !selected.size ||
        selected.size !== now.length ||
        now.some(({ uid, source }) => {
          const revision = this.connections.get(source.uid)?.revisions.get(uid);
          return !revision || !selected.has(revision) || revision.confirmedSave >= sequence;
        })
      ) {
        return false;
      }
      for (const revision of selected) {
        revision.dirty = false;
        revision.confirmedSave = sequence;
      }
      return true;
    };
    return { measurements, confirm };
  }

  public getMeasurement(measurementUID: string): Measurement | undefined {
    return this.find(measurementUID)?.measurement;
  }

  /**
   * The measurements that a pane lists, in the order of the source, each with
   * `viewport`: how the pane shows it (eligible, eye, visible, wouldDraw).
   * The pane's collections and scope decide; a hidden measurement is listed.
   */
  public getViewportMeasurements(
    viewportId: string,
    filter?: MeasurementFilter
  ): Array<Measurement & { viewport: MeasurementViewportDisplay }> {
    const measurements = [];
    for (const connection of this.connections.values()) {
      for (const { uid, ...display } of connection.provider.listForViewport?.(viewportId) ?? []) {
        const annotation = connection.provider.getAnnotation(uid);
        const measurement = annotation && this.read(connection, annotation);
        if (measurement) {
          const row = { ...measurement, viewport: display };
          if (!filter || filter.call(this, row)) {
            measurements.push(row);
          }
        }
      }
    }
    return measurements;
  }

  // ---------------------------------------------------------------------------
  // Commands. Each runs in the source; its events publish the result.

  /**
   * Changes the label or the finding of a measurement, with undo. Takes the
   * changes, or a measurement with them (`{ ...measurement, label }`).
   * False when nothing changed or the source refused it, as for a locked one.
   */
  public update(measurementUID: string, changes: MeasurementChanges): boolean {
    const found = this.find(measurementUID);
    if (!found || !changes) {
      return false;
    }
    const { connection, measurement } = found;
    const patch: MeasurementChanges = {};
    for (const key of ['label', 'finding', 'findingSites'] as const) {
      if (key in changes && changes[key] !== measurement[key]) {
        patch[key] = changes[key] as never;
      }
    }
    return Object.keys(patch).length ? connection.provider.update(measurementUID, patch) : false;
  }

  /** Deletes a measurement as a user edit, with undo. False when it stays, as when locked. */
  public remove(measurementUID: string): boolean {
    return this.removeMany([measurementUID]).length > 0;
  }

  /**
   * Deletes measurements as one user edit with one undo step. Returns the
   * removed uids; locked and protected ones stay.
   */
  public removeMany(measurementUIDs: string[]): string[] {
    const uids = new Set(measurementUIDs ?? []);
    const measurements = this.getMeasurements(m => uids.has(m.uid));
    const removed = this.removeEach(measurements, undefined);
    if (removed.length) {
      this.deletedIndividually = true;
      if (measurements.length === 1) {
        const [{ source, uid }] = measurements;
        this._broadcastEvent(EVENTS.MEASUREMENT_REMOVED, { source, measurement: uid, uid });
      } else {
        const gone = new Set(removed);
        this._broadcastEvent(EVENTS.MEASUREMENTS_CLEARED, {
          measurements: measurements.filter(m => gone.has(m.uid)),
        });
      }
    }
    return removed;
  }

  /**
   * Deletes the measurements that match the filter, all of them without one,
   * as one user edit with one undo step, and publishes MEASUREMENTS_CLEARED
   * with the removed measurements and `metadata`. Locked and protected
   * measurements stay. The source gets `metadata` too: a tracking context
   * joins the undo step.
   *
   * @returns the uids of the removed measurements
   */
  public clearMeasurements(
    filter?: MeasurementFilter,
    metadata?: Record<string, unknown>
  ): string[] {
    const measurements = this.getMeasurements(filter);
    const removed = this.removeEach(measurements, metadata);
    if (removed.length) {
      const gone = new Set(removed);
      this._broadcastEvent(EVENTS.MEASUREMENTS_CLEARED, {
        measurements: measurements.filter(m => gone.has(m.uid)),
        ...metadata,
      });
    }
    return removed;
  }

  public setMeasurementSelected(measurementUID: string, selected: boolean): void {
    this.find(measurementUID)?.connection.provider.setSelected(measurementUID, selected);
  }

  /** Locks an unlocked measurement and unlocks a locked one, with undo. */
  public toggleLockMeasurement(measurementUID: string): boolean {
    const found = this.find(measurementUID);
    if (!found) {
      return false;
    }
    const { connection, measurement } = found;
    return connection.provider.setLocked(measurementUID, !measurement.isLocked);
  }

  /** Sets the shared eye of a measurement; without `visibility` it flips it. */
  public toggleVisibilityMeasurement(measurementUID: string, visibility?: boolean): boolean {
    const found = this.find(measurementUID);
    if (!found) {
      return false;
    }
    const { connection, measurement } = found;
    const next = visibility ?? !measurement.isVisible;
    return next === measurement.isVisible
      ? false
      : connection.provider.setVisible([measurementUID], next);
  }

  /** Sets the shared eye of each measurement; without `visibility` each one flips. */
  public toggleVisibilityMeasurementMany(measurementUIDs: string[], visibility?: boolean): boolean {
    if (visibility === undefined) {
      return measurementUIDs
        .map(uid => this.toggleVisibilityMeasurement(uid))
        .reduce((changed, next) => changed || next, false);
    }
    const uids = new Set(measurementUIDs);
    let changed = false;
    for (const [connection, measurements] of this.bySource(
      this.getMeasurements(m => uids.has(m.uid) && m.isVisible !== visibility)
    )) {
      changed =
        connection.provider.setVisible(
          measurements.map(m => m.uid),
          visibility
        ) || changed;
    }
    return changed;
  }

  /** Asks the viewer to show a measurement. */
  public jumpToMeasurement(viewportId: string, measurementUID: string): void {
    const measurement = this.getMeasurement(measurementUID);
    if (!measurement) {
      log.warn(`No measurement uid, or unable to find by uid.`);
      return;
    }
    this._broadcastEvent(EVENTS.JUMP_TO_MEASUREMENT, { viewportId, measurement });
  }

  /** Whether a user deleted single measurements since the last clear. */
  public getIsMeasurementDeletedIndividually = (): boolean => this.deletedIndividually;

  public setIsMeasurementDeletedIndividually = (isDeletedIndividually: boolean): void => {
    this.deletedIndividually = !!isDeletedIndividually;
  };

  /**
   * Ends the session of the mode: every measurement leaves its source,
   * protected ones too, without undo, and MEASUREMENTS_CLEARED publishes
   * them. To keep measurements for later, save them on mode exit and restore
   * them on mode enter.
   */
  public onModeExit(): void {
    const measurements = this.getMeasurements();
    this.collect(() => {
      for (const [connection, items] of this.bySource(measurements)) {
        connection.provider.unload(items.map(m => m.uid));
      }
    });
    for (const connection of this.connections.values()) {
      connection.revisions.clear();
      connection.removedUnsaved = new WeakSet();
    }
    this.deletedIndividually = false;
    if (measurements.length) {
      this._broadcastEvent(EVENTS.MEASUREMENTS_CLEARED, { measurements });
    }
  }

  // ---------------------------------------------------------------------------
  // Internals

  private isSource(source: MeasurementSource | undefined): boolean {
    return !!source && this.sources.get(source.uid) === source;
  }

  private find(measurementUID: string) {
    if (!measurementUID) {
      return;
    }
    for (const connection of this.connections.values()) {
      const annotation = connection.provider.getAnnotation(measurementUID);
      const measurement = annotation && this.read(connection, annotation);
      if (measurement) {
        return { connection, measurement };
      }
    }
  }

  private bySource(measurements: Measurement[]): Map<Connection, Measurement[]> {
    const groups = new Map<Connection, Measurement[]>();
    for (const measurement of measurements) {
      const connection = this.connections.get(measurement.source.uid);
      if (connection) {
        groups.set(connection, [...(groups.get(connection) ?? []), measurement]);
      }
    }
    return groups;
  }

  /** Removes as one user edit; the per-item events stay inside. */
  private removeEach(
    measurements: Measurement[],
    metadata: Record<string, unknown> | undefined
  ): string[] {
    if (!measurements.length) {
      return [];
    }
    const reported: string[] = [];
    const removed = this.collect(() => {
      for (const [connection, items] of this.bySource(measurements)) {
        reported.push(
          ...(connection.provider.remove(
            items.map(m => m.uid),
            metadata
          ) ?? [])
        );
      }
    });
    const gone = new Set([...removed, ...reported]);
    return measurements.filter(m => gone.has(m.uid)).map(m => m.uid);
  }

  /** Runs a removal and returns what it removed; the removal events stay inside. */
  private collect(run: () => void): string[] {
    const outer = this.clearing;
    const removed: string[] = [];
    this.clearing = removed;
    try {
      run();
    } finally {
      this.clearing = outer;
      outer?.push(...removed);
    }
    return removed;
  }

  private onSourceChange(connection: Connection, change: MeasurementSourceChange): void {
    const { source, provider, revisions } = connection;

    if (change.type === 'removed') {
      for (const uid of change.uids) {
        const revision = revisions.get(uid);
        if (revision?.dirty && typeof revision.annotation === 'object') {
          connection.removedUnsaved.add(revision.annotation);
        }
        revisions.delete(uid);
        if (this.clearing) {
          this.clearing.push(uid);
          continue;
        }
        if (change.gesture) {
          this.deletedIndividually = true;
        }
        this._broadcastEvent(EVENTS.MEASUREMENT_REMOVED, { source, measurement: uid, uid });
      }
      return;
    }

    const event =
      change.type === 'updated'
        ? EVENTS.MEASUREMENT_UPDATED
        : change.origin === 'completed'
          ? EVENTS.MEASUREMENT_ADDED
          : change.origin === 'import'
            ? EVENTS.RAW_MEASUREMENT_ADDED
            : EVENTS.MEASUREMENT_UPDATED;
    const edits =
      (change.type === 'updated' && change.edited) ||
      (change.type === 'added' && change.origin === 'completed');

    for (const uid of change.uids) {
      const annotation = provider.getAnnotation(uid);
      if (!annotation) {
        continue;
      }
      if (edits || change.type === 'added') {
        const restored =
          typeof annotation === 'object' && connection.removedUnsaved.delete(annotation);
        revisions.set(uid, { annotation, dirty: edits || restored, confirmedSave: 0 });
      }
      const measurement = this.read(connection, annotation);
      if (measurement) {
        this._broadcastEvent(event, { source, measurement, notYetUpdatedAtSource: false });
      }
    }
  }

  /** Maps one stored annotation, with the state its source keeps for it. */
  private read(
    { source, provider, revisions }: Connection,
    annotation: unknown
  ): Measurement | undefined {
    const state = provider.describe(annotation);
    if (!state?.uid) {
      return;
    }
    const mapping = this.mappings
      .get(source.uid)
      ?.find(item => item.annotationType === state.annotationType);
    let mapped: Record<string, unknown> | null | undefined;
    let unmapped = !mapping;

    if (mapping) {
      try {
        mapped = mapping.toMeasurementSchema({ annotation });
      } catch (error) {
        log.warn(
          `MeasurementService: no measurement for ${state.annotationType} ${state.uid}`,
          error
        );
        unmapped = true;
      }
      if (!unmapped && !mapped) {
        return;
      }
    }

    const fields = unmapped ? unmappedFields(state) : mapped;
    return {
      ...fields,
      uid: state.uid,
      toolName: (fields.toolName as string) ?? state.annotationType,
      collectionId: state.collectionId,
      label: state.label ?? (fields.label as string),
      finding: state.finding,
      findingSites: state.findingSites,
      site: state.findingSites?.[0],
      predecessorImageId: state.predecessorImageId,
      isLocked: state.isLocked,
      isReadOnly: state.isReadOnly,
      isVisible: state.isVisible,
      isSelected: state.isSelected,
      isDirty: revisions.get(state.uid)?.dirty ?? false,
      source,
    } as Measurement;
  }
}

/** A row for an annotation that no mapping could read. */
function unmappedFields(state: MeasurementState): Record<string, unknown> {
  const { referencedImageId, FrameOfReferenceUID, metadata } = state;
  const instance = referencedImageId
    ? DicomMetadataStore.getInstanceByImageId(referencedImageId)
    : undefined;
  return {
    toolName: state.annotationType,
    metadata,
    referencedImageId,
    FrameOfReferenceUID,
    SOPInstanceUID: instance?.SOPInstanceUID,
    referenceStudyUID: instance?.StudyInstanceUID,
    referenceSeriesUID: instance?.SeriesInstanceUID,
    displaySetInstanceUID: metadata?.displaySetId,
    isUnmapped: true,
    statusTooltip: UNMAPPED_TOOLTIP,
  };
}

export default MeasurementService;
export { EVENTS, VALUE_TYPES };
