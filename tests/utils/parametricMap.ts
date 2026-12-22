import type { Locator, Page } from '@playwright/test';
import { expect } from 'playwright-test-coverage';
// dcmjs is not a root dependency: it resolves to the hoisted copy that the
// extensions use, as in the SEG and SR specs.
import dcmjs from 'dcmjs';

import { waitForViewportsRendered } from './waitForViewportsRendered';

/**
 * A local parametric map study for the specs: a synthetic MR of four axial
 * slices and a float Parametric Map over it, written as Part 10 files and
 * loaded through the local file data source (`/localbasic`), so the specs need
 * no server and know every stored and real-world value.
 *
 * - The MR is 32 x 32 pixels of 8 mm at z = 0, 5, 10 and 15 mm, all of value
 *   {@link SOURCE_PIXEL_VALUE} with a window that shows it mid gray.
 * - The map has one frame per MR slice, in reverse z order. Its frames 1 and 3
 *   name only their MR image (DerivationImageSequence), 2 and 4 only their
 *   position: the load must place a frame both ways.
 * - Each frame has four quadrants of stored values; the Real World Value
 *   Mapping (slope {@link RWV_SLOPE}, intercept {@link RWV_INTERCEPT}) gives
 *   real-world values of `QUADRANT_VALUES[quadrant] + 0.1 * slice`: the value
 *   names the slice that it belongs to.
 *
 * Not re-exported from `./utils`; import it from `./utils/parametricMap`.
 */

export const IMAGE_SIZE = 32;
export const SLICE_COUNT = 4;
export const PIXEL_SPACING = 8;
export const SLICE_SPACING = 5;
export const SOURCE_PIXEL_VALUE = 600;
export const RWV_SLOPE = 0.002;
export const RWV_INTERCEPT = -0.2;
/** The real-world value of each quadrant of the map on slice 0. */
export const QUADRANT_VALUES = { topLeft: 0, topRight: 1, bottomLeft: 2, bottomRight: 4 } as const;
export type Quadrant = keyof typeof QUADRANT_VALUES;
export const QUADRANTS = Object.keys(QUADRANT_VALUES) as Quadrant[];
/** The real-world value that each slice adds. */
export const SLICE_STEP = 0.1;
export const ADC_UNITS = {
  CodeValue: '10-3.mm2/s',
  CodingSchemeDesignator: 'UCUM',
  CodeMeaning: '10^-3 square millimeter per second',
};

const MR_IMAGE_STORAGE = '1.2.840.10008.5.1.4.1.1.4';
const PARAMETRIC_MAP_STORAGE = '1.2.840.10008.5.1.4.1.1.30';
const EXPLICIT_VR_LITTLE_ENDIAN = '1.2.840.10008.1.2.1';
// UIDs are digits: a DICOM writer drops anything else.
const UID_ROOT = '2.25.271828182845904523536028747135266249';

/** A DICOM file for `setInputFiles`. */
export type DicomFile = { name: string; mimeType: string; buffer: Buffer };

export type ParametricMapStudy = {
  studyInstanceUID: string;
  frameOfReferenceUID: string;
  source: {
    seriesInstanceUID: string;
    seriesDescription: string;
    /** The SOP instance UID of each MR slice, by slice (z) order. */
    sopInstanceUIDs: string[];
  };
  map: {
    seriesInstanceUID: string;
    seriesDescription: string;
    sopInstanceUID: string;
    rows: number;
    columns: number;
  };
  /** The MR files, then the map file. */
  files: DicomFile[];
  /** The name of the map file. */
  mapFileName: string;
};

/** The real-world value of the map in a quadrant of a slice. */
export function expectedValue(slice: number, quadrant: Quadrant): number {
  return QUADRANT_VALUES[quadrant] + SLICE_STEP * slice;
}

/** The stored value of the map that maps to {@link expectedValue}. */
function storedValue(slice: number, quadrant: Quadrant): number {
  return Math.round((expectedValue(slice, quadrant) - RWV_INTERCEPT) / RWV_SLOPE);
}

/** The quadrant of the pixel at `row`, `column` of a slice of `size` x `size`. */
export function quadrantOf(row: number, column: number, size = IMAGE_SIZE): Quadrant {
  const top = row < size / 2;
  const left = column < size / 2;
  return top ? (left ? 'topLeft' : 'topRight') : left ? 'bottomLeft' : 'bottomRight';
}

/**
 * The patient position of the center of a quadrant of a slice: the point a
 * spec reads the value at, far from the quadrant edges.
 */
export function quadrantCenter(slice: number, quadrant: Quadrant): [number, number, number] {
  const quarter = (IMAGE_SIZE / 4) * PIXEL_SPACING;
  const half = (IMAGE_SIZE / 2) * PIXEL_SPACING;
  const x = quadrant === 'topLeft' || quadrant === 'bottomLeft' ? quarter : half + quarter;
  const y = quadrant === 'topLeft' || quadrant === 'topRight' ? quarter : half + quarter;
  // The image position is the center of the first pixel.
  return [x - PIXEL_SPACING / 2, y - PIXEL_SPACING / 2, slice * SLICE_SPACING];
}

function toPart10(dataset: Record<string, unknown>): Buffer {
  const { DicomDict, DicomMetaDictionary } = dcmjs.data;
  const meta = {
    FileMetaInformationVersion: new Uint8Array([0, 1]).buffer,
    MediaStorageSOPClassUID: dataset.SOPClassUID,
    MediaStorageSOPInstanceUID: dataset.SOPInstanceUID,
    TransferSyntaxUID: EXPLICIT_VR_LITTLE_ENDIAN,
    ImplementationClassUID: `${UID_ROOT}.99`,
  };
  const dict = new DicomDict(DicomMetaDictionary.denaturalizeDataset(meta));
  dict.dict = DicomMetaDictionary.denaturalizeDataset(dataset);
  return Buffer.from(dict.write());
}

export type ParametricMapStudyOptions = {
  /**
   * A distinct number per study, so that two studies of one page do not share
   * UIDs. Defaults to 1.
   */
  id?: number;
  /**
   * The size of the map. A map on another grid than the MR is refused at its
   * load: it is not resampled.
   */
  mapSize?: number;
};

/** Writes the MR and the map of a parametric map study. */
export function buildParametricMapStudy({
  id = 1,
  mapSize = IMAGE_SIZE,
}: ParametricMapStudyOptions = {}): ParametricMapStudy {
  const root = `${UID_ROOT}.${id}`;
  const studyInstanceUID = `${root}.1`;
  const frameOfReferenceUID = `${root}.2`;
  const sourceSeriesUID = `${root}.3`;
  const mapSeriesUID = `${root}.4`;
  const mapSopUID = `${root}.4.1`;
  const sopInstanceUIDs = Array.from(
    { length: SLICE_COUNT },
    (_, slice) => `${root}.3.${slice + 1}`
  );
  const orientation = [1, 0, 0, 0, 1, 0];
  const positionOf = (slice: number) => [0, 0, slice * SLICE_SPACING];
  const common = {
    PatientName: 'Parametric^Map',
    PatientID: `PMAP-${id}`,
    PatientBirthDate: '19700101',
    PatientSex: 'O',
    StudyInstanceUID: studyInstanceUID,
    StudyDate: '20261221',
    StudyTime: '120000',
    StudyID: `${id}`,
    AccessionNumber: `PMAP${id}`,
    StudyDescription: 'Parametric map fixture',
    FrameOfReferenceUID: frameOfReferenceUID,
    PositionReferenceIndicator: '',
  };

  const sourceDescription = 'MR source';
  const sourceFiles = sopInstanceUIDs.map((SOPInstanceUID, slice) =>
    toPart10({
      ...common,
      SOPClassUID: MR_IMAGE_STORAGE,
      SOPInstanceUID,
      Modality: 'MR',
      SeriesInstanceUID: sourceSeriesUID,
      SeriesNumber: 1,
      SeriesDescription: sourceDescription,
      // The display order is the reverse of the z order.
      InstanceNumber: SLICE_COUNT - slice,
      ImageType: ['ORIGINAL', 'PRIMARY'],
      ImagePositionPatient: positionOf(slice),
      ImageOrientationPatient: orientation,
      PixelSpacing: [PIXEL_SPACING, PIXEL_SPACING],
      SliceThickness: SLICE_SPACING,
      SpacingBetweenSlices: SLICE_SPACING,
      SliceLocation: slice * SLICE_SPACING,
      Rows: IMAGE_SIZE,
      Columns: IMAGE_SIZE,
      SamplesPerPixel: 1,
      PhotometricInterpretation: 'MONOCHROME2',
      BitsAllocated: 16,
      BitsStored: 16,
      HighBit: 15,
      PixelRepresentation: 0,
      WindowCenter: SOURCE_PIXEL_VALUE,
      WindowWidth: SOURCE_PIXEL_VALUE * 2,
      PixelData: [new Uint16Array(IMAGE_SIZE * IMAGE_SIZE).fill(SOURCE_PIXEL_VALUE).buffer],
      _vrMap: { PixelData: 'OW' },
    })
  );

  // One frame per MR slice, in reverse z order.
  const frameSlices = Array.from({ length: SLICE_COUNT }, (_, frame) => SLICE_COUNT - 1 - frame);
  const frameLength = mapSize * mapSize;
  const stored = new Float32Array(frameLength * frameSlices.length);
  frameSlices.forEach((slice, frame) => {
    for (let row = 0; row < mapSize; row++) {
      for (let column = 0; column < mapSize; column++) {
        stored[frame * frameLength + row * mapSize + column] = storedValue(
          slice,
          quadrantOf(row, column, mapSize)
        );
      }
    }
  });
  const mapDescription = 'ADC map';
  const mapFile = toPart10({
    ...common,
    SOPClassUID: PARAMETRIC_MAP_STORAGE,
    SOPInstanceUID: mapSopUID,
    Modality: 'MR',
    SeriesInstanceUID: mapSeriesUID,
    SeriesNumber: 100,
    SeriesDescription: mapDescription,
    InstanceNumber: 1,
    ImageType: ['DERIVED', 'PRIMARY'],
    ContentLabel: 'ADC',
    ContentDescription: 'Apparent diffusion coefficient',
    ContentDate: '20261221',
    ContentTime: '120000',
    Manufacturer: 'OHIF',
    Rows: mapSize,
    Columns: mapSize,
    NumberOfFrames: frameSlices.length,
    SamplesPerPixel: 1,
    PhotometricInterpretation: 'MONOCHROME2',
    BitsAllocated: 32,
    FloatPixelData: [stored.buffer],
    SharedFunctionalGroupsSequence: [
      {
        PlaneOrientationSequence: [{ ImageOrientationPatient: orientation }],
        PixelMeasuresSequence: [
          {
            PixelSpacing: [
              (PIXEL_SPACING * IMAGE_SIZE) / mapSize,
              (PIXEL_SPACING * IMAGE_SIZE) / mapSize,
            ],
            SliceThickness: SLICE_SPACING,
            SpacingBetweenSlices: SLICE_SPACING,
          },
        ],
        RealWorldValueMappingSequence: [
          {
            RealWorldValueSlope: RWV_SLOPE,
            RealWorldValueIntercept: RWV_INTERCEPT,
            LUTLabel: 'ADC',
            LUTExplanation: 'Apparent diffusion coefficient',
            MeasurementUnitsCodeSequence: [ADC_UNITS],
            QuantityDefinitionSequence: [
              {
                ValueType: 'CODE',
                ConceptNameCodeSequence: [
                  {
                    CodeValue: '246205007',
                    CodingSchemeDesignator: 'SCT',
                    CodeMeaning: 'Quantity',
                  },
                ],
                ConceptCodeSequence: [
                  {
                    CodeValue: '113041',
                    CodingSchemeDesignator: 'DCM',
                    CodeMeaning: 'Apparent Diffusion Coefficient',
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
    // Frames 1, 3, ... name only their MR image, and 2, 4, ... only their
    // position, so both ways of placing a frame are needed to load the map.
    PerFrameFunctionalGroupsSequence: frameSlices.map((slice, frame) => ({
      FrameContentSequence: [{ DimensionIndexValues: [frame + 1] }],
      ...(frame % 2 === 0
        ? {
            DerivationImageSequence: [
              {
                SourceImageSequence: [
                  {
                    ReferencedSOPClassUID: MR_IMAGE_STORAGE,
                    ReferencedSOPInstanceUID: sopInstanceUIDs[slice],
                  },
                ],
              },
            ],
          }
        : { PlanePositionSequence: [{ ImagePositionPatient: positionOf(slice) }] }),
    })),
    ReferencedSeriesSequence: [
      {
        SeriesInstanceUID: sourceSeriesUID,
        ReferencedInstanceSequence: sopInstanceUIDs.map(ReferencedSOPInstanceUID => ({
          ReferencedSOPClassUID: MR_IMAGE_STORAGE,
          ReferencedSOPInstanceUID,
        })),
      },
    ],
  });

  const mapFileName = `pmap-${id}.dcm`;
  return {
    studyInstanceUID,
    frameOfReferenceUID,
    source: {
      seriesInstanceUID: sourceSeriesUID,
      seriesDescription: sourceDescription,
      sopInstanceUIDs,
    },
    map: {
      seriesInstanceUID: mapSeriesUID,
      seriesDescription: mapDescription,
      sopInstanceUID: mapSopUID,
      rows: mapSize,
      columns: mapSize,
    },
    files: [
      ...sourceFiles.map((buffer, slice) => ({
        name: `mr-${id}-${slice + 1}.dcm`,
        mimeType: 'application/dicom',
        buffer,
      })),
      { name: mapFileName, mimeType: 'application/dicom', buffer: mapFile },
    ],
    mapFileName,
  };
}

/**
 * Loads the files through the local file data source, as a user who picks
 * them with "Load files", and waits until the pane shows the MR.
 */
export async function loadLocalStudy(page: Page, study: ParametricMapStudy): Promise<void> {
  await page.goto('/localbasic');
  // The page has two pickers, "Load files" then "Load folders".
  await page.locator('input[type="file"]').first().setInputFiles(study.files);
  await page.waitForURL(url => url.pathname.startsWith('/viewer/dicomlocal'), {
    timeout: 30_000,
  });
  await expect
    .poll(async () => (await getPaneLayers(page, 'default'))?.shown.length, { timeout: 30_000 })
    .toBe(1);
  await waitForViewportsRendered(page);
}

/**
 * Counts the reads of each picked file from the page start (`FileReader`,
 * which the local data source reads a file with each time it needs it), and
 * lets {@link holdFileRead} hold the reads of one file. Call it before
 * {@link loadLocalStudy}.
 */
export async function trackFileReads(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const reads: Record<string, { started: number; finished: number }> = {};
    const holds: Record<string, Promise<void>> = {};
    const releases: Record<string, () => void> = {};
    Object.assign(window, {
      __parametricMapFileReads: {
        reads,
        hold(name: string) {
          holds[name] = new Promise<void>(resolve => (releases[name] = resolve));
        },
        release(name: string) {
          releases[name]?.();
          delete holds[name];
        },
      },
    });
    const readAsArrayBuffer = FileReader.prototype.readAsArrayBuffer;
    FileReader.prototype.readAsArrayBuffer = function (blob: Blob) {
      const { name } = blob as File;
      if (!name) {
        return readAsArrayBuffer.call(this, blob);
      }
      const count = (reads[name] ??= { started: 0, finished: 0 });
      count.started += 1;
      this.addEventListener('loadend', () => (count.finished += 1), { once: true });
      const hold = holds[name];
      if (hold) {
        hold.then(() => readAsArrayBuffer.call(this, blob));
        return;
      }
      return readAsArrayBuffer.call(this, blob);
    };
  });
}

/** The reads of a picked file so far; see {@link trackFileReads}. */
export async function getFileReads(
  page: Page,
  name: string
): Promise<{ started: number; finished: number }> {
  return page.evaluate(
    name => (window as any).__parametricMapFileReads.reads[name] ?? { started: 0, finished: 0 },
    name
  );
}

/**
 * Holds every read of a picked file until the returned function is called, so
 * a spec can act while a load waits for the file. Needs {@link trackFileReads}.
 */
export async function holdFileRead(page: Page, name: string): Promise<() => Promise<void>> {
  await page.evaluate(name => (window as any).__parametricMapFileReads.hold(name), name);
  return () => page.evaluate(name => (window as any).__parametricMapFileReads.release(name), name);
}

/**
 * The load status that the grid shows in a pane (`ViewportGridPaneStatus`):
 * resolving, loading, failed with Retry and Dismiss, or a choice of series.
 * No page object has it yet. It is drawn next to the `viewport-pane` element,
 * in the element of the pane that holds both.
 */
export function paneStatus(pane: Locator) {
  const locator = pane.locator('xpath=..').getByTestId('viewport-pane-status');
  const retryButton = locator.getByTestId('viewport-pane-retry');
  const dismissButton = locator.getByTestId('viewport-pane-dismiss');
  return {
    locator,
    retry: { button: retryButton, click: () => retryButton.click() },
    dismiss: { button: dismissButton, click: () => dismissButton.click() },
  };
}

export type PaneLayers = {
  source?: string;
  opened?: string;
  /** The layers of the grid assignment of the pane, with their appearance. */
  layers: { displaySetId: string; appearance?: Record<string, unknown> }[];
  /** What the Cornerstone viewport of the pane mounted, in draw order, and the role of each. */
  shown: { displaySetId: string; role?: string }[];
  /** The segmentations that the viewport mounted. */
  segmentations: string[];
};

/** What a pane assigns and mounts; undefined while it has no Cornerstone viewport. */
export async function getPaneLayers(
  page: Page,
  viewportId: string
): Promise<PaneLayers | undefined> {
  return page.evaluate(viewportId => {
    const { viewportGridService, cornerstoneViewportService } = (window as any).services;
    const assignment = viewportGridService.getState().viewports.get(viewportId)?.assignment;
    const viewport = cornerstoneViewportService.getCornerstoneViewport(viewportId);
    if (!viewport?.getDisplaySets) {
      return undefined;
    }
    const entries = viewport.getDisplaySets({ includeSegmentations: true }) ?? [];
    const mounted = viewport.getDisplaySets() ?? [];
    const plain = new Set(mounted.map(entry => entry.displaySetId));
    return {
      source: assignment?.source,
      opened: assignment?.opened,
      layers: (assignment?.layers ?? []).map(({ displaySetId, appearance }) =>
        appearance === undefined ? { displaySetId } : { displaySetId, appearance }
      ),
      shown: mounted.map(entry => ({
        displaySetId: entry.displaySetId,
        role: entry.options?.role,
      })),
      segmentations: entries
        .filter(entry => !plain.has(entry.displaySetId))
        .map(entry => entry.displaySetId),
    };
  }, viewportId);
}

/** Waits until the viewport of a pane mounted these display sets, in this order, and drew them. */
export async function waitForPaneDisplaySets(
  page: Page,
  viewportId: string,
  displaySetIds: string[]
): Promise<void> {
  await expect
    .poll(
      async () => (await getPaneLayers(page, viewportId))?.shown.map(entry => entry.displaySetId),
      { timeout: 30_000, message: `pane ${viewportId} shows ${displaySetIds.join(', ')}` }
    )
    .toEqual(displaySetIds);
  await waitForViewportsRendered(page);
}

/** What the parametric map display set says of its load. */
export async function getParametricMapState(page: Page, displaySetId: string) {
  return page.evaluate(displaySetId => {
    const w = window as any;
    const displaySet = w.services.displaySetService.getDisplaySetByUID(displaySetId);
    return {
      Modality: displaySet.Modality as string,
      isLoaded: displaySet.isLoaded as boolean,
      referencedDisplaySetInstanceUID: displaySet.referencedDisplaySetInstanceUID as string,
      registered: w.cornerstone.displaySetRegistry.get(displaySetId) === displaySet,
      volumeId: displaySet.volumeId as string | undefined,
      units: displaySet.units,
      valueRange: displaySet.valueRange as [number, number] | undefined,
      /** The segmentations of the store: a map is a layer, it makes no mask. */
      segmentationCount: w.cornerstoneTools.segmentation.state.getSegmentations().length as number,
      mappings: (displaySet.realWorldValueMappings ?? []).map(mapping => ({
        label: mapping.label,
        quantity: mapping.quantity,
        slope: mapping.slope,
        intercept: mapping.intercept,
      })),
    };
  }, displaySetId);
}

/** The pixel of the map image at the center of each quadrant, by row and column. */
const QUADRANT_PIXELS: Record<Quadrant, [number, number]> = {
  topLeft: [IMAGE_SIZE / 4, IMAGE_SIZE / 4],
  topRight: [IMAGE_SIZE / 4, (3 * IMAGE_SIZE) / 4],
  bottomLeft: [(3 * IMAGE_SIZE) / 4, IMAGE_SIZE / 4],
  bottomRight: [(3 * IMAGE_SIZE) / 4, (3 * IMAGE_SIZE) / 4],
};

export type MapSlice = {
  /** The source image that the slice of the map is on. */
  referencedImageId: string;
  /** Its SOP instance UID and z, from the metadata of the data source. */
  sopInstanceUID: string;
  z: number;
  /** The value of the map at the center of each quadrant. */
  values: Record<Quadrant, number>;
};

/**
 * The values of the loaded map, slice by slice, with the source image that
 * each slice is on. It reads the data, not the screen: pair it with
 * {@link readQuadrantPixels}.
 */
export async function readMapSlices(page: Page, displaySetId: string): Promise<MapSlice[]> {
  return page.evaluate(
    ({ displaySetId, pixels, columns }) => {
      const w = window as any;
      const { cache, metaData } = w.cornerstone;
      const displaySet = w.services.displaySetService.getDisplaySetByUID(displaySetId);
      const volume = cache.getVolume(displaySet.volumeId);
      return volume.imageIds.map(imageId => {
        const image = cache.getImage(imageId);
        const data = image.getPixelData();
        const { referencedImageId } = image;
        return {
          referencedImageId,
          sopInstanceUID: metaData.get('generalImageModule', referencedImageId)?.sopInstanceUID,
          z: metaData.get('imagePlaneModule', referencedImageId).imagePositionPatient[2],
          values: Object.fromEntries(
            Object.entries(pixels).map(([quadrant, [row, column]]) => [
              quadrant,
              data[row * columns + column],
            ])
          ),
        };
      });
    },
    { displaySetId, pixels: QUADRANT_PIXELS, columns: IMAGE_SIZE }
  );
}

export type RGB = [number, number, number];

/** A value per quadrant, from a list of values in the order of {@link QUADRANTS}. */
function byQuadrant<T>(values: readonly T[]): Record<Quadrant, T> {
  const at = (quadrant: Quadrant) => values[QUADRANTS.indexOf(quadrant)];
  return {
    topLeft: at('topLeft'),
    topRight: at('topRight'),
    bottomLeft: at('bottomLeft'),
    bottomRight: at('bottomRight'),
  };
}

/**
 * The RGB that the canvas of a pane shows at patient positions, all read in one
 * frame. `on: 'image'` reads each position at the z of the MR image on display
 * and gives that z; `on: 'view'` reads each position where it projects on the
 * plane of the view, as a reformat shows it.
 */
async function sampleCanvas(
  page: Page,
  viewportId: string,
  points: [number, number, number][],
  on: 'image' | 'view'
): Promise<{ z?: number; rgb: RGB[] }> {
  return page.evaluate(
    ({ viewportId, points, on }): { z?: number; rgb: RGB[] } => {
      const w = window as any;
      const viewport = w.services.cornerstoneViewportService.getCornerstoneViewport(viewportId);
      const z: number | undefined =
        on === 'image'
          ? w.cornerstone.metaData.get('imagePlaneModule', viewport.getCurrentImageId())
              .imagePositionPatient[2]
          : undefined;
      const { cameraFocalPoint: focal, viewPlaneNormal: normal } = viewport.getViewReference();
      const onPlane = ([x, y, pz]: number[]) => {
        if (on === 'image') {
          return [x, y, z];
        }
        const distance =
          (x - focal[0]) * normal[0] + (y - focal[1]) * normal[1] + (pz - focal[2]) * normal[2];
        return [x - distance * normal[0], y - distance * normal[1], pz - distance * normal[2]];
      };
      const canvas = viewport.getCanvas() as HTMLCanvasElement;
      const copy = document.createElement('canvas');
      copy.width = canvas.width;
      copy.height = canvas.height;
      const context = copy.getContext('2d', { willReadFrequently: true });
      context.drawImage(canvas, 0, 0);
      const scale = canvas.width / canvas.clientWidth;
      const rgb = points.map((point): RGB => {
        const [canvasX, canvasY] = viewport.worldToCanvas(onPlane(point));
        const { data } = context.getImageData(
          Math.round(canvasX * scale),
          Math.round(canvasY * scale),
          1,
          1
        );
        return [data[0], data[1], data[2]];
      });
      return { z, rgb };
    },
    { viewportId, points, on }
  );
}

/**
 * The RGB that the canvas of a pane shows at the center of each quadrant of
 * the MR image on display, and the slice of that image.
 */
export async function readQuadrantPixels(
  page: Page,
  viewportId = 'default'
): Promise<{ slice: number; pixels: Record<Quadrant, RGB> }> {
  const { z, rgb } = await sampleCanvas(
    page,
    viewportId,
    QUADRANTS.map(quadrant => quadrantCenter(0, quadrant)),
    'image'
  );
  return { slice: Math.round((z ?? NaN) / SLICE_SPACING), pixels: byQuadrant(rgb) };
}

/**
 * The RGB that the canvas of a pane shows where each patient position projects
 * on the plane of its view: what a reformat, which shows no MR image, draws
 * there.
 */
export async function readPixelsOnView(
  page: Page,
  viewportId: string,
  points: [number, number, number][]
): Promise<RGB[]> {
  return (await sampleCanvas(page, viewportId, points, 'view')).rgb;
}

/** Whether a drawn pixel has a color, rather than a gray. */
export function isColored([red, green, blue]: RGB): boolean {
  return Math.max(red, green, blue) - Math.min(red, green, blue) > 32;
}

/**
 * The window that a pane draws a display set with, as Cornerstone gives it:
 * its effective VOI range as a width and a center.
 */
export async function getDisplaySetWindow(
  page: Page,
  viewportId: string,
  displaySetId: string
): Promise<{ windowWidth: number; windowCenter: number }> {
  return page.evaluate(
    ({ viewportId, displaySetId }) => {
      const w = window as any;
      const viewport = w.services.cornerstoneViewportService.getCornerstoneViewport(viewportId);
      const { voiRange, voiLUTFunction } = viewport.getEffectiveDisplaySetAppearance(displaySetId);
      return w.cornerstone.utilities.windowLevel.toWindowLevel(
        voiRange.lower,
        voiRange.upper,
        voiLUTFunction
      );
    },
    { viewportId, displaySetId }
  );
}

/** The width and the center that a W/L readout such as `W:1200 L:600` shows. */
export function parseWindowLevel(
  text: string | null
): { width: number; center: number } | undefined {
  const match = /W:\s*(-?[\d.]+)\s*L:\s*(-?[\d.]+)/.exec(text ?? '');
  return match ? { width: Number(match[1]), center: Number(match[2]) } : undefined;
}

/**
 * What a released or failed map can leave behind: its registration, its
 * volume, its images and their metadata. `images` counts the images that a
 * load of the map makes; a spec checks it while the map is loaded, so that a
 * check after the release cannot pass by looking at the wrong ids.
 */
export async function getMapLeftovers(page: Page, displaySetId: string) {
  return page.evaluate(
    ({ displaySetId, sliceCount }) => {
      const { cache, metaData, displaySetRegistry } = (window as any).cornerstone;
      const imageIds = Array.from(
        { length: sliceCount },
        (_, index) => `parametricMap:${displaySetId}:${index}`
      );
      return {
        registered: !!displaySetRegistry.get(displaySetId),
        volumes: cache
          .getVolumes()
          .map(volume => volume.volumeId as string)
          .filter(volumeId => volumeId.includes(displaySetId)),
        images: imageIds.filter(imageId => cache.getImage(imageId)).length,
        metadata: imageIds.filter(
          imageId =>
            metaData.get('generalSeriesModule', imageId) || metaData.get('voiLutModule', imageId)
        ).length,
      };
    },
    { displaySetId, sliceCount: SLICE_COUNT }
  );
}

export const NOTHING_LEFT = { registered: false, volumes: [], images: 0, metadata: 0 };
