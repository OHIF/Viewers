import { utils } from '@ohif/core';

import {
  allDimensionGroups,
  describeMissingGroups,
  findPaneShowing,
  getDynamicVolume,
  hasMixedUnits,
  selectDynamicDisplaySet,
} from './utils/dynamicVolume';
import { getComputedDisplaySet } from './utils/computedImages';
import { playDynamicVolumeWhenLoaded } from './utils/dynamicPlayback';
import { showSegmentationsChart } from './utils/segmentationsChart';
import {
  describeGroupsWithoutValues,
  distinctLabels,
  getDimensionGroupTimes,
  getSegmentationName,
  groupSegmentationsBySeries,
  readSegmentationInTime,
  type SegmentTimeData,
} from './utils/timeData';

const { downloadCsv, csvRow } = utils;

const NOTIFICATION_TITLE = '4D';

/**
 * The mean, the population standard deviation, the minimum and the maximum
 * of the values of the voxels of a region in one dimension group; undefined
 * for a region with no voxels, and in a group that has no value for one of
 * them. A loop, as a region can have more voxels than a call takes arguments.
 */
function summarize(values: SegmentTimeData['values'], groupIndex: number) {
  const count = values.length;
  if (!count) {
    return undefined;
  }
  let sum = 0;
  let min = Infinity;
  let max = -Infinity;
  for (const voxel of values) {
    const value = voxel[groupIndex];
    if (value === undefined) {
      return undefined;
    }
    sum += value;
    min = Math.min(min, value);
    max = Math.max(max, value);
  }
  const mean = sum / count;
  let squares = 0;
  for (const voxel of values) {
    squares += (voxel[groupIndex] - mean) ** 2;
  }
  return { mean, std: Math.sqrt(squares / count), min, max };
}

const commandsModule = ({ commandsManager, servicesManager }: withAppTypes) => {
  const services = servicesManager.services;
  const {
    displaySetService,
    viewportGridService,
    segmentationService,
    cornerstoneViewportService,
    uiNotificationService,
  } = services;

  const notifyError = (message: string) =>
    uiNotificationService.show({ title: NOTIFICATION_TITLE, message, type: 'error' });
  const notifyWarning = (message: string) =>
    uiNotificationService.show({ title: NOTIFICATION_TITLE, message, type: 'warning' });

  /**
   * Opens `toId` in place of `fromId`, in the active pane when it draws
   * `fromId`, else in the first pane that does. The grid gives it to every
   * pane of the hanging protocol that shows the same display set selector, a
   * fusion layer included, with the options of the protocol, and the protocol
   * keeps the choice for its other stages.
   */
  async function openInPlaceOf(fromId: string, toId: string) {
    const { viewports, activeViewportId } = viewportGridService.getState();
    const viewportId = findPaneShowing(viewports, fromId, activeViewportId);
    if (!viewportId) {
      return undefined;
    }
    const result = await viewportGridService.open(viewportId, toId);
    if (result.status === 'failed') {
      notifyError(result.error.message);
    }
    return result;
  }

  const actions = {
    getDynamic4DDisplaySet: () =>
      selectDynamicDisplaySet(
        displaySetService.getActiveDisplaySets(),
        viewportGridService.getState().viewports.get(viewportGridService.getActiveViewportId())
          ?.content
      ),
    /** The images computed in this session from the dimension groups of the 4D series. */
    getComputedDisplaySets: () => {
      const dynamicDisplaySet = actions.getDynamic4DDisplaySet();
      const computed =
        dynamicDisplaySet &&
        getComputedDisplaySet(displaySetService, dynamicDisplaySet.displaySetInstanceUID);
      return computed ? [computed] : [];
    },
    /**
     * Downloads the values of the 4D series in each segment of the
     * segmentations, by dimension group: every voxel, or with `summaryStats`
     * the mean, the population standard deviation, the minimum and the
     * maximum of the voxels. Each segmentation is read in the 4D series that
     * it was drawn over (`readSegmentationInTime`), so the file has one part
     * for each 4D series: its study and series, the time of each dimension
     * group when the series records one, then a block for each segment.
     *
     * The columns are the dimension groups, numbered from 1 as the 4D panel
     * numbers them. A region is named after its segmentation, and after its
     * segment too when the segmentation has more than one; a name that
     * another region of the file has gets a number. A value that is missing
     * (a region with no voxels, a dimension group that has no image of one of
     * its slices) is an empty cell, and a text cell is escaped (`csvCell`).
     * The user is told what the file leaves out, and why. Nothing is written
     * while an image of a 4D series is not in the cache, as it reads as zeros,
     * or when the images of a PET are on two scales.
     */
    exportTimeReportCSV: ({
      segmentations,
      summaryStats,
      options = {},
    }: {
      segmentations: Array<{ segmentationId: string; label?: string }>;
      summaryStats?: boolean;
      options?: { filename?: string };
    }) => {
      const bySeries = groupSegmentationsBySeries(segmentations, {
        getSegmentation: segmentationId => segmentationService.getSegmentation(segmentationId),
        getDisplaySetByUID: uid => displaySetService.getDisplaySetByUID(uid),
      });
      const leftOut: string[] = [];
      const grouped = new Set([...bySeries.values()].flat());
      for (const segmentation of segmentations) {
        if (!grouped.has(segmentation)) {
          const stored = segmentationService.getSegmentation(segmentation.segmentationId);
          leftOut.push(
            `${getSegmentationName(stored ?? segmentation, segmentation.label)} (${
              stored ? 'it is not drawn over a 4D series' : 'it no longer exists'
            })`
          );
        }
      }
      if (!bySeries.size) {
        notifyError(
          leftOut.length
            ? `No segmentation of a 4D series to export: ${leftOut.join('; ')}`
            : 'No segmentation of a 4D series to export'
        );
        return;
      }
      for (const series of bySeries.keys()) {
        const volume = getDynamicVolume(series);
        const problem = volume
          ? (describeMissingGroups(volume) ??
            (hasMixedUnits(volume)
              ? 'Some images of the 4D series are in SUV and others are not'
              : undefined))
          : 'The 4D series has not finished loading';
        if (problem) {
          notifyError(problem);
          return;
        }
      }

      const parts = [...bySeries].map(([series, members]) => {
        const volume = getDynamicVolume(series);
        const segments: SegmentTimeData[] = [];
        for (const segmentation of members) {
          const stored = segmentationService.getSegmentation(segmentation.segmentationId);
          const read = readSegmentationInTime(stored, volume, { label: segmentation.label });
          if ('refusal' in read) {
            leftOut.push(`${getSegmentationName(stored, segmentation.label)} (${read.refusal})`);
          } else {
            segments.push(...read.segments);
          }
        }
        return { series, volume, segments };
      });
      const labels = distinctLabels(parts.flatMap(({ segments }) => segments.map(s => s.label)));
      if (!labels.length) {
        notifyError(`No segment to export: ${leftOut.join('; ')}`);
        return;
      }

      const rows: unknown[][] = [];
      let labelIndex = 0;
      for (const { series, volume, segments } of parts) {
        const instance = series.instances?.[0];
        const groups = allDimensionGroups(volume);
        const times = getDimensionGroupTimes(volume);
        // The study and the series, with an empty cell after each value.
        rows.push(['Patient ID', instance?.PatientID, '']);
        rows.push(['Study Date', instance?.StudyDate, '']);
        rows.push(['StudyInstanceUID', instance?.StudyInstanceUID, '']);
        rows.push(['StudyDescription', instance?.StudyDescription, '']);
        rows.push(['SeriesInstanceUID', instance?.SeriesInstanceUID, '']);
        // The time of each dimension group, over the column of its values.
        if (times) {
          rows.push([`${times.name} (${times.unit})`, '', ...times.values]);
        }
        rows.push([], []);

        const groupHeaders = groups.map(group => `Dimension Group ${group}`);
        for (const segment of segments) {
          const label = labels[labelIndex++];
          const withoutValues = describeGroupsWithoutValues(
            label,
            groups.filter((_, i) => segment.values.some(values => values[i] === undefined))
          );
          if (withoutValues) {
            leftOut.push(withoutValues);
          }
          if (summaryStats) {
            const summaries = groups.map((_, groupIndex) => summarize(segment.values, groupIndex));
            rows.push(['Operation', 'Segmentation Label ID', ...groupHeaders]);
            rows.push(['Mean', label, ...summaries.map(summary => summary?.mean)]);
            rows.push(['Standard Deviation', label, ...summaries.map(summary => summary?.std)]);
            rows.push(['Min', label, ...summaries.map(summary => summary?.min)]);
            rows.push(['Max', label, ...summaries.map(summary => summary?.max)]);
          } else {
            rows.push(['Pixel Identifier (IJK)', 'Segmentation Label ID', ...groupHeaders]);
            segment.values.forEach((values, voxel) => {
              rows.push([segment.ijk[voxel].join('_'), label, ...values]);
            });
          }
        }
      }

      const patientID = parts[0].series.instances?.[0]?.PatientID;
      downloadCsv(rows.map(csvRow).join('\n'), {
        filename: options.filename ?? `${patientID || 'TimeData'}.csv`,
      });
      if (leftOut.length) {
        notifyWarning(`Not in the file: ${leftOut.join('; ')}`);
      }
    },
    /**
     * Shows the computed image in the panes that show the 4D series. The
     * panes that already show it are the catalog's: the computation told it
     * whether they draw new values or mount a volume made anew.
     */
    swapDynamicWithComputedDisplaySet: ({ displaySet }: { displaySet: AppTypes.DisplaySet }) => {
      const dynamicDisplaySetUID = displaySet?.referencedDisplaySetInstanceUID;
      if (!dynamicDisplaySetUID) {
        return undefined;
      }
      return openInPlaceOf(dynamicDisplaySetUID, displaySet.displaySetInstanceUID);
    },
    /** Shows the 4D series again in the panes that show its computed image. */
    swapComputedWithDynamicDisplaySet: () => {
      const dynamic4DDisplaySet = actions.getDynamic4DDisplaySet();
      const [computed] = actions.getComputedDisplaySets();
      if (!dynamic4DDisplaySet || !computed) {
        return undefined;
      }
      return openInPlaceOf(
        computed.displaySetInstanceUID,
        dynamic4DDisplaySet.displaySetInstanceUID
      );
    },
    /**
     * Shows the chart of the segmentations: the mean of the 4D series in each
     * one, by dimension group, in the chart pane of the 4D hanging protocol.
     * It waits for the 4D series to load.
     */
    showSegmentationsChart: ({ viewportId }: { viewportId?: string } = {}) =>
      showSegmentationsChart({ servicesManager, viewportId }),
    /**
     * Plays a 4D series in the active pane once every dimension group of it
     * has loaded, and shows the first group that loads until then, unless the
     * user plays or shows another dimension group first. Resolves whether it
     * played.
     */
    playDynamicVolumeWhenLoaded: ({
      displaySet,
      frameRate,
    }: {
      displaySet: AppTypes.DisplaySet;
      frameRate: number;
    }) => playDynamicVolumeWhenLoaded({ servicesManager, displaySet, frameRate }),
    /**
     * Creates a labelmap that applies to every dimension group of the 4D
     * series (or over its computed image, when the active pane shows that),
     * and makes the active pane edit it.
     */
    createNewLabelMapForDynamicVolume: async ({ label }: { label?: string } = {}) => {
      const viewportId = viewportGridService.getActiveViewportId();
      const dynamic4DDisplaySet = actions.getDynamic4DDisplaySet();
      if (!viewportId || !dynamic4DDisplaySet) {
        notifyError('No 4D series to segment');
        return;
      }

      const shown = new Set(
        cornerstoneViewportService
          .getViewportDisplaySets(viewportId)
          .map(displaySet => displaySet.displaySetInstanceUID)
      );
      const [computed] = actions.getComputedDisplaySets();
      const referenceDisplaySet =
        !shown.has(dynamic4DDisplaySet.displaySetInstanceUID) &&
        computed &&
        shown.has(computed.displaySetInstanceUID)
          ? computed
          : dynamic4DDisplaySet;

      return commandsManager.run('createLabelmapForViewport', {
        viewportId,
        options: {
          displaySetInstanceUID: referenceDisplaySet.displaySetInstanceUID,
          label,
          // The kinetic analysis samples one mask in every dimension group.
          dimensionGroupScope: 'all',
        },
      });
    },
  };

  const definitions = {
    showSegmentationsChart: {
      commandFn: actions.showSegmentationsChart,
      storeContexts: [],
      options: {},
    },
    playDynamicVolumeWhenLoaded: {
      commandFn: actions.playDynamicVolumeWhenLoaded,
      storeContexts: [],
      options: {},
    },
    exportTimeReportCSV: {
      commandFn: actions.exportTimeReportCSV,
      storeContexts: [],
      options: {},
    },
    swapDynamicWithComputedDisplaySet: {
      commandFn: actions.swapDynamicWithComputedDisplaySet,
      storeContexts: [],
      options: {},
    },
    createNewLabelMapForDynamicVolume: {
      commandFn: actions.createNewLabelMapForDynamicVolume,
      storeContexts: [],
      options: {},
    },
    swapComputedWithDynamicDisplaySet: {
      commandFn: actions.swapComputedWithDynamicDisplaySet,
      storeContexts: [],
      options: {},
    },
  };

  return {
    actions,
    definitions,
    defaultContext: 'DYNAMIC-VOLUME:CORNERSTONE',
  };
};

export default commandsModule;
