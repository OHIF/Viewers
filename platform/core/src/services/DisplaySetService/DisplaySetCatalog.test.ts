import { DisplaySetCatalog, getIdentityKey } from './DisplaySetCatalog';

const row = (displaySetInstanceUID: string) => ({ displaySetInstanceUID }) as never;
const identity = (splitKey: string, extra: Record<string, unknown> = {}) => ({
  dataSourceName: 'dicomweb',
  StudyInstanceUID: 'study',
  SeriesInstanceUID: 'series',
  splitKey,
  ...extra,
});

describe('DisplaySetCatalog', () => {
  it('keys an identity by its data source, series, split key and SOP instance', () => {
    expect(getIdentityKey(identity('k'))).not.toBe(
      getIdentityKey(identity('k', { dataSourceName: 'other' }))
    );
    expect(getIdentityKey(identity('k'))).not.toBe(
      getIdentityKey(identity('k', { SOPInstanceUID: 'sop' }))
    );
    expect(getIdentityKey(identity('k', { dataSourceName: undefined }))).toBe(
      getIdentityKey(identity('k', { dataSourceName: '' }))
    );
  });

  it('finds a row by its identity, and leaves an identity with the row that took it first', () => {
    const catalog = new DisplaySetCatalog();
    const first = row('a');
    const second = row('b');
    catalog.put(first, { identity: identity('k') });
    catalog.put(second, { identity: identity('k') });

    expect(catalog.getByIdentityKey(getIdentityKey(identity('k')))).toBe(first);
    expect(catalog.infoOf('b').identity).toBeUndefined();

    catalog.remove('a');
    expect(catalog.getByIdentityKey(getIdentityKey(identity('k')))).toBeUndefined();
    catalog.put(second, { identity: identity('k') });
    expect(catalog.getByIdentityKey(getIdentityKey(identity('k')))).toBe(second);
  });

  it('puts a new object of an id in the place of the old one, with its identity and data source', () => {
    const catalog = new DisplaySetCatalog();
    const before = row('a');
    const after = row('a');
    catalog.put(row('first'));
    catalog.put(before, { identity: identity('k'), dataSourceName: 'dicomweb' });
    catalog.put(row('last'));
    catalog.infoOf('a').registered = true;

    expect(catalog.put(after)).toBe(before);
    expect(catalog.all().map(displaySet => displaySet)).toEqual([row('first'), after, row('last')]);
    expect(catalog.get('a')).toBe(after);
    expect(catalog.infoOf('a')).toMatchObject({ registered: false, dataSourceName: 'dicomweb' });
    expect(catalog.getByIdentityKey(getIdentityKey(identity('k')))).toBe(after);
    expect(catalog.put(after)).toBeUndefined();
  });

  it('finds the rows of an identity of any data source', () => {
    const catalog = new DisplaySetCatalog();
    catalog.put(row('a'), { identity: identity('k') });
    catalog.put(row('b'), { identity: identity('k', { dataSourceName: 'other' }) });
    catalog.put(row('c'), { identity: identity('k', { SOPInstanceUID: 'sop' }) });

    expect(catalog.findByIdentity(identity('k')).map(found => found)).toHaveLength(2);
    expect(catalog.findByIdentity(identity('k', { SOPInstanceUID: 'sop' }))).toEqual([row('c')]);
  });

  it('clears every row and gives back what it kept of each', () => {
    const catalog = new DisplaySetCatalog();
    catalog.put(row('a'), { identity: identity('k') });
    const removed = catalog.clear();
    expect(removed.map(({ displaySet, info }) => [displaySet, info.registered])).toEqual([
      [row('a'), false],
    ]);
    expect(catalog.size).toBe(0);
    expect(catalog.getByIdentityKey(getIdentityKey(identity('k')))).toBeUndefined();
  });
});
