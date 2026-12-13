import { utilities } from '@cornerstonejs/core';
import Probe from './Probe';
import Length from './Length';
import { getMeasurementSource, measurementTargetIds } from './utils/getSOPInstanceAttributes';

const makeSet = (id: string) => ({
  displaySetInstanceUID: id,
  SeriesInstanceUID: 'series',
  StudyInstanceUID: 'study',
  SeriesNumber: id === 'A' ? 1 : 2,
  FrameOfReferenceUID: 'frame',
  instances: [],
});
const A = makeSet('A'),
  B = makeSet('B');
const service = {
  getDisplaySetByUID: id => (id === 'A' ? A : B),
  getDisplaySetsForSeries: () => [A, B],
  getDisplaySetCache: () =>
    new Map([
      ['A', A],
      ['B', B],
    ]),
};
const key = (group: number) =>
  utilities.getVolumeViewReferenceId({
    volumeId: 'cine?data=1',
    sliceIndex: 3,
    viewPlaneNormal: [0, 0, 1],
    dimensionGroupNumber: group,
  });
function record(toolName: string) {
  return {
    annotationUID: 'finding',
    metadata: {
      toolName,
      displaySetInstanceUID: 'B',
      FrameOfReferenceUID: 'frame',
      dimensionGroupNumber: 20,
    },
    data: {
      handles: {
        points: [
          [1, 2, 3],
          [4, 5, 6],
        ],
      },
      cachedStats: { [key(10)]: { value: 70, length: 70 }, [key(20)]: { value: 140, length: 140 } },
    },
  };
}

it.each([
  ['Probe', Probe],
  ['Length', Length],
] as const)('keeps the right %s row when two sets share the series', (toolName, mapper) => {
  const annotation = record(toolName);
  const row = mapper.toMeasurement({ annotation }, service, {}, () => 'POINT', {
    getCustomization: () => undefined,
  });
  expect(row.displaySetInstanceUID).toBe('B');
  expect(row.displayText.primary.join(' ')).toContain('140');
  expect(row.displayText.primary.join(' ')).not.toContain('70');
  expect(row.displayText.secondary.join(' ')).toContain('S: 2');
});

it('keeps the static fusion partner along with the original phase', () => {
  const annotation = record('Length');
  annotation.data.cachedStats['volumeId:ct'] = { value: 0, length: 0 };
  expect(measurementTargetIds(annotation)).toEqual([key(20), 'volumeId:ct']);
});

it('never erases the source on fallback when a volume is no longer mounted', () => {
  const metadata = Object.freeze({ volumeId: 'retired', FrameOfReferenceUID: 'frame' });
  expect(getMeasurementSource({ metadata }, service).displaySet).toBe(A);
  expect(metadata.volumeId).toBe('retired');
});
