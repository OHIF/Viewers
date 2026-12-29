import { utils } from '@ohif/core';
import { makeDisplaySetFromInstanceGroup } from './makeDisplaySetFromInstanceGroup';

jest.mock('./imageDisplaySet', () => ({
  getImageDisplaySetInfo: (record, _context, ruleOverride?: boolean) => ({
    isReconstructable: ruleOverride ?? record.instances.length > 1,
  }),
  applyImageAttributes: (record, _context, info) => {
    record.hasImagePart = true;
    record.isReconstructable = info.isReconstructable;
    record.thumbnailInstance = record.instances[0];
  },
}));

afterEach(() => jest.restoreAllMocks());

const context = {
  servicesManager: { services: { customizationService: { getCustomization: () => ({}) } } },
  extensionManager: {},
} as never;

const instance = { SOPInstanceUID: 'sop-1', SeriesInstanceUID: 'series-1', Modality: 'MG' };

const build = (matchedRule: Record<string, unknown>) =>
  makeDisplaySetFromInstanceGroup(
    { instances: [instance], matchedRule, splitKey: '["r","series-1"]' } as never,
    { splitNumber: 0 },
    context
  ) as unknown as Record<string, unknown>;

describe('makeDisplaySetFromInstanceGroup', () => {
  describe('splitRuleId and splitGroupId', () => {
    it('records the rule id, and the rule id as the group when the rule names no group', () => {
      const displaySet = build({ id: 'volume3d' });
      expect(displaySet.splitRuleId).toBe('volume3d');
      expect(displaySet.splitGroupId).toBe('volume3d');
    });

    it('records the group id of the rule, so several rules can share one group', () => {
      const tomo = build({ id: 'mgTomo', groupId: 'mammo' });
      const legacy = build({ id: 'mgLegacy', groupId: 'mammo' });
      expect([tomo.splitRuleId, legacy.splitRuleId]).toEqual(['mgTomo', 'mgLegacy']);
      expect([tomo.splitGroupId, legacy.splitGroupId]).toEqual(['mammo', 'mammo']);
    });

    it('does not let customAttributes overwrite splitRuleId, splitGroupId or splitKey', () => {
      const displaySet = build({
        id: 'mgTomo',
        groupId: 'mammo',
        customAttributes: () => ({
          splitRuleId: 'other',
          splitGroupId: 'other',
          splitKey: 'other',
          label: 'MG',
        }),
      });
      expect(displaySet.splitRuleId).toBe('mgTomo');
      expect(displaySet.splitGroupId).toBe('mammo');
      expect(displaySet.splitKey).toBe('["r","series-1"]');
      // The other attributes still apply.
      expect(displaySet.label).toBe('MG');
    });

    it('does not let a __proto__ custom attribute replace the prototype', () => {
      const displaySet = build({
        id: 'proto',
        // JSON.parse makes `__proto__` a real own key.
        customAttributes: () => JSON.parse('{"__proto__": {"x": 1}, "label": "MG"}'),
      });
      expect(Object.getPrototypeOf(displaySet)).toBe(Object.prototype);
      expect(displaySet.x).toBeUndefined();
      expect(displaySet.label).toBe('MG');
    });
  });

  // SP-PIPE-17: the image part runs for no handler, or the `image` handler.
  it.each([
    [undefined, true],
    ['image', true],
    ['segmentation', false],
  ])('with the handler %s, runs the image part: %s', (handler, hasImagePart) => {
    const displaySet = build({ id: 'r', handler });
    expect(displaySet.handler).toBe(handler);
    expect(!!displaySet.hasImagePart).toBe(hasImagePart);
  });

  // OHIF refines the CS3D isReconstructable for display; a rule attribute wins.
  it.each([
    ['the OHIF check', undefined, true],
    ['the rule attribute', () => ({ isReconstructable: false }), false],
  ])(
    'gives an image display set the isReconstructable of %s',
    (_label, customAttributes, expected) => {
      // Two slices with no geometry: CS3D says false, the OHIF check (mocked) says true.
      const displaySet = makeDisplaySetFromInstanceGroup(
        {
          instances: [instance, { ...instance, SOPInstanceUID: 'sop-2' }],
          matchedRule: { id: 'r', customAttributes },
          splitKey: 'k',
        } as never,
        { splitNumber: 0 },
        context
      ) as unknown as Record<string, unknown>;
      expect(displaySet.isReconstructable).toBe(expected);
    }
  );

  describe('extendInstances', () => {
    const slice = (sop: string, instanceNumber: number) => ({
      ...instance,
      SOPInstanceUID: sop,
      InstanceNumber: instanceNumber,
    });
    // The rule orders by InstanceNumber descending, so the order is visible.
    const descending = {
      id: 'volume3d',
      compareInstances: (a, b) => b.InstanceNumber - a.InstanceNumber,
    };

    it('sorts a grown display set with the reconstructability of the grown list', () => {
      const sort = jest.spyOn(utils, 'sortImageInstances');
      const displaySet = makeDisplaySetFromInstanceGroup(
        { instances: [slice('sop-1', 1)], matchedRule: descending, splitKey: 'k' } as never,
        { splitNumber: 0 },
        context
      ) as unknown as Record<string, unknown>;
      expect(sort.mock.calls.map(([, options]) => options?.isReconstructable)).toEqual([false]);

      (displaySet.extendInstances as (list: unknown[]) => unknown)([
        slice('sop-2', 2),
        slice('sop-3', 3),
      ]);
      // The sort saw a reconstructable display set, the same as a fresh load
      // of all three slices.
      expect(sort.mock.calls.map(([, options]) => options?.isReconstructable)).toEqual([
        false,
        true,
      ]);
    });

    it('preserves the list and runs each rule once per actual change', () => {
      const customAttributes = jest.fn(({ instance }) => ({
        uid: 'other',
        images: [],
        instance: null,
        displaySetInstanceUID: 'other',
        extendInstances: null,
        label: instance.SOPInstanceUID,
      }));
      const rule = { ...descending, customAttributes };
      const original = [slice('sop-1', 1)];
      const added = slice('sop-2', 2);
      const buildGroup = instances =>
        makeDisplaySetFromInstanceGroup(
          { instances, matchedRule: rule, splitKey: 'k' } as never,
          { splitNumber: 0 },
          context
        );
      const record = buildGroup(original);
      const { displaySetInstanceUID, instances } = record;
      expect(displaySetInstanceUID).not.toEqual('other');
      expect(record).not.toHaveProperty('uid');
      expect(record.extendInstances([added, added] as never, {}, undefined)).toBe(record);
      expect(record.extendInstances([added] as never, {}, undefined)).toBeUndefined();
      expect(customAttributes).toHaveBeenCalledTimes(2);
      expect(record.displaySetInstanceUID).toEqual(displaySetInstanceUID);
      expect(record.instances).toBe(instances);
      expect(record.images).toBe(instances);
      expect(record.instance).toBe(added);
      expect(record.label).toBe('sop-2');
      expect(original).toHaveLength(1);
      const fresh = buildGroup([added, ...original]);
      expect(record.instances).toEqual(fresh.instances);
      expect(record.label).toBe(fresh.label);
      expect(record.isReconstructable).toBe(fresh.isReconstructable);
    });

    it('applies the order-dependent attributes from the final order', () => {
      const displaySet = makeDisplaySetFromInstanceGroup(
        {
          instances: [slice('sop-1', 1), slice('sop-2', 2)],
          matchedRule: descending,
          splitKey: 'k',
        } as never,
        { splitNumber: 0 },
        context
      ) as unknown as Record<string, { SOPInstanceUID: string }>;
      expect(displaySet.instance.SOPInstanceUID).toBe('sop-2');
      expect(displaySet.thumbnailInstance.SOPInstanceUID).toBe('sop-2');

      (displaySet.extendInstances as unknown as (list: unknown[]) => unknown)([slice('sop-3', 3)]);
      expect(displaySet.instance.SOPInstanceUID).toBe('sop-3');
      expect(displaySet.thumbnailInstance.SOPInstanceUID).toBe('sop-3');
    });
  });
});
