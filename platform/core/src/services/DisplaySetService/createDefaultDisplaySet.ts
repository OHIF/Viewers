import { createDisplaySetFromGroup, orderInstancesForRule } from '@cornerstonejs/metadata';
import type {
  GroupInstancesOptions,
  InstanceGroup,
  NaturalizedInstance,
  SeriesFacts,
} from '@cornerstonejs/metadata';
import type { CreateDisplaySetFromGroupContext } from './DisplaySetService';
import guid from '../../utils/guid';
import type { DisplaySet, InstanceMetadata } from '../../types';

/**
 * The fields of the `@cornerstonejs/metadata` display set that the OHIF row
 * does not take: its positional id, its image id lists and its instances.
 */
const NOT_COPIED = new Set([
  'uid',
  'displaySetId',
  'displaySetInstanceUID',
  'dataSourceName',
  'imageIds',
  'underlyingImageIds',
  'instances',
  'images',
  'instance',
  'extendInstances',
  '__proto__',
]);

type PrepareImage = (
  displaySet: DisplaySet,
  options: {
    ruleIsReconstructable?: boolean;
    /** Refine the host order with the rule. Returns true if the order changed. */
    orderInstances: (sortInstances: GroupInstancesOptions['sortInstances']) => boolean;
  }
) => void;

// The image handler refines Cornerstone's geometry check, but an explicit
// rule override takes precedence. Capture it without running the rule twice.
function describeGroup(group: InstanceGroup, splitNumber: number, displaySetId: string) {
  let ruleIsReconstructable: boolean | undefined;
  const { matchedRule } = group;
  const { customAttributes } = matchedRule;
  const descriptor = createDisplaySetFromGroup(
    customAttributes
      ? {
          ...group,
          matchedRule: {
            ...matchedRule,
            customAttributes: (attributes, options) => {
              const result = customAttributes(attributes, options);
              if (typeof result?.isReconstructable === 'boolean') {
                ruleIsReconstructable = result.isReconstructable;
              }
              return result;
            },
          },
        }
      : group,
    { splitNumber, displaySetId }
  );
  return { descriptor, ruleIsReconstructable };
}

/**
 * Build the catalog record for a split group. Its id and instance list are
 * stable across re-splits. An extension can supply image-specific ordering,
 * geometry and thumbnails without implementing a separate growth path.
 */
export function createDefaultDisplaySet(
  { instances: source, matchedRule, splitKey, series: initialSeries }: InstanceGroup,
  { splitNumber, compareInstances, dataSourceName }: CreateDisplaySetFromGroupContext,
  prepareImage?: PrepareImage
): DisplaySet {
  // OHIF groups contain the original, naturalized metadata from the data source.
  const instances = [...source] as InstanceMetadata[];
  const first = instances[0];
  const displaySet = {
    displaySetInstanceUID: guid(),
    dataSourceName,
    StudyInstanceUID: first.StudyInstanceUID,
    SeriesInstanceUID: first.SeriesInstanceUID,
    SeriesNumber: first.SeriesNumber ?? 0,
    SeriesDescription: first.SeriesDescription ?? '',
    SeriesDate: first.SeriesDate,
    SeriesTime: first.SeriesTime,
    Modality: first.Modality,
    SOPClassUID: first.SOPClassUID,
    instances,
    instance: first,
  } as DisplaySet;
  // Older data sources read images. Keep one mutable list and serialize it once.
  Object.defineProperty(displaySet, 'images', { value: instances });

  let series = initialSeries;
  const prepare =
    !matchedRule.handler || matchedRule.handler === 'image' ? prepareImage : undefined;

  function orderInstances(sortInstances?: GroupInstancesOptions['sortInstances']) {
    const ordered = orderInstancesForRule(instances as NaturalizedInstance[], matchedRule, {
      series,
      compareInstances,
      sortInstances,
    }) as InstanceMetadata[];
    if (ordered.every((instance, index) => instance === instances[index])) {
      return false;
    }
    ordered.forEach((instance, index) => {
      instances[index] = instance;
    });
    displaySet.instance = instances[0];
    return true;
  }

  function refresh() {
    const { descriptor, ruleIsReconstructable } = describeGroup(
      { instances: [...instances] as NaturalizedInstance[], matchedRule, splitKey, series },
      splitNumber,
      displaySet.displaySetInstanceUID
    );
    prepare?.(displaySet, { ruleIsReconstructable, orderInstances });
    for (const [key, value] of Object.entries(descriptor)) {
      if (!NOT_COPIED.has(key) && !(prepare && key === 'isReconstructable')) {
        displaySet[key] = value;
      }
    }
    if (descriptor.isDisplayable === false) {
      displaySet.unsupported = true;
    }
  }

  refresh();
  displaySet.extendInstances = (newInstances, options = {}) => {
    const known = new Set(instances.map(instance => instance.SOPInstanceUID));
    const size = instances.length;
    for (const instance of newInstances) {
      if (!known.has(instance.SOPInstanceUID)) {
        known.add(instance.SOPInstanceUID);
        instances.push(instance);
      }
    }
    if (instances.length === size) {
      return undefined;
    }
    series = (options.series as SeriesFacts) ?? series;
    compareInstances = options.compareInstances ?? compareInstances;
    // A new group already comes in rule order. Reproduce it on growth before
    // evaluating attributes that read the first instance or the whole group.
    orderInstances();
    refresh();
    return displaySet;
  };
  return displaySet;
}
