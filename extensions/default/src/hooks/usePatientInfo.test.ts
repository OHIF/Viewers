import { renderHook } from '@testing-library/react';
import { useDisplaySets } from '@ohif/core';
import usePatientInfo from './usePatientInfo';

jest.mock('@ohif/core', () => ({
  utils: { formatPN: (name: string) => name, formatDate: (date: string) => date },
  useDisplaySets: jest.fn(),
}));

const alice = {
  PatientID: '17',
  PatientName: 'Alice',
  PatientBirthDate: '19561203',
  PatientSex: 'F',
  IssuerOfPatientID: 'first',
  StudyInstanceUID: '1',
};
const bob = {
  ...alice,
  PatientName: 'Bob',
  PatientSex: 'M',
  PatientID: '18',
  StudyInstanceUID: '2',
};
const empty = { PatientID: '', PatientName: '', PatientSex: '', PatientDOB: '' };

it('reads an already loaded patient, clears every field while patients are mixed, and follows removal', () => {
  const rows = [{ instances: [alice] }] as unknown[];
  (useDisplaySets as jest.Mock).mockImplementation(() => rows.slice());
  const { result, rerender } = renderHook(usePatientInfo);
  expect(result.current.patientInfo).toEqual({
    PatientID: '17',
    PatientName: 'Alice',
    PatientDOB: '19561203',
    PatientSex: 'F',
  });
  rows.push({ instance: bob });
  rerender();
  expect(result.current).toEqual({ isMixedPatients: true, patientInfo: empty });
  rows.shift();
  rerender();
  expect(result.current.patientInfo).toMatchObject({ PatientID: '18', PatientName: 'Bob' });
  rows.pop();
  rerender();
  expect(result.current).toEqual({ isMixedPatients: false, patientInfo: empty });
});

it.each([
  [alice, { ...bob, PatientID: alice.PatientID, IssuerOfPatientID: 'second' }],
  [
    { ...alice, PatientID: undefined },
    { ...bob, PatientID: undefined },
  ],
])('keeps different issuers and anonymous studies separate', (a, b) => {
  (useDisplaySets as jest.Mock).mockReturnValue([{ instance: a }, { instance: b }]);
  expect(renderHook(usePatientInfo).result.current).toEqual({
    isMixedPatients: true,
    patientInfo: empty,
  });
});
