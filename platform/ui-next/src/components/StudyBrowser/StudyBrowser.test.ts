import { createElement, Fragment, useState } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';

import { StudyBrowser } from './StudyBrowser';
import type { StudyBrowserTab, StudyBrowserThumbnail } from './types';
import { TooltipProvider } from '../Tooltip';

// jsdom has neither observer; the thumbnail list and the scroll area start one.
class NoopObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
  takeRecords() {
    return [];
  }
}

beforeAll(() => {
  Object.assign(globalThis, { IntersectionObserver: NoopObserver, ResizeObserver: NoopObserver });
});

const series = (displaySetInstanceUID: string): StudyBrowserThumbnail => ({
  displaySetInstanceUID,
  description: `Series ${displaySetInstanceUID}`,
  componentType: 'thumbnail',
  isDraggable: false,
});

const tabs: StudyBrowserTab[] = [
  {
    name: 'all',
    label: 'All',
    studies: [
      { studyInstanceUid: 'A', description: 'Study A', displaySets: [series('A1')] },
      { studyInstanceUid: 'B', description: 'Study B', displaySets: [series('B1')] },
    ],
  },
];

const studyButton = (description: string) => screen.getByText(description).closest('button');
const seriesShown = (displaySetInstanceUID: string) =>
  document.getElementById(`thumbnail-${displaySetInstanceUID}`) !== null;

// Holds the expanded studies as the panel does: a click on a study toggles it,
// and a series added for a study expands it.
function Panel() {
  const [expanded, setExpanded] = useState<readonly string[]>(['A']);
  const toggle = (studyInstanceUid: string) =>
    setExpanded(previous =>
      previous.includes(studyInstanceUid)
        ? previous.filter(uid => uid !== studyInstanceUid)
        : [...previous, studyInstanceUid]
    );
  const reveal = () =>
    setExpanded(previous => (previous.includes('B') ? previous : [...previous, 'B']));
  return createElement(
    Fragment,
    null,
    createElement('button', { onClick: reveal }, 'Reveal B'),
    createElement(StudyBrowser, {
      tabs,
      activeTabName: 'all',
      expandedStudyInstanceUIDs: expanded,
      onClickStudy: toggle,
    })
  );
}

describe('StudyBrowser', () => {
  it('opens a closed study when it is expanded, and a click then closes it', () => {
    render(createElement(TooltipProvider, null, createElement(Panel)));
    expect(studyButton('Study B').getAttribute('aria-expanded')).toBe('false');
    expect(seriesShown('B1')).toBe(false);

    fireEvent.click(screen.getByText('Reveal B'));
    expect(studyButton('Study B').getAttribute('aria-expanded')).toBe('true');
    expect(seriesShown('B1')).toBe(true);

    fireEvent.click(studyButton('Study B'));
    expect(studyButton('Study B').getAttribute('aria-expanded')).toBe('false');
    expect(seriesShown('B1')).toBe(false);

    fireEvent.click(studyButton('Study B'));
    expect(studyButton('Study B').getAttribute('aria-expanded')).toBe('true');
    expect(seriesShown('B1')).toBe(true);
    expect(seriesShown('A1')).toBe(true);
  });

  it('closes an open study when it is collapsed without a click', () => {
    const browser = (expandedStudyInstanceUIDs: readonly string[]) =>
      createElement(
        TooltipProvider,
        null,
        createElement(StudyBrowser, { tabs, activeTabName: 'all', expandedStudyInstanceUIDs })
      );
    const { rerender } = render(browser(['A', 'B']));
    expect(seriesShown('B1')).toBe(true);

    rerender(browser(['A']));
    expect(studyButton('Study B').getAttribute('aria-expanded')).toBe('false');
    expect(seriesShown('B1')).toBe(false);
    expect(seriesShown('A1')).toBe(true);
  });

  it('still opens and closes a study on a click when the expanded studies stay the same', () => {
    render(
      createElement(
        TooltipProvider,
        null,
        createElement(StudyBrowser, {
          tabs,
          activeTabName: 'all',
          expandedStudyInstanceUIDs: ['A'],
        })
      )
    );
    expect(studyButton('Study A').getAttribute('aria-expanded')).toBe('true');
    expect(seriesShown('A1')).toBe(true);

    fireEvent.click(studyButton('Study A'));
    expect(studyButton('Study A').getAttribute('aria-expanded')).toBe('false');
    expect(seriesShown('A1')).toBe(false);

    fireEvent.click(studyButton('Study A'));
    expect(studyButton('Study A').getAttribute('aria-expanded')).toBe('true');
    expect(seriesShown('A1')).toBe(true);
  });
});
