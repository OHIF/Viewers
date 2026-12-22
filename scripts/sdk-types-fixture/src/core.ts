// The root of @ohif/core gives the values and the types of its public API.
import OHIF, {
  CommandsManager,
  DisplaySetService,
  ExtensionManager,
  ServicesManager,
  derivedDisplaySets,
  getDisplaySetDataSource,
  utils,
} from '@ohif/core';
import type { Types } from '@ohif/core';
import type { Equal, Expect, IsNotAny } from './assert';

// The SOP class handler guide calls these.
export const references = derivedDisplaySets.getImageDerivedReferences;
export const latestDateTime = utils.getLatestInstanceDateTime;

// A third-party handler uses the source chosen by the catalog, and receives
// its progress and cancellation contract through the public package types.
export function loadInstance(
  displaySet: AppTypes.DisplaySet,
  manager: ExtensionManager,
  { signal, onProgress }: AppTypes.DisplaySetLoadOptions
) {
  const source = getDisplaySetDataSource(displaySet, manager);
  onProgress?.({ fraction: 0 });
  return derivedDisplaySets.retrievePart10(source, displaySet.instance, signal);
}

export type CheckValues = [
  Expect<IsNotAny<typeof OHIF>>,
  Expect<IsNotAny<typeof utils>>,
  Expect<IsNotAny<typeof derivedDisplaySets>>,
  Expect<IsNotAny<typeof references>>,
  Expect<Equal<ReturnType<typeof loadInstance>, Promise<ArrayBuffer>>>,
  Expect<Equal<AppTypes.DisplaySetLoadProgress['fraction'], number | undefined>>,
  Expect<Equal<ReturnType<DisplaySetService['load']>, Promise<Types.DisplaySet>>>,
  Expect<IsNotAny<typeof latestDateTime>>,
  Expect<IsNotAny<DisplaySetService>>,
  Expect<IsNotAny<CommandsManager>>,
  Expect<IsNotAny<ExtensionManager>>,
  Expect<IsNotAny<ServicesManager>>,
];

// An extension, typed as the guides type it.
export const extension: Types.Extensions.Extension = {
  id: '@acme/extension-example',
  getViewportModule: () => [],
};

export type CheckTypes = [
  Expect<IsNotAny<Types.Extensions.Extension>>,
  Expect<IsNotAny<Types.DisplaySet>>,
  Expect<Equal<Types.DisplaySet['viewportType'], string | undefined>>,
  Expect<Equal<ReturnType<DisplaySetService['getActiveDisplaySets']>, Types.DisplaySet[]>>,
  Expect<Equal<ReturnType<DisplaySetService['requireRegisteredDisplaySet']>, Types.DisplaySet>>,
  Expect<Equal<Types.DisplaySet['imageId'], string | undefined>>,
  Expect<Equal<Types.DisplaySet['release'], ((this: Types.DisplaySet) => void) | undefined>>,
];
