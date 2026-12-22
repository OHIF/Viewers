import getSopClassHandlerModule from './getSopClassHandlerModule';
import { id } from './id';
import { releaseVideoUrls } from './videoUrl';

/**
 *
 */
const dicomVideoExtension = {
  /**
   * Only required property. Should be a unique value across all extensions.
   */
  id,

  getSopClassHandlerModule,

  onModeExit: releaseVideoUrls,
};

export default dicomVideoExtension;
export { extensionDicomVideoLog } from './log';
