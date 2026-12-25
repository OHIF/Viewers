import type { InstanceGroup } from '@cornerstonejs/metadata';
import { createDefaultDisplaySet, utils, type CreateDisplaySetFromGroupContext } from '@ohif/core';
import i18n from '@ohif/i18n';
import {
  applyImageAttributes,
  getImageDisplaySetInfo,
  type DisplaySetFactoryContext,
} from './imageDisplaySet';

/** Supply the default extension's geometry, instance order, and labels. */
export function makeDisplaySetFromInstanceGroup(
  group: InstanceGroup,
  options: CreateDisplaySetFromGroupContext,
  context: DisplaySetFactoryContext
) {
  const displaySet = createDefaultDisplaySet(
    group,
    options,
    (record, { ruleIsReconstructable, orderInstances }) => {
      const { customizationService } = context.servicesManager.services;
      // A growing series may become reconstructable. Use its current geometry
      // when choosing the order, then derive display attributes in final order.
      const info = getImageDisplaySetInfo(record, context, ruleIsReconstructable);
      const reordered = orderInstances(list =>
        utils.sortImageInstances(list, {
          isReconstructable: info.isReconstructable,
          criteria: customizationService.getCustomization('instanceSortingCriteria'),
        })
      );
      applyImageAttributes(
        record,
        context,
        reordered ? getImageDisplaySetInfo(record, context, ruleIsReconstructable) : info
      );
    }
  );
  displaySet.label ??=
    displaySet.SeriesDescription ||
    `${i18n.t('Series')} ${displaySet.SeriesNumber} - ${i18n.t(displaySet.Modality)}`;
  return displaySet;
}
