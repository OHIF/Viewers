import { id } from './id';

import getSopClassHandlerModule from './getSopClassHandlerModule';
import getCommandsModule from './commandsModule';
import getCustomizationModule from './getCustomizationModule';
import { getToolbarModule } from './getToolbarModule';

/**
 * DICOM SEG: the `segmentation` SOP class handler, which loads a SEG into
 * the segmentation state as a read-only collection named after its display
 * set, and the commands that export and store segmentations.
 *
 * A SEG has no viewport of its own: the viewport grid opens it on the
 * images that it references (`viewportGridService.open`).
 */
const extension = {
  id,
  getCommandsModule,
  getCustomizationModule,
  getToolbarModule,
  getSopClassHandlerModule,
};

export default extension;
export { extensionCornerstoneDicomSegLog } from './log';
