import { WorkingCopyTracker, type WorkingCopy } from './WorkingCopyTracker';

const provenance = { sourceId: 'seg-1', sourceCollectionId: 'seg-1', SOPInstanceUID: '1.2.3' };

function tracker() {
  const changes: [string, string][] = [];
  const copies = new WorkingCopyTracker((copy, change) => changes.push([copy.id, change]));
  return { copies, changes };
}

describe('WorkingCopyTracker', () => {
  it('records a clean copy with its provenance', () => {
    const { copies, changes } = tracker();
    const copy = copies.add(
      { id: 'copy-1', kind: 'segmentation', collectionId: 'copy-1', provenance, createdAt: 5 },
      'a'
    );

    expect(copy).toEqual({
      id: 'copy-1',
      kind: 'segmentation',
      collectionId: 'copy-1',
      provenance,
      createdAt: 5,
      dirty: false,
    });
    expect(copies.get('copy-1')).toBe(copy);
    expect(copies.forSource('seg-1')).toEqual([copy]);
    expect(copies.forCollection('copy-1')).toBe(copy);
    expect(changes).toEqual([['copy-1', 'created']]);
  });

  it('keeps records and provenance frozen', () => {
    const { copies } = tracker();
    const copy = copies.add({ id: 'c', kind: 'annotation', collectionId: 'c', provenance });
    expect(Object.isFrozen(copy)).toBe(true);
    expect(Object.isFrozen(copy.provenance)).toBe(true);
    expect(() => {
      (copy as { dirty: boolean }).dirty = true;
    }).toThrow();
  });

  it('refuses a second copy under the same id', () => {
    const { copies } = tracker();
    copies.add({ id: 'c', kind: 'annotation', collectionId: 'c', provenance });
    expect(() =>
      copies.add({ id: 'c', kind: 'annotation', collectionId: 'c', provenance })
    ).toThrow('already exists');
  });

  it('marks a copy dirty once and reports the change once', () => {
    const { copies, changes } = tracker();
    copies.add({ id: 'c', kind: 'segmentation', collectionId: 'c', provenance });

    expect(copies.markDirty('c')).toBe(true);
    expect(copies.markDirty('c')).toBe(false);
    expect(copies.markDirty('unknown')).toBe(false);
    expect(copies.get('c').dirty).toBe(true);
    expect(changes.filter(([, change]) => change === 'dirty')).toHaveLength(1);
  });

  it('compares descriptive fingerprints against the last clean one', () => {
    const { copies } = tracker();
    copies.add({ id: 'c', kind: 'segmentation', collectionId: 'c', provenance }, 'labels-v1');

    expect(copies.checkFingerprint('c', 'labels-v1')).toBe(false);
    expect(copies.get('c').dirty).toBe(false);
    expect(copies.checkFingerprint('c', 'labels-v2')).toBe(true);
    expect(copies.get('c').dirty).toBe(true);
  });

  it('ignores fingerprints for a copy registered without one', () => {
    const { copies } = tracker();
    copies.add({ id: 'c', kind: 'annotation', collectionId: 'c', provenance });
    expect(copies.checkFingerprint('c', 'anything')).toBe(false);
    expect(copies.get('c').dirty).toBe(false);
  });

  it('records the saved instance, cleans the copy and rebases the fingerprint', () => {
    const { copies, changes } = tracker();
    copies.add({ id: 'c', kind: 'segmentation', collectionId: 'c', provenance }, 'v1');
    copies.checkFingerprint('c', 'v2');

    const saved = copies.beginSave('c')({
      SOPInstanceUID: '9.9',
      SeriesInstanceUID: '9',
      savedAt: 42,
    });

    expect(saved.dirty).toBe(false);
    expect(saved.saved).toEqual({ SOPInstanceUID: '9.9', SeriesInstanceUID: '9', savedAt: 42 });
    expect(saved.provenance).toEqual(provenance);
    expect(copies.checkFingerprint('c', 'v2')).toBe(false);
    expect(copies.checkFingerprint('c', 'v3')).toBe(true);
    expect(changes.map(([, change]) => change)).toEqual(['created', 'dirty', 'saved', 'dirty']);
  });

  it('keeps edits made during a store, even for an already dirty copy', () => {
    const { copies } = tracker();
    copies.add({ id: 'c', kind: 'annotation', collectionId: 'c', provenance });
    copies.markDirty('c');
    const confirm = copies.beginSave('c');
    copies.markDirty('c');
    expect(confirm({ SOPInstanceUID: 'first' })).toMatchObject({
      dirty: true,
      saved: { SOPInstanceUID: 'first' },
    });
    expect(copies.beginSave('c')({ SOPInstanceUID: 'second' }).dirty).toBe(false);
  });

  it('ignores duplicate, out-of-order and previous session receipts', () => {
    const { copies } = tracker();
    const add = () => copies.add({ id: 'c', kind: 'segmentation', collectionId: 'c', provenance });
    add();
    const first = copies.beginSave('c');
    copies.markDirty('c');
    const second = copies.beginSave('c');
    second({ SOPInstanceUID: 'new' });
    expect(first({ SOPInstanceUID: 'old' })).toBeUndefined();
    expect(second({ SOPInstanceUID: 'duplicate' })).toBeUndefined();
    expect(copies.get('c').saved.SOPInstanceUID).toEqual('new');
    const previous = copies.beginSave('c');
    copies.clear();
    add();
    expect(previous({ SOPInstanceUID: 'old' })).toBeUndefined();
    expect(copies.get('c').saved).toBeUndefined();
  });

  it('knows every stored instance that a copy was made from or saved as, in its archive', () => {
    const { copies } = tracker();
    const instance = (SOPInstanceUID: string, dataSourceName = 'archive') => ({
      dataSourceName,
      StudyInstanceUID: '1',
      SeriesInstanceUID: '1.2',
      SOPInstanceUID,
    });
    const origin = { sourceId: 'seg-1', displaySetInstanceUID: 'seg-1', ...instance('original') };
    copies.add({ id: 'c', kind: 'segmentation', collectionId: 'c', provenance: origin });
    const late = copies.beginSave('c');
    copies.beginSave('c')(instance('second'));
    late(instance('first'));

    for (const sop of ['original', 'first', 'second']) {
      expect(copies.isCopyOf('c', instance(sop))).toBe(true);
      expect(copies.isCopyOf('c', instance(sop, 'archive-2'))).toBe(false);
      expect(copies.isCopyOf('c', { ...instance(sop), SeriesInstanceUID: '9' })).toBe(false);
    }
    expect(copies.isCopyOf('c', instance('other'))).toBe(false);
    // Data without a DICOM identity is no version of anything.
    expect(copies.isCopyOf('c', undefined)).toBe(false);
    copies.add({
      id: 'local',
      kind: 'segmentation',
      collectionId: 'l',
      provenance: { sourceId: 'x' },
    });
    expect(copies.isCopyOf('local', {})).toBe(false);
  });

  it('needs the SOPInstanceUID of the stored instance', () => {
    const { copies } = tracker();
    copies.add({ id: 'c', kind: 'segmentation', collectionId: 'c', provenance });
    expect(() => copies.beginSave('c')({ SOPInstanceUID: '' })).toThrow('SOPInstanceUID');
    expect(() => copies.beginSave('missing')).toThrow('Unknown');
  });

  it('forgets a removed copy and reports it', () => {
    const { copies, changes } = tracker();
    const copy = copies.add({ id: 'c', kind: 'annotation', collectionId: 'c', provenance });

    expect(copies.remove('c')).toBe(copy);
    expect(copies.remove('c')).toBeUndefined();
    expect(copies.get('c')).toBeUndefined();
    expect(changes).toEqual([
      ['c', 'created'],
      ['c', 'removed'],
    ]);
  });

  it('clears every copy without notifying', () => {
    const { copies, changes } = tracker();
    copies.add({ id: 'a', kind: 'annotation', collectionId: 'a', provenance });
    copies.add({ id: 'b', kind: 'segmentation', collectionId: 'b', provenance });
    changes.length = 0;

    const cleared: WorkingCopy[] = copies.clear();

    expect(cleared.map(copy => copy.id)).toEqual(['a', 'b']);
    expect(copies.list()).toEqual([]);
    expect(changes).toEqual([]);
  });

  it('lists copies by kind', () => {
    const { copies } = tracker();
    copies.add({ id: 'a', kind: 'annotation', collectionId: 'a', provenance });
    copies.add({ id: 'b', kind: 'segmentation', collectionId: 'b', provenance });
    expect(copies.list('annotation').map(copy => copy.id)).toEqual(['a']);
    expect(copies.list('segmentation').map(copy => copy.id)).toEqual(['b']);
  });
});
