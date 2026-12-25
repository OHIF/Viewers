---
title: usePatientInfo
summary: A React hook that provides patient information from the active display sets and detects when multiple patients are loaded.
---

# usePatientInfo

The `usePatientInfo` hook provides access to basic patient demographic information from the active display sets and also detects when display sets from multiple patients are loaded simultaneously.

The hook reads the [live catalog](../services/data/DisplaySetService.md#reading-the-catalog-in-react).
It uses the first instance of each display set, falling back to `instance`.
Different patient identifiers or issuers mark the catalog as mixed. Without
a patient identifier the hook treats separate studies as mixed.

While the catalog is mixed or has no patient data, all four returned fields
are empty. Removing a study or correcting metadata updates the banner.

## Import

```js
import { usePatientInfo } from '@ohif/extension-default';
```

## Usage

```jsx
function PatientBanner() {
  const { patientInfo, isMixedPatients } = usePatientInfo();

  return (
    <div className="patient-banner">
      {isMixedPatients && (
        <div className="warning">Multiple patients loaded</div>
      )}
      <div className="patient-name">{patientInfo.PatientName}</div>
      <div className="patient-details">
        <span>ID: {patientInfo.PatientID}</span>
        <span>Sex: {patientInfo.PatientSex}</span>
        <span>DOB: {patientInfo.PatientDOB}</span>
      </div>
    </div>
  );
}
```

## Returns

`patientInfo` contains `PatientName`, `PatientID`, `PatientSex` and `PatientDOB`.
The hook formats the name and birth date for display. When `isMixedPatients`
is true, show a multiple-patient indicator in place of individual details.
