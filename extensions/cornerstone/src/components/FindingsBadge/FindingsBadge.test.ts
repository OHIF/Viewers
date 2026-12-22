/**
 * The badge of a read-only review against the real grid: it says what the pane
 * reviews, and Load or Close ends the review and the badge with it.
 */
import { createElement } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';

import ViewportGridService from '../../../../../platform/core/src/services/ViewportGridService/ViewportGridService';
import FindingsBadge from './FindingsBadge';

const mockSystem: { current: Record<string, unknown> } = { current: {} };
jest.mock('@ohif/core', () => ({ useSystem: () => mockSystem.current }));
jest.mock('@ohif/ui-next', () => ({ Icons: { ByName: () => null, Close: () => null } }));
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

function setup() {
  const displaySets: Record<string, Record<string, unknown>> = {
    ct: { displaySetInstanceUID: 'ct', Modality: 'CT' },
    other: { displaySetInstanceUID: 'other', Modality: 'MR' },
  };
  for (const [id, Modality] of [
    ['seg', 'SEG'],
    ['rt', 'RTSTRUCT'],
    ['sr', 'SR'],
  ]) {
    displaySets[id] = {
      displaySetInstanceUID: id,
      Modality,
      SeriesDescription: `${Modality} series`,
      isImagingMeasurementReport: true,
      isLoaded: true,
      load: async () => undefined,
    };
  }
  let finish: () => void;
  const services: Record<string, unknown> = {
    displaySetService: {
      getDisplaySetByUID: (id: string) => displaySets[id],
      resolveReferences: async () => ['ct'],
      load: (id: string) =>
        new Promise<void>(resolve => {
          finish = () => {
            displaySets[id].isLoaded = true;
            resolve();
          };
        }),
    },
  };
  const grid = new ViewportGridService({ servicesManager: { services } as never });
  services.viewportGridService = grid;
  grid.setLayout({
    numRows: 1,
    numCols: 2,
    findOrCreateViewport: position => ({
      viewportOptions: { viewportId: position ? 'right' : 'left' },
      displaySetInstanceUIDs: [position ? 'ct' : 'other'],
    }),
  });
  const commandsManager = { run: jest.fn(async () => undefined) };
  mockSystem.current = { servicesManager: { services }, commandsManager };
  return { grid, commandsManager, displaySets, finishLoad: () => finish() };
}

const badge = (viewportId: string) =>
  document.querySelector<HTMLElement>(`[data-cy="FindingsBadge-${viewportId}"]`);

function renderPanes() {
  for (const viewportId of ['left', 'right']) {
    render(createElement(FindingsBadge, { viewportId }));
  }
}

it.each([
  ['seg', 'SEG'],
  ['rt', 'RTSTRUCT'],
  ['sr', 'SR'],
])(
  'offers to load and to close %s in the pane that opened it, in every mode',
  async (id, modality) => {
    const { grid, commandsManager } = setup();
    renderPanes();
    expect(badge('left')).toBeNull();
    await act(async () => {
      await grid.open('left', id);
    });
    expect(badge('left').textContent).toBe(`${modality} · Read onlyLoad`);
    expect(badge('right')).toBeNull();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Load' }));
    });
    expect(commandsManager.run).toHaveBeenCalledWith('loadFindings', {
      viewportId: 'left',
      displaySetInstanceUID: id,
    });
    // A command that loaded nothing leaves the review usable.
    expect(screen.getByRole('button', { name: 'Load' })).toHaveProperty('disabled', false);

    act(() => {
      screen.getByRole('button', { name: 'Close' }).click();
    });
    expect(badge('left')).toBeNull();
    expect(grid.getAssignment('left')).toEqual({ viewportId: 'left', source: 'other' });
  }
);

it('keeps Enter and Space for its buttons, and leaves the other keys to the hotkeys', async () => {
  const { grid } = setup();
  renderPanes();
  await act(async () => {
    await grid.open('left', 'seg');
  });
  const hotkeys = jest.fn();
  document.addEventListener('keydown', hotkeys);
  for (const name of ['Load', 'Close']) {
    const button = screen.getByRole('button', { name });
    for (const key of ['Enter', ' ', 'ArrowDown']) {
      fireEvent.keyDown(button, { key });
    }
  }
  document.removeEventListener('keydown', hotkeys);
  expect(hotkeys.mock.calls.map(([event]) => event.key)).toEqual(['ArrowDown', 'ArrowDown']);
});

it('goes when the findings are loaded, editable or not', async () => {
  const { grid } = setup();
  renderPanes();
  await act(async () => {
    await grid.open('left', 'seg');
  });
  act(() => {
    grid.keepReview('left');
  });
  expect(badge('left')).toBeNull();
  expect(grid.getAssignment('right').display.collections.seg).toBe('view');

  await act(async () => {
    await grid.open('left', 'rt');
  });
  expect(badge('left')).not.toBeNull();
  act(() => {
    grid.shareCollection({
      collectionId: 'copy',
      displaySetId: 'rt',
      replaces: 'rt',
      sourceDisplaySetIds: ['ct'],
      access: 'edit',
    });
    grid.setDisplays([
      {
        viewportId: 'left',
        display: {
          collections: { rt: 'hide', copy: 'edit' },
          activeSegmentationId: 'copy',
          editing: true,
        },
      },
    ]);
  });
  expect(grid.getAssignment('left').opened).toBe('rt');
  expect(badge('left')).toBeNull();
});

it('waits for the findings to load', async () => {
  const { grid, displaySets, finishLoad } = setup();
  displaySets.seg.isLoaded = false;
  renderPanes();
  let opening: Promise<unknown>;
  await act(async () => {
    opening = grid.open('left', 'seg');
    await new Promise(resolve => setTimeout(resolve, 0));
  });
  expect(grid.getReview('left')).toBe('seg');
  expect(badge('left')).toBeNull();
  await act(async () => {
    finishLoad();
    await opening;
  });
  expect(badge('left')).not.toBeNull();
});

it('gives way to the message of its pane about the findings', async () => {
  const { grid } = setup();
  await act(async () => {
    await grid.open('left', 'seg');
  });
  const failure = { status: 'failed', displaySetId: 'seg', error: { message: 'No mount' } };
  const read = jest.spyOn(grid, 'getPaneLoadState').mockReturnValue(failure as never);
  renderPanes();
  expect(grid.getReview('left')).toBe('seg');
  expect(badge('left')).toBeNull();
  read.mockRestore();
});
