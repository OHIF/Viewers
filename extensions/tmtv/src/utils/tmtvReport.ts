type DisplaySetLookup = Pick<AppTypes.DisplaySetService, 'getDisplaySetByUID'>;

type Instance = Record<string, unknown> & {
  Modality?: string;
  PatientID?: string;
  PatientName?: unknown;
  StudyInstanceUID?: string;
  SeriesInstanceUID?: string;
  StudyDate?: string;
};

/** A segmentation as the TMTV report reads it: Cornerstone's record. */
export type ReportedSegmentation = {
  segmentationId: string;
  label?: string;
  source?: { displaySetId?: string; referencedImageId?: string };
  segments?: Record<number, { cachedStats?: Record<string, unknown> } | undefined>;
  representationData?: {
    Labelmap?: {
      referencedImageIds?: string[];
      primaryLabelmapId?: string;
      labelmaps?: Record<string, { referencedImageIds?: string[] } | undefined>;
    };
  };
};

export type ReportContext = {
  displaySetService: DisplaySetLookup;
  /** The naturalized instance of an image id. */
  getInstance: (imageId: string) => Instance | undefined;
  formatPatientName: (name: unknown) => string;
};

/** The statistic that a segment's cachedStats keeps under a name. */
type NamedStat = { value?: unknown; unit?: string };

export type TmtvReport = {
  rows: Record<string, Record<string, unknown>>;
  tmtv: number;
  tlg?: number;
};

/**
 * Select the first segment of each lesion on exactly this PET series. A
 * newly created empty labelmap contributes nothing. A nonempty mask with
 * pending statistics holds up the entire report, including its totals.
 */
export function getReportMasks(
  segmentations: ReportedSegmentation[],
  sourceId: string,
  hasVoxels: (segmentationId: string) => boolean
): ReportedSegmentation[] | undefined {
  const masks: ReportedSegmentation[] = [];
  for (const mask of segmentations) {
    if (
      mask.source?.displaySetId !== sourceId ||
      !mask.representationData?.Labelmap ||
      !mask.segments?.[1]
    ) {
      continue;
    }
    const stats = mask.segments[1].cachedStats?.namedStats as Record<string, NamedStat> | undefined;
    if (!stats?.count?.value) {
      if (hasVoxels(mask.segmentationId)) {
        return;
      }
      continue;
    }
    masks.push(mask);
  }
  return masks;
}

/** The display set that a segmentation was drawn on, or loaded over. */
function sourceDisplaySetOf(
  segmentation: ReportedSegmentation,
  displaySetService: DisplaySetLookup
): AppTypes.DisplaySet | undefined {
  const displaySetId = segmentation.source?.displaySetId;
  return typeof displaySetId === 'string'
    ? displaySetService.getDisplaySetByUID(displaySetId)
    : undefined;
}

/** The first image that a segmentation was drawn on. */
export function getReferencedImageId(
  segmentation: ReportedSegmentation,
  displaySetService: DisplaySetLookup
): string | undefined {
  const labelmap = segmentation.representationData?.Labelmap;
  const layer = labelmap?.labelmaps?.[labelmap.primaryLabelmapId ?? ''];
  return (
    sourceDisplaySetOf(segmentation, displaySetService)?.imageIds?.[0] ??
    segmentation.source?.referencedImageId ??
    layer?.referencedImageIds?.[0] ??
    labelmap?.referencedImageIds?.[0]
  );
}

/**
 * The row of a segmentation in the TMTV report: its id and label, each
 * statistic of its first segment by name, and the patient and the study of
 * the images that it was drawn on. A statistic is its value; a point is the
 * list of its coordinates.
 */
export function buildSegmentationReport(
  segmentation: ReportedSegmentation,
  { displaySetService, getInstance, formatPatientName }: ReportContext
): Record<string, unknown> {
  const row: Record<string, unknown> = {
    id: segmentation.segmentationId,
    label: segmentation.label,
  };

  const namedStats = segmentation.segments?.[1]?.cachedStats?.namedStats as
    | Record<string, NamedStat | undefined>
    | undefined;
  for (const [name, stat] of Object.entries(namedStats ?? {})) {
    // The native aggregate is expressed in mL and SUV·mL. Native
    // per-lesion volumes can be in mm³ (1 mL = 1000 mm³).
    const value = stat?.value;
    const inCubicMillimeters =
      (name === 'volume' || name === 'lesionGlycolysis') && stat?.unit?.split('·')[0] === 'mm³';
    row[name] = inCubicMillimeters && typeof value === 'number' ? value / 1000 : value;
  }

  const imageId = getReferencedImageId(segmentation, displaySetService);
  const instance = imageId ? getInstance(imageId) : undefined;
  if (!instance) {
    return row;
  }
  return {
    ...row,
    PatientID: instance.PatientID ?? '000000',
    PatientName: formatPatientName(instance.PatientName),
    StudyInstanceUID: instance.StudyInstanceUID,
    SeriesInstanceUID: instance.SeriesInstanceUID,
    StudyDate: instance.StudyDate,
  };
}
