import { act, renderHook } from '@testing-library/react';
import { useSystem } from '../../contextProviders/SystemProvider';
import DisplaySetService from '../../services/DisplaySetService/DisplaySetService';
import { useDisplaySets } from '../useDisplaySets';
import useActiveViewportDisplaySets from '../useActiveViewportDisplaySets';

jest.mock('../../contextProviders/SystemProvider', () => ({ useSystem: jest.fn() }));

function row(id: string, SeriesNumber: number) {
  return {
    displaySetInstanceUID: id,
    StudyInstanceUID: 'study',
    SeriesInstanceUID: 'series-' + id,
    SeriesNumber,
  } as AppTypes.DisplaySet;
}

it('publishes stable list snapshots on adds, metadata changes, order changes and removals', () => {
  const catalog = new DisplaySetService();
  (useSystem as jest.Mock).mockReturnValue({
    servicesManager: { services: { displaySetService: catalog } },
  });
  const first = row('ct', 1);
  const second = row('pt', 2);
  catalog.addDisplaySets(second);
  const { result, unmount } = renderHook(useDisplaySets);
  const initial = result.current;
  expect(initial).toEqual([second]);
  expect(catalog.getActiveDisplaySets()).toBe(initial);
  act(() => {
    catalog.addDisplaySets(first);
  });
  const loaded = result.current;
  expect(loaded).toEqual([first, second]);
  expect(initial).toEqual([second]);
  first.SeriesNumber = 3;
  act(() => catalog.notifyDisplaySetUpdated('ct', 'reload'));
  expect(result.current).toEqual([second, first]);
  expect(loaded).toEqual([first, second]);
  const changed = result.current;
  act(() => catalog.sortDisplaySets((a, b) => a.SeriesNumber - b.SeriesNumber, 'descending'));
  expect(result.current).not.toBe(changed);
  expect(result.current).toEqual([second, first]);
  act(() => catalog.deleteDisplaySet('pt'));
  expect(result.current).toEqual([first]);
  expect(changed).toEqual([second, first]);
  unmount();
  catalog.onModeExit();
});

it('updates the active pane on catalog and grid changes, and drops subscriptions', () => {
  const catalog = new DisplaySetService();
  const ct = row('ct', 1);
  const pt = row('pt', 2);
  catalog.addDisplaySets(ct);
  const viewports = new Map([['fusion', { displaySetInstanceUIDs: ['pt', 'ct'] }]]);
  let state = { viewports, activeViewportId: 'fusion' };
  const listeners = new Set<() => void>();
  const grid = {
    subscribeToState: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getState: () => state,
  };
  (useSystem as jest.Mock).mockReturnValue({
    servicesManager: { services: { displaySetService: catalog, viewportGridService: grid } },
  });
  const { result, unmount } = renderHook(useActiveViewportDisplaySets);
  expect(result.current).toEqual([ct]);
  act(() => {
    catalog.addDisplaySets(pt);
  });
  expect(result.current).toEqual([pt, ct]);
  act(() => catalog.deleteDisplaySet('ct'));
  expect(result.current).toEqual([pt]);
  act(() => {
    state = { viewports, activeViewportId: 'empty' };
    listeners.forEach(notify => notify());
  });
  expect(result.current).toEqual([]);
  expect(listeners.size).toBe(1);
  unmount();
  expect(listeners.size).toBe(0);
  catalog.onModeExit();
});
