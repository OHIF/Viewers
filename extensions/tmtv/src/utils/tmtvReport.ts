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

/** The statistics that the report gives in mL and SUV·mL, as its totals. */
const SIZES = ['volume', 'lesionGlycolysis'];
/** How many of a unit of volume make one mL. */
const PER_ML: Record<string, number> = { 'mm³': 1000, mL: 1 };

/**
 * A statistic in the unit of its column. The columns name no unit, so a size
 * that is no volume (a number of voxels, of images without a size in mm) and a
 * value of images in different units have none, and are left out.
 */
function reportedValue(name: string, stat: NamedStat | undefined): unknown {
  const value = stat?.value;
  if (stat?.unit === 'unknown') {
    return undefined;
  }
  if (!SIZES.includes(name) || typeof value !== 'number') {
    return value;
  }
  const perML = PER_ML[stat.unit?.split('·')[0] ?? ''];
  return perML ? value / perML : undefined;
}

/**
 * The row of a segmentation in the TMTV report: its id and label, each
 * statistic of its first segment by name, and the patient and the study of
 * the images that it was drawn on. A statistic is its value, a volume in mL; a
 * point is the list of its coordinates.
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
    row[name] = reportedValue(name, stat);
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
