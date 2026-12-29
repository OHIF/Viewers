import { display } from '@cornerstonejs/tools';
import { registerEligibility } from './scope';

jest.mock('@cornerstonejs/tools', () => ({ display: { addScopeKey: jest.fn() } }));

it('only extends the default annotation scope for shared collections on eligible series', () => {
  const shared = new Set(['report']);
  const grid = {
    isEligible: (from: string, to: string) => from === 'ct' && to === 'pet',
    isCollectionShared: (id: string) => shared.has(id),
  };
  registerEligibility(grid);
  const [, rule] = jest.mocked(display.addScopeKey).mock.calls[0];
  if (typeof rule === 'function' || !('matches' in rule)) {
    throw new Error('Expected a source comparator');
  }
  const source = {
    reference: { displaySetId: 'ct' },
    target: { displaySetId: 'pet' },
    sameSource: false,
  };
  const report = { ...source, collectionId: 'report' };
  const local = { ...source, collectionId: 'default' };
  expect(rule.matches(report, 'shared')).toBe(true);
  const spatial = { ...report, reference: { FrameOfReferenceUID: 'frame' }, sameSource: undefined };
  expect(rule.matches(spatial, 'shared')).toBe(true);
  expect(rule.matches({ ...report, target: { displaySetId: 'other' } }, 'shared')).toBe(false);
  expect(rule.matches(local, 'shared')).toBe(false);
  expect(rule.matches({ ...local, sameSource: true }, 'shared')).toBe(true);
  expect(rule.matches({ ...local, sameSource: undefined }, 'shared')).toBe(true);
  expect(rule.matches(local, true)).toBe(true);
  shared.clear();
  expect(rule.matches(report, 'shared')).toBe(false);
});
