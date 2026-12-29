import i18n from 'i18next';

import type DisplaySetService from '../services/DisplaySetService/DisplaySetService';

/** What the tabs read of a study: its UID, and its date for the order and the recent tab. */
export type TabStudy = { studyInstanceUid: string; date?: string };

/** What the tabs read of a series row: its display set, and the study that lists it. */
export type TabSeries = { displaySetInstanceUID: string; StudyInstanceUID: string };

/**
 * A tab of the study browser. Its studies are newest first, and each has the
 * rows of its series in the thumbnail tray order as `displaySets`.
 */
export type TabProp<Study extends TabStudy = TabStudy, Series extends TabSeries = TabSeries> = {
  name: string;
  label: string;
  studies: (Study & { displaySets: Series[] })[];
};

/** The tabs of the study browser: primary, recent and all. */
export type TabsProps<
  Study extends TabStudy = TabStudy,
  Series extends TabSeries = TabSeries,
> = TabProp<Study, Series>[];

/**
 * Builds the tabs of the study browser. The studies and the series rows are the
 * caller's own types, and the tabs carry them as they are, so the component
 * that shows the tabs can check them.
 *
 * @param primaryStudyInstanceUIDs - The studies of the primary tab.
 * @param studyDisplayList - The studies to list.
 * @param displaySets - The series rows, listed under the study of their `StudyInstanceUID`.
 * @param recentTimeframeMS - How much older than the oldest primary study a study of
 *    the recent tab can be, in milliseconds.
 * @param displaySetService - Gives the display sets of the rows and the thumbnail tray order.
 */
export function createStudyBrowserTabs<Study extends TabStudy, Series extends TabSeries>(
  primaryStudyInstanceUIDs: readonly string[],
  studyDisplayList: readonly Study[],
  displaySets: readonly Series[],
  recentTimeframeMS = 31536000000,
  displaySetService: Pick<DisplaySetService, 'getDisplaySetByUID' | 'getSortCriteria'>
): TabsProps<Study, Series> {
  const primaryStudies: TabProp<Study, Series>['studies'] = [];
  const allStudies: TabProp<Study, Series>['studies'] = [];
  // The thumbnail tray order: the sort picked in the study browser, or the default order.
  const sortCriteria = displaySetService.getSortCriteria('thumbnailTray');

  studyDisplayList.forEach(study => {
    const displaySetsForStudy = displaySets.filter(
      ds => ds.StudyInstanceUID === study.studyInstanceUid
    );

    const sortedDisplaySets = displaySetsForStudy.sort((a, b) => {
      const displaySetA = displaySetService.getDisplaySetByUID(a.displaySetInstanceUID);
      const displaySetB = displaySetService.getDisplaySetByUID(b.displaySetInstanceUID);
      return sortCriteria(displaySetA, displaySetB);
    });

    // return displaySetA.SeriesInstanceUID.localeCompare(displaySetB.SeriesInstanceUID);

    const tabStudy = Object.assign({}, study, {
      displaySets: sortedDisplaySets,
    });

    if (primaryStudyInstanceUIDs.includes(study.studyInstanceUid)) {
      primaryStudies.push(tabStudy);
    }
    allStudies.push(tabStudy);
  });

  const primaryStudiesTimestamps = primaryStudies
    .filter(study => study.date)
    .map(study => new Date(study.date).getTime());

  const recentStudies =
    primaryStudiesTimestamps.length > 0
      ? allStudies.filter(study => {
          const oldestPrimaryTimeStamp = Math.min(...primaryStudiesTimestamps);

          if (!study.date) {
            return false;
          }
          const studyTimeStamp = new Date(study.date).getTime();
          return oldestPrimaryTimeStamp - studyTimeStamp < recentTimeframeMS;
        })
      : [];

  // Newest first
  const _byDate = (a, b) => {
    const dateA = Date.parse(a);
    const dateB = Date.parse(b);

    return dateB - dateA;
  };

  const tabs = [
    {
      name: 'primary',
      label: i18n.t('StudyBrowser:Primary'),
      studies: primaryStudies.sort((studyA, studyB) => _byDate(studyA.date, studyB.date)),
    },
    {
      name: 'recent',
      label: i18n.t('StudyBrowser:Recent'),
      studies: recentStudies.sort((studyA, studyB) => _byDate(studyA.date, studyB.date)),
    },
    {
      name: 'all',
      label: i18n.t('StudyBrowser:All'),
      studies: allStudies.sort((studyA, studyB) => _byDate(studyA.date, studyB.date)),
    },
  ];

  return tabs;
}
