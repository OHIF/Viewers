import { act, renderHook } from '@testing-library/react';
import { utilities } from '@cornerstonejs/core';
import { useUndoRedoState } from './useUndoRedoState';

// The history of Cornerstone itself, not a mock: the hook relies on the event it sends.
const { DefaultHistoryMemo: history } = utilities.HistoryMemo;

/** One step. `allowed` is what an application lets Undo and Redo do. */
function step(allowed = () => true) {
  const memo = { restoreMemo: jest.fn(), canRestore: allowed };
  history.push(memo);
  return memo;
}

describe('useUndoRedoState', () => {
  beforeEach(() => history.clear());

  it('has the state of a history that is there before the header', () => {
    step();
    const { result } = renderHook(() => useUndoRedoState());
    expect(result.current).toEqual({ canUndo: true, canRedo: false });
  });

  it('follows a new step, Undo, Redo, a step that ends Redo, and an emptied history', () => {
    const { result } = renderHook(() => useUndoRedoState());
    const after = (change: () => unknown) => {
      act(() => void change());
      return [result.current.canUndo, result.current.canRedo];
    };
    expect(after(() => undefined)).toEqual([false, false]);
    expect(after(() => step())).toEqual([true, false]);
    expect(after(() => step())).toEqual([true, false]);
    expect(after(() => history.undo())).toEqual([true, true]);
    expect(after(() => history.undo())).toEqual([false, true]);
    expect(after(() => history.redo())).toEqual([true, true]);
    expect(after(() => step())).toEqual([true, false]);
    expect(after(() => history.clear())).toEqual([false, false]);
  });

  it('follows a group and a restriction of the application', () => {
    const { result } = renderHook(() => useUndoRedoState());
    act(() => {
      history.startGroupRecording();
      step();
    });
    expect(result.current.canUndo).toBe(false);
    act(() => history.endGroupRecording());
    expect(result.current.canUndo).toBe(true);

    let allowed = true;
    act(() => void step(() => allowed));
    act(() => {
      allowed = false;
      history.notify();
    });
    expect(result.current.canUndo).toBe(false);
  });

  it('stops listening with the header', () => {
    let renders = 0;
    const { unmount } = renderHook(() => {
      renders++;
      return useUndoRedoState();
    });
    unmount();
    const before = renders;
    act(() => void step());
    expect(renders).toBe(before);
  });
});
