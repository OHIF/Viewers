import { contextByDimension, meaningKey, withContext } from './reportContext';
import * as fx from './__tests__/roundtripFixtures';

const plain = item => JSON.parse(JSON.stringify(item));
const concepts = items => items.map(item => item.ConceptNameCodeSequence.CodeValue);

const item = (RelationshipType, ValueType, CodeValue, CodingSchemeDesignator, value) => ({
  RelationshipType,
  ValueType,
  ConceptNameCodeSequence: { CodeValue, CodingSchemeDesignator, CodeMeaning: CodeValue },
  ...value,
});

describe('the context of a report', () => {
  it('tells the dimension of each item, an attribute of the vendor with the observer it follows', () => {
    const byDimension = contextByDimension(fx.deviceReportContext());

    expect(concepts(byDimension.language)).toEqual(['121049']);
    expect(concepts(byDimension.observer)).toEqual(['121005', '121012', '121013', 'V-1']);
    expect(concepts(byDimension.timePoint)).toEqual(['C2348792']);
    expect(concepts(byDimension.procedureReported)).toEqual(['121058', '121058']);
    expect(byDimension.other).toEqual([]);
  });

  it('compares what context items say, not how a reader or a writer holds them', () => {
    const written = item('HAS OBS CONTEXT', 'PNAME', '121008', 'DCM', {
      PersonName: 'unknown^unknown',
    });
    const read = item('HAS OBS CONTEXT', 'PNAME', '121008', 'DCM', {
      PersonName: [{ Alphabetic: 'unknown^unknown' }],
      ConceptNameCodeSequence: [{ CodeValue: '121008', CodingSchemeDesignator: 'DCM' }],
    });
    const language = meaning =>
      item('HAS CONCEPT MOD', 'CODE', '121049', 'DCM', {
        ConceptCodeSequence: {
          CodeValue: 'en',
          CodingSchemeDesignator: 'RFC5646',
          CodeMeaning: meaning,
        },
      });

    expect(meaningKey([written])).toBe(meaningKey([read]));
    expect(meaningKey([language('English')])).toBe(meaningKey([language('english')]));
    expect(meaningKey([written])).not.toBe(meaningKey([{ ...written, PersonName: 'Editor^Eve' }]));
    expect(meaningKey(fx.deviceReportContext())).not.toBe(
      meaningKey(fx.deviceReportContext({ timePoint: 'Follow-up 1' }))
    );
  });

  it('adds context after the tracking identifiers of a group, and keeps what the group says itself', () => {
    const group = fx.vendorPointGroup('1.2.3', [1]);
    const ownTimePoint = item('HAS OBS CONTEXT', 'TEXT', 'C2348792', 'UMLS', { TextValue: 'TP2' });
    group.ContentSequence.splice(2, 0, ownTimePoint);

    const withReport = withContext(group, fx.deviceReportContext(), plain);

    expect(concepts(withReport.ContentSequence)).toEqual([
      '112039',
      '112040',
      'C2348792',
      '121049',
      '121005',
      '121012',
      '121013',
      'V-1',
      '121058',
      '121058',
      ...concepts(group.ContentSequence.slice(3)),
    ]);
    // Its own time point stays; that of the report is not added.
    expect(withReport.ContentSequence.filter(child => child.TextValue === 'TP2')).toHaveLength(1);
    expect(withReport.ContentSequence.filter(child => child.TextValue === 'Baseline')).toEqual([]);
    // A container that says it all already is itself.
    expect(withContext(withReport, fx.deviceReportContext(), plain)).toBe(withReport);
  });
});
