import type * as Extensions from '../extensions/ExtensionManager';
import type * as HangingProtocol from './HangingProtocol';
import type Services from './Services';
import type Hotkey from '../classes/Hotkey';
import type { DataSourceDefinition } from './DataSource';
import type {
  BaseDataSourceConfigurationAPI,
  BaseDataSourceConfigurationAPIItem,
} from './DataSourceConfigurationAPI';

export type * from '../services/ToolBarService/types';
export type * from '../services/ViewportGridService';
export type * from '../services/CustomizationService/types';
export type * from '../services/MeasurementService';
export type { RunInput } from '../classes/CommandsManager';
export type { HeadersInterface } from './RequestHeaders';
// Separate out some generic types
export type * from './Consumer';
export type * from './Command';
export type * from './DisplaySet';
export type * from './StudyMetadata';
export type * from './PanelModule';
export type * from './IPubSub';
export type * from './Color';
export type { DialogOptions } from '../services/UIDialogService/types';
// AppTypes.ts exports nothing: it declares the global AppTypes namespace. This
// line keeps it in the declarations of the package, so that a consumer of
// @ohif/core gets AppTypes and withAppTypes. Type-only: nothing runs.
export type * from './AppTypes';

/**
 * Export the types used within the various services and managers, but
 * not the services/managers themselves, which are exported at the top level.
 */
export {
  Extensions,
  HangingProtocol,
  Services,
  Hotkey,
  DataSourceDefinition,
  BaseDataSourceConfigurationAPI,
  BaseDataSourceConfigurationAPIItem,
};
