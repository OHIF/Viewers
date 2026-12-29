import { createVoxelDigests } from './segmentVoxelDigest';

type Frame = [referencedImageId: string, pixels: number[], segmentOfLabel?: Record<number, number>];

/** The digest of segment 1 over the frames, each frame's label map defaulting to its own value. */
function digestOf(frames: Frame[], segmentIndex = 1) {
  const digests = createVoxelDigests([segmentIndex]);
  for (const [referencedImageId, pixels, labels] of frames) {
    digests.addFrame(referencedImageId, Uint8Array.from(pixels), label =>
      labels ? labels[label] : label
    );
  }
  return digests.get(segmentIndex);
}

describe('createVoxelDigests', () => {
  it('gives the same digest for the same voxels, whatever label, layer, frame order or width holds them', () => {
    const loaded = digestOf([
      ['ct:0', [1, 0, 2, 1]],
      ['ct:1', [0, 0, 0, 1]],
    ]);

    // Another label value, frames in another order, a 16-bit frame.
    const digests = createVoxelDigests([1]);
    digests.addFrame('ct:1', Uint16Array.from([0, 0, 0, 300]), label => (label === 300 ? 1 : 0));
    digests.addFrame('ct:0', Uint16Array.from([300, 0, 0, 300]), label => (label === 300 ? 1 : 0));

    expect(digests.get(1)).toBe(loaded);
    expect(digestOf([['ct:0', [0, 0, 0, 0]]])).toBe(digestOf([]));
  });

  it('gives another digest for a voxel added, erased or moved to another place or image', () => {
    const loaded = digestOf([['ct:0', [1, 0, 0, 1]]]);

    expect(digestOf([['ct:0', [1, 1, 0, 1]]])).not.toBe(loaded);
    expect(digestOf([['ct:0', [1, 0, 0, 0]]])).not.toBe(loaded);
    expect(digestOf([['ct:0', [0, 1, 0, 1]]])).not.toBe(loaded);
    expect(digestOf([['ct:1', [1, 0, 0, 1]]])).not.toBe(loaded);
  });

  it('digests only the segments it was made for, and counts no voxel of another segment', () => {
    const digests = createVoxelDigests([2]);
    digests.addFrame('ct:0', Uint8Array.from([1, 2, 3, 2]), label => label);

    expect(digests.get(1)).toBeUndefined();
    expect(digests.get(2)).toBe(digestOf([['ct:0', [0, 2, 0, 2]]], 2));
    expect(digests.get(2)?.startsWith('2:')).toBe(true);
  });
});
