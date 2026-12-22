import { createElement } from 'react';
import { act, render } from '@testing-library/react';

import PanelStudyBrowser from './PanelStudyBrowser';

type QidoStudy = { studyInstanceUid: string; date?: string; mrn?: string };
type Request = {
  query: Record<string, unknown>;
  resolve: (studies: QidoStudy[]) => void;
  reject: (error: Error) => void;
};

// Study searches wait until a test answers them, in the order it chooses.
const mockRequests: Request[] = [];
const mockDataSource = {
  query: {
    studies: {
      search: jest.fn(
        query =>
          new Promise<QidoStudy[]>((resolve, reject) => {
            mockRequests.push({ query, resolve, reject });
          })
      ),
    },
  },
  retrieve: { series: { metadata: jest.fn() } },
};

// The registry: the active display sets, and the DISPLAY_SETS_ADDED listeners.
const mockActive = { sets: [], notify: new Set<() => void>(), added: new Set<(event) => void>() };
const mockSystem = {
  servicesManager: {
    services: {
      displaySetService: {
        EVENTS: { DISPLAY_SETS_ADDED: 'added' },
        subscribe: (_event, callback) => {
          mockActive.added.add(callback);
          return { unsubscribe: () => mockActive.added.delete(callback) };
        },
        getActiveDisplaySets: () => mockActive.sets,
        getDisplaySetByUID: uid => mockActive.sets.find(set => set.displaySetInstanceUID === uid),
        getSortCriteria: () => () => 0,
      },
      customizationService: { getCustomization: () => undefined },
    },
  },
  commandsManager: {},
  extensionManager: { getActiveDataSource: () => [mockDataSource], appConfig: {} },
};
const mockViewer = { primary: ['A'] };
// The props of the last render of the browser and of its header.
const mockLast = { browser: null, header: null };

jest.mock('@ohif/core', () => {
  const { useSyncExternalStore } = jest.requireActual('react');
  const { createStudyBrowserTabs } = jest.requireActual(
    '../../../../../platform/core/src/utils/createStudyBrowserTabs'
  );
  return {
    useSystem: () => mockSystem,
    useDisplaySets: () =>
      useSyncExternalStore(
        notify => {
          mockActive.notify.add(notify);
          return () => mockActive.notify.delete(notify);
        },
        () => mockActive.sets
      ),
    utils: {
      formatDate: date => date,
      formatTime: time => time,
      createStudyBrowserTabs,
      thumbnailNoImageModalities: [],
    },
  };
});

// The browser shows the thumbnails of the open studies of the active tab.
jest.mock('@ohif/ui-next', () => {
  const { createElement } = jest.requireActual('react');
  return {
    useImageViewer: () => ({ StudyInstanceUIDs: mockViewer.primary }),
    useViewportGrid: () => [
      { activeViewportId: 'viewport', viewports: new Map(), isHangingProtocolLayout: false },
    ],
    Separator: () => null,
    StudyBrowser: props => {
      mockLast.browser = props;
      const tab = props.tabs.find(({ name }) => name === props.activeTabName);
      return createElement(
        'div',
        null,
        (tab?.studies ?? [])
          .filter(study => props.expandedStudyInstanceUIDs.includes(study.studyInstanceUid))
          .flatMap(study => study.displaySets)
          .map(({ displaySetInstanceUID }) =>
            createElement('div', {
              key: displaySetInstanceUID,
              id: `thumbnail-${displaySetInstanceUID}`,
            })
          )
      );
    },
  };
});
jest.mock('./PanelStudyBrowserHeader', () => ({
  PanelStudyBrowserHeader: props => {
    mockLast.header = props;
    return null;
  },
}));
jest.mock('./SeriesThumbnail', () => ({ SeriesThumbnail: () => null }));
jest.mock('./resolveThumbnailDetails', () => ({ resolveThumbnailDetails: () => undefined }));
jest.mock('../../Components/MoreDropdownMenu', () => () => null);

const settle = () => new Promise(resolve => setTimeout(resolve, 0));

/** Answers the pending study search whose query has the given fields. */
async function reply(fields: Record<string, unknown>, answer: QidoStudy[] | Error) {
  const index = mockRequests.findIndex(({ query }) =>
    Object.entries(fields).every(([key, value]) => query[key] === value)
  );
  expect(index).toBeGreaterThanOrEqual(0);
  const [request] = mockRequests.splice(index, 1);
  await act(async () => {
    if (answer instanceof Error) {
      request.reject(answer);
    } else {
      request.resolve(answer);
    }
    await settle();
  });
}

/** Answers the study search of a primary study and the search for its patient's studies. */
async function loadPatient(study: QidoStudy, patientStudies: QidoStudy[]) {
  await reply({ studyInstanceUid: study.studyInstanceUid }, [study]);
  await reply({ patientId: study.mrn }, patientStudies);
}

const series = (displaySetInstanceUID: string, StudyInstanceUID: string, fields = {}) => ({
  displaySetInstanceUID,
  StudyInstanceUID,
  SeriesInstanceUID: `${displaySetInstanceUID}-series`,
  Modality: 'CT',
  thumbnailSrc: 'data:,',
  ...fields,
});

/** Adds display sets to the registry, and tells the listeners afterwards. */
function addToRegistry(sets) {
  act(() => {
    mockActive.sets = [...mockActive.sets, ...sets];
    mockActive.notify.forEach(notify => notify());
  });
}

/** Sends DISPLAY_SETS_ADDED, as the registry does for display sets made in the viewer. */
function announce(sets, madeInClient = true) {
  act(() => {
    mockActive.added.forEach(callback =>
      callback({ displaySetsAdded: sets, options: { madeInClient } })
    );
  });
}

const activeTab = () => mockLast.browser.activeTabName;
const expanded = () => mockLast.browser.expandedStudyInstanceUIDs;
const studiesIn = (tabName: string) =>
  mockLast.browser.tabs
    .find(({ name }) => name === tabName)
    .studies.map(({ studyInstanceUid }) => studyInstanceUid);
const layout = () => mockLast.header.viewPresets.find(({ selected }) => selected).id;

const panel = () => createElement(PanelStudyBrowser);
const scrolled: string[] = [];

// Patient P has the primary study A and a prior A0; patient Q has B and a prior B0.
const A = { studyInstanceUid: 'A', date: '2024-01-01', mrn: 'P' };
const A0 = { studyInstanceUid: 'A0', date: '2023-06-01', mrn: 'P' };
const B = { studyInstanceUid: 'B', date: '2024-02-01', mrn: 'Q' };
const B0 = { studyInstanceUid: 'B0', date: '2023-02-01', mrn: 'Q' };

beforeAll(() => {
  // jsdom has no scrollIntoView.
  Element.prototype.scrollIntoView = function scrollIntoView() {
    scrolled.push(this.id);
  };
});

beforeEach(() => {
  mockRequests.length = 0;
  mockDataSource.query.studies.search.mockClear();
  mockActive.sets = [];
  mockViewer.primary = ['A'];
  scrolled.length = 0;
});

describe('PanelStudyBrowser', () => {
  it('lists none of the previous studies after the primary studies change, while the new requests wait and after they fail', async () => {
    const { rerender } = render(panel());
    await loadPatient(A, [A, A0]);
    expect(studiesIn('all')).toEqual(['A', 'A0']);

    mockViewer.primary = ['B'];
    rerender(panel());
    expect(studiesIn('all')).toEqual([]);

    await reply({ studyInstanceUid: 'B' }, new Error('search failed'));
    expect(studiesIn('all')).toEqual([]);
    expect(studiesIn('primary')).toEqual([]);
  });

  it('ignores a late reply for the previous studies, and lists the new study when its priors fail', async () => {
    const { rerender } = render(panel());
    await reply({ studyInstanceUid: 'A' }, [A]);

    mockViewer.primary = ['B'];
    rerender(panel());
    await reply({ studyInstanceUid: 'B' }, [B]);
    await reply({ patientId: 'Q' }, new Error('priors failed'));
    expect(studiesIn('all')).toEqual(['B']);

    await reply({ patientId: 'P' }, [A, A0]);
    expect(studiesIn('all')).toEqual(['B']);
    expect(studiesIn('primary')).toEqual(['B']);
  });

  it('keeps the chosen tab, open studies and layout over the same primary studies and new series, and starts again for other ones', async () => {
    const { rerender } = render(panel());
    await loadPatient(A, [A, A0]);
    expect([activeTab(), expanded(), layout()]).toEqual(['all', ['A'], 'thumbnails']);

    act(() => {
      mockLast.browser.onClickTab('primary');
      mockLast.browser.onClickStudy('A');
      mockLast.header.updateViewPresetValue({ id: 'list' });
    });
    act(() => mockLast.browser.onClickStudy('A0'));
    const chosen = ['primary', ['A0'], 'list'];
    expect([activeTab(), expanded(), layout()]).toEqual(chosen);

    const searches = mockDataSource.query.studies.search.mock.calls.length;
    mockViewer.primary = ['A'];
    rerender(panel());
    addToRegistry([series('A1', 'A')]);
    announce([series('A1', 'A')], false);
    expect([activeTab(), expanded(), layout()]).toEqual(chosen);
    expect(mockDataSource.query.studies.search).toHaveBeenCalledTimes(searches);
    expect(studiesIn('all')).toEqual(['A', 'A0']);

    mockViewer.primary = ['B'];
    rerender(panel());
    expect([activeTab(), expanded(), layout()]).toEqual(['all', ['B'], 'thumbnails']);
    await loadPatient(B, [B, B0]);
    expect(studiesIn('all')).toEqual(['B', 'B0']);
  });

  it('opens the study of a series made in the viewer and scrolls to its thumbnail once it is shown', async () => {
    render(panel());
    await loadPatient(A, [A, A0]);
    act(() => mockLast.browser.onClickTab('primary'));

    const made = series('X', 'A0');
    announce([made]);
    expect([activeTab(), expanded()]).toEqual(['all', ['A', 'A0']]);
    expect(scrolled).toEqual([]);

    addToRegistry([made]);
    expect(scrolled).toEqual(['thumbnail-X']);
  });

  it('neither opens, switches to nor later scrolls to a series that the browser does not list', async () => {
    render(panel());
    act(() => mockLast.browser.onClickTab('primary'));

    // The prior is not listed yet when its series is made.
    const made = series('X', 'A0');
    addToRegistry([made]);
    announce([made]);
    await loadPatient(A, [A, A0]);
    expect([activeTab(), expanded()]).toEqual(['primary', ['A']]);
    act(() => mockLast.browser.onClickTab('all'));
    expect(scrolled).toEqual([]);

    // A series made in the viewer that the browser leaves out, as a computed 4D image.
    act(() => mockLast.browser.onClickStudy('A'));
    const hidden = series('H', 'A', { excludeFromThumbnailBrowser: true });
    addToRegistry([hidden]);
    announce([hidden]);
    expect([activeTab(), expanded()]).toEqual(['all', []]);
    act(() => mockLast.browser.onClickStudy('A0'));
    expect(scrolled).toEqual([]);
  });
});
