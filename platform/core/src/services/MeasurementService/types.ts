/**
 * The types of the measurement service. The service keeps no measurements:
 * a source (the Cornerstone annotation store in OHIF) holds them, and the
 * service reads them through the source's provider and maps them for the UI.
 */

/** A coded finding or finding site, as an SR carries it. */
export type MeasurementCode = {
  CodeValue?: string;
  CodingSchemeDesignator?: string;
  CodeMeaning?: string;
  ref?: string;
  text?: string;
  type?: string;
  style?: Record<string, unknown>;
  [key: string]: unknown;
};

export type MeasurementDisplayText = {
  primary: string[];
  secondary: string[];
};

export type MeasurementReport = {
  columns: string[];
  values: unknown[];
};

/**
 * One measurement as the UI reads it: what the mapping of its annotation type
 * made, and the state that the source keeps for it. A new object on each
 * read; changing it changes nothing. Change a measurement with the commands
 * of the service.
 */
export type Measurement = {
  /** The annotation UID. */
  uid: string;
  toolName: string;
  /** The collection that owns the annotation in the source. */
  collectionId?: string;
  label?: string;
  finding?: MeasurementCode;
  findingSites?: MeasurementCode[];
  /** The first finding site. */
  site?: MeasurementCode;
  /** The stored instance a save extends. */
  predecessorImageId?: string;
  /** The effective user lock, a lock of its collection included. */
  isLocked: boolean;
  /** Protected by the application: no user edit, lock or delete. */
  isReadOnly: boolean;
  /** The measurement's own shared eye. A pane can still hide it. */
  isVisible: boolean;
  isSelected: boolean;
  /** Drawn or edited since it entered the source. A delete and its undo keep this. */
  isDirty: boolean;
  /** No mapping could read it. */
  isUnmapped?: boolean;
  statusTooltip?: string;
  source: MeasurementSource;

  SOPInstanceUID?: string;
  FrameOfReferenceUID?: string;
  referenceStudyUID?: string;
  referenceSeriesUID?: string;
  referencedImageId?: string;
  frameNumber?: number;
  displaySetInstanceUID?: string;
  /** The annotation metadata: a Cornerstone view reference of the measurement. */
  metadata?: Record<string, unknown>;
  points?: unknown;
  textBox?: unknown;
  type?: string;
  displayText?: MeasurementDisplayText;
  /** The current results of the measurement, as the source reads them. */
  results?: readonly Record<string, unknown>[];
  getReport?: () => MeasurementReport;
  [key: string]: unknown;
};

export type MeasurementFilter = (measurement: Measurement) => boolean;

export type MeasurementSource = Readonly<{
  uid: string;
  name: string;
  version: string;
}>;

/**
 * The state of a stored annotation that the UI needs and that lives in the
 * source, not in the mapping of its annotation type.
 */
export type MeasurementState = {
  uid: string;
  /** Selects the mapping, the tool name for Cornerstone. */
  annotationType: string;
  collectionId?: string;
  label?: string;
  finding?: MeasurementCode;
  findingSites?: MeasurementCode[];
  predecessorImageId?: string;
  isLocked: boolean;
  isReadOnly: boolean;
  isVisible: boolean;
  isSelected: boolean;
  referencedImageId?: string;
  FrameOfReferenceUID?: string;
  metadata?: Record<string, unknown>;
};

/** How one pane shows a measurement, as the source decides it. */
export type MeasurementViewportDisplay = {
  /** The pane lists the measurement: its collection and scope admit it. */
  eligible: boolean;
  /** The measurement's own eye in this pane. */
  eye: boolean;
  /** Shown after the eyes of its owners and the rules of the pane. */
  visible: boolean;
  /** Drawn on the slice the pane shows now. */
  wouldDraw: boolean;
  /** `edit` or `view`: what the pane allows. */
  mode?: string;
  position?: string;
  reason?: string;
};

export type MeasurementViewportRow = MeasurementViewportDisplay & { uid: string };

/** The fields of a measurement that `update` changes. */
export type MeasurementChanges = {
  label?: string;
  finding?: MeasurementCode | null;
  findingSites?: MeasurementCode[] | null;
};

/**
 * A change of the source: the provider reports every change of its stored
 * annotations, whoever made it.
 *
 * - `added` with `origin: 'drawing'`: a user started a drawing.
 * - `added` with `origin: 'completed'`: a user finished a drawing.
 * - `added` with `origin: 'import'`: annotations arrived complete, from a
 *   report, a restore or an undo. The undo of a delete puts the same annotation
 *   object back, and its unsaved state comes back with it.
 * - `updated` with `edited`: the geometry, the label or the finding changed.
 *   Without it, only results, selection, locks or the eye changed.
 * - `removed` with `gesture`: a user removed it in a pane.
 */
export type MeasurementSourceChange =
  | { type: 'added'; uids: string[]; origin: 'drawing' | 'completed' | 'import' }
  | { type: 'updated'; uids: string[]; edited?: boolean }
  | { type: 'removed'; uids: string[]; gesture?: boolean };

/**
 * What a source gives the measurement service: reads of its stored
 * annotations, the user commands, and its changes. The service never copies
 * an annotation: each read goes through the provider.
 */
export interface MeasurementSourceProvider {
  /** Every stored annotation that is a measurement: every collection, hidden ones included. */
  getAnnotations(): unknown[];
  getAnnotation(uid: string): unknown | undefined;
  describe(annotation: unknown): MeasurementState;
  /** The measurements that a pane lists, with how the pane shows each. */
  listForViewport?(viewportId: string): MeasurementViewportRow[];

  /**
   * User deletes, one undo step for all. Locked and protected ones stay.
   * `metadata` is what the caller of `clearMeasurements` passed, such as a
   * tracking context to restore with the undo. Returns the removed uids.
   */
  remove(uids: string[], metadata?: Record<string, unknown>): string[];
  /** A user edit of the label or the finding, with undo. */
  update(uid: string, changes: MeasurementChanges): boolean;
  setLocked(uid: string, locked: boolean): boolean;
  /** The shared eye of each measurement. */
  setVisible(uids: string[], visible: boolean): boolean;
  setSelected(uid: string, selected: boolean): void;
  /** Teardown: the measurements leave the source, protected ones too, without undo. */
  unload(uids: string[]): void;

  /** Reports each change; returns the function that stops it. */
  subscribe(listener: (change: MeasurementSourceChange) => void): () => void;
}

export type MeasurementMapping = {
  annotationType: string;
  matchingCriteria: unknown;
  toAnnotationSchema: (...args: unknown[]) => unknown;
  /** Called with `{ annotation }`, the stored annotation. Null or undefined skips it. */
  toMeasurementSchema: (detail: {
    annotation: unknown;
  }) => Record<string, unknown> | null | undefined;
};
