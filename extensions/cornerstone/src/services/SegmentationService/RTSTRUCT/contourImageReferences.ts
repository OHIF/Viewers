import { metaData } from '@cornerstonejs/core';

import { asArray } from './rtStructProvenance';

/** A ContourImageSequence item (or any image reference item). */
export type ImageReference = {
  ReferencedSOPClassUID?: unknown;
  ReferencedSOPInstanceUID?: unknown;
  ReferencedFrameNumber?: unknown;
};

/** The SOP instance and frame of an image. */
export type ImageIdentity = {
  sopInstanceUID: string;
  sopClassUID?: string;
  /** One-based; 1 for a single-frame image. */
  frameNumber: number;
  numberOfFrames: number;
};

const uidOf = (value: unknown): string | undefined => {
  const uid = Array.isArray(value) ? value[0] : value;
  return typeof uid === 'string' && uid ? uid : undefined;
};

/** The SOP instance and frame of an image id, from the metadata providers. */
export function getImageIdentity(imageId: string): ImageIdentity | undefined {
  const frame = metaData.get('frameModule', imageId) as
    | {
        sopInstanceUID?: string;
        sopClassUID?: string;
        frameNumber?: number;
        numberOfFrames?: number;
      }
    | undefined;
  const sop = metaData.get('sopCommonModule', imageId) as
    | { sopInstanceUID?: string; sopClassUID?: string }
    | undefined;
  const instance = (
    frame?.sopInstanceUID || sop?.sopInstanceUID ? undefined : metaData.get('instance', imageId)
  ) as { SOPInstanceUID?: string; SOPClassUID?: string; NumberOfFrames?: number } | undefined;
  const sopInstanceUID = uidOf(
    frame?.sopInstanceUID ?? sop?.sopInstanceUID ?? instance?.SOPInstanceUID
  );
  if (!sopInstanceUID) {
    return undefined;
  }
  const numberOfFrames = Number(frame?.numberOfFrames ?? instance?.NumberOfFrames) || 1;
  return {
    sopInstanceUID,
    sopClassUID: uidOf(frame?.sopClassUID ?? sop?.sopClassUID ?? instance?.SOPClassUID),
    frameNumber: Number(frame?.frameNumber) || 1,
    numberOfFrames,
  };
}

const frameKey = (sopInstanceUID: string, frameNumber: number) =>
  `${sopInstanceUID}\u0000${frameNumber}`;

/**
 * Finds the image ids of image references, among the given image ids. A
 * reference names one image when it names a single-frame instance, or one
 * frame of a multi-frame instance; a reference to several frames, or to a
 * multi-frame instance without a frame, names no single image.
 */
export function createImageIdLookup(imageIds: Iterable<string | undefined>) {
  const byFrame = new Map<string, string>();
  const identities = new Map<string, ImageIdentity>();
  for (const imageId of imageIds) {
    if (!imageId || identities.has(imageId)) {
      continue;
    }
    const identity = getImageIdentity(imageId);
    if (!identity) {
      continue;
    }
    identities.set(imageId, identity);
    const key = frameKey(identity.sopInstanceUID, identity.frameNumber);
    if (!byFrame.has(key)) {
      byFrame.set(key, imageId);
    }
  }

  return {
    /** The image id that a reference names, if it names one image held here. */
    imageIdOf(reference: ImageReference | undefined): string | undefined {
      const sopInstanceUID = uidOf(reference?.ReferencedSOPInstanceUID);
      if (!sopInstanceUID) {
        return undefined;
      }
      const frames = asArray<unknown>(reference.ReferencedFrameNumber)
        .map(Number)
        .filter(Number.isFinite);
      if (frames.length > 1) {
        return undefined;
      }
      const imageId = byFrame.get(frameKey(sopInstanceUID, frames[0] ?? 1));
      if (!imageId) {
        return undefined;
      }
      // A multi-frame instance needs the frame to name one image.
      return frames.length || identities.get(imageId).numberOfFrames <= 1 ? imageId : undefined;
    },
    /** The SOP instance and frame of an image id held here. */
    identityOf(imageId: string): ImageIdentity | undefined {
      return identities.get(imageId);
    },
  };
}

export type ImageIdLookup = ReturnType<typeof createImageIdLookup>;
