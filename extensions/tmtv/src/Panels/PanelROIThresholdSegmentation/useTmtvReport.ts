import { useEffect, useState } from 'react';
import { classes, useSystem, utils } from '@ohif/core';
import { utilities } from '@cornerstonejs/tools';

import { buildSegmentationReport, getReportMasks, type TmtvReport } from '../../utils/tmtvReport';

async function calculateReport(
  { displaySetService, segmentationService }: AppTypes.Services,
  sourceId: string
): Promise<TmtvReport | undefined> {
  const { getUniqueSegmentIndices, computeMetabolicStats } = utilities.segmentation;
  const masks = getReportMasks(segmentationService.getSegmentations(), sourceId, id =>
    getUniqueSegmentIndices(id).includes(1)
  );
  if (!masks?.length) {
    return;
  }

  const rows = Object.fromEntries(
    masks.map(mask => [
      mask.segmentationId,
      buildSegmentationReport(mask, {
        displaySetService,
        getInstance: imageId => classes.MetadataProvider.get('instance', imageId),
        formatPatientName: utils.formatPN,
      }),
    ])
  );
  // Compute the union from these exact masks. Summing individual lesions
  // counts the same voxels twice wherever masks overlap. There is no glycolysis
  // (`tlg`) for a PET that is not in SUV under the masks, and no report at all
  // for one without a size in mm: this rejects.
  const { tmtv, tlg } = await computeMetabolicStats({
    segmentationIds: masks.map(mask => mask.segmentationId),
    segmentIndex: 1,
  });
  return { rows, tmtv, tlg };
}

/** The displayed total and the CSV always belong to the same measurement. */
export function useTmtvReport(sourceId: string): TmtvReport | undefined {
  const { servicesManager } = useSystem();
  const { services } = servicesManager;
  const { segmentationService } = services;
  const [report, setReport] = useState<TmtvReport>();

  useEffect(() => {
    let revision = 0;
    const update = async () => {
      const run = revision;
      try {
        const next = await calculateReport(services, sourceId);
        if (run === revision) {
          setReport(next);
        }
      } catch (error) {
        if (run === revision) {
          console.warn('Could not measure the PET lesions', error);
        }
      }
    };
    const scheduleUpdate = utils.debounce(update, 100);
    const invalidate = () => {
      revision = revision + 1;
      setReport(undefined);
      scheduleUpdate();
    };

    const { EVENTS } = segmentationService;
    const subscriptions = [
      EVENTS.SEGMENTATION_ADDED,
      EVENTS.SEGMENTATION_REMOVED,
      EVENTS.SEGMENTATION_DATA_MODIFIED,
      EVENTS.SEGMENTATION_MODIFIED,
    ].map(event => segmentationService.subscribe(event, invalidate));
    update();
    return () => {
      revision = revision + 1;
      scheduleUpdate.clearDebounceTimeout();
      subscriptions.forEach(subscription => subscription.unsubscribe());
    };
  }, [sourceId, segmentationService, services]);

  return report;
}
