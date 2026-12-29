import { vec3 } from 'gl-matrix';

/** A partial list cannot be projected or used to infer missing slices. */
export function hasImagePositions(instances: readonly Record<string, unknown>[]): boolean {
  return (
    instances.length > 0 &&
    instances.every(
      ({ ImagePositionPatient: position }) =>
        Array.isArray(position) &&
        position.length === 3 &&
        position.every(
          value =>
            Number.isFinite(value) ||
            (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value)))
        )
    )
  );
}

/** Return slices in ascending position order, preserving the catalog list. */
export default function sortInstances(instances: Array<any>) {
  // Return if only one instance e.g., multiframe
  if (instances.length <= 1) {
    return instances;
  }

  const { ImagePositionPatient: referenceImagePositionPatient, ImageOrientationPatient } =
    instances[Math.floor(instances.length / 2)]; // this prevents getting scout image as test image

  if (!ImageOrientationPatient || !hasImagePositions(instances)) {
    return instances;
  }

  const rowCosineVec = vec3.fromValues(
    ImageOrientationPatient[0],
    ImageOrientationPatient[1],
    ImageOrientationPatient[2]
  );
  const colCosineVec = vec3.fromValues(
    ImageOrientationPatient[3],
    ImageOrientationPatient[4],
    ImageOrientationPatient[5]
  );

  const scanAxisNormal = vec3.cross(vec3.create(), rowCosineVec, colCosineVec);

  const distanceInstancePairs = instances.map(instance => {
    const imagePositionPatient = instance.ImagePositionPatient;

    const positionVector = vec3.create();

    vec3.sub(positionVector, referenceImagePositionPatient, imagePositionPatient);

    const distance = vec3.dot(positionVector, scanAxisNormal);

    return {
      distance,
      instance,
    };
  });

  distanceInstancePairs.sort((a, b) => b.distance - a.distance);

  const sortedInstances = distanceInstancePairs.map(a => a.instance);

  return sortedInstances;
}
