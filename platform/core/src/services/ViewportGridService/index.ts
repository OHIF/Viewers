import ViewportGridService from './ViewportGridService';

// `Types.ViewportContent` and the other grid types of `@ohif/core`
// (`types/index.ts` re-exports the types of this module).
export type {
  CollectionAccess,
  GridViewport,
  GridViewportOptions,
  GridViewports,
  Layout,
  OpenOptions,
  OpenResult,
  ViewportContent,
  ViewportDisplay,
  ViewportLayer,
  LoadState,
  LoadStatus,
  ViewportView,
  ViewportScope,
  UpdateOptions,
  ViewportGridState,
} from '../../types/ViewportGridType';
export type { OpenRole } from './viewportContent';

export default ViewportGridService;
