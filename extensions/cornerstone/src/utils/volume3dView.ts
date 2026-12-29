import { vec3 } from 'gl-matrix';
import { Enums, type Types, type VolumeViewport3D } from '@cornerstonejs/core';

export type ViewDirection = 'S' | 'I' | 'R' | 'L' | 'A' | 'P';

/** Degrees per second for each step of the spin speed. */
export const SPIN_DEGREES_PER_SECOND = 18;

// Patient axes are LPS: +x left, +y posterior, +z superior. `offset` points from the
// focal point to the camera, so 'A' puts the camera anterior, looking posterior.
const VIEW_DIRECTIONS: Record<ViewDirection, { offset: vec3; viewUp: Types.Point3 }> = {
  S: { offset: [0, 0, 1], viewUp: [0, 1, 0] },
  I: { offset: [0, 0, -1], viewUp: [0, -1, 0] }, // anterior up, as the CS3D orientation cube
  R: { offset: [-1, 0, 0], viewUp: [0, 0, 1] },
  L: { offset: [1, 0, 0], viewUp: [0, 0, 1] },
  A: { offset: [0, -1, 0], viewUp: [0, 0, 1] },
  P: { offset: [0, 1, 0], viewUp: [0, 0, 1] },
};

function isVolume3D(viewport: Types.IViewport | undefined): viewport is VolumeViewport3D {
  return viewport?.type === Enums.ViewportType.VOLUME_3D;
}

/** Moves the camera of a volume3d viewport to look from an anatomical direction. */
export function setVolume3DViewDirection(
  viewport: Types.IViewport | undefined,
  direction: ViewDirection
): void {
  const view = VIEW_DIRECTIONS[direction];
  if (!isVolume3D(viewport) || !view) {
    return;
  }
  const { focalPoint, position } = viewport.getViewState();
  const distance = vec3.distance(position, focalPoint) || 1;
  const newPosition = vec3.scaleAndAdd(vec3.create(), focalPoint, view.offset, distance);
  viewport.setViewState({
    focalPoint,
    position: [...newPosition] as Types.Point3,
    viewUp: view.viewUp,
  });
  viewport.render();
}

/**
 * Orbits the camera of a volume3d viewport about the patient superior (z) axis through
 * the focal point. Returns false when the viewport is not a volume3d viewport.
 */
export function rotateVolume3D(viewport: Types.IViewport | undefined, degrees: number): boolean {
  if (!isVolume3D(viewport)) {
    return false;
  }
  const { focalPoint, position, viewUp } = viewport.getViewState();
  const radians = (degrees * Math.PI) / 180;
  const newPosition = vec3.rotateZ(vec3.create(), position, focalPoint, radians);
  const newViewUp = vec3.rotateZ(vec3.create(), viewUp, [0, 0, 0], radians);
  viewport.setViewState({
    focalPoint,
    position: [...newPosition] as Types.Point3,
    viewUp: [...newViewUp] as Types.Point3,
  });
  viewport.render();
  return true;
}

const spinSpeeds = new Map<string, number>();
let frameId: number | undefined;
let lastTime = 0;
let getViewport: (viewportId: string) => Types.IViewport | undefined = () => undefined;

function spinTick(now: number) {
  const seconds = (now - lastTime) / 1000;
  lastTime = now;
  spinSpeeds.forEach((speed, viewportId) => {
    const degrees = -speed * SPIN_DEGREES_PER_SECOND * seconds;
    if (!rotateVolume3D(getViewport(viewportId), degrees)) {
      spinSpeeds.delete(viewportId);
    }
  });
  frameId = spinSpeeds.size ? requestAnimationFrame(spinTick) : undefined;
}

export function getVolume3DSpin(viewportId: string): number {
  return spinSpeeds.get(viewportId) ?? 0;
}

/**
 * Sets the spin speed of a volume3d viewport; 0 stops it. The spin stops by itself when
 * the viewport is gone or is no longer a volume3d viewport.
 */
export function setVolume3DSpin(
  viewportId: string,
  speed: number,
  viewportLookup: (viewportId: string) => Types.IViewport | undefined
): void {
  getViewport = viewportLookup;
  if (speed) {
    spinSpeeds.set(viewportId, speed);
  } else {
    spinSpeeds.delete(viewportId);
  }
  if (spinSpeeds.size && frameId === undefined) {
    lastTime = performance.now();
    frameId = requestAnimationFrame(spinTick);
  }
}
