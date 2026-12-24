import { imageLoader, metaData, utilities as csUtils } from '@cornerstonejs/core';
import { addTool, annotation, SegmentBidirectionalTool } from '@cornerstonejs/tools';
import {
  getBidirectionalMeasurement,
  getPixelArea,
  getSegmentBidirectionalAnnotations,
  getSharedPixelArea,
  toNamedStats,
  withBidirectionalStats,
  withoutBidirectionalStats,
  withPlanarSize,
  withSegmentStatistics,
} from './updateSegmentationStats';

const readableText = {
  mean: 'Mean Value',
  max: 'Max Value',
  volume: 'Volume',
};

const stats = {
  array: [
    { name: 'mean', value: 100.5, unit: 'HU' },
    { name: 'max', value: 300, unit: 'HU' },
    { name: 'kurtosis', value: 2, unit: null },
  ],
  volume: { name: 'volume', value: 12, unit: 'mm³' },
} as never;

describe('toNamedStats', () => {
  it('keeps the statistics readableText names, labelled and in its order', () => {
    expect(toNamedStats(stats, readableText)).toEqual({
      mean: { name: 'mean', label: 'Mean Value', value: 100.5, unit: 'HU', order: 0 },
      max: { name: 'max', label: 'Max Value', value: 300, unit: 'HU', order: 1 },
      volume: { name: 'volume', label: 'Volume', value: 12, unit: 'mm³', order: 2 },
    });
  });

  it('gives nothing without statistics or names', () => {
    expect(toNamedStats(undefined, readableText)).toEqual({});
    expect(toNamedStats(stats, undefined)).toEqual({});
  });

  it('shows the area of a planar segment where readableText names the volume', () => {
    const area = { name: 'area', value: 40, unit: 'mm² User' };
    const planar = { array: [{ name: 'mean', value: 100.5, unit: 'HU' }, area], area } as never;

    expect(toNamedStats(planar, readableText).area).toEqual({
      name: 'area',
      label: 'Area',
      value: 40,
      unit: 'mm² User',
      order: 2,
    });
    expect(toNamedStats(planar, { area: 'Size', mean: 'Mean' }).area).toMatchObject({
      label: 'Size',
      order: 0,
    });
    expect(toNamedStats(planar, { mean: 'Mean' })).not.toHaveProperty('area');
  });
});

describe('withPlanarSize', () => {
  const planeStats = {
    count: { name: 'count', value: 100, unit: null },
    volume: { name: 'volume', value: 0.1, unit: 'mm³' },
    lesionGlycolysis: { name: 'lesionGlycolysis', value: 1, unit: 'mm³·SUV' },
    array: [
      { name: 'mean', value: 3, unit: 'HU' },
      { name: 'count', value: 100, unit: null },
      { name: 'volume', value: 0.1, unit: 'mm³' },
      { name: 'lesionGlycolysis', value: 1, unit: 'mm³·SUV' },
    ],
  } as never;

  it('gives a plane an area of its pixels instead of a volume of a nominal thickness', () => {
    const next = withPlanarSize(planeStats, { value: 0.25, unit: 'mm² User' });

    expect(next.area).toEqual({ name: 'area', label: 'Area', value: 25, unit: 'mm² User' });
    expect(next.array.map(stat => stat.name)).toEqual(['mean', 'count', 'area']);
    expect(next).not.toHaveProperty('volume');
    expect(next).not.toHaveProperty('lesionGlycolysis');
    expect(Object.keys(toNamedStats(next, readableText))).toEqual(['mean', 'area']);
  });

  it('gives no size without one pixel area', () => {
    const next = withPlanarSize(planeStats, undefined);

    expect(next.array.map(stat => stat.name)).toEqual(['mean', 'count']);
    expect(next).not.toHaveProperty('area');
    expect(next).not.toHaveProperty('volume');
  });
});

describe('getPixelArea', () => {
  const plain = 'calibrationtest:plain';
  const other = 'calibrationtest:other';
  const ultrasound = 'calibrationtest:ultrasound';
  const region = (minX: number, maxX: number, delta: number) => ({
    regionLocationMinX0: minX,
    regionLocationMaxX1: maxX,
    regionLocationMinY0: 0,
    regionLocationMaxY1: 9,
    regionDataType: 1,
    physicalUnitsXDirection: 3,
    physicalUnitsYDirection: 3,
    physicalDeltaX: delta,
    physicalDeltaY: delta,
  });

  beforeAll(() => {
    // The providers that cornerstone's init registers in the viewer.
    metaData.addProvider(
      (type: string, imageId: string) =>
        csUtils.calibratedPixelSpacingMetadataProvider.get(type, imageId),
      11000
    );
    metaData.addProvider((type: string, imageId: string) =>
      type === 'calibrationModule' && imageId === ultrasound
        ? { sequenceOfUltrasoundRegions: [region(0, 4, 0.1), region(5, 9, 0.2)] }
        : undefined
    );
    for (const imageId of [plain, other, ultrasound]) {
      imageLoader.createAndCacheLocalImage(imageId, {
        scalarData: new Uint8Array(100),
        dimensions: [10, 10],
        spacing: [0.5, 0.25],
        origin: [0, 0, 0],
        direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
      });
    }
  });
  afterEach(() => csUtils.calibratedPixelSpacingMetadataProvider.clear());

  it('is the pixel spacing of an image, as the ROI tools measure it', () => {
    expect(getPixelArea(plain)).toEqual({ value: 0.125, unit: 'mm²' });
  });

  it('follows a user calibration of the image', () => {
    // The calibration line measured 4 mm where the user says 2 mm: scale 4 / 2.
    csUtils.calibratedPixelSpacingMetadataProvider.add(plain, { type: 'User', scale: 2 } as never);

    expect(getPixelArea(plain)).toEqual({ value: 0.125 / 4, unit: 'mm² User' });
    expect(getPixelArea(other)).toEqual({ value: 0.125, unit: 'mm²' });
  });

  it('reads the ultrasound region that contains the point', () => {
    // World x 1 mm is column 2, in the first region; x 3 mm is column 6, in the second.
    expect(getPixelArea(ultrasound, [[1, 1, 0]])).toEqual({
      value: expect.closeTo(0.01, 12),
      unit: 'cm² US Region',
    });
    expect(getPixelArea(ultrasound, [[3, 1, 0]])).toEqual({
      value: expect.closeTo(0.04, 12),
      unit: 'cm² US Region',
    });
  });

  it('counts pixels where the file states no spacing, until the user calibrates the image', () => {
    const unspaced = 'calibrationtest:unspaced';
    // A provider fills in 1 x 1, and says so.
    const provider = (type: string, imageId: string) =>
      type === 'imagePlaneModule' && imageId === unspaced
        ? { rowPixelSpacing: 1, columnPixelSpacing: 1, hasPixelSpacing: false }
        : undefined;
    metaData.addProvider(provider, 20000);
    try {
      imageLoader.createAndCacheLocalImage(unspaced, {
        scalarData: new Uint8Array(100),
        dimensions: [10, 10],
        spacing: [1, 1],
        origin: [0, 0, 0],
        direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
      });
      expect(getPixelArea(unspaced)).toEqual({ value: 1, unit: 'px²' });
      csUtils.calibratedPixelSpacingMetadataProvider.add(unspaced, {
        type: 'User',
        scale: 2,
      } as never);
      expect(getPixelArea(unspaced)).toEqual({ value: 0.25, unit: 'mm² User' });
    } finally {
      metaData.removeProvider(provider);
    }
  });

  it('is undefined for an image that is not loaded', () => {
    expect(getPixelArea('calibrationtest:missing')).toBeUndefined();
  });

  it('is shared only while every image has the same pixel area', () => {
    expect(getSharedPixelArea([plain, other])).toEqual({ value: 0.125, unit: 'mm²' });
    csUtils.calibratedPixelSpacingMetadataProvider.add(other, { type: 'User', scale: 2 } as never);
    expect(getSharedPixelArea([plain, other])).toBeUndefined();
    csUtils.calibratedPixelSpacingMetadataProvider.add(plain, { type: 'User', scale: 2 } as never);
    expect(getSharedPixelArea([plain, other])).toEqual({ value: 0.125 / 4, unit: 'mm² User' });
    expect(getSharedPixelArea([plain, 'calibrationtest:missing'])).toBeUndefined();
  });
});

describe('withSegmentStatistics', () => {
  it('returns new statistics and keeps the other entries', () => {
    const cachedStats = Object.freeze({
      center: { world: [1, 2, 3] },
      bidirectional: { annotationUID: 'b' },
      namedStats: { old: { name: 'old' } },
    });

    const next = withSegmentStatistics(cachedStats, stats, readableText);

    expect(next).not.toBe(cachedStats);
    expect(next.center).toEqual({ world: [1, 2, 3] });
    expect(next.bidirectional).toEqual({ annotationUID: 'b' });
    expect(Object.keys(next.namedStats)).toEqual(['mean', 'max', 'volume']);
    expect(next).not.toHaveProperty('dimensionGroupNumber');
  });

  it('names the dimension group the statistics describe', () => {
    const next = withSegmentStatistics({ dimensionGroupNumber: 2 }, stats, readableText, 5);
    expect(next.dimensionGroupNumber).toBe(5);
    expect(withSegmentStatistics(next, stats, readableText)).not.toHaveProperty(
      'dimensionGroupNumber'
    );
  });

  it('changes nothing without statistics', () => {
    expect(withSegmentStatistics({}, undefined, readableText)).toBeUndefined();
  });
});

describe('withBidirectionalStats', () => {
  // A calibration line said the image measures half of its pixel spacing.
  const measurement = { length: 36, width: 14, unit: 'mm User' };

  it('keeps the annotation and its measurement, in its unit, beside the statistics', () => {
    const cachedStats = Object.freeze({ namedStats: { mean: { name: 'mean' } } });
    const next = withBidirectionalStats(cachedStats, 'bidi', measurement);

    expect(next).toEqual({
      namedStats: { mean: { name: 'mean' } },
      bidirectional: {
        annotationUID: 'bidi',
        unit: 'mm User',
        value: { maxMajor: 36, maxMinor: 14 },
      },
    });
  });

  it('refuses a measurement without lengths, unit or annotation', () => {
    expect(withBidirectionalStats({}, 'bidi', { ...measurement, width: 0 })).toBeUndefined();
    expect(withBidirectionalStats({}, 'bidi', { ...measurement, length: NaN })).toBeUndefined();
    expect(withBidirectionalStats({}, 'bidi', { ...measurement, unit: '' })).toBeUndefined();
    expect(withBidirectionalStats({}, undefined, measurement)).toBeUndefined();
    expect(withBidirectionalStats({}, 'bidi', undefined)).toBeUndefined();
  });

  it('removes a measurement', () => {
    expect(withoutBidirectionalStats({ a: 1, bidirectional: {} })).toEqual({ a: 1 });
    expect(withoutBidirectionalStats({ a: 1 })).toBeUndefined();
  });
});

describe('the bidirectional annotations of a segment', () => {
  const frameOfReference = 'calibrationtest-frame';
  const points = [
    [0, 0, 0],
    [30, 0, 0],
    [15, -5, 0],
    [15, 5, 0],
  ];
  /** A segment bidirectional as Cornerstone stores it once a pane measured it. */
  const record = (
    annotationUID: string,
    segmentIndex: number,
    measured: Record<string, unknown> | undefined,
    toolName = SegmentBidirectionalTool.toolName
  ) =>
    ({
      annotationUID,
      invalidated: false,
      metadata: {
        toolName,
        FrameOfReferenceUID: frameOfReference,
        referencedImageId: 'calibrationtest:plain',
        segmentationId: 'seg',
        segmentIndex,
      },
      data: {
        handles: { points: points.map(point => [...point]) },
        cachedStats: measured ? { 'imageId:calibrationtest:plain': measured } : {},
      },
    }) as never;

  beforeAll(() => addTool(SegmentBidirectionalTool));
  afterEach(() => annotation.state.removeAllAnnotations());

  it('are found by segment, and only those of the segment bidirectional tool', () => {
    annotation.state.addAnnotation(record('one', 1, undefined));
    annotation.state.addAnnotation(record('two', 2, undefined));
    annotation.state.addAnnotation(record('length', 1, undefined, 'Length'));

    expect(getSegmentBidirectionalAnnotations('seg', 1).map(a => a.annotationUID)).toEqual(['one']);
    expect(getSegmentBidirectionalAnnotations('seg').map(a => a.annotationUID)).toEqual([
      'one',
      'two',
    ]);
    expect(getSegmentBidirectionalAnnotations('other')).toEqual([]);
  });

  it('give the measurement the annotation shows, in the unit of its calibration', () => {
    annotation.state.addAnnotation(
      record('measured', 1, { length: 30.5, width: 10, unit: 'mm User' })
    );

    expect(getBidirectionalMeasurement('measured')).toEqual({
      length: 30.5,
      width: 10,
      unit: 'mm User',
    });
  });

  it('give no measurement before a pane measured the current handles', () => {
    annotation.state.addAnnotation(record('pending', 1, undefined));
    annotation.state.addAnnotation(record('moved', 2, { length: 30, width: 10, unit: 'mm' }));
    // A drag of a handle: the stored result is of the old handles.
    annotation.state.getAnnotation('moved').data.handles.points[1] = [40, 0, 0];

    expect(getBidirectionalMeasurement('pending')).toBeUndefined();
    expect(getBidirectionalMeasurement('moved')).toBeUndefined();
    expect(getBidirectionalMeasurement('missing')).toBeUndefined();
  });
});
