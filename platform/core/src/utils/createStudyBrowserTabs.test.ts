import { createStudyBrowserTabs } from './createStudyBrowserTabs';
import { sortCriteriaFor as mockSortCriteriaFor } from '../services/DisplaySetService/DisplaySetService';

const mockDisplaySets = [
  { displaySetInstanceUID: 'ds-2', StudyInstanceUID: 'study', SeriesNumber: 2 },
  { displaySetInstanceUID: 'ds-1', StudyInstanceUID: 'study', SeriesNumber: 1 },
  { displaySetInstanceUID: 'ds-3', StudyInstanceUID: 'study', SeriesNumber: 3 },
];

let mockDisplaySetSort = null;
// The default series order, deliberately not the series number order.
const mockDefaultOrder = (a, b) =>
  a.displaySetInstanceUID === 'ds-2' ? -1 : b.displaySetInstanceUID === 'ds-2' ? 1 : 0;

// Only what the tabs read of the service, with display sets that are just as
// complete as the tabs need.
const displaySetService = {
  getDisplaySetByUID: uid => mockDisplaySets.find(ds => ds.displaySetInstanceUID === uid),
  getSortCriteria: () => mockSortCriteriaFor(mockDisplaySetSort, mockDefaultOrder),
} as unknown as Parameters<typeof createStudyBrowserTabs>[4];

const seriesNumbersShown = (displaySets = mockDisplaySets) =>
  createStudyBrowserTabs(
    ['study'],
    [{ studyInstanceUid: 'study' }],
    [...displaySets],
    undefined,
    displaySetService
  )[0].studies[0].displaySets.map(ds => ds.SeriesNumber);

const bySeriesNumber = (a, b) => a.SeriesNumber - b.SeriesNumber;

describe('createStudyBrowserTabs', () => {
  afterEach(() => {
    mockDisplaySetSort = null;
  });

  it('lists each row under the study of its StudyInstanceUID, as the caller made it', () => {
    const studies = [
      { studyInstanceUid: 'prior', date: '2020-01-01', description: 'Prior' },
      { studyInstanceUid: 'study', date: '2024-01-01', description: 'Primary' },
    ];
    const rows = [
      { displaySetInstanceUID: 'ds-1', StudyInstanceUID: 'prior', label: 'one' },
      { displaySetInstanceUID: 'ds-2', StudyInstanceUID: 'study', label: 'two' },
      { displaySetInstanceUID: 'ds-3', StudyInstanceUID: 'other', label: 'three' },
    ];
    const [primary, , all] = createStudyBrowserTabs(
      ['study'],
      studies,
      rows,
      undefined,
      displaySetService
    );
    // Typed by the tabs, so tsc checks that they carry the caller's fields.
    const listed = (tab: typeof all) =>
      tab.studies.map(study => [study.description, study.displaySets.map(row => row.label)]);
    expect(listed(primary)).toEqual([['Primary', ['two']]]);
    expect(listed(all)).toEqual([
      ['Primary', ['two']],
      ['Prior', ['one']],
    ]);
  });

  it('uses the default series order while no sort has been picked', () => {
    expect(seriesNumbersShown()[0]).toBe(2);
  });

  it('shows the series in the sort picked in the study browser', () => {
    mockDisplaySetSort = { sortFn: bySeriesNumber, direction: 'ascending' };
    expect(seriesNumbersShown()).toEqual([1, 2, 3]);
  });

  it('reverses the picked sort when the direction is descending', () => {
    mockDisplaySetSort = { sortFn: bySeriesNumber, direction: 'descending' };
    expect(seriesNumbersShown()).toEqual([3, 2, 1]);
  });

  it('keeps the default order for ties in both directions, as for the display sets of one split series', () => {
    const sameSeries = () => 0;
    for (const direction of ['ascending', 'descending']) {
      mockDisplaySetSort = { sortFn: sameSeries, direction };
      expect(seriesNumbersShown()[0]).toBe(2);
      expect(seriesNumbersShown([...mockDisplaySets].reverse())[0]).toBe(2);
    }
  });
});
