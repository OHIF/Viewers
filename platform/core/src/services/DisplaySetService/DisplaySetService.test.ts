import { cache, type Types as CoreTypes } from '@cornerstonejs/core';
import {
  defaultMetadataContext,
  displaySetRegistry,
  displaySetRules,
  isImageInstance,
  utilities as csMetadataUtilities,
} from '@cornerstonejs/metadata';
import type { RawSplitRule } from '@cornerstonejs/metadata';
import DisplaySetService from './DisplaySetService';
import CustomizationService from '../CustomizationService';
import EVENTS from './EVENTS';

const MR_IMAGE_STORAGE = '1.2.840.10008.5.1.4.1.1.4';
const CR_IMAGE_STORAGE = '1.2.840.10008.5.1.4.1.1.1';
const BASIC_TEXT_SR = '1.2.840.10008.5.1.4.1.1.88.11';
const SEG_STORAGE = '1.2.840.10008.5.1.4.1.1.66.4';

const IMAGE_HANDLER_ID = 'test-extension.sopClassHandlerModule.image';
const SR_HANDLER_ID = 'test-extension.sopClassHandlerModule.sr';
const UNSUPPORTED_HANDLER_ID =
  '@ohif/extension-default.sopClassHandlerModule.not-supported-display-sets-handler';

let instanceCounter = 0;
const makeInstance = (overrides: Record<string, unknown> = {}) => {
  const number = ++instanceCounter;
  const SOPInstanceUID = (overrides.SOPInstanceUID as string) ?? `sop-${number}`;
  return {
    SOPInstanceUID,
    imageId: `wadors:${SOPInstanceUID}`,
    SOPClassUID: MR_IMAGE_STORAGE,
    SeriesInstanceUID: 'series-1',
    StudyInstanceUID: 'study-1',
    Modality: 'MR',
    Rows: 128,
    Columns: 128,
    InstanceNumber: number,
    ...overrides,
  };
};

/** Mixed-b-value DWI fixture: half the instances carry DiffusionBValue. */
const makeMixedBValueSeries = () => [
  makeInstance({ DiffusionBValue: 800 }),
  makeInstance({ DiffusionBValue: 800 }),
  makeInstance({ DiffusionBValue: 800 }),
  makeInstance(),
  makeInstance(),
  makeInstance(),
];

const testRegistry: Record<string, RawSplitRule> = {
  // One display set PER IMAGE for single-image modalities (CR here).
  singleImageModality: {
    matches: instance => instance.Modality === 'CR' && !!instance.Rows,
    groupBy: ['SeriesInstanceUID', 'SOPInstanceUID'],
  },
  mixedDimensionalityBValue: displaySetRules.mixedDimensionalityBValue,
  volume3d: displaySetRules.volume3d,
  defaultImageRule: displaySetRules.defaultImageRule,
};
const testRuleOrder = Object.keys(testRegistry);
const testSplitRules = { displaySetRules: testRegistry, displaySetRuleOrder: testRuleOrder };

/** The test rules, with the rules of `first` first in the order. */
const withFirstRules = (first: Record<string, RawSplitRule>) => ({
  displaySetRules: { ...testRegistry, ...first },
  displaySetRuleOrder: [...Object.keys(first), ...testRuleOrder],
});

const byInstanceNumber = (a, b) => a.InstanceNumber - b.InstanceNumber;

/**
 * A display set factory as the OHIF one: an image list (`images`) that grows
 * through `extendInstances`, kept in InstanceNumber order.
 */
const makeCreateDisplaySetFromGroup = (prefix = 'split-ds') => {
  let counter = 0;
  return jest.fn((group, { splitNumber }) => {
    const images = [...group.instances].sort(byInstanceNumber);
    const displaySet: any = {
      displaySetInstanceUID: `${prefix}-${++counter}`,
      SeriesInstanceUID: group.instances[0].SeriesInstanceUID,
      StudyInstanceUID: group.instances[0].StudyInstanceUID,
      SOPClassHandlerId: IMAGE_HANDLER_ID,
      instances: images,
      images,
      splitKey: group.splitKey,
      splitRuleId: group.matchedRule.id,
      splitNumber,
      handler: group.matchedRule.handler,
      volumeLoaderSchema: 'cornerstoneStreamingImageVolume',
    };
    displaySet.extendInstances = jest.fn(newInstances => {
      images.push(...newInstances);
      images.sort(byInstanceNumber);
      return displaySet;
    });
    return displaySet;
  });
};

/** The frame image ids that the test data source gives an image. */
const frameImageIdsOf = instance =>
  Number(instance.NumberOfFrames) > 1
    ? Array.from(
        { length: Number(instance.NumberOfFrames) },
        (_, index) => `wadors:${instance.SOPInstanceUID}/frames/${index + 1}`
      )
    : [`wadors:${instance.SOPInstanceUID}/frames/1`];

const deferred = <T = unknown>() => {
  let resolve: (value: T) => void;
  let reject: (reason: unknown) => void;
  const promise = new Promise<T>((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise, resolve, reject };
};

/** Settles the pending promise callbacks. */
const flush = () => new Promise(resolve => setTimeout(resolve, 0));

describe('DisplaySetService', () => {
  let service: DisplaySetService;
  let imageHandler;
  let srHandler;
  let unsupportedHandler;
  let customization;
  let uiNotificationService;
  let dataSource;
  let extensionManager;
  let activeSourceName: string;
  const authorizationHeader = { Authorization: 'Bearer test' };

  const setCustomization = value => {
    customization = value;
  };

  beforeEach(() => {
    instanceCounter = 0;
    customization = undefined;
    activeSourceName = 'dicomweb';

    imageHandler = {
      sopClassUids: [MR_IMAGE_STORAGE, CR_IMAGE_STORAGE],
      handlerNames: ['image'],
      extendDisplaySet: jest.fn(),
    };
    srHandler = {
      sopClassUids: [BASIC_TEXT_SR],
      handlerNames: ['structuredReport'],
      extendDisplaySet: jest.fn(),
    };
    unsupportedHandler = {
      sopClassUids: [],
      handlerNames: ['unsupported'],
      extendDisplaySet: jest.fn(),
    };

    const handlers = {
      [IMAGE_HANDLER_ID]: imageHandler,
      [SR_HANDLER_ID]: srHandler,
      [UNSUPPORTED_HANDLER_ID]: unsupportedHandler,
    };
    dataSource = {
      getImageIdsForDisplaySet: jest.fn(displaySet => displaySet.images.flatMap(frameImageIdsOf)),
    };
    extensionManager = {
      getModuleEntry: id => handlers[id],
      getDataSources: jest.fn(name => (['dicomweb', 'other'].includes(name) ? [dataSource] : [])),
      getActiveDataSource: jest.fn(() => [dataSource]),
      getActiveDataSourceDefinition: jest.fn(() => ({ sourceName: activeSourceName })),
    };
    uiNotificationService = { show: jest.fn() };
    const servicesManager = {
      services: {
        uiNotificationService,
        userAuthenticationService: { getAuthorizationHeader: () => authorizationHeader },
        customizationService: {
          getCustomization: jest.fn(id =>
            id === 'useMetadataDisplaySet' ? customization : undefined
          ),
        },
      },
    };

    service = new DisplaySetService({ servicesManager } as any);
    service.init(extensionManager, [SR_HANDLER_ID, IMAGE_HANDLER_ID]);
  });

  afterEach(() => {
    service.onModeExit();
  });

  describe('the split rules are the only path', () => {
    it('makes the display sets with the @cornerstonejs/metadata defaults when nothing is configured', () => {
      const added = service.makeDisplaySets(makeMixedBValueSeries());
      expect(added).toHaveLength(2);
      expect(added.every(ds => ds.splitRuleId === 'mixedDimensionalityBValue')).toBe(true);
      expect(added.map(ds => ds.instances.length)).toEqual([3, 3]);
      expect(imageHandler.extendDisplaySet).toHaveBeenCalledTimes(2);
    });

    it('ignores enabled: false', () => {
      const createDisplaySetFromGroup = makeCreateDisplaySetFromGroup();
      setCustomization({ enabled: false, ...testSplitRules, createDisplaySetFromGroup });
      expect(service.makeDisplaySets(makeMixedBValueSeries())).toHaveLength(2);
      expect(createDisplaySetFromGroup).toHaveBeenCalledTimes(2);
      expect(imageHandler.extendDisplaySet).toHaveBeenCalledTimes(2);
    });

    it('stores display sets retrievable through the standard getters', () => {
      setCustomization({
        ...testSplitRules,
        createDisplaySetFromGroup: makeCreateDisplaySetFromGroup(),
      });
      const instances = [1, 2, 3].map(() => makeInstance());
      const [displaySet] = service.makeDisplaySets(instances);
      expect(service.getDisplaySetByUID(displaySet.displaySetInstanceUID)).toBe(displaySet);
      expect(service.getDisplaySetsForSeries('series-1')).toEqual([displaySet]);
      expect(service.getDisplaySetForSOPInstanceUID(instances[1].SOPInstanceUID, 'series-1')).toBe(
        displaySet
      );
      const snapshot = service.getDisplaySetsBy(ds => ds.SeriesInstanceUID === 'series-1');
      expect(snapshot).toEqual([displaySet]);
      // The snapshot is a copy: changing it does not change the service.
      snapshot.length = 0;
      expect(service.getDisplaySetByUID(displaySet.displaySetInstanceUID)).toBe(displaySet);
    });

    it('clears the catalog on onModeExit', () => {
      const [displaySet] = service.makeDisplaySets(makeMixedBValueSeries());
      service.onModeExit();
      expect(service.getDisplaySetByUID(displaySet.displaySetInstanceUID)).toBeUndefined();
      expect(service.getActiveDisplaySets()).toEqual([]);
    });

    it('gives no display set to an instance that no rule claims, and warns once for its series', () => {
      const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
      setCustomization({
        ...testSplitRules,
        createDisplaySetFromGroup: makeCreateDisplaySetFromGroup(),
      });
      const sr = makeInstance({ SOPClassUID: BASIC_TEXT_SR, Modality: 'SR', Rows: undefined });
      const added = service.makeDisplaySets([...makeMixedBValueSeries(), sr]);
      service.makeDisplaySets([sr]);

      expect(added).toHaveLength(2);
      expect(service.getDisplaySetForSOPInstanceUID(sr.SOPInstanceUID, 'series-1')).toBeUndefined();
      expect(srHandler.extendDisplaySet).not.toHaveBeenCalled();
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0][0]).toContain('match no split rule');
      warn.mockRestore();
    });
  });

  describe('metadata split rules', () => {
    let createDisplaySetFromGroup;

    beforeEach(() => {
      createDisplaySetFromGroup = makeCreateDisplaySetFromGroup();
      setCustomization({
        ...testSplitRules,
        createDisplaySetFromGroup,
      });
    });

    it('splits a mixed-b-value MR series into two display sets', () => {
      const added = service.makeDisplaySets(makeMixedBValueSeries());
      expect(added).toHaveLength(2);
      expect(added.every(ds => ds.splitRuleId === 'mixedDimensionalityBValue')).toBe(true);
      expect(new Set(added.map(ds => ds.splitKey)).size).toBe(2);
      expect(added[0].instances).toHaveLength(3);
      expect(added[1].instances).toHaveLength(3);
      expect(imageHandler.extendDisplaySet).toHaveBeenCalledTimes(2);
    });

    it('fires DISPLAY_SETS_ADDED once with both split display sets', () => {
      const addedEvents = [];
      service.subscribe(EVENTS.DISPLAY_SETS_ADDED, event => addedEvents.push(event));
      service.makeDisplaySets(makeMixedBValueSeries());
      expect(addedEvents).toHaveLength(1);
      expect(addedEvents[0].displaySetsAdded).toHaveLength(2);
    });

    it('creates one display set per image for single-image modalities', () => {
      const instances = [1, 2, 3, 4].map(() =>
        makeInstance({ Modality: 'CR', SOPClassUID: CR_IMAGE_STORAGE })
      );
      const added = service.makeDisplaySets(instances);
      expect(added).toHaveLength(4);
      expect(added.every(ds => ds.splitRuleId === 'singleImageModality')).toBe(true);
    });

    it('splits each series independently when a call mixes series', () => {
      // Series-level facts (and the identity) are per series, so a mixed call
      // must be partitioned rather than have series 1's facts applied to
      // series 2. Here only series-1 has mixed b-values.
      const mixed = makeMixedBValueSeries();
      const uniform = [1, 2, 3].map(() =>
        makeInstance({ SeriesInstanceUID: 'series-2', DiffusionBValue: 800 })
      );
      const added = service.makeDisplaySets([...mixed, ...uniform]);

      const bySeries = uid => added.filter(ds => ds.SeriesInstanceUID === uid);
      expect(bySeries('series-1')).toHaveLength(2);
      expect(bySeries('series-1').every(ds => ds.splitRuleId === 'mixedDimensionalityBValue')).toBe(
        true
      );
      // series-2 is uniform, so it must NOT inherit the mixed-b-value split.
      expect(bySeries('series-2')).toHaveLength(1);
      expect(bySeries('series-2')[0].splitRuleId).toBe('volume3d');
      expect(bySeries('series-2')[0].instances).toHaveLength(3);
    });

    it('is idempotent for repeated calls with the same instances', () => {
      const instances = makeMixedBValueSeries();
      const added = service.makeDisplaySets(instances);
      expect(added).toHaveLength(2);
      const again = service.makeDisplaySets(instances);
      expect(again).toBeUndefined();
      expect(service.getActiveDisplaySets()).toHaveLength(2);
      expect(createDisplaySetFromGroup).toHaveBeenCalledTimes(2);
    });

    it('merges new instances into existing split display sets and invalidates', () => {
      const instances = makeMixedBValueSeries();
      const added = service.makeDisplaySets(instances);
      const invalidated = [];
      service.subscribe(EVENTS.DISPLAY_SET_UPDATED, event => invalidated.push(event));

      const extra = makeInstance({ DiffusionBValue: 800 });
      service.makeDisplaySets([...instances, extra]);

      expect(service.getActiveDisplaySets()).toHaveLength(2);
      const withBValue = added.find(ds =>
        ds.instances.some(instance => instance.DiffusionBValue !== undefined)
      );
      expect(withBValue.extendInstances).toHaveBeenCalledTimes(1);
      expect(withBValue.instances).toHaveLength(4);
      expect(invalidated).toHaveLength(1);
      expect(invalidated[0].displaySetInstanceUID).toBe(withBValue.displaySetInstanceUID);
    });

    it('keeps an existing display set when a later batch would regroup the series', () => {
      // Batch 1: uniform b-values - the volume3d rule groups the series.
      const withBValue = [
        makeInstance({ DiffusionBValue: 800 }),
        makeInstance({ DiffusionBValue: 800 }),
        makeInstance({ DiffusionBValue: 800 }),
      ];
      const [volume] = service.makeDisplaySets(withBValue);
      expect(volume.splitRuleId).toBe('volume3d');

      const removed = [];
      service.subscribe(EVENTS.DISPLAY_SETS_REMOVED, event => removed.push(event));

      // Batch 2: the full series now mixes defined/undefined b-values. A split
      // from the start would give two mixed-b-value display sets, but the
      // existing display set must not change: only the new instances are
      // placed, in a display set of their own.
      const withoutBValue = [makeInstance(), makeInstance(), makeInstance()];
      const secondAdded = service.makeDisplaySets([...withBValue, ...withoutBValue]);

      expect(removed).toHaveLength(0);
      expect(volume.instances).toEqual(withBValue);
      expect(volume.extendInstances).not.toHaveBeenCalled();
      expect(secondAdded).toHaveLength(1);
      expect(secondAdded[0].splitRuleId).toBe('mixedDimensionalityBValue');
      expect(secondAdded[0].instances).toEqual(withoutBValue);
      expect(service.getActiveDisplaySets()).toHaveLength(2);
    });

    it('adds a new instance to the display set that holds the rest of its group', () => {
      const withBValue = [
        makeInstance({ DiffusionBValue: 800 }),
        makeInstance({ DiffusionBValue: 800 }),
      ];
      const [volume] = service.makeDisplaySets(withBValue);
      const withoutBValue = [makeInstance(), makeInstance()];
      service.makeDisplaySets([...withBValue, ...withoutBValue]);

      // A new b-value instance groups with the first batch under the
      // mixed-b-value rule; those instances live in the volume3d display set.
      const extra = makeInstance({ DiffusionBValue: 800 });
      service.makeDisplaySets([...withBValue, ...withoutBValue, extra]);

      expect(volume.instances).toEqual([...withBValue, extra]);
      expect(service.getActiveDisplaySets()).toHaveLength(2);
    });

    it('keeps existing display sets when the rules change during a session', () => {
      const first = [1, 2, 3].map(() => makeInstance());
      const [volume] = service.makeDisplaySets(first);
      expect(volume.splitRuleId).toBe('volume3d');

      // A new rule that would claim every instance.
      setCustomization({
        ...withFirstRules({ everything: { groupBy: ['SOPInstanceUID'] } }),
        createDisplaySetFromGroup,
      });
      const extra = makeInstance();
      const added = service.makeDisplaySets([...first, extra]);

      expect(volume.instances).toEqual(first);
      expect(added.map(ds => [ds.splitRuleId, ds.instances])).toEqual([['everything', [extra]]]);
    });

    it('passes the series facts of the re-split to the display set it extends', () => {
      const seriesCount = series => series.displaySetContext.instances.length;
      setCustomization({
        displaySetRules: { counted: {} },
        displaySetRuleOrder: ['counted'],
        createDisplaySetFromGroup,
      });
      const first = [makeInstance(), makeInstance()];
      const [displaySet] = service.makeDisplaySets(first);
      expect(seriesCount(createDisplaySetFromGroup.mock.calls[0][0].series)).toBe(2);

      service.makeDisplaySets([...first, makeInstance()]);
      expect(seriesCount((displaySet.extendInstances as jest.Mock).mock.calls[0][1].series)).toBe(
        3
      );
    });

    /**
     * The SCOUT example, as the JSONC customization writes it: raw selector data
     * that the @cornerstonejs/metadata compiler turns into a rule. A series
     * value tests if the series mixes localizer and non-localizer images, and
     * an instance value tests if the instance is a localizer.
     */
    const scoutRule: RawSplitRule = {
      context: {
        isLocalizer: "includes(ImageType, 'LOCALIZER')",
        hasScout:
          'series.instances.count(isLocalizer) > 0 && ' +
          'series.instances.count(isLocalizer) < series.instances.count()',
      },
      matches: { hasScout: true, isLocalizer: true },
      groupBy: ['SeriesInstanceUID'],
      attributes: {
        label: { template: 'SCOUT' },
        isLocalizer: true,
        SeriesDescription: { template: 'SCOUT {SeriesDescription}' },
      },
    };
    const ct = (InstanceNumber: number, imageType: string[]) =>
      makeInstance({
        Modality: 'CT',
        SOPClassUID: '1.2.840.10008.5.1.4.1.1.2',
        InstanceNumber,
        ImageType: imageType,
        SeriesDescription: 'CHEST',
      });
    const AXIAL = ['ORIGINAL', 'PRIMARY', 'AXIAL'];
    const LOCALIZER = ['ORIGINAL', 'PRIMARY', 'LOCALIZER'];

    it('splits a localizer off a CT series with a raw selector rule (SCOUT example)', () => {
      setCustomization({
        ...withFirstRules({ ctScout: scoutRule }),
        createDisplaySetFromGroup,
      });

      const ctInstances = [
        ct(1, LOCALIZER),
        ...Array.from({ length: 11 }, (_, i) => ct(i + 2, AXIAL)),
      ];
      const added = service.makeDisplaySets(ctInstances);

      expect(added).toHaveLength(2);
      const scout = added.find(ds => ds.splitRuleId === 'ctScout');
      const rest = added.find(ds => ds.splitRuleId === 'volume3d');
      expect(scout.instances.map(instance => instance.InstanceNumber)).toEqual([1]);
      expect(rest.instances).toHaveLength(11);

      // The compiled customAttributes produce the SCOUT labels.
      const compiledRule = createDisplaySetFromGroup.mock.calls.find(
        ([group]) => group.matchedRule.id === 'ctScout'
      )[0].matchedRule;
      const attributes = compiledRule.customAttributes(
        { instance: scout.instances[0] },
        { instances: scout.instances, splitNumber: 0 }
      );
      expect(attributes.label).toBe('SCOUT');
      expect(attributes.isLocalizer).toBe(true);
      expect(attributes.SeriesDescription).toBe('SCOUT CHEST');
    });

    it('leaves a series of localizers only, and a series with none, whole', () => {
      setCustomization({
        ...withFirstRules({ ctScout: scoutRule }),
        createDisplaySetFromGroup,
      });

      const localizersOnly = [1, 2, 3].map(n => ({
        ...ct(n, LOCALIZER),
        SeriesInstanceUID: 'loc',
      }));
      const noLocalizer = [1, 2, 3].map(n => ({ ...ct(n, AXIAL), SeriesInstanceUID: 'axial' }));
      const added = service.makeDisplaySets([...localizersOnly, ...noLocalizer]);

      expect(added.map(ds => [ds.SeriesInstanceUID, ds.splitRuleId, ds.instances.length])).toEqual([
        ['loc', 'volume3d', 3],
        ['axial', 'volume3d', 3],
      ]);
    });

    describe('rule registry and order', () => {
      it('evaluates the rules in the order of displaySetRuleOrder', () => {
        setCustomization({
          ...withFirstRules({
            firstOnly: {
              matches: instance => instance.InstanceNumber === 1,
              groupBy: ['SOPInstanceUID'],
            },
          }),
          createDisplaySetFromGroup,
        });
        const added = service.makeDisplaySets([1, 2, 3].map(() => makeInstance()));
        expect(added.map(ds => [ds.splitRuleId, ds.instances.length])).toEqual([
          ['firstOnly', 1],
          ['volume3d', 2],
        ]);
      });

      it('does not use a registry rule that the order omits', () => {
        setCustomization({
          ...testSplitRules,
          displaySetRuleOrder: testRuleOrder.filter(id => id !== 'volume3d'),
          createDisplaySetFromGroup,
        });
        const [displaySet] = service.makeDisplaySets([1, 2, 3].map(() => makeInstance()));
        expect(displaySet.splitRuleId).toBe('defaultImageRule');
      });
    });

    describe('split rule errors', () => {
      let consoleError: jest.SpyInstance;

      beforeEach(() => {
        consoleError = jest.spyOn(console, 'error').mockImplementation(() => undefined);
      });

      afterEach(() => {
        consoleError.mockRestore();
      });

      const srInstance = (overrides: Record<string, unknown> = {}) =>
        makeInstance({
          SOPClassUID: BASIC_TEXT_SR,
          Modality: 'SR',
          Rows: undefined,
          SeriesInstanceUID: 'series-sr',
          ...overrides,
        });
      const notices = () => uiNotificationService.show.mock.calls.map(([notice]) => notice);
      const fail = (message = 'bad rule') => {
        throw new Error(message);
      };

      describe('a rule that does not compile (SP-SAFE-7, SP-PIPE-13)', () => {
        const brokenRules = withFirstRules({ broken: { matches: { nope: true } } });

        beforeEach(() => {
          setCustomization({ ...brokenRules, createDisplaySetFromGroup });
        });

        it('creates no display sets at all, SR and SEG included', () => {
          const added = service.makeDisplaySets([...makeMixedBValueSeries(), srInstance()]);
          expect(added).toBeUndefined();
          expect(service.makeDisplaySets([srInstance()])).toBeUndefined();
          expect(service.getActiveDisplaySets()).toEqual([]);
          expect(createDisplaySetFromGroup).not.toHaveBeenCalled();
          expect(imageHandler.extendDisplaySet).not.toHaveBeenCalled();
        });

        it('shows one persistent error notification that names the rule', () => {
          service.makeDisplaySets(makeMixedBValueSeries());
          service.makeDisplaySets([srInstance()]);
          service.makeDisplaySets([[srInstance()], [srInstance()]], { batch: true });

          expect(notices()).toEqual([
            expect.objectContaining({
              type: 'error',
              duration: Infinity,
              autoClose: false,
              message: expect.stringContaining("split rule 'broken' has an error"),
            }),
          ]);
        });

        it('names every rule that does not compile', () => {
          setCustomization({
            ...brokenRules,
            displaySetRuleOrder: [...brokenRules.displaySetRuleOrder, 'missing'],
            createDisplaySetFromGroup,
          });
          service.makeDisplaySets(makeMixedBValueSeries());
          expect(notices()).toHaveLength(1);
          expect(notices()[0].message).toContain("split rules 'broken', 'missing' have errors");
        });

        it('clears when the rule set changes', () => {
          service.makeDisplaySets(makeMixedBValueSeries());
          setCustomization({
            ...testSplitRules,
            createDisplaySetFromGroup,
          });
          expect(service.makeDisplaySets(makeMixedBValueSeries())).toHaveLength(2);
        });

        it('reports the same rule set again after mode exit', () => {
          service.makeDisplaySets(makeMixedBValueSeries());
          service.onModeExit();
          expect(service.makeDisplaySets(makeMixedBValueSeries())).toBeUndefined();
          expect(notices()).toHaveLength(2);
        });

        it('treats a displaySetRules value that is not an object as an error, not as the defaults', () => {
          setCustomization({
            ...testSplitRules,
            displaySetRules: null,
            createDisplaySetFromGroup,
          });
          expect(service.makeDisplaySets(makeMixedBValueSeries())).toBeUndefined();
          expect(imageHandler.extendDisplaySet).not.toHaveBeenCalled();
          expect(notices()).toEqual([expect.objectContaining({ type: 'error' })]);
        });

        it('creates no display sets when a split module did not apply', () => {
          setCustomization({
            ...testSplitRules,
            moduleErrors: ['customization "split/x" did not apply: no rule "missing"'],
            createDisplaySetFromGroup,
          });
          expect(service.makeDisplaySets(makeMixedBValueSeries())).toBeUndefined();
          expect(notices()[0].message).toContain('split/x');
        });

        it('stops display set creation with enabled: false too', () => {
          setCustomization({ enabled: false, ...brokenRules, createDisplaySetFromGroup });
          expect(service.makeDisplaySets(makeMixedBValueSeries())).toBeUndefined();
          expect(imageHandler.extendDisplaySet).not.toHaveBeenCalled();
          expect(notices()).toHaveLength(1);
        });
      });

      describe('a rule that fails at run time (SP-SAFE-3, SP-PIPE-9)', () => {
        const failingRuleSet = (fields: Record<string, unknown>) =>
          withFirstRules({
            failing: { matches: instance => instance.Modality === 'MR', ...fields },
          });

        it.each([
          ['matches', { matches: () => fail() }, 'matches'],
          ['groupBy', { groupBy: ['SeriesInstanceUID', () => fail()] }, 'groupBy[1]'],
        ])('names the rule, the field %s and the series', (_label, fields, field) => {
          setCustomization({
            ...failingRuleSet(fields),
            createDisplaySetFromGroup,
          });
          const added = service.makeDisplaySets(makeMixedBValueSeries());

          expect(added).toBeUndefined();
          expect(imageHandler.extendDisplaySet).not.toHaveBeenCalled();
          expect(notices()).toEqual([
            expect.objectContaining({ type: 'error', duration: Infinity, autoClose: false }),
          ]);
          expect(notices()[0].message).toContain(
            `The split rule 'failing' failed in '${field}' for series series-1: bad rule`
          );
          expect(notices()[0].message).toContain('study-1');
        });

        it('names the rule and customAttributes when the display set factory calls it', () => {
          setCustomization({
            ...failingRuleSet({ attributes: () => fail() }),
            createDisplaySetFromGroup: jest.fn(group =>
              group.matchedRule.customAttributes({ instance: group.instances[0] }, group)
            ),
          });
          expect(service.makeDisplaySets(makeMixedBValueSeries())).toBeUndefined();
          expect(notices()[0].message).toContain(
            "The split rule 'failing' failed in 'customAttributes' for series series-1"
          );
        });

        it('names the rule when the display set factory throws on its own', () => {
          setCustomization({
            ...testSplitRules,
            createDisplaySetFromGroup: jest.fn(() => fail('factory bug')),
          });
          expect(service.makeDisplaySets(makeMixedBValueSeries())).toBeUndefined();
          expect(notices()[0].message).toContain(
            "The split rule 'mixedDimensionalityBValue' failed in 'createDisplaySetFromGroup' " +
              'for series series-1: factory bug'
          );
        });

        it('names the rule when extendInstances throws', () => {
          const instances = makeMixedBValueSeries();
          const withBValue = service
            .makeDisplaySets(instances)
            .find(ds => ds.instances.some(instance => instance.DiffusionBValue !== undefined));
          (withBValue.extendInstances as jest.Mock).mockImplementation(() => fail('cannot grow'));
          const later = service.makeDisplaySets([
            ...instances,
            makeInstance({ DiffusionBValue: 800 }),
          ]);
          expect(later).toBeUndefined();
          expect(notices()[0].message).toContain(
            "The split rule 'mixedDimensionalityBValue' failed in 'extendInstances'"
          );
        });

        describe('with display sets before the failure', () => {
          // Fails for an instance that carries `Bad`, as a rule that code
          // supplies can.
          const rules = withFirstRules({
            picky: {
              matches: instance => (instance.Bad ? fail() : instance.Modality === 'MR'),
            },
          });
          const series = (SeriesInstanceUID: string, overrides = {}) =>
            [1, 2].map(() => makeInstance({ SeriesInstanceUID, ...overrides }));

          beforeEach(() => {
            setCustomization({ ...rules, createDisplaySetFromGroup });
          });

          it('keeps the existing display sets, and later calls add nothing for the study', () => {
            const [first] = service.makeDisplaySets(series('series-1'));
            const removed = [];
            service.subscribe(EVENTS.DISPLAY_SETS_REMOVED, event => removed.push(event));

            expect(service.makeDisplaySets(series('series-2', { Bad: true }))).toBeUndefined();
            expect(service.makeDisplaySets(series('series-3'))).toBeUndefined();
            expect(service.makeDisplaySets([srInstance()])).toBeUndefined();
            // New instances of the first series do not grow its display set.
            service.makeDisplaySets([...first.instances, makeInstance()]);

            expect(service.getActiveDisplaySets()).toEqual([first]);
            expect(first.instances).toHaveLength(2);
            expect(removed).toEqual([]);
            expect(imageHandler.extendDisplaySet).toHaveBeenCalledTimes(1);
            expect(notices()).toHaveLength(1);
            expect(notices()[0].message).toContain(
              "'picky' failed in 'matches' for series series-2"
            );
          });

          it('keeps the display sets that the same call made before the failure', () => {
            const added = service.makeDisplaySets([
              ...series('series-1'),
              ...series('series-2', { Bad: true }),
              ...series('series-3'),
              srInstance(),
            ]);
            expect(added.map(ds => ds.SeriesInstanceUID)).toEqual(['series-1']);
            expect(service.getActiveDisplaySets()).toHaveLength(1);
            expect(imageHandler.extendDisplaySet).toHaveBeenCalledTimes(1);
          });

          it('still creates display sets for another study', () => {
            service.makeDisplaySets(series('series-2', { Bad: true }));
            const other = service.makeDisplaySets(
              series('series-9', { StudyInstanceUID: 'study-2' })
            );
            expect(other).toHaveLength(1);
            expect(notices()).toHaveLength(1);
          });

          it('clears when the rule set changes', () => {
            service.makeDisplaySets(series('series-2', { Bad: true }));
            setCustomization({
              ...testSplitRules,
              createDisplaySetFromGroup,
            });
            expect(service.makeDisplaySets(series('series-3'))).toHaveLength(1);
          });

          it('clears on mode exit', () => {
            service.makeDisplaySets(series('series-2', { Bad: true }));
            service.onModeExit();
            expect(service.makeDisplaySets(series('series-3'))).toHaveLength(1);
          });
        });
      });

      it('works without a notification service', () => {
        const bare = new DisplaySetService({
          servicesManager: {
            services: {
              customizationService: {
                getCustomization: () => ({
                  displaySetRules: {},
                  displaySetRuleOrder: ['broken'],
                  createDisplaySetFromGroup,
                }),
              },
            },
          },
        } as any);
        bare.init({ getModuleEntry: () => undefined }, []);
        expect(bare.makeDisplaySets(makeMixedBValueSeries())).toBeUndefined();
        expect(consoleError).toHaveBeenCalled();
        bare.onModeExit();
      });
    });

    it('passes the host comparator and source to the display set factory', () => {
      const compareInstances = jest.fn(() => 0);
      setCustomization({
        ...testSplitRules,
        createDisplaySetFromGroup,
        compareInstances,
      });
      service.makeDisplaySets(makeMixedBValueSeries());
      expect(createDisplaySetFromGroup.mock.calls[0][1]).toEqual({
        dataSourceName: 'dicomweb',
        splitNumber: 0,
        compareInstances,
      });
    });

    describe('handler names (SP-PIPE-17)', () => {
      const handlerEntry = (handlerNames: string[]) => ({
        sopClassUids: [],
        handlerNames,
        extendDisplaySet: jest.fn(),
      });
      const withHandler = (handler: string) => ({
        ...withFirstRules({ named: { handler, groupBy: ['SeriesInstanceUID'] } }),
        createDisplaySetFromGroup,
      });
      let first;
      let second;
      let unsupported;

      beforeEach(() => {
        first = handlerEntry(['segmentation', 'temporalSeries']);
        second = handlerEntry(['segmentation', 'structuredReport']);
        unsupported = handlerEntry(['unsupported']);
        const handlers = {
          first,
          second,
          [UNSUPPORTED_HANDLER_ID]: unsupported,
        };
        service.init({ getModuleEntry: id => handlers[id] }, ['first', 'second']);
      });

      it.each([
        ['segmentation', 'first'],
        ['structuredReport', 'second'],
      ])(
        'gives a %s display set to the first handler of the mode that declares the name',
        (name, expected) => {
          setCustomization(withHandler(name));
          const [displaySet] = service.makeDisplaySets([makeInstance()]);
          const handler = expected === 'first' ? first : second;
          expect(handler.extendDisplaySet).toHaveBeenCalledTimes(1);
          expect(handler.extendDisplaySet.mock.calls[0][0]).toBe(displaySet);
          expect(handler.extendDisplaySet.mock.calls[0][1].addedInstances).toBeUndefined();
        }
      );

      it('drops a new display set that its handler rejects', () => {
        first.extendDisplaySet.mockReturnValue(false);
        setCustomization(withHandler('segmentation'));
        service.makeDisplaySets([makeInstance()]);
        expect(first.extendDisplaySet).toHaveBeenCalledTimes(1);
        expect(service.getActiveDisplaySets()).toEqual([]);
      });

      it('gives the new instances to the handler at an update', () => {
        setCustomization(withHandler('temporalSeries'));
        const instances = [makeInstance()];
        service.makeDisplaySets(instances);
        const extra = makeInstance();
        service.makeDisplaySets([...instances, extra]);
        expect(first.extendDisplaySet).toHaveBeenCalledTimes(2);
        expect(first.extendDisplaySet.mock.calls[1][1].addedInstances).toEqual([extra]);
      });

      it('gives an unknown name the unsupported handler, with one warning for each name', () => {
        const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
        setCustomization(withHandler('hologram'));
        service.makeDisplaySets([makeInstance()]);
        service.makeDisplaySets([makeInstance({ SeriesInstanceUID: 'series-2' })]);
        expect(unsupported.extendDisplaySet).toHaveBeenCalledTimes(2);
        expect(warn).toHaveBeenCalledTimes(1);
        expect(warn.mock.calls[0][0]).toContain("'hologram'");
        warn.mockRestore();
      });

      it('gives a display set with no handler to the image handler only when the mode has one', () => {
        const noHandler = {
          ...withFirstRules({ named: { groupBy: ['SeriesInstanceUID'] } }),
          createDisplaySetFromGroup,
        };
        setCustomization(noHandler);
        service.makeDisplaySets([makeInstance()]);
        expect(unsupported.extendDisplaySet).not.toHaveBeenCalled();

        const image = handlerEntry(['image']);
        service.onModeExit();
        service.init({ getModuleEntry: id => ({ image })[id] }, ['image']);
        setCustomization(noHandler);
        const [displaySet] = service.makeDisplaySets([makeInstance()]);
        expect(image.extendDisplaySet).toHaveBeenCalledTimes(1);
        expect(image.extendDisplaySet.mock.calls[0][0]).toBe(displaySet);
      });

      it('identifies a removed handler and names the image handler that replaced it', () => {
        const removed = '@ohif/extension-default.sopClassHandlerModule.stack';
        expect(() => service.init(extensionManager, [removed])).toThrow(
          /sopClassHandlerModule\.stack.*@ohif\/extension-default\.sopClassHandlerModule\.image/
        );
      });

      it('rejects a missing extension before the first series loads', () => {
        expect(() => service.init(extensionManager, ['unregistered'])).toThrow(/unregistered/);
      });

      it('rejects a legacy series builder at registration', () => {
        const builder = { getDisplaySetsFromSeries: jest.fn() };
        expect(() => service.init({ getModuleEntry: () => builder }, ['legacy'])).toThrow(
          /'legacy'.*handlerNames.*extendDisplaySet/
        );
      });

      it.each([
        { handlerNames: null },
        { handlerNames: [] },
        { handlerNames: 'image' },
        { handlerNames: [''] },
        { handlerNames: [4] },
        { handlerNames: ['image', '  '] },
      ])('requires a list of non-empty handler names (%j)', ({ handlerNames }) => {
        const invalid = { handlerNames, extendDisplaySet: jest.fn() };
        expect(() => service.init({ getModuleEntry: () => invalid }, ['invalid'])).toThrow(
          /'invalid'.*handlerNames/
        );
      });

      it('rejects a handler with handlerNames and no extendDisplaySet at registration', () => {
        const broken = {
          sopClassUids: [],
          handlerNames: ['video'],
        };
        expect(() => service.init({ getModuleEntry: () => broken }, ['broken'])).toThrow(
          /'broken' declares handlerNames/
        );
      });
    });

    it('does not remove instances that the call does not contain', () => {
      const uids = displaySet => displaySet.instances.map(instance => instance.SOPInstanceUID);
      const instance = (InstanceNumber: number) =>
        makeInstance({ SOPInstanceUID: `ds-${InstanceNumber}`, InstanceNumber });
      const [displaySet] = service.makeDisplaySets([instance(1), instance(2)]);
      // A caller that passes part of the series only.
      service.makeDisplaySets([instance(1)]);
      expect(uids(displaySet)).toEqual(['ds-1', 'ds-2']);
    });
  });

  describe('registration in displaySetRegistry', () => {
    beforeEach(() => {
      setCustomization({
        ...testSplitRules,
        createDisplaySetFromGroup: makeCreateDisplaySetFromGroup('registered-ds'),
      });
    });

    const slices = (count: number, overrides: Record<string, unknown> = {}) =>
      Array.from({ length: count }, () => makeInstance(overrides));

    it('registers an image display set under its displaySetInstanceUID, with its frame image ids in order', () => {
      const instances = slices(3);
      const [displaySet] = service.makeDisplaySets([...instances].reverse());
      const { displaySetInstanceUID } = displaySet;

      expect(displaySet.displaySetId).toBe(displaySetInstanceUID);
      expect(displaySetRegistry.get(displaySetInstanceUID)).toBe(displaySet);
      expect(displaySet.imageIds).toEqual(instances.flatMap(frameImageIdsOf));
      expect(displaySet.volumeId).toBe(`cornerstoneStreamingImageVolume:${displaySetInstanceUID}`);
      expect(displaySetRegistry.findIds(displaySet.imageIds[1])).toEqual([displaySetInstanceUID]);
      expect(displaySetRegistry.findIds(displaySet.volumeId)).toEqual([displaySetInstanceUID]);
    });

    it.each(['remove', 'replace', 'exit'])(
      'retires the image volume owned by the row on %s',
      action => {
        const [row] = service.makeDisplaySets(slices(2));
        const { volumeId, displaySetInstanceUID } = row;
        const cancelLoading = jest.fn();
        cache.putVolumeSync(volumeId, {
          volumeId,
          imageIds: row.imageIds,
          cancelLoading,
        } as unknown as CoreTypes.IImageVolume);
        try {
          service.addDisplaySets(row);
          expect(cache.getVolume(volumeId)).toBeDefined();
          if (action === 'remove') {
            service.deleteDisplaySet(displaySetInstanceUID);
          } else if (action === 'replace') {
            service.addDisplaySets({ ...row, instances: slices(3) });
          } else {
            service.onModeExit();
          }
          expect(cache.getVolumeLoadObject(volumeId)).toBeUndefined();
          expect(cancelLoading).toHaveBeenCalledTimes(1);
        } finally {
          if (cache.getVolumeLoadObject(volumeId)) cache.removeVolumeLoadObject(volumeId);
        }
      }
    );

    it('leaves another registered owner’s image volume intact', () => {
      const [row] = service.makeDisplaySets(slices(2));
      const { volumeId, displaySetInstanceUID } = row;
      const foreign = { volumeId, imageIds: ['other:1'] };
      displaySetRegistry.add(displaySetInstanceUID, foreign);
      cache.putVolumeSync(volumeId, foreign as CoreTypes.IImageVolume);
      try {
        service.deleteDisplaySet(displaySetInstanceUID);
        expect(cache.getVolume(volumeId)).toBe(foreign);
        expect(displaySetRegistry.get(displaySetInstanceUID)).toBe(foreign);
      } finally {
        displaySetRegistry.remove(displaySetInstanceUID);
        if (cache.getVolumeLoadObject(volumeId)) cache.removeVolumeLoadObject(volumeId);
      }
    });

    it('registers each frame of a multi-frame image', () => {
      const [displaySet] = service.makeDisplaySets([makeInstance({ NumberOfFrames: 3 })]);
      expect(displaySetRegistry.get(displaySet.displaySetInstanceUID)).toBe(displaySet);
      expect(displaySet.imageIds).toHaveLength(3);
      expect(displaySetRegistry.findIds(displaySet.imageIds[2])).toEqual([
        displaySet.displaySetInstanceUID,
      ]);
    });

    it('registers a display set again with its new frames when it grows', () => {
      const instances = slices(2);
      const [displaySet] = service.makeDisplaySets(instances);
      const invalidated = [];
      service.subscribe(EVENTS.DISPLAY_SET_UPDATED, event => invalidated.push(event));

      const late = makeInstance({ InstanceNumber: 0 });
      service.makeDisplaySets([...instances, late]);

      expect(displaySet.imageIds).toEqual([late, ...instances].flatMap(frameImageIdsOf));
      expect(displaySetRegistry.get(displaySet.displaySetInstanceUID)).toBe(displaySet);
      expect(displaySetRegistry.findIds(frameImageIdsOf(late)[0])).toEqual([
        displaySet.displaySetInstanceUID,
      ]);
      expect(invalidated).toEqual([
        { displaySetInstanceUID: displaySet.displaySetInstanceUID, change: 'reload' },
      ]);
    });

    it('keeps the rows that no viewport mounts by their id out of the registry', () => {
      // The mode of this test has no `video` handler: one warning.
      const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
      setCustomization({
        ...withFirstRules({ clip: { handler: 'video', groupBy: ['SOPInstanceUID'] } }),
        createDisplaySetFromGroup: makeCreateDisplaySetFromGroup('video-ds'),
      });
      // A row of another handler that no handler gave the fields to mount it by.
      const [video] = service.makeDisplaySets([makeInstance()]);
      const row = (displaySetInstanceUID: string, fields: Record<string, unknown>) =>
        ({ displaySetInstanceUID, StudyInstanceUID: 'study-1', ...fields }) as never;
      const rows = [
        // Drawn over the display set it references.
        row('overlay-ds', { isOverlayDisplaySet: true, imageIds: ['labelmap:1'] }),
        row('unsupported-ds', { unsupported: true, images: [makeInstance()], imageId: 'wadors:u' }),
        row('hidden-ds', { isDisplayable: false, imageId: 'wadors:hidden' }),
        row('document-ds', { isDerivedDisplaySet: true, renderedUrl: 'blob:document' }),
        // A value that is no image id would break the image index of the registry.
        row('malformed-image-ds', { images: [makeInstance()], imageIds: ['wadors:ok', 7] }),
        row('malformed-video-ds', { handler: 'video', imageId: 'wadors:ok', imageIds: [null] }),
      ];
      service.addDisplaySets(...rows);

      expect(service.getDisplaySetByUID(video.displaySetInstanceUID)).toBe(video);
      expect(service.getDisplaySetByUID('overlay-ds')).toBe(rows[0]);
      expect(displaySetRegistry.has(video.displaySetInstanceUID)).toBe(false);
      for (const { displaySetInstanceUID } of rows as { displaySetInstanceUID: string }[]) {
        expect(displaySetRegistry.has(displaySetInstanceUID)).toBe(false);
      }
      expect(displaySetRegistry.findIds('wadors:ok')).toEqual([]);
      const notRegistered = warn.mock.calls
        .map(([message]) => message)
        .filter(message => String(message).includes('is not registered'));
      expect(notRegistered).toHaveLength(2);
      expect(notRegistered[0]).toContain('"malformed-image-ds"');
      expect(notRegistered[1]).toContain('"malformed-video-ds"');
      warn.mockRestore();
    });

    it('matches one-based frames and refuses ambiguous instance or frame ownership', () => {
      const instance = makeInstance({ SOPInstanceUID: 'multi', NumberOfFrames: 3 });
      const part = (id: string, frame: number) =>
        ({
          displaySetInstanceUID: id,
          StudyInstanceUID: instance.StudyInstanceUID,
          SeriesInstanceUID: instance.SeriesInstanceUID,
          images: [instance],
          instances: [instance],
          imageIds: [
            'wadors:http://host/studies/study-1/series/series-1/instances/multi/frames/' + frame,
          ],
        }) as never;
      const first = part('first', 1);
      const second = part('second', 2);
      service.addDisplaySets(first, second);
      const find = (frame?: number) =>
        service.getDisplaySetForSOPInstanceUID('multi', 'series-1', frame);
      expect(find()).toBeUndefined();
      expect(find(0)).toBeUndefined();
      expect(find(1)).toBe(first);
      expect(find(2)).toBe(second);
      expect(find(3)).toBeUndefined();
      expect(find(4)).toBeUndefined();
      service.addDisplaySets(part('duplicate', 2));
      expect(find(2)).toBeUndefined();
    });

    it('keeps the image ids of a display set that is added with its own', () => {
      const images = slices(2);
      const keyImages = {
        displaySetInstanceUID: 'key-images',
        StudyInstanceUID: 'study-1',
        images,
        instances: images,
        imageIds: ['wadors:a', 'wadors:b'],
      } as never;
      service.addDisplaySets(keyImages);
      service.notifyDisplaySetUpdated('key-images', 'reload');

      expect(displaySetRegistry.get('key-images')).toBe(keyImages);
      expect((keyImages as { imageIds: string[] }).imageIds).toEqual(['wadors:a', 'wadors:b']);
    });

    it('computes the image ids of an added image display set that has none', () => {
      const images = slices(2);
      const keyImages = {
        displaySetInstanceUID: 'key-images',
        StudyInstanceUID: 'study-1',
        images,
        instances: images,
      } as never;
      service.addDisplaySets(keyImages);
      expect(displaySetRegistry.get('key-images')).toBe(keyImages);
      expect((keyImages as { imageIds: string[] }).imageIds).toEqual(
        images.flatMap(frameImageIdsOf)
      );
    });

    it('keeps displaySetId equal to displaySetInstanceUID', () => {
      const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
      const displaySet = {
        displaySetInstanceUID: 'one-id',
        displaySetId: 'another-id',
        StudyInstanceUID: 'study-1',
      } as never;
      service.addDisplaySets(displaySet);
      expect((displaySet as { displaySetId: string }).displaySetId).toBe('one-id');
      expect(warn).toHaveBeenCalledTimes(1);
      warn.mockRestore();
    });

    it('puts a display set that is added again under its id in place of the old one', () => {
      const make = () =>
        ({
          displaySetInstanceUID: 'same-id',
          StudyInstanceUID: 'study-1',
          images: slices(1),
        }) as never;
      const before = make();
      const after = make();
      service.addDisplaySets(before);
      service.addDisplaySets(after);

      expect(service.getDisplaySetByUID('same-id')).toBe(after);
      expect(displaySetRegistry.get('same-id')).toBe(after);
      expect(service.getActiveDisplaySets()).toEqual([after]);
    });

    it('restores a missing descriptor on mount but refuses a foreign or deleted owner', async () => {
      const [image] = service.makeDisplaySets(slices(2));
      const id = image.displaySetInstanceUID;
      displaySetRegistry.remove(id);
      expect(service.requireRegisteredDisplaySet(id)).toBe(image);
      expect(displaySetRegistry.get(id)).toBe(image);
      const other = { imageIds: ['wadors:another'] };
      displaySetRegistry.add(id, other);
      try {
        expect(() => service.requireRegisteredDisplaySet(id)).toThrow(/registered/);
        await expect(service.load(id)).rejects.toThrow(/registered/);
        service.deleteDisplaySet(id);
        expect(() => service.requireRegisteredDisplaySet(id)).toThrow(/catalog/);
        expect(displaySetRegistry.get(id)).toBe(other);
      } finally {
        displaySetRegistry.remove(id);
      }
    });

    it('removes its registration with the display set, but not a registration of another owner', () => {
      const removed = [];
      service.subscribe(EVENTS.DISPLAY_SETS_REMOVED, event => removed.push(event));
      const [first] = service.makeDisplaySets(slices(2));
      service.deleteDisplaySet(first.displaySetInstanceUID);
      expect(displaySetRegistry.has(first.displaySetInstanceUID)).toBe(false);
      expect(service.getDisplaySetByUID(first.displaySetInstanceUID)).toBeUndefined();
      expect(removed).toEqual([{ displaySetInstanceUIDs: [first.displaySetInstanceUID] }]);

      const [second] = service.makeDisplaySets(slices(2, { SeriesInstanceUID: 'series-2' }));
      const other = { imageIds: ['wadors:other'] };
      displaySetRegistry.add(second.displaySetInstanceUID, other);
      service.deleteDisplaySet(second.displaySetInstanceUID);
      expect(displaySetRegistry.get(second.displaySetInstanceUID)).toBe(other);
      displaySetRegistry.remove(second.displaySetInstanceUID);
    });

    it('removes its registrations at mode exit, and only its own', () => {
      const [displaySet] = service.makeDisplaySets(slices(2));
      const foreign = { imageIds: ['wadors:foreign'] };
      displaySetRegistry.add('foreign-ct', foreign);

      service.onModeExit();

      expect(displaySetRegistry.has(displaySet.displaySetInstanceUID)).toBe(false);
      expect(displaySetRegistry.get('foreign-ct')).toBe(foreign);
      displaySetRegistry.remove('foreign-ct');
    });

    it('registers an image display set again on load after the metadata cache was cleared', async () => {
      const [displaySet] = service.makeDisplaySets(slices(2));
      csMetadataUtilities.clearCacheData();
      expect(displaySetRegistry.has(displaySet.displaySetInstanceUID)).toBe(false);

      await expect(service.load(displaySet.displaySetInstanceUID)).resolves.toBe(displaySet);
      expect(displaySetRegistry.get(displaySet.displaySetInstanceUID)).toBe(displaySet);
    });
  });

  // The service is the one registration path: a handler gives a row the
  // fields a viewport mounts it by, and registers nothing itself.
  describe('the rows of other handlers that a viewport mounts by their id', () => {
    const WAVEFORM_HANDLER_ID = 'test-extension.sopClassHandlerModule.waveform';
    const SLIDE_HANDLER_ID = 'test-extension.sopClassHandlerModule.slide';
    let waveformHandler;
    let slideHandler;
    let modeExtensionManager;
    const handlerIds = [WAVEFORM_HANDLER_ID, SLIDE_HANDLER_ID, IMAGE_HANDLER_ID];

    const waveform = () =>
      makeInstance({ Modality: 'ECG', SeriesInstanceUID: 'ecg-series', Rows: undefined });
    const level = () => makeInstance({ Modality: 'SM', SeriesInstanceUID: 'slide-series' });
    const startSession = () => {
      service.init(modeExtensionManager, handlerIds);
      setCustomization({
        ...withFirstRules({
          ecg: {
            handler: 'ecg',
            matches: instance => instance.Modality === 'ECG',
            groupBy: ['SOPInstanceUID'],
          },
          wholeslide: {
            handler: 'wholeSlide',
            matches: instance => instance.Modality === 'SM',
            groupBy: ['SeriesInstanceUID'],
          },
        }),
        // It names a volume loader for every display set; an ECG or a slide has no volume.
        createDisplaySetFromGroup: makeCreateDisplaySetFromGroup('mounted-ds'),
      });
    };

    beforeEach(() => {
      // As the ECG and the whole slide handlers of @ohif/extension-cornerstone.
      waveformHandler = {
        sopClassUids: [],
        handlerNames: ['ecg'],
        extendDisplaySet: jest.fn(displaySet => {
          const [instance] = displaySet.instances;
          Object.assign(displaySet, {
            imageId: instance.imageId,
            imageIds: [instance.imageId],
            viewportType: 'ecg',
          });
        }),
      };
      slideHandler = {
        sopClassUids: [],
        handlerNames: ['wholeSlide'],
        extendDisplaySet: jest.fn(displaySet => {
          displaySet.imageIds = displaySet.instances.map(instance => instance.imageId);
          displaySet.viewportType = 'wholeSlide';
        }),
      };
      const handlers = { [WAVEFORM_HANDLER_ID]: waveformHandler, [SLIDE_HANDLER_ID]: slideHandler };
      modeExtensionManager = {
        ...extensionManager,
        getModuleEntry: id => handlers[id] ?? extensionManager.getModuleEntry(id),
      };
      startSession();
    });

    it('registers a row as it is, before the listeners hear of it', () => {
      const registeredWhenAdded = [];
      service.subscribe(EVENTS.DISPLAY_SETS_ADDED, ({ displaySetsAdded }) =>
        registeredWhenAdded.push(
          ...displaySetsAdded.map(ds => displaySetRegistry.get(ds.displaySetInstanceUID) === ds)
        )
      );
      const instance = waveform();
      const [ecg] = service.makeDisplaySets([instance]);

      expect(registeredWhenAdded).toEqual([true]);
      expect(displaySetRegistry.findIds(instance.imageId)).toEqual([ecg.displaySetInstanceUID]);
      // The service changes none of the fields its handler gave it.
      expect(ecg.imageIds).toEqual([instance.imageId]);
      expect(ecg.volumeId).toBeUndefined();
      expect(dataSource.getImageIdsForDisplaySet).not.toHaveBeenCalled();
    });

    it('registers a slide again with a level that arrives later', () => {
      const levels = [level(), level()];
      const [slide] = service.makeDisplaySets(levels);
      const late = level();
      service.makeDisplaySets([...levels, late]);

      // The index of the registry follows only an add: the service added it again.
      expect(displaySetRegistry.findIds(late.imageId)).toEqual([slide.displaySetInstanceUID]);
      expect(slideHandler.extendDisplaySet).toHaveBeenLastCalledWith(
        slide,
        expect.objectContaining({ addedInstances: [late] })
      );
      expect(displaySetRegistry.get(slide.displaySetInstanceUID)).toBe(slide);
      expect(slide.imageIds).toEqual([...levels, late].map(instance => instance.imageId));
    });

    it('registers nothing for a row that its handler rejects', () => {
      waveformHandler.extendDisplaySet.mockImplementation(displaySet => {
        displaySet.imageId = displaySet.instances[0].imageId;
        return false;
      });
      const instance = waveform();
      expect(service.makeDisplaySets([instance])).toBeUndefined();
      expect(displaySetRegistry.findIds(instance.imageId)).toEqual([]);
    });

    it('releases resources once per catalog lifetime for each row, even when IDs are reused', () => {
      const [row] = service.makeDisplaySets([waveform()]);
      const id = row.displaySetInstanceUID;
      const release = jest.fn();
      row.release = release;
      service.addDisplaySets(row);
      service.notifyDisplaySetUpdated(id, 'metadata');
      expect(release).not.toHaveBeenCalled();
      const other = { ...row, release: jest.fn() };
      service.addDisplaySets(other);
      expect(release).toHaveBeenCalledTimes(1);
      expect(other.release).not.toHaveBeenCalled();
      service.deleteDisplaySet(id);
      expect(other.release).toHaveBeenCalledTimes(1);
      service.addDisplaySets(row);
      service.init(modeExtensionManager, handlerIds);
      expect(release).toHaveBeenCalledTimes(2);
      service.onModeExit();
      expect(release).toHaveBeenCalledTimes(2);
      expect(other.release).toHaveBeenCalledTimes(1);
    });

    it('finishes session cleanup even when a handler fails to release its resources', () => {
      const [row] = service.makeDisplaySets([waveform()]);
      const [other] = service.makeDisplaySets([waveform()]);
      row.release = () => {
        throw new Error('bad handler');
      };
      other.release = jest.fn();
      service.onModeExit();
      expect(other.release).toHaveBeenCalledTimes(1);
      expect(displaySetRegistry.has(row.displaySetInstanceUID)).toBe(false);
      expect(displaySetRegistry.has(other.displaySetInstanceUID)).toBe(false);
      expect(service.getActiveDisplaySets()).toHaveLength(0);
    });

    it('removes the registration of a removed or replaced row, and keeps the others', () => {
      const [ecg] = service.makeDisplaySets([waveform()]);
      const [slide] = service.makeDisplaySets([level(), level()]);
      const [other] = service.makeDisplaySets([waveform()]);
      const { displaySetInstanceUID: ecgId } = ecg;

      service.deleteDisplaySet(ecgId);
      expect(displaySetRegistry.has(ecgId)).toBe(false);
      expect(displaySetRegistry.findIds(ecg.imageIds[0])).toEqual([]);
      expect(displaySetRegistry.get(slide.displaySetInstanceUID)).toBe(slide);

      // Another object under the id of a row takes its registration.
      const replacement = {
        displaySetInstanceUID: other.displaySetInstanceUID,
        StudyInstanceUID: 'study-1',
        handler: 'ecg',
        imageId: 'wadors:replacement',
      } as never;
      service.addDisplaySets(replacement);
      expect(displaySetRegistry.get(other.displaySetInstanceUID)).toBe(replacement);
      expect(displaySetRegistry.findIds(other.imageIds[0])).toEqual([]);
    });

    it.each([
      ['the mode exits', () => service.onModeExit()],
      ['a new session starts', () => service.init(modeExtensionManager, handlerIds)],
    ])(
      'ends the registration of every row when %s, without the metadata cache being cleared',
      (_, endSession) => {
        const [image] = service.makeDisplaySets([makeInstance(), makeInstance()]);
        const [ecg] = service.makeDisplaySets([waveform()]);
        const [slide] = service.makeDisplaySets([level(), level()]);
        // A row that its owner registered itself, as a handler did before.
        const selfRegistered = {
          displaySetInstanceUID: 'self-registered',
          StudyInstanceUID: 'study-1',
          isOverlayDisplaySet: true,
        } as never;
        service.addDisplaySets(selfRegistered);
        displaySetRegistry.add('self-registered', selfRegistered);
        const foreign = { imageIds: ['wadors:foreign'] };
        displaySetRegistry.add('foreign', foreign);

        endSession();

        const rows = [image, ecg, slide, selfRegistered] as { displaySetInstanceUID: string }[];
        for (const row of rows) {
          expect(displaySetRegistry.has(row.displaySetInstanceUID)).toBe(false);
        }
        expect(displaySetRegistry.findIds(ecg.imageIds[0])).toEqual([]);
        expect(displaySetRegistry.findIds(slide.imageIds[0])).toEqual([]);
        expect(displaySetRegistry.get('foreign')).toBe(foreign);
        displaySetRegistry.remove('foreign');
      }
    );

    it('registers a row that a mode keeps over a mode change when the mode adds it back', () => {
      const [ecg] = service.makeDisplaySets([waveform()]);
      service.onModeExit();
      expect(displaySetRegistry.has(ecg.displaySetInstanceUID)).toBe(false);

      startSession();
      service.addDisplaySets(ecg);

      expect(displaySetRegistry.get(ecg.displaySetInstanceUID)).toBe(ecg);
      // No handler step runs again: the row keeps the fields it has.
      expect(waveformHandler.extendDisplaySet).toHaveBeenCalledTimes(1);
    });

    it('registers a row again on load after the metadata cache was cleared', async () => {
      const [ecg] = service.makeDisplaySets([waveform()]);
      csMetadataUtilities.clearCacheData();

      await expect(service.load(ecg.displaySetInstanceUID)).resolves.toBe(ecg);
      expect(displaySetRegistry.get(ecg.displaySetInstanceUID)).toBe(ecg);
    });
  });

  describe('identity', () => {
    let createDisplaySetFromGroup;

    beforeEach(() => {
      createDisplaySetFromGroup = makeCreateDisplaySetFromGroup('identity-ds');
      setCustomization({ ...testSplitRules, createDisplaySetFromGroup });
    });

    /** How a caller finds the row of a saved record again. */
    const findSaved = (saved, dataSourceName?: string) =>
      service.getDisplaySetsBy(
        displaySet =>
          displaySet.StudyInstanceUID === saved.StudyInstanceUID &&
          displaySet.SeriesInstanceUID === saved.SeriesInstanceUID &&
          displaySet.splitKey === saved.splitKey &&
          (!dataSourceName || displaySet.dataSourceName === dataSourceName)
      );

    it('keeps the display sets of one series from two data sources apart', () => {
      const instances = [1, 2, 3].map(() => makeInstance());
      const [fromWeb] = service.makeDisplaySets(instances, { dataSourceName: 'dicomweb' });
      const [fromOther] = service.makeDisplaySets(instances, { dataSourceName: 'other' });

      expect(fromOther).not.toBe(fromWeb);
      expect([fromWeb.dataSourceName, fromOther.dataSourceName]).toEqual(['dicomweb', 'other']);
      expect(findSaved(fromWeb, 'dicomweb')).toEqual([fromWeb]);
      expect(findSaved(fromWeb, 'other')).toEqual([fromOther]);
      // Without a data source, both fit.
      expect(findSaved(fromWeb)).toHaveLength(2);
    });

    it('keeps the split key of a group when the order of the groups changes', () => {
      const first = [1, 2, 3].map(() => makeInstance());
      const [volume] = service.makeDisplaySets(first);
      const saved = { ...volume };
      expect(volume.splitNumber).toBe(0);

      // A caller that passes only the new instances: a CR image is a new group
      // before the volume3d group, so the volume group is now the second one.
      const cr = makeInstance({ Modality: 'CR', SOPClassUID: CR_IMAGE_STORAGE });
      const slice = makeInstance();
      const added = service.makeDisplaySets([cr, slice]);

      expect(added.map(ds => ds.splitRuleId)).toEqual(['singleImageModality']);
      expect(volume.extendInstances).toHaveBeenCalledWith([slice], expect.anything(), service);
      expect(volume.instances).toHaveLength(4);
      expect(findSaved(saved, 'dicomweb')).toEqual([volume]);
      expect(findSaved(saved)).toEqual([volume]);
    });

    it('keeps the data source that it saw first for a series', () => {
      const first = [1, 2].map(() => makeInstance());
      const [displaySet] = service.makeDisplaySets(first);
      expect(displaySet.dataSourceName).toBe('dicomweb');

      activeSourceName = 'other';
      service.makeDisplaySets([...first, makeInstance()]);

      expect(service.getActiveDisplaySets()).toEqual([displaySet]);
      expect(displaySet.instances).toHaveLength(3);
    });

    it('keeps the identity of a display set that a mode adds back after a mode change', () => {
      const instances = [1, 2].map(() => makeInstance());
      const [displaySet] = service.makeDisplaySets(instances);
      const saved = { ...displaySet };
      service.onModeExit();

      service.init(extensionManager, [SR_HANDLER_ID, IMAGE_HANDLER_ID]);
      setCustomization({ ...testSplitRules, createDisplaySetFromGroup });
      service.addDisplaySets(displaySet);
      service.makeDisplaySets([...instances, makeInstance()]);

      expect(service.getActiveDisplaySets()).toEqual([displaySet]);
      expect(displaySet.instances).toHaveLength(3);
      expect(findSaved(saved, 'dicomweb')).toEqual([displaySet]);
    });
  });

  describe.each([
    ['segmentation', 'SEG', SEG_STORAGE],
    ['parametricMap', 'PMAP', '1.2.840.10008.5.1.4.1.1.30'],
    ['rtStructureSet', 'RTSTRUCT', '1.2.840.10008.5.1.4.1.1.481.3'],
    ['structuredReport', 'SR', '1.2.840.10008.5.1.4.1.1.88.33'],
  ])('%s objects per SOP instance', (handler, modality, storage) => {
    let createDisplaySetFromGroup;
    let derivedHandler;
    const derived = (SOPInstanceUID: string) =>
      makeInstance({
        SOPInstanceUID,
        SOPClassUID: storage,
        Modality: modality,
        SeriesInstanceUID: 'seg-series',
        Rows: undefined,
      });

    beforeEach(() => {
      derivedHandler = {
        sopClassUids: [storage],
        handlerNames: [handler],
        extendDisplaySet: jest.fn((displaySet: { instance?: unknown; instances: unknown[] }) => {
          displaySet.instance = displaySet.instances[displaySet.instances.length - 1];
        }),
      };
      service.init({ ...extensionManager, getModuleEntry: id => ({ seg: derivedHandler })[id] }, [
        'seg',
      ]);
      createDisplaySetFromGroup = makeCreateDisplaySetFromGroup('seg-ds');
      setCustomization({
        ...withFirstRules({
          // One group for the whole series, as the default rule.
          [handler]: {
            handler,
            matches: instance => instance.Modality === modality,
            groupBy: ['SeriesInstanceUID'],
          },
        }),
        createDisplaySetFromGroup,
      });
    });

    it('makes one display set for each SOP instance, with the SOP instance in its identity', () => {
      const added = service.makeDisplaySets([derived('seg-a'), derived('seg-b')]);

      expect(added.map(ds => ds.instances.map(instance => instance.SOPInstanceUID))).toEqual([
        ['seg-a'],
        ['seg-b'],
      ]);
      expect(added[0].splitKey).toBe(added[1].splitKey);
      expect(
        service.getDisplaySetsBy(
          displaySet =>
            displaySet.dataSourceName === 'dicomweb' &&
            displaySet.splitKey === added[1].splitKey &&
            displaySet.instance.SOPInstanceUID === 'seg-b'
        )
      ).toEqual([added[1]]);
      expect(added.some(ds => displaySetRegistry.has(ds.displaySetInstanceUID))).toBe(false);
    });

    it('gives an object stored later a display set of its own, and leaves the others as they are', () => {
      const first = [derived('seg-a'), derived('seg-b')];
      const [segA, segB] = service.makeDisplaySets(first);
      const invalidated = [];
      service.subscribe(EVENTS.DISPLAY_SET_UPDATED, event => invalidated.push(event));

      const stored = derived('seg-c');
      const added = service.makeDisplaySets([...first, stored]);

      expect(added).toHaveLength(1);
      expect(added[0].instances).toEqual([stored]);
      expect(segA.instances.map(instance => instance.SOPInstanceUID)).toEqual(['seg-a']);
      expect(segB.instances.map(instance => instance.SOPInstanceUID)).toEqual(['seg-b']);
      expect(segA.extendInstances).not.toHaveBeenCalled();
      expect(invalidated).toEqual([]);
      expect(service.getDisplaySetForSOPInstanceUID('seg-c', 'seg-series')).toBe(added[0]);
      expect(service.makeDisplaySets([...first, stored])).toBeUndefined();
    });
  });

  describe('load', () => {
    const derived = (load, displaySetInstanceUID = 'seg-load') =>
      ({
        displaySetInstanceUID,
        StudyInstanceUID: 'study-1',
        isOverlayDisplaySet: true,
        load,
      }) as never;

    it('resolves at once for an image display set, which has nothing to load', async () => {
      setCustomization({
        ...testSplitRules,
        createDisplaySetFromGroup: makeCreateDisplaySetFromGroup(),
      });
      const [displaySet] = service.makeDisplaySets([makeInstance(), makeInstance()]);
      await expect(service.load(displaySet.displaySetInstanceUID)).resolves.toBe(displaySet);
    });

    it('runs one load for the callers that ask while it runs, and gives each its progress', async () => {
      const pending = deferred();
      const load = jest.fn(() => pending.promise);
      const displaySet = derived(load);
      service.addDisplaySets(displaySet);
      const progressA = jest.fn();
      const progressB = jest.fn();

      const a = service.load('seg-load', { onProgress: progressA });
      const b = service.load('seg-load', { onProgress: progressB });
      const [options] = load.mock.calls[0] as unknown as [Record<string, any>];
      options.onProgress({ loaded: 1, total: 2 });
      pending.resolve(undefined);

      await expect(a).resolves.toBe(displaySet);
      await expect(b).resolves.toBe(displaySet);
      expect(load).toHaveBeenCalledTimes(1);
      expect(options).not.toHaveProperty('headers');
      expect(options.signal.aborted).toBe(false);
      expect(progressA).toHaveBeenCalledWith({ loaded: 1, total: 2 });
      expect(progressB).toHaveBeenCalledWith({ loaded: 1, total: 2 });
    });

    it('gives a caller that joins later the last progress', async () => {
      const pending = deferred();
      const load = jest.fn(() => pending.promise);
      service.addDisplaySets(derived(load));
      const first = service.load('seg-load');
      (load.mock.calls[0] as unknown as [Record<string, any>])[0].onProgress({ loaded: 3 });

      const progress = jest.fn();
      const second = service.load('seg-load', { onProgress: progress });
      await flush();
      expect(progress).toHaveBeenCalledWith({ loaded: 3 });

      pending.resolve(undefined);
      await Promise.all([first, second]);
    });

    it('answers a caller whose signal aborts, and goes on for the others', async () => {
      const pending = deferred();
      const load = jest.fn(() => pending.promise);
      const displaySet = derived(load);
      service.addDisplaySets(displaySet);
      const controller = new AbortController();

      const aborted = service.load('seg-load', { signal: controller.signal });
      const waiting = service.load('seg-load');
      controller.abort();

      await expect(aborted).rejects.toMatchObject({ name: 'AbortError' });
      const [options] = load.mock.calls[0] as unknown as [Record<string, any>];
      expect(options.signal.aborted).toBe(false);
      pending.resolve(undefined);
      await expect(waiting).resolves.toBe(displaySet);
    });

    it('aborts the load when every caller gave up, and starts again on the next call', async () => {
      const attempts = [deferred(), deferred()];
      const load = jest.fn(() => attempts[load.mock.calls.length - 1].promise);
      service.addDisplaySets(derived(load));
      const controller = new AbortController();

      const first = service.load('seg-load', { signal: controller.signal });
      controller.abort();
      await expect(first).rejects.toMatchObject({ name: 'AbortError' });
      const [options] = load.mock.calls[0] as unknown as [Record<string, any>];
      expect(options.signal.aborted).toBe(true);

      const second = service.load('seg-load');
      expect(load).toHaveBeenCalledTimes(2);
      // The first load ends late: nobody hears of it.
      attempts[0].resolve(undefined);
      attempts[1].resolve(undefined);
      await expect(second).resolves.toBeDefined();
    });

    it('rejects every caller when the load fails, and tries again on the next call', async () => {
      const failure = new Error('no SEG frames');
      const load = jest.fn().mockRejectedValueOnce(failure).mockResolvedValueOnce(undefined);
      service.addDisplaySets(derived(load));

      const a = service.load('seg-load');
      const b = service.load('seg-load');
      await expect(a).rejects.toBe(failure);
      await expect(b).rejects.toBe(failure);

      await expect(service.load('seg-load')).resolves.toBeDefined();
      expect(load).toHaveBeenCalledTimes(2);
    });

    it('rejects a load that throws before it returns a promise', async () => {
      const failure = new Error('bad loader');
      service.addDisplaySets(
        derived(() => {
          throw failure;
        })
      );
      await expect(service.load('seg-load')).rejects.toBe(failure);
    });

    it('aborts the loads at mode exit; a load that ends later reports to no one', async () => {
      const pending = deferred();
      const load = jest.fn(() => pending.promise);
      service.addDisplaySets(derived(load));
      const loading = service.load('seg-load');

      service.onModeExit();

      await expect(loading).rejects.toMatchObject({ name: 'AbortError' });
      expect((load.mock.calls[0] as unknown as [Record<string, any>])[0].signal.aborted).toBe(true);
      pending.resolve(undefined);
      await flush();
    });

    it('aborts the load of a display set that leaves the catalog', async () => {
      const pending = deferred();
      service.addDisplaySets(derived(jest.fn(() => pending.promise)));
      const loading = service.load('seg-load');
      service.deleteDisplaySet('seg-load');
      await expect(loading).rejects.toMatchObject({ name: 'AbortError' });
      pending.resolve(undefined);
    });

    it('rejects at once for an aborted signal and for an id that is not in the catalog', async () => {
      const load = jest.fn(() => Promise.resolve());
      service.addDisplaySets(derived(load));
      const controller = new AbortController();
      controller.abort();

      await expect(service.load('seg-load', { signal: controller.signal })).rejects.toMatchObject({
        name: 'AbortError',
      });
      await expect(service.load('missing')).rejects.toThrow('no display set has the id "missing"');
      expect(load).not.toHaveBeenCalled();
    });

    it('leaves authentication to the data source', async () => {
      const load = jest.fn(async () => undefined);
      service.addDisplaySets(derived(load));
      await service.load('seg-load');
      expect(load).toHaveBeenCalledWith({
        signal: expect.any(AbortSignal),
        onProgress: expect.any(Function),
      });
    });

    /** A parametric map whose load gives it its volume, and ignores the signal. */
    const loadingMap = (until: Promise<unknown> = Promise.resolve()) => {
      const map = {
        displaySetInstanceUID: 'map',
        StudyInstanceUID: 'study-1',
        isDerivedDisplaySet: true,
      } as Record<string, unknown>;
      map.load = jest.fn(async () => {
        await until;
        map.volumeId = 'parametricMap:map';
      });
      return map;
    };

    it('registers a display set with the fields its load gave it, before its callers hear of it', async () => {
      const map = loadingMap();
      service.addDisplaySets(map as never);
      expect(displaySetRegistry.has('map')).toBe(false);

      let registeredOnLoad;
      await service.load('map').then(() => {
        registeredOnLoad = displaySetRegistry.get('map');
      });

      expect(registeredOnLoad).toBe(map);
      expect(displaySetRegistry.findIds('parametricMap:map')).toEqual(['map']);
    });

    it.each([
      [
        'the session ended, and the next session has a display set of the same id',
        () => {
          service.onModeExit();
          service.init(extensionManager, [SR_HANDLER_ID, IMAGE_HANDLER_ID]);
          service.addDisplaySets({
            displaySetInstanceUID: 'map',
            StudyInstanceUID: 'study-1',
          } as never);
          return undefined;
        },
      ],
      ['the display set left the catalog', () => service.deleteDisplaySet('map')],
      [
        'another object took the id',
        () => {
          const other = {
            displaySetInstanceUID: 'map',
            StudyInstanceUID: 'study-1',
            isDerivedDisplaySet: true,
            volumeId: 'parametricMap:other',
          };
          service.addDisplaySets(other as never);
          return other;
        },
      ],
    ])('registers nothing for a load that ends after %s', async (_, end) => {
      const pending = deferred();
      const map = loadingMap(pending.promise);
      service.addDisplaySets(map as never);
      const loading = service.load('map');

      const holder = end();
      await expect(loading).rejects.toMatchObject({ name: 'AbortError' });
      pending.resolve(undefined);
      await flush();

      // The load ran to its end, and its result went to no one.
      expect(map.volumeId).toBe('parametricMap:map');
      expect(displaySetRegistry.get('map')).toBe(holder);
      expect(displaySetRegistry.findIds('parametricMap:map')).toEqual([]);
    });

    it('registers nothing for a load that every caller gave up', async () => {
      const pending = deferred();
      const map = loadingMap(pending.promise);
      service.addDisplaySets(map as never);
      const controller = new AbortController();
      const loading = service.load('map', { signal: controller.signal });

      controller.abort();
      await expect(loading).rejects.toMatchObject({ name: 'AbortError' });
      pending.resolve(undefined);
      await flush();

      expect(map.volumeId).toBe('parametricMap:map');
      expect(displaySetRegistry.has('map')).toBe(false);
      // The next call loads it again, and registers it.
      await service.load('map');
      expect(displaySetRegistry.get('map')).toBe(map);
    });
  });

  describe('resolveReferences', () => {
    let ct;
    let mr;
    let ctDisplaySet;
    let mrDisplaySet;

    const derived = (fields: Record<string, unknown>) =>
      ({
        displaySetInstanceUID: 'derived',
        StudyInstanceUID: 'study-1',
        SeriesInstanceUID: 'derived-series',
        isDerivedDisplaySet: true,
        ...fields,
      }) as never;

    beforeEach(() => {
      setCustomization({
        ...testSplitRules,
        createDisplaySetFromGroup: makeCreateDisplaySetFromGroup('source-ds'),
      });
      ct = [1, 2, 3].map(n =>
        makeInstance({ SOPInstanceUID: `ct-${n}`, SeriesInstanceUID: 'ct-series', Modality: 'CT' })
      );
      mr = [1, 2].map(n =>
        makeInstance({ SOPInstanceUID: `mr-${n}`, SeriesInstanceUID: 'mr-series' })
      );
      [ctDisplaySet, mrDisplaySet] = service.makeDisplaySets([...ct, ...mr]);
    });

    it('resolves the referenced images of a SEG to the display set that holds them', async () => {
      service.addDisplaySets(
        derived({
          instance: {
            ReferencedSeriesSequence: [
              {
                SeriesInstanceUID: 'ct-series',
                ReferencedInstanceSequence: [
                  { ReferencedSOPInstanceUID: 'ct-1' },
                  { ReferencedSOPInstanceUID: 'ct-2' },
                ],
              },
            ],
          },
        })
      );
      await expect(service.resolveReferences('derived')).resolves.toEqual([
        ctDisplaySet.displaySetInstanceUID,
      ]);
    });

    it('reads the contour images of an RTSTRUCT, as naturalized single items', async () => {
      service.addDisplaySets(
        derived({
          instance: {
            ReferencedFrameOfReferenceSequence: {
              RTReferencedStudySequence: {
                RTReferencedSeriesSequence: {
                  SeriesInstanceUID: 'mr-series',
                  ContourImageSequence: [{ ReferencedSOPInstanceUID: 'mr-2' }],
                },
              },
            },
          },
        })
      );
      await expect(service.resolveReferences('derived')).resolves.toEqual([
        mrDisplaySet.displaySetInstanceUID,
      ]);
    });

    it('reads the evidence of an SR, which can name several display sets', async () => {
      service.addDisplaySets(
        derived({
          instance: {
            CurrentRequestedProcedureEvidenceSequence: [
              {
                StudyInstanceUID: 'study-1',
                ReferencedSeriesSequence: [
                  {
                    SeriesInstanceUID: 'mr-series',
                    ReferencedSOPSequence: [{ ReferencedSOPInstanceUID: 'mr-1' }],
                  },
                  {
                    SeriesInstanceUID: 'ct-series',
                    ReferencedSOPSequence: [{ ReferencedSOPInstanceUID: 'ct-3' }],
                  },
                ],
              },
            ],
          },
        })
      );
      await expect(service.resolveReferences('derived')).resolves.toEqual([
        mrDisplaySet.displaySetInstanceUID,
        ctDisplaySet.displaySetInstanceUID,
      ]);
    });

    it('names a whole series only when the series has one display set', async () => {
      const dwi = makeMixedBValueSeries().map(instance => ({
        ...instance,
        SeriesInstanceUID: 'dwi',
      }));
      expect(service.makeDisplaySets(dwi)).toHaveLength(2);
      service.addDisplaySets(
        derived({
          instance: {
            ReferencedSeriesSequence: [
              { SeriesInstanceUID: 'dwi' },
              { SeriesInstanceUID: 'ct-series' },
            ],
          },
        })
      );
      await expect(service.resolveReferences('derived')).resolves.toEqual([
        ctDisplaySet.displaySetInstanceUID,
      ]);
    });

    it('keeps physical owners but resolves explicit and DICOM references within one configured merge', async () => {
      extensionManager.getActiveDataSourceDefinition.mockReturnValue({
        sourceName: 'combined',
        configuration: { seriesMerge: { dataSourceNames: ['images', 'reports'] } },
      });
      // Only the two members of the active merge take part, even when the
      // same study and series identifiers exist on another source.
      const image = {
        displaySetInstanceUID: 'image-in-merge',
        dataSourceName: 'images',
        StudyInstanceUID: 'study-1',
        SeriesInstanceUID: 'other-series',
        instances: [{ SOPInstanceUID: 'slice-1' }],
        imageIds: ['test:slice-1'],
        handler: 'image',
      } as unknown as AppTypes.DisplaySet;
      const foreign = { ...image, displaySetInstanceUID: 'foreign', dataSourceName: 'third' };
      const prior = { ...image, displaySetInstanceUID: 'prior', StudyInstanceUID: 'study-2' };
      const report = derived({
        dataSourceName: 'reports',
        instance: {
          ReferencedSeriesSequence: [
            {
              SeriesInstanceUID: image.SeriesInstanceUID,
              ReferencedInstanceSequence: [{ ReferencedSOPInstanceUID: 'slice-1' }],
            },
          ],
        },
      }) as AppTypes.DisplaySet;
      service.addDisplaySets(image, foreign, prior, report);
      expect([report.dataSourceName, image.dataSourceName]).toEqual(['reports', 'images']);
      await expect(service.resolveReferences('derived')).resolves.toEqual(['image-in-merge']);
      report.resolveReferences = () => ['image-in-merge', 'foreign', 'prior'];
      await expect(service.resolveReferences('derived')).resolves.toEqual(['image-in-merge']);
      expect(foreign.mergedDataSourceName).toBeUndefined();
    });

    it('does not guess between the same series of two data sources', async () => {
      const [otherCt] = service.makeDisplaySets(ct, { dataSourceName: 'other' });
      const reference = {
        ReferencedSeriesSequence: [
          {
            SeriesInstanceUID: 'ct-series',
            ReferencedInstanceSequence: [{ ReferencedSOPInstanceUID: 'ct-1' }],
          },
        ],
      };
      service.addDisplaySets(derived({ instance: reference, dataSourceName: 'other' }));
      await expect(service.resolveReferences('derived')).resolves.toEqual([
        otherCt.displaySetInstanceUID,
      ]);

      service.addDisplaySets(derived({ displaySetInstanceUID: 'no-source', instance: reference }));
      await expect(service.resolveReferences('no-source')).resolves.toEqual([]);
    });

    it("takes the answer of the display set's own resolveReferences, checked against the catalog", async () => {
      service.addDisplaySets(
        derived({
          resolveReferences: async () => [mrDisplaySet.displaySetInstanceUID, 'missing', 'derived'],
          instance: { ReferencedSeriesSequence: [{ SeriesInstanceUID: 'ct-series' }] },
        })
      );
      await expect(service.resolveReferences('derived')).resolves.toEqual([
        mrDisplaySet.displaySetInstanceUID,
      ]);
    });

    it("reads the metadata when the display set's own resolveReferences has no answer", async () => {
      service.addDisplaySets(
        derived({
          resolveReferences: () => undefined,
          instance: { ReferencedSeriesSequence: [{ SeriesInstanceUID: 'ct-series' }] },
        })
      );
      await expect(service.resolveReferences('derived')).resolves.toEqual([
        ctDisplaySet.displaySetInstanceUID,
      ]);
    });

    it('takes the display set that the handler named when the metadata names none', async () => {
      service.addDisplaySets(
        derived({ referencedDisplaySetInstanceUID: mrDisplaySet.displaySetInstanceUID })
      );
      await expect(service.resolveReferences('derived')).resolves.toEqual([
        mrDisplaySet.displaySetInstanceUID,
      ]);
    });

    it('rejects for an id that is not in the catalog', async () => {
      await expect(service.resolveReferences('missing')).rejects.toThrow(
        'no display set has the id "missing"'
      );
    });

    it('rejects with an AbortError when the session ends while the display set resolves', async () => {
      const pending = deferred<string[]>();
      service.addDisplaySets(derived({ resolveReferences: () => pending.promise }));
      const resolving = service.resolveReferences('derived');
      service.onModeExit();
      pending.resolve([]);
      await expect(resolving).rejects.toMatchObject({ name: 'AbortError' });
    });
  });

  // R8-1: the customization is the active @cornerstonejs/metadata context.
  it('makes a metadataContext list change apply to isImageInstance, until mode exit', () => {
    const customizationService = new CustomizationService({
      configuration: {},
      commandsManager: {},
    } as never);
    customizationService.setCustomizations(
      { metadataContext: defaultMetadataContext },
      customizationService.Scope.Default
    );
    const modeService = new DisplaySetService({
      servicesManager: { services: { customizationService } },
    } as never);
    modeService.init({ getModuleEntry: () => undefined }, []);
    const privateImage = { SOPClassUID: '1.2.3.4' };
    expect(isImageInstance(privateImage as never)).toBe(false);

    customizationService.setCustomizations(
      { metadataContext: { imageSopClassUids: { $push: ['1.2.3.4'] } } },
      customizationService.Scope.Global
    );
    expect(isImageInstance(privateImage as never)).toBe(true);

    modeService.onModeExit();
    expect(isImageInstance(privateImage as never)).toBe(false);
  });
});

describe('DisplaySetService — sortDisplaySets', () => {
  const bySeriesNumber = (a, b) => a.SeriesNumber - b.SeriesNumber;

  it('reports no sort until one is applied', () => {
    expect(new DisplaySetService().getDisplaySetSort()).toBeNull();
  });

  it('keeps the active display sets in the default order, and a picked sort changes only the thumbnail tray order', () => {
    const service = new DisplaySetService();
    const seriesNumbers = displaySets => displaySets.map(ds => ds.SeriesNumber);
    for (const SeriesNumber of [3, 1, 2]) {
      service.addDisplaySets({
        displaySetInstanceUID: `sort-ds-${SeriesNumber}`,
        StudyInstanceUID: 'sort-study',
        SeriesInstanceUID: `sort-series-${SeriesNumber}`,
        SeriesNumber,
      } as never);
    }

    expect(seriesNumbers(service.getActiveDisplaySets())).toEqual([1, 2, 3]);
    expect(service.getMostRecentDisplaySet().SeriesNumber).toBe(2);

    service.sortDisplaySets(bySeriesNumber, 'descending');

    expect(seriesNumbers(service.getActiveDisplaySets())).toEqual([1, 2, 3]);
    expect(seriesNumbers(service.getDisplaySets({ order: 'thumbnailTray' }))).toEqual([3, 2, 1]);
    expect(seriesNumbers(service.getDisplaySets())).toEqual([1, 2, 3]);
    expect(service.getDisplaySetSort()).toEqual({
      sortFn: bySeriesNumber,
      direction: 'descending',
    });
    service.onModeExit();
  });

  it('forgets the sort when the mode exits, so the next study starts in the default order', () => {
    const service = new DisplaySetService();
    service.sortDisplaySets(bySeriesNumber, 'descending');

    service.onModeExit();

    expect(service.getDisplaySetSort()).toBeNull();
  });

  it('breaks ties under the picked sort with the default order, which does not reverse', () => {
    const byDescription = (a, b) => a.SeriesDescription.localeCompare(b.SeriesDescription);
    const service = new DisplaySetService({
      servicesManager: {
        services: { customizationService: { getCustomization: () => byDescription } },
      },
    } as never);
    const sameSeries = () => 0;
    // Two display sets of one split series: the picked sort ties on them.
    const displaySets = [
      { SeriesDescription: 'b', SeriesNumber: 1 },
      { SeriesDescription: 'a', SeriesNumber: 1 },
    ];
    const order = () =>
      [...displaySets]
        .sort(service.getSortCriteria('thumbnailTray') as never)
        .map(ds => ds.SeriesDescription);

    expect(service.getSortCriteria('default')).toBe(byDescription);
    for (const direction of ['ascending', 'descending'] as const) {
      service.sortDisplaySets(sameSeries, direction);
      expect(order()).toEqual(['a', 'b']);
    }
  });

  it('keeps a study together in the thumbnail tray when a derived object carries another StudyTime or none', () => {
    const byDescription = (a, b) => a.SeriesDescription.localeCompare(b.SeriesDescription);
    const service = new DisplaySetService({
      servicesManager: {
        services: { customizationService: { getCustomization: () => byDescription } },
      },
    } as never);
    const inStudy = (SeriesDescription, StudyTime) => ({
      StudyInstanceUID: 'tray-study',
      SeriesDescription,
      instance: { StudyDate: '20080918', StudyTime },
    });
    const olderStudy = {
      StudyInstanceUID: 'older-study',
      SeriesDescription: 'z',
      instance: { StudyDate: '20000101' },
    };
    const noDate = { StudyInstanceUID: 'tray-study', SeriesDescription: 'c' };
    service.activeDisplaySets = [
      olderStudy,
      inStudy('b', '120000'),
      noDate,
      inStudy('a', '090000'),
    ] as never;

    expect(
      service.getDisplaySets({ order: 'thumbnailTray' }).map(ds => ds.SeriesDescription)
    ).toEqual(['a', 'b', 'c', 'z']);
  });
});
