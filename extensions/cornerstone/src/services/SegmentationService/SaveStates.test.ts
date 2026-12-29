import { SaveStates } from './SaveStates';

function saveStates() {
  const changes: [string, boolean][] = [];
  const states = new SaveStates((id, { dirty }) => changes.push([id, dirty]));
  return { states, changes };
}

describe('SaveStates', () => {
  it('starts clean, and reports the first of several edits', () => {
    const { states, changes } = saveStates();
    states.track('a');
    expect(states.get('a')).toEqual({ dirty: false });
    expect(states.hasUnsaved()).toBe(false);

    states.markEdited('a');
    states.markEdited('a');

    expect(states.get('a')).toEqual({ dirty: true });
    expect(states.get('b')).toEqual({ dirty: false });
    expect(states.hasUnsaved()).toBe(true);
    expect(changes).toEqual([['a', true]]);
  });

  it('gives the same frozen state until it changes', () => {
    const { states } = saveStates();
    states.track('a');
    states.markEdited('a');
    const state = states.get('a');
    states.markEdited('a');
    expect(states.get('a')).toBe(state);
    expect(Object.isFrozen(state)).toBe(true);
  });

  it('counts an edit of something that it was not told about', () => {
    const { states } = saveStates();
    states.markEdited('late');
    expect(states.get('late').dirty).toBe(true);
    expect(states.describe('later', 'names')).toBe(false);
    expect(states.describe('later', 'other names')).toBe(true);
  });

  it('compares each description with the one before', () => {
    const { states } = saveStates();
    states.track('a', 'v1');
    expect(states.describe('a', 'v1')).toBe(false);
    expect(states.describe('a', 'v2')).toBe(true);
    expect(states.describe('a', 'v2')).toBe(false);
    // Whether a difference is an edit is for the caller to say.
    expect(states.get('a').dirty).toBe(false);
  });

  it('is saved as the confirmed instance', () => {
    const { states, changes } = saveStates();
    states.track('a');
    states.markEdited('a');
    const confirm = states.beginSave('a');
    expect(states.get('a')).toEqual({ dirty: true });

    expect(confirm({ SOPInstanceUID: '9.9', SeriesInstanceUID: '9' })).toBe(true);

    expect(states.get('a')).toEqual({
      dirty: false,
      saved: { SOPInstanceUID: '9.9', SeriesInstanceUID: '9', savedAt: expect.any(Number) },
    });
    states.markEdited('a');
    expect(states.get('a')).toMatchObject({ dirty: true, saved: { SOPInstanceUID: '9.9' } });
    expect(changes).toEqual([
      ['a', true],
      ['a', false],
      ['a', true],
    ]);
  });

  it('keeps an edit made during a store unsaved, also when it was dirty before', () => {
    const { states } = saveStates();
    states.markEdited('a');
    const confirm = states.beginSave('a');
    states.markEdited('a');

    expect(confirm({ SOPInstanceUID: 'first' })).toBe(true);
    expect(states.get('a')).toMatchObject({ dirty: true, saved: { SOPInstanceUID: 'first' } });

    states.beginSave('a')({ SOPInstanceUID: 'second' });
    expect(states.get('a')).toMatchObject({ dirty: false, saved: { SOPInstanceUID: 'second' } });
  });

  it('lets the save that started last count, whichever reply comes first', () => {
    const { states } = saveStates();
    states.markEdited('a');
    const first = states.beginSave('a');
    states.markEdited('a');
    const second = states.beginSave('a');

    expect(second({ SOPInstanceUID: 'new' })).toBe(true);
    expect(first({ SOPInstanceUID: 'old' })).toBe(false);
    expect(second({ SOPInstanceUID: 'again' })).toBe(false);
    expect(states.get('a')).toMatchObject({ dirty: false, saved: { SOPInstanceUID: 'new' } });
  });

  it('ignores a receipt for something that was removed, also when its id is used again', () => {
    const { states } = saveStates();
    states.markEdited('a');
    const confirm = states.beginSave('a');
    states.forget('a');
    expect(confirm({ SOPInstanceUID: 'gone' })).toBe(false);

    states.track('a');
    states.markEdited('a');
    expect(confirm({ SOPInstanceUID: 'gone' })).toBe(false);
    expect(states.get('a')).toEqual({ dirty: true });

    states.clear();
    expect(states.hasUnsaved()).toBe(false);
  });

  it('finds what was stored as an instance, by each of its saves, in its archive', () => {
    const { states } = saveStates();
    const instance = (SOPInstanceUID: string) => ({
      SOPInstanceUID,
      SeriesInstanceUID: '1.2',
      StudyInstanceUID: '1',
      dataSourceName: 'archive',
    });
    states.track('a');
    states.track('b');
    const late = states.beginSave('a');
    states.beginSave('a')(instance('second'));
    // Confirmed after the save that started later: a version all the same.
    expect(late(instance('first'))).toBe(false);
    states.beginSave('b')(instance('other'));

    expect(['first', 'second', 'other'].map(sop => states.findStoredAs(instance(sop)))).toEqual([
      'a',
      'a',
      'b',
    ]);
    for (const [key, value] of Object.entries(instance('second'))) {
      expect(states.findStoredAs({ ...instance('second'), [key]: `not ${value}` })).toBeUndefined();
    }
    expect(states.findStoredAs({})).toBeUndefined();

    states.forget('a');
    expect(states.findStoredAs(instance('second'))).toBeUndefined();
  });

  it('needs the SOPInstanceUID of the stored instance', () => {
    const { states } = saveStates();
    states.markEdited('a');
    expect(() => states.beginSave('a')({ SOPInstanceUID: '' })).toThrow('SOPInstanceUID');
    expect(states.get('a')).toEqual({ dirty: true });
  });
});
