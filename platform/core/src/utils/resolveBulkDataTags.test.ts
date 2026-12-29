import { TextEncoder, TextDecoder } from 'util';
import {
  decodeNumericBulkData,
  resolveBulkDataTags,
  registerResolvedBulkDataTags,
  getResolvedBulkDataTags,
} from './resolveBulkDataTags';

// jsdom does not expose TextEncoder/TextDecoder; the Node util implementations
// are spec-compatible and match what browsers provide at runtime.
Object.assign(globalThis, { TextEncoder, TextDecoder });

// A copy, so that the buffer is an ArrayBuffer of exactly the text's bytes.
const textBuffer = (s: string): ArrayBuffer => Uint8Array.from(new TextEncoder().encode(s)).buffer;
const float32Buffer = (n: number): ArrayBuffer => new Float32Array([n]).buffer;
const float64Buffer = (n: number): ArrayBuffer => new Float64Array([n]).buffer;

describe('decodeNumericBulkData', () => {
  it('decodes a space-padded DS string (Philips SUVScaleFactor)', () => {
    // The actual bytes returned by Orthanc for (7053,1000): "0.00038 "
    expect(decodeNumericBulkData(textBuffer('0.00038 '))).toBeCloseTo(0.00038, 8);
  });

  it('decodes a plain DS string', () => {
    expect(decodeNumericBulkData(textBuffer('1.881732'))).toBeCloseTo(1.881732, 6);
  });

  it('decodes a NUL-padded DS string', () => {
    // Some servers pad DS/IS values with NUL (0x00) rather than space; trim()
    // does not strip NUL, so this guards the explicit NUL handling in decodeText.
    expect(decodeNumericBulkData(textBuffer('0.00038\0'))).toBeCloseTo(0.00038, 8);
  });

  it('decodes scientific notation', () => {
    expect(decodeNumericBulkData(textBuffer('3.8e-4'))).toBeCloseTo(0.00038, 8);
  });

  it('takes the first value of a multi-valued DS string', () => {
    expect(decodeNumericBulkData(textBuffer('1.5\\2.5'))).toBe(1.5);
  });

  it('decodes a 4-byte little-endian FL value', () => {
    expect(decodeNumericBulkData(float32Buffer(0.00038))).toBeCloseTo(0.00038, 7);
  });

  it('decodes an 8-byte little-endian FD value', () => {
    expect(decodeNumericBulkData(float64Buffer(0.00038))).toBeCloseTo(0.00038, 12);
  });

  it('accepts a typed-array view, not just an ArrayBuffer', () => {
    expect(decodeNumericBulkData(new Uint8Array(textBuffer('2.0')))).toBe(2);
  });

  it('returns undefined for an empty buffer', () => {
    expect(decodeNumericBulkData(new ArrayBuffer(0))).toBeUndefined();
  });

  it('returns undefined for non-numeric text', () => {
    expect(decodeNumericBulkData(textBuffer('not-a-number'))).toBeUndefined();
  });

  it('returns undefined for null / undefined / non-buffer input', () => {
    expect(decodeNumericBulkData(null)).toBeUndefined();
    expect(decodeNumericBulkData(undefined)).toBeUndefined();
    expect(decodeNumericBulkData({ BulkDataURI: 'http://x' })).toBeUndefined();
  });
});

describe('resolveBulkDataTags', () => {
  it('decodes inline private values before the PET series is published', async () => {
    const instance = {
      '7053:Philips PET Private Group': {
        x00: { InlineBinary: btoa('0.00038 ') },
        x09: { InlineBinary: btoa(String.fromCharCode(...new Uint8Array(float32Buffer(3.5)))) },
      },
      '0009:GEMS_PETD_01': { x0d: { InlineBinary: btoa('20130606113000.00 ') } },
    };
    await resolveBulkDataTags([instance]);
    expect(instance['7053:Philips PET Private Group'].x00).toBeCloseTo(0.00038, 8);
    expect(instance['7053:Philips PET Private Group'].x09).toBe(3.5);
    expect(instance['0009:GEMS_PETD_01'].x0d).toBe('20130606113000.00');
  });

  it('preserves GE date-time precision and spelling when reading a bulk URI', async () => {
    const value = { retrieveBulkData: jest.fn(async () => textBuffer('20130606113000.123400\0')) };
    const instance = { '0009100D': value };
    await resolveBulkDataTags([instance]);
    expect(instance['0009100D']).toBe('20130606113000.123400');
    expect(value.retrieveBulkData).toHaveBeenCalledTimes(1);
  });

  it('leaves malformed inline values unscaled without disturbing another instance', async () => {
    const broken = { InlineBinary: '0.25!' };
    const first = { [SUV_TAG]: broken };
    const second = { [SUV_TAG]: { InlineBinary: btoa('1.2 ') } };
    await resolveBulkDataTags([first, second]);
    expect(first[SUV_TAG]).toBe(broken);
    expect(second[SUV_TAG]).toBe(1.2);
  });

  const SUV_TAG = '70531000';
  const AC_TAG = '70531009';

  it('registers the Philips PET scalar tags by default', () => {
    expect(getResolvedBulkDataTags()).toEqual(expect.arrayContaining([SUV_TAG, AC_TAG]));
  });

  it('resolves a Philips bulkdata tag to a number via retrieveBulkData', async () => {
    const instance: Record<string, unknown> = {
      Modality: 'PT',
      [SUV_TAG]: {
        BulkDataURI: 'http://x/bulk/70531000',
        retrieveBulkData: jest.fn().mockResolvedValue(textBuffer('0.00038 ')),
      },
    };

    await resolveBulkDataTags([instance]);

    expect(instance[SUV_TAG]).toBeCloseTo(0.00038, 8);
  });

  it('resolves both Philips scalar tags', async () => {
    const instance: Record<string, unknown> = {
      Modality: 'PT',
      [SUV_TAG]: {
        BulkDataURI: 'http://x/1',
        retrieveBulkData: jest.fn().mockResolvedValue(textBuffer('0.00038')),
      },
      [AC_TAG]: {
        BulkDataURI: 'http://x/2',
        retrieveBulkData: jest.fn().mockResolvedValue(textBuffer('1.881732')),
      },
    };

    await resolveBulkDataTags([instance]);

    expect(instance[SUV_TAG]).toBeCloseTo(0.00038, 8);
    expect(instance[AC_TAG]).toBeCloseTo(1.881732, 6);
  });

  it('writes the number into the dcmjs 1.0 private block, so a copy keeps it', async () => {
    const instance: Record<string, unknown> = {
      Modality: 'PT',
      '7053:Philips PET Private Group': {
        creator: 'Philips PET Private Group',
        reservedBlock: 0x11,
        x00: {
          BulkDataURI: 'http://x/bulk/70531100',
          retrieveBulkData: jest.fn().mockResolvedValue(textBuffer('0.00038 ')),
        },
      },
    };

    await resolveBulkDataTags([instance]);

    const copy = JSON.parse(JSON.stringify(instance));
    expect(copy['7053:Philips PET Private Group'].x00).toBeCloseTo(0.00038, 8);
  });

  it('keeps the Philips creator, and leaves the block of another creator alone', async () => {
    registerResolvedBulkDataTags(SUV_TAG);
    const retrieveBulkData = jest.fn().mockResolvedValue(textBuffer('0.5'));
    const philipsBlock: Record<string, unknown> = {
      creator: 'Philips PET Private Group',
      reservedBlock: 0x11,
      x00: {
        BulkDataURI: 'http://x/philips',
        retrieveBulkData: jest.fn().mockResolvedValue(textBuffer('0.00038')),
      },
    };
    const instance: Record<string, unknown> = {
      Modality: 'PT',
      '7053:Philips PET Private Group': philipsBlock,
    };
    // A dcmjs 1.0 alias of block 0x10, which another vendor reserves.
    const other = { BulkDataURI: 'http://x/other', retrieveBulkData };
    Object.defineProperty(instance, SUV_TAG, { value: other, enumerable: false, writable: true });

    await resolveBulkDataTags([instance]);

    // Written in place, into the block of the Philips creator.
    expect(instance['7053:Philips PET Private Group']).toBe(philipsBlock);
    expect(philipsBlock.x00).toBeCloseTo(0.00038, 8);
    expect(retrieveBulkData).not.toHaveBeenCalled();
    expect(instance[SUV_TAG]).toBe(other);
  });

  it('resolves registered tags regardless of modality', async () => {
    const instance: Record<string, unknown> = {
      Modality: 'CT',
      [SUV_TAG]: {
        BulkDataURI: 'http://x',
        retrieveBulkData: jest.fn().mockResolvedValue(textBuffer('0.5')),
      },
    };

    await resolveBulkDataTags([instance]);

    expect(instance[SUV_TAG]).toBe(0.5);
  });

  it('resolves additionally registered tags', async () => {
    const CUSTOM_TAG = '00091001';
    registerResolvedBulkDataTags(CUSTOM_TAG);
    expect(getResolvedBulkDataTags()).toContain(CUSTOM_TAG);

    const instance: Record<string, unknown> = {
      [CUSTOM_TAG]: {
        BulkDataURI: 'http://x/custom',
        retrieveBulkData: jest.fn().mockResolvedValue(textBuffer('42.5')),
      },
    };

    await resolveBulkDataTags([instance]);

    expect(instance[CUSTOM_TAG]).toBe(42.5);
  });

  it('registers arrays of tags and normalizes casing', async () => {
    registerResolvedBulkDataTags(['0019100a']);
    expect(getResolvedBulkDataTags()).toContain('0019100A');

    // The naturalized dataset may key the tag in either casing.
    const instance: Record<string, unknown> = {
      '0019100a': {
        BulkDataURI: 'http://x',
        retrieveBulkData: jest.fn().mockResolvedValue(textBuffer('7')),
      },
    };

    await resolveBulkDataTags([instance]);

    expect(instance['0019100a']).toBe(7);
  });

  it('uses the cached value.Value without fetching again', async () => {
    const retrieveBulkData = jest.fn();
    const instance: Record<string, unknown> = {
      [SUV_TAG]: { BulkDataURI: 'http://x', Value: textBuffer('0.5'), retrieveBulkData },
    };

    await resolveBulkDataTags([instance]);

    expect(instance[SUV_TAG]).toBe(0.5);
    expect(retrieveBulkData).not.toHaveBeenCalled();
  });

  it('leaves an already-numeric value untouched', async () => {
    const instance: Record<string, unknown> = { [SUV_TAG]: 0.00038 };
    await resolveBulkDataTags([instance]);
    expect(instance[SUV_TAG]).toBe(0.00038);
  });

  it('leaves the value untouched when bulkdata cannot be fetched (no retrieveBulkData)', async () => {
    const value = { BulkDataURI: 'http://x' };
    const instance: Record<string, unknown> = { [SUV_TAG]: value };

    await resolveBulkDataTags([instance]);

    expect(instance[SUV_TAG]).toBe(value);
  });

  it('does not throw and leaves the value when retrieveBulkData rejects', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const value = {
      BulkDataURI: 'http://x',
      retrieveBulkData: jest.fn().mockRejectedValue(new Error('request failed')),
    };
    const instance: Record<string, unknown> = { [SUV_TAG]: value };

    await expect(resolveBulkDataTags([instance])).resolves.toBeUndefined();
    expect(instance[SUV_TAG]).toBe(value);
    warn.mockRestore();
  });

  it('is a no-op for empty / non-array input', async () => {
    await expect(resolveBulkDataTags([])).resolves.toBeUndefined();
    await expect(resolveBulkDataTags(undefined as unknown as unknown[])).resolves.toBeUndefined();
  });
});
