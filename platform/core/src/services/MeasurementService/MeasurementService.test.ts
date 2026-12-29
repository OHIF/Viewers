/**
 * The service against an in-memory source that behaves like the Cornerstone
 * store: it keeps the records, checks locks, and reports each change
 * synchronously while it runs a command.
 */
import MeasurementService from './MeasurementService';
import type {
  MeasurementSourceChange,
  MeasurementSourceProvider,
  MeasurementViewportRow,
} from './types';

jest.mock('../../log', () => ({
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
}));

type Row = {
  annotationUID: string;
  toolName: string;
  label?: string;
  collectionId?: string;
  locked?: boolean;
  readOnly?: boolean;
  visible?: boolean;
  selected?: boolean;
  finding?: unknown;
  findingSites?: unknown[];
  referenceSeriesUID?: string;
};

function createStore() {
  const records = new Map<string, Row>();
  const listeners = new Set<(change: MeasurementSourceChange) => void>();
  const emit = (change: MeasurementSourceChange) => listeners.forEach(listener => listener(change));
  const viewportRows = new Map<string, MeasurementViewportRow[]>();
  const calls = {
    remove: [] as Array<[string[], unknown]>,
    update: [] as Array<[string, unknown]>,
    unload: [] as string[][],
  };

  const provider: MeasurementSourceProvider = {
    getAnnotations: () => [...records.values()],
    getAnnotation: uid => records.get(uid),
    describe: (record: Row) => ({
      uid: record.annotationUID,
      annotationType: record.toolName,
      collectionId: record.collectionId ?? 'default',
      label: record.label,
      finding: record.finding as never,
      findingSites: record.findingSites as never,
      isLocked: !!record.locked,
      isReadOnly: !!record.readOnly,
      isVisible: record.visible !== false,
      isSelected: !!record.selected,
    }),
    listForViewport: viewportId => viewportRows.get(viewportId) ?? [],
    remove(uids, metadata) {
      calls.remove.push([uids, metadata]);
      const removed = uids.filter(uid => {
        const record = records.get(uid);
        return record && !record.locked && !record.readOnly && records.delete(uid);
      });
      removed.forEach(uid => emit({ type: 'removed', uids: [uid] }));
      return removed;
    },
    update(uid, changes) {
      calls.update.push([uid, changes]);
      const record = records.get(uid);
      if (!record || record.locked || record.readOnly) {
        return false;
      }
      Object.assign(record, changes);
      emit({ type: 'updated', uids: [uid], edited: true });
      return true;
    },
    setLocked(uid, locked) {
      records.get(uid).locked = locked;
      emit({ type: 'updated', uids: [uid] });
      return true;
    },
    setVisible(uids, visible) {
      uids.forEach(uid => (records.get(uid).visible = visible));
      emit({ type: 'updated', uids });
      return true;
    },
    setSelected(uid, selected) {
      records.get(uid).selected = selected;
      emit({ type: 'updated', uids: [uid] });
    },
    unload(uids) {
      calls.unload.push(uids);
      uids.forEach(uid => records.delete(uid) && emit({ type: 'removed', uids: [uid] }));
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };

  const add = (row: Row, origin: 'drawing' | 'completed' | 'import' = 'import') => {
    records.set(row.annotationUID, row);
    emit({ type: 'added', uids: [row.annotationUID], origin });
  };

  return { provider, records, emit, add, calls, viewportRows, listeners };
}

function lengthMapping({ annotation }) {
  return {
    uid: annotation.annotationUID,
    toolName: annotation.toolName,
    label: 'from the mapping',
    referenceSeriesUID: annotation.referenceSeriesUID,
    displaySetInstanceUID: 'ds-1',
    displayText: { primary: ['10 mm'], secondary: [] },
    // A mapping never decides the state that the source keeps.
    isLocked: 'not this',
  };
}

describe('MeasurementService', () => {
  let service: MeasurementService;
  let store: ReturnType<typeof createStore>;
  let source;
  let events: Array<[string, any]>;

  beforeEach(() => {
    service = new MeasurementService();
    store = createStore();
    source = service.createSource('Cornerstone3DTools', '0.1');
    service.addMapping(source, 'Length', lengthMapping);
    service.connectSource(source, store.provider);
    events = [];
    for (const name of Object.values(MeasurementService.EVENTS)) {
      service.subscribe(name, payload => events.push([name, payload]));
    }
  });

  describe('measurement saves', () => {
    const filter = m => m.referenceSeriesUID === 'ct';
    const row = (uid: string, series = 'ct') => ({
      annotationUID: uid,
      toolName: 'Length',
      referenceSeriesUID: series,
    });

    beforeEach(() => store.add(row('a'), 'completed'));

    it('confirms the exact tracked measurements and ignores visibility or unrelated edits', () => {
      const save = service.beginSave(filter);
      store.add(row('other', 'mr'), 'completed');
      store.emit({ type: 'updated', uids: ['a'] });
      expect(save.measurements.map(m => m.uid)).toEqual(['a']);
      expect(save.confirm()).toBe(true);
      expect(save.confirm()).toBe(false);
      expect(service.getMeasurement('a').isDirty).toBe(false);
      expect(service.getMeasurement('other').isDirty).toBe(true);
    });

    it('keeps a change made during the store dirty, even if the label changes back', () => {
      const save = service.beginSave(filter);
      service.update('a', { label: 'later' });
      service.update('a', { label: '' });
      expect(save.confirm()).toBe(false);
      expect(service.getMeasurement('a').isDirty).toBe(true);
    });

    it('guards against replacement with the same UID, new drawings and mode exit', () => {
      const first = service.beginSave(filter);
      service.remove('a');
      store.add(row('a'), 'completed');
      expect(first.confirm()).toBe(false);
      const next = service.beginSave(filter);
      store.add(row('b'), 'completed');
      expect(next.confirm()).toBe(false);
      const stale = service.beginSave(filter);
      service.onModeExit();
      expect(stale.confirm()).toBe(false);
    });

    it('refuses an older receipt once a newer save has been confirmed', () => {
      const first = service.beginSave(filter);
      const second = service.beginSave(filter);
      expect(second.confirm()).toBe(true);
      expect(first.confirm()).toBe(false);
    });
  });

  describe('measurements that come back', () => {
    const all = () => true;
    const isDirty = () => service.getMeasurement('a').isDirty;
    const drawing = (): Row => ({ annotationUID: 'a', toolName: 'Length' });
    let drawn: Row;

    /** Deletes the drawing. An undo then puts the same record back in the store. */
    const deleteAndUndo = () => {
      service.remove('a');
      store.add(drawn);
    };

    beforeEach(() => {
      drawn = drawing();
      store.add(drawn, 'completed');
    });

    it('are unsaved work again after every undo, whatever changes in how they show', () => {
      deleteAndUndo();
      expect(isDirty()).toBe(true);
      service.toggleVisibilityMeasurement('a');
      service.setMeasurementSelected('a', true);
      deleteAndUndo();
      expect(isDirty()).toBe(true);
    });

    it('stay saved when a report stored them after an earlier undo', () => {
      deleteAndUndo();
      expect(service.beginSave(all).confirm()).toBe(true);
      deleteAndUndo();
      expect(isDirty()).toBe(false);
    });

    it('stay unsaved when the store of an earlier save completes', () => {
      const save = service.beginSave(all);
      deleteAndUndo();
      expect(save.confirm()).toBe(false);
      expect(isDirty()).toBe(true);
    });

    it('start clean as a new import with the same UID, and in a new session', () => {
      service.remove('a');
      store.add(drawing());
      expect(isDirty()).toBe(false);

      store.emit({ type: 'updated', uids: ['a'], edited: true });
      drawn = store.records.get('a');
      service.onModeExit();
      store.add(drawn);
      expect(isDirty()).toBe(false);
    });

    it('keep undo and save receipts local to the source, even with a shared annotation', () => {
      const other = createStore();
      const otherSource = service.createSource('Other', '1');
      service.addMapping(otherSource, 'Length', lengthMapping);
      service.remove('a');
      service.connectSource(otherSource, other.provider);
      other.add(drawn);
      store.add(drawn);
      expect(service.getMeasurements().map(m => [m.source.name, m.isDirty])).toEqual([
        ['Cornerstone3DTools', true],
        ['Other', false],
      ]);
      expect(service.beginSave(all).confirm()).toBe(true);
      expect(service.getMeasurements().map(m => m.isDirty)).toEqual([false, false]);
    });
  });

  describe('reads', () => {
    it('reads each measurement from the source, with no copy of its own', () => {
      store.records.set('a', { annotationUID: 'a', toolName: 'Length', label: 'Liver' });

      expect(service.getMeasurement('a')).toMatchObject({
        uid: 'a',
        label: 'Liver',
        collectionId: 'default',
        isLocked: false,
        isVisible: true,
        isDirty: false,
        displaySetInstanceUID: 'ds-1',
        source,
      });

      // A change in the source shows on the next read, with no event.
      store.records.get('a').label = 'Kidney';
      store.records.get('a').locked = true;
      expect(service.getMeasurement('a')).toMatchObject({ label: 'Kidney', isLocked: true });

      store.records.delete('a');
      expect(service.getMeasurement('a')).toBeUndefined();
      expect(service.getMeasurements()).toEqual([]);
    });

    it('lists every collection and hidden measurements, and applies the filter', () => {
      store.records.set('a', { annotationUID: 'a', toolName: 'Length', referenceSeriesUID: 's1' });
      store.records.set('b', {
        annotationUID: 'b',
        toolName: 'Length',
        collectionId: 'sr-1',
        visible: false,
        referenceSeriesUID: 's2',
      });

      expect(service.getMeasurements().map(m => [m.uid, m.collectionId, m.isVisible])).toEqual([
        ['a', 'default', true],
        ['b', 'sr-1', false],
      ]);
      expect(service.getMeasurements(m => m.referenceSeriesUID === 's2').map(m => m.uid)).toEqual([
        'b',
      ]);
    });

    it('shows a measurement that no mapping reads as unmapped, and leaves out a skipped one', () => {
      service.addMapping(source, 'Skipped', () => null);
      service.addMapping(source, 'Broken', () => {
        throw new Error('no display set');
      });
      store.records.set('u', { annotationUID: 'u', toolName: 'Height', label: 'H' });
      store.records.set('s', { annotationUID: 's', toolName: 'Skipped' });
      store.records.set('b', { annotationUID: 'b', toolName: 'Broken' });

      expect(service.getMeasurement('s')).toBeUndefined();
      expect(service.getMeasurement('u')).toMatchObject({
        uid: 'u',
        toolName: 'Height',
        label: 'H',
        isUnmapped: true,
      });
      expect(service.getMeasurement('b')).toMatchObject({ toolName: 'Broken', isUnmapped: true });
    });

    it('takes the state of the source over the fields of the mapping', () => {
      store.records.set('a', {
        annotationUID: 'a',
        toolName: 'Length',
        locked: true,
        finding: { CodeValue: 'T-1', text: 'Tumor' },
        findingSites: [{ CodeValue: 'S-1', text: 'Liver' }],
      });

      expect(service.getMeasurement('a')).toMatchObject({
        isLocked: true,
        label: 'from the mapping',
        finding: { CodeValue: 'T-1' },
        site: { CodeValue: 'S-1' },
      });
    });

    it('lists the measurements of a pane with how the pane shows them', () => {
      store.records.set('a', { annotationUID: 'a', toolName: 'Length' });
      store.records.set('b', { annotationUID: 'b', toolName: 'Length' });
      const shown = {
        eligible: true,
        eye: true,
        visible: true,
        wouldDraw: false,
        position: 'otherSlice',
      };
      store.viewportRows.set('left', [
        { uid: 'b', ...shown },
        { uid: 'gone', ...shown },
      ]);

      const rows = service.getViewportMeasurements('left');
      expect(rows.map(row => row.uid)).toEqual(['b']);
      expect(rows[0].viewport).toEqual(shown);
      expect(service.getViewportMeasurements('right')).toEqual([]);
    });

    it('lets a later mapping of a tool replace the earlier one', () => {
      const toMeasurement = ({ annotation }: { annotation: Row }) => ({
        uid: annotation.annotationUID,
        displaySetInstanceUID: 'ds-2',
      });
      service.addMapping(source, 'Length', toMeasurement);
      store.records.set('a', { annotationUID: 'a', toolName: 'Length' });

      expect(service.getMeasurement('a').displaySetInstanceUID).toBe('ds-2');
      // The SR extension reads which tools have a mapping.
      expect(service.getSourceMappings('Cornerstone3DTools', '0.1')).toEqual([
        { annotationType: 'Length', toMeasurementSchema: toMeasurement },
      ]);
      expect(service.createSource('Cornerstone3DTools', '0.1')).toBe(source);
    });

    it('tells a caller of the 3.14 addMapping what to remove, and keeps the mapping it has', () => {
      const addMapping = service.addMapping.bind(service) as (...args: unknown[]) => void;
      expect(() =>
        addMapping(source, 'Length', [{ points: 2 }], () => undefined, lengthMapping)
      ).toThrow(/Length: the third argument must be the function.*Remove the matching criteria/);
      expect(() => addMapping(source, '', lengthMapping)).toThrow('Tool name not provided.');
      expect(() => addMapping({ ...source }, 'Length', lengthMapping)).toThrow('Invalid source.');
      expect(service.getSourceMappings('Cornerstone3DTools', '0.1')).toHaveLength(1);
    });
  });

  describe('events', () => {
    it('tells a started drawing, a finished one and an import apart', () => {
      store.add({ annotationUID: 'drawn', toolName: 'Length' }, 'drawing');
      store.emit({ type: 'added', uids: ['drawn'], origin: 'completed' });
      store.add({ annotationUID: 'imported', toolName: 'Length' }, 'import');

      expect(events.map(([name, payload]) => [name, payload.measurement.uid])).toEqual([
        [MeasurementService.EVENTS.MEASUREMENT_UPDATED, 'drawn'],
        [MeasurementService.EVENTS.MEASUREMENT_ADDED, 'drawn'],
        [MeasurementService.EVENTS.RAW_MEASUREMENT_ADDED, 'imported'],
      ]);
      // A finished drawing is unsaved work; an import is not until edited.
      expect(service.getMeasurement('drawn').isDirty).toBe(true);
      expect(service.getMeasurement('imported').isDirty).toBe(false);

      store.emit({ type: 'updated', uids: ['imported'] });
      expect(service.getMeasurement('imported').isDirty).toBe(false);
      store.emit({ type: 'updated', uids: ['imported'], edited: true });
      expect(service.getMeasurement('imported').isDirty).toBe(true);
    });

    it('publishes a removal with the uid', () => {
      store.add({ annotationUID: 'a', toolName: 'Length' });
      store.records.delete('a');
      store.emit({ type: 'removed', uids: ['a'] });

      expect(events.at(-1)).toEqual([
        MeasurementService.EVENTS.MEASUREMENT_REMOVED,
        { source, measurement: 'a', uid: 'a' },
      ]);
    });

    it('stops reading a source that is connected again', () => {
      const replacement = createStore();
      service.connectSource(source, replacement.provider);

      expect(store.listeners.size).toBe(0);
      replacement.add({ annotationUID: 'n', toolName: 'Length' });
      expect(service.getMeasurements().map(m => m.uid)).toEqual(['n']);
    });
  });

  describe('commands', () => {
    beforeEach(() => {
      store.records.set('a', { annotationUID: 'a', toolName: 'Length', label: 'One' });
      store.records.set('b', { annotationUID: 'b', toolName: 'Length', label: 'Two' });
      store.records.set('locked', { annotationUID: 'locked', toolName: 'Length', locked: true });
    });

    it('clears as one user edit and publishes what went, with the metadata', () => {
      const trackingContext = { StudyInstanceUID: 'st', SeriesInstanceUIDs: ['s'] };
      const removed = service.clearMeasurements(undefined, { trackingContext });

      expect(removed).toEqual(['a', 'b']);
      expect(store.calls.remove).toEqual([[['a', 'b', 'locked'], { trackingContext }]]);
      // One event: no removal is published on its own during the clear.
      expect(events).toHaveLength(1);
      const [name, payload] = events[0];
      expect(name).toBe(MeasurementService.EVENTS.MEASUREMENTS_CLEARED);
      expect(payload.measurements.map(m => m.uid)).toEqual(['a', 'b']);
      expect(payload.trackingContext).toBe(trackingContext);
      // The locked measurement stays.
      expect(service.getMeasurements().map(m => m.uid)).toEqual(['locked']);
    });

    it('publishes nothing for a clear that removed nothing', () => {
      expect(service.clearMeasurements(m => m.uid === 'locked')).toEqual([]);
      expect(events).toEqual([]);
    });

    it('deletes one measurement as a user deletion, and refuses a locked one', () => {
      expect(service.remove('a')).toBe(true);
      expect(events).toEqual([
        [MeasurementService.EVENTS.MEASUREMENT_REMOVED, { source, measurement: 'a', uid: 'a' }],
      ]);

      events.length = 0;
      expect(service.remove('locked')).toBe(false);
      expect(events).toEqual([]);
    });

    it('deletes several measurements in one step', () => {
      expect(service.removeMany(['a', 'b', 'missing'])).toEqual(['a', 'b']);
      expect(store.calls.remove).toEqual([[['a', 'b'], undefined]]);
      expect(events.map(([name]) => name)).toEqual([
        MeasurementService.EVENTS.MEASUREMENTS_CLEARED,
      ]);
    });

    it('updates only the label and the finding, and only what changed', () => {
      const measurement = service.getMeasurement('a');
      expect(service.update('a', { ...measurement, label: 'Liver' })).toBe(true);
      expect(store.calls.update).toEqual([['a', { label: 'Liver' }]]);
      expect(service.getMeasurement('a').label).toBe('Liver');
      expect(service.getMeasurement('a').isDirty).toBe(true);

      expect(service.update('a', { label: 'Liver' })).toBe(false);
      expect(service.update('locked', { label: 'x' })).toBe(false);
      expect(service.update('missing', { label: 'x' })).toBe(false);
    });

    it('flips the lock and the eye in the source', () => {
      expect(service.toggleLockMeasurement('a')).toBe(true);
      expect(store.records.get('a').locked).toBe(true);

      expect(service.toggleVisibilityMeasurement('b')).toBe(true);
      expect(service.getMeasurement('b').isVisible).toBe(false);
      // Already hidden: nothing to do.
      expect(service.toggleVisibilityMeasurement('b', false)).toBe(false);

      expect(service.toggleVisibilityMeasurementMany(['a', 'b'], true)).toBe(true);
      expect(service.getMeasurements().every(m => m.isVisible)).toBe(true);
    });

    it('selects through the source', () => {
      service.setMeasurementSelected('a', true);
      expect(service.getMeasurement('a').isSelected).toBe(true);
    });

    it('asks to jump with the current measurement', () => {
      service.jumpToMeasurement('left', 'b');
      expect(events).toEqual([
        [
          MeasurementService.EVENTS.JUMP_TO_MEASUREMENT,
          { viewportId: 'left', measurement: expect.objectContaining({ uid: 'b', label: 'Two' }) },
        ],
      ]);
    });

    it('unloads every measurement on mode exit, protected ones too, in one event', () => {
      store.emit({ type: 'updated', uids: ['a'], edited: true });
      events.length = 0;

      service.onModeExit();

      expect(store.calls.unload).toEqual([['a', 'b', 'locked']]);
      expect(events.map(([name]) => name)).toEqual([
        MeasurementService.EVENTS.MEASUREMENTS_CLEARED,
      ]);
      expect(events[0][1].measurements.map(m => m.uid)).toEqual(['a', 'b', 'locked']);

      store.records.set('a', { annotationUID: 'a', toolName: 'Length' });
      expect(service.getMeasurement('a').isDirty).toBe(false);
    });
  });
});
