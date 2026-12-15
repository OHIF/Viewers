import toNumber from './toNumber';
import sortInstancesByPosition from './sortInstancesByPosition';

// TODO: Is 10% a reasonable spacingTolerance for spacing?
const spacingTolerance = 0.2;
const iopTolerance = 0.01;
// Real slice spacing is on the order of millimetres; a set of frames whose
// positions all fall within this distance occupies a single location and has no
// through-plane extent to reconstruct (e.g. a cine / multi-time series).
const zeroExtentTolerance = 0.01;

/**
 * Checks if a series is reconstructable to a 3D volume.
 *
 * @param {Object[]} instances An array of `OHIFInstanceMetadata` objects.
 */
export default function isDisplaySetReconstructable(instances, appConfig) {
  const definedInstances = instances?.filter(Boolean) || [];

  if (!definedInstances.length) {
    return { value: false };
  }
  const firstInstance = definedInstances[0];

  const isMultiframe = (firstInstance.NumberOfFrames || 0) > 1;

  if (appConfig) {
    const rows = toNumber(firstInstance.Rows);
    const columns = toNumber(firstInstance.Columns);

    if (rows > appConfig.max3DTextureSize || columns > appConfig.max3DTextureSize) {
      return { value: false };
    }
  }
  // We used to check is reconstructable modalities here, but the logic is removed
  // in favor of the calculation by metadata (orientation and positions)

  // Can't reconstruct if we only have one image.
  if (!isMultiframe && definedInstances.length === 1) {
    return { value: false };
  }

  // Can't reconstruct if all instances don't have the ImagePositionPatient or PixelSpacing.
  if (
    !isMultiframe &&
    !definedInstances.every(
      instance => instance.ImagePositionPatient?.length && instance.PixelSpacing?.length
    )
  ) {
    return { value: false };
  }

  const sortedInstances = sortInstancesByPosition(definedInstances);

  return isMultiframe ? processMultiframe(sortedInstances[0]) : processSingleframe(sortedInstances);
}

function hasPixelMeasurements(multiFrameInstance) {
  const perFrameSequence = multiFrameInstance.PerFrameFunctionalGroupsSequence?.[0];
  const sharedSequence = multiFrameInstance.SharedFunctionalGroupsSequence;

  return (
    Boolean(perFrameSequence?.PixelMeasuresSequence) ||
    Boolean(sharedSequence?.PixelMeasuresSequence) ||
    Boolean(
      multiFrameInstance.PixelSpacing?.length &&
        (multiFrameInstance.SliceThickness || multiFrameInstance.SpacingBetweenFrames)
    )
  );
}

function hasOrientation(multiFrameInstance) {
  const sharedSequence = multiFrameInstance.SharedFunctionalGroupsSequence;
  const perFrameSequence = multiFrameInstance.PerFrameFunctionalGroupsSequence?.[0];

  return (
    Boolean(sharedSequence?.PlaneOrientationSequence) ||
    Boolean(perFrameSequence?.PlaneOrientationSequence) ||
    Boolean(
      multiFrameInstance.ImageOrientationPatient?.length ||
        multiFrameInstance.DetectorInformationSequence?.[0]?.ImageOrientationPatient
    )
  );
}

function hasPosition(multiFrameInstance) {
  const perFrameSequence = multiFrameInstance.PerFrameFunctionalGroupsSequence?.[0];

  return (
    Boolean(perFrameSequence?.PlanePositionSequence) ||
    Boolean(perFrameSequence?.CTPositionSequence) ||
    Boolean(
      multiFrameInstance.ImagePositionPatient?.length ||
        multiFrameInstance.DetectorInformationSequence?.[0]?.ImagePositionPatient
    )
  );
}

function isNMReconstructable(multiFrameInstance) {
  const imageSubType = multiFrameInstance.ImageType?.[2];
  return imageSubType === 'RECON TOMO' || imageSubType === 'RECON GATED TOMO';
}

/**
 * Whether a multi-frame instance has PixelSpacing at the root, in the shared
 * functional groups, or in the per-frame functional groups.
 *
 * @param {Object} multiFrameInstance
 */
function hasPixelSpacing(multiFrameInstance) {
  const { PixelSpacing, SharedFunctionalGroupsSequence, PerFrameFunctionalGroupsSequence } =
    multiFrameInstance;

  return Boolean(
    PixelSpacing?.length ||
      SharedFunctionalGroupsSequence?.[0]?.PixelMeasuresSequence?.[0]?.PixelSpacing?.length ||
      PerFrameFunctionalGroupsSequence?.[0]?.PixelMeasuresSequence?.[0]?.PixelSpacing?.length
  );
}

function processMultiframe(multiFrameInstance) {
  if (!hasPixelSpacing(multiFrameInstance)) {
    console.log('No image pixel spacing information, not reconstructable');
    return { value: false };
  }

  // If we don't have the PixelMeasuresSequence, then the pixel spacing and
  // slice thickness isn't specified or is changing and we can't reconstruct
  // the dataset.
  if (!hasPixelMeasurements(multiFrameInstance)) {
    return { value: false };
  }

  if (!hasOrientation(multiFrameInstance)) {
    console.log('No image orientation information, not reconstructable');
    return { value: false };
  }

  if (!hasPosition(multiFrameInstance)) {
    console.log('No image position information, not reconstructable');
    return { value: false };
  }

  if (multiFrameInstance.Modality.includes('NM') && !isNMReconstructable(multiFrameInstance)) {
    return { value: false };
  }

  // A multi-frame cine / multi-time series is many frames acquired at a single
  // location (every frame shares one ImagePositionPatient), so it has no
  // through-plane extent: building a volume yields zero slice spacing that
  // renders black in every MPR plane. Treat it as non-reconstructable rather
  // than a degenerate volume.
  if (hasSingleSpatialLocation(getPerFramePositions(multiFrameInstance))) {
    return { value: false };
  }

  // TODO - check spacing consistency
  return { value: true };
}

function processSingleframe(instances) {
  const firstImage = instances[0];
  const firstImageRows = toNumber(firstImage.Rows);
  const firstImageColumns = toNumber(firstImage.Columns);
  const firstImageSamplesPerPixel = toNumber(firstImage.SamplesPerPixel);
  const firstImageOrientationPatient = toNumber(firstImage.ImageOrientationPatient);
  const firstImagePositionPatient = toNumber(firstImage.ImagePositionPatient);

  // Can't reconstruct if we:
  // -- Have a different dimensions within a displaySet.
  // -- Have a different number of components within a displaySet.
  // -- Have different orientations within a displaySet.
  for (let i = 1; i < instances.length; i++) {
    const instance = instances[i];
    const { Rows, Columns, SamplesPerPixel, ImageOrientationPatient } = instance;

    const imageOrientationPatient = toNumber(ImageOrientationPatient);

    if (
      Rows !== firstImageRows ||
      Columns !== firstImageColumns ||
      SamplesPerPixel !== firstImageSamplesPerPixel ||
      !_isSameOrientation(imageOrientationPatient, firstImageOrientationPatient)
    ) {
      return { value: false };
    }
  }

  // Many single-frame instances acquired at one location (a cine / multi-time
  // series) share one ImagePositionPatient and have no through-plane extent, so
  // they can't form a volume. Guard it explicitly instead of relying on the
  // degenerate zero-spacing path below.
  if (
    hasSingleSpatialLocation(instances.map(instance => toNumber(instance.ImagePositionPatient)))
  ) {
    return { value: false };
  }

  let missingFrames = 0;
  let averageSpacingBetweenFrames;

  // Check if frame spacing is approximately equal within a spacingTolerance.
  // If spacing is on a uniform grid but we are missing frames,
  // Allow reconstruction, but pass back the number of missing frames.
  if (instances.length > 2) {
    const lastIpp = toNumber(instances[instances.length - 1].ImagePositionPatient);

    // We can't reconstruct if we are missing ImagePositionPatient values
    if (!firstImagePositionPatient || !lastIpp) {
      return { value: false };
    }

    averageSpacingBetweenFrames =
      _getPerpendicularDistance(firstImagePositionPatient, lastIpp) / (instances.length - 1);

    let previousImagePositionPatient = firstImagePositionPatient;

    for (let i = 1; i < instances.length; i++) {
      const instance = instances[i];
      // Todo: get metadata from OHIF.MetadataProvider
      const imagePositionPatient = toNumber(instance.ImagePositionPatient);

      const spacingBetweenFrames = _getPerpendicularDistance(
        imagePositionPatient,
        previousImagePositionPatient
      );
      const spacingIssue = _getSpacingIssue(spacingBetweenFrames, averageSpacingBetweenFrames);

      if (spacingIssue) {
        const issue = spacingIssue.issue;

        if (issue === reconstructionIssues.MISSING_FRAMES) {
          missingFrames += spacingIssue.missingFrames;
        } else if (issue === reconstructionIssues.IRREGULAR_SPACING) {
          return { value: false };
        }
      }

      previousImagePositionPatient = imagePositionPatient;
    }
  }

  return { value: true, averageSpacingBetweenFrames };
}

function _isSameOrientation(iop1, iop2) {
  if (iop1 === undefined || iop2 === undefined) {
    return;
  }

  return (
    Math.abs(iop1[0] - iop2[0]) < iopTolerance &&
    Math.abs(iop1[1] - iop2[1]) < iopTolerance &&
    Math.abs(iop1[2] - iop2[2]) < iopTolerance &&
    Math.abs(iop1[3] - iop2[3]) < iopTolerance &&
    Math.abs(iop1[4] - iop2[4]) < iopTolerance &&
    Math.abs(iop1[5] - iop2[5]) < iopTolerance
  );
}

/**
 * Checks for spacing issues.
 *
 * @param {number} spacing The spacing between two frames.
 * @param {number} averageSpacing The average spacing between all frames.
 *
 * @returns {Object} An object containing the issue and extra information if necessary.
 */
function _getSpacingIssue(spacing, averageSpacing) {
  const equalWithinTolerance =
    Math.abs(spacing - averageSpacing) < averageSpacing * spacingTolerance;

  if (equalWithinTolerance) {
    return;
  }

  const multipleOfAverageSpacing = spacing / averageSpacing;

  const numberOfSpacings = Math.round(multipleOfAverageSpacing);

  const errorForEachSpacing =
    Math.abs(spacing - numberOfSpacings * averageSpacing) / numberOfSpacings;

  if (errorForEachSpacing < spacingTolerance * averageSpacing) {
    return {
      issue: reconstructionIssues.MISSING_FRAMES,
      missingFrames: numberOfSpacings - 1,
    };
  }

  return { issue: reconstructionIssues.IRREGULAR_SPACING };
}

function _getPerpendicularDistance(a, b) {
  return Math.sqrt(Math.pow(a[0] - b[0], 2) + Math.pow(a[1] - b[1], 2) + Math.pow(a[2] - b[2], 2));
}

function isValidImagePosition(position) {
  return Array.isArray(position) && position.length === 3 && position.every(Number.isFinite);
}

/**
 * True when two or more frame positions are known and all collapse to one
 * spatial location, so the series has no through-plane extent to reconstruct.
 * Returns false whenever this can't be determined confidently (fewer than two
 * valid positions), so a genuine volume is never wrongly blocked.
 *
 * @param {Array} positions The `ImagePositionPatient` of each frame.
 */
function hasSingleSpatialLocation(positions) {
  const validPositions = positions.filter(isValidImagePosition);
  if (validPositions.length < 2) {
    return false;
  }
  const origin = validPositions[0];
  return validPositions.every(
    position => _getPerpendicularDistance(position, origin) < zeroExtentTolerance
  );
}

/**
 * The `ImagePositionPatient` of every frame of a multi-frame instance.
 *
 * Prefers the per-frame functional groups, but only once they carry the two
 * valid positions `hasSingleSpatialLocation` needs to decide anything. Below
 * that, falls back to the *shared* functional group broadcast to the frame
 * count: a single-location cine has one constant position, which the more
 * common DICOM encoding stores in `SharedFunctionalGroupsSequence` rather than
 * repeating it per frame. Without this fallback a per-frame sequence that is
 * absent — or present but too sparse to judge — would hide the constant
 * position, so the single-location check would never fire and the degenerate
 * volume would be wrongly reported reconstructable. Empty when neither source
 * carries enough to inspect confidently.
 *
 * @param {Object} multiFrameInstance
 */
function getPerFramePositions(multiFrameInstance) {
  const perFrameSequence = multiFrameInstance.PerFrameFunctionalGroupsSequence;
  if (Array.isArray(perFrameSequence)) {
    const perFramePositions = perFrameSequence.map(group =>
      toNumber(group?.PlanePositionSequence?.[0]?.ImagePositionPatient)
    );
    if (perFramePositions.filter(isValidImagePosition).length >= 2) {
      return perFramePositions;
    }
  }

  const sharedPosition = toNumber(
    multiFrameInstance.SharedFunctionalGroupsSequence?.[0]?.PlanePositionSequence?.[0]
      ?.ImagePositionPatient
  );
  if (!isValidImagePosition(sharedPosition)) {
    return [];
  }
  const frameCount = Number(multiFrameInstance.NumberOfFrames) || perFrameSequence?.length || 0;
  return new Array(frameCount).fill(sharedPosition);
}

const constructableModalities = ['MR', 'CT', 'PT', 'NM'];
const reconstructionIssues = {
  MISSING_FRAMES: 'missingframes',
  IRREGULAR_SPACING: 'irregularspacing',
};

export {
  hasPixelMeasurements,
  hasPixelSpacing,
  hasOrientation,
  hasPosition,
  isNMReconstructable,
  _isSameOrientation,
  _getSpacingIssue,
  _getPerpendicularDistance,
  hasSingleSpatialLocation,
  getPerFramePositions,
  reconstructionIssues,
  constructableModalities,
};
