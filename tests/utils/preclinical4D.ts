import type { Page } from '@playwright/test';
import { addOHIFConfiguration } from './OHIFConfiguration';
import { holdFrames } from './holdFrames';
import { visitStudyOptions } from './visitStudy';

/**
 * A preclinical PET/CT whose PET has 40 dimension groups (frame reference
 * times from 1 s to 57.5 min) of 235 slices of 112 x 112: 9,400 frames of
 * about 4 kB. The CT has 763 slices of 486 x 486.
 */
export const PRECLINICAL_4D_STUDY_UID = '2.25.232704420736447710317909004159492840763';

/**
 * Opens the study in the 4D mode. The time that its frames take is the time
 * of the requests, not of their bytes: at the viewer's 5 requests at a time
 * they take minutes. More of them at once change only how long a test waits.
 */
export async function visitPreclinical4D(page: Page) {
  await addOHIFConfiguration(page, { maxNumRequests: { prefetch: 40 } });
  // The panes render while the frames stream in: wait for their content, not
  // for a quiet grid.
  await visitStudyOptions(page, PRECLINICAL_4D_STUDY_UID, {
    mode: 'dynamic-volume',
    waitForNetworkIdle: false,
  });
}

/**
 * Keeps the last slice of a dimension group back until `release`, so that the
 * group stays unloaded for as long as a test needs it. The groups load in
 * their order: hold one that comes late, while the first ones load.
 */
export async function holdDimensionGroup(page: Page, group: number) {
  const imageId = await page.evaluate(group => {
    const volume = (window as any).cornerstone.cache
      .getVolumes()
      .find(candidate => candidate.isDynamicVolume?.());
    if (volume.isDimensionGroupLoaded(group)) {
      throw new Error(`Dimension group ${group} has loaded already`);
    }
    return volume.getDimensionGroupImageIds(group).at(-1) as string;
  }, group);
  const [, series, instance] = /series\/([^/]+)\/instances\/([^/]+)/.exec(imageId);
  return holdFrames(page, series, sop => sop === instance);
}
