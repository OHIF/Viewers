import { id } from './id';
import getSopClassHandlerModule from './getSopClassHandlerModule';

/**
 * DICOM Parametric Map: the `parametricMap` SOP class handler, which loads a
 * map as a volume of real-world values registered under its display set, so
 * the viewport grid opens it as a layer over the images it references
 * (`viewportGridService.open`). It has no viewport of its own.
 */
const extension = {
  id,
  getSopClassHandlerModule,
};

export default extension;
export { extensionCornerstoneDicomPmapLog } from './log';
export type { MeasurementUnits, RealWorldValueMapping } from './parametricMap';
export type { ParametricMapFields } from './loadParametricMap';
