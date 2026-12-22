import type { DisplaySet } from '../../types';
import { createAbortError, raceAbort, throwIfAborted } from './DisplaySetLoads';
import type { ReferenceResolution } from './displaySetReferences';

export {
  asArray,
  uidOf,
  canReferenceDisplaySet,
  isSourceDisplaySet,
  getInstanceReferences,
  getImageDerivedReferences,
  getStructureSetReferences,
  requireOneReferencedDisplaySet,
  resolveReferencedDisplaySets,
  resolveReferencedDisplaySetsCached,
  type DerivedReferences,
} from './displaySetReferences';
export { createAbortError, raceAbort, throwIfAborted };

type Part10Source = {
  retrieve?: {
    part10?: (request: {
      instance: NonNullable<DisplaySet['instance']>;
      signal?: AbortSignal;
    }) => Promise<ArrayBuffer>;
  };
};

/** The owning data source decides how to retrieve and authenticate this instance. */
export async function retrievePart10(
  dataSource: Part10Source | undefined,
  instance: DisplaySet['instance'],
  signal?: AbortSignal
): Promise<ArrayBuffer> {
  throwIfAborted(signal);
  if (!instance) {
    throw new Error('Part 10 retrieval requires a DICOM instance');
  }
  if (typeof dataSource?.retrieve?.part10 !== 'function') {
    throw new Error('The owning data source does not provide Part 10 retrieval');
  }
  const buffer = await raceAbort(
    Promise.resolve(dataSource.retrieve.part10({ instance, signal })),
    signal
  );
  throwIfAborted(signal);
  if (Object.prototype.toString.call(buffer) !== '[object ArrayBuffer]' || !buffer.byteLength) {
    throw new Error('Part 10 retrieval must return a non-empty ArrayBuffer');
  }
  return buffer;
}

/**
 * A handler may outlive its catalog row, even when called without a signal.
 * Check the actual object before fetching or publishing asynchronous results.
 */
export function requireCurrentDisplaySet(
  service: Pick<AppTypes.DisplaySetService, 'getDisplaySetByUID'>,
  displaySet: DisplaySet,
  signal?: AbortSignal
): void {
  throwIfAborted(signal);
  const { displaySetInstanceUID } = displaySet;
  if (service.getDisplaySetByUID(displaySetInstanceUID) !== displaySet) {
    throw createAbortError(
      `Display set "${displaySetInstanceUID}" left the catalog or was replaced.`
    );
  }
}

/**
 * Resolve a single-instance object after a catalog update. A local row id
 * is only a hint. The DICOM identity must still match, and a new lookup
 * must select exactly one row.
 */
export function findInstanceDisplaySet(
  service: Pick<
    AppTypes.DisplaySetService,
    'getDisplaySetByUID' | 'getDisplaySetForSOPInstanceUID'
  >,
  identity: Partial<
    Pick<
      DisplaySet,
      'displaySetInstanceUID' | 'StudyInstanceUID' | 'SeriesInstanceUID' | 'SOPInstanceUID'
    >
  >
): DisplaySet | undefined {
  const { displaySetInstanceUID, StudyInstanceUID, SeriesInstanceUID, SOPInstanceUID } = identity;
  if (!StudyInstanceUID || !SeriesInstanceUID || !SOPInstanceUID) {
    return;
  }
  const matches = (row: DisplaySet | undefined) => {
    const instance = row?.instance ?? row;
    return (
      instance?.SOPInstanceUID === SOPInstanceUID &&
      instance.SeriesInstanceUID === SeriesInstanceUID &&
      instance.StudyInstanceUID === StudyInstanceUID
    );
  };
  const row = displaySetInstanceUID && service.getDisplaySetByUID(displaySetInstanceUID);
  if (matches(row)) {
    return row;
  }
  const reloaded = service.getDisplaySetForSOPInstanceUID(SOPInstanceUID, SeriesInstanceUID);
  return matches(reloaded) ? reloaded : undefined;
}

/**
 * Defines the fields of a derived display set that follow the catalog and the
 * loaded state, so that no reader sees a stale copy:
 *
 * - `referencedDisplaySetInstanceUID`: the one display set that holds the
 *   referenced images, undefined while there is none or more than one;
 * - `isReconstructable`: the referenced display sets all reconstruct;
 * - `isLoaded`: the loaded data is in the viewer now.
 *
 * The loader owns the data. These getters never store a second copy of its state.
 */
export function defineDerivedFields(
  displaySet: DisplaySet,
  { resolve, isLoaded }: { resolve: () => ReferenceResolution; isLoaded: () => boolean }
): void {
  displaySet.resolveReferences = () =>
    resolve().displaySets.map(referenced => referenced.displaySetInstanceUID);
  Object.defineProperties(displaySet, {
    referencedDisplaySetInstanceUID: {
      configurable: true,
      enumerable: true,
      get: () => {
        const { displaySets } = resolve();
        return displaySets.length === 1 ? displaySets[0].displaySetInstanceUID : undefined;
      },
    },
    isReconstructable: {
      configurable: true,
      enumerable: true,
      get: () => {
        const { displaySets } = resolve();
        return (
          displaySets.length > 0 && displaySets.every(referenced => !!referenced.isReconstructable)
        );
      },
    },
    isLoaded: {
      configurable: true,
      enumerable: true,
      get: isLoaded,
    },
  });
}

/** SEG and RT review start on the first source image with findings. */
export function firstSegmentedView(displaySet: DisplaySet, source: DisplaySet) {
  const imageId = displaySet.firstSegmentedSliceImageId;
  const index = imageId ? source.imageIds?.indexOf(imageId) : undefined;
  return index >= 0 ? { initialImageIdIndex: index } : undefined;
}
