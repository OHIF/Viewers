---
sidebar_position: 7.1
sidebar_label: Download Test Studies
title: Download the Test Studies as DICOM Files
summary: How to download a study from the OHIF demo DICOMweb server as DICOM Part 10 files, with the dcmjs-commands CLI.
---

# Download the Test Studies as DICOM Files

The demo viewer at [viewer.ohif.org](https://viewer.ohif.org) and most of the e2e tests use
the same DICOMweb server. The `ohif` data source of `platform/app/public/config/default.js`
and of `platform/app/public/config/e2e.js` gives the address of that server:

```
https://d14fa38qiwhyfd.cloudfront.net/dicomweb
```

The server is a Static DICOMweb server. It does not supply a ZIP download. The `dicomwebjs`
CLI of [dcmjs-commands](https://github.com/dcmjs-org/dcmjs-commands) (`@dcmjs-org/commands`)
reads the study from the server, and writes one DICOM Part 10 file for each instance. The
CLI keeps each frame in the transfer syntax that the server sends. The CLI does not decode
or transcode the pixel data.

All of the data on the server is anonymized and is available for open access. For the
local test data of the `viewer-testdata` submodule, see [Test Data](./testing.md#test-data).

## Download a study

1. Get the `StudyInstanceUIDs` value from the URL of the viewer. For example, the URL
   `viewer.ohif.org/viewer?StudyInstanceUIDs=1.2.3` gives the UID `1.2.3`.
2. Run the `part10` command with Node.js 22.13 or later:

   ```bash
   npx -p @dcmjs-org/commands dicomwebjs part10 \
     https://d14fa38qiwhyfd.cloudfront.net/dicomweb \
     -S <StudyInstanceUID> -d ./downloads
   ```

3. Find the files in
   `./downloads/studies/<study>/series/<series>/instances/<instance>/part10.dcm`.

To make the installation permanent, run `npm install -g @dcmjs-org/commands`. Then use
`dicomwebjs` directly, without `npx -p @dcmjs-org/commands`.

To check the files, run `npx -p @dcmjs-org/commands dcmjs validate ./downloads`. To send the
files to a PACS, for example Orthanc, use the upload function of that PACS on the
`downloads` directory.

## Example: a multiframe ultrasound study

The e2e test `tests/MultiframeRendering.spec.ts` uses this ultrasound cine study:

```bash
npx -p @dcmjs-org/commands dicomwebjs part10 \
  https://d14fa38qiwhyfd.cloudfront.net/dicomweb \
  -S 1.2.840.113663.1500.1.248223208.1.1.20110323.105903.687 -d ./downloads
```

The study has one series of 9 JPEG Baseline instances.

:::note
Some studies on the demo server do not have all of their frames. In this study, the server
returns HTTP 403 for frame 5 of instance `...3.12.20110323.110528.203`. The CLI stops at the
first frame that it cannot get, and it exits with code 1. The instances that the CLI
finished before the error stay in the `downloads` directory. The CLI does not get the
instances in UID order, so the set of files can change from run to run. In one test run,
the CLI wrote 7 of the 9 instances.
:::

## Download in the Static DICOMweb format

To get the data in the DICOMweb file layout that OHIF reads, for example for a local
Static DICOMweb server, use the `download` command:

```bash
npx -p @dcmjs-org/commands dicomwebjs download \
  https://d14fa38qiwhyfd.cloudfront.net/dicomweb \
  -S <StudyInstanceUID> -d ./dicomweb
```
