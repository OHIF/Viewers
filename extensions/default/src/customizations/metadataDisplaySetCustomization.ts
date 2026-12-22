import { displaySetRuleOrder, displaySetRules } from '@cornerstonejs/metadata';
import type { CreateDisplaySetFromGroupContext } from '@ohif/core';
import type { InstanceGroup } from '@cornerstonejs/metadata';
import { makeDisplaySetFromInstanceGroup } from '../displaySetSplitting/makeDisplaySetFromInstanceGroup';
import type { DisplaySetFactoryContext } from '../displaySetSplitting/imageDisplaySet';

/**
 * The `useMetadataDisplaySet` customization: the split rules that make every
 * display set.
 *
 * DisplaySetService splits the instances of each series into display sets
 * with the `@cornerstonejs/metadata` split-rules engine; there is no other
 * path. A rule with a `handler` name gives its display sets to the SOP class
 * handler of the mode that declares that name in `handlerNames`, whose
 * `extendDisplaySet` adds the fields of its kind of object. The service keeps
 * a SEG, an RTSTRUCT and an SR display set per SOP instance, whatever the
 * group of the rule (see `PER_SOP_INSTANCE_HANDLERS` of `DisplaySetService`).
 *
 * `displaySetRules` (the registry, keyed by rule id) and `displaySetRuleOrder`
 * (the rule ids in evaluation order) are the `@cornerstonejs/metadata`
 * defaults, with no OHIF copy, so a server that applies the same
 * customization files splits a study the same way. A customization changes a
 * rule by its id in the registry, and adds, removes or replaces an id of the
 * order with `$spliceById`, which takes a rule id as the position:
 * ```js
 * { displaySetRuleOrder: { $spliceById: [['volume3d', 0, 'dwiByBValue']] } }
 * ```
 * DisplaySetService compiles the rules of the order with
 * `createDisplaySetSplitRules`, with the `metadataContext` customization as
 * the context.
 *
 * A rule error stops display set creation; OHIF does not drop the rule. See
 * `DisplaySetService`.
 */
export default function getMetadataDisplaySetCustomization(context: DisplaySetFactoryContext) {
  return {
    useMetadataDisplaySet: {
      displaySetRules,
      displaySetRuleOrder,
      createDisplaySetFromGroup: (
        group: InstanceGroup,
        options: CreateDisplaySetFromGroupContext
      ) => makeDisplaySetFromInstanceGroup(group, options, context),
    },
  };
}
