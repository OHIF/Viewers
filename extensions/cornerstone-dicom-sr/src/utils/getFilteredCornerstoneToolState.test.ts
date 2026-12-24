import { metaData } from '@cornerstonejs/core';

import getFilteredCornerstoneToolState from './getFilteredCornerstoneToolState';
import { createStoredFinding, indexReport } from '../structuredReport/storedFinding';
import * as fx from '../structuredReport/__tests__/roundtripFixtures';

metaData.addProvider(fx.roundtripMetadataProvider, 10000);

const imageId = fx.ctImageId(1);

const record = (annotationUID: string, toolName: string, data: Record<string, unknown> = {}) => ({
  annotationUID,
  metadata: { toolName, referencedImageId: imageId },
  data,
});

const comment = (TextValue: string) => ({
  RelationshipType: 'CONTAINS',
  ValueType: 'TEXT',
  ConceptNameCodeSequence: {
    CodeValue: '121106',
    CodingSchemeDesignator: 'DCM',
    CodeMeaning: 'Comment',
  },
  TextValue,
});

/** An annotation of a loaded report: it keeps the groups the report stored. */
function storedLength(groups: Record<string, unknown>[]) {
  const length = fx.lengthAnnotation(imageId, 'Stored');
  const storedFinding = createStoredFinding(
    groups,
    length,
    indexReport({ SOPInstanceUID: '1.2.3', ContentSequence: [] })
  );
  return { ...length, data: { ...length.data, storedFinding } };
}

const storedGroup = () => ({
  ValueType: 'CONTAINER',
  ContentSequence: [
    fx.qualitativeEvaluation(fx.codes.margin, fx.codes.spiculated),
    comment('Stored'),
  ],
});

describe('getFilteredCornerstoneToolState', () => {
  it('exports the SR sub-types under the tool type of their SR adapter', () => {
    const { toolState } = getFilteredCornerstoneToolState([
      record('p', 'SRPoint'),
      record('r', 'SRRectangleROI'),
    ]);

    expect(Object.keys(toolState[imageId]).sort()).toEqual(['Probe', 'RectangleROI']);
  });

  it('gives the adapter the label, finding and sites, the UI values over the stored ones', () => {
    const site = { ...fx.codes.lung, ref: 'SCT:39607008', text: 'Lung', type: 'site' };
    const { toolState } = getFilteredCornerstoneToolState(
      [
        record('a', 'Length', { label: 'Stored', findingSites: [site] }),
        record('b', 'Length', { label: 'Old' }),
      ],
      [{ uid: 'b', label: 'From the panel' }]
    );

    const [a, b] = toolState[imageId].Length.data as Record<string, any>[];
    // The adapters write the label of the data as a Comment; a code only as DICOM has it.
    expect(a.data.label).toBe('Stored');
    expect(a.findingSites).toEqual([fx.codes.lung]);
    expect(b.data.label).toBe('From the panel');
    expect(b.findingSites).toEqual([]);
  });

  it('keeps the coded finding of an additional finding type', () => {
    const { toolState } = getFilteredCornerstoneToolState([
      record('a', 'ArrowAnnotate', { label: 'Look here', finding: fx.codes.nodule }),
    ]);

    expect(toolState[imageId].ArrowAnnotate.data[0]).toMatchObject({
      finding: fx.codes.nodule,
      data: { label: 'Look here' },
    });
  });

  it('writes an unchanged finding of a report as stored, without its adapter', () => {
    const length = storedLength([storedGroup()]);

    const { toolState, findings } = getFilteredCornerstoneToolState([length]);

    expect(toolState).toEqual({});
    expect(findings[0].groups).toEqual([storedGroup()]);
  });

  it('changes only the comment of a relabelled finding of a report', () => {
    const length = storedLength([storedGroup()]);

    const { toolState, findings } = getFilteredCornerstoneToolState(
      [length],
      [{ uid: length.annotationUID, label: 'Renamed' }]
    );

    expect(toolState).toEqual({});
    expect(findings[0].groups[0].ContentSequence).toEqual([
      fx.qualitativeEvaluation(fx.codes.margin, fx.codes.spiculated),
      comment('Renamed'),
    ]);
  });

  it('gives a moved finding of a report to its adapter, with what the report stored', () => {
    const length = storedLength([storedGroup()]);
    length.data.handles.points[0] = fx.world(imageId, 1, 1);

    const { toolState, findings } = getFilteredCornerstoneToolState([length]);

    expect(toolState[imageId].Length.data).toHaveLength(1);
    expect(findings[0].stored).toBe(length.data.storedFinding);
    expect(findings[0].groups).toBeUndefined();
    expect([...findings[0].changed]).toEqual(['geometry']);
  });

  it('does not take a measured value of a viewport for an edit', () => {
    const length = storedLength([storedGroup()]);
    // A viewport measures the same handles again, with its own calibration.
    length.data.cachedStats[`imageId:${imageId}`] = { length: 12.5, unit: 'mm' };
    length.data.cachedStats['volumeId:ct?sliceIndex=0&viewPlaneNormal=0,0,1'] = { length: 11.8 };
    length.data.handles.activeHandleIndex = 1;

    const { findings } = getFilteredCornerstoneToolState([length]);

    expect(findings[0].changed.size).toBe(0);
  });

  it('refuses a measurement it cannot write, instead of leaving it out', () => {
    expect(() =>
      getFilteredCornerstoneToolState([record('x', 'NoSuchTool'), record('y', 'Length')])
    ).toThrow('x (NoSuchTool)');
    expect(() => getFilteredCornerstoneToolState([record('d', 'DICOMSRDisplay', {})])).toThrow(
      'd (DICOMSRDisplay)'
    );
    expect(() =>
      getFilteredCornerstoneToolState([record('c', 'Length', { finding: { text: 'No code' } })])
    ).toThrow('c (Length): The code "No code" has no code value');
    // Its values can be out of date. An adapter for it needs the check of the CSV report.
    expect(() =>
      getFilteredCornerstoneToolState([record('s', 'SegmentBidirectional'), record('y', 'Length')])
    ).toThrow('s (SegmentBidirectional): no SR adapter writes this tool');
    // A labelled one is named by its label too.
    expect(() =>
      getFilteredCornerstoneToolState([record('z', 'NoSuchTool', { label: 'Lesion 4' })])
    ).toThrow('"Lesion 4" z (NoSuchTool): no SR adapter writes this tool');
  });
});
