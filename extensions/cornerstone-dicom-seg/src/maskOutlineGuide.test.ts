/**
 * The sizes that Cornerstone gives a mask, and what the upgrade guide tells a site of them. Nothing
 * in the viewer says that they are larger than in OHIF 3.14, so the page has to, with the numbers of
 * the Cornerstone that is installed.
 */
import fs from 'fs';
import path from 'path';
import { getWebWorkerManager, imageLoader, metaData } from '@cornerstonejs/core';
import {
  Enums as csToolsEnums,
  segmentation,
  utilities as cstUtilities,
} from '@cornerstonejs/tools';
import { adaptersRT } from '@cornerstonejs/adapters';
import '@cornerstonejs/tools/workers/computeWorker';

// The copy of `comlink` that the worker itself imports: a linked Cornerstone brings its own.
jest.mock(
  require.resolve('comlink', {
    paths: [`${require.resolve('@cornerstonejs/tools/workers/computeWorker')}/..`],
  }),
  () => ({
    ...jest.requireActual('comlink'),
    // The worker runs in this thread.
    expose: worker => {
      (globalThis as any).mockComputeWorker = worker;
    },
  })
);

const GUIDE = path.join(
  __dirname,
  '../../../platform/docs/docs/migration-guide/3p14-to-3p15/for-humans/4-pet-4d-and-playback.md'
);

/** What Cornerstone 5.29.8, the version of OHIF 3.14, gave the same mask by the same calls. */
const BEFORE = { bidirectional: '11.31 mm', contour: '8 mm' };

const SIZE = 16;
const WIDTH = 9;
const imageIds = [0, 1, 2].map(slice => `outline:${slice}`);

function provider(type: string, imageId: string) {
  if (typeof imageId !== 'string' || !imageId.startsWith('outline:')) {
    return undefined;
  }
  const slice = Number(imageId.split(':')[1]);
  const uids = {
    SOPClassUID: '1.2.840.10008.5.1.4.1.1.2',
    SOPInstanceUID: `1.2.3.${slice + 1}`,
    SeriesInstanceUID: '1.2.3',
    StudyInstanceUID: '1.2',
    FrameOfReferenceUID: '1.9',
  };
  switch (type) {
    case 'imagePlaneModule':
      return {
        rows: SIZE,
        columns: SIZE,
        rowCosines: [1, 0, 0],
        columnCosines: [0, 1, 0],
        imageOrientationPatient: [1, 0, 0, 0, 1, 0],
        imagePositionPatient: [0, 0, slice],
        pixelSpacing: [1, 1],
        rowPixelSpacing: 1,
        columnPixelSpacing: 1,
        sliceThickness: 1,
        frameOfReferenceUID: '1.9',
      };
    case 'imagePixelModule':
      return {
        bitsAllocated: 16,
        bitsStored: 16,
        highBit: 15,
        samplesPerPixel: 1,
        pixelRepresentation: 0,
        photometricInterpretation: 'MONOCHROME2',
      };
    case 'sopCommonModule':
      return { sopInstanceUID: uids.SOPInstanceUID, sopClassUID: uids.SOPClassUID };
    case 'generalSeriesModule':
      return { modality: 'CT', seriesInstanceUID: '1.2.3', studyInstanceUID: '1.2' };
    case 'instance':
    case 'ImageData':
    case 'StudyData':
    case 'SeriesData':
      return { ...uids, Modality: 'CT', PatientID: 'P1', InstanceNumber: slice + 1 };
    default:
      return undefined;
  }
}

/** The cells of the row of the guide that starts with a text. */
function guideRow(start: string): string[] {
  const row = fs
    .readFileSync(GUIDE, 'utf8')
    .split('\n')
    .find(line => line.startsWith(`| ${start}`));
  return (row ?? '')
    .split('|')
    .slice(2, -1)
    .map(cell => cell.trim());
}

beforeAll(() => {
  metaData.addProvider(provider, 100000);
  // The volume of a mask asks for a WebGL context, which jsdom has not.
  jest.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  const manager = getWebWorkerManager();
  jest.spyOn(manager, 'registerWorker').mockImplementation(() => undefined);
  jest
    .spyOn(manager, 'executeTask')
    .mockImplementation(async (_worker, task, args) =>
      (globalThis as any).mockComputeWorker[task](args)
    );

  // A square of 9 x 9 voxels of 1 mm on the middle slice.
  imageIds.forEach((imageId, slice) =>
    imageLoader.createAndCacheLocalImage(imageId, {
      scalarData: new Uint16Array(SIZE * SIZE),
      dimensions: [SIZE, SIZE],
      spacing: [1, 1],
      origin: [0, 0, slice],
      direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
      frameOfReferenceUID: '1.9',
    } as never)
  );
  const frames = imageLoader.createAndCacheDerivedLabelmapImages(imageIds);
  for (let y = 3; y < 3 + WIDTH; y++) {
    for (let x = 3; x < 3 + WIDTH; x++) {
      frames[1].voxelManager.setAtIndex(y * SIZE + x, 1);
    }
  }
  segmentation.addSegmentations([
    {
      segmentationId: 'square',
      segments: { 1: { label: 'Lesion', color: [255, 0, 0, 255] } },
      representation: {
        type: csToolsEnums.SegmentationRepresentations.Labelmap,
        data: { imageIds: frames.map(({ imageId }) => imageId), referencedImageIds: imageIds },
      },
    } as never,
  ]);
});

afterAll(() => {
  segmentation.removeAllSegmentations();
  metaData.removeProvider(provider);
  jest.restoreAllMocks();
});

it('states how much longer the largest bidirectional of a segment is', async () => {
  const [{ majorAxis, minorAxis }] = await cstUtilities.segmentation.getSegmentLargestBidirectional(
    {
      segmentationId: 'square',
      segmentIndices: [1],
      mode: 'individual',
    }
  );
  const [major, minor] = [majorAxis, minorAxis].map(
    ([from, to]) => `${Math.hypot(...from.map((value, i) => value - to[i])).toFixed(2)} mm`
  );
  expect(minor).toBe(major);
  expect(guideRow('Largest bidirectional')).toEqual([BEFORE.bidirectional, major]);
});

it('states how much larger the contours of an RTSTRUCT that is made of a mask are', async () => {
  const dataset = await adaptersRT.Cornerstone3D.RTSS.generateRTSSFromRepresentation(
    segmentation.state.getSegmentation('square'),
    {}
  );
  const [{ ContourSequence: contours }] = dataset.ROIContourSequence;
  expect(contours).toHaveLength(1);
  const xs = contours[0].ContourData.map(Number).filter((_, i) => i % 3 === 0);
  expect(guideRow('Width of its contour')).toEqual([
    BEFORE.contour,
    `${Math.max(...xs) - Math.min(...xs)} mm`,
  ]);
});
