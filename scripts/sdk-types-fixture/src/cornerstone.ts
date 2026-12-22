// The public API of @ohif/extension-cornerstone: its root, and its ./types
// subpath of types only.
import cornerstoneExtension, {
  OHIFCornerstoneViewport,
  createMeasurementMapping,
  getAnnotationDisplaySet,
  roiSpec,
  useMeasurements,
} from '@ohif/extension-cornerstone';
import type { MeasurementContext, MeasurementMappingSpec } from '@ohif/extension-cornerstone';
import type {
  ViewportAssignment,
  ViewportAssignmentInput,
  ViewportRequestResult,
} from '@ohif/extension-cornerstone/types';
import type { Equal, Expect, IsNotAny } from './assert';

// A measurement mapping for a tool of a plugin, as the measurement guide
// writes one.
const spec: MeasurementMappingSpec = {
  reportType: 'Acme:Ruler',
  primary: (context: MeasurementContext) => [`${context.results.length} results`],
};
export const mapping = createMeasurementMapping(spec);
export const roi = roiSpec('Acme:ROI', unit => [`Mean (${unit})`]);

export type CheckValues = [
  Expect<IsNotAny<typeof cornerstoneExtension>>,
  Expect<IsNotAny<typeof OHIFCornerstoneViewport>>,
  Expect<IsNotAny<typeof mapping>>,
  Expect<IsNotAny<typeof getAnnotationDisplaySet>>,
  Expect<IsNotAny<typeof useMeasurements>>,
  Expect<Equal<typeof roi, MeasurementMappingSpec>>,
  Expect<Equal<MeasurementContext['frameNumber'], number>>,
];

export type CheckTypes = [
  Expect<IsNotAny<ViewportAssignment>>,
  Expect<IsNotAny<ViewportAssignmentInput>>,
  Expect<IsNotAny<ViewportRequestResult>>,
  Expect<Equal<ViewportAssignmentInput['assignment'], ViewportAssignment>>,
  Expect<Equal<ViewportRequestResult['viewportId'], string>>,
];
