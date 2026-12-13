import { annotation, display } from '@cornerstonejs/tools';
import addSRAnnotation from './addSRAnnotation';

const displaySet = { displaySetInstanceUID: 'ct', FrameOfReferenceUID: 'frame' };
const insert = (sop: string, points: number[], type?: string) => {
  const measurement = {
    TrackingUniqueIdentifier: 'shared',
    coords: [
      {
        GraphicType: type ?? (points.length === 3 ? 'POINT' : 'POLYLINE'),
        ValueType: 'SCOORD3D',
        GraphicData: points,
        ReferencedFrameOfReferenceSequence: 'frame',
      },
    ],
  };
  addSRAnnotation({ displaySet, measurement, report: { instance: { SOPInstanceUID: sop } } });
  return annotation.state.getAnnotations({ collectionId: sop })[0];
};
afterEach(() => {
  for (const collectionId of ['a', 'b']) display.unload({ collectionId });
});

it('keeps immutable stored graphics for two revisions using the same tracking identifier', () => {
  const a = insert('a', [1, 2, 3]);
  const b = insert('b', [4, 5, 6]);
  expect(insert('a', [1, 2, 3])).toBe(a);
  expect(annotation.state.getAllAnnotations()).toHaveLength(2);
  expect(a.annotationUID).not.toBe(b.annotationUID);
  expect(a.metadata.referencedImageId).toBeUndefined();
  expect(a.metadata.displaySetId).toBeUndefined();
  expect(a.metadata.planeRestriction.point).toEqual([1, 2, 3]);
  expect(b.metadata.planeRestriction.point).toEqual([4, 5, 6]);
  expect(display.check('delete', { annotationUID: a.annotationUID })).toEqual({
    allowed: false,
    reason: 'readOnly',
  });
  expect(display.getStyle({ annotationUID: a.annotationUID }).lineDash).toBe('4,4');
});

it('retains a line direction and a plane when the SR has more than one point', () => {
  const line = insert('a', [1, 2, 3, 4, 2, 3]);
  const plane = insert('b', [1, 2, 3, 4, 2, 3, 4, 5, 3, 1, 2, 3], 'POLYGON');
  expect(plane.data.renderableData).toHaveProperty('POLYGON.0.length', 4);
  expect(line.metadata.planeRestriction.inPlaneVector1).toBeTruthy();
  expect(line.metadata.planeRestriction.inPlaneVector2).toBeFalsy();
  expect(plane.metadata.planeRestriction.inPlaneVector2).toBeTruthy();
});
