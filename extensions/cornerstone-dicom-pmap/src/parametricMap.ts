import { derivedDisplaySets } from '@ohif/core';
import dcmjs from 'dcmjs';

type Item = Record<string, unknown>;

/** A unit of measurement, from a MeasurementUnitsCodeSequence item (UCUM). */
export type MeasurementUnits = {
  CodeValue?: string;
  CodingSchemeDesignator?: string;
  CodeMeaning?: string;
};

/** One item of a RealWorldValueMappingSequence. */
export type RealWorldValueMapping = {
  slope: number;
  intercept: number;
  /** The real-world value of each stored value from `first`, for a LUT mapping. */
  lut?: ArrayLike<number>;
  /** The stored values the mapping applies to, when it says. */
  first?: number;
  last?: number;
  label?: string;
  explanation?: string;
  units?: MeasurementUnits;
  /** The quantity of the values, from the QuantityDefinitionSequence. */
  quantity?: string;
};

/** One frame of a parametric map. */
export type ParametricMapFrame = {
  /** The stored values of the frame, row by row. */
  stored: ArrayLike<number>;
  /** The real-world value mappings of the frame (per frame, else shared). */
  mappings: RealWorldValueMapping[];
  /** A Pixel Value Transformation, used only when the frame has no mapping. */
  rescale?: { slope: number; intercept: number };
  /** The source images that the frame was derived from. */
  sources: { sopInstanceUID: string; frameNumber?: number }[];
  position?: number[];
  orientation?: number[];
};

export type ParametricMap = {
  SOPInstanceUID?: string;
  FrameOfReferenceUID?: string;
  rows: number;
  columns: number;
  frames: ParametricMapFrame[];
};

/** A source image of the display set that the map is drawn over. */
export type SourceImage = {
  imageId: string;
  sopInstanceUID?: string;
  /** The frame of a multi-frame instance, from 1. */
  frameNumber?: number;
  position?: number[];
  orientation?: number[];
  rows?: number;
  columns?: number;
  frameOfReferenceUID?: string;
};

/** The real-world values of a map over its source images. */
export type ParametricMapVolume = {
  /** The values of each source image, in the order of the source images. */
  values: Float32Array;
  /** For each source image, whether a frame of the map covers it. */
  covered: boolean[];
  /** The smallest and the largest finite value of the covered images. */
  range: [number, number];
  /** The units of the values; undefined when the map names none. */
  units?: MeasurementUnits;
  /** The mappings that gave the values. */
  mappings: RealWorldValueMapping[];
  /** Stored values that map to no finite value; they read 0. */
  nonFiniteCount: number;
};

/** Native little endian transfer syntaxes: the pixel data is not encapsulated. */
const NATIVE_TRANSFER_SYNTAXES = new Set([
  '1.2.840.10008.1.2',
  '1.2.840.10008.1.2.1',
  '1.2.840.10008.1.2.1.99',
]);

const toNumber = (value: unknown): number | undefined => {
  const number = Number(Array.isArray(value) ? value[0] : value);
  return value === undefined || value === null || value === '' || !Number.isFinite(number)
    ? undefined
    : number;
};

const toVector = (value: unknown, length: number): number[] | undefined => {
  if (!Array.isArray(value) || value.length < length) {
    return undefined;
  }
  const vector = value.slice(0, length).map(Number);
  return vector.every(Number.isFinite) ? vector : undefined;
};

/** The one item of a functional group sequence, which dcmjs gives as an array or an item. */
const groupItem = (group: unknown, sequence: string): Item | undefined =>
  derivedDisplaySets.asArray(
    (derivedDisplaySets.asArray(group)[0] as Item | undefined)?.[sequence]
  )[0];

const groupItems = (group: unknown, sequence: string): Item[] =>
  derivedDisplaySets.asArray(
    (derivedDisplaySets.asArray(group)[0] as Item | undefined)?.[sequence]
  );

function parseUnits(item: Item): MeasurementUnits | undefined {
  const units = derivedDisplaySets.asArray(item.MeasurementUnitsCodeSequence)[0];
  if (!units) {
    return undefined;
  }
  return {
    CodeValue: units.CodeValue as string | undefined,
    CodingSchemeDesignator: units.CodingSchemeDesignator as string | undefined,
    CodeMeaning: units.CodeMeaning as string | undefined,
  };
}

function parseQuantity(item: Item): string | undefined {
  for (const definition of derivedDisplaySets.asArray(item.QuantityDefinitionSequence)) {
    const concept = derivedDisplaySets.asArray(definition.ConceptCodeSequence)[0];
    if (concept?.CodeMeaning) {
      return concept.CodeMeaning as string;
    }
  }
  return undefined;
}

export function parseRealWorldValueMapping(item: Item): RealWorldValueMapping | undefined {
  const lutData = item.RealWorldValueLUTData;
  const lut = Array.isArray(lutData) && lutData.length ? lutData.map(Number) : undefined;
  const slope = toNumber(item.RealWorldValueSlope);
  const intercept = toNumber(item.RealWorldValueIntercept);
  if (!lut && slope === undefined) {
    return undefined;
  }
  return {
    slope: slope ?? 1,
    intercept: intercept ?? 0,
    lut,
    first:
      toNumber(item.DoubleFloatRealWorldValueFirstValueMapped) ??
      toNumber(item['00409213']) ??
      toNumber(item.RealWorldValueFirstValueMapped),
    last:
      toNumber(item.DoubleFloatRealWorldValueLastValueMapped) ??
      toNumber(item['00409214']) ??
      toNumber(item.RealWorldValueLastValueMapped),
    label: item.LUTLabel as string | undefined,
    explanation: item.LUTExplanation as string | undefined,
    units: parseUnits(item),
    quantity: parseQuantity(item),
  };
}

function parseMappings(items: Item[]): RealWorldValueMapping[] {
  return items.map(parseRealWorldValueMapping).filter(Boolean);
}

/** The stored values of all frames, in the type of the pixel data. */
function getStoredValues(dataset: Item): ArrayLike<number> {
  const bufferOf = (value: unknown): ArrayBufferLike | undefined => {
    const first = Array.isArray(value) ? value[0] : value;
    if (first instanceof ArrayBuffer) {
      return first;
    }
    if (ArrayBuffer.isView(first)) {
      return first.buffer.slice(first.byteOffset, first.byteOffset + first.byteLength);
    }
    return undefined;
  };

  const float = bufferOf(dataset.FloatPixelData);
  if (float) {
    return new Float32Array(float);
  }
  const double = bufferOf(dataset.DoubleFloatPixelData);
  if (double) {
    return new Float64Array(double);
  }
  const pixels = bufferOf(dataset.PixelData);
  if (!pixels) {
    throw new Error('The parametric map has no pixel data');
  }
  const signed = Number(dataset.PixelRepresentation) === 1;
  switch (Number(dataset.BitsAllocated)) {
    case 8:
      return signed ? new Int8Array(pixels) : new Uint8Array(pixels);
    case 16:
      return signed ? new Int16Array(pixels) : new Uint16Array(pixels);
    case 32:
      return signed ? new Int32Array(pixels) : new Uint32Array(pixels);
    default:
      throw new Error(
        `The parametric map has ${dataset.BitsAllocated} bits allocated; 8, 16 and 32 are supported`
      );
  }
}

/**
 * Reads a naturalized Parametric Map dataset: its frames, with the stored
 * values, the real-world value mappings, the source images and the plane of
 * each frame.
 */
export function parseParametricMap(dataset: Item): ParametricMap {
  const transferSyntax = derivedDisplaySets.uidOf(
    (dataset._meta as Record<string, { Value?: string[] }> | undefined)?.TransferSyntaxUID?.Value
  );
  if (transferSyntax && !NATIVE_TRANSFER_SYNTAXES.has(transferSyntax)) {
    throw new Error(`The parametric map is encoded in ${transferSyntax}, which is not supported`);
  }
  const rows = Number(dataset.Rows);
  const columns = Number(dataset.Columns);
  if (!(rows > 0) || !(columns > 0)) {
    throw new Error('The parametric map has no Rows or Columns');
  }
  const perFrame = derivedDisplaySets.asArray(dataset.PerFrameFunctionalGroupsSequence);
  const numberOfFrames = toNumber(dataset.NumberOfFrames) ?? Math.max(perFrame.length, 1);
  const frameLength = rows * columns;
  const stored = getStoredValues(dataset);
  if (stored.length < numberOfFrames * frameLength) {
    throw new Error(
      `The parametric map has ${stored.length} values for ${numberOfFrames} frames of ` +
        `${rows} x ${columns}`
    );
  }

  const shared = dataset.SharedFunctionalGroupsSequence;
  const sharedMappings = parseMappings(groupItems(shared, 'RealWorldValueMappingSequence'));
  const sharedTransform = groupItem(shared, 'PixelValueTransformationSequence');
  const sharedPosition = groupItem(shared, 'PlanePositionSequence')?.ImagePositionPatient;
  const sharedOrientation = groupItem(shared, 'PlaneOrientationSequence')?.ImageOrientationPatient;
  const topLevelSources = derivedDisplaySets.asArray(dataset.SourceImageSequence);

  const frames: ParametricMapFrame[] = [];
  for (let i = 0; i < numberOfFrames; i++) {
    const group = perFrame[i];
    const frameMappings = parseMappings(groupItems(group, 'RealWorldValueMappingSequence'));
    const transform = groupItem(group, 'PixelValueTransformationSequence') ?? sharedTransform;
    const sources: ParametricMapFrame['sources'] = [];
    for (const derivation of groupItems(group, 'DerivationImageSequence')) {
      for (const source of derivedDisplaySets.asArray(derivation.SourceImageSequence)) {
        const sopInstanceUID = derivedDisplaySets.uidOf(source.ReferencedSOPInstanceUID);
        if (sopInstanceUID) {
          sources.push({ sopInstanceUID, frameNumber: toNumber(source.ReferencedFrameNumber) });
        }
      }
    }
    if (!sources.length && topLevelSources.length === numberOfFrames) {
      // Without per-frame derivation, a source image list of one item per frame.
      const sopInstanceUID = derivedDisplaySets.uidOf(topLevelSources[i]?.ReferencedSOPInstanceUID);
      if (sopInstanceUID) {
        sources.push({
          sopInstanceUID,
          frameNumber: toNumber(topLevelSources[i].ReferencedFrameNumber),
        });
      }
    }
    const rescaleSlope = toNumber(transform?.RescaleSlope);
    frames.push({
      stored: (stored as Float32Array).subarray(i * frameLength, (i + 1) * frameLength),
      mappings: frameMappings.length ? frameMappings : sharedMappings,
      rescale:
        rescaleSlope !== undefined
          ? { slope: rescaleSlope, intercept: toNumber(transform?.RescaleIntercept) ?? 0 }
          : undefined,
      sources,
      position: toVector(
        groupItem(group, 'PlanePositionSequence')?.ImagePositionPatient ?? sharedPosition,
        3
      ),
      orientation: toVector(
        groupItem(group, 'PlaneOrientationSequence')?.ImageOrientationPatient ?? sharedOrientation,
        6
      ),
    });
  }

  return {
    SOPInstanceUID: derivedDisplaySets.uidOf(dataset.SOPInstanceUID),
    FrameOfReferenceUID: derivedDisplaySets.uidOf(dataset.FrameOfReferenceUID),
    rows,
    columns,
    frames,
  };
}

/** Reads a Part 10 Parametric Map. */
export function readParametricMap(arrayBuffer: ArrayBuffer): ParametricMap {
  const { DicomMessage, DicomMetaDictionary } = dcmjs.data;
  const dicomData = DicomMessage.readFile(arrayBuffer);
  const dataset = DicomMetaDictionary.naturalizeDataset(dicomData.dict);
  dataset._meta = DicomMetaDictionary.namifyDataset(dicomData.meta);
  return parseParametricMap(dataset);
}

const inRange = (mapping: RealWorldValueMapping, value: number) =>
  (mapping.first === undefined || value >= mapping.first) &&
  (mapping.last === undefined || value <= mapping.last);

/**
 * The mapping of each stored value of a frame. Several mappings with value
 * ranges split the stored values between them. Several mappings without
 * ranges map the same values to other quantities or units: the first one
 * gives the values, and the display set lists all of them.
 */
function mappingFor(frame: ParametricMapFrame) {
  const { mappings } = frame;
  if (mappings.length <= 1) {
    return () => mappings[0];
  }
  const ranged = mappings.every(
    mapping => mapping.first !== undefined || mapping.last !== undefined
  );
  if (!ranged) {
    return () => mappings[0];
  }
  return (value: number) => mappings.find(mapping => inRange(mapping, value));
}

const sameUnits = (a?: MeasurementUnits, b?: MeasurementUnits) =>
  (a?.CodeValue ?? '') === (b?.CodeValue ?? '') &&
  (a?.CodingSchemeDesignator ?? '') === (b?.CodingSchemeDesignator ?? '');

/**
 * Writes the real-world values of a frame into `out` at `offset`: the stored
 * values through the frame's real-world value mapping, else through its
 * Pixel Value Transformation, else as stored. A value that maps to no finite
 * number is written as 0 and counted.
 *
 * @returns the mappings that were used, and the count of non-finite values
 */
export function writeRealWorldValues(
  frame: ParametricMapFrame,
  out: Float32Array,
  offset: number
): { used: Set<RealWorldValueMapping>; nonFiniteCount: number } {
  const { stored, rescale } = frame;
  const pick = mappingFor(frame);
  const used = new Set<RealWorldValueMapping>();
  let nonFiniteCount = 0;
  for (let i = 0; i < stored.length; i++) {
    const value = stored[i];
    let mapped: number;
    if (frame.mappings.length) {
      const mapping = pick(value);
      if (!mapping) {
        mapped = NaN;
      } else {
        used.add(mapping);
        mapped = mapping.lut
          ? Number(mapping.lut[Math.round(value - (mapping.first ?? 0))])
          : value * mapping.slope + mapping.intercept;
      }
    } else if (rescale) {
      mapped = value * rescale.slope + rescale.intercept;
    } else {
      mapped = value;
    }
    if (Number.isFinite(mapped)) {
      out[offset + i] = mapped;
    } else {
      out[offset + i] = 0;
      nonFiniteCount += 1;
    }
  }
  return { used, nonFiniteCount };
}

const near = (a: number[] | undefined, b: number[] | undefined, tolerance: number) =>
  !!a && !!b && a.length === b.length && a.every((value, i) => Math.abs(value - b[i]) <= tolerance);

/**
 * The source image of each frame of a map: the image of the frame's source
 * SOP instance (and frame), else the one image at the frame's position. It
 * never guesses: a frame that names no source image and is at no single
 * source position, two frames on one image, a frame of another size or plane
 * orientation, all throw.
 *
 * @returns for each frame, the index of its source image
 */
export function matchFramesToSourceImages(
  map: ParametricMap,
  sources: SourceImage[],
  { positionTolerance = 0.01, orientationTolerance = 1e-3 } = {}
): number[] {
  const bySop = new Map<string, number[]>();
  sources.forEach((source, index) => {
    if (source.sopInstanceUID) {
      const indices = bySop.get(source.sopInstanceUID) ?? [];
      indices.push(index);
      bySop.set(source.sopInstanceUID, indices);
    }
  });
  const taken = new Map<number, number>();

  return map.frames.map((frame, frameIndex) => {
    let match: number | undefined;
    for (const reference of frame.sources) {
      const indices = (bySop.get(reference.sopInstanceUID) ?? []).filter(
        index =>
          reference.frameNumber === undefined ||
          (sources[index].frameNumber ?? 1) === reference.frameNumber
      );
      if (indices.length === 1) {
        match = indices[0];
        break;
      }
    }
    if (match === undefined && frame.position) {
      const indices = sources
        .map((source, index) => ({ source, index }))
        .filter(
          ({ source }) =>
            (!map.FrameOfReferenceUID ||
              !source.frameOfReferenceUID ||
              source.frameOfReferenceUID === map.FrameOfReferenceUID) &&
            near(source.position, frame.position, positionTolerance)
        )
        .map(({ index }) => index);
      if (indices.length === 1) {
        match = indices[0];
      }
    }
    if (match === undefined) {
      throw new Error(
        `Frame ${frameIndex + 1} of the parametric map is on no image of the display set it references`
      );
    }
    const source = sources[match];
    if (source.rows !== map.rows || source.columns !== map.columns) {
      throw new Error(
        `Frame ${frameIndex + 1} of the parametric map is ${map.rows} x ${map.columns} on an ` +
          `image of ${source.rows} x ${source.columns}; resampling is not supported`
      );
    }
    if (
      frame.orientation &&
      source.orientation &&
      !near(frame.orientation, source.orientation, orientationTolerance)
    ) {
      throw new Error(
        `Frame ${frameIndex + 1} of the parametric map is not in the plane of its source image; ` +
          'resampling is not supported'
      );
    }
    if (taken.has(match)) {
      throw new Error(
        `Frames ${taken.get(match) + 1} and ${frameIndex + 1} of the parametric map are on one ` +
          'source image; a map with several values per voxel is not supported'
      );
    }
    taken.set(match, frameIndex);
    return match;
  });
}

/**
 * The real-world values of a map over its source images: one slice of
 * values for each source image, in the order of the source images. A source
 * image that no frame covers reads 0. The values of all frames must be in one
 * unit.
 */
export function buildParametricMapVolume(
  map: ParametricMap,
  sources: SourceImage[]
): ParametricMapVolume {
  const frameIndexOfSource = matchFramesToSourceImages(map, sources);
  const sliceLength = map.rows * map.columns;
  const values = new Float32Array(sliceLength * sources.length);
  const covered = sources.map(() => false);
  const mappings: RealWorldValueMapping[] = [];
  let nonFiniteCount = 0;
  let min = Infinity;
  let max = -Infinity;

  map.frames.forEach((frame, frameIndex) => {
    const sourceIndex = frameIndexOfSource[frameIndex];
    const offset = sourceIndex * sliceLength;
    const result = writeRealWorldValues(frame, values, offset);
    nonFiniteCount += result.nonFiniteCount;
    result.used.forEach(mapping => {
      if (!mappings.includes(mapping)) {
        mappings.push(mapping);
      }
    });
    covered[sourceIndex] = true;
    for (let i = offset; i < offset + sliceLength; i++) {
      const value = values[i];
      if (value < min) {
        min = value;
      }
      if (value > max) {
        max = value;
      }
    }
  });

  const units = mappings.find(mapping => mapping.units)?.units;
  if (mappings.some(mapping => !sameUnits(mapping.units, units))) {
    throw new Error('The frames of the parametric map have values in different units');
  }
  return {
    values,
    covered,
    range: Number.isFinite(min) ? [min, max] : [0, 0],
    units,
    mappings: [...new Set([...mappings, ...map.frames.flatMap(frame => frame.mappings)])],
    nonFiniteCount,
  };
}
