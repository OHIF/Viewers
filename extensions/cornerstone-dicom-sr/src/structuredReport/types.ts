/** A naturalized DICOM SR content item. */
export type ContentItem = Record<string, any>;

/** A coded concept, as the report stores it. */
export type CodedConcept = {
  CodeValue?: string;
  CodingSchemeDesignator?: string;
  CodeMeaning?: string;
};

/**
 * One numeric value of a finding, as reported. `values` holds the
 * `NumericValue` entries unchanged: more than one for a multi-channel value,
 * none for a measurement the report marks as not available.
 */
export type ReportedValue = {
  name?: string;
  concept?: CodedConcept;
  values: (number | string)[];
  unit?: CodedConcept;
};

/** The geometry of a finding: one SCOORD or SCOORD3D content item. */
export type FindingCoordinates = {
  ValueType: 'SCOORD' | 'SCOORD3D';
  GraphicType: string;
  GraphicData: ArrayLike<number> | unknown;
  /** SCOORD: the image the coordinates are on. */
  ReferencedSOPSequence?: ContentItem;
  /** SCOORD3D: the frame of reference of the coordinates (a UID). */
  ReferencedFrameOfReferenceSequence?: string;
};

/**
 * Where a finding shows: what it references, the display set that holds it,
 * and why it shows nowhere.
 *
 * - `shown`: its annotation is in the report's collection, on a place.
 * - `pending`: what it references is not in the catalog yet; a placeholder
 *   annotation keeps it in the collection.
 * - `unrenderable`: it has no geometry, or a reference the viewer cannot
 *   place; a placeholder annotation keeps it in the collection.
 */
export type FindingStatus = 'shown' | 'pending' | 'unrenderable';

export type StructuredReportFinding = {
  /** The position of the finding in the report, from 0. */
  index: number;
  /** Absent when the report gives none: a finding is never given one. */
  TrackingUniqueIdentifier?: string;
  TrackingIdentifier?: string;
  /** The measurement groups of the finding, as stored, in report order. */
  measurementGroups: ContentItem[];
  coords: FindingCoordinates[];
  /** The numeric values, as reported. */
  reportedValues: ReportedValue[];
  /** Short lines for display: the reported values with their units, and the labels. */
  labels: { label: string; value: string }[];
  graphicType?: string;
  graphicCode?: string;
  pointsLength?: number;
  is3DMeasurement: boolean;

  status: FindingStatus;
  /** Why the finding is `pending` or `unrenderable`. */
  reason?: string;
  /** The annotation of the finding in the report's collection. */
  annotationUID?: string;
  /** True when the annotation is an editable tool annotation, not a display of the report. */
  isNative?: boolean;
  /** The display set the finding is drawn on (not set for a frame of reference only). */
  displaySetInstanceUID?: string;
  imageId?: string;
  ReferencedSOPInstanceUID?: string;
  /** The referenced frame, from 1. */
  frameNumber?: number;
  /** Every frame that the reference lists. */
  frameNumbers?: number[];
  FrameOfReferenceUID?: string;
  dimensionGroupNumber?: number;
  /** A Cornerstone view reference that shows the finding. */
  viewReference?: Record<string, unknown>;
};

export type ReferencedImage = {
  ReferencedSOPClassUID: string;
  ReferencedSOPInstanceUID: string;
};

/**
 * The parts of a measurement group that a save can change one at a time.
 * `other` is everything that the viewer neither reads nor writes, which a
 * save always keeps as stored: qualitative evaluations, methods, derivations
 * and the content of other vendors.
 */
export type ContentCategory =
  | 'trackingIdentifier'
  | 'trackingUID'
  | 'finding'
  | 'findingSites'
  | 'measurement'
  | 'label'
  | 'textPosition'
  | 'other';

/**
 * What a save writes of a finding's annotation, as text to compare, by part.
 * A part that is the same as at load is written as the report stored it.
 */
export type FindingFingerprint = {
  /** The image, or the frame of reference, that the annotation is on. */
  placement: string;
  /** The coordinates that the writer gives the annotation. */
  geometry: string;
  textPosition: string;
  trackingIdentifier: string;
  label: string;
  finding: string;
  findingSites: string;
};

/** The sequence of a report's header that lists one of its evidence instances. */
export type EvidenceSequenceName =
  | 'CurrentRequestedProcedureEvidenceSequence'
  | 'PertinentOtherEvidenceSequence';

/** One SOP instance of a report's evidence, with its study and series, as stored. */
export type EvidenceEntry = {
  sequence: EvidenceSequenceName;
  StudyInstanceUID: string;
  /** The series item, without its SOP list. */
  series: ContentItem;
  /** The SOP item, as stored. */
  sop: ContentItem;
};

/** The report that a finding was loaded from. */
export type SourceReport = {
  StudyInstanceUID: string;
  SeriesInstanceUID: string;
  SOPInstanceUID: string;
  SOPClassUID: string;
  /**
   * The context items of the report's root, as stored and in order: its
   * language, its observers, the procedure and subject of its observations,
   * its time point, the procedures it reports and any other modifier.
   */
  context: ContentItem[];
  /**
   * The content items of the report's root that the viewer neither reads nor
   * writes, as stored: a report-level qualitative evaluation container, derived
   * measurements. Not the image library and the measurements, which every
   * saved report writes itself.
   */
  content: ContentItem[];
  /**
   * The items of the report's Imaging Measurements container that are not
   * measurement groups, as stored: the modifiers of every observation in it,
   * such as an algorithm identification, and content the viewer does not read.
   */
  measurementsContent: ContentItem[];
  /** The evidence entries of the instances that `content` and `measurementsContent` reference. */
  evidence: EvidenceEntry[];
  /** The image library entries of the instances that `content` and `measurementsContent` reference. */
  imageLibrary: ContentItem[];
};

/**
 * A finding of a loaded report, kept on its annotation (`data.storedFinding`)
 * so that a save writes it as the report stored it, and changes only the
 * parts of it that were edited. Plain values only: it survives any copy of
 * the annotation.
 */
export type StoredFinding = {
  /** The measurement groups of the finding, as stored. */
  measurementGroups: ContentItem[];
  /** What a save would write of the annotation as loaded. */
  fingerprint: FindingFingerprint;
  report: SourceReport;
  /** The evidence entries of the instances that the measurement groups reference. */
  evidence: EvidenceEntry[];
  /** The image library entries of the instances that the measurement groups reference. */
  imageLibrary: ContentItem[];
};

export type ParsedMeasurementReport = {
  findings: StructuredReportFinding[];
  referencedImages: ReferencedImage[];
};
