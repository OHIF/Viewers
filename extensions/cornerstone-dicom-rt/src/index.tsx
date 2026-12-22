import { Types } from '@ohif/core';

import { id } from './id';
import getSopClassHandlerModule from './getSopClassHandlerModule';

/**
 * DICOM RTSTRUCT: the `rtStructureSet` SOP class handler, which loads a
 * structure set into the segmentation state as read-only contours in a
 * collection named after its display set.
 *
 * An RTSTRUCT has no viewport of its own: the viewport grid opens it on the
 * images that its contours are drawn on (`viewportGridService.open`). Load makes
 * the same contours editable, and `@ohif/extension-cornerstone-dicom-seg` saves
 * them.
 */
const extension: Types.Extensions.Extension = {
  id,
  getSopClassHandlerModule,
};

export default extension;
export { extensionCornerstoneDicomRtLog } from './log';
