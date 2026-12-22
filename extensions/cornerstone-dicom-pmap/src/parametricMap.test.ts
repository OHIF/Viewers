import {
  buildParametricMapVolume,
  matchFramesToSourceImages,
  parseParametricMap,
  readParametricMap,
} from './parametricMap';
import {
  ADC_UNITS,
  adcDataset,
  sopOf,
  sources,
  toPart10,
} from './__fixtures__/parametricMapFixtures';

describe('parametric map values', () => {
  it('maps the stored values through the real-world value mapping, in its units, unscaled', () => {
    const volume = buildParametricMapVolume(parseParametricMap(adcDataset()), sources);

    expect(Array.from(volume.values)).toEqual(
      [0.7, 0.8, 0.9, 1, 0, 0, 0, 0, 1.5, 1, 0, 2.5].map(value => Math.fround(value))
    );
    expect(volume.covered).toEqual([true, false, true]);
    expect(volume.units).toEqual(ADC_UNITS);
    expect(volume.mappings[0]).toMatchObject({
      slope: 0.001,
      label: 'ADC',
      quantity: 'Apparent Diffusion Coefficient',
    });
    expect(volume.range[0]).toBeCloseTo(0);
    expect(volume.range[1]).toBeCloseTo(2.5);
  });

  it('reads only the bytes of a pixel view, including one backed by shared memory', () => {
    const padded = new Float32Array(new SharedArrayBuffer(10 * Float32Array.BYTES_PER_ELEMENT));
    padded.set([-1, 1500, 1000, 0, 2500, 700, 800, 900, 1000, -1]);
    const pixels = padded.subarray(1, 9);
    const map = parseParametricMap({ ...adcDataset(), FloatPixelData: [pixels] });
    const expected = buildParametricMapVolume(parseParametricMap(adcDataset()), sources);
    expect(buildParametricMapVolume(map, sources).values).toEqual(expected.values);
  });

  it('reads a Part 10 map as the data source serves it', () => {
    const map = readParametricMap(toPart10(adcDataset()));

    expect(map.frames).toHaveLength(2);
    expect(map.frames[0].sources).toEqual([{ sopInstanceUID: sopOf(2), frameNumber: undefined }]);
    expect(map.frames[1].position).toEqual([0, 0, 0]);
    expect(Array.from(map.frames[0].stored)).toEqual([1500, 1000, 0, 2500]);
    expect(map.frames[0].mappings[0].units).toEqual(ADC_UNITS);
  });

  it('splits integer values between mappings by their value range, and reads a LUT', () => {
    const map = parseParametricMap({
      Rows: 1,
      Columns: 3,
      NumberOfFrames: 1,
      BitsAllocated: 16,
      PixelRepresentation: 0,
      PixelData: [new Uint16Array([1, 10, 11]).buffer],
      SharedFunctionalGroupsSequence: {
        RealWorldValueMappingSequence: [
          {
            RealWorldValueFirstValueMapped: 0,
            RealWorldValueLastValueMapped: 10,
            RealWorldValueSlope: 2,
            RealWorldValueIntercept: 1,
            MeasurementUnitsCodeSequence: { CodeValue: 'ms', CodingSchemeDesignator: 'UCUM' },
          },
          {
            RealWorldValueFirstValueMapped: 11,
            RealWorldValueLastValueMapped: 12,
            RealWorldValueLUTData: [100, 200],
            MeasurementUnitsCodeSequence: { CodeValue: 'ms', CodingSchemeDesignator: 'UCUM' },
          },
        ],
      },
      PerFrameFunctionalGroupsSequence: {
        DerivationImageSequence: { SourceImageSequence: { ReferencedSOPInstanceUID: 'one' } },
      },
    });
    const volume = buildParametricMapVolume(map, [
      { imageId: 'one', sopInstanceUID: 'one', rows: 1, columns: 3 },
    ]);

    expect(Array.from(volume.values)).toEqual([3, 21, 100]);
    expect(volume.units.CodeValue).toBe('ms');
  });

  it('refuses frames in other units, on another grid, in another plane, or on no source image', () => {
    const inOtherUnits = adcDataset();
    (inOtherUnits.PerFrameFunctionalGroupsSequence as Record<string, unknown>[])[1] = {
      PlanePositionSequence: [{ ImagePositionPatient: [0, 0, 0] }],
      RealWorldValueMappingSequence: [
        {
          RealWorldValueSlope: 1,
          MeasurementUnitsCodeSequence: [{ CodeValue: 'um2/s', CodingSchemeDesignator: 'UCUM' }],
        },
      ],
    };
    expect(() => buildParametricMapVolume(parseParametricMap(inOtherUnits), sources)).toThrow(
      'different units'
    );

    const map = parseParametricMap(adcDataset());
    expect(() =>
      matchFramesToSourceImages(
        map,
        sources.map(source => ({ ...source, rows: 4 }))
      )
    ).toThrow('resampling is not supported');
    expect(() =>
      matchFramesToSourceImages(
        map,
        sources.map(source => ({ ...source, orientation: [0, 1, 0, 0, 0, 1] }))
      )
    ).toThrow('not in the plane of its source image');
    expect(() => matchFramesToSourceImages(map, sources.slice(1, 2))).toThrow(
      'Frame 1 of the parametric map is on no image'
    );
    const twice = parseParametricMap(adcDataset());
    twice.frames[1].position = [0, 0, 4];
    expect(() => matchFramesToSourceImages(twice, sources)).toThrow('are on one source image');
  });

  it('places a frame of a multi-frame source by its frame number', () => {
    const map = parseParametricMap(adcDataset());
    map.frames[0].sources = [{ sopInstanceUID: 'enhanced', frameNumber: 2 }];
    map.frames[1].sources = [{ sopInstanceUID: 'enhanced', frameNumber: 1 }];
    const frames = [1, 2].map(frameNumber => ({
      imageId: `enhanced/frames/${frameNumber}`,
      sopInstanceUID: 'enhanced',
      frameNumber,
      rows: 2,
      columns: 2,
    }));

    expect(matchFramesToSourceImages(map, frames)).toEqual([1, 0]);
  });
});
