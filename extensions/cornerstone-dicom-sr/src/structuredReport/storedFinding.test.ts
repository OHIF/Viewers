/**
 * The parts of a measurement group that a save replaces, against the real SR
 * adapters of Cornerstone 6: every item an adapter writes must be in a part a
 * save can replace, or a save of a moved finding would write it twice.
 */
import { metaData } from '@cornerstonejs/core';
import { adaptersSR } from '@cornerstonejs/adapters';

import {
  categoryOf,
  findingItems,
  findingSiteItems,
  labelItems,
  replaceGroupParts,
  toPlain,
} from './storedFinding';
import * as fx from './__tests__/roundtripFixtures';

const { MeasurementReport } = adaptersSR.Cornerstone3D;

metaData.addProvider(fx.roundtripMetadataProvider, 10000);

const imageId = fx.ctImageId(1);
const at = (column: number, row: number) => fx.world(imageId, column, row);
const square = (x: number, y: number, size: number) => [
  at(x, y),
  at(x + size, y),
  at(x + size, y + size),
  at(x, y + size),
];

/** Each tool that an SR adapter writes, with the data its tool leaves. */
const TOOLS: Record<string, Record<string, unknown>> = {
  Length: { handles: { points: [at(2, 2), at(9, 4)] }, cachedStats: { length: 5, unit: 'mm' } },
  Bidirectional: {
    handles: { points: [at(2, 8), at(14, 8), at(8, 5), at(8, 11)] },
    cachedStats: { length: 8, width: 4, unit: 'mm' },
  },
  ArrowAnnotate: { handles: { points: [at(2, 2), at(6, 6)], arrowFirst: true }, text: 'Arrow' },
  CircleROI: {
    handles: { points: [at(8, 8), at(11, 8)] },
    cachedStats: { area: 20, radius: 2.1, mean: 4, stdDev: 1, max: 9, min: 0, modalityUnit: 'HU' },
  },
  EllipticalROI: {
    handles: { points: [at(8, 4), at(8, 12), at(4, 8), at(12, 8)] },
    cachedStats: { area: 30, mean: 4, stdDev: 1, max: 9, min: 0, modalityUnit: 'HU' },
  },
  RectangleROI: {
    handles: { points: [at(2, 2), at(10, 2), at(2, 10), at(10, 10)] },
    cachedStats: { area: 40, mean: 4, stdDev: 1, max: 9, min: 0, modalityUnit: 'HU' },
  },
  Probe: { handles: { points: [at(5, 5)] }, cachedStats: { value: 4, modalityUnit: 'HU' } },
  Angle: { handles: { points: [at(2, 2), at(6, 6), at(10, 2)] }, cachedStats: { angle: 90 } },
  CobbAngle: {
    handles: { points: [at(2, 2), at(10, 2), at(2, 8), at(10, 12)] },
    cachedStats: { angle: 30 },
  },
  PlanarFreehandROI: {
    handles: { points: [at(4, 4), at(16, 4), at(16, 16)] },
    contour: {
      polyline: square(2, 2, 20),
      closed: true,
      holes: [{ polyline: square(8, 8, 4), handles: { points: [at(8, 8)] } }],
    },
    spline: { type: 'CATMULLROM' },
    cachedStats: { area: 384, perimeter: 80, mean: 4, stdDev: 1, max: 9, modalityUnit: 'HU' },
  },
  UltrasoundDirectionalTool: {
    handles: { points: [at(2, 2), at(2, 12)] },
    cachedStats: { xValues: [0, 1], yValues: [0, 10], units: ['s', 'cm'], isHorizontal: false },
  },
};

describe('the parts of a measurement group', () => {
  it.each(Object.keys(TOOLS))(
    'puts every item that the %s adapter writes in a part a save can replace',
    toolName => {
      const { cachedStats, ...data } = TOOLS[toolName] as Record<string, any>;
      const tool = {
        annotationUID: toolName,
        metadata: {
          toolName,
          referencedImageId: imageId,
          FrameOfReferenceUID: fx.FRAME_OF_REFERENCE,
        },
        data: {
          ...data,
          label: 'A label',
          cachedStats: { [`imageId:${imageId}`]: cachedStats ?? {} },
          handles: {
            ...data.handles,
            textBox: { hasMoved: true, worldPosition: at(20, 20) },
          },
        },
        finding: fx.codes.nodule,
        findingSites: [fx.codes.lung],
      };
      const adapter = MeasurementReport.measurementAdapterByToolType.get(toolName);

      const content = MeasurementReport.getTID300ContentItem(
        tool,
        { ReferencedSOPClassUID: fx.CT_CLASS, ReferencedSOPInstanceUID: fx.ctSop(1) },
        adapter,
        false
      ).contentItem();

      const categories = content.map(categoryOf);
      expect(categories).not.toContain('other');
      expect(categories).toEqual(
        expect.arrayContaining(['trackingIdentifier', 'trackingUID', 'finding', 'findingSites'])
      );
      expect(categories).toEqual(expect.arrayContaining(['measurement', 'label', 'textPosition']));
    }
  );

  it('takes the stored item of a code, with what it holds, for a code it holds', () => {
    const [stored] = fx
      .vendorPointGroup('1.2.3', [1])
      .ContentSequence.filter(item => item.ConceptNameCodeSequence.CodeValue === '363698007');
    const finding = {
      ...fx.vendorPointGroup('1.2.3', [1]).ContentSequence[2],
      // What a new item of the same code would not hold.
      ContentSequence: [fx.qualitativeEvaluation(fx.codes.laterality, fx.codes.right)],
    };

    const sites = findingSiteItems(
      [{ ...fx.codes.mass }, { ...fx.codes.lung, ref: 'x' }],
      [stored]
    );

    expect(sites[1]).toEqual(toPlain(stored));
    expect(sites[0]).toEqual({
      RelationshipType: 'CONTAINS',
      ValueType: 'CODE',
      ConceptNameCodeSequence: fx.codes.findingSite,
      ConceptCodeSequence: fx.codes.mass,
    });
    expect(findingItems({ ...fx.codes.nodule, text: 'x' }, [finding])).toEqual([toPlain(finding)]);
  });

  it('replaces a part where a group holds it, and adds a missing one where the adapters write it', () => {
    const groups = [
      fx.vendorPointGroup('1.2.3', [1]),
      {
        ValueType: 'CONTAINER',
        ContentSequence: [
          {
            RelationshipType: 'CONTAINS',
            ValueType: 'CODE',
            ConceptNameCodeSequence: fx.codes.finding,
            ConceptCodeSequence: fx.codes.mass,
          },
        ],
      },
    ];

    const [first, second] = replaceGroupParts(groups, {
      finding: findingItems(fx.codes.mass, groups[1].ContentSequence),
      label: labelItems('A label'),
    });

    const concepts = first.ContentSequence.map(item => item.ConceptNameCodeSequence.CodeValue);
    // The Finding of the second group replaces the first's, in its place.
    expect(concepts).toEqual([
      '112039',
      '112040',
      '121071',
      '363698007',
      '111030',
      '118565006',
      'RID5709',
      '121106',
    ]);
    expect(first.ContentSequence[2].ConceptCodeSequence).toEqual(fx.codes.mass);
    expect(second.ContentSequence).toEqual([]);
  });
});
