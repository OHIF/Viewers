/**
 * Digests of where the voxels of segments are, to tell whether the voxels of
 * a segment changed since it was loaded without keeping a copy of them.
 *
 * A digest is taken over the source image and the index of each voxel that
 * holds the segment. The layer, the label value, the frame order and the
 * frame width that hold the segment do not change it: the untouched frames
 * of a working copy give the digest they were loaded with, and so does a
 * voxel that is erased and painted back. Another set of voxels gives another
 * digest but for a chance of about 2^-64.
 */

type Sum = { count: number; a: number; b: number };

/** The 32-bit finalizer of MurmurHash3: every input bit moves every output bit. */
function mix(value: number): number {
  let hash = value | 0;
  hash ^= hash >>> 16;
  hash = Math.imul(hash, 0x85ebca6b);
  hash ^= hash >>> 13;
  hash = Math.imul(hash, 0xc2b2ae35);
  hash ^= hash >>> 16;
  return hash >>> 0;
}

/** A 32-bit hash of a string (FNV-1a, then mixed) for a seed. */
function hashText(text: string, seed: number): number {
  let hash = (0x811c9dc5 ^ seed) | 0;
  for (let i = 0; i < text.length; i++) {
    hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193);
  }
  return mix(hash);
}

export type VoxelDigests = {
  /**
   * Adds the voxels of one frame drawn on `referencedImageId`. `segmentOfLabel`
   * gives the segment index of a label value of the frame, if any.
   */
  addFrame(
    referencedImageId: string,
    pixelData: ArrayLike<number>,
    segmentOfLabel: (labelValue: number) => number | undefined
  ): void;
  /** The digest of a segment of the set, the same for the same voxels. */
  get(segmentIndex: number): string | undefined;
};

/** Digests of the voxels of the segments `segmentIndices`, filled frame by frame. */
export function createVoxelDigests(segmentIndices: Iterable<number>): VoxelDigests {
  const sums = new Map<number, Sum>();
  for (const segmentIndex of segmentIndices) {
    sums.set(segmentIndex, { count: 0, a: 0, b: 0 });
  }
  return {
    addFrame(referencedImageId, pixelData, segmentOfLabel) {
      const frameA = hashText(referencedImageId, 0);
      const frameB = hashText(referencedImageId, 0x9e3779b9);
      const sumOfLabel = new Map<number, Sum | null>();
      let lastLabel = 0;
      let sum: Sum | null | undefined = null;
      for (let i = 0; i < pixelData.length; i++) {
        const label = pixelData[i];
        if (!label) {
          continue;
        }
        // Labels come in runs.
        if (label !== lastLabel) {
          lastLabel = label;
          sum = sumOfLabel.get(label);
          if (sum === undefined) {
            sum = sums.get(segmentOfLabel(label)) ?? null;
            sumOfLabel.set(label, sum);
          }
        }
        if (!sum) {
          continue;
        }
        sum.count += 1;
        sum.a = (sum.a + mix(frameA ^ Math.imul(i + 1, 0x9e3779b1))) >>> 0;
        sum.b = (sum.b + mix(frameB + Math.imul(i + 1, 0x85ebca77))) >>> 0;
      }
    },
    get(segmentIndex) {
      const sum = sums.get(segmentIndex);
      return sum && `${sum.count}:${sum.a.toString(16)}:${sum.b.toString(16)}`;
    },
  };
}
