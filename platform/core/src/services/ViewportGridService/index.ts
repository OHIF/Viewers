import ViewportGridService from './ViewportGridService';

// `Types.PaneAssignment` and the other grid types of `@ohif/core`
// (`types/index.ts` re-exports the types of this module).
export type {
  CollectionAccess,
  CollectionShare,
  GridViewport,
  GridViewportOptions,
  GridViewports,
  Layout,
  OpenOptions,
  OpenResult,
  PaneAssignment,
  PaneDisplay,
  PaneLayer,
  PaneLoadState,
  PaneLoadStatus,
  PaneView,
  UpdateOptions,
  ViewportGridState,
} from '../../types/ViewportGridType';
export type { PaneRole } from './paneAssignments';

export default ViewportGridService;
