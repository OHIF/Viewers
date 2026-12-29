import { useDisplaySets, utils } from '@ohif/core';

const { formatPN, formatDate } = utils;

export default function usePatientInfo() {
  const displaySets = useDisplaySets();
  const instances = displaySets.map(row => row.instances?.[0] ?? row.instance).filter(Boolean);
  const first = instances[0];
  const isMixedPatients = instances.some(
    instance =>
      instance.PatientID !== first.PatientID ||
      instance.IssuerOfPatientID !== first.IssuerOfPatientID ||
      (!instance.PatientID && instance.StudyInstanceUID !== first.StudyInstanceUID)
  );
  // Never expose the first patient's details while a mixed study is present.
  const patient = isMixedPatients ? undefined : first;
  return {
    isMixedPatients,
    patientInfo: {
      PatientID: String(patient?.PatientID ?? ''),
      PatientName: patient?.PatientName ? formatPN(patient.PatientName) : '',
      PatientSex: String(patient?.PatientSex ?? ''),
      PatientDOB:
        typeof patient?.PatientBirthDate === 'string' && patient.PatientBirthDate
          ? formatDate(patient.PatientBirthDate)
          : '',
    },
  };
}
