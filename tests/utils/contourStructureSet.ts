import type { Page } from '@playwright/test';
import { expect } from 'playwright-test-coverage';

import type { DOMOverlayPageObject, LeftPanelPageObject, RightPanelPageObject } from '../pages';
import { getPaneFindings, getWorkingCopies } from './findings';
import { visitStudy } from './visitStudy';
import { waitForViewportsRendered } from './waitForViewportsRendered';

/**
 * The contour specs' RTSTRUCT: "Contours on PET" of the PET/CT phantom study,
 * four structures drawn on the PET.
 *
 * Opening an RTSTRUCT shows it read-only, over the images that it references,
 * with no prompt. Editing its contours takes an explicit "Edit a copy", which
 * puts an editable working copy in the pane in place of the original; the
 * original stays read-only and unchanged.
 *
 * Not re-exported from `./utils`; import it from `./utils/contourStructureSet`.
 */
export const RTSTRUCT_STUDY_UID = '1.2.840.113619.2.290.3.3767434740.226.1600859119.501';
export const RTSTRUCT_LABEL = 'Contours on PET';
export const RTSTRUCT_SEGMENT_LABELS = ['Threshold', 'Big Sphere', 'Small Sphere', 'Large Box'];

type OpenRTStructureSetOptions = {
  page: Page;
  leftPanelPageObject: LeftPanelPageObject;
  DOMOverlayPageObject: DOMOverlayPageObject;
  /** Checks the contour panel's rows; leave it out where the mode has no contour panel. */
  rightPanelPageObject?: RightPanelPageObject;
  mode?: string;
  /** Runs after the study shows and before the RTSTRUCT opens, e.g. to set a customization. */
  beforeOpen?: () => Promise<void>;
};

/**
 * Visits the study and opens its RTSTRUCT from the study browser, as a user
 * double-clicking its thumbnail. It opens read-only in the active pane over the
 * PET it was drawn on: the pane's badge reads "RTSTRUCT · Read only" and no
 * prompt shows. With `rightPanelPageObject`, the contour panel also lists the
 * four structures under the "Read-only RTSTRUCT" status.
 */
export async function openRTStructureSet({
  page,
  leftPanelPageObject,
  DOMOverlayPageObject,
  rightPanelPageObject,
  mode = 'segmentation',
  beforeOpen,
}: OpenRTStructureSetOptions) {
  await visitStudy(page, RTSTRUCT_STUDY_UID, mode, 2000);
  await waitForViewportsRendered(page);
  await beforeOpen?.();

  await leftPanelPageObject.loadSeriesByModality('RTSTRUCT');
  await expect(DOMOverlayPageObject.viewport.findingsBadge('default').locator).toContainText(
    'RTSTRUCT · Read only',
    { timeout: 30_000 }
  );
  await expect(
    DOMOverlayPageObject.viewport.notifications,
    'Expected the RTSTRUCT to open with no prompt'
  ).toHaveCount(0);

  if (rightPanelPageObject) {
    const { panel, segmentationSelect } = rightPanelPageObject.contourSegmentationPanel;
    await expect(panel.getSegmentLabels()).toHaveText(RTSTRUCT_SEGMENT_LABELS);
    await expect(segmentationSelect.selectedValue).toHaveText(RTSTRUCT_LABEL);
    await expect(rightPanelPageObject.segmentationPanelStatus.readOnly).toContainText(
      'Read-only RTSTRUCT'
    );
  }
  await waitForViewportsRendered(page);
}

/**
 * "Edit a copy" of the opened RTSTRUCT, from the contour panel. The copy takes
 * the original's place in the pane as the pane's editable segmentation, with
 * the original's label and structures, and nothing changed yet. Returns the
 * ids of the original and of its copy.
 */
export async function editRTStructureSetCopy({
  page,
  DOMOverlayPageObject,
  rightPanelPageObject,
}: {
  page: Page;
  DOMOverlayPageObject: DOMOverlayPageObject;
  rightPanelPageObject: RightPanelPageObject;
}): Promise<{ originalId: string; copyId: string }> {
  const status = rightPanelPageObject.segmentationPanelStatus;
  await status.editCopy.click();

  await expect(status.workingCopyState).toHaveText('No changes');
  await expect(status.readOnly, 'Expected the copy to be editable').toHaveCount(0);
  await expect(DOMOverlayPageObject.viewport.findingsBadge('default').locator).toContainText(
    'RTSTRUCT · Editing copy'
  );

  const copies = await getWorkingCopies(page);
  expect(copies, 'Expected Edit a copy to make one working copy').toHaveLength(1);
  const [{ id: copyId, sourceId: originalId }] = copies;
  await expect
    .poll(async () => (await getPaneFindings(page, 'default'))?.activeSegmentationId)
    .toBe(copyId);

  const { panel, segmentationSelect } = rightPanelPageObject.contourSegmentationPanel;
  await expect(segmentationSelect.selectedValue).toHaveText(RTSTRUCT_LABEL);
  await expect(panel.getSegmentLabels()).toHaveText(RTSTRUCT_SEGMENT_LABELS);
  await waitForViewportsRendered(page);
  return { originalId, copyId };
}

/** Open the PET phantom in contour editing mode and keep the stored RTSTRUCT intact. */
export async function openEditableContours(
  options: OpenRTStructureSetOptions & { rightPanelPageObject: RightPanelPageObject }
) {
  await openRTStructureSet(options);
  return editRTStructureSetCopy(options);
}

/** What is stored of one segment's contours. */
export type StoredSegmentContours = {
  label?: string;
  contours: number;
  points: number;
  /** The sum of every point's coordinates, rounded: changes when any point moves. */
  checksum: number;
};

/**
 * The segments of a contour segmentation and their contours as Cornerstone
 * stores them, by segment index. A spec compares the original's before and
 * after an edit of its copy, to check that the edit changed the copy only.
 */
export async function getStoredContours(
  page: Page,
  segmentationId: string
): Promise<Record<string, StoredSegmentContours>> {
  return page.evaluate(segmentationId => {
    const { segmentation, annotation } = (window as any).cornerstoneTools;
    const stored = segmentation.state.getSegmentation(segmentationId);
    if (!stored) {
      throw new Error(`getStoredContours: no segmentation ${segmentationId}`);
    }
    const map: Map<number, Set<string>> = stored.representationData?.Contour?.annotationUIDsMap ??
    new Map();
    const result: Record<string, StoredSegmentContours> = {};
    for (const [index, segment] of Object.entries<any>(stored.segments ?? {})) {
      let contours = 0;
      let points = 0;
      let checksum = 0;
      map.get(Number(index))?.forEach(annotationUID => {
        const polyline: number[][] =
          annotation.state.getAnnotation(annotationUID)?.data?.contour?.polyline ?? [];
        contours++;
        points += polyline.length;
        for (const point of polyline) {
          checksum += point[0] + point[1] + point[2];
        }
      });
      result[index] = {
        label: segment?.label,
        contours,
        points,
        checksum: Math.round(checksum * 100) / 100,
      };
    }
    return result;
  }, segmentationId);
}
